from collections import defaultdict
from datetime import datetime, time, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.security import sha256_hex
from app.core.time import VN_TZ, now_utc, overlap_minutes, to_vn
from app.models.enums import AuditScope, LeaveStatus, LeaveType, ScheduleStatus, UserRole
from app.models.hr import Employee
from app.models.identity import User
from app.models.operations import AuditLog
from app.models.payroll import (
    AttendanceEntry,
    AttendanceEvent,
    EmploymentTerm,
    TimesheetLine,
    TimesheetPeriod,
)
from app.models.requests import LeaveRequest
from app.models.scheduling import Assignment, ScheduleVersion
from app.repositories.attendance_repo import AttendanceRepository
from app.repositories.ops_repo import OperationsRepository
from app.scheduling.attendance_engine import reconcile_shift_attendance
from app.schemas.attendance import AttendanceEntryConfirm
from app.viewmodels.timesheet_period_vm import (
    apply_reconciled_to_entry,
    load_holidays,
    lock_open_period,
    month_bounds,
    recalculate_single_entry,
    refresh_employee_timesheet_line,
    resolve_term,
    scope_attendance_query,
)

MINUTE_AFFECTING_ANOMALIES = {
    "ABSENT_NO_PUNCH",
    "MISSING_CHECK_IN",
    "MISSING_CHECK_OUT",
    "UNSCHEDULED_WORK",
}


class AttendanceReconcileViewModel:
    """Focused ViewModel for period reconciliation, daily attendance entries, and operational confirmations."""

    def __init__(self, db: Session) -> None:
        self.db = db
        self.att_repo = AttendanceRepository(db)
        self.ops_repo = OperationsRepository(db)

    def reconcile_period(
        self,
        actor: User,
        period_id: UUID,
        meta: RequestMeta | None = None,
    ) -> list[TimesheetLine]:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được chạy đối soát bảng công.")

        idem_route = f"attendance/periods/{period_id}/reconcile"
        idem_hash = sha256_hex(str(period_id))
        idem_key = meta.idempotency_key if meta else None
        previous = self.ops_repo.find_idempotency(actor.id, idem_route, idem_key, idem_hash)
        if previous is not None:
            return self.att_repo.list_lines(period_id)

        period = self.db.get(TimesheetPeriod, period_id, with_for_update=True)
        if not period:
            raise NotFoundError("Không tìm thấy kỳ bảng công.")
        if period.status == "LOCKED":
            raise BusinessRuleError("ERR_TIMESHEET_LOCKED", "Bảng công đã khóa; không thể đối soát ghi đè trực tiếp.")
        if period.status == "APPROVED":
            raise BusinessRuleError("ERR_TIMESHEET_APPROVED", "Bảng công đang ở trạng thái Đã duyệt; cần HR trả lại Nháp trước khi đối soát lại.")

        m_first, m_last, period_start_vn, period_end_vn, days_in_month = month_bounds(period.period_month)
        holidays = load_holidays(self.db, m_first, m_last)

        employees = list(
            self.db.scalars(
                select(Employee).where(
                    Employee.effective_from < period_end_vn,
                    Employee.effective_to.is_(None) | (Employee.effective_to >= period_start_vn),
                )
            )
        )
        terms = list(
            self.db.scalars(
                select(EmploymentTerm).where(
                    EmploymentTerm.effective_from <= m_last,
                    EmploymentTerm.effective_to.is_(None) | (EmploymentTerm.effective_to >= m_first),
                )
            )
        )
        terms_by_emp: dict[UUID, list[EmploymentTerm]] = defaultdict(list)
        for t in terms:
            terms_by_emp[t.employee_id].append(t)

        overlapping_shift_ids = list(
            self.db.scalars(
                select(Assignment.shift_id)
                .distinct()
                .join(ScheduleVersion, Assignment.version_id == ScheduleVersion.id)
                .where(
                    ScheduleVersion.status == ScheduleStatus.PUBLISHED,
                    Assignment.start_at < period_end_vn,
                    Assignment.end_at > period_start_vn,
                )
            )
        )
        published_asgns = (
            list(
                self.db.scalars(
                    select(Assignment)
                    .join(ScheduleVersion, Assignment.version_id == ScheduleVersion.id)
                    .where(
                        ScheduleVersion.status == ScheduleStatus.PUBLISHED,
                        Assignment.shift_id.in_(overlapping_shift_ids),
                    )
                )
            )
            if overlapping_shift_ids
            else []
        )
        shift_asgns: dict[tuple[UUID, UUID], list[Assignment]] = defaultdict(list)
        for a in published_asgns:
            shift_asgns[(a.employee_id, a.shift_id)].append(a)

        events = list(
            self.db.scalars(
                select(AttendanceEvent)
                .where(
                    AttendanceEvent.occurred_at >= period_start_vn - timedelta(hours=14),
                    AttendanceEvent.occurred_at <= period_end_vn + timedelta(hours=14),
                )
                .order_by(AttendanceEvent.occurred_at.asc())
            )
        )
        events_by_emp: dict[UUID, list[AttendanceEvent]] = defaultdict(list)
        for ev in events:
            events_by_emp[ev.employee_id].append(ev)

        leaves = list(
            self.db.scalars(
                select(LeaveRequest).where(
                    LeaveRequest.status == LeaveStatus.APPROVED,
                    LeaveRequest.start_at < period_end_vn,
                    LeaveRequest.end_at > period_start_vn,
                )
            )
        )
        leaves_by_emp: dict[UUID, list[LeaveRequest]] = defaultdict(list)
        for lv in leaves:
            leaves_by_emp[lv.employee_id].append(lv)

        existing_entries = list(self.db.scalars(select(AttendanceEntry).where(AttendanceEntry.period_id == period.id)))
        existing_by_shift: dict[tuple[UUID, UUID], AttendanceEntry] = {}
        existing_unscheduled: dict[tuple[UUID, object, UUID | None], AttendanceEntry] = {}
        for ee in existing_entries:
            if ee.shift_id is not None:
                existing_by_shift[(ee.employee_id, ee.shift_id)] = ee
            else:
                existing_unscheduled[(ee.employee_id, ee.work_date, ee.check_in_event_id)] = ee

        existing_lines = {
            ln.employee_id: ln
            for ln in self.db.scalars(select(TimesheetLine).where(TimesheetLine.period_id == period.id))
        }

        touched_entry_ids: set[UUID] = set()
        result_lines: list[TimesheetLine] = []
        current_time = now_utc()
        is_open_current_month = period.status == "OPEN" and m_first <= to_vn(current_time).date() <= m_last

        def pick_event(
            candidates: list[AttendanceEvent],
            used: set[UUID],
            ev_type: str,
            shift_id: UUID,
            win_start: datetime,
            win_end: datetime,
            after_dt: datetime | None = None,
        ) -> AttendanceEvent | None:
            shift_scoped = [
                e
                for e in candidates
                if e.id not in used
                and e.event_type == ev_type
                and e.shift_id == shift_id
                and (after_dt is None or e.occurred_at > after_dt)
            ]
            eligible = shift_scoped or [
                e
                for e in candidates
                if e.id not in used
                and e.event_type == ev_type
                and (e.shift_id is None or e.shift_id == shift_id)
                and win_start <= e.occurred_at <= win_end
                and (after_dt is None or e.occurred_at > after_dt)
            ]
            if not eligible:
                return None
            adj = [e for e in eligible if e.source == "ADJUSTMENT"]
            if adj:
                chosen = sorted(adj, key=lambda e: e.created_at, reverse=True)[0]
                for sup in eligible:
                    if sup.id != chosen.id:
                        used.add(sup.id)
                return chosen
            return eligible[0]

        for emp in employees:
            emp_events = list(events_by_emp.get(emp.id, []))
            emp_leaves = list(leaves_by_emp.get(emp.id, []))
            emp_terms = terms_by_emp.get(emp.id, [])
            used_event_ids: set[UUID] = set()
            emp_entries: list[AttendanceEntry] = []

            emp_shifts = [(sid, asgns) for (eid, sid), asgns in shift_asgns.items() if eid == emp.id]
            for sid, asgns in emp_shifts:
                s_start = min(a.start_at for a in asgns)
                s_end = max(a.end_at for a in asgns)
                if overlap_minutes(s_start, s_end, period_start_vn, period_end_vn) <= 0:
                    continue
                if is_open_current_month and s_end > current_time:
                    continue
                work_day = max(m_first, min(m_last, to_vn(s_start).date()))

                ci_ev = pick_event(emp_events, used_event_ids, "CHECK_IN", sid, s_start - timedelta(hours=4), s_start + timedelta(hours=6))
                co_ev = pick_event(
                    emp_events,
                    used_event_ids,
                    "CHECK_OUT",
                    sid,
                    s_end - timedelta(hours=6),
                    s_end + timedelta(hours=6),
                    after_dt=ci_ev.occurred_at if ci_ev else None,
                )
                if ci_ev:
                    used_event_ids.add(ci_ev.id)
                if co_ev:
                    used_event_ids.add(co_ev.id)

                term_rule = resolve_term(emp_terms, work_day)
                ot_intervals = [(a.start_at, a.end_at) for a in asgns if a.overtime_minutes > 0]
                is_sched_ot = all(a.overtime_minutes > 0 for a in asgns)
                rec = reconcile_shift_attendance(
                    scheduled_start=s_start,
                    scheduled_end=s_end,
                    check_in=ci_ev.occurred_at if ci_ev else None,
                    check_out=co_ev.occurred_at if co_ev else None,
                    term=term_rule,
                    holidays=holidays,
                    is_scheduled_ot=is_sched_ot,
                    ot_intervals=ot_intervals,
                    period_start=period_start_vn,
                    period_end=period_end_vn,
                )

                shift_paid_leave = 0
                shift_unpaid_leave = 0
                for lv in emp_leaves:
                    lv_s = max(lv.start_at, s_start, period_start_vn)
                    lv_e = min(lv.end_at, s_end, period_end_vn)
                    if lv_e > lv_s:
                        mins = min(int((lv_e - lv_s).total_seconds() // 60), term_rule.standard_daily_minutes)
                        if lv.leave_type == LeaveType.PLANNED:
                            shift_paid_leave += mins
                        else:
                            shift_unpaid_leave += mins

                anomaly_code = rec.anomaly_code
                if anomaly_code == "ABSENT_NO_PUNCH" and (shift_paid_leave > 0 or shift_unpaid_leave > 0):
                    anomaly_code = None

                entry = existing_by_shift.get((emp.id, sid))
                if entry is None:
                    entry = AttendanceEntry(
                        period_id=period.id,
                        employee_id=emp.id,
                        work_date=work_day,
                        shift_id=sid,
                        assignment_id=asgns[0].id,
                    )
                    self.db.add(entry)
                else:
                    facts_changed = (
                        entry.check_in_at != (ci_ev.occurred_at if ci_ev else None)
                        or entry.check_out_at != (co_ev.occurred_at if co_ev else None)
                        or entry.anomaly_code != anomaly_code
                    )
                    if facts_changed:
                        entry.confirmed_by_lead_id = None
                        entry.confirmed_by_lead_role = None
                        entry.confirmed_by_lead_at = None
                        entry.confirmed_by_manager_id = None
                        entry.confirmed_by_manager_at = None
                        entry.anomaly_resolved = False
                        entry.ot_approved = False
                        entry.ot_confirmed_by_id = None
                        entry.ot_confirmed_at = None

                entry.work_date = work_day
                entry.assignment_id = asgns[0].id
                entry.scheduled_start_at = s_start
                entry.scheduled_end_at = s_end
                entry.check_in_event_id = ci_ev.id if ci_ev else None
                entry.check_out_event_id = co_ev.id if co_ev else None
                entry.check_in_at = ci_ev.occurred_at if ci_ev else None
                entry.check_out_at = co_ev.occurred_at if co_ev else None
                entry.paid_leave_minutes = shift_paid_leave
                entry.unpaid_leave_minutes = shift_unpaid_leave
                entry.anomaly_code = anomaly_code
                apply_reconciled_to_entry(entry, rec)
                self.db.flush()
                touched_entry_ids.add(entry.id)
                emp_entries.append(entry)

            remaining = [
                e
                for e in emp_events
                if e.id not in used_event_ids and period_start_vn <= e.occurred_at < period_end_vn
            ]
            idx = 0
            while idx < len(remaining):
                ev = remaining[idx]
                ci_ev = None
                co_ev = None
                if ev.event_type == "CHECK_IN":
                    ci_ev = ev
                    if (
                        idx + 1 < len(remaining)
                        and remaining[idx + 1].event_type == "CHECK_OUT"
                        and remaining[idx + 1].occurred_at <= ev.occurred_at + timedelta(hours=18)
                    ):
                        co_ev = remaining[idx + 1]
                        idx += 2
                    else:
                        idx += 1
                else:
                    co_ev = ev
                    idx += 1

                ref_dt = ci_ev.occurred_at if ci_ev else co_ev.occurred_at  # type: ignore[union-attr]
                work_day = to_vn(ref_dt).date()
                term_rule = resolve_term(emp_terms, work_day)
                rec = reconcile_shift_attendance(
                    scheduled_start=None,
                    scheduled_end=None,
                    check_in=ci_ev.occurred_at if ci_ev else None,
                    check_out=co_ev.occurred_at if co_ev else None,
                    term=term_rule,
                    holidays=holidays,
                    is_scheduled_ot=True,
                    period_start=period_start_vn,
                    period_end=period_end_vn,
                )
                key = (emp.id, work_day, ci_ev.id if ci_ev else None)
                new_ci = ci_ev.occurred_at if ci_ev else None
                new_co = co_ev.occurred_at if co_ev else None
                new_anom = rec.anomaly_code or "UNSCHEDULED_WORK"
                entry = existing_unscheduled.get(key)
                if entry is None:
                    entry = AttendanceEntry(
                        period_id=period.id,
                        employee_id=emp.id,
                        work_date=work_day,
                        shift_id=None,
                        assignment_id=None,
                    )
                    self.db.add(entry)
                elif entry.check_in_at != new_ci or entry.check_out_at != new_co or entry.anomaly_code != new_anom:
                    entry.confirmed_by_lead_id = None
                    entry.confirmed_by_lead_role = None
                    entry.confirmed_by_lead_at = None
                    entry.confirmed_by_manager_id = None
                    entry.confirmed_by_manager_at = None
                    entry.anomaly_resolved = False
                    entry.ot_approved = False
                    entry.ot_confirmed_by_id = None
                    entry.ot_confirmed_at = None
                entry.check_in_event_id = ci_ev.id if ci_ev else None
                entry.check_out_event_id = co_ev.id if co_ev else None
                entry.check_in_at = new_ci
                entry.check_out_at = new_co
                entry.anomaly_code = new_anom
                apply_reconciled_to_entry(entry, rec)
                self.db.flush()
                touched_entry_ids.add(entry.id)
                emp_entries.append(entry)

            emp_from_date = max(m_first, to_vn(emp.effective_from).date())
            emp_to_date = min(m_last, to_vn(emp.effective_to).date()) if emp.effective_to else m_last
            standard_minutes = 0
            cur_day = emp_from_date
            shift_leave_days = {e.work_date for e in emp_entries if e.paid_leave_minutes > 0 or e.unpaid_leave_minutes > 0}
            extra_paid_leave = 0
            extra_unpaid_leave = 0
            while cur_day <= emp_to_date:
                t_rule = resolve_term(emp_terms, cur_day)
                if cur_day.isoweekday() != t_rule.weekly_rest_weekday:
                    standard_minutes += t_rule.standard_daily_minutes
                    if cur_day not in shift_leave_days:
                        day_start = datetime.combine(cur_day, time.min, tzinfo=VN_TZ)
                        day_end = day_start + timedelta(days=1)
                        for lv in emp_leaves:
                            ov = overlap_minutes(lv.start_at, lv.end_at, day_start, day_end)
                            if ov > 0:
                                mins = min(ov, t_rule.standard_daily_minutes)
                                if lv.leave_type == LeaveType.PLANNED:
                                    extra_paid_leave += mins
                                else:
                                    extra_unpaid_leave += mins
                cur_day += timedelta(days=1)

            line = existing_lines.get(emp.id)
            if line is None:
                line = TimesheetLine(period_id=period.id, employee_id=emp.id)
                self.db.add(line)

            line.standard_minutes = standard_minutes
            line.actual_worked_minutes = sum(e.actual_worked_minutes for e in emp_entries)
            line.regular_minutes = sum(e.regular_minutes for e in emp_entries)
            line.paid_leave_minutes = sum(e.paid_leave_minutes for e in emp_entries) + extra_paid_leave
            line.unpaid_leave_minutes = sum(e.unpaid_leave_minutes for e in emp_entries) + extra_unpaid_leave
            line.night_minutes = sum(e.night_minutes for e in emp_entries)
            line.ot_weekday_minutes = sum(e.ot_weekday_minutes for e in emp_entries)
            line.ot_weekend_minutes = sum(e.ot_weekend_minutes for e in emp_entries)
            line.ot_holiday_minutes = sum(e.ot_holiday_minutes for e in emp_entries)
            line.ot_night_weekday_minutes = sum(e.ot_night_weekday_minutes for e in emp_entries)
            line.ot_night_weekend_minutes = sum(e.ot_night_weekend_minutes for e in emp_entries)
            line.ot_night_holiday_minutes = sum(e.ot_night_holiday_minutes for e in emp_entries)
            line.pending_ot_minutes = sum(e.pending_ot_minutes for e in emp_entries)
            line.late_minutes = sum(e.late_minutes for e in emp_entries)
            line.early_leave_minutes = sum(e.early_leave_minutes for e in emp_entries)
            line.unresolved_anomalies = sum(1 for e in emp_entries if e.anomaly_code and not e.anomaly_resolved)
            line.snapshot_meta = {
                "days_in_month": days_in_month,
                "reconciled_at": current_time.isoformat(),
                "extra_paid_leave_minutes": extra_paid_leave,
                "extra_unpaid_leave_minutes": extra_unpaid_leave,
            }
            result_lines.append(line)

        for ee in existing_entries:
            if ee.id not in touched_entry_ids:
                self.db.delete(ee)

        period.revision += 1
        self.ops_repo.save_idempotency(
            actor.id,
            idem_route,
            idem_key,
            idem_hash,
            200,
            {"period_id": str(period.id), "line_count": len(result_lines)},
        )
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="TIMESHEET_PERIOD_RECONCILED",
                entity_type="timesheet_period",
                entity_id=period.id,
                after_state={"line_count": len(result_lines), "revision": period.revision},
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        self.db.commit()
        for ln in result_lines:
            self.db.refresh(ln)
        return result_lines

    def list_entries(
        self,
        actor: User,
        period_id: UUID,
        *,
        limit: int = 1000,
        offset: int = 0,
    ) -> list[AttendanceEntry]:
        query = scope_attendance_query(
            select(AttendanceEntry).where(AttendanceEntry.period_id == period_id),
            actor,
            AttendanceEntry,
            AttendanceEntry.work_date,
        )
        return list(
            self.db.scalars(
                query.order_by(AttendanceEntry.work_date.asc()).limit(limit).offset(offset)
            )
        )

    def list_lines(
        self,
        actor: User,
        period_id: UUID,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[TimesheetLine]:
        if actor.role not in {UserRole.HR, UserRole.MANAGER, UserRole.EMPLOYEE}:
            raise ForbiddenError("Không có quyền xem tổng hợp bảng công.")
        query = select(TimesheetLine).where(TimesheetLine.period_id == period_id)
        if actor.role == UserRole.EMPLOYEE:
            query = scope_attendance_query(query, actor, TimesheetLine, TimesheetLine.created_at)
        return list(self.db.scalars(query.limit(limit).offset(offset)))

    def confirm_entry(
        self,
        actor: User,
        entry_id: UUID,
        payload: AttendanceEntryConfirm | None = None,
        meta: RequestMeta | None = None,
    ) -> AttendanceEntry:
        if actor.role not in {UserRole.TEAM_LEAD, UserRole.MANAGER}:
            raise ForbiddenError("Chỉ Tổ trưởng hoặc Quản lý mới được xác nhận chấm công.")
        payload = payload or AttendanceEntryConfirm()
        query = scope_attendance_query(
            select(AttendanceEntry).where(AttendanceEntry.id == entry_id),
            actor,
            AttendanceEntry,
            AttendanceEntry.work_date,
        )
        entry = self.db.scalar(query)
        if not entry:
            raise NotFoundError("Không tìm thấy dòng chấm công.")
        period = lock_open_period(self.db, entry.work_date, entry.period_id)
        entry = self.db.scalar(query.with_for_update().execution_options(populate_existing=True))
        if not entry:
            raise ConflictError("Dòng công đã được đối soát lại; vui lòng tải lại.")

        before = {
            "anomaly_resolved": entry.anomaly_resolved,
            "ot_approved": entry.ot_approved,
            "pending_ot_minutes": entry.pending_ot_minutes,
            "actual_worked_minutes": entry.actual_worked_minutes,
        }
        now = now_utc()
        if actor.role == UserRole.TEAM_LEAD:
            entry.confirmed_by_lead_id = actor.id
            entry.confirmed_by_lead_role = actor.role.value
            entry.confirmed_by_lead_at = now
            if payload.note:
                entry.resolution_note = payload.note.strip()
        else:
            entry.confirmed_by_manager_id = actor.id
            entry.confirmed_by_manager_at = now
            if payload.approve_ot:
                entry.ot_approved = True
                entry.ot_confirmed_by_id = actor.id
                entry.ot_confirmed_at = now
                if period is not None:
                    recalculate_single_entry(self.db, period, entry)
            if entry.anomaly_code is not None:
                if (
                    entry.anomaly_code in MINUTE_AFFECTING_ANOMALIES
                    and entry.actual_worked_minutes == 0
                    and (not payload.note or not payload.note.strip())
                ):
                    raise BusinessRuleError(
                        "ERR_RESOLUTION_NOTE_REQUIRED",
                        "Ngoại lệ ảnh hưởng số công đang bằng 0 phút; cần duyệt giải trình bổ sung giờ hoặc nhập lý do xác nhận 0 công.",
                    )
                entry.anomaly_resolved = True
                if payload.note:
                    entry.resolution_note = payload.note.strip()

        if period is not None:
            refresh_employee_timesheet_line(self.db, period, entry.employee_id)

        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="ATTENDANCE_ENTRY_CONFIRMED",
                entity_type="attendance_entry",
                entity_id=entry.id,
                before_state=before,
                after_state={
                    "anomaly_resolved": entry.anomaly_resolved,
                    "ot_approved": entry.ot_approved,
                    "pending_ot_minutes": entry.pending_ot_minutes,
                    "resolution_note": entry.resolution_note,
                    "role": actor.role.value,
                },
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        self.db.commit()
        self.db.refresh(entry)
        return entry

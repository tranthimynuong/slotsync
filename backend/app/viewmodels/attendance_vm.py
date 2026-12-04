from calendar import monthrange
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from math import asin, cos, radians, sin, sqrt
from uuid import UUID

from sqlalchemy import delete, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import VN_TZ, now_utc, overlap_minutes, to_vn
from app.models.enums import AuditScope, EmployeeStatus, LeaveStatus, ScheduleStatus, UserRole
from app.models.hr import Employee, Team
from app.models.identity import User
from app.models.operations import AuditLog
from app.models.payroll import (
    AttendanceAdjustment,
    AttendanceEntry,
    AttendanceEvent,
    AttendanceGeofence,
    EmploymentTerm,
    TimesheetLine,
    TimesheetPeriod,
)
from app.models.planning import AnnualPlanRule
from app.models.requests import LeaveRequest
from app.models.scheduling import Assignment, ScheduleVersion
from app.scheduling.attendance_engine import EmploymentTermRule, reconcile_shift_attendance
from app.schemas.attendance import (
    AttendanceAdjustmentCreate,
    AttendanceAdjustmentDecision,
    AttendanceEventCreate,
    EmployeePunch,
    EmploymentTermCreate,
    GeofenceConfig,
    TimesheetPeriodAction,
    TimesheetPeriodCreate,
)


class AttendanceViewModel:
    def __init__(self, db: Session) -> None:
        self.db = db

    def get_geofence(self, actor: User) -> AttendanceGeofence | None:
        return self.db.scalar(select(AttendanceGeofence).where(AttendanceGeofence.is_active.is_(True)))

    def configure_geofence(self, actor: User, payload: GeofenceConfig) -> AttendanceGeofence:
        if actor.role != UserRole.HR:
            raise ForbiddenError()
        self.db.execute(text("SELECT pg_advisory_xact_lock(70124)"))
        current = self.get_geofence(actor)
        if current:
            current.is_active = False
            self.db.flush()
        row = AttendanceGeofence(**payload.model_dump(), is_active=True, created_by=actor.id)
        self.db.add(row)
        self.db.flush()
        self.db.add(AuditLog(actor_user_id=actor.id, audit_scope=AuditScope.ATTENDANCE,
                             action="ATTENDANCE_GEOFENCE_CONFIGURED", entity_type="attendance_geofence",
                             entity_id=row.id, after_state={"name": row.name, "radius_m": row.radius_m}))
        self.db.commit()
        self.db.refresh(row)
        return row

    def punch(self, actor: User, payload: EmployeePunch) -> AttendanceEvent:
        emp = self.db.scalar(select(Employee).where(Employee.user_id == actor.id))
        if not emp or emp.status != EmployeeStatus.ACTIVE:
            raise ForbiddenError("Tài khoản chưa liên kết nhân viên đang làm việc.")
        fence = self.get_geofence(actor)
        if not fence:
            raise BusinessRuleError("ERR_GEOFENCE_NOT_CONFIGURED", "HR chưa cấu hình khuôn viên chấm công.")
        if payload.accuracy_m > fence.max_accuracy_m:
            raise BusinessRuleError("ERR_LOCATION_ACCURACY", "Vị trí chưa đủ chính xác. Hãy bật vị trí chính xác và thử lại.")
        lat1, lon1, lat2, lon2 = map(radians, (payload.latitude, payload.longitude, fence.latitude, fence.longitude))
        hav = sin((lat2 - lat1) / 2) ** 2 + cos(lat1) * cos(lat2) * sin((lon2 - lon1) / 2) ** 2
        distance_m = 2 * 6371000 * asin(min(1, sqrt(hav)))
        if distance_m + payload.accuracy_m > fence.radius_m:
            raise BusinessRuleError("ERR_OUTSIDE_GEOFENCE", "Bạn cần ở trong khuôn viên công xưởng để chấm công.")
        now = now_utc()
        self.db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:employee_key))"), {"employee_key": str(emp.id)})
        from app.models.shifts import ShiftInstance
        shift = self.db.scalar(
            select(ShiftInstance).join(Assignment, Assignment.shift_id == ShiftInstance.id)
            .join(ScheduleVersion, Assignment.version_id == ScheduleVersion.id)
            .where(Assignment.employee_id == emp.id, ScheduleVersion.status == ScheduleStatus.PUBLISHED,
                   ShiftInstance.start_at <= now + (timedelta(minutes=90) if payload.event_type == "CHECK_IN" else timedelta()),
                   ShiftInstance.end_at >= now - (timedelta(hours=3) if payload.event_type == "CHECK_OUT" else timedelta()))
            .order_by(ShiftInstance.start_at.desc()).limit(1)
        )
        if not shift:
            raise BusinessRuleError("ERR_NO_SCHEDULED_SHIFT", "Không có ca đã công bố gần thời điểm này. Liên hệ HR nếu lịch chưa đúng.")
        last = self.db.scalar(select(AttendanceEvent).where(
            AttendanceEvent.employee_id == emp.id,
            AttendanceEvent.occurred_at >= shift.start_at - timedelta(minutes=90),
            AttendanceEvent.occurred_at <= shift.end_at + timedelta(hours=3),
            AttendanceEvent.source == "EMPLOYEE_GEOFENCE",
        ).order_by(AttendanceEvent.occurred_at.desc()).limit(1))
        if payload.event_type == "CHECK_IN" and last and last.event_type == "CHECK_IN":
            raise ConflictError("Bạn đã check-in ca này. Chỉ có thể check-out tiếp theo.")
        if payload.event_type == "CHECK_IN" and last and last.event_type == "CHECK_OUT":
            raise ConflictError("Ca này đã check-out. Vui lòng gửi giải trình nếu cần sửa công.")
        if payload.event_type == "CHECK_OUT" and (not last or last.event_type != "CHECK_IN"):
            raise BusinessRuleError("ERR_CHECK_IN_REQUIRED", "Cần check-in trước khi check-out.")
        row = AttendanceEvent(employee_id=emp.id, event_type=payload.event_type, occurred_at=now,
                              source="EMPLOYEE_GEOFENCE", created_by=actor.id,
                              raw_payload={"accuracy_m": payload.accuracy_m, "distance_m": round(distance_m),
                                           "geofence_id": str(fence.id), "shift_id": str(shift.id)})
        self.db.add(row)
        self.db.flush()
        self.db.add(AuditLog(actor_user_id=actor.id, audit_scope=AuditScope.ATTENDANCE,
                             action="EMPLOYEE_" + payload.event_type, entity_type="attendance_event",
                             entity_id=row.id, after_state={"employee_id": str(emp.id), "shift_id": str(shift.id)}))
        self.db.commit()
        self.db.refresh(row)
        return row

    # ---- Employment Terms (HR) ----
    def list_employment_terms(self, actor: User, employee_id: UUID | None = None) -> list[EmploymentTerm]:
        query = select(EmploymentTerm)
        if actor.role == UserRole.EMPLOYEE:
            emp = self.db.scalar(select(Employee).where(Employee.user_id == actor.id))
            if not emp:
                return []
            query = query.where(EmploymentTerm.employee_id == emp.id)
        elif actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR hoặc chính nhân viên mới được xem điều khoản hợp đồng.")
        elif employee_id is not None:
            query = query.where(EmploymentTerm.employee_id == employee_id)
        return list(self.db.scalars(query.order_by(EmploymentTerm.effective_from.desc())))

    def create_employment_term(self, actor: User, payload: EmploymentTermCreate) -> EmploymentTerm:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được cấu hình điều khoản nhân sự.")
        if not self.db.get(Employee, payload.employee_id):
            raise NotFoundError("Không tìm thấy nhân viên.")
        row = EmploymentTerm(**payload.model_dump(), created_by=actor.id)
        self.db.add(row)
        try:
            self.db.flush()
        except IntegrityError as exc:
            self.db.rollback()
            raise ConflictError("Khoảng hiệu lực điều khoản hợp đồng bị chồng lấn với bản ghi hiện có.") from exc
        self.db.add(AuditLog(
            actor_user_id=actor.id,
            audit_scope=AuditScope.HR_MASTER,
            action="EMPLOYMENT_TERM_CREATED",
            entity_type="employment_term",
            entity_id=row.id,
            after_state={"employee_id": str(row.employee_id), "effective_from": row.effective_from.isoformat()},
        ))
        self.db.commit()
        self.db.refresh(row)
        return row

    # ---- Attendance Events (Immutable source records) ----
    def create_event(self, actor: User, payload: AttendanceEventCreate) -> AttendanceEvent:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được ghi nhận/import sự kiện chấm công gốc.")
        if payload.source == "EMPLOYEE_GEOFENCE":
            raise BusinessRuleError("ERR_INVALID_SOURCE", "Nguồn check-in này chỉ do hệ thống ghi nhận từ tài khoản nhân viên.")
        if not self.db.get(Employee, payload.employee_id):
            raise NotFoundError("Không tìm thấy nhân viên.")
        row = AttendanceEvent(**payload.model_dump(), created_by=actor.id)
        self.db.add(row)
        try:
            self.db.flush()
        except IntegrityError as exc:
            self.db.rollback()
            raise ConflictError("Sự kiện chấm công bị trùng external_event_id.") from exc
        self.db.add(AuditLog(
            actor_user_id=actor.id,
            audit_scope=AuditScope.ATTENDANCE,
            action="ATTENDANCE_EVENT_RECORDED",
            entity_type="attendance_event",
            entity_id=row.id,
            after_state={
                "employee_id": str(row.employee_id),
                "event_type": row.event_type,
                "occurred_at": row.occurred_at.isoformat(),
                "source": row.source,
            },
        ))
        self.db.commit()
        self.db.refresh(row)
        return row

    def list_events(self, actor: User, employee_id: UUID | None = None, month: date | None = None) -> list[AttendanceEvent]:
        query = select(AttendanceEvent)
        if actor.role == UserRole.EMPLOYEE:
            emp = self.db.scalar(select(Employee).where(Employee.user_id == actor.id))
            if not emp:
                return []
            query = query.where(AttendanceEvent.employee_id == emp.id)
        elif employee_id is not None:
            query = query.where(AttendanceEvent.employee_id == employee_id)
        if month is not None:
            m_start = datetime.combine(date(month.year, month.month, 1), time.min, tzinfo=VN_TZ)
            last_day = monthrange(month.year, month.month)[1]
            m_end = datetime.combine(date(month.year, month.month, last_day) + timedelta(days=1), time.min, tzinfo=VN_TZ)
            query = query.where(AttendanceEvent.occurred_at >= m_start, AttendanceEvent.occurred_at < m_end)
        return list(self.db.scalars(query.order_by(AttendanceEvent.occurred_at.desc())))

    # ---- Timesheet Periods & Reconciliation ----
    def list_periods(self) -> list[TimesheetPeriod]:
        return list(self.db.scalars(select(TimesheetPeriod).order_by(TimesheetPeriod.period_month.desc())))

    def create_period(self, actor: User, payload: TimesheetPeriodCreate) -> TimesheetPeriod:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được mở kỳ bảng công.")
        existing = self.db.scalar(select(TimesheetPeriod).where(TimesheetPeriod.period_month == payload.period_month))
        if existing:
            raise ConflictError("Kỳ bảng công của tháng này đã tồn tại.")
        row = TimesheetPeriod(period_month=payload.period_month, note=payload.note, created_by=actor.id)
        self.db.add(row)
        self.db.commit()
        self.db.refresh(row)
        return row

    def reconcile_period(self, actor: User, period_id: UUID) -> list[TimesheetLine]:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được chạy đối soát bảng công.")
        period = self.db.get(TimesheetPeriod, period_id, with_for_update=True)
        if not period:
            raise NotFoundError("Không tìm thấy kỳ bảng công.")
        if period.status == "LOCKED":
            raise BusinessRuleError("ERR_TIMESHEET_LOCKED", "Bảng công đã khóa; không thể đối soát ghi đè trực tiếp.")

        m_first = period.period_month
        days_in_month = monthrange(m_first.year, m_first.month)[1]
        m_last = date(m_first.year, m_first.month, days_in_month)
        period_start_vn = datetime.combine(m_first, time.min, tzinfo=VN_TZ)
        period_end_vn = datetime.combine(m_last + timedelta(days=1), time.min, tzinfo=VN_TZ)

        # Holidays from annual_plan_rules
        holiday_rules = list(self.db.scalars(select(AnnualPlanRule).where(
            AnnualPlanRule.kind == "HOLIDAY",
            AnnualPlanRule.start_date <= m_last,
            AnnualPlanRule.end_date >= m_first,
        )))
        holidays: set[date] = set()
        for hr_rule in holiday_rules:
            d = max(hr_rule.start_date, m_first)
            end_d = min(hr_rule.end_date, m_last)
            while d <= end_d:
                holidays.add(d)
                d += timedelta(days=1)

        employees = list(self.db.scalars(select(Employee).where(Employee.status == EmployeeStatus.ACTIVE)))
        terms = list(self.db.scalars(select(EmploymentTerm).where(
            EmploymentTerm.effective_from <= m_last,
            (EmploymentTerm.effective_to.is_(None) | (EmploymentTerm.effective_to >= m_first)),
        )))
        terms_by_emp: dict[UUID, list[EmploymentTerm]] = defaultdict(list)
        for t in terms:
            terms_by_emp[t.employee_id].append(t)

        # Published assignments overlapping this month
        published_asgns = list(self.db.scalars(select(Assignment).join(
            ScheduleVersion, Assignment.version_id == ScheduleVersion.id
        ).where(
            ScheduleVersion.status == ScheduleStatus.PUBLISHED,
            Assignment.start_at < period_end_vn,
            Assignment.end_at > period_start_vn,
        )))
        # Group contiguous segments of same (employee, shift) into full scheduled shift
        shift_asgns: dict[tuple[UUID, UUID], list[Assignment]] = defaultdict(list)
        for a in published_asgns:
            shift_asgns[(a.employee_id, a.shift_id)].append(a)

        # Attendance events in window (+/- 14h buffer for cross-midnight shifts)
        events = list(self.db.scalars(select(AttendanceEvent).where(
            AttendanceEvent.occurred_at >= period_start_vn - timedelta(hours=14),
            AttendanceEvent.occurred_at <= period_end_vn + timedelta(hours=14),
        ).order_by(AttendanceEvent.occurred_at.asc())))
        events_by_emp: dict[UUID, list[AttendanceEvent]] = defaultdict(list)
        for ev in events:
            events_by_emp[ev.employee_id].append(ev)

        # Approved leaves in month
        leaves = list(self.db.scalars(select(LeaveRequest).where(
            LeaveRequest.status == LeaveStatus.APPROVED,
            LeaveRequest.start_at < period_end_vn,
            LeaveRequest.end_at > period_start_vn,
        )))
        leaves_by_emp: dict[UUID, list[LeaveRequest]] = defaultdict(list)
        for lv in leaves:
            leaves_by_emp[lv.employee_id].append(lv)

        # Clear previous draft entries & lines for this open period
        self.db.execute(delete(AttendanceEntry).where(AttendanceEntry.period_id == period.id))
        self.db.execute(delete(TimesheetLine).where(TimesheetLine.period_id == period.id))
        self.db.flush()

        def resolve_term(emp_id: UUID, work_day: date) -> EmploymentTermRule:
            for t in terms_by_emp.get(emp_id, []):
                if t.effective_from <= work_day and (t.effective_to is None or t.effective_to >= work_day):
                    return EmploymentTermRule(
                        standard_daily_minutes=t.standard_daily_minutes,
                        shift_break_minutes=t.shift_break_minutes,
                        max_regular_shift_minutes=t.max_regular_shift_minutes,
                        weekly_rest_weekday=t.weekly_rest_weekday,
                        is_paid_break=t.is_paid_break,
                    )
            return EmploymentTermRule()

        result_lines: list[TimesheetLine] = []
        current_time = now_utc()
        is_open_current_month = period.status == "OPEN" and m_first <= to_vn(current_time).date() <= m_last
        for emp in employees:
            emp_events = list(events_by_emp.get(emp.id, []))
            used_event_ids: set[UUID] = set()
            emp_entries: list[AttendanceEntry] = []

            # Reconcile each published shift of this employee
            emp_shifts = [(sid, asgns) for (eid, sid), asgns in shift_asgns.items() if eid == emp.id]
            for sid, asgns in emp_shifts:
                s_start = min(a.start_at for a in asgns)
                s_end = max(a.end_at for a in asgns)
                if is_open_current_month and s_end > current_time:
                    # A future or ongoing shift is not an absence in a live month.
                    continue
                work_day = to_vn(s_start).date()
                if work_day < m_first or work_day > m_last:
                    # Still include if shift spills into this month
                    if overlap_minutes(s_start, s_end, period_start_vn, period_end_vn) <= 0:
                        continue
                    work_day = max(m_first, min(m_last, work_day))

                # Match nearest CHECK_IN within [-4h, +6h] of s_start, CHECK_OUT within [-6h, +6h] of s_end
                ci_ev = next(
                    (e for e in emp_events if e.id not in used_event_ids and e.event_type == "CHECK_IN"
                     and s_start - timedelta(hours=4) <= e.occurred_at <= s_start + timedelta(hours=6)),
                    None,
                )
                co_ev = next(
                    (e for e in emp_events if e.id not in used_event_ids and e.event_type == "CHECK_OUT"
                     and s_end - timedelta(hours=6) <= e.occurred_at <= s_end + timedelta(hours=6)
                     and (ci_ev is None or e.occurred_at > ci_ev.occurred_at)),
                    None,
                )
                if ci_ev:
                    used_event_ids.add(ci_ev.id)
                if co_ev:
                    used_event_ids.add(co_ev.id)

                term_rule = resolve_term(emp.id, work_day)
                is_sched_ot = all(a.overtime_minutes > 0 for a in asgns)
                rec = reconcile_shift_attendance(
                    scheduled_start=s_start,
                    scheduled_end=s_end,
                    check_in=ci_ev.occurred_at if ci_ev else None,
                    check_out=co_ev.occurred_at if co_ev else None,
                    term=term_rule,
                    holidays=holidays,
                    is_scheduled_ot=is_sched_ot,
                    period_start=period_start_vn,
                    period_end=period_end_vn,
                )
                entry = AttendanceEntry(
                    period_id=period.id,
                    employee_id=emp.id,
                    work_date=work_day,
                    shift_id=sid,
                    assignment_id=asgns[0].id,
                    check_in_event_id=ci_ev.id if ci_ev else None,
                    check_out_event_id=co_ev.id if co_ev else None,
                    check_in_at=ci_ev.occurred_at if ci_ev else None,
                    check_out_at=co_ev.occurred_at if co_ev else None,
                    scheduled_minutes=rec.scheduled_minutes,
                    break_minutes=rec.break_minutes,
                    actual_worked_minutes=rec.actual_worked_minutes,
                    regular_minutes=rec.regular_minutes,
                    night_minutes=rec.night_minutes,
                    ot_weekday_minutes=rec.ot_weekday_minutes,
                    ot_weekend_minutes=rec.ot_weekend_minutes,
                    ot_holiday_minutes=rec.ot_holiday_minutes,
                    ot_night_weekday_minutes=rec.ot_night_weekday_minutes,
                    ot_night_weekend_minutes=rec.ot_night_weekend_minutes,
                    ot_night_holiday_minutes=rec.ot_night_holiday_minutes,
                    late_minutes=rec.late_minutes,
                    early_leave_minutes=rec.early_leave_minutes,
                    anomaly_code=rec.anomaly_code,
                )
                self.db.add(entry)
                emp_entries.append(entry)

            # Calculate monthly standard minutes from employee's actual calendar days minus weekly rest days
            standard_minutes = 0
            cur_day = m_first
            while cur_day <= m_last:
                t_rule = resolve_term(emp.id, cur_day)
                if cur_day.isoweekday() != t_rule.weekly_rest_weekday:
                    standard_minutes += t_rule.standard_daily_minutes
                cur_day += timedelta(days=1)

            # Paid leave minutes (PLANNED leaves in month)
            paid_leave_mins = 0
            for lv in leaves_by_emp.get(emp.id, []):
                ov = overlap_minutes(lv.start_at, lv.end_at, period_start_vn, period_end_vn)
                if ov > 0:
                    paid_leave_mins += min(ov, resolve_term(emp.id, to_vn(lv.start_at).date()).standard_daily_minutes)

            line = TimesheetLine(
                period_id=period.id,
                employee_id=emp.id,
                standard_minutes=standard_minutes,
                actual_worked_minutes=sum(e.actual_worked_minutes for e in emp_entries),
                regular_minutes=sum(e.regular_minutes for e in emp_entries),
                paid_leave_minutes=paid_leave_mins,
                unpaid_leave_minutes=sum(e.unpaid_leave_minutes for e in emp_entries),
                night_minutes=sum(e.night_minutes for e in emp_entries),
                ot_weekday_minutes=sum(e.ot_weekday_minutes for e in emp_entries),
                ot_weekend_minutes=sum(e.ot_weekend_minutes for e in emp_entries),
                ot_holiday_minutes=sum(e.ot_holiday_minutes for e in emp_entries),
                ot_night_weekday_minutes=sum(e.ot_night_weekday_minutes for e in emp_entries),
                ot_night_weekend_minutes=sum(e.ot_night_weekend_minutes for e in emp_entries),
                ot_night_holiday_minutes=sum(e.ot_night_holiday_minutes for e in emp_entries),
                late_minutes=sum(e.late_minutes for e in emp_entries),
                early_leave_minutes=sum(e.early_leave_minutes for e in emp_entries),
                unresolved_anomalies=sum(1 for e in emp_entries if e.anomaly_code and not e.anomaly_resolved),
                snapshot_meta={"days_in_month": days_in_month, "reconciled_at": now_utc().isoformat()},
            )
            self.db.add(line)
            result_lines.append(line)

        period.revision += 1
        self.db.commit()
        for ln in result_lines:
            self.db.refresh(ln)
        return result_lines

    def list_entries(self, actor: User, period_id: UUID) -> list[AttendanceEntry]:
        query = select(AttendanceEntry).where(AttendanceEntry.period_id == period_id)
        if actor.role == UserRole.EMPLOYEE:
            emp = self.db.scalar(select(Employee).where(Employee.user_id == actor.id))
            if not emp:
                return []
            query = query.where(AttendanceEntry.employee_id == emp.id)
        elif actor.role == UserRole.TEAM_LEAD:
            team_ids = list(self.db.scalars(select(Team.id).where(Team.lead_user_id == actor.id)))
            emp_ids = list(self.db.scalars(select(Employee.id).where(Employee.team_id.in_(team_ids)))) if team_ids else []
            if not emp_ids:
                return []
            query = query.where(AttendanceEntry.employee_id.in_(emp_ids))
        return list(self.db.scalars(query.order_by(AttendanceEntry.work_date.asc())))

    def list_lines(self, actor: User, period_id: UUID) -> list[TimesheetLine]:
        query = select(TimesheetLine).where(TimesheetLine.period_id == period_id)
        if actor.role == UserRole.EMPLOYEE:
            emp = self.db.scalar(select(Employee).where(Employee.user_id == actor.id))
            if not emp:
                return []
            query = query.where(TimesheetLine.employee_id == emp.id)
        return list(self.db.scalars(query))

    def confirm_entry(self, actor: User, entry_id: UUID) -> AttendanceEntry:
        if actor.role not in {UserRole.TEAM_LEAD, UserRole.SHIFT_LEAD, UserRole.MANAGER}:
            raise ForbiddenError("Chỉ Tổ trưởng, Trưởng ca hoặc Quản lý mới được xác nhận chấm công.")
        entry = self.db.get(AttendanceEntry, entry_id, with_for_update=True)
        if not entry:
            raise NotFoundError("Không tìm thấy dòng chấm công.")
        now = now_utc()
        if actor.role in {UserRole.TEAM_LEAD, UserRole.SHIFT_LEAD}:
            entry.confirmed_by_lead_id = actor.id
            entry.confirmed_by_lead_at = now
        else:
            entry.confirmed_by_manager_id = actor.id
            entry.confirmed_by_manager_at = now
            entry.anomaly_resolved = True
        self.db.commit()
        self.db.refresh(entry)
        return entry

    # ---- Attendance Adjustments (with HR self-approval guard) ----
    def create_adjustment(self, actor: User, payload: AttendanceAdjustmentCreate) -> AttendanceAdjustment:
        if actor.role == UserRole.EMPLOYEE:
            emp = self.db.scalar(select(Employee).where(Employee.user_id == actor.id))
            if not emp:
                raise BusinessRuleError("ERR_NO_EMPLOYEE", "Tài khoản chưa liên kết hồ sơ nhân viên.")
            emp_id = emp.id
        elif actor.role == UserRole.HR:
            if not payload.employee_id:
                raise BusinessRuleError("ERR_EMPLOYEE_REQUIRED", "Cần chỉ định employee_id.")
            emp_id = payload.employee_id
        else:
            raise ForbiddenError("Chỉ nhân viên hoặc HR mới được tạo yêu cầu điều chỉnh chấm công.")
        row = AttendanceAdjustment(
            entry_id=payload.entry_id,
            employee_id=emp_id,
            work_date=payload.work_date,
            requested_check_in=payload.requested_check_in,
            requested_check_out=payload.requested_check_out,
            reason=payload.reason.strip(),
            requested_by=actor.id,
        )
        self.db.add(row)
        self.db.commit()
        self.db.refresh(row)
        return row

    def list_adjustments(self, actor: User) -> list[AttendanceAdjustment]:
        query = select(AttendanceAdjustment)
        if actor.role == UserRole.EMPLOYEE:
            emp = self.db.scalar(select(Employee).where(Employee.user_id == actor.id))
            if not emp:
                return []
            query = query.where(AttendanceAdjustment.employee_id == emp.id)
        return list(self.db.scalars(query.order_by(AttendanceAdjustment.created_at.desc())))

    def decide_adjustment(self, actor: User, adjustment_id: UUID, payload: AttendanceAdjustmentDecision) -> AttendanceAdjustment:
        if actor.role not in {UserRole.HR, UserRole.MANAGER}:
            raise ForbiddenError("Chỉ HR hoặc MANAGER mới được duyệt giải trình chấm công.")
        row = self.db.get(AttendanceAdjustment, adjustment_id, with_for_update=True)
        if not row:
            raise NotFoundError("Không tìm thấy yêu cầu giải trình chấm công.")
        if row.status != "PENDING":
            raise ConflictError("Yêu cầu giải trình này đã được xử lý.")
        # Section 3.7.1: HR cannot self-approve their own adjustment; MANAGER approves instead
        if row.requested_by == actor.id:
            raise ForbiddenError("Không được tự phê duyệt yêu cầu điều chỉnh công do chính mình tạo (cần MANAGER duyệt thay).")
        row.status = "APPROVED" if payload.approved else "REJECTED"
        row.reviewed_by = actor.id
        row.reviewed_at = now_utc()
        row.review_note = payload.note
        if payload.approved:
            if row.requested_check_in:
                self.db.add(AttendanceEvent(
                    employee_id=row.employee_id, event_type="CHECK_IN",
                    occurred_at=row.requested_check_in, source="ADJUSTMENT",
                    note=f"Approved adjustment {row.id}: {row.reason}", created_by=actor.id,
                ))
            if row.requested_check_out:
                self.db.add(AttendanceEvent(
                    employee_id=row.employee_id, event_type="CHECK_OUT",
                    occurred_at=row.requested_check_out, source="ADJUSTMENT",
                    note=f"Approved adjustment {row.id}: {row.reason}", created_by=actor.id,
                ))
            if row.entry_id:
                entry = self.db.get(AttendanceEntry, row.entry_id)
                if entry:
                    entry.anomaly_resolved = True
        self.db.add(AuditLog(
            actor_user_id=actor.id,
            audit_scope=AuditScope.ATTENDANCE,
            action="ATTENDANCE_ADJUSTMENT_DECIDED",
            entity_type="attendance_adjustment",
            entity_id=row.id,
            after_state={"status": row.status, "note": payload.note},
        ))
        self.db.commit()
        self.db.refresh(row)
        return row

    def submit_period_review(self, actor: User, period_id: UUID, payload: TimesheetPeriodAction) -> TimesheetPeriod:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được chuyển bảng công sang REVIEW.")
        period = self.db.get(TimesheetPeriod, period_id, with_for_update=True)
        if not period:
            raise NotFoundError("Không tìm thấy kỳ bảng công.")
        if period.status != "OPEN":
            raise BusinessRuleError("ERR_TIMESHEET_STATE", "Chỉ bảng công OPEN mới chuyển sang REVIEW.")
        if period.revision != payload.revision:
            raise ConflictError("Kỳ bảng công đã thay đổi; vui lòng tải lại.")
        period.status = "REVIEW"
        period.note = payload.note or period.note
        period.revision += 1
        self.db.commit()
        self.db.refresh(period)
        return period

    def lock_period(self, actor: User, period_id: UUID, payload: TimesheetPeriodAction) -> TimesheetPeriod:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được khóa bảng công.")
        period = self.db.get(TimesheetPeriod, period_id, with_for_update=True)
        if not period:
            raise NotFoundError("Không tìm thấy kỳ bảng công.")
        if period.status not in {"OPEN", "REVIEW"}:
            raise BusinessRuleError("ERR_TIMESHEET_STATE", f"Không thể khóa bảng công từ trạng thái {period.status}.")
        if period.revision != payload.revision:
            raise ConflictError("Kỳ bảng công đã thay đổi; vui lòng tải lại.")
        unresolved = self.db.scalar(select(AttendanceEntry).where(
            AttendanceEntry.period_id == period.id,
            AttendanceEntry.anomaly_code.is_not(None),
            AttendanceEntry.anomaly_resolved.is_(False),
        ))
        if unresolved is not None:
            raise BusinessRuleError(
                "ERR_UNRESOLVED_ANOMALIES",
                "Còn ngoại lệ chấm công chưa được xử lý; không thể khóa bảng công.",
            )
        before_state = {"status": period.status, "revision": period.revision}
        period.status = "LOCKED"
        period.locked_by = actor.id
        period.locked_at = now_utc()
        period.note = payload.note or period.note
        period.revision += 1
        self.db.add(AuditLog(
            actor_user_id=actor.id,
            audit_scope=AuditScope.ATTENDANCE,
            action="TIMESHEET_PERIOD_LOCKED",
            entity_type="timesheet_period",
            entity_id=period.id,
            before_state=before_state,
            after_state={"status": period.status, "revision": period.revision},
        ))
        self.db.commit()
        self.db.refresh(period)
        return period

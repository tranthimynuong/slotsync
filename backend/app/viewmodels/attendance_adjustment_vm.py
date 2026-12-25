from datetime import date, datetime
from uuid import UUID

from sqlalchemy import or_, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import now_utc
from app.models.enums import AuditScope, ScheduleStatus, UserRole
from app.models.hr import Employee
from app.models.identity import User
from app.models.operations import AuditLog
from app.models.payroll import (
    AttendanceAdjustment,
    AttendanceEntry,
    AttendanceEvent,
    EmploymentTerm,
    TimesheetPeriod,
)
from app.models.scheduling import Assignment, ScheduleVersion
from app.models.shifts import ShiftInstance
from app.repositories.attendance_repo import AttendanceRepository
from app.scheduling.attendance_engine import reconcile_shift_attendance
from app.schemas.attendance import AttendanceAdjustmentCreate, AttendanceAdjustmentDecision
from app.viewmodels.timesheet_period_vm import (
    load_holidays,
    lock_open_period,
    month_bounds,
    recalculate_single_entry,
    refresh_employee_timesheet_line,
    resolve_term,
    scope_attendance_query,
)


class AttendanceAdjustmentViewModel:
    """Focused ViewModel for pre-lock and append-only post-lock attendance adjustment requests."""

    def __init__(self, db: Session) -> None:
        self.db = db
        self.att_repo = AttendanceRepository(db)

    def _get_period_for_date(self, work_date: date) -> TimesheetPeriod | None:
        return self.db.scalar(
            select(TimesheetPeriod).where(TimesheetPeriod.period_month == work_date.replace(day=1))
        )

    def create_adjustment(
        self,
        actor: User,
        payload: AttendanceAdjustmentCreate,
        meta: RequestMeta | None = None,
    ) -> AttendanceAdjustment:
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

        period = self._get_period_for_date(payload.work_date)
        if period and period.status == "APPROVED":
            raise BusinessRuleError(
                "ERR_TIMESHEET_APPROVED",
                "Bảng công đang ở trạng thái Đã duyệt; cần HR trả lại Nháp hoặc hoàn tất Khóa kỳ trước khi điều chỉnh.",
            )
        is_post_lock = bool(period and period.status == "LOCKED")
        if not is_post_lock:
            lock_open_period(self.db, payload.work_date)

        shift_id: UUID | None = None
        module_id: UUID | None = None
        if payload.entry_id:
            entry = self.db.get(AttendanceEntry, payload.entry_id)
            if not entry or entry.employee_id != emp_id or entry.work_date != payload.work_date:
                raise NotFoundError("Dòng công không thuộc nhân viên/ngày yêu cầu.")
            shift_id = entry.shift_id
            if entry.shift_id:
                sh = self.db.get(ShiftInstance, entry.shift_id)
                module_id = sh.module_id if sh else None
            if not is_post_lock:
                lock_open_period(self.db, entry.work_date, entry.period_id)

        row = AttendanceAdjustment(
            entry_id=payload.entry_id,
            period_id=period.id if period else None,
            shift_id=shift_id,
            module_id=module_id,
            employee_id=emp_id,
            work_date=payload.work_date,
            requested_check_in=payload.requested_check_in,
            requested_check_out=payload.requested_check_out,
            reason=payload.reason.strip(),
            is_post_lock=is_post_lock,
            requested_by=actor.id,
        )
        self.db.add(row)
        self.db.flush()
        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="ATTENDANCE_ADJUSTMENT_CREATED",
                entity_type="attendance_adjustment",
                entity_id=row.id,
                after_state={"employee_id": str(emp_id), "work_date": payload.work_date.isoformat(), "is_post_lock": is_post_lock},
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        self.db.commit()
        self.db.refresh(row)
        return row

    def list_adjustments(
        self,
        actor: User,
        period_id: UUID | None = None,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[AttendanceAdjustment]:
        query = scope_attendance_query(
            select(AttendanceAdjustment),
            actor,
            AttendanceAdjustment,
            AttendanceAdjustment.work_date,
        )
        if period_id is not None:
            period = self.db.get(TimesheetPeriod, period_id)
            if period is None:
                return []
            m_first, m_last, _, _, _ = month_bounds(period.period_month)
            query = query.where(
                or_(
                    AttendanceAdjustment.period_id == period.id,
                    (AttendanceAdjustment.work_date >= m_first) & (AttendanceAdjustment.work_date <= m_last),
                )
            )
        return list(
            self.db.scalars(
                query.order_by(AttendanceAdjustment.created_at.desc()).limit(limit).offset(offset)
            )
        )

    def decide_adjustment(
        self,
        actor: User,
        adjustment_id: UUID,
        payload: AttendanceAdjustmentDecision,
        meta: RequestMeta | None = None,
    ) -> AttendanceAdjustment:
        if actor.role not in {UserRole.HR, UserRole.MANAGER}:
            raise ForbiddenError("Chỉ HR hoặc MANAGER mới được duyệt giải trình chấm công.")
        row = self.att_repo.get_adjustment(adjustment_id, for_update=True)
        if not row:
            raise NotFoundError("Không tìm thấy yêu cầu giải trình chấm công.")

        target_period = self.db.get(TimesheetPeriod, row.period_id) if row.period_id else self._get_period_for_date(row.work_date)
        if payload.approved and target_period and target_period.status == "APPROVED":
            raise BusinessRuleError(
                "ERR_TIMESHEET_APPROVED",
                "Bảng công đang ở trạng thái Đã duyệt; cần HR trả lại Nháp hoặc hoàn tất Khóa kỳ trước khi duyệt điều chỉnh.",
            )
        is_post_lock = row.is_post_lock or bool(target_period and target_period.status == "LOCKED")

        if payload.approved and not is_post_lock:
            lock_open_period(self.db, row.work_date, target_period.id if target_period else None)

        row = self.db.scalar(
            select(AttendanceAdjustment)
            .where(AttendanceAdjustment.id == adjustment_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if row is None:
            raise NotFoundError("Không tìm thấy yêu cầu giải trình chấm công.")
        if row.status != "PENDING":
            raise ConflictError("Yêu cầu giải trình này đã được xử lý.")
        if row.requested_by == actor.id:
            raise ForbiddenError("Không được tự phê duyệt yêu cầu điều chỉnh công do chính mình tạo (cần MANAGER duyệt thay).")

        before_state: dict = {"status": row.status}
        after_state: dict = {"status": "APPROVED" if payload.approved else "REJECTED", "note": payload.note}

        row.status = "APPROVED" if payload.approved else "REJECTED"
        row.reviewed_by = actor.id
        row.reviewed_at = now_utc()
        row.review_note = payload.note.strip() if payload.note else None

        if payload.approved:
            if is_post_lock:
                row.is_post_lock = True
                if target_period is not None and row.period_id is None:
                    row.period_id = target_period.id
                orig: AttendanceEntry | None = None
                if row.entry_id:
                    orig = self.db.get(AttendanceEntry, row.entry_id)
                elif target_period is not None:
                    orig = self.db.scalar(
                        select(AttendanceEntry)
                        .where(
                            AttendanceEntry.period_id == target_period.id,
                            AttendanceEntry.employee_id == row.employee_id,
                            AttendanceEntry.work_date == row.work_date,
                        )
                        .limit(1)
                    )
                    if orig is not None:
                        row.entry_id = orig.id
                if orig is None or target_period is None:
                    raise BusinessRuleError(
                        "ERR_ADJUSTMENT_ENTRY",
                        "Điều chỉnh sau khóa cần gắn với một dòng công gốc hợp lệ trong kỳ đã khóa.",
                    )
                m_first, m_last, ps_vn, pe_vn, _ = month_bounds(target_period.period_month)
                holidays = load_holidays(self.db, m_first, m_last)
                terms = list(
                    self.db.scalars(
                        select(EmploymentTerm).where(
                            EmploymentTerm.employee_id == orig.employee_id,
                            EmploymentTerm.effective_from <= m_last,
                            EmploymentTerm.effective_to.is_(None) | (EmploymentTerm.effective_to >= m_first),
                        )
                    )
                )
                ot_intervals: list[tuple[datetime, datetime]] = []
                is_sched_ot = orig.shift_id is None
                if orig.shift_id is not None:
                    asgns = list(
                        self.db.scalars(
                            select(Assignment)
                            .join(ScheduleVersion, Assignment.version_id == ScheduleVersion.id)
                            .where(
                                ScheduleVersion.status == ScheduleStatus.PUBLISHED,
                                Assignment.employee_id == orig.employee_id,
                                Assignment.shift_id == orig.shift_id,
                            )
                        )
                    )
                    if asgns:
                        ot_intervals = [(a.start_at, a.end_at) for a in asgns if a.overtime_minutes > 0]
                        is_sched_ot = all(a.overtime_minutes > 0 for a in asgns)

                prior_adjs = list(
                    self.db.scalars(
                        select(AttendanceAdjustment)
                        .where(
                            AttendanceAdjustment.entry_id == orig.id,
                            AttendanceAdjustment.id != row.id,
                            AttendanceAdjustment.is_post_lock.is_(True),
                            AttendanceAdjustment.status == "APPROVED",
                        )
                        .order_by(AttendanceAdjustment.reviewed_at.asc(), AttendanceAdjustment.created_at.asc())
                    )
                )
                eff_ci = orig.check_in_at
                eff_co = orig.check_out_at
                prior_breakdown = {
                    "regular": 0,
                    "night": 0,
                    "ot_weekday": 0,
                    "ot_weekend": 0,
                    "ot_holiday": 0,
                    "ot_night_weekday": 0,
                    "ot_night_weekend": 0,
                    "ot_night_holiday": 0,
                }
                for pa in prior_adjs:
                    if pa.requested_check_in is not None:
                        eff_ci = pa.requested_check_in
                    if pa.requested_check_out is not None:
                        eff_co = pa.requested_check_out
                    bd = pa.delta_breakdown or {}
                    for k in prior_breakdown:
                        prior_breakdown[k] += int(bd.get(k, 0) or 0)

                rec = reconcile_shift_attendance(
                    scheduled_start=orig.scheduled_start_at,
                    scheduled_end=orig.scheduled_end_at,
                    check_in=row.requested_check_in or eff_ci,
                    check_out=row.requested_check_out or eff_co,
                    term=resolve_term(terms, orig.work_date),
                    holidays=holidays,
                    is_scheduled_ot=is_sched_ot,
                    ot_intervals=ot_intervals,
                    period_start=ps_vn,
                    period_end=pe_vn,
                )
                cumulative_delta = {
                    "regular": rec.regular_minutes - orig.regular_minutes,
                    "night": rec.night_minutes - orig.night_minutes,
                    "ot_weekday": rec.ot_weekday_minutes - orig.ot_weekday_minutes,
                    "ot_weekend": rec.ot_weekend_minutes - orig.ot_weekend_minutes,
                    "ot_holiday": rec.ot_holiday_minutes - orig.ot_holiday_minutes,
                    "ot_night_weekday": rec.ot_night_weekday_minutes - orig.ot_night_weekday_minutes,
                    "ot_night_weekend": rec.ot_night_weekend_minutes - orig.ot_night_weekend_minutes,
                    "ot_night_holiday": rec.ot_night_holiday_minutes - orig.ot_night_holiday_minutes,
                }
                breakdown = {k: cumulative_delta[k] - prior_breakdown[k] for k in cumulative_delta}
                orig_ot = (
                    orig.ot_weekday_minutes
                    + orig.ot_weekend_minutes
                    + orig.ot_holiday_minutes
                    + orig.ot_night_weekday_minutes
                    + orig.ot_night_weekend_minutes
                    + orig.ot_night_holiday_minutes
                )
                row.delta_regular_minutes = breakdown["regular"]
                row.delta_ot_minutes = sum(
                    breakdown[k]
                    for k in (
                        "ot_weekday",
                        "ot_weekend",
                        "ot_holiday",
                        "ot_night_weekday",
                        "ot_night_weekend",
                        "ot_night_holiday",
                    )
                )
                row.delta_breakdown = breakdown
                before_state["orig_regular_minutes"] = orig.regular_minutes
                before_state["orig_ot_minutes"] = orig_ot
                after_state["delta_regular_minutes"] = row.delta_regular_minutes
                after_state["delta_ot_minutes"] = row.delta_ot_minutes
                after_state["delta_breakdown"] = breakdown
                after_state["is_post_lock"] = True
            else:
                ci_event: AttendanceEvent | None = None
                co_event: AttendanceEvent | None = None
                if row.requested_check_in:
                    ci_event = AttendanceEvent(
                        employee_id=row.employee_id,
                        event_type="CHECK_IN",
                        occurred_at=row.requested_check_in,
                        source="ADJUSTMENT",
                        shift_id=row.shift_id,
                        module_id=row.module_id,
                        note=f"Approved adjustment {row.id}: {row.reason}",
                        created_by=actor.id,
                    )
                    self.db.add(ci_event)
                if row.requested_check_out:
                    co_event = AttendanceEvent(
                        employee_id=row.employee_id,
                        event_type="CHECK_OUT",
                        occurred_at=row.requested_check_out,
                        source="ADJUSTMENT",
                        shift_id=row.shift_id,
                        module_id=row.module_id,
                        note=f"Approved adjustment {row.id}: {row.reason}",
                        created_by=actor.id,
                    )
                    self.db.add(co_event)
                self.db.flush()

                entry: AttendanceEntry | None = None
                if row.entry_id:
                    entry = self.db.get(AttendanceEntry, row.entry_id)
                elif target_period is not None:
                    entry = self.db.scalar(
                        select(AttendanceEntry)
                        .where(
                            AttendanceEntry.period_id == target_period.id,
                            AttendanceEntry.employee_id == row.employee_id,
                            AttendanceEntry.work_date == row.work_date,
                        )
                        .limit(1)
                    )
                    if entry is not None:
                        row.entry_id = entry.id

                if entry is not None and target_period is not None:
                    before_state.update(
                        {
                            "check_in_at": entry.check_in_at.isoformat() if entry.check_in_at else None,
                            "check_out_at": entry.check_out_at.isoformat() if entry.check_out_at else None,
                            "actual_worked_minutes": entry.actual_worked_minutes,
                            "regular_minutes": entry.regular_minutes,
                            "pending_ot_minutes": entry.pending_ot_minutes,
                        }
                    )
                    self.db.flush()
                    try:
                        with self.db.begin_nested():
                            self.db.execute(text("SELECT slotsync.begin_adjustment_apply(:aid)"), {"aid": row.id})
                    except DBAPIError:
                        pass
                    if ci_event is not None:
                        entry.check_in_event_id = ci_event.id
                        entry.check_in_at = ci_event.occurred_at
                    if co_event is not None:
                        entry.check_out_event_id = co_event.id
                        entry.check_out_at = co_event.occurred_at
                    if ci_event is not None or co_event is not None:
                        entry.ot_approved = False
                        entry.ot_confirmed_by_id = None
                        entry.ot_confirmed_at = None
                    recalculate_single_entry(self.db, target_period, entry)
                    entry.anomaly_resolved = True
                    entry.resolution_note = payload.note.strip() if payload.note else row.reason
                    refresh_employee_timesheet_line(self.db, target_period, entry.employee_id)
                    after_state.update(
                        {
                            "check_in_at": entry.check_in_at.isoformat() if entry.check_in_at else None,
                            "check_out_at": entry.check_out_at.isoformat() if entry.check_out_at else None,
                            "actual_worked_minutes": entry.actual_worked_minutes,
                            "regular_minutes": entry.regular_minutes,
                            "pending_ot_minutes": entry.pending_ot_minutes,
                        }
                    )

        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="ATTENDANCE_ADJUSTMENT_DECIDED",
                entity_type="attendance_adjustment",
                entity_id=row.id,
                before_state=before_state,
                after_state=after_state,
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        self.db.commit()
        self.db.refresh(row)
        return row

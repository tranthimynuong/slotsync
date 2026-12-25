from calendar import monthrange
from datetime import date, datetime, time, timedelta
from uuid import UUID

from sqlalchemy import func, or_, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import VN_TZ, now_utc
from app.models.enums import AuditScope, ScheduleStatus, UserRole
from app.models.hr import Employee, EmployeeTeamHistory, Team
from app.models.identity import User
from app.models.operations import AuditLog
from app.models.payroll import (
    AttendanceAdjustment,
    AttendanceEntry,
    AttendanceEvent,
    EmploymentTerm,
    TimesheetLine,
    TimesheetPeriod,
    TimesheetPeriodHistory,
)
from app.models.planning import AnnualPlanRule
from app.models.scheduling import Assignment, ScheduleVersion
from app.repositories.attendance_repo import AttendanceRepository
from app.scheduling.attendance_engine import (
    EmploymentTermRule,
    ReconciledAttendance,
    reconcile_shift_attendance,
)
from app.schemas.attendance import (
    TimesheetPeriodAction,
    TimesheetPeriodBlocker,
    TimesheetPeriodCreate,
    TimesheetPeriodReadinessOut,
    TimesheetPeriodReturn,
)


def scope_attendance_query(query, actor: User, model, work_date):
    """Apply effective-dated employee/team scope to every attendance read and write (5 roles)."""
    if actor.role in {UserRole.HR, UserRole.MANAGER}:
        return query
    if actor.role == UserRole.EMPLOYEE:
        employees = select(Employee.id).where(Employee.user_id == actor.id)
    elif actor.role == UserRole.TEAM_LEAD:
        eth_match = (
            select(EmployeeTeamHistory.employee_id)
            .join(Team, EmployeeTeamHistory.team_id == Team.id)
            .where(
                Team.lead_user_id == actor.id,
                Team.is_active.is_(True),
                EmployeeTeamHistory.valid_from <= work_date,
                EmployeeTeamHistory.valid_to.is_(None) | (EmployeeTeamHistory.valid_to >= work_date),
            )
            .correlate(model)
        )
        has_any_history = select(EmployeeTeamHistory.employee_id)
        fallback_match = (
            select(Employee.id)
            .join(Team, Employee.team_id == Team.id)
            .where(
                Team.lead_user_id == actor.id,
                Team.is_active.is_(True),
                ~Employee.id.in_(has_any_history),
            )
        )
        return query.where(or_(model.employee_id.in_(eth_match), model.employee_id.in_(fallback_match)))
    else:
        raise ForbiddenError()
    return query.where(model.employee_id.in_(employees))


def lock_open_period(db: Session, work_date: date, period_id: UUID | None = None) -> TimesheetPeriod | None:
    """Lock parent period via SECURITY DEFINER helper so runtime RLS allows operational confirmations."""
    try:
        with db.begin_nested():
            locked_id = db.scalar(
                text("SELECT slotsync.lock_open_timesheet_period(:pid, :wdate)"),
                {"pid": period_id, "wdate": work_date},
            )
    except DBAPIError as exc:
        msg = str(exc.orig or exc)
        if "ERR_TIMESHEET_LOCKED" in msg:
            raise BusinessRuleError(
                "ERR_TIMESHEET_LOCKED",
                "Kỳ công đã khóa; cần quy trình điều chỉnh sau khóa, không sửa dữ liệu gốc.",
            ) from exc
        if "ERR_TIMESHEET_APPROVED" in msg:
            raise BusinessRuleError(
                "ERR_TIMESHEET_APPROVED",
                "Bảng công đang ở trạng thái Đã duyệt; cần HR trả lại Nháp trước khi chỉnh sửa.",
            ) from exc
        if "ERR_FORBIDDEN" in msg:
            raise ForbiddenError() from exc
        query = select(TimesheetPeriod).where(
            TimesheetPeriod.id == period_id
            if period_id
            else TimesheetPeriod.period_month == work_date.replace(day=1)
        ).with_for_update()
        period = db.scalar(query.execution_options(populate_existing=True))
        if period_id and period is None:
            raise NotFoundError("Không tìm thấy kỳ bảng công.") from None
        if period and period.status == "LOCKED":
            raise BusinessRuleError(
                "ERR_TIMESHEET_LOCKED",
                "Kỳ công đã khóa; cần quy trình điều chỉnh sau khóa, không sửa dữ liệu gốc.",
            ) from None
        if period and period.status == "APPROVED":
            raise BusinessRuleError(
                "ERR_TIMESHEET_APPROVED",
                "Bảng công đang ở trạng thái Đã duyệt; cần HR trả lại Nháp trước khi chỉnh sửa.",
            ) from None
        return period

    if period_id and locked_id is None:
        raise NotFoundError("Không tìm thấy kỳ bảng công.")
    if locked_id is None:
        return None
    return db.scalar(
        select(TimesheetPeriod)
        .where(TimesheetPeriod.id == locked_id)
        .execution_options(populate_existing=True)
    )


def month_bounds(period_month: date) -> tuple[date, date, datetime, datetime, int]:
    m_first = period_month
    days_in_month = monthrange(m_first.year, m_first.month)[1]
    m_last = date(m_first.year, m_first.month, days_in_month)
    period_start_vn = datetime.combine(m_first, time.min, tzinfo=VN_TZ)
    period_end_vn = datetime.combine(m_last + timedelta(days=1), time.min, tzinfo=VN_TZ)
    return m_first, m_last, period_start_vn, period_end_vn, days_in_month


def load_holidays(db: Session, m_first: date, m_last: date) -> set[date]:
    holiday_rules = list(
        db.scalars(
            select(AnnualPlanRule).where(
                AnnualPlanRule.kind == "HOLIDAY",
                AnnualPlanRule.start_date <= m_last,
                AnnualPlanRule.end_date >= m_first,
            )
        )
    )
    holidays: set[date] = set()
    for hr_rule in holiday_rules:
        d = max(hr_rule.start_date, m_first)
        end_d = min(hr_rule.end_date, m_last)
        while d <= end_d:
            holidays.add(d)
            d += timedelta(days=1)
    return holidays


def resolve_term(terms: list[EmploymentTerm], work_day: date) -> EmploymentTermRule:
    for t in terms:
        if t.effective_from <= work_day and (t.effective_to is None or t.effective_to >= work_day):
            return EmploymentTermRule(
                standard_daily_minutes=t.standard_daily_minutes,
                shift_break_minutes=t.shift_break_minutes,
                max_regular_shift_minutes=t.max_regular_shift_minutes,
                weekly_rest_weekday=t.weekly_rest_weekday,
                is_paid_break=t.is_paid_break,
            )
    return EmploymentTermRule()


def apply_reconciled_to_entry(entry: AttendanceEntry, rec: ReconciledAttendance) -> None:
    """Apply engine output to an AttendanceEntry while gating payable OT on Manager confirmation."""
    entry.scheduled_minutes = rec.scheduled_minutes
    entry.break_minutes = rec.break_minutes
    entry.actual_worked_minutes = rec.actual_worked_minutes
    entry.regular_minutes = rec.regular_minutes
    entry.night_minutes = rec.night_minutes
    entry.late_minutes = rec.late_minutes
    entry.early_leave_minutes = rec.early_leave_minutes

    calc_ot_total = (
        rec.ot_weekday_minutes
        + rec.ot_weekend_minutes
        + rec.ot_holiday_minutes
        + rec.ot_night_weekday_minutes
        + rec.ot_night_weekend_minutes
        + rec.ot_night_holiday_minutes
    )
    if calc_ot_total == 0:
        entry.pending_ot_minutes = 0
        entry.ot_weekday_minutes = 0
        entry.ot_weekend_minutes = 0
        entry.ot_holiday_minutes = 0
        entry.ot_night_weekday_minutes = 0
        entry.ot_night_weekend_minutes = 0
        entry.ot_night_holiday_minutes = 0
    elif entry.ot_approved:
        entry.pending_ot_minutes = 0
        entry.ot_weekday_minutes = rec.ot_weekday_minutes
        entry.ot_weekend_minutes = rec.ot_weekend_minutes
        entry.ot_holiday_minutes = rec.ot_holiday_minutes
        entry.ot_night_weekday_minutes = rec.ot_night_weekday_minutes
        entry.ot_night_weekend_minutes = rec.ot_night_weekend_minutes
        entry.ot_night_holiday_minutes = rec.ot_night_holiday_minutes
    else:
        entry.pending_ot_minutes = calc_ot_total
        entry.ot_weekday_minutes = 0
        entry.ot_weekend_minutes = 0
        entry.ot_holiday_minutes = 0
        entry.ot_night_weekday_minutes = 0
        entry.ot_night_weekend_minutes = 0
        entry.ot_night_holiday_minutes = 0


def refresh_employee_timesheet_line(db: Session, period: TimesheetPeriod, employee_id: UUID) -> TimesheetLine | None:
    """Transactionally recompute one employee's TimesheetLine via SECURITY DEFINER helper."""
    db.flush()
    try:
        with db.begin_nested():
            db.execute(
                text("SELECT slotsync.refresh_employee_timesheet_line(:pid, :eid)"),
                {"pid": period.id, "eid": employee_id},
            )
        return db.scalar(
            select(TimesheetLine)
            .where(TimesheetLine.period_id == period.id, TimesheetLine.employee_id == employee_id)
            .execution_options(populate_existing=True)
        )
    except DBAPIError:
        line = db.scalar(
            select(TimesheetLine).where(
                TimesheetLine.period_id == period.id,
                TimesheetLine.employee_id == employee_id,
            )
        )
        if line is None:
            return None
        entries = list(
            db.scalars(
                select(AttendanceEntry).where(
                    AttendanceEntry.period_id == period.id,
                    AttendanceEntry.employee_id == employee_id,
                )
            )
        )
        meta = line.snapshot_meta or {}
        extra_paid = int(meta.get("extra_paid_leave_minutes", 0) or 0)
        extra_unpaid = int(meta.get("extra_unpaid_leave_minutes", 0) or 0)
        line.actual_worked_minutes = sum(e.actual_worked_minutes for e in entries)
        line.regular_minutes = sum(e.regular_minutes for e in entries)
        line.paid_leave_minutes = sum(e.paid_leave_minutes for e in entries) + extra_paid
        line.unpaid_leave_minutes = sum(e.unpaid_leave_minutes for e in entries) + extra_unpaid
        line.night_minutes = sum(e.night_minutes for e in entries)
        line.ot_weekday_minutes = sum(e.ot_weekday_minutes for e in entries)
        line.ot_weekend_minutes = sum(e.ot_weekend_minutes for e in entries)
        line.ot_holiday_minutes = sum(e.ot_holiday_minutes for e in entries)
        line.ot_night_weekday_minutes = sum(e.ot_night_weekday_minutes for e in entries)
        line.ot_night_weekend_minutes = sum(e.ot_night_weekend_minutes for e in entries)
        line.ot_night_holiday_minutes = sum(e.ot_night_holiday_minutes for e in entries)
        line.pending_ot_minutes = sum(e.pending_ot_minutes for e in entries)
        line.late_minutes = sum(e.late_minutes for e in entries)
        line.early_leave_minutes = sum(e.early_leave_minutes for e in entries)
        line.unresolved_anomalies = sum(1 for e in entries if e.anomaly_code and not e.anomaly_resolved)
        return line


def recalculate_single_entry(db: Session, period: TimesheetPeriod, entry: AttendanceEntry) -> None:
    """Recalculate one AttendanceEntry in place using its current timestamps & published assignments."""
    m_first, m_last, period_start_vn, period_end_vn, _ = month_bounds(period.period_month)
    holidays = load_holidays(db, m_first, m_last)
    terms = list(
        db.scalars(
            select(EmploymentTerm).where(
                EmploymentTerm.employee_id == entry.employee_id,
                EmploymentTerm.effective_from <= m_last,
                EmploymentTerm.effective_to.is_(None) | (EmploymentTerm.effective_to >= m_first),
            )
        )
    )
    term_rule = resolve_term(terms, entry.work_date)

    ot_intervals: list[tuple[datetime, datetime]] = []
    is_sched_ot = entry.shift_id is None
    if entry.shift_id is not None:
        asgns = list(
            db.scalars(
                select(Assignment)
                .join(ScheduleVersion, Assignment.version_id == ScheduleVersion.id)
                .where(
                    ScheduleVersion.status == ScheduleStatus.PUBLISHED,
                    Assignment.employee_id == entry.employee_id,
                    Assignment.shift_id == entry.shift_id,
                )
            )
        )
        if asgns:
            entry.scheduled_start_at = min(a.start_at for a in asgns)
            entry.scheduled_end_at = max(a.end_at for a in asgns)
            ot_intervals = [(a.start_at, a.end_at) for a in asgns if a.overtime_minutes > 0]
            is_sched_ot = all(a.overtime_minutes > 0 for a in asgns)

    rec = reconcile_shift_attendance(
        scheduled_start=entry.scheduled_start_at,
        scheduled_end=entry.scheduled_end_at,
        check_in=entry.check_in_at,
        check_out=entry.check_out_at,
        term=term_rule,
        holidays=holidays,
        is_scheduled_ot=is_sched_ot,
        ot_intervals=ot_intervals,
        period_start=period_start_vn,
        period_end=period_end_vn,
    )
    apply_reconciled_to_entry(entry, rec)
    entry.anomaly_code = rec.anomaly_code


class TimesheetPeriodViewModel:
    """Focused ViewModel for timesheet period lifecycle (OPEN -> REVIEW -> APPROVED -> LOCKED) and readiness."""

    def __init__(self, db: Session) -> None:
        self.db = db
        self.att_repo = AttendanceRepository(db)

    def list_periods(self, *, limit: int = 100, offset: int = 0) -> list[TimesheetPeriod]:
        return self.att_repo.list_periods(limit=limit, offset=offset)

    def list_period_history(
        self,
        actor: User,
        period_id: UUID,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[TimesheetPeriodHistory]:
        if actor.role not in {UserRole.HR, UserRole.MANAGER, UserRole.TEAM_LEAD}:
            raise ForbiddenError("Nhân viên không có quyền xem lịch sử duyệt kỳ bảng công.")
        return self.att_repo.list_period_history(period_id, limit=limit, offset=offset)

    def create_period(
        self,
        actor: User,
        payload: TimesheetPeriodCreate,
        meta: RequestMeta | None = None,
    ) -> TimesheetPeriod:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được mở kỳ bảng công.")
        existing = self.db.scalar(select(TimesheetPeriod).where(TimesheetPeriod.period_month == payload.period_month))
        if existing:
            raise ConflictError("Kỳ bảng công của tháng này đã tồn tại.")
        row = TimesheetPeriod(period_month=payload.period_month, note=payload.note, created_by=actor.id)
        self.db.add(row)
        self.db.flush()
        self.db.add(
            TimesheetPeriodHistory(
                period_id=row.id,
                action="CREATED",
                from_status=None,
                to_status="OPEN",
                actor_user_id=actor.id,
                note=payload.note,
            )
        )
        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="TIMESHEET_PERIOD_CREATED",
                entity_type="timesheet_period",
                entity_id=row.id,
                after_state={"period_month": row.period_month.isoformat()},
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        self.db.commit()
        self.db.refresh(row)
        return row

    def get_period_readiness(self, actor: User, period_id: UUID) -> TimesheetPeriodReadinessOut:
        """Compute exact approval/lock readiness counts & blockers for HR and Manager."""
        if actor.role not in {UserRole.HR, UserRole.MANAGER}:
            raise ForbiddenError("Chỉ HR hoặc Quản lý mới được xem trạng thái sẵn sàng duyệt kỳ công.")
        period = self.db.get(TimesheetPeriod, period_id)
        if not period:
            raise NotFoundError("Không tìm thấy kỳ bảng công.")

        m_first, m_last, period_start_vn, period_end_vn, _ = month_bounds(period.period_month)
        blockers: list[TimesheetPeriodBlocker] = []

        sample_line = self.db.scalar(
            select(TimesheetLine).where(TimesheetLine.period_id == period.id).limit(1)
        )
        reconciled = sample_line is not None
        is_stale = False
        if not reconciled:
            blockers.append(
                TimesheetPeriodBlocker(
                    code="ERR_TIMESHEET_NOT_RECONCILED",
                    message="Kỳ bảng công chưa được đối soát hoặc chưa có dòng công.",
                    count=1,
                )
            )
        else:
            reconciled_iso = (sample_line.snapshot_meta or {}).get("reconciled_at")
            if reconciled_iso:
                reconciled_at = datetime.fromisoformat(reconciled_iso)
                newer_event = self.db.scalar(
                    select(AttendanceEvent.id)
                    .where(
                        AttendanceEvent.occurred_at >= period_start_vn - timedelta(hours=14),
                        AttendanceEvent.occurred_at <= period_end_vn + timedelta(hours=14),
                        AttendanceEvent.created_at > reconciled_at,
                    )
                    .limit(1)
                )
                if newer_event is not None:
                    is_stale = True
                    blockers.append(
                        TimesheetPeriodBlocker(
                            code="ERR_TIMESHEET_STALE",
                            message="Có dữ liệu chấm công mới sau lần đối soát gần nhất; cần chạy đối soát lại.",
                            count=1,
                        )
                    )

        unresolved_anomalies_count, pending_ot_entries_count, pending_ot_minutes = self.db.execute(
            select(
                select(func.count(AttendanceEntry.id))
                .where(
                    AttendanceEntry.period_id == period.id,
                    AttendanceEntry.anomaly_code.is_not(None),
                    AttendanceEntry.anomaly_resolved.is_(False),
                )
                .scalar_subquery(),
                select(func.count(AttendanceEntry.id))
                .where(
                    AttendanceEntry.period_id == period.id,
                    AttendanceEntry.pending_ot_minutes > 0,
                    AttendanceEntry.ot_approved.is_(False),
                )
                .scalar_subquery(),
                select(func.coalesce(func.sum(AttendanceEntry.pending_ot_minutes), 0))
                .where(
                    AttendanceEntry.period_id == period.id,
                    AttendanceEntry.pending_ot_minutes > 0,
                    AttendanceEntry.ot_approved.is_(False),
                )
                .scalar_subquery(),
            )
        ).one()
        unresolved_count = int(unresolved_anomalies_count or 0)
        pending_ot_entries = int(pending_ot_entries_count or 0)
        pending_ot_mins = int(pending_ot_minutes or 0)

        if unresolved_count > 0:
            blockers.append(
                TimesheetPeriodBlocker(
                    code="ERR_UNRESOLVED_ANOMALIES",
                    message=f"Còn {unresolved_count} ngoại lệ chấm công chưa được xử lý.",
                    count=unresolved_count,
                )
            )
        if pending_ot_entries > 0:
            blockers.append(
                TimesheetPeriodBlocker(
                    code="ERR_UNCONFIRMED_OT",
                    message=f"Còn {pending_ot_entries} ca ({pending_ot_mins} phút) tăng ca thực tế chờ Quản lý xác nhận.",
                    count=pending_ot_entries,
                )
            )

        pending_adjustments_count = int(
            self.db.scalar(
                select(func.count(AttendanceAdjustment.id)).where(
                    AttendanceAdjustment.status == "PENDING",
                    or_(
                        AttendanceAdjustment.period_id == period.id,
                        (AttendanceAdjustment.work_date >= m_first) & (AttendanceAdjustment.work_date <= m_last),
                    ),
                )
            )
            or 0
        )

        return TimesheetPeriodReadinessOut(
            period_id=period.id,
            status=period.status,
            reconciled=reconciled,
            is_stale=is_stale,
            unresolved_anomalies_count=unresolved_count,
            pending_ot_entries_count=pending_ot_entries,
            pending_ot_minutes=pending_ot_mins,
            pending_adjustments_count=pending_adjustments_count,
            can_approve=(period.status == "REVIEW" and len(blockers) == 0),
            can_lock=(period.status == "APPROVED" and len(blockers) == 0),
            blockers=blockers,
        )

    def _assert_period_ready_to_approve_or_lock(self, period: TimesheetPeriod) -> None:
        lines = list(self.db.scalars(select(TimesheetLine).where(TimesheetLine.period_id == period.id)))
        if not lines:
            raise BusinessRuleError(
                "ERR_TIMESHEET_NOT_RECONCILED",
                "Kỳ bảng công chưa được đối soát hoặc không có dòng công nào.",
            )
        reconciled_iso = (lines[0].snapshot_meta or {}).get("reconciled_at")
        if reconciled_iso:
            reconciled_at = datetime.fromisoformat(reconciled_iso)
            _, _, period_start_vn, period_end_vn, _ = month_bounds(period.period_month)
            newer_event = self.db.scalar(
                select(AttendanceEvent.id).where(
                    AttendanceEvent.occurred_at >= period_start_vn - timedelta(hours=14),
                    AttendanceEvent.occurred_at <= period_end_vn + timedelta(hours=14),
                    AttendanceEvent.created_at > reconciled_at,
                ).limit(1)
            )
            if newer_event is not None:
                raise BusinessRuleError(
                    "ERR_TIMESHEET_STALE",
                    "Có dữ liệu chấm công mới sau lần đối soát gần nhất; vui lòng chạy đối soát lại trước khi duyệt/khóa.",
                )

        unresolved = self.db.scalar(
            select(AttendanceEntry.id).where(
                AttendanceEntry.period_id == period.id,
                AttendanceEntry.anomaly_code.is_not(None),
                AttendanceEntry.anomaly_resolved.is_(False),
            ).limit(1)
        )
        if unresolved is not None:
            raise BusinessRuleError(
                "ERR_UNRESOLVED_ANOMALIES",
                "Còn ngoại lệ chấm công chưa được xử lý; không thể duyệt hoặc khóa bảng công.",
            )

        pending_ot = self.db.scalar(
            select(AttendanceEntry.id).where(
                AttendanceEntry.period_id == period.id,
                AttendanceEntry.pending_ot_minutes > 0,
                AttendanceEntry.ot_approved.is_(False),
            ).limit(1)
        )
        if pending_ot is not None:
            raise BusinessRuleError(
                "ERR_UNCONFIRMED_OT",
                "Còn giờ tăng ca thực tế chờ Quản lý xác nhận; không thể duyệt hoặc khóa bảng công.",
            )

    def submit_period_review(
        self,
        actor: User,
        period_id: UUID,
        payload: TimesheetPeriodAction,
        meta: RequestMeta | None = None,
    ) -> TimesheetPeriod:
        if actor.role not in {UserRole.TEAM_LEAD, UserRole.MANAGER, UserRole.HR}:
            raise ForbiddenError("Chỉ Tổ trưởng, Quản lý hoặc HR mới được gửi duyệt bảng công.")
        period = self.db.get(TimesheetPeriod, period_id, with_for_update=True)
        if not period:
            raise NotFoundError("Không tìm thấy kỳ bảng công.")
        if period.status != "OPEN":
            raise BusinessRuleError("ERR_TIMESHEET_STATE", "Chỉ bảng công ở trạng thái Nháp (OPEN) mới gửi sang Chờ HR duyệt (REVIEW).")
        if period.revision != payload.revision:
            raise ConflictError("Kỳ bảng công đã thay đổi; vui lòng tải lại.")
        prev_status = period.status
        period.status = "REVIEW"
        period.submitted_by = actor.id
        period.submitted_at = now_utc()
        period.return_reason = None
        period.note = payload.note or period.note
        period.revision += 1
        self.db.add(
            TimesheetPeriodHistory(
                period_id=period.id,
                action="SUBMIT_REVIEW",
                from_status=prev_status,
                to_status="REVIEW",
                actor_user_id=actor.id,
                note=payload.note,
            )
        )
        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="TIMESHEET_PERIOD_SUBMITTED",
                entity_type="timesheet_period",
                entity_id=period.id,
                before_state={"status": prev_status, "revision": payload.revision},
                after_state={"status": period.status, "revision": period.revision},
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        self.db.commit()
        self.db.refresh(period)
        return period

    def return_period(
        self,
        actor: User,
        period_id: UUID,
        payload: TimesheetPeriodReturn,
        meta: RequestMeta | None = None,
    ) -> TimesheetPeriod:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được trả lại kỳ bảng công.")
        period = self.db.get(TimesheetPeriod, period_id, with_for_update=True)
        if not period:
            raise NotFoundError("Không tìm thấy kỳ bảng công.")
        if period.status not in {"REVIEW", "APPROVED"}:
            raise BusinessRuleError("ERR_TIMESHEET_STATE", "Chỉ có thể trả lại bảng công từ trạng thái Chờ duyệt hoặc Đã duyệt.")
        if period.revision != payload.revision:
            raise ConflictError("Kỳ bảng công đã thay đổi; vui lòng tải lại.")
        prev_status = period.status
        period.status = "OPEN"
        period.return_reason = payload.reason.strip()
        period.revision += 1
        self.db.add(
            TimesheetPeriodHistory(
                period_id=period.id,
                action="RETURNED",
                from_status=prev_status,
                to_status="OPEN",
                actor_user_id=actor.id,
                note=period.return_reason,
            )
        )
        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="TIMESHEET_PERIOD_RETURNED",
                entity_type="timesheet_period",
                entity_id=period.id,
                before_state={"status": prev_status, "revision": payload.revision},
                after_state={"status": "OPEN", "reason": period.return_reason, "revision": period.revision},
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        self.db.commit()
        self.db.refresh(period)
        return period

    def approve_period(
        self,
        actor: User,
        period_id: UUID,
        payload: TimesheetPeriodAction,
        meta: RequestMeta | None = None,
    ) -> TimesheetPeriod:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được phê duyệt kỳ bảng công.")
        period = self.db.get(TimesheetPeriod, period_id, with_for_update=True)
        if not period:
            raise NotFoundError("Không tìm thấy kỳ bảng công.")
        if period.status != "REVIEW":
            raise BusinessRuleError("ERR_TIMESHEET_STATE", "Chỉ bảng công ở trạng thái Chờ HR duyệt (REVIEW) mới được duyệt.")
        if period.revision != payload.revision:
            raise ConflictError("Kỳ bảng công đã thay đổi; vui lòng tải lại.")
        self._assert_period_ready_to_approve_or_lock(period)
        prev_status = period.status
        period.status = "APPROVED"
        period.approved_by = actor.id
        period.approved_at = now_utc()
        period.note = payload.note or period.note
        period.revision += 1
        self.db.add(
            TimesheetPeriodHistory(
                period_id=period.id,
                action="APPROVED",
                from_status=prev_status,
                to_status="APPROVED",
                actor_user_id=actor.id,
                note=payload.note,
            )
        )
        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="TIMESHEET_PERIOD_APPROVED",
                entity_type="timesheet_period",
                entity_id=period.id,
                before_state={"status": prev_status, "revision": payload.revision},
                after_state={"status": "APPROVED", "revision": period.revision},
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        self.db.commit()
        self.db.refresh(period)
        return period

    def lock_period(
        self,
        actor: User,
        period_id: UUID,
        payload: TimesheetPeriodAction,
        meta: RequestMeta | None = None,
    ) -> TimesheetPeriod:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được khóa bảng công.")
        period = self.db.get(TimesheetPeriod, period_id, with_for_update=True)
        if not period:
            raise NotFoundError("Không tìm thấy kỳ bảng công.")
        if period.status != "APPROVED":
            raise BusinessRuleError(
                "ERR_TIMESHEET_STATE",
                f"Chỉ được khóa bảng công đã ở trạng thái Đã duyệt (APPROVED), hiện tại là {period.status}.",
            )
        if period.revision != payload.revision:
            raise ConflictError("Kỳ bảng công đã thay đổi; vui lòng tải lại.")
        self._assert_period_ready_to_approve_or_lock(period)

        before_state = {"status": period.status, "revision": period.revision}
        period.status = "LOCKED"
        period.locked_by = actor.id
        period.locked_at = now_utc()
        period.note = payload.note or period.note
        period.revision += 1
        self.db.add(
            TimesheetPeriodHistory(
                period_id=period.id,
                action="LOCKED",
                from_status=before_state["status"],
                to_status="LOCKED",
                actor_user_id=actor.id,
                note=payload.note,
            )
        )
        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="TIMESHEET_PERIOD_LOCKED",
                entity_type="timesheet_period",
                entity_id=period.id,
                before_state=before_state,
                after_state={"status": period.status, "revision": period.revision},
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        self.db.commit()
        self.db.refresh(period)
        return period

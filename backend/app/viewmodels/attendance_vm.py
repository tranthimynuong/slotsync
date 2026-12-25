import threading
import time as monotonic_time
from calendar import monthrange
from collections import defaultdict, deque
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID

from sqlalchemy import Date, cast, func, or_, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import Session

from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import VN_TZ, now_utc, overlap_minutes, to_vn
from app.models.enums import (
    AuditScope,
    EmployeeStatus,
    LeaveStatus,
    LeaveType,
    ScheduleStatus,
    UserRole,
)
from app.models.hr import Employee, EmployeeTeamHistory, Team
from app.models.identity import User
from app.models.operations import AuditLog
from app.models.payroll import (
    AttendanceAdjustment,
    AttendanceEntry,
    AttendanceEvent,
    AttendanceGate,
    AttendanceGeofence,
    DataPrivacyConsent,
    EmploymentTerm,
    TimesheetLine,
    TimesheetPeriod,
    TimesheetPeriodHistory,
)
from app.models.planning import AnnualPlanRule, EmployeeModule, Module
from app.models.requests import LeaveRequest
from app.models.scheduling import Assignment, ScheduleVersion
from app.models.shifts import ShiftInstance
from app.scheduling.attendance_antifraud import (
    GpsSample,
    evaluate_punch_risk,
    generate_gate_qr_token,
    generate_gate_secret,
    hash_coordinates,
    hash_device_identifier,
    is_ip_in_cidrs,
    parse_gate_qr_token,
    verify_gate_qr_token,
)
from app.scheduling.attendance_engine import (
    EmploymentTermRule,
    ReconciledAttendance,
    reconcile_shift_attendance,
)
from app.scheduling.geofence import evaluate_geofence, polygon_centroid
from app.schemas.attendance import (
    AttendanceAdjustmentCreate,
    AttendanceAdjustmentDecision,
    AttendanceEntryConfirm,
    AttendanceEventCreate,
    AttendanceGateCreate,
    EmployeeGeofenceOut,
    EmployeeLocationCheck,
    EmployeePunch,
    EmploymentTermCreate,
    GateQrTokenOut,
    GeofenceConfig,
    GeofenceOut,
    GpsConsentAction,
    GpsConsentStatusOut,
    LocationCheckOut,
    TimesheetPeriodAction,
    TimesheetPeriodBlocker,
    TimesheetPeriodCreate,
    TimesheetPeriodReadinessOut,
    TimesheetPeriodReturn,
)

MINUTE_AFFECTING_ANOMALIES = {
    "ABSENT_NO_PUNCH",
    "MISSING_CHECK_IN",
    "MISSING_CHECK_OUT",
    "UNSCHEDULED_WORK",
}

PUNCH_RATE_LIMIT_MAX = 5
PUNCH_RATE_LIMIT_WINDOW_SEC = 60.0
_punch_rate_buckets: dict[UUID, deque[float]] = defaultdict(deque)
_punch_rate_lock = threading.Lock()


def reset_punch_rate_limiter() -> None:
    with _punch_rate_lock:
        _punch_rate_buckets.clear()


def _enforce_punch_rate_limit(user_id: UUID) -> None:
    now_mono = monotonic_time.monotonic()
    with _punch_rate_lock:
        bucket = _punch_rate_buckets[user_id]
        while bucket and now_mono - bucket[0] > PUNCH_RATE_LIMIT_WINDOW_SEC:
            bucket.popleft()
        if len(bucket) >= PUNCH_RATE_LIMIT_MAX:
            raise BusinessRuleError(
                "ERR_RATE_LIMITED",
                "Bạn thao tác chấm công quá nhanh. Vui lòng chờ 1 phút rồi thử lại.",
                status_code=429,
            )
        bucket.append(now_mono)


class AttendanceViewModel:
    def __init__(self, db: Session) -> None:
        self.db = db

    def _scope(self, query, actor: User, model, work_date):
        """Apply effective-dated employee/team/module scope to every attendance read and write."""
        if actor.role in {UserRole.HR, UserRole.MANAGER}:
            return query
        if actor.role == UserRole.EMPLOYEE:
            employees = select(Employee.id).where(Employee.user_id == actor.id)
        elif actor.role == UserRole.TEAM_LEAD:
            # Effective-dated team membership (#7) with fallback to current employees.team_id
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
        elif actor.role == UserRole.SHIFT_LEAD:
            owned_modules = select(Module.id).where(
                Module.shift_lead_user_id == actor.id,
                Module.is_active.is_(True),
            )
            employees = (
                select(EmployeeModule.employee_id)
                .join(Module, Module.id == EmployeeModule.module_id)
                .where(
                    Module.shift_lead_user_id == actor.id,
                    Module.is_active.is_(True),
                    EmployeeModule.valid_from <= work_date,
                    EmployeeModule.valid_to.is_(None) | (EmployeeModule.valid_to >= work_date),
                )
                .correlate(model)
            )
            if model is AttendanceEntry:
                module_shifts = select(ShiftInstance.id).where(ShiftInstance.module_id.in_(owned_modules))
                query = query.where(model.shift_id.is_(None) | model.shift_id.in_(module_shifts))
            elif model in {AttendanceEvent, AttendanceAdjustment}:
                # Enforce module isolation on raw events & adjustments when module_id is present (#20)
                query = query.where(model.module_id.is_(None) | model.module_id.in_(owned_modules))
        else:
            raise ForbiddenError()
        return query.where(model.employee_id.in_(employees))

    def _lock_open_period(self, work_date: date, period_id: UUID | None = None) -> TimesheetPeriod | None:
        """Lock parent period via SECURITY DEFINER helper so runtime RLS allows operational confirmations (#1)."""
        try:
            with self.db.begin_nested():
                locked_id = self.db.scalar(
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
            # Fallback only when DB function is missing (savepoint already rolled back)
            query = select(TimesheetPeriod).where(
                TimesheetPeriod.id == period_id
                if period_id
                else TimesheetPeriod.period_month == work_date.replace(day=1)
            ).with_for_update()
            period = self.db.scalar(query.execution_options(populate_existing=True))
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
        return self.db.scalar(
            select(TimesheetPeriod)
            .where(TimesheetPeriod.id == locked_id)
            .execution_options(populate_existing=True)
        )

    def _get_period_for_date(self, work_date: date) -> TimesheetPeriod | None:
        return self.db.scalar(
            select(TimesheetPeriod).where(TimesheetPeriod.period_month == work_date.replace(day=1))
        )

    def _month_bounds(self, period_month: date) -> tuple[date, date, datetime, datetime, int]:
        m_first = period_month
        days_in_month = monthrange(m_first.year, m_first.month)[1]
        m_last = date(m_first.year, m_first.month, days_in_month)
        period_start_vn = datetime.combine(m_first, time.min, tzinfo=VN_TZ)
        period_end_vn = datetime.combine(m_last + timedelta(days=1), time.min, tzinfo=VN_TZ)
        return m_first, m_last, period_start_vn, period_end_vn, days_in_month

    def _load_holidays(self, m_first: date, m_last: date) -> set[date]:
        holiday_rules = list(
            self.db.scalars(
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

    def _resolve_term(self, terms: list[EmploymentTerm], work_day: date) -> EmploymentTermRule:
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

    def _apply_reconciled_to_entry(self, entry: AttendanceEntry, rec: ReconciledAttendance) -> None:
        """Apply engine output to an AttendanceEntry while gating payable OT on Manager confirmation (#11)."""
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

    def _refresh_employee_timesheet_line(self, period: TimesheetPeriod, employee_id: UUID) -> TimesheetLine | None:
        """Transactionally recompute one employee's TimesheetLine via SECURITY DEFINER helper (#3, #8, #22)."""
        self.db.flush()
        try:
            with self.db.begin_nested():
                self.db.execute(
                    text("SELECT slotsync.refresh_employee_timesheet_line(:pid, :eid)"),
                    {"pid": period.id, "eid": employee_id},
                )
            return self.db.scalar(
                select(TimesheetLine)
                .where(TimesheetLine.period_id == period.id, TimesheetLine.employee_id == employee_id)
                .execution_options(populate_existing=True)
            )
        except DBAPIError:
            line = self.db.scalar(
                select(TimesheetLine).where(
                    TimesheetLine.period_id == period.id,
                    TimesheetLine.employee_id == employee_id,
                )
            )
            if line is None:
                return None
            entries = list(
                self.db.scalars(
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

    def _recalculate_single_entry(self, period: TimesheetPeriod, entry: AttendanceEntry) -> None:
        """Recalculate one AttendanceEntry in place using its current timestamps & published assignments."""
        m_first, m_last, period_start_vn, period_end_vn, _ = self._month_bounds(period.period_month)
        holidays = self._load_holidays(m_first, m_last)
        terms = list(
            self.db.scalars(
                select(EmploymentTerm).where(
                    EmploymentTerm.employee_id == entry.employee_id,
                    EmploymentTerm.effective_from <= m_last,
                    EmploymentTerm.effective_to.is_(None) | (EmploymentTerm.effective_to >= m_first),
                )
            )
        )
        term_rule = self._resolve_term(terms, entry.work_date)

        ot_intervals: list[tuple[datetime, datetime]] = []
        is_sched_ot = entry.shift_id is None  # Preserve unscheduled OT classification (#7)
        if entry.shift_id is not None:
            asgns = list(
                self.db.scalars(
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
        self._apply_reconciled_to_entry(entry, rec)
        entry.anomaly_code = rec.anomaly_code

    def get_period_readiness(self, actor: User, period_id: UUID) -> TimesheetPeriodReadinessOut:
        """Compute exact approval/lock readiness counts & blockers for HR and Manager."""
        if actor.role not in {UserRole.HR, UserRole.MANAGER}:
            raise ForbiddenError("Chỉ HR hoặc Quản lý mới được xem trạng thái sẵn sàng duyệt kỳ công.")
        period = self.db.get(TimesheetPeriod, period_id)
        if not period:
            raise NotFoundError("Không tìm thấy kỳ bảng công.")

        m_first, m_last, period_start_vn, period_end_vn, _ = self._month_bounds(period.period_month)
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

        high_risk_events = select(AttendanceEvent.id).where(AttendanceEvent.risk_level == "HIGH")
        unconfirmed_high_risk_count = int(
            self.db.scalar(
                select(func.count(AttendanceEntry.id)).where(
                    AttendanceEntry.period_id == period.id,
                    AttendanceEntry.confirmed_by_manager_id.is_(None),
                    or_(
                        AttendanceEntry.check_in_event_id.in_(high_risk_events),
                        AttendanceEntry.check_out_event_id.in_(high_risk_events),
                    ),
                )
            )
            or 0
        )
        if unconfirmed_high_risk_count > 0:
            blockers.append(
                TimesheetPeriodBlocker(
                    code="ERR_UNCONFIRMED_HIGH_RISK_PUNCH",
                    message=f"Còn {unconfirmed_high_risk_count} ca chấm công có rủi ro GPS mức HIGH chờ Quản lý xác nhận.",
                    count=unconfirmed_high_risk_count,
                )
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
            unconfirmed_high_risk_count=unconfirmed_high_risk_count,
            can_approve=(period.status == "REVIEW" and len(blockers) == 0),
            can_lock=(period.status == "APPROVED" and len(blockers) == 0),
            blockers=blockers,
        )

    def _assert_period_ready_to_approve_or_lock(self, period: TimesheetPeriod) -> None:
        """Ensure period has reconciled lines, is fresh against latest events, and has no unresolved issues (#11, #13)."""
        lines = list(self.db.scalars(select(TimesheetLine).where(TimesheetLine.period_id == period.id)))
        if not lines:
            raise BusinessRuleError(
                "ERR_TIMESHEET_NOT_RECONCILED",
                "Kỳ bảng công chưa được đối soát hoặc không có dòng công nào.",
            )
        reconciled_iso = (lines[0].snapshot_meta or {}).get("reconciled_at")
        if reconciled_iso:
            reconciled_at = datetime.fromisoformat(reconciled_iso)
            _, _, period_start_vn, period_end_vn, _ = self._month_bounds(period.period_month)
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

        high_risk_events = select(AttendanceEvent.id).where(AttendanceEvent.risk_level == "HIGH")
        unconfirmed_high_risk = self.db.scalar(
            select(AttendanceEntry.id).where(
                AttendanceEntry.period_id == period.id,
                AttendanceEntry.confirmed_by_manager_id.is_(None),
                or_(
                    AttendanceEntry.check_in_event_id.in_(high_risk_events),
                    AttendanceEntry.check_out_event_id.in_(high_risk_events),
                ),
            ).limit(1)
        )
        if unconfirmed_high_risk is not None:
            raise BusinessRuleError(
                "ERR_UNCONFIRMED_HIGH_RISK_PUNCH",
                "Còn lượt chấm công có cảnh báo rủi ro GPS mức HIGH chưa được Quản lý xác nhận; không thể duyệt hoặc khóa bảng công.",
            )

    def get_geofence(self, actor: User) -> AttendanceGeofence | None:
        return self.db.scalar(select(AttendanceGeofence).where(AttendanceGeofence.is_active.is_(True)))

    def get_geofence_for_actor(self, actor: User) -> GeofenceOut | EmployeeGeofenceOut | None:
        fence = self.get_geofence(actor)
        if fence is None:
            return None
        if actor.role == UserRole.HR:
            return GeofenceOut.model_validate(fence)
        return EmployeeGeofenceOut.model_validate(fence)

    def configure_geofence(self, actor: User, payload: GeofenceConfig) -> AttendanceGeofence:
        if actor.role != UserRole.HR:
            raise ForbiddenError()
        self.db.execute(text("SELECT pg_advisory_xact_lock(70124)"))
        current = self.get_geofence(actor)
        values = payload.model_dump(mode="json")
        if current:
            if current.boundary is not None and "boundary" not in payload.model_fields_set:
                values["boundary"] = current.boundary
            current.is_active = False
            self.db.flush()
        if values.get("boundary"):
            c_lon, c_lat = polygon_centroid([tuple(p) for p in values["boundary"]])
            values["longitude"] = round(c_lon, 7)
            values["latitude"] = round(c_lat, 7)
        row = AttendanceGeofence(**values, is_active=True, created_by=actor.id)
        self.db.add(row)
        self.db.flush()
        if current:
            active_gates = list(
                self.db.scalars(
                    select(AttendanceGate).where(
                        AttendanceGate.geofence_id == current.id,
                        AttendanceGate.is_active.is_(True),
                    )
                )
            )
            for gate in active_gates:
                gate.geofence_id = row.id
            self.db.flush()
        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="ATTENDANCE_GEOFENCE_CONFIGURED",
                entity_type="attendance_geofence",
                entity_id=row.id,
                after_state={
                    "name": row.name,
                    "radius_m": row.radius_m if row.boundary is None else None,
                    "boundary_vertices": len(row.boundary) - 1 if row.boundary else None,
                    "max_accuracy_m": row.max_accuracy_m,
                    "edge_tolerance_m": row.edge_tolerance_m,
                    "network_mode": row.network_mode,
                    "allowed_cidrs_count": len(row.allowed_cidrs or []),
                    "require_gate_qr": row.require_gate_qr,
                    "qr_window_seconds": row.qr_window_seconds,
                },
            )
        )
        self.db.commit()
        self.db.refresh(row)
        return row

    def list_gates(self, actor: User) -> list[AttendanceGate]:
        if actor.role not in {UserRole.HR, UserRole.MANAGER, UserRole.SHIFT_LEAD}:
            raise ForbiddenError()
        fence = self.get_geofence(actor)
        if not fence:
            return []
        return list(
            self.db.scalars(
                select(AttendanceGate)
                .where(AttendanceGate.geofence_id == fence.id, AttendanceGate.is_active.is_(True))
                .order_by(AttendanceGate.gate_code.asc())
            )
        )

    def create_gate(self, actor: User, payload: AttendanceGateCreate) -> AttendanceGate:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR được tạo cổng chấm công QR.")
        fence = self.get_geofence(actor)
        if not fence:
            raise BusinessRuleError("ERR_GEOFENCE_NOT_CONFIGURED", "Cần cấu hình khuôn viên trước khi tạo cổng QR.")
        code = payload.gate_code.strip().upper()
        existing = self.db.scalar(select(AttendanceGate).where(AttendanceGate.gate_code == code))
        if existing is not None:
            if existing.is_active:
                raise ConflictError(f"Mã cổng {code} đã tồn tại.")
            existing.geofence_id = fence.id
            existing.name = payload.name.strip()
            existing.secret_key = generate_gate_secret()
            existing.is_active = True
            row = existing
        else:
            row = AttendanceGate(
                geofence_id=fence.id,
                gate_code=code,
                name=payload.name.strip(),
                secret_key=generate_gate_secret(),
                is_active=True,
                created_by=actor.id,
            )
            self.db.add(row)
        self.db.flush()
        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="ATTENDANCE_GATE_CREATED",
                entity_type="attendance_gate",
                entity_id=row.id,
                after_state={"gate_code": row.gate_code, "name": row.name},
            )
        )
        self.db.commit()
        self.db.refresh(row)
        return row

    def deactivate_gate(self, actor: User, gate_id: UUID) -> AttendanceGate:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR được tắt cổng chấm công QR.")
        gate = self.db.get(AttendanceGate, gate_id)
        if not gate:
            raise NotFoundError("Không tìm thấy cổng chấm công.")
        gate.is_active = False
        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="ATTENDANCE_GATE_DEACTIVATED",
                entity_type="attendance_gate",
                entity_id=gate.id,
                after_state={"gate_code": gate.gate_code, "is_active": False},
            )
        )
        self.db.commit()
        self.db.refresh(gate)
        return gate

    def get_gate_qr(self, actor: User, gate_id: UUID) -> GateQrTokenOut:
        if actor.role not in {UserRole.HR, UserRole.MANAGER, UserRole.SHIFT_LEAD}:
            raise ForbiddenError()
        gate = self.db.get(AttendanceGate, gate_id)
        if not gate or not gate.is_active:
            raise NotFoundError("Không tìm thấy cổng chấm công đang hoạt động.")
        fence = self.db.get(AttendanceGeofence, gate.geofence_id)
        window_seconds = fence.qr_window_seconds if fence else 30
        now_epoch = int(now_utc().timestamp())
        token, expires_epoch = generate_gate_qr_token(
            gate.gate_code, gate.secret_key, now_epoch=now_epoch, window_seconds=window_seconds
        )
        return GateQrTokenOut(
            gate_id=gate.id,
            gate_code=gate.gate_code,
            gate_name=gate.name,
            qr_token=token,
            window_seconds=window_seconds,
            expires_at=datetime.fromtimestamp(expires_epoch, tz=UTC),
        )

    def _lookup_gate_material(self, gate_code: str) -> tuple[UUID, UUID, str] | None:
        try:
            with self.db.begin_nested():
                rec = self.db.execute(
                    text("SELECT gate_id, geofence_id, secret_key FROM slotsync.get_gate_verification_material(:code)"),
                    {"code": gate_code},
                ).first()
            if rec is not None:
                return rec[0], rec[1], rec[2]
            return None
        except DBAPIError:
            gate = self.db.scalar(
                select(AttendanceGate).where(AttendanceGate.gate_code == gate_code, AttendanceGate.is_active.is_(True))
            )
            if gate is None:
                return None
            return gate.id, gate.geofence_id, gate.secret_key

    def _count_other_employees_on_device(self, device_hash: str, employee_id: UUID, since: datetime) -> int:
        try:
            with self.db.begin_nested():
                cnt = self.db.scalar(
                    text(
                        "SELECT slotsync.count_other_employees_on_device(:dhash, :eid, :since)"
                    ),
                    {"dhash": device_hash, "eid": employee_id, "since": since},
                )
            return int(cnt or 0)
        except DBAPIError:
            cnt = self.db.scalar(
                select(func.count(func.distinct(AttendanceEvent.employee_id))).where(
                    AttendanceEvent.device_hash == device_hash,
                    AttendanceEvent.employee_id != employee_id,
                    AttendanceEvent.occurred_at >= since,
                )
            )
            return int(cnt or 0)

    def check_location(
        self, actor: User, payload: EmployeeLocationCheck, meta: RequestMeta | None = None
    ) -> LocationCheckOut:
        fence = self.get_geofence(actor)
        if not fence:
            raise BusinessRuleError("ERR_GEOFENCE_NOT_CONFIGURED", "HR chưa cấu hình khuôn viên chấm công.")
        boundary_pts = [tuple(p) for p in fence.boundary] if fence.boundary else None
        ev = evaluate_geofence(
            latitude=payload.latitude,
            longitude=payload.longitude,
            accuracy_m=payload.accuracy_m,
            center_lat=fence.latitude,
            center_lon=fence.longitude,
            radius_m=fence.radius_m,
            max_accuracy_m=fence.max_accuracy_m,
            edge_tolerance_m=fence.edge_tolerance_m,
            boundary=boundary_pts,
        )
        cidrs = list(fence.allowed_cidrs or [])
        on_network: bool | None = None
        if cidrs and fence.network_mode != "OFF":
            on_network = is_ip_in_cidrs(meta.ip_address if meta else None, cidrs)

        if ev.status == "INVALID_ACCURACY":
            msg = "Sai số GPS không hợp lệ (0 m). Vui lòng tắt ứng dụng giả lập vị trí và thử lại."
        elif ev.status == "LOW_ACCURACY":
            msg = f"Sai số GPS ({round(payload.accuracy_m)} m) vượt ngưỡng cho phép (≤ {fence.max_accuracy_m} m). Hãy bật vị trí chính xác."
        elif ev.status == "OUTSIDE":
            msg = "Vị trí hiện tại đang ở ngoài khuôn viên chấm công."
        elif ev.status == "EDGE_TOLERANCE":
            msg = "Đang ở sát ranh giới khuôn viên (trong vùng dung sai). Có thể chấm công nhưng sẽ được gắn cờ rà soát."
        elif ev.status == "INSIDE_NEAR_EDGE":
            msg = "Đang trong khuôn viên (gần ranh giới). Có thể chấm công."
        else:
            msg = "Vị trí hợp lệ trong khuôn viên chấm công."

        allowed = ev.allowed
        if allowed and fence.network_mode == "STRICT" and cidrs and not on_network:
            allowed = False
            msg = "Thiết bị chưa kết nối mạng Wi-Fi nội bộ nhà xưởng (chế độ bắt buộc)."

        return LocationCheckOut(
            status=ev.status,
            allowed=allowed,
            near_boundary=ev.near_boundary,
            accuracy_m=round(payload.accuracy_m, 1),
            max_accuracy_m=fence.max_accuracy_m,
            on_factory_network=on_network,
            network_mode=fence.network_mode,
            require_gate_qr=fence.require_gate_qr,
            message=msg,
        )

    def get_gps_consent(self, actor: User) -> GpsConsentStatusOut:
        latest = self.db.scalar(
            select(DataPrivacyConsent)
            .where(
                DataPrivacyConsent.user_id == actor.id,
                DataPrivacyConsent.purpose == "ATTENDANCE_GPS_LOCATION",
            )
            .order_by(DataPrivacyConsent.created_at.desc())
            .limit(1)
        )
        if latest is None:
            return GpsConsentStatusOut(granted=False, status="NONE")
        return GpsConsentStatusOut(
            granted=latest.status == "GRANTED",
            status="GRANTED" if latest.status == "GRANTED" else "WITHDRAWN",
            policy_version=latest.policy_version,
            recorded_at=latest.created_at,
        )

    def record_gps_consent(
        self, actor: User, payload: GpsConsentAction, meta: RequestMeta | None = None
    ) -> GpsConsentStatusOut:
        status_val = "GRANTED" if payload.granted else "WITHDRAWN"
        row = DataPrivacyConsent(
            user_id=actor.id,
            purpose="ATTENDANCE_GPS_LOCATION",
            is_sensitive_data=True,
            policy_version=payload.policy_version.strip(),
            status=status_val,
            consent_text_snapshot=payload.consent_text_snapshot.strip(),
            ip_address=meta.ip_address if meta else None,
            user_agent=(meta.user_agent or "")[:240] if meta else None,
            created_at=now_utc(),
        )
        self.db.add(row)
        self.db.flush()
        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="GPS_CONSENT_" + status_val,
                entity_type="data_privacy_consent",
                entity_id=row.id,
                after_state={
                    "purpose": row.purpose,
                    "is_sensitive_data": True,
                    "policy_version": row.policy_version,
                    "status": status_val,
                },
            )
        )
        self.db.commit()
        self.db.refresh(row)
        return GpsConsentStatusOut(
            granted=status_val == "GRANTED",
            status="GRANTED" if status_val == "GRANTED" else "WITHDRAWN",
            policy_version=row.policy_version,
            recorded_at=row.created_at,
        )

    def punch(self, actor: User, payload: EmployeePunch, meta: RequestMeta | None = None) -> AttendanceEvent:
        emp = self.db.scalar(select(Employee).where(Employee.user_id == actor.id))
        if not emp or emp.status != EmployeeStatus.ACTIVE:
            raise ForbiddenError("Tài khoản chưa liên kết nhân viên đang làm việc.")

        latest_consent = self.db.scalar(
            select(DataPrivacyConsent)
            .where(
                DataPrivacyConsent.user_id == actor.id,
                DataPrivacyConsent.purpose == "ATTENDANCE_GPS_LOCATION",
            )
            .order_by(DataPrivacyConsent.created_at.desc())
            .limit(1)
        )
        if latest_consent is not None and latest_consent.status == "WITHDRAWN":
            raise BusinessRuleError(
                "ERR_GPS_CONSENT_WITHDRAWN",
                "Bạn đã rút lại sự đồng ý xử lý dữ liệu vị trí (dữ liệu cá nhân nhạy cảm). Hãy cấp lại đồng ý hoặc gửi giải trình chấm công.",
            )

        # Idempotent retry replay (#18) — check before rate limit so legitimate retries succeed
        if payload.idempotency_key:
            existing = self.db.scalar(
                select(AttendanceEvent).where(
                    AttendanceEvent.employee_id == emp.id,
                    AttendanceEvent.external_event_id == payload.idempotency_key,
                )
            )
            if existing is not None:
                return existing

        _enforce_punch_rate_limit(actor.id)
        self.db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:employee_key))"), {"employee_key": str(emp.id)})
        # Multi-worker safe rate limit backed by PostgreSQL under the employee advisory lock
        recent_db_punches = int(
            self.db.scalar(
                select(func.count(AttendanceEvent.id)).where(
                    AttendanceEvent.employee_id == emp.id,
                    AttendanceEvent.source == "EMPLOYEE_GEOFENCE",
                    AttendanceEvent.occurred_at >= now_utc() - timedelta(seconds=PUNCH_RATE_LIMIT_WINDOW_SEC),
                )
            )
            or 0
        )
        if recent_db_punches >= PUNCH_RATE_LIMIT_MAX:
            raise BusinessRuleError(
                "ERR_RATE_LIMITED",
                "Bạn thao tác chấm công quá nhanh. Vui lòng chờ 1 phút rồi thử lại.",
                status_code=429,
            )

        fence = self.get_geofence(actor)
        if not fence:
            raise BusinessRuleError("ERR_GEOFENCE_NOT_CONFIGURED", "HR chưa cấu hình khuôn viên chấm công.")

        boundary_pts = [tuple(p) for p in fence.boundary] if fence.boundary else None
        geo = evaluate_geofence(
            latitude=payload.latitude,
            longitude=payload.longitude,
            accuracy_m=payload.accuracy_m,
            center_lat=fence.latitude,
            center_lon=fence.longitude,
            radius_m=fence.radius_m,
            max_accuracy_m=fence.max_accuracy_m,
            edge_tolerance_m=fence.edge_tolerance_m,
            boundary=boundary_pts,
        )
        if geo.status == "INVALID_ACCURACY":
            raise BusinessRuleError(
                "ERR_INVALID_LOCATION_ACCURACY",
                "Sai số GPS không hợp lệ (0 m). Vui lòng tắt ứng dụng giả lập vị trí và thử lại.",
            )
        if geo.status == "LOW_ACCURACY":
            raise BusinessRuleError(
                "ERR_LOCATION_ACCURACY",
                f"Vị trí chưa đủ chính xác ({round(payload.accuracy_m)} m > {fence.max_accuracy_m} m). Hãy bật vị trí chính xác và thử lại.",
            )
        if not geo.allowed:
            raise BusinessRuleError("ERR_OUTSIDE_GEOFENCE", "Vị trí đang ở ngoài khuôn viên chấm công.")

        # Factory network allowlist check
        cidrs = list(fence.allowed_cidrs or [])
        client_ip = meta.ip_address if meta else None
        off_factory_network = False
        if cidrs and fence.network_mode != "OFF":
            on_network = is_ip_in_cidrs(client_ip, cidrs)
            if not on_network:
                if fence.network_mode == "STRICT":
                    raise BusinessRuleError(
                        "ERR_OUTSIDE_FACTORY_NETWORK",
                        "Bạn cần kết nối Wi-Fi nội bộ nhà xưởng để chấm công.",
                    )
                off_factory_network = True

        now = now_utc()
        now_epoch = int(now.timestamp())

        # Dynamic Gate QR verification
        verified_gate_id: UUID | None = None
        if fence.require_gate_qr or payload.qr_token:
            if not payload.qr_token or not payload.qr_token.strip():
                raise BusinessRuleError(
                    "ERR_GATE_QR_REQUIRED",
                    "Xưởng yêu cầu quét mã QR động tại cổng trước khi chấm công.",
                )
            parsed = parse_gate_qr_token(payload.qr_token)
            if parsed is None:
                raise BusinessRuleError("ERR_INVALID_GATE_QR", "Mã QR cổng xưởng không đúng định dạng.")
            gate_code = parsed[0]
            material = self._lookup_gate_material(gate_code)
            if material is None or material[1] != fence.id:
                raise BusinessRuleError("ERR_INVALID_GATE_QR", "Cổng chấm công không tồn tại hoặc đã ngừng hoạt động.")
            gate_id, _, secret_key = material
            ok, _ = verify_gate_qr_token(
                payload.qr_token,
                secret_key,
                now_epoch=now_epoch,
                window_seconds=fence.qr_window_seconds,
            )
            if not ok:
                raise BusinessRuleError(
                    "ERR_INVALID_GATE_QR",
                    "Mã QR cổng xưởng đã hết hạn hoặc không hợp lệ. Vui lòng quét lại mã mới nhất tại cổng.",
                )
            verified_gate_id = gate_id

        # Derive eligibility from employee's contiguous published Assignment interval (#19)
        candidate_asgns = list(
            self.db.scalars(
                select(Assignment)
                .join(ScheduleVersion, Assignment.version_id == ScheduleVersion.id)
                .where(
                    Assignment.employee_id == emp.id,
                    ScheduleVersion.status == ScheduleStatus.PUBLISHED,
                    Assignment.start_at <= now + timedelta(hours=14),
                    Assignment.end_at >= now - timedelta(hours=14),
                )
            )
        )
        by_shift: dict[UUID, list[Assignment]] = defaultdict(list)
        for a in candidate_asgns:
            by_shift[a.shift_id].append(a)

        in_window_shifts: list[tuple[UUID, UUID | None, datetime, datetime]] = []
        for sid, asgns in sorted(by_shift.items(), key=lambda kv: min(x.start_at for x in kv[1]), reverse=True):
            seg_start = min(x.start_at for x in asgns)
            seg_end = max(x.end_at for x in asgns)
            in_window = (
                seg_start - timedelta(minutes=90) <= now <= seg_end
                if payload.event_type == "CHECK_IN"
                else seg_start <= now <= seg_end + timedelta(hours=3)
            )
            if in_window:
                in_window_shifts.append((sid, asgns[0].module_id, seg_start, seg_end))

        matched_shift_id: UUID | None = None
        matched_module_id: UUID | None = None
        matched_start: datetime | None = None
        matched_end: datetime | None = None
        matched_last_event: AttendanceEvent | None = None

        if payload.event_type == "CHECK_OUT" and in_window_shifts:
            # Prefer a shift that already has an open CHECK_IN (prevents night->day handover mismatch)
            for sid, mod_id, seg_start, seg_end in in_window_shifts:
                last_ev = self.db.scalar(
                    select(AttendanceEvent)
                    .where(
                        AttendanceEvent.employee_id == emp.id,
                        AttendanceEvent.occurred_at >= seg_start - timedelta(minutes=90),
                        AttendanceEvent.occurred_at <= seg_end + timedelta(hours=3),
                    )
                    .order_by(AttendanceEvent.occurred_at.desc())
                    .limit(1)
                )
                if last_ev is not None and last_ev.event_type == "CHECK_IN":
                    matched_shift_id, matched_module_id, matched_start, matched_end = sid, mod_id, seg_start, seg_end
                    matched_last_event = last_ev
                    break
        if matched_shift_id is None and in_window_shifts:
            matched_shift_id, matched_module_id, matched_start, matched_end = in_window_shifts[0]

        # Lock every month touched by this punch / overnight shift in chronological order (#12)
        lock_months: list[date] = [to_vn(now).date().replace(day=1)]
        if matched_start is not None:
            shift_month = to_vn(matched_start).date().replace(day=1)
            if shift_month not in lock_months:
                lock_months.append(shift_month)
        for m_date in sorted(lock_months):
            self._lock_open_period(m_date)

        if matched_shift_id is not None and matched_start is not None and matched_end is not None:
            last = matched_last_event or self.db.scalar(
                select(AttendanceEvent)
                .where(
                    AttendanceEvent.employee_id == emp.id,
                    AttendanceEvent.occurred_at >= matched_start - timedelta(minutes=90),
                    AttendanceEvent.occurred_at <= matched_end + timedelta(hours=3),
                )
                .order_by(AttendanceEvent.occurred_at.desc())
                .limit(1)
            )
            if payload.event_type == "CHECK_IN" and last and last.event_type == "CHECK_IN":
                raise ConflictError("Bạn đã check-in ca này. Chỉ có thể check-out tiếp theo.")
            if payload.event_type == "CHECK_IN" and last and last.event_type == "CHECK_OUT":
                raise ConflictError("Ca này đã check-out. Vui lòng gửi giải trình nếu cần sửa công.")
            if payload.event_type == "CHECK_OUT" and (not last or last.event_type != "CHECK_IN"):
                raise BusinessRuleError("ERR_CHECK_IN_REQUIRED", "Cần check-in trước khi check-out.")
        else:
            # Allow unscheduled punches so they surface as UNSCHEDULED_WORK exceptions (#8)
            last_recent = self.db.scalar(
                select(AttendanceEvent)
                .where(
                    AttendanceEvent.employee_id == emp.id,
                    AttendanceEvent.occurred_at >= now - timedelta(hours=16),
                )
                .order_by(AttendanceEvent.occurred_at.desc())
                .limit(1)
            )
            if payload.event_type == "CHECK_IN" and last_recent and last_recent.event_type == "CHECK_IN":
                raise ConflictError("Bạn đang có lượt check-in chưa check-out.")
            if payload.event_type == "CHECK_OUT" and (not last_recent or last_recent.event_type != "CHECK_IN"):
                raise BusinessRuleError("ERR_CHECK_IN_REQUIRED", "Cần check-in trước khi check-out.")

        # Anti-fraud telemetry & composite risk scoring
        coord_hash = hash_coordinates(payload.latitude, payload.longitude)
        device_hash = hash_device_identifier(payload.device_id, meta.user_agent if meta else None)
        exact_coord_replayed = (
            self.db.scalar(
                select(AttendanceEvent.id)
                .where(
                    AttendanceEvent.employee_id == emp.id,
                    AttendanceEvent.coord_hash == coord_hash,
                    AttendanceEvent.occurred_at >= now - timedelta(days=30),
                )
                .limit(1)
            )
            is not None
        )
        other_employees_on_device = (
            self._count_other_employees_on_device(device_hash, emp.id, now - timedelta(hours=12))
            if device_hash
            else 0
        )
        month_start_vn = to_vn(now).date().replace(day=1)
        monthly_adj_count = int(
            self.db.scalar(
                select(func.count(AttendanceAdjustment.id)).where(
                    AttendanceAdjustment.employee_id == emp.id,
                    AttendanceAdjustment.work_date >= month_start_vn,
                )
            )
            or 0
        )
        gps_age_ms = (
            max(0, int(now.timestamp() * 1000) - payload.gps_timestamp_ms)
            if payload.gps_timestamp_ms is not None
            else None
        )
        domain_samples = [
            GpsSample(
                latitude=s.latitude,
                longitude=s.longitude,
                accuracy_m=s.accuracy_m,
                timestamp_ms=s.timestamp_ms,
                altitude_m=s.altitude_m,
                speed_mps=s.speed_mps,
            )
            for s in payload.samples
        ]
        risk = evaluate_punch_risk(
            accuracy_m=payload.accuracy_m,
            near_boundary=geo.near_boundary,
            samples=domain_samples,
            gps_age_ms=gps_age_ms,
            exact_coord_replayed=exact_coord_replayed,
            other_employees_on_device=other_employees_on_device,
            off_factory_network=off_factory_network,
            monthly_adjustments_count=monthly_adj_count,
        )

        row = AttendanceEvent(
            employee_id=emp.id,
            event_type=payload.event_type,
            occurred_at=now,
            source="EMPLOYEE_GEOFENCE",
            external_event_id=payload.idempotency_key,
            shift_id=matched_shift_id,
            module_id=matched_module_id,
            created_by=actor.id,
            risk_score=risk.risk_score,
            risk_level=risk.risk_level,
            fraud_flags=list(risk.flags),
            device_hash=device_hash,
            coord_hash=coord_hash,
            gate_id=verified_gate_id,
            raw_payload={
                "accuracy_m": round(payload.accuracy_m, 1),
                "distance_m": round(geo.distance_m),
                "boundary_clearance_m": round(geo.signed_clearance_m, 1),
                "geofence_status": geo.status,
                "geofence_id": str(fence.id),
                "gate_id": str(verified_gate_id) if verified_gate_id else None,
                "shift_id": str(matched_shift_id) if matched_shift_id else None,
                "unscheduled": matched_shift_id is None,
                "sample_count": len(payload.samples),
                "gps_age_ms": gps_age_ms,
                "client_ip": client_ip,
                "off_factory_network": off_factory_network,
                "risk_score": risk.risk_score,
                "risk_level": risk.risk_level,
                "fraud_flags": list(risk.flags),
            },
        )
        self.db.add(row)
        try:
            self.db.flush()
        except IntegrityError:
            self.db.rollback()
            if payload.idempotency_key:
                existing = self.db.scalar(
                    select(AttendanceEvent).where(
                        AttendanceEvent.employee_id == emp.id,
                        AttendanceEvent.external_event_id == payload.idempotency_key,
                    )
                )
                if existing is not None:
                    return existing
            raise ConflictError("Lượt chấm công bị trùng.") from None

        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="EMPLOYEE_" + payload.event_type,
                entity_type="attendance_event",
                entity_id=row.id,
                after_state={
                    "employee_id": str(emp.id),
                    "shift_id": str(matched_shift_id) if matched_shift_id else None,
                    "unscheduled": matched_shift_id is None,
                    "geofence_status": geo.status,
                    "risk_score": risk.risk_score,
                    "risk_level": risk.risk_level,
                    "fraud_flags": list(risk.flags),
                    "gate_id": str(verified_gate_id) if verified_gate_id else None,
                },
            )
        )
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
        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.HR_MASTER,
                action="EMPLOYMENT_TERM_CREATED",
                entity_type="employment_term",
                entity_id=row.id,
                after_state={"employee_id": str(row.employee_id), "effective_from": row.effective_from.isoformat()},
            )
        )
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
        self._lock_open_period(to_vn(payload.occurred_at).date())
        row = AttendanceEvent(**payload.model_dump(), created_by=actor.id)
        self.db.add(row)
        try:
            self.db.flush()
        except IntegrityError as exc:
            self.db.rollback()
            raise ConflictError("Sự kiện chấm công bị trùng external_event_id.") from exc
        self.db.add(
            AuditLog(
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
            )
        )
        self.db.commit()
        self.db.refresh(row)
        return row

    def list_events(self, actor: User, employee_id: UUID | None = None, month: date | None = None) -> list[AttendanceEvent]:
        query = self._scope(
            select(AttendanceEvent),
            actor,
            AttendanceEvent,
            cast(func.timezone("Asia/Ho_Chi_Minh", AttendanceEvent.occurred_at), Date),
        )
        if employee_id is not None:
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

    def list_period_history(self, period_id: UUID) -> list[TimesheetPeriodHistory]:
        return list(
            self.db.scalars(
                select(TimesheetPeriodHistory)
                .where(TimesheetPeriodHistory.period_id == period_id)
                .order_by(TimesheetPeriodHistory.created_at.desc())
            )
        )

    def create_period(self, actor: User, payload: TimesheetPeriodCreate) -> TimesheetPeriod:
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
        if period.status == "APPROVED":
            raise BusinessRuleError("ERR_TIMESHEET_APPROVED", "Bảng công đang ở trạng thái Đã duyệt; cần HR trả lại Nháp trước khi đối soát lại.")

        m_first, m_last, period_start_vn, period_end_vn, days_in_month = self._month_bounds(period.period_month)
        holidays = self._load_holidays(m_first, m_last)

        # Include all employees whose employment window overlaps the period, including departed staff (#6)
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

        # Load full published shifts that overlap this month (reconstruct all segments before clipping #9)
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

        # Attendance events in window (+/- 14h buffer for cross-midnight shifts)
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

        # Approved leaves overlapping month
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

        # Load existing entries & lines for stable upsert (#2) — preserves confirmations & adjustment links!
        existing_entries = list(self.db.scalars(select(AttendanceEntry).where(AttendanceEntry.period_id == period.id)))
        existing_by_shift: dict[tuple[UUID, UUID], AttendanceEntry] = {}
        existing_unscheduled: dict[tuple[UUID, date, UUID | None], AttendanceEntry] = {}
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
            """Prefer explicit shift_id & ADJUSTMENT events, and mark superseded punches used (#4, #5)."""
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

            # 1. Reconcile each published shift of this employee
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

                term_rule = self._resolve_term(emp_terms, work_day)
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

                # Intersect approved leave with this shift (#10)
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
                    # Only invalidate confirmations if underlying punch facts changed (#2)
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
                self._apply_reconciled_to_entry(entry, rec)
                self.db.flush()
                touched_entry_ids.add(entry.id)
                emp_entries.append(entry)

            # 2. Reconcile unmatched events into UNSCHEDULED_WORK entries (#8)
            remaining = [
                e
                for e in emp_events
                if e.id not in used_event_ids and period_start_vn <= e.occurred_at < period_end_vn
            ]
            idx = 0
            while idx < len(remaining):
                ev = remaining[idx]
                ci_ev: AttendanceEvent | None = None
                co_ev: AttendanceEvent | None = None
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
                term_rule = self._resolve_term(emp_terms, work_day)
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
                self._apply_reconciled_to_entry(entry, rec)
                self.db.flush()
                touched_entry_ids.add(entry.id)
                emp_entries.append(entry)

            # 3. Compute monthly standard minutes only within employee's effective dates (#6)
            emp_from_date = max(m_first, to_vn(emp.effective_from).date())
            emp_to_date = min(m_last, to_vn(emp.effective_to).date()) if emp.effective_to else m_last
            standard_minutes = 0
            cur_day = emp_from_date
            shift_leave_days = {e.work_date for e in emp_entries if e.paid_leave_minutes > 0 or e.unpaid_leave_minutes > 0}
            extra_paid_leave = 0
            extra_unpaid_leave = 0
            while cur_day <= emp_to_date:
                t_rule = self._resolve_term(emp_terms, cur_day)
                if cur_day.isoweekday() != t_rule.weekly_rest_weekday:
                    standard_minutes += t_rule.standard_daily_minutes
                    # Per-day approved leave on eligible non-shift workdays (#10)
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

        # Clean up stale entries no longer belonging to any shift/event
        for ee in existing_entries:
            if ee.id not in touched_entry_ids:
                self.db.delete(ee)

        period.revision += 1
        self.db.commit()
        for ln in result_lines:
            self.db.refresh(ln)
        return result_lines

    def list_entries(self, actor: User, period_id: UUID) -> list[AttendanceEntry]:
        query = self._scope(
            select(AttendanceEntry).where(AttendanceEntry.period_id == period_id),
            actor,
            AttendanceEntry,
            AttendanceEntry.work_date,
        )
        entries = list(self.db.scalars(query.order_by(AttendanceEntry.work_date.asc())))
        event_ids = {
            eid
            for e in entries
            for eid in (e.check_in_event_id, e.check_out_event_id)
            if eid is not None
        }
        risk_by_event: dict[UUID, tuple[int, str, list[str]]] = {}
        if event_ids:
            rows = self.db.execute(
                select(
                    AttendanceEvent.id,
                    AttendanceEvent.risk_score,
                    AttendanceEvent.risk_level,
                    AttendanceEvent.fraud_flags,
                ).where(AttendanceEvent.id.in_(event_ids))
            ).all()
            for eid, r_score, r_level, r_flags in rows:
                risk_by_event[eid] = (int(r_score or 0), str(r_level or "LOW"), list(r_flags or []))
        level_rank = {"LOW": 0, "MEDIUM": 1, "HIGH": 2}
        for e in entries:
            max_score = 0
            max_level = "LOW"
            flags: list[str] = []
            for eid in (e.check_in_event_id, e.check_out_event_id):
                if eid in risk_by_event:
                    sc, lv, fl = risk_by_event[eid]
                    if sc > max_score:
                        max_score = sc
                    if level_rank.get(lv, 0) > level_rank.get(max_level, 0):
                        max_level = lv
                    for f in fl:
                        if f not in flags:
                            flags.append(f)
            e.risk_score = max_score  # type: ignore[attr-defined]
            e.risk_level = max_level  # type: ignore[attr-defined]
            e.fraud_flags = flags  # type: ignore[attr-defined]
        return entries

    def list_lines(self, actor: User, period_id: UUID) -> list[TimesheetLine]:
        if actor.role not in {UserRole.HR, UserRole.MANAGER, UserRole.EMPLOYEE}:
            raise ForbiddenError("Không có quyền xem tổng hợp bảng công.")
        query = select(TimesheetLine).where(TimesheetLine.period_id == period_id)
        if actor.role == UserRole.EMPLOYEE:
            query = self._scope(query, actor, TimesheetLine, TimesheetLine.created_at)
        return list(self.db.scalars(query))

    def confirm_entry(
        self,
        actor: User,
        entry_id: UUID,
        payload: AttendanceEntryConfirm | None = None,
    ) -> AttendanceEntry:
        if actor.role not in {UserRole.TEAM_LEAD, UserRole.SHIFT_LEAD, UserRole.MANAGER}:
            raise ForbiddenError("Chỉ Tổ trưởng, Trưởng ca hoặc Quản lý mới được xác nhận chấm công.")
        payload = payload or AttendanceEntryConfirm()
        query = self._scope(
            select(AttendanceEntry).where(AttendanceEntry.id == entry_id),
            actor,
            AttendanceEntry,
            AttendanceEntry.work_date,
        )
        entry = self.db.scalar(query)
        if not entry:
            raise NotFoundError("Không tìm thấy dòng chấm công.")
        period = self._lock_open_period(entry.work_date, entry.period_id)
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
        if actor.role in {UserRole.TEAM_LEAD, UserRole.SHIFT_LEAD}:
            entry.confirmed_by_lead_id = actor.id
            entry.confirmed_by_lead_role = actor.role.value
            entry.confirmed_by_lead_at = now
            if payload.note:
                entry.resolution_note = payload.note.strip()
        else:
            # Manager confirmation: guard minute-affecting anomalies (#14) and support OT approval (#11)
            entry.confirmed_by_manager_id = actor.id
            entry.confirmed_by_manager_at = now
            if payload.approve_ot:
                entry.ot_approved = True
                entry.ot_confirmed_by_id = actor.id
                entry.ot_confirmed_at = now
                if period is not None:
                    self._recalculate_single_entry(period, entry)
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
            self._refresh_employee_timesheet_line(period, entry.employee_id)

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
            )
        )
        self.db.commit()
        self.db.refresh(entry)
        return entry

    # ---- Attendance Adjustments (with HR self-approval guard & post-lock support) ----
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

        period = self._get_period_for_date(payload.work_date)
        if period and period.status == "APPROVED":
            raise BusinessRuleError(
                "ERR_TIMESHEET_APPROVED",
                "Bảng công đang ở trạng thái Đã duyệt; cần HR trả lại Nháp hoặc hoàn tất Khóa kỳ trước khi điều chỉnh.",
            )
        is_post_lock = bool(period and period.status == "LOCKED")
        if not is_post_lock:
            self._lock_open_period(payload.work_date)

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
                self._lock_open_period(entry.work_date, entry.period_id)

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
        self.db.commit()
        self.db.refresh(row)
        return row

    def list_adjustments(self, actor: User, period_id: UUID | None = None) -> list[AttendanceAdjustment]:
        query = self._scope(select(AttendanceAdjustment), actor, AttendanceAdjustment, AttendanceAdjustment.work_date)
        if period_id is not None:
            period = self.db.get(TimesheetPeriod, period_id)
            if period is None:
                return []
            m_first, m_last, _, _, _ = self._month_bounds(period.period_month)
            query = query.where(
                or_(
                    AttendanceAdjustment.period_id == period.id,
                    (AttendanceAdjustment.work_date >= m_first) & (AttendanceAdjustment.work_date <= m_last),
                )
            )
        return list(self.db.scalars(query.order_by(AttendanceAdjustment.created_at.desc())))

    def decide_adjustment(
        self,
        actor: User,
        adjustment_id: UUID,
        payload: AttendanceAdjustmentDecision,
    ) -> AttendanceAdjustment:
        if actor.role not in {UserRole.HR, UserRole.MANAGER}:
            raise ForbiddenError("Chỉ HR hoặc MANAGER mới được duyệt giải trình chấm công.")
        row = self.db.get(AttendanceAdjustment, adjustment_id)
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
            self._lock_open_period(row.work_date, target_period.id if target_period else None)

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
                # Append-only post-lock correction: resolve original entry and record exact category deltas (#10, #16)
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
                m_first, m_last, ps_vn, pe_vn, _ = self._month_bounds(target_period.period_month)
                holidays = self._load_holidays(m_first, m_last)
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

                # Compute incremental delta over previous approved post-lock adjustments on the same entry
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
                    term=self._resolve_term(terms, orig.work_date),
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

                # Apply correction, recalculate entry & monthly line in the SAME transaction (#2, #3, #4, #6)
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
                    self._recalculate_single_entry(target_period, entry)
                    entry.anomaly_resolved = True
                    entry.resolution_note = payload.note.strip() if payload.note else row.reason
                    self._refresh_employee_timesheet_line(target_period, entry.employee_id)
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
            )
        )
        self.db.commit()
        self.db.refresh(row)
        return row

    # ---- Monthly Timesheet Workflow: OPEN -> REVIEW -> APPROVED -> LOCKED (+ return) ----
    def submit_period_review(self, actor: User, period_id: UUID, payload: TimesheetPeriodAction) -> TimesheetPeriod:
        if actor.role not in {UserRole.TEAM_LEAD, UserRole.SHIFT_LEAD, UserRole.MANAGER, UserRole.HR}:
            raise ForbiddenError("Chỉ Tổ trưởng, Trưởng ca, Quản lý hoặc HR mới được gửi duyệt bảng công.")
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
            )
        )
        self.db.commit()
        self.db.refresh(period)
        return period

    def return_period(self, actor: User, period_id: UUID, payload: TimesheetPeriodReturn) -> TimesheetPeriod:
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
            )
        )
        self.db.commit()
        self.db.refresh(period)
        return period

    def approve_period(self, actor: User, period_id: UUID, payload: TimesheetPeriodAction) -> TimesheetPeriod:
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
            )
        )
        self.db.commit()
        self.db.refresh(period)
        return period

    def lock_period(self, actor: User, period_id: UUID, payload: TimesheetPeriodAction) -> TimesheetPeriod:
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
            )
        )
        self.db.commit()
        self.db.refresh(period)
        return period

from datetime import date
from uuid import UUID

from sqlalchemy.orm import Session

from app.core.deps import RequestMeta
from app.models.identity import User
from app.models.payroll import (
    AttendanceAdjustment,
    AttendanceEntry,
    AttendanceEvent,
    EmploymentTerm,
    TimesheetLine,
    TimesheetPeriod,
    TimesheetPeriodHistory,
)
from app.repositories.attendance_repo import AttendanceRepository
from app.schemas.attendance import (
    AttendanceAdjustmentCreate,
    AttendanceAdjustmentDecision,
    AttendanceEntryConfirm,
    AttendanceEventCreate,
    EmploymentTermCreate,
    FingerprintImportRequest,
    FingerprintImportResult,
    TimesheetPeriodAction,
    TimesheetPeriodCreate,
    TimesheetPeriodReadinessOut,
    TimesheetPeriodReturn,
)
from app.viewmodels.attendance_adjustment_vm import AttendanceAdjustmentViewModel
from app.viewmodels.attendance_event_vm import AttendanceEventViewModel
from app.viewmodels.attendance_reconcile_vm import (
    MINUTE_AFFECTING_ANOMALIES,
    AttendanceReconcileViewModel,
)
from app.viewmodels.timesheet_period_vm import (
    TimesheetPeriodViewModel,
    lock_open_period,
    scope_attendance_query,
)

__all__ = [
    "MINUTE_AFFECTING_ANOMALIES",
    "AttendanceViewModel",
]


class AttendanceViewModel:
    """Thin facade delegating to AttendanceEvent/Reconcile/Adjustment/TimesheetPeriod ViewModels."""

    def __init__(self, db: Session) -> None:
        self.db = db
        self.att_repo = AttendanceRepository(db)
        self.events_vm = AttendanceEventViewModel(
            db,
            scope_fn=scope_attendance_query,
            lock_open_period_fn=lambda wdate, pid=None: lock_open_period(db, wdate, pid),
        )
        self.period_vm = TimesheetPeriodViewModel(db)
        self.reconcile_vm = AttendanceReconcileViewModel(db)
        self.adjustment_vm = AttendanceAdjustmentViewModel(db)

    # ---- Employment Terms, Raw Events & Fingerprint Bulk Import ----
    def list_employment_terms(
        self,
        actor: User,
        employee_id: UUID | None = None,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[EmploymentTerm]:
        return self.events_vm.list_employment_terms(actor, employee_id, limit=limit, offset=offset)

    def create_employment_term(
        self,
        actor: User,
        payload: EmploymentTermCreate,
        meta: RequestMeta | None = None,
    ) -> EmploymentTerm:
        return self.events_vm.create_employment_term(actor, payload, meta=meta)

    def create_event(
        self,
        actor: User,
        payload: AttendanceEventCreate,
        meta: RequestMeta | None = None,
    ) -> AttendanceEvent:
        return self.events_vm.create_event(actor, payload, meta=meta)

    def list_events(
        self,
        actor: User,
        employee_id: UUID | None = None,
        month: date | None = None,
        *,
        limit: int = 500,
        offset: int = 0,
    ) -> list[AttendanceEvent]:
        return self.events_vm.list_events(
            actor, employee_id=employee_id, month=month, limit=limit, offset=offset
        )

    def import_fingerprint_events(
        self,
        actor: User,
        payload: FingerprintImportRequest,
        meta: RequestMeta | None = None,
    ) -> FingerprintImportResult:
        return self.events_vm.import_fingerprint_events(actor, payload, meta)

    # ---- Timesheet Periods & Lifecycle ----
    def list_periods(self, *, limit: int = 100, offset: int = 0) -> list[TimesheetPeriod]:
        return self.period_vm.list_periods(limit=limit, offset=offset)

    def list_period_history(
        self,
        actor: User,
        period_id: UUID,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[TimesheetPeriodHistory]:
        return self.period_vm.list_period_history(actor, period_id, limit=limit, offset=offset)

    def create_period(
        self,
        actor: User,
        payload: TimesheetPeriodCreate,
        meta: RequestMeta | None = None,
    ) -> TimesheetPeriod:
        return self.period_vm.create_period(actor, payload, meta=meta)

    def get_period_readiness(self, actor: User, period_id: UUID) -> TimesheetPeriodReadinessOut:
        return self.period_vm.get_period_readiness(actor, period_id)

    def submit_period_review(
        self,
        actor: User,
        period_id: UUID,
        payload: TimesheetPeriodAction,
        meta: RequestMeta | None = None,
    ) -> TimesheetPeriod:
        return self.period_vm.submit_period_review(actor, period_id, payload, meta=meta)

    def return_period(
        self,
        actor: User,
        period_id: UUID,
        payload: TimesheetPeriodReturn,
        meta: RequestMeta | None = None,
    ) -> TimesheetPeriod:
        return self.period_vm.return_period(actor, period_id, payload, meta=meta)

    def approve_period(
        self,
        actor: User,
        period_id: UUID,
        payload: TimesheetPeriodAction,
        meta: RequestMeta | None = None,
    ) -> TimesheetPeriod:
        return self.period_vm.approve_period(actor, period_id, payload, meta=meta)

    def lock_period(
        self,
        actor: User,
        period_id: UUID,
        payload: TimesheetPeriodAction,
        meta: RequestMeta | None = None,
    ) -> TimesheetPeriod:
        return self.period_vm.lock_period(actor, period_id, payload, meta=meta)

    # ---- Reconciliation, Entries, Lines & Confirmation ----
    def reconcile_period(
        self,
        actor: User,
        period_id: UUID,
        meta: RequestMeta | None = None,
    ) -> list[TimesheetLine]:
        return self.reconcile_vm.reconcile_period(actor, period_id, meta=meta)

    def list_entries(
        self,
        actor: User,
        period_id: UUID,
        *,
        limit: int = 1000,
        offset: int = 0,
    ) -> list[AttendanceEntry]:
        return self.reconcile_vm.list_entries(actor, period_id, limit=limit, offset=offset)

    def list_lines(
        self,
        actor: User,
        period_id: UUID,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[TimesheetLine]:
        return self.reconcile_vm.list_lines(actor, period_id, limit=limit, offset=offset)

    def confirm_entry(
        self,
        actor: User,
        entry_id: UUID,
        payload: AttendanceEntryConfirm | None = None,
        meta: RequestMeta | None = None,
    ) -> AttendanceEntry:
        return self.reconcile_vm.confirm_entry(actor, entry_id, payload, meta=meta)

    # ---- Attendance Adjustments ----
    def create_adjustment(
        self,
        actor: User,
        payload: AttendanceAdjustmentCreate,
        meta: RequestMeta | None = None,
    ) -> AttendanceAdjustment:
        return self.adjustment_vm.create_adjustment(actor, payload, meta=meta)

    def list_adjustments(
        self,
        actor: User,
        period_id: UUID | None = None,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[AttendanceAdjustment]:
        return self.adjustment_vm.list_adjustments(actor, period_id=period_id, limit=limit, offset=offset)

    def decide_adjustment(
        self,
        actor: User,
        adjustment_id: UUID,
        payload: AttendanceAdjustmentDecision,
        meta: RequestMeta | None = None,
    ) -> AttendanceAdjustment:
        return self.adjustment_vm.decide_adjustment(actor, adjustment_id, payload, meta=meta)

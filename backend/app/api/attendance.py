from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status

from app.core.deps import DbDep, RequestMetaDep, require_roles
from app.models.enums import UserRole
from app.models.identity import User
from app.schemas.attendance import (
    AttendanceAdjustmentCreate,
    AttendanceAdjustmentDecision,
    AttendanceAdjustmentOut,
    AttendanceEntryConfirm,
    AttendanceEntryOut,
    AttendanceEventCreate,
    AttendanceEventOut,
    EmploymentTermCreate,
    EmploymentTermOut,
    FingerprintImportRequest,
    FingerprintImportResult,
    TimesheetLineOut,
    TimesheetPeriodAction,
    TimesheetPeriodCreate,
    TimesheetPeriodHistoryOut,
    TimesheetPeriodOut,
    TimesheetPeriodReadinessOut,
    TimesheetPeriodReturn,
)
from app.viewmodels.attendance_vm import AttendanceViewModel

router = APIRouter(prefix="/attendance", tags=["Attendance & Timesheets"])

HRDep = Annotated[User, Depends(require_roles(UserRole.HR))]
AttendanceReadDep = Annotated[
    User,
    Depends(require_roles(UserRole.HR, UserRole.MANAGER, UserRole.TEAM_LEAD, UserRole.EMPLOYEE)),
]
OpsConfirmDep = Annotated[
    User,
    Depends(require_roles(UserRole.MANAGER, UserRole.TEAM_LEAD)),
]
OpsHistoryDep = Annotated[
    User,
    Depends(require_roles(UserRole.HR, UserRole.MANAGER, UserRole.TEAM_LEAD)),
]
AdjustReviewDep = Annotated[User, Depends(require_roles(UserRole.HR, UserRole.MANAGER))]
TimesheetTotalsDep = Annotated[User, Depends(require_roles(UserRole.HR, UserRole.MANAGER, UserRole.EMPLOYEE))]


@router.get("/employment-terms", response_model=list[EmploymentTermOut])
def list_employment_terms(
    actor: Annotated[User, Depends(require_roles(UserRole.HR, UserRole.EMPLOYEE))],
    db: DbDep,
    employee_id: Annotated[UUID | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return AttendanceViewModel(db).list_employment_terms(actor, employee_id, limit=limit, offset=offset)


@router.post("/employment-terms", response_model=EmploymentTermOut, status_code=status.HTTP_201_CREATED)
def create_employment_term(
    payload: EmploymentTermCreate,
    actor: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return AttendanceViewModel(db).create_employment_term(actor, payload, meta=meta)


@router.get("/events", response_model=list[AttendanceEventOut])
def list_attendance_events(
    actor: AttendanceReadDep,
    db: DbDep,
    employee_id: Annotated[UUID | None, Query()] = None,
    month: Annotated[date | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=2000)] = 500,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return AttendanceViewModel(db).list_events(
        actor, employee_id=employee_id, month=month, limit=limit, offset=offset
    )


@router.post("/events", response_model=AttendanceEventOut, status_code=status.HTTP_201_CREATED)
def create_attendance_event(
    payload: AttendanceEventCreate,
    actor: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return AttendanceViewModel(db).create_event(actor, payload, meta=meta)


@router.post("/events/import", response_model=FingerprintImportResult, status_code=status.HTTP_201_CREATED)
def import_fingerprint_events(
    payload: FingerprintImportRequest,
    actor: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return AttendanceViewModel(db).import_fingerprint_events(actor, payload, meta)


@router.get("/periods", response_model=list[TimesheetPeriodOut])
def list_timesheet_periods(
    _actor: AttendanceReadDep,
    db: DbDep,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return AttendanceViewModel(db).list_periods(limit=limit, offset=offset)


@router.post("/periods", response_model=TimesheetPeriodOut, status_code=status.HTTP_201_CREATED)
def create_timesheet_period(
    payload: TimesheetPeriodCreate,
    actor: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return AttendanceViewModel(db).create_period(actor, payload, meta=meta)


@router.post("/periods/{period_id}/reconcile", response_model=list[TimesheetLineOut])
def reconcile_timesheet_period(
    period_id: UUID,
    actor: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return AttendanceViewModel(db).reconcile_period(actor, period_id, meta=meta)


@router.get("/periods/{period_id}/entries", response_model=list[AttendanceEntryOut])
def list_period_entries(
    period_id: UUID,
    actor: AttendanceReadDep,
    db: DbDep,
    limit: Annotated[int, Query(ge=1, le=2000)] = 1000,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return AttendanceViewModel(db).list_entries(actor, period_id, limit=limit, offset=offset)


@router.get("/periods/{period_id}/lines", response_model=list[TimesheetLineOut])
def list_period_lines(
    period_id: UUID,
    actor: TimesheetTotalsDep,
    db: DbDep,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return AttendanceViewModel(db).list_lines(actor, period_id, limit=limit, offset=offset)


@router.post("/entries/{entry_id}/confirm", response_model=AttendanceEntryOut)
def confirm_attendance_entry(
    entry_id: UUID,
    actor: OpsConfirmDep,
    db: DbDep,
    meta: RequestMetaDep,
    payload: AttendanceEntryConfirm | None = None,
):
    return AttendanceViewModel(db).confirm_entry(actor, entry_id, payload, meta=meta)


@router.get("/adjustments", response_model=list[AttendanceAdjustmentOut])
def list_attendance_adjustments(
    actor: AttendanceReadDep,
    db: DbDep,
    period_id: Annotated[UUID | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return AttendanceViewModel(db).list_adjustments(actor, period_id=period_id, limit=limit, offset=offset)


@router.post("/adjustments", response_model=AttendanceAdjustmentOut, status_code=status.HTTP_201_CREATED)
def create_attendance_adjustment(
    payload: AttendanceAdjustmentCreate,
    actor: Annotated[User, Depends(require_roles(UserRole.EMPLOYEE, UserRole.HR))],
    db: DbDep,
    meta: RequestMetaDep,
):
    return AttendanceViewModel(db).create_adjustment(actor, payload, meta=meta)


@router.post("/adjustments/{adjustment_id}/decision", response_model=AttendanceAdjustmentOut)
def decide_attendance_adjustment(
    adjustment_id: UUID,
    payload: AttendanceAdjustmentDecision,
    actor: AdjustReviewDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return AttendanceViewModel(db).decide_adjustment(actor, adjustment_id, payload, meta=meta)


@router.get("/periods/{period_id}/history", response_model=list[TimesheetPeriodHistoryOut])
def list_timesheet_period_history(
    period_id: UUID,
    actor: OpsHistoryDep,
    db: DbDep,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return AttendanceViewModel(db).list_period_history(actor, period_id, limit=limit, offset=offset)


@router.get("/periods/{period_id}/readiness", response_model=TimesheetPeriodReadinessOut)
def get_timesheet_period_readiness(period_id: UUID, actor: AdjustReviewDep, db: DbDep):
    return AttendanceViewModel(db).get_period_readiness(actor, period_id)


@router.post("/periods/{period_id}/review", response_model=TimesheetPeriodOut)
def submit_timesheet_review(
    period_id: UUID,
    payload: TimesheetPeriodAction,
    actor: OpsHistoryDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return AttendanceViewModel(db).submit_period_review(actor, period_id, payload, meta=meta)


@router.post("/periods/{period_id}/return", response_model=TimesheetPeriodOut)
def return_timesheet_period(
    period_id: UUID,
    payload: TimesheetPeriodReturn,
    actor: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return AttendanceViewModel(db).return_period(actor, period_id, payload, meta=meta)


@router.post("/periods/{period_id}/approve", response_model=TimesheetPeriodOut)
def approve_timesheet_period(
    period_id: UUID,
    payload: TimesheetPeriodAction,
    actor: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return AttendanceViewModel(db).approve_period(actor, period_id, payload, meta=meta)


@router.post("/periods/{period_id}/lock", response_model=TimesheetPeriodOut)
def lock_timesheet_period(
    period_id: UUID,
    payload: TimesheetPeriodAction,
    actor: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return AttendanceViewModel(db).lock_period(actor, period_id, payload, meta=meta)

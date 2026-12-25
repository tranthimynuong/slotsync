from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status

from app.core.deps import DbDep, RequestMetaDep, require_roles
from app.models.enums import UserRole
from app.models.identity import User
from app.schemas.payroll import (
    CompensationTermCreate,
    CompensationTermOut,
    EmployeeAccrualOut,
    PayrollPeriodCreate,
    PayrollPeriodOut,
    PayrollPolicyOut,
    PayrollRunAction,
    PayrollRunKind,
    PayrollRunOut,
    PayslipOut,
)
from app.viewmodels.payroll_vm import PayrollViewModel

router = APIRouter(prefix="/payroll", tags=["Payroll & Payslips"])

HRDep = Annotated[User, Depends(require_roles(UserRole.HR))]
PayslipReadDep = Annotated[User, Depends(require_roles(UserRole.HR, UserRole.EMPLOYEE))]


@router.get("/me/accrual", response_model=EmployeeAccrualOut)
def my_payroll_accrual(actor: Annotated[User, Depends(require_roles(UserRole.EMPLOYEE))], db: DbDep):
    return PayrollViewModel(db).my_accrual(actor)


@router.get("/compensation-terms", response_model=list[CompensationTermOut])
def list_compensation_terms(
    actor: HRDep,
    db: DbDep,
    employee_id: Annotated[UUID | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return PayrollViewModel(db).list_compensation_terms(
        actor, employee_id=employee_id, limit=limit, offset=offset
    )


@router.post("/compensation-terms", response_model=CompensationTermOut, status_code=status.HTTP_201_CREATED)
def create_compensation_term(
    payload: CompensationTermCreate,
    actor: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PayrollViewModel(db).create_compensation_term(actor, payload, meta=meta)


@router.get("/policies", response_model=list[PayrollPolicyOut])
def list_payroll_policies(actor: HRDep, db: DbDep):
    return PayrollViewModel(db).list_policies(actor)


@router.get("/periods", response_model=list[PayrollPeriodOut])
def list_payroll_periods(
    actor: HRDep,
    db: DbDep,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return PayrollViewModel(db).list_periods(actor, limit=limit, offset=offset)


@router.post("/periods", response_model=PayrollPeriodOut, status_code=status.HTTP_201_CREATED)
def create_payroll_period(
    payload: PayrollPeriodCreate,
    actor: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PayrollViewModel(db).create_period(actor, payload, meta=meta)


@router.post("/periods/{period_id}/calculate", response_model=PayrollRunOut, status_code=status.HTTP_201_CREATED)
def calculate_payroll_draft(
    period_id: UUID,
    actor: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
    run_kind: Annotated[PayrollRunKind, Query()] = "REGULAR",
):
    return PayrollViewModel(db).calculate_draft_run(actor, period_id, run_kind=run_kind, meta=meta)


@router.get("/periods/{period_id}/runs", response_model=list[PayrollRunOut])
def list_payroll_runs(
    period_id: UUID,
    actor: HRDep,
    db: DbDep,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return PayrollViewModel(db).list_runs(actor, period_id, limit=limit, offset=offset)


@router.post("/runs/{run_id}/finalize", response_model=PayrollRunOut)
def finalize_payroll_run(
    run_id: UUID,
    payload: PayrollRunAction,
    actor: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PayrollViewModel(db).finalize_run(actor, run_id, payload, meta=meta)


@router.post("/periods/{period_id}/mark-paid", response_model=PayrollPeriodOut)
def mark_payroll_paid(
    period_id: UUID,
    payload: PayrollRunAction,
    actor: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PayrollViewModel(db).mark_paid(actor, period_id, payload, meta=meta)


@router.get("/payslips", response_model=list[PayslipOut])
def list_payslips(
    actor: PayslipReadDep,
    db: DbDep,
    run_id: Annotated[UUID | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return PayrollViewModel(db).list_payslips(actor, run_id=run_id, limit=limit, offset=offset)

from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status

from app.core.deps import CurrentUserDep, DbDep, RequestMetaDep, require_roles
from app.models.enums import UserRole
from app.models.identity import User
from app.schemas.planning import (
    AnnualPlanCreate,
    AnnualPlanOut,
    AnnualRuleCreate,
    AnnualRuleOut,
    AnnualStaffingRuleCreate,
    AnnualStaffingRuleOut,
    EmployeeModuleCreate,
    EmployeeModuleOut,
    GeneratedWeekOut,
    GenerateWeekFromMonthly,
    ModuleAssignLead,
    ModuleCreate,
    ModuleOut,
    MonthlyDayOut,
    MonthlyDayPatch,
    MonthlyPlanCreate,
    MonthlyPlanOut,
    MonthlyRebaseRequest,
    MonthlyRequirementCreate,
    MonthlyRequirementOut,
    MonthlyRequirementPatch,
    OperatingDayOut,
    OvertimeRegistrationCreate,
    OvertimeRegistrationDecision,
    OvertimeRegistrationOut,
    PlanPublishRequest,
    PlanSubmitReviewRequest,
    RotationOut,
    WeeklyCutoffOut,
)
from app.viewmodels.planning_vm import PlanningViewModel

router = APIRouter(prefix="/planning", tags=["Hierarchical Planning"])
Manager = Annotated[User, Depends(require_roles(UserRole.MANAGER))]
Planner = Annotated[User, Depends(require_roles(UserRole.MANAGER))]
Reader = Annotated[User, Depends(require_roles(UserRole.MANAGER, UserRole.TEAM_LEAD, UserRole.HR))]
Employee = Annotated[User, Depends(require_roles(UserRole.EMPLOYEE))]


@router.get("/weekly-cutoff", response_model=WeeklyCutoffOut)
def get_weekly_cutoff(week_start: date, _actor: CurrentUserDep, db: DbDep):
    return PlanningViewModel(db).get_weekly_cutoff(week_start)


@router.get("/modules", response_model=list[ModuleOut])
def list_modules(actor: Reader, db: DbDep):
    return PlanningViewModel(db).list_modules(actor)


@router.patch("/modules/{module_id}/module-lead", response_model=ModuleOut)
def assign_module_lead(
    module_id: UUID,
    payload: ModuleAssignLead,
    actor: Manager,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).assign_module_lead(actor, module_id, payload.module_lead_user_id, meta=meta)


@router.patch(
    "/modules/{module_id}/shift-lead",
    response_model=ModuleOut,
    deprecated=True,
    include_in_schema=False,
)
def assign_module_shift_lead(
    module_id: UUID,
    payload: ModuleAssignLead,
    actor: Manager,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).assign_module_lead(actor, module_id, payload.module_lead_user_id, meta=meta)


@router.get("/rotations", response_model=list[RotationOut])
def list_rotations(_actor: Reader, db: DbDep):
    return PlanningViewModel(db).list_rotations()


@router.post("/modules", response_model=ModuleOut, status_code=status.HTTP_201_CREATED)
def create_module(payload: ModuleCreate, actor: Manager, db: DbDep, meta: RequestMetaDep):
    return PlanningViewModel(db).create_module(payload, actor=actor, meta=meta)


@router.post("/employee-modules", response_model=EmployeeModuleOut, status_code=status.HTTP_201_CREATED)
def assign_employee_module(payload: EmployeeModuleCreate, actor: Manager, db: DbDep, meta: RequestMetaDep):
    return PlanningViewModel(db).assign_employee_module(payload, actor=actor, meta=meta)


@router.get("/annual", response_model=list[AnnualPlanOut])
def list_annual(
    actor: Reader,
    db: DbDep,
    year: Annotated[int | None, Query(ge=1900, le=2100)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return PlanningViewModel(db).list_annual_for_actor(actor, year, limit=limit, offset=offset)


@router.post("/annual", response_model=AnnualPlanOut, status_code=status.HTTP_201_CREATED)
def create_annual(payload: AnnualPlanCreate, actor: Manager, db: DbDep, meta: RequestMetaDep):
    return PlanningViewModel(db).create_annual(actor, payload, meta=meta)


@router.post("/annual/{plan_id}/rules", response_model=AnnualRuleOut, status_code=status.HTTP_201_CREATED)
def add_annual_rule(plan_id: UUID, payload: AnnualRuleCreate, actor: Manager, db: DbDep, meta: RequestMetaDep):
    return PlanningViewModel(db).add_rule(plan_id, payload, actor=actor, meta=meta)


@router.post("/annual/{plan_id}/staffing-rules", response_model=AnnualStaffingRuleOut, status_code=status.HTTP_201_CREATED)
def add_annual_staffing_rule(
    plan_id: UUID,
    payload: AnnualStaffingRuleCreate,
    actor: Manager,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).add_staffing_rule(plan_id, payload, actor=actor, meta=meta)


@router.get("/annual/{plan_id}/staffing-rules", response_model=list[AnnualStaffingRuleOut])
def list_annual_staffing_rules(plan_id: UUID, actor: Reader, db: DbDep):
    vm = PlanningViewModel(db)
    vm.assert_annual_read_scope(actor, plan_id)
    return vm.list_annual_staffing_rules(plan_id)


@router.get("/annual/{plan_id}/days", response_model=list[OperatingDayOut])
def annual_days(plan_id: UUID, start: date, end: date, actor: Reader, db: DbDep):
    vm = PlanningViewModel(db)
    vm.assert_annual_read_scope(actor, plan_id)
    return vm.annual_days(plan_id, start, end)


@router.post("/annual/{plan_id}/submit-review", response_model=AnnualPlanOut)
def submit_annual_review(
    plan_id: UUID,
    payload: PlanSubmitReviewRequest,
    actor: Manager,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).submit_annual_review(actor, plan_id, payload, meta=meta)


@router.post("/annual/{plan_id}/publish", response_model=AnnualPlanOut)
def publish_annual(
    plan_id: UUID,
    payload: PlanPublishRequest,
    actor: Manager,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).publish_annual(actor, plan_id, payload, meta=meta)


@router.get("/monthly", response_model=list[MonthlyPlanOut])
def list_monthly(
    actor: Reader,
    db: DbDep,
    month_start: date | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return PlanningViewModel(db).list_monthly(actor, month_start, limit=limit, offset=offset)


@router.post("/monthly", response_model=MonthlyPlanOut, status_code=status.HTTP_201_CREATED)
def create_monthly(payload: MonthlyPlanCreate, actor: Planner, db: DbDep, meta: RequestMetaDep):
    return PlanningViewModel(db).create_monthly(actor, payload, meta=meta)


@router.post("/monthly/{plan_id}/rebase", response_model=MonthlyPlanOut)
def rebase_monthly(
    plan_id: UUID,
    payload: MonthlyRebaseRequest,
    actor: Planner,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).rebase_monthly(actor, plan_id, payload, meta=meta)


@router.post("/monthly/{plan_id}/submit-review", response_model=MonthlyPlanOut)
def submit_monthly_review(
    plan_id: UUID,
    payload: PlanSubmitReviewRequest,
    actor: Planner,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).submit_monthly_review(actor, plan_id, payload, meta=meta)


@router.post("/monthly/{plan_id}/publish", response_model=MonthlyPlanOut)
def publish_monthly(
    plan_id: UUID,
    payload: PlanPublishRequest,
    actor: Manager,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).publish_monthly(actor, plan_id, payload, meta=meta)


@router.get("/monthly/{plan_id}/days", response_model=list[MonthlyDayOut])
def monthly_days(plan_id: UUID, actor: Reader, db: DbDep):
    return PlanningViewModel(db).monthly_days(actor, plan_id)


@router.get("/monthly/{plan_id}/requirements", response_model=list[MonthlyRequirementOut])
def monthly_requirements(plan_id: UUID, actor: Reader, db: DbDep):
    return PlanningViewModel(db).monthly_requirements(actor, plan_id)


@router.post("/monthly/{plan_id}/requirements", response_model=MonthlyRequirementOut, status_code=status.HTTP_201_CREATED)
def add_monthly_requirement(
    plan_id: UUID,
    payload: MonthlyRequirementCreate,
    actor: Planner,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).add_monthly_requirement(actor, plan_id, payload, meta=meta)


@router.patch("/monthly/{plan_id}/requirements/{item_id}", response_model=MonthlyRequirementOut)
def patch_monthly_requirement(
    plan_id: UUID,
    item_id: UUID,
    payload: MonthlyRequirementPatch,
    actor: Planner,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).patch_monthly_requirement(actor, plan_id, item_id, payload, meta=meta)


@router.patch("/monthly/{plan_id}/days/{day_id}", response_model=MonthlyDayOut)
def patch_monthly_day(
    plan_id: UUID,
    day_id: UUID,
    payload: MonthlyDayPatch,
    actor: Planner,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).patch_monthly_day(actor, plan_id, day_id, payload, meta=meta)


@router.post("/weekly/generate", response_model=GeneratedWeekOut)
def generate_week(
    payload: GenerateWeekFromMonthly,
    actor: Planner,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).generate_week_from_monthly(actor, payload, meta=meta)


@router.post("/overtime-registrations", response_model=OvertimeRegistrationOut, status_code=status.HTTP_201_CREATED)
def register_overtime(
    payload: OvertimeRegistrationCreate,
    actor: Employee,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).register_overtime(actor, payload, meta=meta)


@router.get("/overtime-registrations", response_model=list[OvertimeRegistrationOut])
def list_overtime_registrations(
    actor: Annotated[User, Depends(require_roles(UserRole.MANAGER, UserRole.HR, UserRole.EMPLOYEE))],
    db: DbDep,
    week_start: date | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return PlanningViewModel(db).list_overtime_registrations(
        actor, week_start, limit=limit, offset=offset
    )


@router.post("/overtime-registrations/{registration_id}/decision", response_model=OvertimeRegistrationOut)
def decide_overtime_registration(
    registration_id: UUID,
    payload: OvertimeRegistrationDecision,
    actor: Planner,
    db: DbDep,
    meta: RequestMetaDep,
):
    return PlanningViewModel(db).decide_overtime_registration(actor, registration_id, payload, meta=meta)

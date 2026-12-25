from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status

from app.core.deps import CurrentUserDep, DbDep, RequestMetaDep, require_roles
from app.models.enums import EmployeeStatus, UserRole
from app.models.identity import User
from app.schemas.common import MessageResponse
from app.schemas.hr import (
    CapabilityOut,
    EmployeeCapabilityCreate,
    EmployeeCapabilityOut,
    EmployeeCapabilityUpdate,
    EmployeeCreate,
    EmployeeOut,
    EmployeeUpdate,
    InitialOTBalanceCreate,
    PositionOut,
    TeamOut,
    WorkPlanGenerateRequest,
    WorkPlanOut,
    WorkPlanUpdate,
)
from app.viewmodels.hr_vm import HRViewModel

router = APIRouter(tags=["HR & Master Data"])

HRDep = Annotated[User, Depends(require_roles(UserRole.HR))]
HRReadDep = Annotated[
    User,
    Depends(
        require_roles(
            UserRole.HR,
            UserRole.MANAGER,
            UserRole.TEAM_LEAD,
            UserRole.EMPLOYEE,
        )
    ),
]
WorkPlanReadDep = Annotated[
    User,
    Depends(
        require_roles(
            UserRole.HR,
            UserRole.MANAGER,
            UserRole.TEAM_LEAD,
            UserRole.EMPLOYEE,
        )
    ),
]


@router.get("/teams")
def list_teams(actor: HRReadDep, db: DbDep) -> list[TeamOut]:
    return [TeamOut.model_validate(t) for t in HRViewModel(db).list_teams(actor)]


@router.get("/positions")
def list_positions(_actor: CurrentUserDep, db: DbDep) -> list[PositionOut]:
    return HRViewModel(db).list_positions()


@router.get("/capabilities")
def list_capabilities(_actor: HRReadDep, db: DbDep) -> list[CapabilityOut]:
    return [CapabilityOut.model_validate(c) for c in HRViewModel(db).hr_repo.list_capabilities()]


@router.get("/employees")
def list_employees(
    actor: HRReadDep,
    db: DbDep,
    status_filter: Annotated[EmployeeStatus | None, Query(alias="status")] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[EmployeeOut]:
    emps = HRViewModel(db).list_employees(actor, status=status_filter, limit=limit, offset=offset)
    return [EmployeeOut.model_validate(e) for e in emps]


@router.post("/employees", status_code=status.HTTP_201_CREATED)
def create_employee(
    payload: EmployeeCreate,
    hr_user: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> EmployeeOut:
    emp = HRViewModel(db).create_employee(hr_user, payload, meta)
    return EmployeeOut.model_validate(emp)


@router.patch("/employees/{employee_id}")
def update_employee(
    employee_id: UUID,
    payload: EmployeeUpdate,
    hr_user: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> EmployeeOut:
    emp = HRViewModel(db).update_employee(hr_user, employee_id, payload, meta)
    return EmployeeOut.model_validate(emp)


@router.post("/employees/{employee_id}/capabilities", status_code=status.HTTP_201_CREATED)
def add_employee_capability(
    employee_id: UUID,
    payload: EmployeeCapabilityCreate,
    hr_user: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> EmployeeCapabilityOut:
    cap = HRViewModel(db).add_employee_capability(hr_user, employee_id, payload, meta)
    return EmployeeCapabilityOut.model_validate(cap)


@router.put("/employees/{employee_id}/capabilities")
def replace_employee_capabilities(
    employee_id: UUID,
    payload: list[EmployeeCapabilityCreate],
    hr_user: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> list[EmployeeCapabilityOut]:
    caps = HRViewModel(db).replace_employee_capabilities(hr_user, employee_id, payload, meta)
    return [EmployeeCapabilityOut.model_validate(c) for c in caps]


@router.patch("/capabilities/{cap_id}")
def update_employee_capability(
    cap_id: UUID,
    payload: EmployeeCapabilityUpdate,
    hr_user: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> EmployeeCapabilityOut:
    cap = HRViewModel(db).update_employee_capability(hr_user, cap_id, payload, meta)
    return EmployeeCapabilityOut.model_validate(cap)


@router.get("/work-plans")
def list_work_plans(
    actor: WorkPlanReadDep,
    db: DbDep,
    week_start: Annotated[date | None, Query()] = None,
) -> list[WorkPlanOut]:
    rows = HRViewModel(db).list_work_plans(actor, week_start=week_start)
    return [WorkPlanOut.model_validate(w) for w in rows]


@router.post("/work-plans/generate", status_code=status.HTTP_201_CREATED)
def generate_work_plans(
    payload: WorkPlanGenerateRequest,
    hr_user: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> list[WorkPlanOut]:
    rows = HRViewModel(db).generate_work_plans_from_cycle(hr_user, payload, meta)
    return [WorkPlanOut.model_validate(w) for w in rows]


@router.patch("/work-plans/{wp_id}")
def update_work_plan(
    wp_id: UUID,
    payload: WorkPlanUpdate,
    hr_user: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> WorkPlanOut:
    row = HRViewModel(db).update_work_plan(hr_user, wp_id, payload, meta)
    return WorkPlanOut.model_validate(row)


@router.post("/overtime-balances", status_code=status.HTTP_201_CREATED)
def record_initial_ot_balance(
    payload: InitialOTBalanceCreate,
    hr_user: HRDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> MessageResponse:
    HRViewModel(db).add_initial_ot_balance(hr_user, payload, meta)
    return MessageResponse(message="Đã ghi nhận quỹ OT đầu kỳ cho nhân viên.")

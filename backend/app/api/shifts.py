from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status

from app.core.deps import DbDep, RequestMetaDep, require_roles
from app.models.enums import UserRole
from app.models.identity import User
from app.schemas.shifts import (
    DemandOut,
    DemandUpdate,
    GenerateWeekShiftsRequest,
    ShiftOut,
    ShiftTemplateOut,
)
from app.viewmodels.shift_vm import ShiftViewModel

router = APIRouter(tags=["Shifts & Demands"])

ManagerDep = Annotated[User, Depends(require_roles(UserRole.MANAGER))]
ShiftReadDep = Annotated[
    User,
    Depends(
        require_roles(
            UserRole.MANAGER,
            UserRole.SHIFT_LEAD,
            UserRole.TEAM_LEAD,
            UserRole.HR,
            UserRole.EMPLOYEE,
        )
    ),
]


@router.get("/shift-templates")
def list_shift_templates(_actor: ShiftReadDep, db: DbDep) -> list[ShiftTemplateOut]:
    return [ShiftTemplateOut.model_validate(t) for t in ShiftViewModel(db).list_templates()]


@router.get("/shifts")
def list_week_shifts(
    week_start: Annotated[date, Query()],
    _actor: ShiftReadDep,
    db: DbDep,
) -> list[ShiftOut]:
    return [ShiftOut.model_validate(s) for s in ShiftViewModel(db).list_shifts_for_week(week_start)]


@router.post("/shifts/generate-week", status_code=status.HTTP_201_CREATED)
def generate_week_shifts(
    payload: GenerateWeekShiftsRequest,
    manager: ManagerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> list[ShiftOut]:
    shifts = ShiftViewModel(db).generate_week_shifts(manager, payload, meta)
    return [ShiftOut.model_validate(s) for s in shifts]


@router.get("/demands")
def list_demands(
    week_start: Annotated[date, Query()],
    _actor: ShiftReadDep,
    db: DbDep,
) -> list[DemandOut]:
    return [DemandOut.model_validate(d) for d in ShiftViewModel(db).list_demands(week_start)]


@router.patch("/demands/{demand_id}")
def update_demand(
    demand_id: UUID,
    payload: DemandUpdate,
    manager: ManagerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> DemandOut:
    demand = ShiftViewModel(db).update_demand(manager, demand_id, payload, meta)
    return DemandOut.model_validate(demand)

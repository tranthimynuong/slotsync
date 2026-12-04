from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status

from app.core.deps import DbDep, RequestMetaDep, require_roles
from app.models.enums import LeaveStatus, UserRole
from app.models.identity import User
from app.schemas.requests import (
    LeaveDecisionRequest,
    LeaveRequestCreate,
    LeaveRequestOut,
    PreferenceOut,
    PreferencesUpsertRequest,
)
from app.viewmodels.request_vm import RequestViewModel

router = APIRouter(tags=["Preferences & Leave"])

EmployeeDep = Annotated[User, Depends(require_roles(UserRole.EMPLOYEE))]
ManagerDep = Annotated[User, Depends(require_roles(UserRole.MANAGER))]
EmpOrManagerDep = Annotated[
    User,
    Depends(
        require_roles(
            UserRole.EMPLOYEE,
            UserRole.MANAGER,
            UserRole.SHIFT_LEAD,
            UserRole.TEAM_LEAD,
        )
    ),
]


@router.get("/preferences")
def list_preferences(
    actor: EmpOrManagerDep,
    db: DbDep,
    week_start: Annotated[date | None, Query()] = None,
) -> list[PreferenceOut]:
    rows = RequestViewModel(db).list_preferences(actor, week_start=week_start)
    return [PreferenceOut.model_validate(p) for p in rows]


@router.put("/preferences")
def upsert_preferences(
    payload: PreferencesUpsertRequest,
    employee: EmployeeDep,
    db: DbDep,
) -> list[PreferenceOut]:
    rows = RequestViewModel(db).upsert_preferences(employee, payload)
    return [PreferenceOut.model_validate(p) for p in rows]


@router.get("/leave-requests")
def list_leave_requests(
    actor: EmpOrManagerDep,
    db: DbDep,
    status_filter: Annotated[LeaveStatus | None, Query(alias="status")] = None,
) -> list[LeaveRequestOut]:
    return RequestViewModel(db).list_leave_details(actor, status=status_filter)


@router.post("/leave-requests", status_code=status.HTTP_201_CREATED)
def create_leave_request(
    payload: LeaveRequestCreate,
    employee: EmployeeDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> LeaveRequestOut:
    lv = RequestViewModel(db).create_leave_request(employee, payload, meta)
    return LeaveRequestOut.model_validate(lv)


@router.post("/leave-requests/{leave_id}/cancel")
def cancel_leave_request(
    leave_id: UUID,
    employee: EmployeeDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> LeaveRequestOut:
    lv = RequestViewModel(db).cancel_leave_request(employee, leave_id, meta)
    return LeaveRequestOut.model_validate(lv)


@router.post("/leave-requests/{leave_id}/decision")
def decide_leave_request(
    leave_id: UUID,
    payload: LeaveDecisionRequest,
    manager: ManagerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> LeaveRequestOut:
    lv = RequestViewModel(db).decide_leave_request(manager, leave_id, payload, meta)
    return LeaveRequestOut.model_validate(lv)

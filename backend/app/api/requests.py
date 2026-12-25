from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status

from app.core.deps import DbDep, RequestMetaDep, require_roles
from app.models.enums import LeaveStatus, SwapStatus, UserRole
from app.models.identity import User
from app.schemas.requests import (
    LeaveDecisionRequest,
    LeaveRequestCreate,
    LeaveRequestOut,
    PreferenceOut,
    PreferencesUpsertRequest,
    ShiftSwapCreate,
    ShiftSwapDecision,
    ShiftSwapOut,
    ShiftSwapPreviewOut,
    ShiftSwapRespond,
    SwapPeerCandidateOut,
)
from app.viewmodels.request_vm import RequestViewModel
from app.viewmodels.swap_vm import SwapViewModel

router = APIRouter(tags=["Preferences & Leave"])

EmployeeDep = Annotated[User, Depends(require_roles(UserRole.EMPLOYEE))]
ManagerDep = Annotated[User, Depends(require_roles(UserRole.MANAGER))]
SwapDeciderDep = Annotated[User, Depends(require_roles(UserRole.MANAGER))]
SwapReaderDep = Annotated[
    User,
    Depends(
        require_roles(
            UserRole.EMPLOYEE,
            UserRole.MANAGER,
            UserRole.TEAM_LEAD,
            UserRole.HR,
        )
    ),
]
EmpOrManagerDep = Annotated[
    User,
    Depends(
        require_roles(
            UserRole.EMPLOYEE,
            UserRole.MANAGER,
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
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[LeaveRequestOut]:
    return RequestViewModel(db).list_leave_details(
        actor, status=status_filter, limit=limit, offset=offset
    )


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


# ---- Shift Swaps (Direct 1-1 & Open Shift Giveaway) ----


@router.get("/shift-swaps")
def list_shift_swaps(
    actor: SwapReaderDep,
    db: DbDep,
    status_filter: Annotated[SwapStatus | None, Query(alias="status")] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[ShiftSwapOut]:
    return SwapViewModel(db).list_swaps(
        actor, status_filter=status_filter, limit=limit, offset=offset
    )


@router.get("/shift-swaps/eligible-peers")
def list_shift_swap_eligible_peers(
    assignment_id: Annotated[UUID, Query()],
    employee: EmployeeDep,
    db: DbDep,
) -> list[SwapPeerCandidateOut]:
    return SwapViewModel(db).list_eligible_peers(employee, assignment_id)


@router.post("/shift-swaps", status_code=status.HTTP_201_CREATED)
def create_shift_swap(
    payload: ShiftSwapCreate,
    employee: EmployeeDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> ShiftSwapOut:
    return SwapViewModel(db).create_swap(employee, payload, meta)


@router.get("/shift-swaps/{swap_id}/preview")
def preview_shift_swap(
    swap_id: UUID,
    employee: EmployeeDep,
    db: DbDep,
) -> ShiftSwapPreviewOut:
    return SwapViewModel(db).preview_swap(employee, swap_id)


@router.post("/shift-swaps/{swap_id}/respond")
def respond_shift_swap(
    swap_id: UUID,
    payload: ShiftSwapRespond,
    employee: EmployeeDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> ShiftSwapOut:
    return SwapViewModel(db).respond_swap(employee, swap_id, payload, meta)


@router.post("/shift-swaps/{swap_id}/cancel")
def cancel_shift_swap(
    swap_id: UUID,
    employee: EmployeeDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> ShiftSwapOut:
    return SwapViewModel(db).cancel_swap(employee, swap_id, meta)


@router.post("/shift-swaps/{swap_id}/decision")
def decide_shift_swap(
    swap_id: UUID,
    payload: ShiftSwapDecision,
    decider: SwapDeciderDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> ShiftSwapOut:
    return SwapViewModel(db).decide_swap(decider, swap_id, payload, meta)

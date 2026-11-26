import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy import select

from app.core.database import DbSessionDep
from app.core.errors import AppError
from app.core.time import now_vn
from app.deps.auth import ManagerUserDep, require_manager
from app.models import LeaveEventType, LeaveRequest, LeaveRequestEvent, LeaveStatus
from app.schemas.common import ItemsResponse
from app.schemas.scheduling import LeaveDecisionRequest, LeaveRequestOut
from app.services.scheduler import get_leave_affected_shifts, serialize_leave_request

router = APIRouter(prefix="/leave-requests", tags=["leave"], dependencies=[Depends(require_manager)])


@router.get("")
def list_leave_requests(
    db: DbSessionDep,
    leave_status: Annotated[str | None, Query(alias="status")] = None,
) -> ItemsResponse[LeaveRequestOut]:
    stmt = select(LeaveRequest).order_by(LeaveRequest.submitted_at.desc())
    if leave_status:
        stmt = stmt.where(LeaveRequest.status == LeaveStatus(leave_status.upper()))
    rows = db.execute(stmt).scalars().all()
    return ItemsResponse(items=[serialize_leave_request(db, r) for r in rows])


@router.get("/{leave_id}")
def get_leave_request(leave_id: uuid.UUID, db: DbSessionDep) -> LeaveRequestOut:
    lr = db.get(LeaveRequest, leave_id)
    if not lr:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy đơn nghỉ phép.")
    return serialize_leave_request(db, lr)


@router.post("/{leave_id}/decision")
def decide_leave_request(
    leave_id: uuid.UUID,
    payload: LeaveDecisionRequest,
    db: DbSessionDep,
    actor: ManagerUserDep,
) -> LeaveRequestOut:
    lr = db.get(LeaveRequest, leave_id)
    if not lr:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy đơn nghỉ phép.")

    if payload.decision == "approve":
        affected = get_leave_affected_shifts(db, lr)
        if affected:
            raise AppError(
                status.HTTP_409_CONFLICT,
                "LEAVE_REQUIRES_RESCHEDULING",
                "Đơn nghỉ trùng với ca đã công bố. Cần tạo bản nháp tái lập lịch và công bố kèm duyệt đơn.",
                {"affected": [a.model_dump(mode="json") for a in affected]},
            )
        lr.status = LeaveStatus.APPROVED
        ev_type = LeaveEventType.APPROVED
    else:
        lr.status = LeaveStatus.REJECTED
        ev_type = LeaveEventType.REJECTED

    lr.decided_by = actor.id
    lr.decided_at = now_vn()
    db.add(
        LeaveRequestEvent(
            leave_request_id=lr.id,
            actor_user_id=actor.id,
            event_type=ev_type,
            note=payload.note,
        )
    )
    db.commit()
    db.refresh(lr)
    return serialize_leave_request(db, lr)

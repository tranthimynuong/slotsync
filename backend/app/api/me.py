import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Query, Response, status
from sqlalchemy import select

from app.core.database import DbSessionDep
from app.core.errors import AppError
from app.core.time import ensure_monday, now_vn
from app.deps.auth import EmployeeUserDep
from app.models import (
    ConsentEventType,
    ConsentStatusEnum,
    DraftAssignment,
    DraftRequirement,
    DraftRequirementSlot,
    LeaveEventType,
    LeaveRequest,
    LeaveRequestEvent,
    LeaveStatus,
    OvertimeConsentEvent,
    OvertimeConsentRequest,
    Position,
    PublishedAssignment,
    ScheduleVersion,
    Shift,
    ShiftPreference,
)
from app.schemas.common import ItemsResponse
from app.schemas.scheduling import (
    LeaveRequestCreate,
    LeaveRequestOut,
    OvertimeConsentOut,
    RespondOvertimeConsentIn,
)
from app.services.scheduler import serialize_leave_request

router = APIRouter(prefix="/me", tags=["me"])


@router.get("/shifts")
def my_shifts(
    week_start: Annotated[date, Query()],
    db: DbSessionDep,
    actor: EmployeeUserDep,
) -> dict:
    ensure_monday(week_start)
    emp = actor.employee
    shifts = db.execute(select(Shift).where(Shift.week_start == week_start).order_by(Shift.starts_at)).scalars().all()
    pref_ids = set(
        db.execute(select(ShiftPreference.shift_id).where(ShiftPreference.employee_id == emp.id)).scalars().all()
    )
    now = now_vn()
    return {
        "week_start": week_start.isoformat(),
        "items": [
            {
                "shift": {
                    "id": str(s.id),
                    "code": s.shift_label,
                    "shift_type": s.shift_type.lower(),
                    "starts_at": s.starts_at.isoformat(),
                    "ends_at": s.ends_at.isoformat(),
                    "template_id": str(s.template_id) if s.template_id else None,
                },
                "preferred": s.id in pref_ids,
                "open": s.starts_at > now,
            }
            for s in shifts
        ],
    }


@router.put("/shift-preferences/{shift_id}")
def add_shift_preference(
    shift_id: uuid.UUID,
    db: DbSessionDep,
    actor: EmployeeUserDep,
) -> dict:
    emp = actor.employee
    shift = db.get(Shift, shift_id)
    if not shift:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy ca làm việc.")
    existing = db.execute(
        select(ShiftPreference).where(
            ShiftPreference.employee_id == emp.id,
            ShiftPreference.shift_id == shift_id,
        )
    ).scalar_one_or_none()
    if not existing:
        db.add(ShiftPreference(employee_id=emp.id, shift_id=shift_id))
        db.commit()
    return {"shift_id": str(shift_id), "preferred": True}


@router.delete("/shift-preferences/{shift_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_shift_preference(
    shift_id: uuid.UUID,
    db: DbSessionDep,
    actor: EmployeeUserDep,
) -> Response:
    emp = actor.employee
    existing = db.execute(
        select(ShiftPreference).where(
            ShiftPreference.employee_id == emp.id,
            ShiftPreference.shift_id == shift_id,
        )
    ).scalar_one_or_none()
    if existing:
        db.delete(existing)
        db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/schedule")
def my_schedule(
    week_start: Annotated[date, Query()],
    db: DbSessionDep,
    actor: EmployeeUserDep,
) -> dict:
    ensure_monday(week_start)
    emp = actor.employee
    ver = db.execute(
        select(ScheduleVersion).where(
            ScheduleVersion.week_start == week_start,
            ScheduleVersion.is_current.is_(True),
        )
    ).scalar_one_or_none()
    if not ver:
        return {"week_start": week_start.isoformat(), "version_id": None, "assignments": []}

    asgs = db.execute(
        select(PublishedAssignment)
        .where(
            PublishedAssignment.schedule_version_id == ver.id,
            PublishedAssignment.employee_id == emp.id,
        )
        .order_by(PublishedAssignment.starts_at)
    ).scalars().all()
    shifts = {s.id: s for s in db.execute(select(Shift).where(Shift.id.in_([a.shift_id for a in asgs]))).scalars().all()} if asgs else {}
    positions = {p.id: p for p in db.execute(select(Position).where(Position.id.in_([a.position_id for a in asgs]))).scalars().all()} if asgs else {}

    return {
        "week_start": week_start.isoformat(),
        "version_id": str(ver.id),
        "version_number": ver.version_number,
        "published_at": ver.published_at.isoformat(),
        "assignments": [
            {
                "assignment": {
                    "id": str(a.id),
                    "requirement_id": str(a.published_requirement_id),
                    "employee_id": str(a.employee_id),
                    "starts_at": a.starts_at.isoformat(),
                    "ends_at": a.ends_at.isoformat(),
                    "overtime_minutes": a.overtime_minutes,
                    "consent_status": "approved" if a.overtime_minutes > 0 else "not_required",
                    "locked": a.starts_at <= now_vn(),
                    "kind": "overtime" if a.overtime_minutes > 0 else ("transfer" if a.assignment_type.value == "TRANSFER" else "regular"),
                },
                "shift": {
                    "id": str(shifts[a.shift_id].id),
                    "code": shifts[a.shift_id].shift_label,
                    "shift_type": shifts[a.shift_id].shift_type.lower(),
                    "starts_at": shifts[a.shift_id].starts_at.isoformat(),
                    "ends_at": shifts[a.shift_id].ends_at.isoformat(),
                },
                "position": {
                    "id": str(positions[a.position_id].id),
                    "code": positions[a.position_id].code,
                    "name": positions[a.position_id].name,
                    "required_certs": [],
                },
            }
            for a in asgs
            if a.shift_id in shifts and a.position_id in positions
        ],
    }


@router.get("/upcoming")
def my_upcoming(db: DbSessionDep, actor: EmployeeUserDep) -> dict:
    emp = actor.employee
    now = now_vn()
    cur_versions = db.execute(select(ScheduleVersion.id).where(ScheduleVersion.is_current.is_(True))).scalars().all()
    if not cur_versions:
        return {"items": []}
    asgs = db.execute(
        select(PublishedAssignment)
        .where(
            PublishedAssignment.schedule_version_id.in_(cur_versions),
            PublishedAssignment.employee_id == emp.id,
            PublishedAssignment.ends_at >= now,
        )
        .order_by(PublishedAssignment.starts_at)
        .limit(10)
    ).scalars().all()
    shifts = {s.id: s for s in db.execute(select(Shift).where(Shift.id.in_([a.shift_id for a in asgs]))).scalars().all()} if asgs else {}
    positions = {p.id: p for p in db.execute(select(Position).where(Position.id.in_([a.position_id for a in asgs]))).scalars().all()} if asgs else {}
    return {
        "items": [
            {
                "assignment": {
                    "id": str(a.id),
                    "requirement_id": str(a.published_requirement_id),
                    "employee_id": str(a.employee_id),
                    "starts_at": a.starts_at.isoformat(),
                    "ends_at": a.ends_at.isoformat(),
                    "overtime_minutes": a.overtime_minutes,
                    "consent_status": "approved" if a.overtime_minutes > 0 else "not_required",
                    "locked": a.starts_at <= now,
                },
                "shift": {
                    "id": str(shifts[a.shift_id].id),
                    "code": shifts[a.shift_id].shift_label,
                    "shift_type": shifts[a.shift_id].shift_type.lower(),
                    "starts_at": shifts[a.shift_id].starts_at.isoformat(),
                    "ends_at": shifts[a.shift_id].ends_at.isoformat(),
                },
                "position": {
                    "id": str(positions[a.position_id].id),
                    "code": positions[a.position_id].code,
                    "name": positions[a.position_id].name,
                    "required_certs": [],
                },
            }
            for a in asgs
            if a.shift_id in shifts and a.position_id in positions
        ]
    }


@router.get("/leave-requests")
def my_leave_requests(db: DbSessionDep, actor: EmployeeUserDep) -> ItemsResponse[LeaveRequestOut]:
    emp = actor.employee
    rows = db.execute(
        select(LeaveRequest)
        .where(LeaveRequest.employee_id == emp.id)
        .order_by(LeaveRequest.submitted_at.desc())
    ).scalars().all()
    return ItemsResponse(items=[serialize_leave_request(db, r) for r in rows])


@router.post("/leave-requests", status_code=status.HTTP_201_CREATED)
def create_my_leave_request(
    payload: LeaveRequestCreate,
    db: DbSessionDep,
    actor: EmployeeUserDep,
) -> LeaveRequestOut:
    if payload.ends_at <= payload.starts_at:
        raise AppError(status.HTTP_422_UNPROCESSABLE_ENTITY, "INVALID_INPUT", "ends_at phải sau starts_at.")
    emp = actor.employee
    lr = LeaveRequest(
        employee_id=emp.id,
        starts_at=payload.starts_at,
        ends_at=payload.ends_at,
        reason=payload.reason.strip(),
        status=LeaveStatus.PENDING,
    )
    db.add(lr)
    db.flush()
    db.add(
        LeaveRequestEvent(
            leave_request_id=lr.id,
            actor_user_id=actor.id,
            event_type=LeaveEventType.SUBMITTED,
            note=payload.reason.strip() or None,
        )
    )
    db.commit()
    db.refresh(lr)
    return serialize_leave_request(db, lr)


def _serialize_consent(db: DbSessionDep, c: OvertimeConsentRequest) -> OvertimeConsentOut | None:
    da = db.get(DraftAssignment, c.draft_assignment_id)
    if not da:
        return None
    slot = db.get(DraftRequirementSlot, da.requirement_slot_id)
    req = db.get(DraftRequirement, slot.draft_requirement_id) if slot else None
    if not req:
        return None
    return OvertimeConsentOut(
        id=c.id,
        assignment_id=da.id,
        employee_id=c.employee_id,
        draft_id=da.draft_id,
        shift_id=req.shift_id,
        position_id=req.position_id,
        starts_at=da.starts_at,
        ends_at=da.ends_at,
        overtime_minutes=da.overtime_minutes,
        status=c.status.value.lower(),
        requested_at=c.requested_at,
        responded_at=c.responded_at,
    )


@router.get("/overtime-consents")
def my_overtime_consents(
    db: DbSessionDep,
    actor: EmployeeUserDep,
    consent_status: Annotated[str | None, Query(alias="status")] = None,
) -> ItemsResponse[OvertimeConsentOut]:
    emp = actor.employee
    stmt = (
        select(OvertimeConsentRequest)
        .where(OvertimeConsentRequest.employee_id == emp.id)
        .order_by(OvertimeConsentRequest.requested_at.desc())
    )
    if consent_status:
        stmt = stmt.where(OvertimeConsentRequest.status == ConsentStatusEnum(consent_status.upper()))
    rows = db.execute(stmt).scalars().all()
    items = [item for r in rows if (item := _serialize_consent(db, r)) is not None]
    return ItemsResponse(items=items)


@router.put("/overtime-consents/{consent_id}")
def respond_overtime_consent(
    consent_id: uuid.UUID,
    payload: RespondOvertimeConsentIn,
    db: DbSessionDep,
    actor: EmployeeUserDep,
) -> OvertimeConsentOut:
    emp = actor.employee
    consent = db.get(OvertimeConsentRequest, consent_id)
    if not consent or consent.employee_id != emp.id:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy yêu cầu xác nhận làm thêm.")
    if consent.status == ConsentStatusEnum.INVALIDATED:
        raise AppError(status.HTTP_409_CONFLICT, "DRAFT_STALE", "Yêu cầu làm thêm này đã hết hiệu lực do phân công thay đổi.")

    new_status = ConsentStatusEnum.APPROVED if payload.decision == "approve" else ConsentStatusEnum.REJECTED
    consent.status = new_status
    consent.responded_at = now_vn()
    db.add(
        OvertimeConsentEvent(
            consent_request_id=consent.id,
            event_type=ConsentEventType.APPROVED if payload.decision == "approve" else ConsentEventType.REJECTED,
            actor_user_id=actor.id,
        )
    )
    db.commit()
    db.refresh(consent)
    out = _serialize_consent(db, consent)
    if not out:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy phân công liên quan.")
    return out

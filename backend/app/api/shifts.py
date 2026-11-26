import uuid
from datetime import date, time, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy import select

from app.core.database import DbSessionDep
from app.core.errors import AppError
from app.core.idempotency import check_idempotency, save_idempotency
from app.core.time import combine_vn, ensure_monday, to_vn, week_start_of
from app.deps.auth import ManagerUserDep, require_manager
from app.models import Shift, ShiftTemplate
from app.schemas.common import ItemsResponse
from app.schemas.shifts import (
    ShiftCreate,
    ShiftGenerateRequest,
    ShiftGenerateResponse,
    ShiftOut,
    ShiftTemplateCreate,
    ShiftTemplateOut,
    ShiftTemplateUpdate,
)

router = APIRouter(tags=["shifts"], dependencies=[Depends(require_manager)])


def _parse_hhmm(val: str) -> time:
    hh, mm = val.split(":")
    return time(int(hh), int(mm))


def _calc_duration(start_t: time, end_t: time) -> int:
    start_m = start_t.hour * 60 + start_t.minute
    end_m = end_t.hour * 60 + end_t.minute
    if end_m <= start_m:
        end_m += 1440
    return end_m - start_m


def _end_time_str(start_t: time, duration_minutes: int) -> str:
    total = (start_t.hour * 60 + start_t.minute + duration_minutes) % 1440
    return f"{total // 60:02d}:{total % 60:02d}"


def _serialize_template(t: ShiftTemplate) -> ShiftTemplateOut:
    return ShiftTemplateOut(
        id=t.id,
        code=t.code,
        name=t.name,
        shift_type=t.shift_type.lower(),
        start_time=t.start_local_time.strftime("%H:%M"),
        end_time=_end_time_str(t.start_local_time, t.duration_minutes),
    )


def _serialize_shift(s: Shift) -> ShiftOut:
    return ShiftOut(
        id=s.id,
        code=s.shift_label,
        shift_type=s.shift_type.lower(),
        starts_at=s.starts_at,
        ends_at=s.ends_at,
        week_start=s.week_start,
        template_id=s.template_id,
    )


@router.get("/shift-templates")
def list_shift_templates(db: DbSessionDep) -> ItemsResponse[ShiftTemplateOut]:
    rows = db.execute(
        select(ShiftTemplate).where(ShiftTemplate.is_active.is_(True)).order_by(ShiftTemplate.code)
    ).scalars().all()
    return ItemsResponse(items=[_serialize_template(r) for r in rows])


@router.post("/shift-templates", status_code=status.HTTP_201_CREATED)
def create_shift_template(payload: ShiftTemplateCreate, db: DbSessionDep) -> ShiftTemplateOut:
    st = _parse_hhmm(payload.start_time)
    et = _parse_hhmm(payload.end_time)
    dur = _calc_duration(st, et)
    code = (payload.code or f"{payload.shift_type.upper()}_{payload.start_time.replace(':', '')}").strip()
    tpl = ShiftTemplate(
        code=code,
        name=payload.name.strip(),
        shift_type=payload.shift_type.upper(),
        start_local_time=st,
        duration_minutes=dur,
    )
    db.add(tpl)
    db.commit()
    db.refresh(tpl)
    return _serialize_template(tpl)


@router.patch("/shift-templates/{template_id}")
def update_shift_template(
    template_id: uuid.UUID,
    payload: ShiftTemplateUpdate,
    db: DbSessionDep,
) -> ShiftTemplateOut:
    tpl = db.get(ShiftTemplate, template_id)
    if not tpl:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy mẫu ca.")
    if payload.name is not None:
        tpl.name = payload.name.strip()
    if payload.shift_type is not None:
        tpl.shift_type = payload.shift_type.upper()
    start_t = _parse_hhmm(payload.start_time) if payload.start_time else tpl.start_local_time
    end_t = (
        _parse_hhmm(payload.end_time)
        if payload.end_time
        else _parse_hhmm(_end_time_str(tpl.start_local_time, tpl.duration_minutes))
    )
    tpl.start_local_time = start_t
    tpl.duration_minutes = _calc_duration(start_t, end_t)
    db.commit()
    db.refresh(tpl)
    return _serialize_template(tpl)


@router.delete("/shift-templates/{template_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_shift_template(template_id: uuid.UUID, db: DbSessionDep) -> Response:
    tpl = db.get(ShiftTemplate, template_id)
    if not tpl:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy mẫu ca.")
    tpl.is_active = False
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/shifts")
def list_shifts(
    db: DbSessionDep,
    week_start: Annotated[date | None, Query()] = None,
) -> ItemsResponse[ShiftOut]:
    stmt = select(Shift).order_by(Shift.starts_at)
    if week_start is not None:
        ensure_monday(week_start)
        stmt = stmt.where(Shift.week_start == week_start)
    rows = db.execute(stmt).scalars().all()
    return ItemsResponse(items=[_serialize_shift(r) for r in rows])


@router.post("/shifts", status_code=status.HTTP_201_CREATED)
def create_shift(payload: ShiftCreate, db: DbSessionDep) -> ShiftOut:
    if payload.ends_at <= payload.starts_at:
        raise AppError(status.HTTP_422_UNPROCESSABLE_ENTITY, "INVALID_INPUT", "ends_at phải sau starts_at.")
    starts_vn = to_vn(payload.starts_at)
    ws = week_start_of(starts_vn)
    label = payload.shift_label or f"{'N' if payload.shift_type == 'day' else 'Đ'}-{starts_vn.strftime('%d%m')}"
    shift = Shift(
        template_id=payload.template_id,
        starts_at=payload.starts_at,
        ends_at=payload.ends_at,
        week_start=ws,
        shift_label=label,
        shift_type=payload.shift_type.upper(),
    )
    db.add(shift)
    db.commit()
    db.refresh(shift)
    return _serialize_shift(shift)


@router.post("/shifts/generate", status_code=status.HTTP_201_CREATED)
def generate_shifts(
    payload: ShiftGenerateRequest,
    db: DbSessionDep,
    actor: ManagerUserDep,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
):
    ensure_monday(payload.week_start)
    route = "POST /api/v1/shifts/generate"
    req_hash, cached_status, cached_body = check_idempotency(
        db,
        user_id=actor.id,
        route=route,
        idempotency_key=idempotency_key,
        request_payload=payload.model_dump(mode="json"),
    )
    if cached_body is not None:
        return JSONResponse(status_code=cached_status or 201, content=cached_body)

    templates = db.execute(
        select(ShiftTemplate).where(
            ShiftTemplate.id.in_(payload.template_ids),
            ShiftTemplate.is_active.is_(True),
        )
    ).scalars().all()
    if len(templates) != len(set(payload.template_ids)):
        raise AppError(status.HTTP_422_UNPROCESSABLE_ENTITY, "INVALID_INPUT", "Một hoặc nhiều mẫu ca không tồn tại.")

    created_ids: list[uuid.UUID] = []
    reused_ids: list[uuid.UUID] = []
    result_shifts: list[Shift] = []

    for offset in range(7):
        day = payload.week_start + timedelta(days=offset)
        for tpl in templates:
            starts_at = combine_vn(day, tpl.start_local_time)
            ends_at = starts_at + timedelta(minutes=tpl.duration_minutes)
            existing = db.execute(
                select(Shift).where(
                    Shift.shift_type == tpl.shift_type,
                    Shift.starts_at == starts_at,
                    Shift.ends_at == ends_at,
                )
            ).scalar_one_or_none()
            if existing:
                reused_ids.append(existing.id)
                result_shifts.append(existing)
            else:
                prefix = "N" if tpl.shift_type == "DAY" else "Đ"
                sh = Shift(
                    template_id=tpl.id,
                    starts_at=starts_at,
                    ends_at=ends_at,
                    week_start=payload.week_start,
                    shift_label=f"{prefix}-{day.strftime('%d%m')}",
                    shift_type=tpl.shift_type,
                )
                db.add(sh)
                db.flush()
                created_ids.append(sh.id)
                result_shifts.append(sh)

    resp = ShiftGenerateResponse(
        week_start=payload.week_start,
        created=created_ids,
        reused=reused_ids,
        items=[_serialize_shift(s) for s in sorted(result_shifts, key=lambda x: x.starts_at)],
    )
    save_idempotency(
        db,
        user_id=actor.id,
        route=route,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
        response_status=status.HTTP_201_CREATED,
        response_body=resp.model_dump(mode="json"),
    )
    db.commit()
    return resp

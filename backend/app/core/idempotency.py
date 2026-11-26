import uuid
from typing import Any

from fastapi import status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.core.security import stable_sha256
from app.models.operations import IdempotencyRecord


def check_idempotency(
    db: Session,
    *,
    user_id: uuid.UUID,
    route: str,
    idempotency_key: str | None,
    request_payload: Any,
) -> tuple[str | None, int | None, dict[str, Any] | None]:
    if not idempotency_key:
        return None, None, None
    key = idempotency_key.strip()
    if not key or len(key) > 255:
        raise AppError(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "INVALID_INPUT",
            "Idempotency-Key phải có độ dài từ 1 đến 255 ký tự.",
        )
    req_hash = stable_sha256(request_payload)
    existing = db.execute(
        select(IdempotencyRecord).where(
            IdempotencyRecord.user_id == user_id,
            IdempotencyRecord.route == route,
            IdempotencyRecord.request_key == key,
        )
    ).scalar_one_or_none()
    if existing:
        if existing.request_hash != req_hash:
            raise AppError(
                status.HTTP_409_CONFLICT,
                "IDEMPOTENCY_KEY_REUSED",
                "Idempotency-Key đã được sử dụng cho một nội dung yêu cầu khác.",
                {"route": route, "key": key},
            )
        return req_hash, existing.response_status, existing.response_body
    return req_hash, None, None


def save_idempotency(
    db: Session,
    *,
    user_id: uuid.UUID,
    route: str,
    idempotency_key: str | None,
    request_hash: str | None,
    response_status: int,
    response_body: dict[str, Any],
) -> None:
    if not idempotency_key or not request_hash:
        return
    record = IdempotencyRecord(
        user_id=user_id,
        route=route,
        request_key=idempotency_key.strip(),
        request_hash=request_hash,
        response_status=response_status,
        response_body=response_body,
    )
    db.add(record)

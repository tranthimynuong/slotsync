from dataclasses import dataclass
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Header, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import ForbiddenError, UnauthorizedError
from app.core.security import decode_access_token
from app.models.enums import UserRole
from app.models.identity import User

_bearer = HTTPBearer(auto_error=False)

# UI capability labels mirror the fixed five-role API policy. They never replace
# endpoint role checks or data-scope validation.
ROLE_PERMISSIONS: dict[UserRole, tuple[str, ...]] = {
    UserRole.ADMIN: ("admin.users", "admin.rbac", "audit.read"),
    UserRole.MANAGER: ("audit.read", "hr.read", "shifts.read", "shifts.manage", "schedule.read", "schedule.draft", "schedule.publish", "leave.read", "leave.decide"),
    UserRole.TEAM_LEAD: ("hr.read", "shifts.read", "schedule.read"),
    UserRole.HR: ("hr.read", "hr.manage", "shifts.read", "schedule.read", "audit.read"),
    UserRole.EMPLOYEE: ("employee.self_service",),
}

DbDep = Annotated[Session, Depends(get_db)]


@dataclass(frozen=True)
class RequestMeta:
    request_id: str | None
    ip_address: str | None
    user_agent: str | None
    idempotency_key: str | None


def get_request_meta(
    request: Request,
    x_request_id: Annotated[str | None, Header(alias="X-Request-Id")] = None,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key", max_length=128)] = None,
) -> RequestMeta:
    return RequestMeta(
        request_id=x_request_id,
        ip_address=request.client.host if request.client else None,
        user_agent=request.headers.get("user-agent"),
        idempotency_key=idempotency_key,
    )


RequestMetaDep = Annotated[RequestMeta, Depends(get_request_meta)]


def get_current_user(
    db: DbDep,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)] = None,
) -> User:
    if credentials is None or not credentials.credentials:
        raise UnauthorizedError("Thiếu thông tin xác thực (Bearer token).")

    payload = decode_access_token(credentials.credentials)
    try:
        user_id = UUID(str(payload["sub"]))
        token_version = int(payload["tv"])
    except (KeyError, ValueError, TypeError) as exc:
        raise UnauthorizedError("Payload token không hợp lệ.") from exc

    user = db.get(User, user_id)
    if user is None:
        raise UnauthorizedError("Tài khoản không tồn tại.")
    if not user.is_active or user.locked_at is not None:
        raise UnauthorizedError("Tài khoản đang bị khóa hoặc đã vô hiệu hóa.")
    if user.token_version != token_version:
        raise UnauthorizedError("Phiên đăng nhập đã bị thu hồi. Vui lòng đăng nhập lại.")
    return user


CurrentUserDep = Annotated[User, Depends(get_current_user)]


def require_roles(*allowed_roles: UserRole):
    allowed = set(allowed_roles)

    def _checker(current_user: CurrentUserDep) -> User:
        if current_user.role not in allowed:
            raise ForbiddenError(
                f"Vai trò {current_user.role.value} không có quyền truy cập chức năng này."
            )
        return current_user

    return _checker

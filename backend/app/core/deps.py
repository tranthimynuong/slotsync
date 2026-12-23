import ipaddress
from dataclasses import dataclass
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Header, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import bind_rls_context, get_db
from app.core.errors import ForbiddenError, UnauthorizedError
from app.core.security import decode_access_token
from app.models.enums import UserRole
from app.models.hr import Employee
from app.models.identity import User

_bearer = HTTPBearer(auto_error=False)

# UI capability labels mirror the fixed five-role API policy. They never replace
# endpoint role checks or data-scope validation.
ROLE_PERMISSIONS: dict[UserRole, tuple[str, ...]] = {
    UserRole.ADMIN: ("admin.users", "admin.rbac", "audit.read"),
    UserRole.MANAGER: (
        "audit.read",
        "hr.read",
        "shifts.read",
        "shifts.manage",
        "planning.annual",
        "planning.annual.read",
        "planning.monthly.read",
        "planning.monthly",
        "planning.publish",
        "schedule.read",
        "schedule.draft",
        "schedule.review",
        "schedule.publish",
        "leave.read",
        "leave.decide",
        "overtime.decide",
        "transfer.read",
        "transfer.decide",
        "swap.read",
        "swap.decide",
        "incidents.manage",
        "attendance.read",
        "attendance.confirm",
    ),
    UserRole.TEAM_LEAD: (
        "planning.annual.read",
        "planning.monthly.read",
        "hr.read",
        "shifts.read",
        "schedule.read",
        "leave.read",
        "transfer.read",
        "transfer.propose",
        "swap.read",
        "attendance.read",
        "attendance.confirm",
    ),
    UserRole.HR: (
        "planning.annual.read",
        "planning.monthly.read",
        "hr.read",
        "hr.manage",
        "shifts.read",
        "schedule.read",
        "audit.read",
        "attendance.read",
        "attendance.manage",
        "payroll.read",
        "payroll.manage",
    ),
    UserRole.EMPLOYEE: ("employee.self_service", "attendance.self", "payroll.self"),
}

DbDep = Annotated[Session, Depends(get_db)]


@dataclass(frozen=True)
class RequestMeta:
    request_id: str | None
    ip_address: str | None
    user_agent: str | None
    idempotency_key: str | None


def _is_trusted_proxy(host: str | None) -> bool:
    if not host:
        return False
    try:
        addr = ipaddress.ip_address(host.strip())
    except ValueError:
        return False
    return any(addr in net for net in get_settings().trusted_proxy_networks)


def extract_client_ip(request: Request) -> str | None:
    """Resolve client IP while ignoring spoofed X-Forwarded-For headers from untrusted peers."""
    peer_host = request.client.host if request.client else None
    if _is_trusted_proxy(peer_host):
        forwarded_for = request.headers.get("x-forwarded-for")
        if forwarded_for:
            # Walk right-to-left skipping trusted proxies to pick the real client IP
            hops = [part.strip() for part in forwarded_for.split(",") if part.strip()]
            for hop in reversed(hops):
                if not _is_trusted_proxy(hop):
                    return hop
            if hops:
                return hops[0]
    return peer_host


def get_request_meta(
    request: Request,
    x_request_id: Annotated[str | None, Header(alias="X-Request-Id")] = None,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key", max_length=128)] = None,
) -> RequestMeta:
    return RequestMeta(
        request_id=x_request_id,
        ip_address=extract_client_ip(request),
        user_agent=request.headers.get("user-agent"),
        idempotency_key=idempotency_key,
    )


RequestMetaDep = Annotated[RequestMeta, Depends(get_request_meta)]


def apply_rls_context(db: Session, user: User) -> None:
    """Bind transaction-local PostgreSQL RLS context variables (defense-in-depth)."""
    if db is None or not hasattr(db, "execute"):
        return
    bind_rls_context(
        db,
        current_user_id=user.id,
        current_role=user.role.value,
        token_version=user.token_version,
        auth_email="",
        auth_hash="",
    )
    emp_id = db.scalar(select(Employee.id).where(Employee.user_id == user.id))
    bind_rls_context(db, current_employee_id=emp_id)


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
    bind_rls_context(
        db,
        current_user_id=user_id,
        token_version=token_version,
        current_role="",
        current_employee_id="",
        auth_email="",
        auth_hash="",
    )

    user = db.get(User, user_id)
    if user is None:
        raise UnauthorizedError("Tài khoản không tồn tại.")
    if not user.is_active or user.locked_at is not None:
        raise UnauthorizedError("Tài khoản đang bị khóa hoặc đã vô hiệu hóa.")
    if user.token_version != token_version:
        raise UnauthorizedError("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.")

    apply_rls_context(db, user)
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

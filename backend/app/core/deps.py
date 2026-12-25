import threading
import time
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Header, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import bind_rls_context, get_db
from app.core.errors import ForbiddenError, UnauthorizedError
from app.core.security import decode_access_token
from app.models.enums import UserRole
from app.models.hr import Employee
from app.models.identity import User

_bearer = HTTPBearer(auto_error=False)

# UI capability labels mirror the fixed six-role API policy. They never replace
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
    UserRole.SHIFT_LEAD: (
        "planning.annual.read",
        "planning.monthly.read",
        "hr.read",
        "shifts.read",
        "planning.monthly",
        "schedule.read",
        "schedule.draft",
        "schedule.review",
        "leave.read",
        "overtime.decide",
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


def get_request_meta(
    request: Request,
    x_request_id: Annotated[str | None, Header(alias="X-Request-Id")] = None,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key", max_length=128)] = None,
) -> RequestMeta:
    forwarded_for = request.headers.get("x-forwarded-for")
    client_ip = (
        forwarded_for.split(",")[0].strip()
        if forwarded_for and forwarded_for.split(",")[0].strip()
        else (request.client.host if request.client else None)
    )
    return RequestMeta(
        request_id=x_request_id,
        ip_address=client_ip,
        user_agent=request.headers.get("user-agent"),
        idempotency_key=idempotency_key,
    )


RequestMetaDep = Annotated[RequestMeta, Depends(get_request_meta)]


_USER_AUTH_CACHE_TTL_SECONDS = 15.0
_USER_AUTH_CACHE_MAX_SIZE = 1024


@dataclass(frozen=True)
class _CachedUserAuth:
    id: UUID
    email: str
    username: str | None
    role: UserRole
    is_active: bool
    locked_at: datetime | None
    lock_reason: str | None
    token_version: int
    last_login_at: datetime | None
    created_at: datetime
    expires_at: float


_user_auth_cache: dict[UUID, _CachedUserAuth] = {}
_user_auth_cache_lock = threading.Lock()


def invalidate_user_auth_cache(user_id: UUID | None = None) -> None:
    """Clear cached auth state for a user (or all users) after security mutations."""
    with _user_auth_cache_lock:
        if user_id is None:
            _user_auth_cache.clear()
        else:
            _user_auth_cache.pop(user_id, None)


def _user_from_cache_entry(entry: _CachedUserAuth) -> User:
    return User(
        id=entry.id,
        email=entry.email,
        username=entry.username,
        role=entry.role,
        is_active=entry.is_active,
        locked_at=entry.locked_at,
        lock_reason=entry.lock_reason,
        token_version=entry.token_version,
        last_login_at=entry.last_login_at,
        created_at=entry.created_at,
    )


def apply_rls_context(db: Session, user: User) -> None:
    """Bind transaction-local PostgreSQL RLS context variables (defense-in-depth)."""
    if db is None or not hasattr(db, "execute"):
        return
    bind_rls_context(db, current_user_id=user.id, current_role=user.role.value,
                     token_version=user.token_version, auth_email="", auth_hash="")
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
    bind_rls_context(db, current_user_id=user_id, token_version=token_version,
                     current_role="", current_employee_id="", auth_email="", auth_hash="")

    now_mono = time.monotonic()
    with _user_auth_cache_lock:
        cached = _user_auth_cache.get(user_id)
        if cached is not None and cached.expires_at <= now_mono:
            _user_auth_cache.pop(user_id, None)
            cached = None

    if cached is not None:
        if not cached.is_active or cached.locked_at is not None:
            raise UnauthorizedError("Tài khoản đang bị khóa hoặc đã vô hiệu hóa.")
        if cached.token_version != token_version:
            raise UnauthorizedError("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.")
        cached_user = _user_from_cache_entry(cached)
        apply_rls_context(db, cached_user)
        return cached_user

    user = db.get(User, user_id)
    if user is None:
        raise UnauthorizedError("Tài khoản không tồn tại.")
    if not user.is_active or user.locked_at is not None:
        raise UnauthorizedError("Tài khoản đang bị khóa hoặc đã vô hiệu hóa.")
    if user.token_version != token_version:
        raise UnauthorizedError("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.")

    entry = _CachedUserAuth(
        id=user.id,
        email=user.email,
        username=user.username,
        role=user.role,
        is_active=user.is_active,
        locked_at=user.locked_at,
        lock_reason=user.lock_reason,
        token_version=user.token_version,
        last_login_at=user.last_login_at,
        created_at=user.created_at,
        expires_at=now_mono + _USER_AUTH_CACHE_TTL_SECONDS,
    )
    with _user_auth_cache_lock:
        if len(_user_auth_cache) >= _USER_AUTH_CACHE_MAX_SIZE:
            expired_ids = [uid for uid, item in _user_auth_cache.items() if item.expires_at <= now_mono]
            for uid in expired_ids:
                _user_auth_cache.pop(uid, None)
            if len(_user_auth_cache) >= _USER_AUTH_CACHE_MAX_SIZE:
                _user_auth_cache.pop(next(iter(_user_auth_cache)))
        _user_auth_cache[user_id] = entry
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

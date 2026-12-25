from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status

from app.core.deps import CurrentUserDep, DbDep, RequestMetaDep, require_roles
from app.core.rate_limit import require_rate_limit
from app.models.enums import UserRole
from app.models.identity import User
from app.schemas.auth import (
    AdminUserCreate,
    AdminUserUpdate,
    LoginRequest,
    MeOut,
    PasswordChangeRequest,
    RefreshRequest,
    TokenResponse,
    UserOut,
)
from app.schemas.common import MessageResponse
from app.schemas.scheduling import MyAssignmentOut
from app.viewmodels.auth_vm import AuthViewModel
from app.viewmodels.schedule_vm import ScheduleEditorViewModel

router = APIRouter(tags=["Auth & Users"])

AdminDep = Annotated[User, Depends(require_roles(UserRole.ADMIN))]
EmployeeDep = Annotated[User, Depends(require_roles(UserRole.EMPLOYEE))]

LoginRateLimitDep = Depends(require_rate_limit("auth_login", max_requests=20, window_seconds=60))
RefreshRateLimitDep = Depends(require_rate_limit("auth_refresh", max_requests=30, window_seconds=60))
PasswordRateLimitDep = Depends(require_rate_limit("me_password", max_requests=10, window_seconds=60))


@router.post("/auth/login", dependencies=[LoginRateLimitDep])
def login(payload: LoginRequest, db: DbDep, meta: RequestMetaDep) -> TokenResponse:
    return AuthViewModel(db).login(payload, meta)


@router.post("/auth/refresh", dependencies=[RefreshRateLimitDep])
def refresh_token(payload: RefreshRequest, db: DbDep, meta: RequestMetaDep) -> TokenResponse:
    return AuthViewModel(db).refresh(payload, meta)


@router.post("/auth/logout")
def logout(current_user: CurrentUserDep, db: DbDep) -> MessageResponse:
    AuthViewModel(db).logout(current_user)
    return MessageResponse(message="Đã đăng xuất và thu hồi toàn bộ phiên.")


@router.get("/me")
def get_me(current_user: CurrentUserDep, db: DbDep) -> MeOut:
    return AuthViewModel(db).build_me(current_user)


@router.post("/me/password", dependencies=[PasswordRateLimitDep])
def change_my_password(
    payload: PasswordChangeRequest,
    current_user: CurrentUserDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> MessageResponse:
    AuthViewModel(db).change_password(current_user, payload, meta)
    return MessageResponse(message="Đổi mật khẩu thành công. Vui lòng đăng nhập lại.")


@router.get("/me/schedule", response_model=list[MyAssignmentOut])
def get_my_schedule(
    week_start: Annotated[date, Query(description="Thứ Hai của tuần (YYYY-MM-DD)")],
    current_user: EmployeeDep,
    db: DbDep,
) -> list[MyAssignmentOut]:
    return ScheduleEditorViewModel(db).get_my_published_schedule_with_modules(current_user, week_start)


@router.get("/users")
def list_users(
    _admin: AdminDep,
    db: DbDep,
    role: Annotated[UserRole | None, Query()] = None,
    is_active: Annotated[bool | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[UserOut]:
    users = AuthViewModel(db).list_users(role=role, is_active=is_active, limit=limit, offset=offset)
    return [UserOut.model_validate(u) for u in users]


@router.post("/users", status_code=status.HTTP_201_CREATED)
def create_user(
    payload: AdminUserCreate,
    admin: AdminDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> UserOut:
    user = AuthViewModel(db).create_user(admin, payload, meta)
    return UserOut.model_validate(user)


@router.patch("/users/{user_id}")
def update_user(
    user_id: UUID,
    payload: AdminUserUpdate,
    admin: AdminDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> UserOut:
    user = AuthViewModel(db).update_user(admin, user_id, payload, meta)
    return UserOut.model_validate(user)

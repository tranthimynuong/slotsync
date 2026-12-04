from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status

from app.core.deps import CurrentUserDep, DbDep, RequestMetaDep, require_roles
from app.models.enums import UserRole
from app.models.identity import User
from app.models.planning import Module
from sqlalchemy import select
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
from app.schemas.scheduling import AssignmentOut
from app.viewmodels.auth_vm import AuthViewModel
from app.viewmodels.schedule_vm import ScheduleViewModel

router = APIRouter(tags=["Auth & Users"])

AdminDep = Annotated[User, Depends(require_roles(UserRole.ADMIN))]
EmployeeDep = Annotated[User, Depends(require_roles(UserRole.EMPLOYEE))]


@router.post("/auth/login")
def login(payload: LoginRequest, db: DbDep, meta: RequestMetaDep) -> TokenResponse:
    return AuthViewModel(db).login(payload, meta)


@router.post("/auth/refresh")
def refresh_token(payload: RefreshRequest, db: DbDep, meta: RequestMetaDep) -> TokenResponse:
    return AuthViewModel(db).refresh(payload, meta)


@router.post("/auth/logout")
def logout(current_user: CurrentUserDep, db: DbDep) -> MessageResponse:
    AuthViewModel(db).logout(current_user)
    return MessageResponse(message="Đã đăng xuất và thu hồi toàn bộ phiên.")


@router.get("/me")
def get_me(current_user: CurrentUserDep, db: DbDep) -> MeOut:
    return AuthViewModel(db).build_me(current_user)


@router.post("/me/password")
def change_my_password(
    payload: PasswordChangeRequest,
    current_user: CurrentUserDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> MessageResponse:
    AuthViewModel(db).change_password(current_user, payload, meta)
    return MessageResponse(message="Đổi mật khẩu thành công. Vui lòng đăng nhập lại.")


@router.get("/me/schedule")
def get_my_schedule(
    week_start: Annotated[date, Query(description="Thứ Hai của tuần (YYYY-MM-DD)")],
    current_user: EmployeeDep,
    db: DbDep,
) -> list[dict]:
    rows = ScheduleViewModel(db).get_my_published_schedule(current_user, week_start)
    module_ids = {a.module_id for a in rows if a.module_id}
    module_names = {m.id: m.name for m in db.scalars(select(Module).where(Module.id.in_(module_ids)))} if module_ids else {}
    return [{**AssignmentOut.model_validate(a).model_dump(mode="json"),
             "module_name": module_names.get(a.module_id)} for a in rows]


@router.get("/users")
def list_users(
    _admin: AdminDep,
    db: DbDep,
    role: Annotated[UserRole | None, Query()] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> list[UserOut]:
    users = AuthViewModel(db).list_users(role=role, is_active=is_active)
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

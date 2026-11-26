import uuid
from typing import Annotated

import jwt
from fastapi import Depends, Header, status
from sqlalchemy import select
from sqlalchemy.orm import joinedload

from app.core.database import DbSessionDep
from app.core.errors import AppError
from app.core.security import decode_access_token
from app.models.base import UserRole
from app.models.identity import User


def get_current_user(
    db: DbSessionDep,
    authorization: Annotated[str | None, Header()] = None,
) -> User:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise AppError(
            status.HTTP_401_UNAUTHORIZED,
            "UNAUTHENTICATED",
            "Thiếu mã xác thực Bearer.",
        )
    token = authorization[7:].strip()
    if not token:
        raise AppError(
            status.HTTP_401_UNAUTHORIZED,
            "UNAUTHENTICATED",
            "Mã xác thực không hợp lệ.",
        )
    try:
        payload = decode_access_token(token)
        user_id = uuid.UUID(payload["sub"])
    except (jwt.PyJWTError, KeyError, ValueError) as exc:
        raise AppError(
            status.HTTP_401_UNAUTHORIZED,
            "UNAUTHENTICATED",
            "Phiên đăng nhập đã hết hạn hoặc không hợp lệ.",
        ) from exc

    user = db.execute(
        select(User).options(joinedload(User.employee)).where(User.id == user_id)
    ).scalar_one_or_none()
    if not user or not user.is_active:
        raise AppError(
            status.HTTP_401_UNAUTHORIZED,
            "UNAUTHENTICATED",
            "Tài khoản không tồn tại hoặc đã bị vô hiệu hóa.",
        )
    return user


CurrentUserDep = Annotated[User, Depends(get_current_user)]


def require_admin(current_user: CurrentUserDep) -> User:
    if current_user.role != UserRole.ADMIN:
        raise AppError(
            status.HTTP_403_FORBIDDEN,
            "FORBIDDEN",
            "Thao tác này chỉ dành cho quản trị viên (Admin).",
        )
    return current_user


def require_manager(current_user: CurrentUserDep) -> User:
    if current_user.role not in (UserRole.MANAGER, UserRole.ADMIN, UserRole.TEAM_LEAD):
        raise AppError(
            status.HTTP_403_FORBIDDEN,
            "FORBIDDEN",
            "Thao tác này dành cho quản lý ca, tổ trưởng hoặc quản trị viên.",
        )
    return current_user


def require_hr(current_user: CurrentUserDep) -> User:
    if current_user.role not in (UserRole.HR, UserRole.MANAGER, UserRole.ADMIN):
        raise AppError(
            status.HTTP_403_FORBIDDEN,
            "FORBIDDEN",
            "Thao tác này dành cho bộ phận Nhân sự (HR), quản lý hoặc quản trị viên.",
        )
    return current_user


def require_employee(current_user: CurrentUserDep) -> User:
    if not current_user.employee:
        raise AppError(
            status.HTTP_403_FORBIDDEN,
            "FORBIDDEN",
            "Tài khoản chưa liên kết hồ sơ nhân viên.",
        )
    return current_user


AdminUserDep = Annotated[User, Depends(require_admin)]
ManagerUserDep = Annotated[User, Depends(require_manager)]
HrUserDep = Annotated[User, Depends(require_hr)]
EmployeeUserDep = Annotated[User, Depends(require_employee)]

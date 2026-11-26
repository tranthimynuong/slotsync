from fastapi import APIRouter, status
from sqlalchemy import func, select
from sqlalchemy.orm import joinedload

from app.core.database import DbSessionDep
from app.core.errors import AppError
from app.core.security import create_access_token, verify_password
from app.deps.auth import CurrentUserDep
from app.models import User
from app.schemas.auth import LoginRequest, LoginResponse, MeResponse
from app.schemas.common import OkResponse

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/login")
def login(payload: LoginRequest, db: DbSessionDep) -> LoginResponse:
    user = db.execute(
        select(User)
        .options(joinedload(User.employee))
        .where(func.lower(User.email) == payload.email.lower())
    ).scalar_one_or_none()
    if not user or not user.is_active or not verify_password(payload.password, user.password_hash):
        raise AppError(
            status.HTTP_401_UNAUTHORIZED,
            "UNAUTHENTICATED",
            "Email hoặc mật khẩu không đúng.",
        )

    token, expires_in = create_access_token(
        user_id=user.id,
        role=user.role.value.lower(),
        employee_id=user.employee.id if user.employee else None,
    )
    return LoginResponse(
        access_token=token,
        expires_in=expires_in,
        role=user.role.value.lower(),
        user_id=user.id,
        employee_id=user.employee.id if user.employee else None,
        name=user.employee.full_name if user.employee else user.email.split("@")[0],
    )


@router.get("/me")
def get_me(current_user: CurrentUserDep) -> MeResponse:
    return MeResponse(
        user_id=current_user.id,
        role=current_user.role.value.lower(),
        employee_id=current_user.employee.id if current_user.employee else None,
        email=current_user.email,
        name=current_user.employee.full_name if current_user.employee else current_user.email.split("@")[0],
    )


@router.post("/logout")
def logout(_current_user: CurrentUserDep) -> OkResponse:
    return OkResponse(ok=True)

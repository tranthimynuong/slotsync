from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, EmailStr, Field

from app.models.enums import UserRole
from app.schemas.common import ORMModel


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1)


class RefreshRequest(BaseModel):
    refresh_token: str = Field(min_length=10)


class UserOut(ORMModel):
    id: UUID
    email: str
    username: str | None = None
    role: UserRole
    is_active: bool
    locked_at: datetime | None = None
    lock_reason: str | None = None
    last_login_at: datetime | None = None
    created_at: datetime


class MeOut(UserOut):
    permissions: list[str] = Field(default_factory=list)
    employee_id: UUID | None = None
    emp_code: str | None = None
    full_name: str | None = None
    team_id: UUID | None = None
    managed_team_ids: list[UUID] = []


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    user: MeOut


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(min_length=1)
    new_password: str = Field(min_length=8, max_length=128)


class AdminUserCreate(BaseModel):
    email: EmailStr
    username: str | None = None
    password: str = Field(min_length=8, max_length=128)
    role: UserRole


class AdminUserUpdate(BaseModel):
    role: UserRole | None = None
    is_active: bool | None = None
    lock: bool | None = None
    lock_reason: str | None = None
    reset_password: str | None = Field(default=None, min_length=8, max_length=128)

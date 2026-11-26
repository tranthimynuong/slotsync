import uuid
from typing import Literal

from pydantic import BaseModel, EmailStr

RoleLiteral = Literal["admin", "manager", "team_lead", "hr", "employee"]


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class LoginResponse(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int
    role: RoleLiteral
    user_id: uuid.UUID
    employee_id: uuid.UUID | None = None
    name: str


class MeResponse(BaseModel):
    user_id: uuid.UUID
    role: RoleLiteral
    employee_id: uuid.UUID | None = None
    email: str
    name: str

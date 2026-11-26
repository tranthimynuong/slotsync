import uuid
from datetime import datetime

from fastapi import status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from app.core.errors import AppError
from app.core.security import hash_password
from app.models import AuditLog, Employee, User, UserRole
from app.schemas.auth import RoleLiteral


class AdminUserVM(BaseModel):
    id: uuid.UUID
    email: str
    role: RoleLiteral
    is_active: bool
    employee_id: uuid.UUID | None = None
    employee_code: str | None = None
    employee_name: str | None = None
    created_at: datetime


class AdminUserCreateVM(BaseModel):
    email: EmailStr
    password: str = Field(min_length=6, max_length=128)
    role: RoleLiteral = "employee"
    is_active: bool = True
    employee_id: uuid.UUID | None = None


class AdminUserUpdateVM(BaseModel):
    role: RoleLiteral | None = None
    is_active: bool | None = None
    password: str | None = Field(default=None, min_length=6, max_length=128)


class AdminSummaryVM(BaseModel):
    total_users: int
    active_users: int
    inactive_users: int
    admins: int
    managers: int
    team_leads: int
    hrs: int
    employees: int


class AdminViewModel:
    """ViewModel for Admin User & Role Management."""

    def __init__(self, db: Session) -> None:
        self.db = db

    @staticmethod
    def _to_vm(u: User) -> AdminUserVM:
        return AdminUserVM(
            id=u.id,
            email=u.email,
            role=u.role.value.lower(),
            is_active=u.is_active,
            employee_id=u.employee.id if u.employee else None,
            employee_code=u.employee.employee_code if u.employee else None,
            employee_name=u.employee.full_name if u.employee else None,
            created_at=u.created_at,
        )

    def get_summary(self) -> AdminSummaryVM:
        users = self.db.execute(select(User)).scalars().all()
        return AdminSummaryVM(
            total_users=len(users),
            active_users=sum(1 for u in users if u.is_active),
            inactive_users=sum(1 for u in users if not u.is_active),
            admins=sum(1 for u in users if u.role == UserRole.ADMIN),
            managers=sum(1 for u in users if u.role == UserRole.MANAGER),
            team_leads=sum(1 for u in users if u.role == UserRole.TEAM_LEAD),
            hrs=sum(1 for u in users if u.role == UserRole.HR),
            employees=sum(1 for u in users if u.role == UserRole.EMPLOYEE),
        )

    def list_users(
        self,
        *,
        q: str | None = None,
        role: RoleLiteral | None = None,
        active: bool | None = None,
    ) -> list[AdminUserVM]:
        stmt = select(User).options(joinedload(User.employee)).order_by(User.created_at.desc())
        if role is not None:
            stmt = stmt.where(User.role == UserRole(role.upper()))
        if active is not None:
            stmt = stmt.where(User.is_active.is_(active))
        users = self.db.execute(stmt).unique().scalars().all()
        items = [self._to_vm(u) for u in users]
        if q:
            ql = q.lower().strip()
            items = [
                u
                for u in items
                if ql in u.email.lower()
                or (u.employee_code and ql in u.employee_code.lower())
                or (u.employee_name and ql in u.employee_name.lower())
            ]
        return items

    def create_user(self, payload: AdminUserCreateVM, actor: User) -> AdminUserVM:
        email_norm = payload.email.strip().lower()
        existing = self.db.execute(select(User).where(func.lower(User.email) == email_norm)).scalar_one_or_none()
        if existing:
            raise AppError(
                status.HTTP_409_CONFLICT,
                "USER_EXISTS",
                f"Email {email_norm} đã tồn tại trong hệ thống.",
            )

        user = User(
            email=email_norm,
            password_hash=hash_password(payload.password),
            role=UserRole(payload.role.upper()),
            is_active=payload.is_active,
        )
        self.db.add(user)
        self.db.flush()

        if payload.employee_id:
            emp = self.db.get(Employee, payload.employee_id)
            if not emp:
                raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy hồ sơ nhân viên để liên kết.")
            emp.user_id = user.id

        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                action="ADMIN_CREATE_USER",
                entity_type="user",
                entity_id=user.id,
                after_json={"email": user.email, "role": user.role.value},
            )
        )
        self.db.commit()
        loaded = self.db.execute(
            select(User).options(joinedload(User.employee)).where(User.id == user.id)
        ).scalar_one()
        return self._to_vm(loaded)

    def update_user(self, user_id: uuid.UUID, payload: AdminUserUpdateVM, actor: User) -> AdminUserVM:
        user = self.db.execute(
            select(User).options(joinedload(User.employee)).where(User.id == user_id)
        ).scalar_one_or_none()
        if not user:
            raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy người dùng.")

        if user.id == actor.id:
            if payload.is_active is False:
                raise AppError(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    "INVALID_INPUT",
                    "Không thể tự khóa tài khoản đang đăng nhập.",
                )
            if payload.role is not None and payload.role != "admin":
                raise AppError(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    "INVALID_INPUT",
                    "Không thể tự hạ quyền Admin của chính mình.",
                )

        before = {"role": user.role.value, "is_active": user.is_active}
        if payload.role is not None:
            user.role = UserRole(payload.role.upper())
        if payload.is_active is not None:
            user.is_active = payload.is_active
        if payload.password:
            user.password_hash = hash_password(payload.password)

        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                action="ADMIN_UPDATE_USER",
                entity_type="user",
                entity_id=user.id,
                before_json=before,
                after_json={
                    "role": user.role.value,
                    "is_active": user.is_active,
                    "password_reset": bool(payload.password),
                },
            )
        )
        self.db.commit()
        self.db.refresh(user)
        return self._to_vm(user)

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status

from app.core.database import DbSessionDep
from app.deps.auth import AdminUserDep, require_admin
from app.schemas.auth import RoleLiteral
from app.schemas.common import ItemsResponse
from app.viewmodels import (
    AdminSummaryVM,
    AdminUserCreateVM,
    AdminUserUpdateVM,
    AdminUserVM,
    AdminViewModel,
)

router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(require_admin)])


@router.get("/summary")
def admin_summary(db: DbSessionDep) -> AdminSummaryVM:
    return AdminViewModel(db).get_summary()


@router.get("/users")
def list_users(
    db: DbSessionDep,
    q: Annotated[str | None, Query()] = None,
    role: Annotated[RoleLiteral | None, Query()] = None,
    active: Annotated[bool | None, Query()] = None,
) -> ItemsResponse[AdminUserVM]:
    return ItemsResponse(items=AdminViewModel(db).list_users(q=q, role=role, active=active))


@router.post("/users", status_code=status.HTTP_201_CREATED)
def create_user(
    payload: AdminUserCreateVM,
    db: DbSessionDep,
    actor: AdminUserDep,
) -> AdminUserVM:
    return AdminViewModel(db).create_user(payload, actor)


@router.patch("/users/{user_id}")
def update_user(
    user_id: uuid.UUID,
    payload: AdminUserUpdateVM,
    db: DbSessionDep,
    actor: AdminUserDep,
) -> AdminUserVM:
    return AdminViewModel(db).update_user(user_id, payload, actor)

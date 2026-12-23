from datetime import datetime
from uuid import UUID

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.models.enums import UserRole
from app.models.identity import User, UserSession


class IdentityRepository:
    def __init__(self, db: Session) -> None:
        self.db = db

    def get_user_by_id(self, user_id: UUID, *, for_update: bool = False) -> User | None:
        if for_update:
            stmt = select(User).where(User.id == user_id).with_for_update()
            return self.db.scalar(stmt)
        return self.db.get(User, user_id)

    def get_user_by_email(self, email: str, *, for_update: bool = False) -> User | None:
        stmt = select(User).where(func.lower(User.email) == email.strip().lower())
        if for_update:
            stmt = stmt.with_for_update()
        return self.db.scalar(stmt)

    def list_users(
        self,
        *,
        role: UserRole | None = None,
        is_active: bool | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> list[User]:
        stmt = select(User).order_by(User.created_at.desc())
        if role is not None:
            stmt = stmt.where(User.role == role)
        if is_active is not None:
            stmt = stmt.where(User.is_active == is_active)
        stmt = stmt.limit(limit).offset(offset)
        return list(self.db.scalars(stmt).all())

    def create_user(self, user: User) -> User:
        self.db.add(user)
        self.db.flush()
        return user

    def create_session(self, session: UserSession) -> UserSession:
        self.db.add(session)
        self.db.flush()
        return session

    def get_session_by_hash(self, token_hash: str, *, for_update: bool = False) -> UserSession | None:
        stmt = select(UserSession).where(UserSession.refresh_token_hash == token_hash)
        if for_update:
            stmt = stmt.with_for_update()
        return self.db.scalar(stmt)

    def revoke_all_user_sessions(self, user_id: UUID, revoked_at: datetime) -> None:
        stmt = (
            update(UserSession)
            .where(UserSession.user_id == user_id, UserSession.revoked_at.is_(None))
            .values(revoked_at=revoked_at)
        )
        self.db.execute(stmt)

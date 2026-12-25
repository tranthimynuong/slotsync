from datetime import timedelta
from uuid import UUID

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import bind_rls_context
from app.core.deps import ROLE_PERMISSIONS, RequestMeta, apply_rls_context
from app.core.errors import (
    BusinessRuleError,
    ConflictError,
    NotFoundError,
    UnauthorizedError,
)
from app.core.security import (
    create_access_token,
    dummy_verify_password,
    generate_refresh_token,
    hash_password,
    sha256_hex,
    verify_password,
)
from app.core.time import now_utc
from app.models.enums import AuditScope, UserRole
from app.models.identity import User, UserSession
from app.models.operations import AuditLog
from app.repositories.hr_repo import HRRepository
from app.repositories.identity_repo import IdentityRepository
from app.repositories.ops_repo import OperationsRepository
from app.schemas.auth import (
    AdminUserCreate,
    AdminUserUpdate,
    LoginRequest,
    MeOut,
    PasswordChangeRequest,
    RefreshRequest,
    TokenResponse,
)


class AuthViewModel:
    def __init__(self, db: Session) -> None:
        self.db = db
        self.id_repo = IdentityRepository(db)
        self.hr_repo = HRRepository(db)
        self.ops_repo = OperationsRepository(db)
        self.settings = get_settings()

    def build_me(self, user: User) -> MeOut:
        emp = self.hr_repo.get_employee_by_user(user.id)
        managed_teams = (
            self.hr_repo.get_teams_by_lead(user.id)
            if user.role == UserRole.TEAM_LEAD
            else []
        )
        return MeOut(
            id=user.id,
            email=user.email,
            username=user.username,
            role=user.role,
            is_active=user.is_active,
            locked_at=user.locked_at,
            lock_reason=user.lock_reason,
            last_login_at=user.last_login_at,
            created_at=user.created_at,
            employee_id=emp.id if emp else None,
            emp_code=emp.emp_code if emp else None,
            full_name=emp.full_name if emp else None,
            team_id=emp.team_id if emp else None,
            managed_team_ids=[t.id for t in managed_teams],
            permissions=list(ROLE_PERMISSIONS[user.role]),
        )

    def login(self, payload: LoginRequest, meta: RequestMeta) -> TokenResponse:
        now = now_utc()
        bind_rls_context(
            self.db,
            auth_email=payload.email.strip().lower(),
            auth_hash="",
            current_user_id="",
            current_role="",
            token_version="",
            current_employee_id="",
        )
        user = self.id_repo.get_user_by_email(payload.email, for_update=True)
        if user is None:
            dummy_verify_password(payload.password)
            raise UnauthorizedError("Email hoặc mật khẩu không chính xác.")

        if not user.is_active or user.locked_at is not None:
            dummy_verify_password(payload.password)
            raise UnauthorizedError("Tài khoản đã bị khóa hoặc vô hiệu hóa.")

        if user.locked_until is not None and user.locked_until > now:
            dummy_verify_password(payload.password)
            raise UnauthorizedError("Tài khoản tạm thời bị khóa do đăng nhập sai nhiều lần.")

        if not verify_password(payload.password, user.password_hash):
            user.failed_attempts += 1
            if user.failed_attempts >= self.settings.max_failed_login_attempts:
                user.locked_until = now + timedelta(minutes=self.settings.login_lockout_minutes)
                self.ops_repo.notify_admins(
                    notif_type="AUTH_BRUTE_FORCE_LOCKOUT",
                    title=f"Cảnh báo khóa tạm tài khoản {user.email}",
                    body=(
                        f"Tài khoản {user.email} đã nhập sai mật khẩu {user.failed_attempts} lần liên tiếp "
                        f"và bị khóa tạm {self.settings.login_lockout_minutes} phút."
                    ),
                    payload={"target_user_id": str(user.id), "email": user.email, "ip": meta.ip_address},
                )
                self.ops_repo.add_audit_log(
                    AuditLog(
                        actor_user_id=user.id,
                        audit_scope=AuditScope.AUTH_ADMIN,
                        action="AUTH_BRUTE_FORCE_LOCKOUT",
                        entity_type="user",
                        entity_id=user.id,
                        description=f"Khóa tạm do nhập sai mật khẩu {user.failed_attempts} lần",
                        request_id=meta.request_id,
                        ip_address=meta.ip_address,
                        user_agent=meta.user_agent,
                    )
                )
            self.db.commit()
            raise UnauthorizedError("Email hoặc mật khẩu không chính xác.")

        apply_rls_context(self.db, user)
        user.failed_attempts = 0
        user.locked_until = None
        user.last_login_at = now

        refresh_raw = generate_refresh_token()
        session = UserSession(
            user_id=user.id,
            refresh_token_hash=sha256_hex(refresh_raw),
            token_version=user.token_version,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            expires_at=now + timedelta(days=self.settings.refresh_token_expire_days),
        )
        self.id_repo.create_session(session)
        self.db.commit()

        access = create_access_token(
            user_id=user.id,
            role=user.role.value,
            token_version=user.token_version,
        )
        return TokenResponse(
            access_token=access,
            refresh_token=refresh_raw,
            user=self.build_me(user),
        )

    def refresh(self, payload: RefreshRequest, meta: RequestMeta) -> TokenResponse:
        now = now_utc()
        token_hash = sha256_hex(payload.refresh_token)
        bind_rls_context(
            self.db,
            auth_hash=token_hash,
            auth_email="",
            current_user_id="",
            current_role="",
            token_version="",
            current_employee_id="",
        )
        session = self.id_repo.get_session_by_hash(token_hash, for_update=True)
        if session is None:
            raise UnauthorizedError("Refresh token không hợp lệ hoặc đã hết hạn.")

        # Reuse detection: presenting a previously revoked refresh token indicates possible theft
        if session.revoked_at is not None:
            compromised_user = self.id_repo.get_user_by_id(session.user_id, for_update=True)
            if compromised_user is not None:
                apply_rls_context(self.db, compromised_user)
                compromised_user.token_version += 1
                self.id_repo.revoke_all_user_sessions(compromised_user.id, now)
                self.ops_repo.add_audit_log(
                    AuditLog(
                        actor_user_id=compromised_user.id,
                        audit_scope=AuditScope.AUTH_ADMIN,
                        action="AUTH_REFRESH_TOKEN_REUSE",
                        entity_type="user",
                        entity_id=compromised_user.id,
                        description="Phát hiện tái sử dụng refresh token đã thu hồi; thu hồi toàn bộ phiên.",
                        request_id=meta.request_id,
                        ip_address=meta.ip_address,
                        user_agent=meta.user_agent,
                    )
                )
                self.db.commit()
            raise UnauthorizedError(
                "Phát hiện tái sử dụng refresh token. Toàn bộ phiên đăng nhập đã bị thu hồi."
            )

        if session.expires_at <= now:
            raise UnauthorizedError("Refresh token không hợp lệ hoặc đã hết hạn.")

        user = self.id_repo.get_user_by_id(session.user_id, for_update=True)
        if user is None or not user.is_active or user.locked_at is not None:
            raise UnauthorizedError("Tài khoản không còn hợp lệ.")
        if session.token_version != user.token_version:
            raise UnauthorizedError("Phiên đăng nhập đã bị thu hồi.")
        apply_rls_context(self.db, user)

        # Rotate refresh token atomically under FOR UPDATE lock
        session.revoked_at = now
        new_refresh = generate_refresh_token()
        self.id_repo.create_session(
            UserSession(
                user_id=user.id,
                refresh_token_hash=sha256_hex(new_refresh),
                token_version=user.token_version,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                expires_at=now + timedelta(days=self.settings.refresh_token_expire_days),
            )
        )
        self.db.commit()

        access = create_access_token(
            user_id=user.id,
            role=user.role.value,
            token_version=user.token_version,
        )
        return TokenResponse(
            access_token=access,
            refresh_token=new_refresh,
            user=self.build_me(user),
        )

    def logout(self, user: User) -> None:
        now = now_utc()
        db_user = self.id_repo.get_user_by_id(user.id, for_update=True)
        if db_user is not None:
            db_user.token_version += 1
        self.id_repo.revoke_all_user_sessions(user.id, now)
        self.db.commit()

    def change_password(self, user: User, payload: PasswordChangeRequest, meta: RequestMeta) -> None:
        db_user = self.id_repo.get_user_by_id(user.id, for_update=True)
        if db_user is None:
            raise UnauthorizedError("Tài khoản không tồn tại.")
        if not verify_password(payload.current_password, db_user.password_hash):
            raise BusinessRuleError("ERR_INVALID_PASSWORD", "Mật khẩu hiện tại không đúng.")
        now = now_utc()
        db_user.password_hash = hash_password(payload.new_password)
        db_user.token_version += 1
        self.id_repo.revoke_all_user_sessions(db_user.id, now)
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=db_user.id,
                audit_scope=AuditScope.AUTH_ADMIN,
                action="USER_PASSWORD_CHANGED",
                entity_type="user",
                entity_id=db_user.id,
                description="Người dùng tự đổi mật khẩu",
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()

    # ---- Admin User Management (FR14 & RBAC 5-role rules) ----
    def list_users(
        self,
        *,
        role: UserRole | None = None,
        is_active: bool | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> list[User]:
        return self.id_repo.list_users(role=role, is_active=is_active, limit=limit, offset=offset)

    def create_user(self, actor: User, payload: AdminUserCreate, meta: RequestMeta) -> User:
        if self.id_repo.get_user_by_email(payload.email) is not None:
            raise ConflictError("Email đã tồn tại trong hệ thống.", code="ERR_EMAIL_EXISTS")
        user = User(
            email=payload.email.strip().lower(),
            username=payload.username.strip() if payload.username else None,
            password_hash=hash_password(payload.password),
            role=payload.role,
            is_active=True,
        )
        self.id_repo.create_user(user)
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.AUTH_ADMIN,
                action="USER_CREATED",
                entity_type="user",
                entity_id=user.id,
                after_state={"email": user.email, "role": user.role.value, "is_active": True},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.ops_repo.notify_admins(
            notif_type="USER_SECURITY_CHANGED",
            title=f"Tài khoản mới được tạo: {user.email}",
            body=f"Quản trị viên {actor.email} đã cấp tài khoản {user.email} với vai trò {user.role.value}.",
            payload={"target_user_id": str(user.id), "role": user.role.value},
        )
        self.db.commit()
        return user

    def update_user(
        self,
        actor: User,
        target_user_id: UUID,
        payload: AdminUserUpdate,
        meta: RequestMeta,
    ) -> User:
        target = self.id_repo.get_user_by_id(target_user_id, for_update=True)
        if target is None:
            raise NotFoundError("Không tìm thấy tài khoản.")

        before = {
            "role": target.role.value,
            "is_active": target.is_active,
            "locked_at": target.locked_at.isoformat() if target.locked_at else None,
        }
        now = now_utc()
        invalidate_sessions = False
        actions: list[str] = []

        if payload.role is not None and payload.role != target.role:
            target.role = payload.role
            invalidate_sessions = True
            actions.append("USER_ROLE_CHANGED")

        if payload.is_active is not None and payload.is_active != target.is_active:
            target.is_active = payload.is_active
            if not payload.is_active:
                invalidate_sessions = True
            actions.append("USER_STATUS_CHANGED")

        if payload.lock is True:
            target.locked_at = now
            target.locked_by = actor.id
            target.lock_reason = payload.lock_reason or "Khóa bởi quản trị viên"
            target.is_active = False
            invalidate_sessions = True
            actions.append("USER_LOCKED")
        elif payload.lock is False:
            target.locked_at = None
            target.locked_by = None
            target.lock_reason = None
            target.failed_attempts = 0
            target.locked_until = None
            target.is_active = True
            actions.append("USER_UNLOCKED")

        if payload.reset_password is not None:
            target.password_hash = hash_password(payload.reset_password)
            invalidate_sessions = True
            actions.append("USER_PASSWORD_RESET_COMPLETED")

        if invalidate_sessions:
            target.token_version += 1
            self.id_repo.revoke_all_user_sessions(target.id, now)

        after = {
            "role": target.role.value,
            "is_active": target.is_active,
            "locked_at": target.locked_at.isoformat() if target.locked_at else None,
        }
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.AUTH_ADMIN,
                action=actions[0] if actions else "USER_UPDATED",
                entity_type="user",
                entity_id=target.id,
                before_state=before,
                after_state=after,
                metadata_json={"actions": actions},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        try:
            if actions:
                self.ops_repo.notify_admins(
                    notif_type="USER_SECURITY_CHANGED",
                    title=f"Cập nhật bảo mật tài khoản {target.email}",
                    body=f"Quản trị viên {actor.email} thực hiện: {', '.join(actions)} (vai trò hiện tại: {target.role.value}).",
                    payload={"target_user_id": str(target.id), "actions": actions},
                )
            self.db.commit()
        except IntegrityError as exc:
            self.db.rollback()
            self.ops_repo.notify_admins(
                notif_type="LAST_ADMIN_PROTECTION",
                title="Chặn thao tác lên tài khoản ADMIN cuối cùng",
                body=f"Yêu cầu từ {actor.email} nhằm khóa/hạ quyền tài khoản ADMIN hoạt động cuối cùng ({target.email}) đã bị chặn.",
                payload={"actor_email": actor.email, "target_user_id": str(target.id)},
            )
            self.db.commit()
            raise BusinessRuleError(
                "ERR_LAST_ADMIN_PROTECTED",
                "Không thể khóa, vô hiệu hóa hoặc hạ quyền tài khoản ADMIN hoạt động cuối cùng.",
            ) from exc
        return target

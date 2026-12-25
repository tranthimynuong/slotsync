import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import Argon2Error, InvalidHashError, VerificationError, VerifyMismatchError

from app.core.config import get_settings
from app.core.errors import UnauthorizedError

_hasher = PasswordHasher(time_cost=2, memory_cost=65536, parallelism=2)
_DUMMY_PASSWORD_HASH = _hasher.hash("slotsync-constant-time-dummy-password")


def hash_password(plain_password: str) -> str:
    return _hasher.hash(plain_password)


def dummy_verify_password(plain_password: str) -> None:
    """Run constant-time Argon2 verify against a dummy hash to prevent user enumeration timing leaks."""
    try:
        _hasher.verify(_DUMMY_PASSWORD_HASH, plain_password)
    except (VerifyMismatchError, InvalidHashError, VerificationError, Argon2Error):
        pass


def verify_password(plain_password: str, password_hash: str | None) -> bool:
    if not password_hash:
        dummy_verify_password(plain_password)
        return False
    try:
        return _hasher.verify(password_hash, plain_password)
    except (VerifyMismatchError, InvalidHashError, VerificationError, Argon2Error):
        return False


def sha256_hex(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def generate_refresh_token() -> str:
    return secrets.token_urlsafe(48)


def create_access_token(
    *,
    user_id: UUID,
    role: str,
    token_version: int,
    expires_minutes: int | None = None,
) -> str:
    settings = get_settings()
    ttl = expires_minutes if expires_minutes is not None else settings.access_token_expire_minutes
    now = datetime.now(UTC)
    payload: dict[str, Any] = {
        "sub": str(user_id),
        "role": role,
        "tv": token_version,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=ttl)).timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str) -> dict[str, Any]:
    settings = get_settings()
    try:
        return jwt.decode(
            token,
            settings.jwt_secret_key,
            algorithms=[settings.jwt_algorithm],
        )
    except jwt.PyJWTError as exc:
        raise UnauthorizedError("Token xác thực không hợp lệ hoặc đã hết hạn.") from exc

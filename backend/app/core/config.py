import ipaddress
from functools import lru_cache
from pathlib import Path

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_PARENTS = Path(__file__).resolve().parents
ROOT_ENV_FILE = (_PARENTS[3] if len(_PARENTS) > 3 else _PARENTS[-1]) / ".env"

IPNetwork = ipaddress.IPv4Network | ipaddress.IPv6Network


def to_psycopg_dsn(url: str) -> str:
    return url.replace("postgresql+psycopg://", "postgresql://", 1)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=ROOT_ENV_FILE,
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "SlotSync API"
    app_env: str = "development"
    app_timezone: str = "Asia/Ho_Chi_Minh"

    database_url: str = "postgresql+psycopg://postgres:postgres@localhost:5432/slotsync"
    database_admin_url: str | None = None
    worker_database_url: str | None = None
    database_require_rls: bool = True

    @field_validator("database_require_rls")
    @classmethod
    def _require_rls(cls, value: bool) -> bool:
        if not value:
            raise ValueError("Runtime RLS validation cannot be disabled; use the maintenance URL for maintenance commands")
        return value

    @property
    def maintenance_database_url(self) -> str:
        return self.database_admin_url or self.database_url

    @field_validator("database_url", "database_admin_url", "worker_database_url", mode="before")
    @classmethod
    def _normalize_database_url(cls, value: str) -> str:
        if isinstance(value, str):
            if value.startswith("postgres://"):
                return "postgresql+psycopg://" + value[len("postgres://") :]
            if value.startswith("postgresql://"):
                return "postgresql+psycopg://" + value[len("postgresql://") :]
        return value

    jwt_secret_key: str = "dev-only-secret-key-change-in-production-32chars"
    jwt_algorithm: str = "HS256"

    @model_validator(mode="after")
    def _guard_production_secret(self):
        if self.app_env.lower() == "production":
            if self.jwt_secret_key.startswith("dev-only-") or len(self.jwt_secret_key) < 32:
                raise ValueError("JWT_SECRET_KEY must be a unique >=32-char secret when APP_ENV=production")
        return self

    access_token_expire_minutes: int = 60
    refresh_token_expire_days: int = 7

    max_failed_login_attempts: int = 5
    login_lockout_minutes: int = 15

    solver_time_limit_seconds: float = 10.0
    solver_default_seed: int = 42

    ai_enabled: bool = True
    gemini_api_key: str = ""
    gemini_model: str = "gemini-2.5-flash-lite"
    gemini_timeout_seconds: float = 15.0

    cors_origins: str = "http://localhost:3000,http://127.0.0.1:3000"
    trusted_proxy_cidrs: str = "127.0.0.1/32,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16"

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def trusted_proxy_networks(self) -> tuple[IPNetwork, ...]:
        nets: list[IPNetwork] = []
        for token in self.trusted_proxy_cidrs.split(","):
            raw = token.strip()
            if not raw:
                continue
            try:
                nets.append(ipaddress.ip_network(raw, strict=False))
            except ValueError:
                continue
        return tuple(nets)


@lru_cache
def get_settings() -> Settings:
    return Settings()

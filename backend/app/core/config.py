from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    database_url: str = "postgresql+psycopg://postgres:postgres@localhost:5432/slotsync"
    jwt_secret: str = "dev-secret-change-in-production"
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 480

    app_env: str = "development"
    app_timezone: str = "Asia/Ho_Chi_Minh"
    cors_origins: str = "http://localhost:3000,http://127.0.0.1:3000"

    solver_time_limit_seconds: float = 10.0
    shift_rule_mode: str = "default"  # default | shift_8h_4crew | shift_12h_alt_sat
    min_rest_minutes: int = 720
    max_shifts_per_week: int = 4
    ot_daily_limit_minutes: int = 240
    ot_monthly_limit_minutes: int = 2400
    ot_yearly_limit_minutes: int = 18000

    @property
    def cors_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()

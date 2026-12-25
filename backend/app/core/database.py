import logging
import os
from collections.abc import Generator
from functools import lru_cache

from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()


def _int_env(name: str, default: int, *, minimum: int = 1) -> int:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw.strip())
    except ValueError:
        logger.warning("Invalid integer for %s=%r; falling back to %d", name, raw, default)
        return default
    if value < minimum:
        logger.warning("%s=%d is below minimum %d; falling back to %d", name, value, minimum, default)
        return default
    return value


def _create_engine(url: str, **kwargs):
    return create_engine(
        url,
        pool_pre_ping=True,
        connect_args={"connect_timeout": 15, "prepare_threshold": None},
        future=True,
        **kwargs,
    )


engine = _create_engine(
    settings.database_url,
    pool_recycle=_int_env("DB_POOL_RECYCLE", 300, minimum=1),
    pool_size=_int_env("DB_POOL_SIZE", 5, minimum=1),
    max_overflow=_int_env("DB_MAX_OVERFLOW", 5, minimum=0),
)


class RuntimeSession(Session):
    """Request context survives commits; PostgreSQL settings remain transaction-local."""


@event.listens_for(Session, "after_begin")
def _apply_transaction_context(session, _transaction, connection):
    connection.execute(text("SET LOCAL search_path TO slotsync, extensions, public"))
    if isinstance(session, RuntimeSession):
        context = session.info.get("rls_context", {})
        _set_context(connection, context)


def _set_context(connection, context):
    keys = ("current_user_id", "current_role", "current_employee_id", "token_version", "auth_email", "auth_hash")
    statement = "SELECT " + ", ".join(f"set_config('app.{key}', :{key}, true)" for key in keys)
    connection.execute(text(statement), {key: str(context.get(key, "")) for key in keys})


def bind_rls_context(db: Session, **values) -> None:
    if db is None or not hasattr(db, "execute"):
        return
    context = db.info.setdefault("rls_context", {})
    context.update({key: str(value) if value is not None else "" for key, value in values.items()})
    _set_context(db, context)


def assert_runtime_connection(db: Session) -> dict:
    row = db.execute(text("""SELECT current_user AS role, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb, r.rolinherit,
        EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                WHERE n.nspname='slotsync' AND c.relowner=r.oid) AS owns_tables,
        EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='slotsync' AND nspowner=r.oid) AS owns_schema,
        EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid) AS has_memberships,
        EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                WHERE n.nspname='slotsync' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity) AS unprotected_tables
        FROM pg_roles r WHERE r.rolname=current_user""")).mappings().one()
    dangerous_keys = ("rolsuper", "rolbypassrls", "owns_tables", "owns_schema", "unprotected_tables")
    if any(bool(row.get(key)) for key in dangerous_keys):
        raise RuntimeError("Runtime database role must be non-owner, NOSUPERUSER and NOBYPASSRLS")
    return dict(row)


SessionLocal = sessionmaker(
    bind=engine,
    autoflush=False,
    autocommit=False,
    expire_on_commit=False,
    class_=RuntimeSession,
)


@lru_cache(maxsize=1)
def maintenance_session_factory():
    # Called only by explicit migration/seed/backup commands, never request dependencies.
    maintenance_engine = _create_engine(
        settings.maintenance_database_url,
        pool_recycle=_int_env("DB_POOL_RECYCLE", 300, minimum=1),
        pool_size=2,
        max_overflow=2,
    )
    return sessionmaker(bind=maintenance_engine, expire_on_commit=False, autoflush=False)


@lru_cache(maxsize=1)
def worker_session_factory():
    if not settings.worker_database_url:
        raise RuntimeError("WORKER_DATABASE_URL must use the separate non-owner worker login")
    worker_engine = _create_engine(
        settings.worker_database_url,
        pool_recycle=_int_env("DB_POOL_RECYCLE", 300, minimum=1),
        pool_size=_int_env("WORKER_DB_POOL_SIZE", 2, minimum=1),
        max_overflow=_int_env("WORKER_DB_MAX_OVERFLOW", 2, minimum=0),
    )
    return sessionmaker(bind=worker_engine, class_=RuntimeSession, expire_on_commit=False, autoflush=False)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

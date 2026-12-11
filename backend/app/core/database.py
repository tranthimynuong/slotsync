from collections.abc import Generator
from functools import lru_cache

from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings

settings = get_settings()

engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,
    pool_recycle=300,
    pool_size=10,
    max_overflow=20,
    connect_args={"connect_timeout": 15},
    future=True,
)


@event.listens_for(engine, "connect")
def _set_search_path(dbapi_connection, _connection_record) -> None:
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute("SET search_path TO slotsync, extensions, public")
    finally:
        cursor.close()


class RuntimeSession(Session):
    """Request context survives commits; PostgreSQL settings remain transaction-local."""


@event.listens_for(RuntimeSession, "after_begin")
def _apply_transaction_context(session, _transaction, connection):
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
    if any(value for key, value in row.items() if key != "role"):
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
    maintenance_engine = create_engine(settings.maintenance_database_url, pool_pre_ping=True,
                                      connect_args={"connect_timeout": 15})
    return sessionmaker(bind=maintenance_engine, expire_on_commit=False, autoflush=False)


@lru_cache(maxsize=1)
def worker_session_factory():
    if not settings.worker_database_url:
        raise RuntimeError("WORKER_DATABASE_URL must use the separate non-owner worker login")
    worker_engine = create_engine(settings.worker_database_url, pool_pre_ping=True,
                                  connect_args={"connect_timeout": 15})
    return sessionmaker(bind=worker_engine, class_=RuntimeSession, expire_on_commit=False, autoflush=False)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

"""Provision non-owner API/worker logins after alembic upgrade head.

python -m scripts.provision_runtime
Passwords may be supplied with SLOTSYNC_API_DB_PASSWORD/SLOTSYNC_WORKER_DB_PASSWORD;
otherwise cryptographically random passwords are generated and written only to the root .env.
"""
import argparse
import os
import secrets
from pathlib import Path

import psycopg
from dotenv import set_key
from psycopg import sql
from sqlalchemy.engine import make_url

from app.core.config import ROOT_ENV_FILE, get_settings, to_psycopg_dsn


def provision(admin_url, api_password, worker_password):
    with psycopg.connect(to_psycopg_dsn(admin_url)) as conn:
        database = conn.execute("SELECT current_database()").fetchone()[0]
        for role, password in (("slotsync_api", api_password), ("slotsync_worker", worker_password)):
            row = conn.execute("SELECT oid,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolinherit "
                               "FROM pg_roles WHERE rolname=%s", (role,)).fetchone()
            if row is None:
                raise RuntimeError("Apply migration 0009_runtime_rls before provisioning")
            if any(row[1:]):
                raise RuntimeError("Runtime role must have no administrative or inherited privileges")
            if conn.execute("SELECT 1 FROM pg_auth_members WHERE member=%s", (row[0],)).fetchone():
                raise RuntimeError("Runtime role must not belong to another database role")
            if conn.execute("SELECT 1 FROM pg_class WHERE relowner=%s LIMIT 1", (row[0],)).fetchone():
                raise RuntimeError("Runtime role must not own tables")
            conn.execute(sql.SQL("ALTER ROLE {} LOGIN PASSWORD {}").format(sql.Identifier(role), sql.Literal(password)))
            conn.execute(sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(sql.Identifier(database), sql.Identifier(role)))
        # pg_restore --no-acl intentionally omits ACLs. Reapply only audited grants.
        conn.execute("GRANT USAGE ON SCHEMA slotsync TO slotsync_api,slotsync_worker")
        if conn.execute("SELECT 1 FROM pg_namespace WHERE nspname='extensions'").fetchone():
            conn.execute("GRANT USAGE ON SCHEMA extensions TO slotsync_api,slotsync_worker")
        conn.execute("REVOKE ALL ON SCHEMA slotsync FROM PUBLIC")
        conn.execute("REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA slotsync FROM PUBLIC")
        conn.execute("GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA slotsync TO slotsync_api")
        conn.execute("REVOKE UPDATE,DELETE ON slotsync.audit_logs,slotsync.timesheet_period_history FROM slotsync_api")
        conn.execute("GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA slotsync TO slotsync_api")
        conn.execute("REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA slotsync FROM slotsync_worker")
        for fn_sig in (
            "slotsync.version_is_draft(UUID)",
            "slotsync.active_manager_ids()",
            "slotsync.active_admin_ids()",
        ):
            if conn.execute("SELECT to_regprocedure(%s)", (fn_sig,)).fetchone()[0]:
                conn.execute(f"GRANT EXECUTE ON FUNCTION {fn_sig} TO slotsync_worker")
        conn.execute("REVOKE ALL ON ALL TABLES IN SCHEMA slotsync FROM slotsync_worker")
        rows = conn.execute("SELECT tablename,policyname FROM pg_policies WHERE schemaname='slotsync' "
                            "AND policyname IN ('worker_read','worker_write','worker_insert')").fetchall()
        for table, policy in rows:
            privileges = {"worker_read": "SELECT", "worker_write": "SELECT,INSERT,UPDATE,DELETE", "worker_insert": "INSERT"}[policy]
            conn.execute(sql.SQL("GRANT " + privileges + " ON slotsync.{} TO slotsync_worker").format(sql.Identifier(table)))
    base = make_url(admin_url)
    return (base.set(username="slotsync_api", password=api_password).render_as_string(hide_password=False),
            base.set(username="slotsync_worker", password=worker_password).render_as_string(hide_password=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write-env", type=Path, default=ROOT_ENV_FILE)
    args = parser.parse_args()
    settings = get_settings()
    try:
        api_url, worker_url = provision(settings.maintenance_database_url,
            os.getenv("SLOTSYNC_API_DB_PASSWORD") or secrets.token_urlsafe(36),
            os.getenv("SLOTSYNC_WORKER_DB_PASSWORD") or secrets.token_urlsafe(36))
        destination = args.write_env.resolve()
        destination.touch(exist_ok=True)
        for key, value in (("DATABASE_ADMIN_URL", settings.maintenance_database_url),
                           ("DATABASE_URL", api_url), ("WORKER_DATABASE_URL", worker_url),
                           ("DATABASE_REQUIRE_RLS", "true")):
            set_key(str(destination), key, value)
        print("Runtime logins provisioned; credentials written to the specified environment file (not stdout).")
    except psycopg.Error:
        raise SystemExit("PostgreSQL provisioning failed; no connection credentials printed") from None

"""T23 backup and restore verification using PostgreSQL client tools.

backup --archive PATH uses DATABASE_URL from backend settings.
verify --archive PATH --target-url-env SLOTSYNC_RESTORE_DATABASE_URL requires
an empty, separate database. Never drops or cleans an existing database.
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

from app.core.config import get_settings


def dsn(value):
    return value.replace("postgresql+psycopg://", "postgresql://", 1)


def identity(value):
    info = conninfo_to_dict(dsn(value))
    return tuple(info.get(key, default) for key, default in (("host", "localhost"), ("port", "5432"), ("dbname", "postgres")))


def client_env(value):
    names = {"dbname": "PGDATABASE", "host": "PGHOST", "hostaddr": "PGHOSTADDR", "port": "PGPORT",
             "user": "PGUSER", "password": "PGPASSWORD", "sslmode": "PGSSLMODE",
             "sslrootcert": "PGSSLROOTCERT", "sslcert": "PGSSLCERT", "sslkey": "PGSSLKEY",
             "channel_binding": "PGCHANNELBINDING", "connect_timeout": "PGCONNECT_TIMEOUT",
             "options": "PGOPTIONS", "service": "PGSERVICE", "passfile": "PGPASSFILE"}
    env = {key: val for key, val in os.environ.items() if not key.startswith("PG")}
    info = conninfo_to_dict(dsn(value))
    unsupported = set(info) - set(names)
    if unsupported:
        raise RuntimeError("Unsupported libpq connection options: " + ", ".join(sorted(unsupported)))
    env.update({names[key]: val for key, val in info.items()})
    return env


def fingerprint(conn):
    conn.execute("SET TIME ZONE 'UTC'")
    tables = conn.execute("SELECT tablename FROM pg_tables WHERE schemaname='slotsync' ORDER BY tablename").fetchall()
    result = {}
    for (table,) in tables:
        rows = conn.execute(sql.SQL("SELECT to_jsonb(t)::text FROM slotsync.{} t").format(sql.Identifier(table))).fetchall()
        hashes = sorted(hashlib.sha256(row[0].encode()).hexdigest() for row in rows)
        result[table] = {"rows": len(rows), "sha256": hashlib.sha256("".join(hashes).encode()).hexdigest()}
    return result


def run_client(command, value):
    if not shutil.which(command[0]):
        raise RuntimeError(f"Install PostgreSQL client tools: {command[0]} is missing")
    process = subprocess.run(command, env=client_env(value), capture_output=True)
    if process.returncode:
        # PostgreSQL diagnostics can contain connection strings or data. Keep them private.
        raise RuntimeError(f"{command[0]} failed with exit code {process.returncode}")


def backup(source, archive):
    if not shutil.which("pg_dump"):
        raise RuntimeError("Install PostgreSQL client tools: pg_dump is missing")
    manifest_path = archive.with_suffix(archive.suffix + ".manifest.json")
    if archive.exists() or manifest_path.exists():
        raise RuntimeError("Choose a new archive path; existing backups are never overwritten")
    archive.parent.mkdir(parents=True, exist_ok=True)
    with psycopg.connect(dsn(source)) as conn:
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        snapshot = conn.execute("SELECT pg_export_snapshot()").fetchone()[0]
        contents = fingerprint(conn)
        policy_roles = sorted({role for (roles,) in conn.execute(
            "SELECT roles FROM pg_policies WHERE schemaname='slotsync'").fetchall() for role in roles if role != 'public'})
        # Reserve the filename before pg_dump writes to it.
        with archive.open("xb"):
            pass
        run_client(["pg_dump", "--format=custom", "--no-owner", "--no-acl", f"--snapshot={snapshot}",
                    "--file", str(archive)], source)
    manifest = {"format": 1, "archive_sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
                "source_identity": identity(source), "policy_roles": policy_roles, "tables": contents}
    with manifest_path.open("x", encoding="utf-8") as output:
        json.dump(manifest, output, indent=2)
    print(f"Backup complete: {len(contents)} tables; archive and manifest created")


def verify(source, target, archive):
    manifest = json.loads(archive.with_suffix(archive.suffix + ".manifest.json").read_text(encoding="utf-8"))
    if identity(target) in {identity(source), tuple(manifest["source_identity"])}:
        raise RuntimeError("Restore target must differ from the source database")
    if hashlib.sha256(archive.read_bytes()).hexdigest() != manifest["archive_sha256"]:
        raise RuntimeError("Backup checksum mismatch")
    with psycopg.connect(dsn(target)) as conn:
        occupied = conn.execute("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace "
                               "WHERE n.nspname NOT IN ('pg_catalog','information_schema') "
                               "AND n.nspname NOT LIKE 'pg_toast%' AND c.relkind IN ('r','p','v','m','S') LIMIT 1").fetchone()
        if occupied or conn.execute("SELECT 1 FROM pg_namespace WHERE nspname='slotsync'").fetchone():
            raise RuntimeError("Restore target must be empty; no existing objects are removed")
        # Database dumps do not include global roles. Recreate only this project's
        # known policy subjects as NOLOGIN roles, never grant administrative rights.
        for role in manifest.get("policy_roles", []):
            if role not in {"slotsync_api", "slotsync_worker"}:
                raise RuntimeError("Pre-provision unknown policy roles before restoring")
            if not conn.execute("SELECT 1 FROM pg_roles WHERE rolname=%s", (role,)).fetchone():
                conn.execute(sql.SQL("CREATE ROLE {} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS").format(sql.Identifier(role)))
    run_client(["pg_restore", "--exit-on-error", "--single-transaction", "--no-owner", "--no-acl",
                "--dbname", conninfo_to_dict(dsn(target))["dbname"], str(archive)], target)
    with psycopg.connect(dsn(target)) as conn:
        actual = fingerprint(conn)
    if actual != manifest["tables"]:
        raise RuntimeError("Restored table counts/content differ from backup snapshot")
    print(f"PASS T23: all {len(actual)} SlotSync table counts and content hashes match")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("backup", "verify"))
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--target-url-env", default="SLOTSYNC_RESTORE_DATABASE_URL")
    args = parser.parse_args()
    source = get_settings().maintenance_database_url
    try:
        if args.action == "backup":
            backup(source, args.archive.resolve())
        else:
            target = os.getenv(args.target_url_env)
            if not target:
                parser.error(f"Set {args.target_url_env} to an empty verification database")
            verify(source, target, args.archive.resolve())
    except (RuntimeError, psycopg.Error) as exc:
        # Do not print connection errors containing credentials.
        raise SystemExit(str(exc) if isinstance(exc, RuntimeError) else "PostgreSQL connection/query failed") from None

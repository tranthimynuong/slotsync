"""T23 end-to-end restore to a new loopback-only PostgreSQL cluster.

--pg-bin PATH must contain official initdb/pg_ctl/pg_dump/pg_restore binaries.
All cluster/archive/password files go in a new private temporary directory.
The source database is only read. PostgreSQL is stopped in finally.
"""
import argparse
import os
import secrets
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

import psycopg
from sqlalchemy.engine import URL

from app.core.config import get_settings
from scripts.database_backup import backup, verify
from scripts.provision_runtime import provision


def run(pg_bin: Path):
    work = Path(tempfile.mkdtemp(prefix="slotsync-restore-"))
    pwfile = work / "server.password"
    password = secrets.token_urlsafe(48)
    pwfile.write_text(password, encoding="utf-8")
    data = work / "data"
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    env = {**os.environ, "PATH": str(pg_bin) + os.pathsep + os.environ.get("PATH", "")}
    admin = URL.create("postgresql", username="slotsync_restore_admin", password=password,
                       host="127.0.0.1", port=port, database="postgres").render_as_string(hide_password=False)
    started = False
    def command(name, *args):
        # pg_ctl spawns a long-lived server. Files avoid waiting forever for
        # inherited stdout/stderr pipe handles on Windows.
        with (work / f"{name}.stdout.log").open("ab") as output, (work / f"{name}.stderr.log").open("ab") as errors:
            result = subprocess.run([str(pg_bin / (name + ".exe" if os.name == "nt" else name)), *map(str, args)],
                                    env=env, stdout=output, stderr=errors)
        if result.returncode:
            raise RuntimeError(f"{name} failed; private diagnostic log is in {work}")
    try:
        command("initdb", "-D", data, "-U", "slotsync_restore_admin", "--pwfile", pwfile,
                "--auth=scram-sha-256", "--encoding=UTF8", "--locale=C")
        command("pg_ctl", "-D", data, "-l", work / "postgres.log", "-o", f"-h 127.0.0.1 -p {port}", "-w", "start")
        started = True
        with psycopg.connect(admin, autocommit=True) as conn:
            conn.execute("CREATE DATABASE slotsync_restore")
            conn.execute("CREATE DATABASE slotsync_migrations")
        fresh = admin.rsplit("/", 1)[0] + "/slotsync_migrations"
        fresh_env = {**os.environ, "DATABASE_ADMIN_URL": fresh, "DATABASE_URL": fresh,
                     "WORKER_DATABASE_URL": "", "DATABASE_REQUIRE_RLS": "true"}
        result = subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], env=fresh_env)
        if result.returncode:
            raise RuntimeError("Migration chain failed on the empty local database")
        print("PASS fresh migration chain on an empty PostgreSQL database", flush=True)
        target = admin.rsplit("/", 1)[0] + "/slotsync_restore"
        archive = work / "slotsync.dump"
        old_path = os.environ.get("PATH", "")
        os.environ["PATH"] = env["PATH"]
        try:
            source = get_settings().maintenance_database_url
            backup(source, archive)
            verify(source, target, archive)
            api_url, worker_url = provision(target.replace("postgresql://", "postgresql+psycopg://", 1),
                                            secrets.token_urlsafe(48), secrets.token_urlsafe(48))
            test_env = {**os.environ, "DATABASE_ADMIN_URL": target, "DATABASE_URL": api_url,
                        "WORKER_DATABASE_URL": worker_url, "DATABASE_REQUIRE_RLS": "true",
                        "SLOTSYNC_DISPOSABLE_DATABASE": "1"}
            result = subprocess.run([sys.executable, "-m", "pytest", "-q", "--tb=short"], env=test_env)
            if result.returncode:
                raise RuntimeError("Restored cluster failed the backend/RLS integration suite")
            result = subprocess.run([sys.executable, "-m", "scripts.verify_runtime_workflow"], env=test_env)
            if result.returncode:
                raise RuntimeError("Restored cluster failed the mutating runtime workflow")
        finally:
            os.environ["PATH"] = old_path
        print(f"PASS isolated restore verification; evidence: {work}")
    finally:
        if started:
            command("pg_ctl", "-D", data, "-m", "fast", "-w", "stop")
        # Keep the archive/manifest and stopped cluster for review; no source cleanup.


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pg-bin", type=Path, required=True)
    try:
        run(parser.parse_args().pg_bin.resolve())
    except (RuntimeError, psycopg.Error) as exc:
        raise SystemExit(str(exc) if isinstance(exc, RuntimeError) else "PostgreSQL verification failed") from None

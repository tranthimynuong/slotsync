"""Apply backend/migrations/sql/*.sql to DATABASE_URL.

Usage:
    uv run python -m seed.apply_schema           # apply to empty database
    uv run python -m seed.apply_schema --reset   # drop schema slotsync CASCADE, then apply all migrations
"""

import argparse
from pathlib import Path

import psycopg

from app.core.config import get_settings


def main() -> None:
    parser = argparse.ArgumentParser(description="Apply SlotSync v5.1 PostgreSQL schema")
    parser.add_argument(
        "--reset",
        action="store_true",
        help="Drop existing slotsync schema CASCADE before applying migrations",
    )
    args = parser.parse_args()

    settings = get_settings()
    dsn = settings.maintenance_database_url.replace("postgresql+psycopg://", "postgresql://")
    sql_dir = Path(__file__).resolve().parents[1] / "migrations" / "sql"
    sql_files = sorted(sql_dir.glob("*.sql"))

    with psycopg.connect(dsn, autocommit=True) as conn:
        with conn.cursor() as cur:
            if args.reset:
                print("Dropping existing schema slotsync CASCADE...")
                cur.execute("DROP SCHEMA IF EXISTS slotsync CASCADE;")
            for sql_path in sql_files:
                print(f"Applying {sql_path.name}...")
                cur.execute(sql_path.read_text(encoding="utf-8"))
    print("Done! Schema slotsync is ready.")


if __name__ == "__main__":
    main()

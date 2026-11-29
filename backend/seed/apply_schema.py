"""Apply supabase/migrations/20261128000100_slotsync_v5.sql to DATABASE_URL.

Usage:
    uv run python -m seed.apply_schema           # apply to empty database
    uv run python -m seed.apply_schema --reset   # drop schema slotsync CASCADE, then apply v5.1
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
        help="Drop existing slotsync schema CASCADE before applying v5.1 migration",
    )
    args = parser.parse_args()

    settings = get_settings()
    dsn = settings.database_url.replace("postgresql+psycopg://", "postgresql://")
    sql_path = (
        Path(__file__).resolve().parents[2]
        / "supabase"
        / "migrations"
        / "20261128000100_slotsync_v5.sql"
    )
    sql = sql_path.read_text(encoding="utf-8")

    with psycopg.connect(dsn, autocommit=True) as conn:
        with conn.cursor() as cur:
            if args.reset:
                print("Dropping existing schema slotsync CASCADE...")
                cur.execute("DROP SCHEMA IF EXISTS slotsync CASCADE;")
            print(f"Applying {sql_path.name}...")
            cur.execute(sql)
    print("Done! Schema slotsync v5.1 is ready.")


if __name__ == "__main__":
    main()

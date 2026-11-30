"""Initial SlotSync v5.1 schema (RBAC 5-role + Scheduling + OT + Audit)

Revision ID: 0001_slotsync_v5
Revises:
Create Date: 2026-11-28 00:01:00
"""

from collections.abc import Sequence
from pathlib import Path

from alembic import op

revision: str = "0001_slotsync_v5"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    sql_path = (
        Path(__file__).resolve().parents[3]
        / "supabase"
        / "migrations"
        / "20261128000100_slotsync_v5.sql"
    )
    sql = sql_path.read_text(encoding="utf-8")
    # Strip outer BEGIN;/COMMIT; because Alembic manages its own transaction
    lines = [
        line
        for line in sql.splitlines()
        if line.strip().upper() not in {"BEGIN;", "COMMIT;"}
    ]
    op.execute("\n".join(lines))


def downgrade() -> None:
    op.execute("DROP SCHEMA IF EXISTS slotsync CASCADE;")

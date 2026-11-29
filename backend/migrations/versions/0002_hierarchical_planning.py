"""Add annual and monthly planning without changing historical schedules.

Revision ID: 0002_hierarchical_planning
Revises: 0001_slotsync_v5
"""

from pathlib import Path

from alembic import op

revision = "0002_hierarchical_planning"
down_revision = "0001_slotsync_v5"
branch_labels = None
depends_on = None


def upgrade() -> None:
    sql_path = Path(__file__).resolve().parents[3] / "supabase" / "migrations" / "20261128000200_hierarchical_planning.sql"
    op.execute(sql_path.read_text(encoding="utf-8"))


def downgrade() -> None:
    # Historical data can reference the new planning tables. A destructive
    # downgrade is intentionally unavailable; use a forward migration.
    raise RuntimeError("Hierarchical planning migration is forward only")

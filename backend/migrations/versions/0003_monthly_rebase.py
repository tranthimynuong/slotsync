"""Track manual monthly edits for safe annual-plan rebasing.

Revision ID: 0003_monthly_rebase
Revises: 0002_hierarchical_planning
"""

from pathlib import Path

from alembic import op

revision = "0003_monthly_rebase"
down_revision = "0002_hierarchical_planning"
branch_labels = None
depends_on = None


def upgrade() -> None:
    sql_path = Path(__file__).resolve().parents[3] / "supabase" / "migrations" / "20261129000100_monthly_rebase.sql"
    op.execute(sql_path.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise RuntimeError("Monthly rebase migration is forward only")

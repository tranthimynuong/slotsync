"""Bounded personal-change invalidation, manager notices and emergency incidents."""
from pathlib import Path

from alembic import op

revision = "0010_rls_personal_side_effects"
down_revision = "0009_runtime_rls"
branch_labels = None
depends_on = None


def upgrade():
    op.execute((Path(__file__).resolve().parents[1] / "sql" /
                "20261207000100_rls_personal_side_effects.sql").read_text(encoding="utf-8"))


def downgrade():
    raise RuntimeError("Personal RLS side effects are forward only")

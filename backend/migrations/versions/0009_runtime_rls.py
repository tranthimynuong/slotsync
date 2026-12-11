"""Non-owner API/worker roles and complete default-deny RLS policies."""
from pathlib import Path

from alembic import op

revision = "0009_runtime_rls"
down_revision = "0008_attendance_scope_and_lock"
branch_labels = None
depends_on = None


def upgrade():
    op.execute((Path(__file__).resolve().parents[1] / "sql" / "20261206000200_runtime_rls.sql").read_text(encoding="utf-8"))


def downgrade():
    raise RuntimeError("Runtime RLS is a forward-only security migration")

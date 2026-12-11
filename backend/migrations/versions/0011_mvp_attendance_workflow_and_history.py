"""MVP attendance workflow, effective-dated team history, post-lock adjustments, OT confirmation, and RLS guards."""
from pathlib import Path

from alembic import op

revision = "0011_mvp_attendance_workflow"
down_revision = "0010_rls_personal_side_effects"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        (Path(__file__).resolve().parents[1] / "sql" / "20261209000100_mvp_attendance_workflow_and_history.sql")
        .read_text(encoding="utf-8")
    )


def downgrade():
    raise RuntimeError("MVP attendance workflow migration is forward only")

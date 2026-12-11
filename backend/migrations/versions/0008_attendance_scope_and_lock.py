"""Scope attendance reads/confirmation and protect locked original timesheets."""
from pathlib import Path

from alembic import op

revision = "0008_attendance_scope_and_lock"
down_revision = "0007_attendance_demo_source"
branch_labels = None
depends_on = None


def upgrade():
    op.execute((Path(__file__).resolve().parents[1] / "sql" /
                "20261206000100_attendance_scope_and_lock.sql").read_text(encoding="utf-8"))


def downgrade():
    raise RuntimeError("Attendance scope and lock migration is forward only")

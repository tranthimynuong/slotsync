"""Allow explicitly labelled historical attendance simulation events.

Revision ID: 0007_attendance_demo_source
Revises: 0006_employee_compensation_read
"""

from pathlib import Path

from alembic import op

revision = "0007_attendance_demo_source"
down_revision = "0006_employee_compensation_read"
branch_labels = None
depends_on = None


def upgrade() -> None:
    sql_path = Path(__file__).resolve().parents[1] / "sql" / "20261204000300_attendance_demo_source.sql"
    op.execute(sql_path.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise RuntimeError("Attendance source migration is forward only")

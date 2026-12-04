"""Scoped employee compensation read for personal accrual.

Revision ID: 0006_employee_compensation_read
Revises: 0005_attendance_geofence
"""
from pathlib import Path
from alembic import op

revision = "0006_employee_compensation_read"
down_revision = "0005_attendance_geofence"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute((Path(__file__).resolve().parents[1] / "sql" / "20261204000200_employee_compensation_read.sql").read_text(encoding="utf-8"))


def downgrade() -> None:
    raise RuntimeError("Employee compensation read migration is forward only")

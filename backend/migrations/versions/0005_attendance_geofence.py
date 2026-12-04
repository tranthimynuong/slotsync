"""Employee attendance with HR-managed factory geofence.

Revision ID: 0005_attendance_geofence
Revises: 0004_v6_governance_payroll_rls
"""

from pathlib import Path

from alembic import op

revision = "0005_attendance_geofence"
down_revision = "0004_v6_governance_payroll_rls"
branch_labels = None
depends_on = None


def upgrade() -> None:
    sql_path = Path(__file__).resolve().parents[1] / "sql" / "20261204000100_attendance_geofence.sql"
    op.execute(sql_path.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise RuntimeError("Attendance geofence migration is forward only")

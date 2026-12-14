"""Persist the attendance confirmation role and recover it from the audit log."""
from pathlib import Path

from alembic import op

revision = "0012_attendance_confirm_role"
down_revision = "0011_mvp_attendance_workflow"
branch_labels = None
depends_on = None


def upgrade():
    migration = Path(__file__).resolve().parents[1] / "sql" / "20261211000100_attendance_confirmation_role.sql"
    op.execute(migration.read_text(encoding="utf-8"))


def downgrade():
    op.drop_column("attendance_entries", "confirmed_by_lead_role", schema="slotsync")

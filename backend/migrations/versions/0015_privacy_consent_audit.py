"""Add verifiable data privacy consent table with RLS (Law 91/2025/QH15 & Decree 356/2025/ND-CP)."""

from pathlib import Path

from alembic import op

revision = "0015_privacy_consent_audit"
down_revision = "0014_attendance_gps_antifraud"
branch_labels = None
depends_on = None


def upgrade() -> None:
    migration = Path(__file__).resolve().parents[1] / "sql" / "20261212000200_privacy_consent_audit.sql"
    op.execute(migration.read_text(encoding="utf-8"))


def downgrade() -> None:
    op.drop_table("data_privacy_consents", schema="slotsync")

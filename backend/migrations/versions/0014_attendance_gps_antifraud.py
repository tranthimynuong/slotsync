"""Add GPS edge tolerance, network allowlist, dynamic gate QR, and anti-fraud telemetry."""

from pathlib import Path

from alembic import op

revision = "0014_attendance_gps_antifraud"
down_revision = "0013_attendance_geofence_outline"
branch_labels = None
depends_on = None


def upgrade() -> None:
    migration = Path(__file__).resolve().parents[1] / "sql" / "20261212000100_attendance_gps_antifraud.sql"
    op.execute(migration.read_text(encoding="utf-8"))


def downgrade() -> None:
    op.execute("DROP FUNCTION IF EXISTS slotsync.count_other_employees_on_device(TEXT, UUID, TIMESTAMPTZ);")
    op.execute("DROP FUNCTION IF EXISTS slotsync.get_gate_verification_material(TEXT);")
    op.drop_column("attendance_events", "gate_id", schema="slotsync")
    op.drop_column("attendance_events", "coord_hash", schema="slotsync")
    op.drop_column("attendance_events", "device_hash", schema="slotsync")
    op.drop_column("attendance_events", "fraud_flags", schema="slotsync")
    op.drop_column("attendance_events", "risk_level", schema="slotsync")
    op.drop_column("attendance_events", "risk_score", schema="slotsync")
    op.drop_table("attendance_gates", schema="slotsync")
    op.drop_column("attendance_geofences", "qr_window_seconds", schema="slotsync")
    op.drop_column("attendance_geofences", "require_gate_qr", schema="slotsync")
    op.drop_column("attendance_geofences", "network_mode", schema="slotsync")
    op.drop_column("attendance_geofences", "allowed_cidrs", schema="slotsync")
    op.drop_column("attendance_geofences", "edge_tolerance_m", schema="slotsync")

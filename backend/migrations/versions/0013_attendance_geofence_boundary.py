"""Support mapped attendance boundaries while retaining existing circle configurations."""

from pathlib import Path

from alembic import op

revision = "0013_attendance_geofence_outline"
down_revision = "0012_attendance_confirm_role"
branch_labels = None
depends_on = None


def upgrade() -> None:
    migration = Path(__file__).resolve().parents[1] / "sql" / "20261211000200_attendance_geofence_boundary.sql"
    op.execute(migration.read_text(encoding="utf-8"))


def downgrade() -> None:
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM slotsync.attendance_geofences WHERE is_active AND boundary IS NOT NULL) THEN
                RAISE EXCEPTION 'Replace the active polygon with an explicitly configured circle before downgrading';
            END IF;
        END $$;
    """)
    op.drop_column("attendance_geofences", "boundary", schema="slotsync")

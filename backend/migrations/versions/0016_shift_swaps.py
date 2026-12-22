"""Add shift swap requests table, RLS policies, and mutation guards."""

from pathlib import Path

from alembic import op

revision = "0016_shift_swaps"
down_revision = "0015_privacy_consent_audit"
branch_labels = None
depends_on = None


def upgrade() -> None:
    migration = Path(__file__).resolve().parents[1] / "sql" / "20261220000100_shift_swaps.sql"
    op.execute(migration.read_text(encoding="utf-8"))


def downgrade() -> None:
    op.execute("""
        DROP POLICY IF EXISTS api_insert ON slotsync.publication_batches;
        CREATE POLICY api_insert ON slotsync.publication_batches
            FOR INSERT TO slotsync_api
            WITH CHECK (slotsync.current_app_role() = 'MANAGER');

        CREATE OR REPLACE FUNCTION slotsync.guard_version_runtime_fields() RETURNS TRIGGER
        LANGUAGE plpgsql SET search_path = pg_catalog, slotsync AS $$
        BEGIN
            IF current_user = 'slotsync_api' AND slotsync.current_app_role() IN ('HR', 'EMPLOYEE') THEN
                IF (to_jsonb(NEW) - ARRAY['readiness', 'updated_at']) IS DISTINCT FROM
                   (to_jsonb(OLD) - ARRAY['readiness', 'updated_at']) THEN
                    RAISE EXCEPTION 'Only readiness invalidation is allowed' USING ERRCODE = '42501';
                END IF;
            END IF;
            IF current_user = 'slotsync_api' AND NEW.status = 'PUBLISHED' AND slotsync.current_app_role() <> 'MANAGER' THEN
                RAISE EXCEPTION 'Only MANAGER can publish' USING ERRCODE = '42501';
            END IF;
            RETURN NEW;
        END $$;
    """)
    op.execute("DROP TRIGGER IF EXISTS shift_swap_mutation_guard ON slotsync.shift_swap_requests;")
    op.execute("DROP FUNCTION IF EXISTS slotsync.guard_shift_swap_mutation();")
    op.drop_table("shift_swap_requests", schema="slotsync")
    op.execute("DROP TYPE IF EXISTS slotsync.swap_status;")
    op.execute("DROP TYPE IF EXISTS slotsync.swap_mode;")

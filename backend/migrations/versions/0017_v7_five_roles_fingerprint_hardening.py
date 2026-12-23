"""Standardize 5 core roles, remove GPS/QR attendance, harden RLS/triggers/indexes for v7."""

from pathlib import Path

from alembic import op

revision = "0017_v7_five_roles_hardening"
down_revision = "0016_shift_swaps"
branch_labels = None
depends_on = None


def upgrade() -> None:
    migration = (
        Path(__file__).resolve().parents[1]
        / "sql"
        / "20261223000100_v7_five_roles_fingerprint_hardening.sql"
    )
    op.execute(migration.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise NotImplementedError(
        "Downgrade from 0017_v7_five_roles_fingerprint_hardening is intentionally unsupported "
        "because GPS/QR tables and SHIFT_LEAD role records are permanently retired in v7."
    )

"""Governance v6: SHIFT_LEAD role, plan publishing, attendance, payroll & RLS policies.

Revision ID: 0004_v6_governance_payroll_rls
Revises: 0003_monthly_rebase
"""

from pathlib import Path

from alembic import op

revision = "0004_v6_governance_payroll_rls"
down_revision = "0003_monthly_rebase"
branch_labels = None
depends_on = None


def upgrade() -> None:
    sql_path = Path(__file__).resolve().parents[1] / "sql" / "20261202000100_v6_governance_payroll_rls.sql"
    op.execute(sql_path.read_text(encoding="utf-8"))


def downgrade() -> None:
    raise RuntimeError("v6 governance/payroll/RLS migration is forward only")

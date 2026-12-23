from collections import defaultdict
from datetime import date
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.models.payroll import (
    CompensationTerm,
    EmploymentTerm,
    PayrollPeriod,
    PayrollPolicy,
    PayrollRun,
    Payslip,
    TimesheetLine,
)


class PayrollRepository:
    def __init__(self, db: Session) -> None:
        self.db = db

    def list_compensation_terms(
        self,
        *,
        employee_id: UUID | None = None,
        limit: int = 500,
        offset: int = 0,
    ) -> list[CompensationTerm]:
        stmt = select(CompensationTerm).order_by(CompensationTerm.effective_from.desc())
        if employee_id is not None:
            stmt = stmt.where(CompensationTerm.employee_id == employee_id)
        return list(self.db.scalars(stmt.limit(limit).offset(offset)).all())

    def batch_compensation_terms(
        self,
        employee_ids: set[UUID],
        month_start: date,
        month_end: date,
    ) -> dict[UUID, list[CompensationTerm]]:
        if not employee_ids:
            return {}
        rows = self.db.scalars(
            select(CompensationTerm)
            .where(
                CompensationTerm.employee_id.in_(employee_ids),
                CompensationTerm.effective_from <= month_end,
                CompensationTerm.effective_to.is_(None) | (CompensationTerm.effective_to >= month_start),
            )
            .order_by(CompensationTerm.employee_id.asc(), CompensationTerm.effective_from.asc())
        ).all()
        grouped: dict[UUID, list[CompensationTerm]] = defaultdict(list)
        for r in rows:
            grouped[r.employee_id].append(r)
        return grouped

    def batch_employment_terms(
        self,
        employee_ids: set[UUID],
        month_start: date,
        month_end: date,
    ) -> dict[UUID, EmploymentTerm]:
        if not employee_ids:
            return {}
        rows = self.db.scalars(
            select(EmploymentTerm)
            .where(
                EmploymentTerm.employee_id.in_(employee_ids),
                EmploymentTerm.effective_from <= month_end,
                EmploymentTerm.effective_to.is_(None) | (EmploymentTerm.effective_to >= month_start),
            )
            .order_by(EmploymentTerm.employee_id.asc(), EmploymentTerm.effective_from.desc())
        ).all()
        latest: dict[UUID, EmploymentTerm] = {}
        for r in rows:
            latest.setdefault(r.employee_id, r)
        return latest

    def list_policies(self, *, limit: int = 100, offset: int = 0) -> list[PayrollPolicy]:
        return list(
            self.db.scalars(
                select(PayrollPolicy)
                .order_by(PayrollPolicy.effective_from.desc())
                .limit(limit)
                .offset(offset)
            ).all()
        )

    def get_active_policy(self) -> PayrollPolicy | None:
        return self.db.scalar(
            select(PayrollPolicy)
            .where(PayrollPolicy.is_active.is_(True))
            .order_by(PayrollPolicy.effective_from.desc())
        )

    def list_periods(self, *, limit: int = 100, offset: int = 0) -> list[PayrollPeriod]:
        return list(
            self.db.scalars(
                select(PayrollPeriod)
                .order_by(PayrollPeriod.period_month.desc())
                .limit(limit)
                .offset(offset)
            ).all()
        )

    def get_period(self, period_id: UUID, *, for_update: bool = False) -> PayrollPeriod | None:
        if for_update:
            return self.db.scalar(
                select(PayrollPeriod).where(PayrollPeriod.id == period_id).with_for_update()
            )
        return self.db.get(PayrollPeriod, period_id)

    def get_period_by_month(self, period_month: date) -> PayrollPeriod | None:
        return self.db.scalar(select(PayrollPeriod).where(PayrollPeriod.period_month == period_month))

    def list_timesheet_lines(self, timesheet_period_id: UUID) -> list[TimesheetLine]:
        return list(
            self.db.scalars(
                select(TimesheetLine).where(TimesheetLine.period_id == timesheet_period_id)
            ).all()
        )

    def get_next_run_no(self, payroll_period_id: UUID) -> int:
        max_no = self.db.scalar(
            select(func.coalesce(func.max(PayrollRun.run_no), 0)).where(
                PayrollRun.payroll_period_id == payroll_period_id
            )
        )
        return int(max_no or 0) + 1

    def get_latest_final_run(self, payroll_period_id: UUID) -> PayrollRun | None:
        return self.db.scalar(
            select(PayrollRun)
            .where(
                PayrollRun.payroll_period_id == payroll_period_id,
                PayrollRun.status.in_(("FINALIZED", "PAID")),
            )
            .order_by(PayrollRun.run_no.desc())
        )

    def get_run(self, run_id: UUID, *, for_update: bool = False) -> PayrollRun | None:
        if for_update:
            return self.db.scalar(select(PayrollRun).where(PayrollRun.id == run_id).with_for_update())
        return self.db.get(PayrollRun, run_id)

    def list_runs(self, period_id: UUID, *, limit: int = 100, offset: int = 0) -> list[PayrollRun]:
        return list(
            self.db.scalars(
                select(PayrollRun)
                .where(PayrollRun.payroll_period_id == period_id)
                .order_by(PayrollRun.run_no.desc())
                .limit(limit)
                .offset(offset)
            ).all()
        )

    def list_payslips(
        self,
        *,
        run_id: UUID | None = None,
        employee_id: UUID | None = None,
        only_released: bool = False,
        limit: int = 500,
        offset: int = 0,
    ) -> list[Payslip]:
        stmt = (
            select(Payslip)
            .options(selectinload(Payslip.lines))
            .order_by(Payslip.created_at.desc())
        )
        if run_id is not None:
            stmt = stmt.where(Payslip.payroll_run_id == run_id)
        if employee_id is not None:
            stmt = stmt.where(Payslip.employee_id == employee_id)
        if only_released:
            stmt = stmt.where(Payslip.status.in_(("FINALIZED", "PAID")))
        return list(self.db.scalars(stmt.limit(limit).offset(offset)).all())

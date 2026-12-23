from datetime import date, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.hr import Employee
from app.models.payroll import (
    AttendanceAdjustment,
    AttendanceEntry,
    AttendanceEvent,
    EmploymentTerm,
    TimesheetLine,
    TimesheetPeriod,
    TimesheetPeriodHistory,
)


class AttendanceRepository:
    def __init__(self, db: Session) -> None:
        self.db = db

    def get_period(self, period_id: UUID, *, for_update: bool = False) -> TimesheetPeriod | None:
        if for_update:
            return self.db.scalar(
                select(TimesheetPeriod).where(TimesheetPeriod.id == period_id).with_for_update()
            )
        return self.db.get(TimesheetPeriod, period_id)

    def get_period_by_month(self, period_month: date, *, for_update: bool = False) -> TimesheetPeriod | None:
        stmt = select(TimesheetPeriod).where(TimesheetPeriod.period_month == period_month)
        if for_update:
            stmt = stmt.with_for_update()
        return self.db.scalar(stmt)

    def list_periods(self, *, limit: int = 100, offset: int = 0) -> list[TimesheetPeriod]:
        stmt = (
            select(TimesheetPeriod)
            .order_by(TimesheetPeriod.period_month.desc())
            .limit(limit)
            .offset(offset)
        )
        return list(self.db.scalars(stmt).all())

    def list_period_history(self, period_id: UUID, *, limit: int = 200, offset: int = 0) -> list[TimesheetPeriodHistory]:
        stmt = (
            select(TimesheetPeriodHistory)
            .where(TimesheetPeriodHistory.period_id == period_id)
            .order_by(TimesheetPeriodHistory.created_at.desc())
            .limit(limit)
            .offset(offset)
        )
        return list(self.db.scalars(stmt).all())

    def list_employment_terms(
        self,
        *,
        employee_id: UUID | None = None,
        limit: int = 500,
        offset: int = 0,
    ) -> list[EmploymentTerm]:
        stmt = select(EmploymentTerm).order_by(EmploymentTerm.effective_from.desc())
        if employee_id is not None:
            stmt = stmt.where(EmploymentTerm.employee_id == employee_id)
        return list(self.db.scalars(stmt.limit(limit).offset(offset)).all())

    def map_employees_by_code(self, emp_codes: set[str]) -> dict[str, Employee]:
        if not emp_codes:
            return {}
        upper_codes = {c.strip().upper() for c in emp_codes if c}
        rows = self.db.scalars(select(Employee).where(Employee.emp_code.in_(upper_codes))).all()
        return {e.emp_code.upper(): e for e in rows}

    def map_employees_by_id(self, emp_ids: set[UUID]) -> dict[UUID, Employee]:
        if not emp_ids:
            return {}
        rows = self.db.scalars(select(Employee).where(Employee.id.in_(emp_ids))).all()
        return {e.id: e for e in rows}

    def find_existing_external_event_pairs(
        self,
        employee_ids: set[UUID],
        external_ids: set[str],
    ) -> set[tuple[UUID, str]]:
        if not employee_ids or not external_ids:
            return set()
        rows = self.db.execute(
            select(AttendanceEvent.employee_id, AttendanceEvent.external_event_id).where(
                AttendanceEvent.employee_id.in_(employee_ids),
                AttendanceEvent.external_event_id.in_(external_ids),
            )
        ).all()
        return {(r[0], r[1]) for r in rows if r[1] is not None}

    def list_events_in_window(
        self,
        *,
        start_at: datetime | None = None,
        end_at: datetime | None = None,
        employee_id: UUID | None = None,
        limit: int = 1000,
        offset: int = 0,
    ) -> list[AttendanceEvent]:
        stmt = select(AttendanceEvent)
        if employee_id is not None:
            stmt = stmt.where(AttendanceEvent.employee_id == employee_id)
        if start_at is not None:
            stmt = stmt.where(AttendanceEvent.occurred_at >= start_at)
        if end_at is not None:
            stmt = stmt.where(AttendanceEvent.occurred_at < end_at)
        stmt = stmt.order_by(AttendanceEvent.occurred_at.desc()).limit(limit).offset(offset)
        return list(self.db.scalars(stmt).all())

    def get_entry(self, entry_id: UUID, *, for_update: bool = False) -> AttendanceEntry | None:
        if for_update:
            return self.db.scalar(
                select(AttendanceEntry).where(AttendanceEntry.id == entry_id).with_for_update()
            )
        return self.db.get(AttendanceEntry, entry_id)

    def list_entries(self, period_id: UUID, *, limit: int = 2000, offset: int = 0) -> list[AttendanceEntry]:
        stmt = (
            select(AttendanceEntry)
            .where(AttendanceEntry.period_id == period_id)
            .order_by(AttendanceEntry.work_date.desc(), AttendanceEntry.employee_id.asc())
            .limit(limit)
            .offset(offset)
        )
        return list(self.db.scalars(stmt).all())

    def list_lines(self, period_id: UUID, *, limit: int = 500, offset: int = 0) -> list[TimesheetLine]:
        stmt = (
            select(TimesheetLine)
            .where(TimesheetLine.period_id == period_id)
            .limit(limit)
            .offset(offset)
        )
        return list(self.db.scalars(stmt).all())

    def get_adjustment(self, adjustment_id: UUID, *, for_update: bool = False) -> AttendanceAdjustment | None:
        if for_update:
            return self.db.scalar(
                select(AttendanceAdjustment).where(AttendanceAdjustment.id == adjustment_id).with_for_update()
            )
        return self.db.get(AttendanceAdjustment, adjustment_id)

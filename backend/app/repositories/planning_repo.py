from datetime import date
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.planning import (
    AnnualOperatingPlan,
    AnnualPlanRule,
    AnnualStaffingRule,
    Module,
    MonthlyPlanDay,
    MonthlyStaffingRequirement,
    MonthlyWorkforcePlan,
    OvertimeRegistration,
)
from app.models.shifts import RotationConfig


class PlanningRepository:
    def __init__(self, db: Session) -> None:
        self.db = db

    def list_modules(self, *, active_only: bool = True) -> list[Module]:
        stmt = select(Module).order_by(Module.code.asc())
        if active_only:
            stmt = stmt.where(Module.is_active.is_(True))
        return list(self.db.scalars(stmt).all())

    def get_module(self, module_id: UUID) -> Module | None:
        return self.db.get(Module, module_id)

    def map_module_names(self, module_ids: set[UUID]) -> dict[UUID, str]:
        if not module_ids:
            return {}
        rows = self.db.scalars(select(Module).where(Module.id.in_(module_ids))).all()
        return {m.id: m.name for m in rows}

    def list_rotations(self) -> list[RotationConfig]:
        return list(
            self.db.scalars(
                select(RotationConfig)
                .where(RotationConfig.is_active.is_(True))
                .order_by(RotationConfig.code.asc())
            ).all()
        )

    def get_annual_plan(self, plan_id: UUID, *, for_update: bool = False) -> AnnualOperatingPlan | None:
        if for_update:
            return self.db.scalar(
                select(AnnualOperatingPlan).where(AnnualOperatingPlan.id == plan_id).with_for_update()
            )
        return self.db.get(AnnualOperatingPlan, plan_id)

    def list_annual_plans(
        self,
        *,
        year: int | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[AnnualOperatingPlan]:
        stmt = select(AnnualOperatingPlan).order_by(
            AnnualOperatingPlan.plan_year.desc(), AnnualOperatingPlan.created_at.desc()
        )
        if year is not None:
            stmt = stmt.where(AnnualOperatingPlan.plan_year == year)
        return list(self.db.scalars(stmt.limit(limit).offset(offset)).all())

    def list_annual_rules(self, plan_id: UUID) -> list[AnnualPlanRule]:
        return list(
            self.db.scalars(
                select(AnnualPlanRule)
                .where(AnnualPlanRule.plan_id == plan_id)
                .order_by(AnnualPlanRule.priority.desc(), AnnualPlanRule.start_date.asc())
            ).all()
        )

    def list_annual_staffing_rules(self, plan_id: UUID) -> list[AnnualStaffingRule]:
        return list(
            self.db.scalars(
                select(AnnualStaffingRule)
                .where(AnnualStaffingRule.plan_id == plan_id)
                .order_by(AnnualStaffingRule.start_date.asc())
            ).all()
        )

    def get_monthly_plan(self, plan_id: UUID, *, for_update: bool = False) -> MonthlyWorkforcePlan | None:
        if for_update:
            return self.db.scalar(
                select(MonthlyWorkforcePlan).where(MonthlyWorkforcePlan.id == plan_id).with_for_update()
            )
        return self.db.get(MonthlyWorkforcePlan, plan_id)

    def list_monthly_plans(
        self,
        *,
        month_start: date | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[MonthlyWorkforcePlan]:
        stmt = select(MonthlyWorkforcePlan).order_by(MonthlyWorkforcePlan.month_start.desc())
        if month_start is not None:
            stmt = stmt.where(MonthlyWorkforcePlan.month_start == month_start)
        return list(self.db.scalars(stmt.limit(limit).offset(offset)).all())

    def list_monthly_days(self, plan_id: UUID) -> list[MonthlyPlanDay]:
        return list(
            self.db.scalars(
                select(MonthlyPlanDay)
                .where(MonthlyPlanDay.plan_id == plan_id)
                .order_by(MonthlyPlanDay.work_date.asc())
            ).all()
        )

    def list_monthly_requirements(self, plan_id: UUID) -> list[MonthlyStaffingRequirement]:
        return list(
            self.db.scalars(
                select(MonthlyStaffingRequirement)
                .where(MonthlyStaffingRequirement.plan_id == plan_id)
                .order_by(MonthlyStaffingRequirement.work_date.asc())
            ).all()
        )

    def get_overtime_registration(
        self,
        registration_id: UUID,
        *,
        for_update: bool = False,
    ) -> OvertimeRegistration | None:
        if for_update:
            return self.db.scalar(
                select(OvertimeRegistration)
                .where(OvertimeRegistration.id == registration_id)
                .with_for_update()
            )
        return self.db.get(OvertimeRegistration, registration_id)

    def list_overtime_registrations(
        self,
        *,
        week_start: date | None = None,
        employee_id: UUID | None = None,
        limit: int = 500,
        offset: int = 0,
    ) -> list[OvertimeRegistration]:
        stmt = select(OvertimeRegistration).order_by(OvertimeRegistration.created_at.desc())
        if week_start is not None:
            stmt = stmt.where(OvertimeRegistration.week_start == week_start)
        if employee_id is not None:
            stmt = stmt.where(OvertimeRegistration.employee_id == employee_id)
        return list(self.db.scalars(stmt.limit(limit).offset(offset)).all())

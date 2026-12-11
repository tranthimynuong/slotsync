from datetime import date
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import maintenance_session_factory
from app.models.enums import UserRole
from app.models.hr import Position
from app.models.identity import User
from app.models.shifts import ShiftTemplate
from app.schemas.planning import (
    AnnualPlanCreate,
    AnnualRuleCreate,
    AnnualStaffingRuleCreate,
    GenerateWeekFromMonthly,
    MonthlyPlanCreate,
    MonthlyRebaseRequest,
    PlanPublishRequest,
)
from app.viewmodels.planning_vm import PlanningViewModel
from app.viewmodels.schedule_vm import ScheduleViewModel

engine = maintenance_session_factory().kw["bind"]


def test_annual_monthly_weekly_inheritance_and_stale_fingerprint() -> None:
    """Exercise real PostgreSQL constraints and roll every test row back."""
    with engine.connect() as connection:
        outer = connection.begin()
        try:
            with Session(bind=connection, join_transaction_mode="create_savepoint", expire_on_commit=False) as db:
                manager = db.scalar(select(User).where(User.role == UserRole.MANAGER))
                template = db.scalar(select(ShiftTemplate).where(ShiftTemplate.is_active.is_(True)))
                position = db.scalar(select(Position).where(Position.is_active.is_(True)))
                if not manager or not template or not position:
                    pytest.skip("Baseline manager, shift template and position are required")

                vm = PlanningViewModel(db)
                module = vm.create_module(type("ModulePayload", (), {"code": f"TEST_{uuid4().hex[:12]}", "name": "Integration test module"})())
                annual = vm.create_annual(manager, AnnualPlanCreate(plan_year=2030, module_id=module.id, working_weekdays={1, 2, 3, 4, 5}))
                vm.add_staffing_rule(annual.id, AnnualStaffingRuleCreate(
                    start_date=date(2030, 1, 1), end_date=date(2030, 12, 31),
                    shift_template_id=template.id, position_id=position.id, required_count=1,
                ))
                vm.publish_annual(manager, annual.id, PlanPublishRequest(revision=annual.revision))
                monthly = vm.create_monthly(manager, MonthlyPlanCreate(annual_plan_id=annual.id, month_start=date(2030, 1, 1)))
                assert monthly.source_annual_revision == annual.revision
                assert len(vm.monthly_days(manager, monthly.id)) == 31
                assert vm.monthly_requirements(manager, monthly.id)
                # Edit while DRAFT, then publish before generating weekly shifts.
                requirement = vm.monthly_requirements(manager, monthly.id)[0]
                from app.schemas.planning import MonthlyRequirementPatch
                vm.patch_monthly_requirement(manager, monthly.id, requirement.id, MonthlyRequirementPatch(revision=monthly.revision, required_count=2))
                vm.publish_monthly(manager, monthly.id, PlanPublishRequest(revision=monthly.revision))

                week = date(2030, 1, 7)
                result = vm.generate_week_from_monthly(manager, GenerateWeekFromMonthly(annual_plan_id=annual.id, week_start=week))
                assert result["shift_count"] == 5
                snapshot, _, fingerprint_before = ScheduleViewModel(db).build_snapshot(week)
                assert len(snapshot.shifts) == 5
                assert snapshot.source_plan_revisions

                vm.add_rule(annual.id, AnnualRuleCreate(
                    start_date=date(2030, 1, 8), end_date=date(2030, 1, 8),
                    kind="HOLIDAY", is_working=False,
                ))
                rebased = vm.rebase_monthly(manager, monthly.id, MonthlyRebaseRequest(revision=monthly.revision))
                assert rebased.source_annual_revision == annual.revision
                _, _, fingerprint_after = ScheduleViewModel(db).build_snapshot(week)
                assert fingerprint_after != fingerprint_before
                assert next(d for d in vm.monthly_days(manager, monthly.id) if d.work_date == date(2030, 1, 8)).is_working is False
                assert db.get(type(requirement), requirement.id).required_count == 2
        finally:
            outer.rollback()

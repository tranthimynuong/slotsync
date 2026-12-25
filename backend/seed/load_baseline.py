"""Seed baseline accounts, employees, and optionally 2026 weekly schedules.

Usage:
    uv run python -m seed.load_baseline
    uv run python -m seed.load_baseline --year-2027
    uv run python -m seed.load_baseline --year-2026
    uv run python -m seed.load_baseline --attendance-demo-month 2026-11
"""

import argparse
from datetime import date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import select, text

from app.core.database import maintenance_session_factory
from app.core.deps import RequestMeta
from app.core.security import hash_password
from app.core.time import VN_TZ
from app.models.enums import (
    EmployeeStatus,
    OptimizationStatus,
    ScheduleReadiness,
    ScheduleStatus,
    UserRole,
)
from app.models.hr import Capability, Employee, EmployeeCapability, Position, Team
from app.models.identity import User
from app.models.payroll import AttendanceEvent, CompensationTerm, EmploymentTerm, TimesheetPeriod
from app.models.planning import AnnualOperatingPlan, EmployeeModule, Module, MonthlyWorkforcePlan
from app.models.scheduling import Assignment, ScheduleVersion
from app.schemas.attendance import TimesheetPeriodCreate
from app.schemas.hr import WorkPlanGenerateRequest
from app.schemas.planning import (
    AnnualPlanCreate,
    AnnualRuleCreate,
    AnnualStaffingRuleCreate,
    GenerateWeekFromMonthly,
    MonthlyPlanCreate,
    PlanPublishRequest,
    PlanSubmitReviewRequest,
)
from app.schemas.scheduling import OptimizationRunCreate, SchedulePublishRequest
from app.schemas.shifts import GenerateWeekShiftsRequest
from app.viewmodels.attendance_vm import AttendanceViewModel
from app.viewmodels.hr_vm import HRViewModel
from app.viewmodels.planning_vm import PlanningViewModel
from app.viewmodels.schedule_vm import ScheduleViewModel
from app.viewmodels.shift_vm import ShiftViewModel

DEMO_PASSWORD = "SlotSync@2027"
BASELINE_WEEK = date(2027, 1, 4)

DEMO_USERS = [
    ("admin@slotsync.vn", "ADMIN", UserRole.ADMIN),
    ("manager@slotsync.vn", "MANAGER", UserRole.MANAGER),
    ("shift_lead@slotsync.vn", "SHIFT_LEAD", UserRole.SHIFT_LEAD),
    ("team_lead@slotsync.vn", "TEAM_LEAD", UserRole.TEAM_LEAD),
    ("hr@slotsync.vn", "HR", UserRole.HR),
    ("employee@slotsync.vn", "EMPLOYEE", UserRole.EMPLOYEE),
]

# Section 4.1: 30 employees (22 Operators, 8 Maintenance, 4 multi-skill)
TEAM_COMPOSITION = [
    ("TEAM_A", 6, 2),
    ("TEAM_B", 6, 2),
    ("TEAM_C", 5, 2),
    ("TEAM_D", 5, 2),
]


def main(*, year_2026: bool = False, year_2027: bool = False) -> None:
    meta = RequestMeta(request_id="seed-baseline", ip_address=None, user_agent="seed", idempotency_key=None)
    with maintenance_session_factory()() as db:
        if year_2026 or year_2027:
            migration = db.scalar(text("SELECT version_num FROM public.alembic_version LIMIT 1"))
            if not migration or migration[:4] < "0010":
                raise RuntimeError("Apply the latest Alembic migration before seeding annual schedules and attendance.")
        if year_2026:
            demo_codes = {f"NV{index:03d}" for index in range(1, 31)}
            other_active = db.scalar(select(Employee.emp_code).where(
                Employee.status == EmployeeStatus.ACTIVE,
                Employee.emp_code.notin_(demo_codes),
            ).limit(1))
            if other_active:
                raise RuntimeError("Active employees outside the 30-person demo exist; do not run the full-year simulator on this database.")
            unresolved = db.scalar(select(ScheduleVersion).where(
                ScheduleVersion.week_start >= date(2025, 12, 29),
                ScheduleVersion.week_start <= date(2026, 12, 28),
                ScheduleVersion.status != ScheduleStatus.PUBLISHED,
                ~ScheduleVersion.week_start.in_(select(ScheduleVersion.week_start).where(
                    ScheduleVersion.status == ScheduleStatus.PUBLISHED,
                )),
            ).limit(1))
            if unresolved:
                raise RuntimeError(f"Unresolved draft for week {unresolved.week_start}; review it before loading the year.")
            existing_annuals = list(db.scalars(select(AnnualOperatingPlan).where(
                AnnualOperatingPlan.plan_year.in_((2025, 2026, 2027)),
                AnnualOperatingPlan.module_id.is_not(None),
                AnnualOperatingPlan.team_id.is_(None),
                AnnualOperatingPlan.status != "ARCHIVED",
            )))
            for annual_plan in existing_annuals:
                if annual_plan.status != "ACTIVE":
                    raise RuntimeError(f"Existing annual plan {annual_plan.plan_year}/{annual_plan.module_id} needs review.")
                existing_months = list(db.scalars(select(MonthlyWorkforcePlan).where(
                    MonthlyWorkforcePlan.annual_plan_id == annual_plan.id,
                )))
                for monthly_plan in existing_months:
                    if monthly_plan.status != "ACTIVE" or monthly_plan.source_annual_revision != annual_plan.revision:
                        raise RuntimeError(f"Existing monthly plan {monthly_plan.month_start} needs review or rebase.")
        # 1. Seed six RBAC demo accounts without rewriting existing identities.
        users_by_email: dict[str, User] = {}
        for email, username, role in DEMO_USERS:
            user = db.scalar(select(User).where(User.email == email))
            if user is None:
                user = User(
                    email=email,
                    username=username,
                    password_hash=hash_password(DEMO_PASSWORD),
                    role=role,
                    is_active=True,
                )
                db.add(user)
                db.flush()
            elif user.role != role:
                raise RuntimeError(f"Existing demo account {email} has a different role; review it before seeding.")
            users_by_email[email] = user

        # Assign Team Lead A to TEAM_A and Shift Lead to active modules
        teams_by_code = {t.code: t for t in db.scalars(select(Team)).all()}
        teams_by_code["TEAM_A"].lead_user_id = users_by_email["team_lead@slotsync.vn"].id

        shift_lead_user = users_by_email["shift_lead@slotsync.vn"]
        default_modules_spec = [
            ("MOD_FAB", "Phân xưởng Sản xuất Chính"),
            ("MOD_TEST", "Phân xưởng Kiểm định & Đóng gói"),
        ]
        active_modules = list(db.scalars(select(Module).where(Module.is_active.is_(True)).order_by(Module.code)).all())
        if len(active_modules) < 2:
            existing_codes = {m.code for m in active_modules}
            for m_code, m_name in default_modules_spec:
                if m_code not in existing_codes and len(active_modules) < 2:
                    m = Module(
                        code=m_code,
                        name=m_name,
                        is_active=True,
                        shift_lead_user_id=shift_lead_user.id,
                    )
                    db.add(m)
                    db.flush()
                    active_modules.append(m)
        for mod in active_modules:
            if mod.shift_lead_user_id is None:
                mod.shift_lead_user_id = shift_lead_user.id

        caps_by_code = {c.code: c for c in db.scalars(select(Capability)).all()}
        valid_from = datetime(2026, 1, 1, 0, 0, tzinfo=VN_TZ)
        valid_to = datetime(2028, 12, 31, 23, 59, tzinfo=VN_TZ)

        # 2. Seed 30 employees
        emp_counter = 1
        khoa_linked = False
        for team_code, op_count, maint_count in TEAM_COMPOSITION:
            team = teams_by_code[team_code]
            for i in range(op_count):
                emp_code = f"NV{emp_counter:03d}"
                existing = db.scalar(select(Employee).where(Employee.emp_code == emp_code))
                if existing is not None and team_code == "TEAM_A" and i == 0:
                    demo_user = users_by_email["employee@slotsync.vn"]
                    linked = db.scalar(select(Employee.id).where(Employee.user_id == demo_user.id))
                    if existing.user_id is None and linked is None:
                        existing.user_id = demo_user.id
                    elif existing.user_id != demo_user.id and linked != existing.id:
                        raise RuntimeError("NV001 is linked to another account; review the employee demo mapping.")
                if existing is None:
                    link_user_id = None
                    full_name = f"Nhân viên Vận hành {emp_counter:02d} ({team_code})"
                    if not khoa_linked and team_code == "TEAM_A" and i == 0:
                        link_user_id = users_by_email["employee@slotsync.vn"].id
                        full_name = "EMPLOYEE"
                        khoa_linked = True
                    emp = Employee(
                        user_id=link_user_id,
                        emp_code=emp_code,
                        full_name=full_name,
                        team_id=team.id,
                        status=EmployeeStatus.ACTIVE,
                        effective_from=valid_from,
                    )
                    db.add(emp)
                    db.flush()
                    for cap_code in ("OP_MACHINE", "CERT_OP"):
                        db.add(
                            EmployeeCapability(
                                employee_id=emp.id,
                                capability_id=caps_by_code[cap_code].id,
                                valid_from=valid_from,
                                valid_to=valid_to,
                            )
                        )
                emp_counter += 1

            for j in range(maint_count):
                emp_code = f"NV{emp_counter:03d}"
                existing = db.scalar(select(Employee).where(Employee.emp_code == emp_code))
                if existing is None:
                    is_multi_skill = j == 0  # 1 multi-skill maintenance tech per team (4 total)
                    emp = Employee(
                        emp_code=emp_code,
                        full_name=f"Kỹ thuật Bảo trì {emp_counter:02d} ({team_code})",
                        team_id=team.id,
                        status=EmployeeStatus.ACTIVE,
                        effective_from=valid_from,
                    )
                    db.add(emp)
                    db.flush()
                    cap_codes = ["MAINT_TECH", "CERT_OP"]
                    if is_multi_skill:
                        cap_codes.append("OP_MACHINE")
                    for cap_code in cap_codes:
                        db.add(
                            EmployeeCapability(
                                employee_id=emp.id,
                                capability_id=caps_by_code[cap_code].id,
                                valid_from=valid_from,
                                valid_to=valid_to,
                            )
                        )
                emp_counter += 1

        db.commit()

        # 2b. Seed baseline EmploymentTerm & CompensationTerm for active employees (idempotent)
        hr_user = users_by_email["hr@slotsync.vn"]
        demo_codes = {f"NV{index:03d}" for index in range(1, 31)}
        all_emps = list(db.scalars(select(Employee).where(
            Employee.status == EmployeeStatus.ACTIVE,
            Employee.emp_code.in_(demo_codes),
        ).order_by(Employee.emp_code)).all())
        if len(all_emps) != 30:
            raise RuntimeError("The 30 demo employees are incomplete; review baseline employee records.")
        for idx, emp in enumerate(all_emps):
            for mod in active_modules:
                has_mod = db.scalar(
                    select(EmployeeModule.employee_id).where(
                        EmployeeModule.employee_id == emp.id,
                        EmployeeModule.module_id == mod.id,
                    ).limit(1)
                )
                if not has_mod:
                    db.add(
                        EmployeeModule(
                            employee_id=emp.id,
                            module_id=mod.id,
                            valid_from=date(2025, 12, 1),
                        )
                    )
            has_emp_term = db.scalar(select(EmploymentTerm.id).where(EmploymentTerm.employee_id == emp.id))
            if not has_emp_term:
                db.add(
                    EmploymentTerm(
                        employee_id=emp.id,
                        contract_type="INDEFINITE",
                        effective_from=date(2026, 1, 1),
                        standard_daily_minutes=480,
                        shift_break_minutes=60,
                        max_regular_shift_minutes=660,
                        weekly_rest_weekday=7,
                        is_paid_break=False,
                        dependents_count=1 if idx % 3 == 0 else 0,
                        created_by=hr_user.id,
                    )
                )
            has_comp_term = db.scalar(select(CompensationTerm.id).where(CompensationTerm.employee_id == emp.id))
            if not has_comp_term:
                is_maint = emp.emp_code in {"NV007", "NV008", "NV015", "NV016", "NV022", "NV023", "NV029", "NV030"}
                base_salary = Decimal("22000000") if is_maint else Decimal("18000000")
                db.add(
                    CompensationTerm(
                        employee_id=emp.id,
                        effective_from=date(2026, 1, 1),
                        base_monthly_salary=base_salary,
                        insurance_salary_base=base_salary,
                        shift_allowance=Decimal("1000000"),
                        meal_allowance=Decimal("730000"),
                        transport_allowance=Decimal("500000"),
                        created_by=hr_user.id,
                    )
                )
        db.commit()

        # 3. Generate baseline week shifts & 42-day work plans for 2027-01-04
        shift_vm = ShiftViewModel(db)
        if not shift_vm.list_shifts_for_week(BASELINE_WEEK):
            shift_vm.generate_week_shifts(
                users_by_email["manager@slotsync.vn"],
                GenerateWeekShiftsRequest(week_start=BASELINE_WEEK),
                meta,
            )

        hr_vm = HRViewModel(db)
        if not hr_vm.list_work_plans(users_by_email["hr@slotsync.vn"], week_start=BASELINE_WEEK):
            hr_vm.generate_work_plans_from_cycle(
                users_by_email["hr@slotsync.vn"],
                WorkPlanGenerateRequest(week_start=BASELINE_WEEK, overwrite=True),
                meta,
            )

        if year_2027 or year_2026:
            planning_vm = PlanningViewModel(db)
            modules_2027 = list(db.scalars(select(Module).where(Module.is_active.is_(True)).order_by(Module.code)))
            if not modules_2027:
                raise RuntimeError("No active modules are available for the 2027 annual plan.")
            rotation_2027 = hr_vm.hr_repo.get_rotation_config("CYCLE_42D_4TEAMS")
            positions_2027 = {p.code: p for p in db.scalars(select(Position))}
            templates_2027 = shift_vm.list_templates()
            for module_2027 in modules_2027:
                annual_2027 = db.scalar(select(AnnualOperatingPlan).where(
                    AnnualOperatingPlan.plan_year == 2027,
                    AnnualOperatingPlan.module_id == module_2027.id,
                    AnnualOperatingPlan.team_id.is_(None),
                    AnnualOperatingPlan.status != "ARCHIVED",
                ))
                if annual_2027 is None:
                    annual_2027 = planning_vm.create_annual(
                        users_by_email["manager@slotsync.vn"],
                        AnnualPlanCreate(plan_year=2027, module_id=module_2027.id,
                                         working_weekdays=set(range(1, 8))),
                    )
                    planning_vm.add_rule(annual_2027.id, AnnualRuleCreate(
                        start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
                        kind="PATTERN", rotation_config_id=rotation_2027.id,
                        note="Chu kỳ vận hành bốn tổ, 42 ngày",
                    ))
                    for template in templates_2027:
                        for position_code, required in (("OPERATOR", 2), ("MAINTENANCE", 1)):
                            planning_vm.add_staffing_rule(annual_2027.id, AnnualStaffingRuleCreate(
                                start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
                                shift_template_id=template.id,
                                position_id=positions_2027[position_code].id,
                                required_count=required,
                            ))
                    annual_2027 = planning_vm.submit_annual_review(
                        shift_lead_user, annual_2027.id,
                        PlanSubmitReviewRequest(revision=annual_2027.revision),
                    )
                    annual_2027 = planning_vm.publish_annual(
                        users_by_email["manager@slotsync.vn"], annual_2027.id,
                        PlanPublishRequest(revision=annual_2027.revision),
                    )
                if annual_2027.status != "ACTIVE":
                    raise RuntimeError(f"Review the existing 2027 annual plan for {module_2027.code} first.")
                january = date(2027, 1, 1)
                monthly_2027 = db.scalar(select(MonthlyWorkforcePlan).where(
                    MonthlyWorkforcePlan.annual_plan_id == annual_2027.id,
                    MonthlyWorkforcePlan.month_start == january,
                ))
                if monthly_2027 is None:
                    monthly_2027 = planning_vm.create_monthly(
                        shift_lead_user,
                        MonthlyPlanCreate(annual_plan_id=annual_2027.id, month_start=january),
                    )
                    monthly_2027 = planning_vm.submit_monthly_review(
                        shift_lead_user, monthly_2027.id,
                        PlanSubmitReviewRequest(revision=monthly_2027.revision),
                    )
                    monthly_2027 = planning_vm.publish_monthly(
                        users_by_email["manager@slotsync.vn"], monthly_2027.id,
                        PlanPublishRequest(revision=monthly_2027.revision),
                    )
                if monthly_2027.status != "ACTIVE":
                    raise RuntimeError(f"Review the existing January 2027 plan for {module_2027.code} first.")
            print(f"2027 annual plans and January monthly plans ready for {len(modules_2027)} modules.")

        if year_2026:
            planning_vm = PlanningViewModel(db)
            modules = list(db.scalars(select(Module).where(Module.is_active.is_(True)).order_by(Module.code)))
            if len(modules) != 2:
                raise RuntimeError("The 2026 demo expects the two active production lines; review staffing first.")
            rotation = hr_vm.hr_repo.get_rotation_config("CYCLE_42D_4TEAMS")
            positions = {p.code: p for p in db.scalars(select(Position))}
            templates = {t.code: t for t in shift_vm.list_templates()}
            annuals = []
            for module in modules:
                # The first 2026 calendar week starts in December 2025.
                # Publish the boundary month so all seven days inherit a real plan.
                previous = db.scalar(select(AnnualOperatingPlan).where(
                    AnnualOperatingPlan.plan_year == 2025,
                    AnnualOperatingPlan.module_id == module.id,
                    AnnualOperatingPlan.team_id.is_(None),
                    AnnualOperatingPlan.status != "ARCHIVED",
                ))
                if previous is None:
                    previous = planning_vm.create_annual(
                        users_by_email["manager@slotsync.vn"],
                        AnnualPlanCreate(plan_year=2025, module_id=module.id,
                                         working_weekdays=set(range(1, 8))),
                    )
                    planning_vm.add_rule(previous.id, AnnualRuleCreate(
                        start_date=date(2025, 12, 29), end_date=date(2025, 12, 31),
                        kind="HOLIDAY", is_working=False,
                        note="Boundary days outside the 2026 simulation",
                    ))
                    for template in templates.values():
                        for code, count in (("OPERATOR", 2), ("MAINTENANCE", 1)):
                            planning_vm.add_staffing_rule(previous.id, AnnualStaffingRuleCreate(
                                start_date=date(2025, 12, 1), end_date=date(2025, 12, 31),
                                shift_template_id=template.id, position_id=positions[code].id,
                                required_count=count,
                            ))
                    previous = planning_vm.submit_annual_review(
                        shift_lead_user, previous.id, PlanSubmitReviewRequest(revision=previous.revision),
                    )
                    previous = planning_vm.publish_annual(
                        users_by_email["manager@slotsync.vn"], previous.id,
                        PlanPublishRequest(revision=previous.revision),
                    )
                if previous.status != "ACTIVE":
                    raise RuntimeError(f"December 2025 boundary plan for {module.code} must be ACTIVE.")
                december = date(2025, 12, 1)
                previous_month = db.scalar(select(MonthlyWorkforcePlan).where(
                    MonthlyWorkforcePlan.annual_plan_id == previous.id,
                    MonthlyWorkforcePlan.month_start == december,
                ))
                if previous_month is None:
                    previous_month = planning_vm.create_monthly(
                        shift_lead_user,
                        MonthlyPlanCreate(annual_plan_id=previous.id, month_start=december),
                    )
                    previous_month = planning_vm.submit_monthly_review(
                        shift_lead_user, previous_month.id,
                        PlanSubmitReviewRequest(revision=previous_month.revision),
                    )
                    previous_month = planning_vm.publish_monthly(
                        users_by_email["manager@slotsync.vn"], previous_month.id,
                        PlanPublishRequest(revision=previous_month.revision),
                    )
                if previous_month.status != "ACTIVE":
                    raise RuntimeError(f"December 2025 boundary month for {module.code} must be ACTIVE.")
                annual = db.scalar(select(AnnualOperatingPlan).where(
                    AnnualOperatingPlan.plan_year == 2026, AnnualOperatingPlan.module_id == module.id,
                    AnnualOperatingPlan.team_id.is_(None), AnnualOperatingPlan.status != "ARCHIVED",
                ))
                if annual is None:
                    annual = planning_vm.create_annual(
                        users_by_email["manager@slotsync.vn"],
                        AnnualPlanCreate(plan_year=2026, module_id=module.id, working_weekdays=set(range(1, 8))),
                    )
                    planning_vm.add_rule(annual.id, AnnualRuleCreate(
                        start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
                        kind="PATTERN", rotation_config_id=rotation.id, note="Chu kỳ bốn tổ 42 ngày",
                    ))
                    for template in templates.values():
                        for code, count in (("OPERATOR", 2), ("MAINTENANCE", 1)):
                            planning_vm.add_staffing_rule(annual.id, AnnualStaffingRuleCreate(
                                start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
                                shift_template_id=template.id, position_id=positions[code].id,
                                required_count=count,
                            ))
                    annual = planning_vm.submit_annual_review(
                        shift_lead_user, annual.id, PlanSubmitReviewRequest(revision=annual.revision),
                    )
                    annual = planning_vm.publish_annual(
                        users_by_email["manager@slotsync.vn"], annual.id,
                        PlanPublishRequest(revision=annual.revision),
                    )
                if annual.status != "ACTIVE":
                    raise RuntimeError(f"Annual plan for {module.code} must be ACTIVE.")
                annuals.append(annual)
                for emp in all_emps:
                    membership = db.scalar(select(EmployeeModule).where(
                        EmployeeModule.employee_id == emp.id, EmployeeModule.module_id == module.id,
                        EmployeeModule.valid_from <= date(2026, 1, 1),
                        (EmployeeModule.valid_to.is_(None) | (EmployeeModule.valid_to >= date(2026, 12, 31))),
                    ))
                    if membership is None:
                        db.add(EmployeeModule(employee_id=emp.id, module_id=module.id, valid_from=date(2026, 1, 1)))
                db.commit()
                for month in range(1, 13):
                    month_start = date(2026, month, 1)
                    monthly = db.scalar(select(MonthlyWorkforcePlan).where(
                        MonthlyWorkforcePlan.annual_plan_id == annual.id,
                        MonthlyWorkforcePlan.month_start == month_start,
                    ))
                    if monthly is None:
                        monthly = planning_vm.create_monthly(
                            shift_lead_user, MonthlyPlanCreate(annual_plan_id=annual.id, month_start=month_start),
                        )
                        monthly = planning_vm.submit_monthly_review(
                            shift_lead_user, monthly.id, PlanSubmitReviewRequest(revision=monthly.revision),
                        )
                        monthly = planning_vm.publish_monthly(
                            users_by_email["manager@slotsync.vn"], monthly.id,
                            PlanPublishRequest(revision=monthly.revision),
                        )
                    if monthly.status != "ACTIVE":
                        raise RuntimeError(f"Monthly plan {module.code}/{month_start} must be ACTIVE.")
            schedule_vm = ScheduleViewModel(db)
            first_monday = date(2025, 12, 29)
            last_day = date(2026, 12, 31)
            week = first_monday
            published = 0
            while week <= last_day:
                # Never replace an existing schedule or its editorial history.
                existing = db.scalar(select(ScheduleVersion).where(
                    ScheduleVersion.week_start == week, ScheduleVersion.status == ScheduleStatus.PUBLISHED,
                ).limit(1))
                if existing is not None:
                    week += timedelta(days=7)
                    continue
                existing_draft = db.scalar(select(ScheduleVersion).where(
                    ScheduleVersion.week_start == week,
                ).limit(1))
                if existing_draft is not None:
                    raise RuntimeError(f"2026 week {week} already has a {existing_draft.status} version; review it before seeding.")
                for annual in annuals:
                    planning_vm.generate_week_from_monthly(
                        users_by_email["manager@slotsync.vn"],
                        GenerateWeekFromMonthly(annual_plan_id=annual.id, week_start=week),
                    )
                if not hr_vm.list_work_plans(hr_user, week_start=week):
                    hr_vm.generate_work_plans_from_cycle(
                        hr_user, WorkPlanGenerateRequest(week_start=week, overwrite=False), meta,
                    )
                run = schedule_vm.create_optimization_run(
                    users_by_email["manager@slotsync.vn"],
                    OptimizationRunCreate(week_start=week, execute_sync=True), meta,
                )
                if run.status != OptimizationStatus.SUCCEEDED or run.target_version_id is None:
                    raise RuntimeError(f"Cannot generate 2026 week {week}: {run.status}; {run.error_message}")
                validation = schedule_vm.validate_schedule(run.target_version_id)
                if validation.readiness != ScheduleReadiness.READY:
                    raise RuntimeError(f"2026 week {week} is not ready: {validation.readiness}")
                draft = schedule_vm.sched_repo.get_schedule_version(run.target_version_id)
                reviewed = schedule_vm.submit_review(
                    users_by_email["manager@slotsync.vn"], draft.id,
                    SchedulePublishRequest(revision=draft.revision), meta,
                )
                schedule_vm.publish_schedule(
                    users_by_email["manager@slotsync.vn"], reviewed.id,
                    SchedulePublishRequest(revision=reviewed.revision), meta,
                )
                published += 1
                print(f"Published 2026 week {week}")
                week += timedelta(days=7)
            print(f"2026 published weeks added: {published} (existing weeks preserved).")

            attendance_vm = AttendanceViewModel(db)
            for month in range(1, 13):
                month_start = date(2026, month, 1)
                next_month = date(2026 + month // 12, month % 12 + 1, 1)
                simulation_cutoff = min(datetime.now(VN_TZ), datetime.combine(next_month, datetime.min.time(), tzinfo=VN_TZ))
                if simulation_cutoff <= datetime.combine(month_start, datetime.min.time(), tzinfo=VN_TZ):
                    continue
                assignments = list(db.scalars(select(Assignment).join(
                    ScheduleVersion, Assignment.version_id == ScheduleVersion.id,
                ).where(
                    ScheduleVersion.status == ScheduleStatus.PUBLISHED,
                    Assignment.start_at >= datetime.combine(month_start, datetime.min.time(), tzinfo=VN_TZ),
                    Assignment.start_at < datetime.combine(next_month, datetime.min.time(), tzinfo=VN_TZ),
                    Assignment.end_at <= simulation_cutoff,
                ).order_by(Assignment.start_at)))
                grouped: dict[tuple, list[Assignment]] = {}
                for assignment in assignments:
                    grouped.setdefault((assignment.employee_id, assignment.shift_id), []).append(assignment)
                for (employee_id, shift_id), segments in grouped.items():
                    for event_type, at in (
                        ("CHECK_IN", min(item.start_at for item in segments)),
                        ("CHECK_OUT", max(item.end_at for item in segments)),
                    ):
                        event_key = f"seed-2026:{employee_id}:{shift_id}:{event_type}"
                        already_recorded = db.scalar(select(AttendanceEvent.id).where(
                            AttendanceEvent.employee_id == employee_id,
                            AttendanceEvent.event_type == event_type,
                            AttendanceEvent.occurred_at >= at - timedelta(hours=2),
                            AttendanceEvent.occurred_at <= at + timedelta(hours=2),
                        ).limit(1))
                        if already_recorded is None and db.scalar(select(AttendanceEvent.id).where(
                            AttendanceEvent.external_event_id == event_key,
                        )) is None:
                            db.add(AttendanceEvent(
                                employee_id=employee_id, event_type=event_type, occurred_at=at,
                                source="DEMO_SEED", external_event_id=event_key,
                                note="Dữ liệu mô phỏng 2026, không phải chấm công GPS thực tế",
                                raw_payload={"simulation": True, "year": 2026}, created_by=hr_user.id,
                            ))
                db.commit()
                period = db.scalar(select(TimesheetPeriod).where(TimesheetPeriod.period_month == month_start))
                if period is None:
                    period = attendance_vm.create_period(
                        hr_user, TimesheetPeriodCreate(period_month=month_start, note="Mô phỏng công năm 2026"),
                    )
                if period.status == "OPEN":
                    attendance_vm.reconcile_period(hr_user, period.id)

    print(
        f"Seeded 6 RBAC demo users, 30 employees + employment/compensation terms, "
        f"module shift_lead assignments, shifts & work plans for week {BASELINE_WEEK} -> {BASELINE_WEEK + timedelta(days=6)}."
    )



def seed_attendance_demo(
    month_start: date,
    *,
    reset: bool = False,
    database_url: str | None = None,
) -> None:
    """Seed a deterministic, repeatable attendance demo month for live walkthroughs.

    Guarantees:
    - Day shifts (regular worked minutes)
    - Night shifts (crossing midnight with 22:00-06:00 night minutes)
    - Exactly 1 MISSING_CHECK_OUT shift on employee@slotsync.vn (NV001)
    - Exactly 1 pending OT shift (+120 minutes past scheduled end) awaiting Manager approval
    - Automatically runs HR reconciliation so the period starts OPEN with known expected counts.

    When `reset=True`, wipes only the target month's attendance demo state (even if previously
    locked on a dedicated Neon demo branch) and rebuilds the exact same deterministic baseline.
    """
    from sqlalchemy import create_engine, delete
    from sqlalchemy.orm import sessionmaker

    from app.models.payroll import (
        AttendanceAdjustment,
        AttendanceEntry,
        TimesheetLine,
        TimesheetPeriodHistory,
    )

    next_month = (month_start.replace(day=28) + timedelta(days=4)).replace(day=1)
    start = datetime.combine(month_start, datetime.min.time(), tzinfo=VN_TZ)
    end = datetime.combine(next_month, datetime.min.time(), tzinfo=VN_TZ)
    cutoff = min(end, datetime.now(VN_TZ))
    if cutoff <= start:
        raise RuntimeError("Choose a month that has already started and has completed published shifts.")

    if database_url:
        eng = create_engine(database_url, future=True)
        session_cls = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    else:
        eng = None
        session_cls = maintenance_session_factory()

    try:
        with session_cls() as db:
            db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": f"attendance-demo:{month_start}"})
            demo_codes = {f"NV{index:03d}" for index in range(1, 31)}
            if set(db.scalars(select(Employee.emp_code))) != demo_codes:
                raise RuntimeError("Use a demo database containing only the 30 baseline employees.")
            hr = db.scalar(select(User).where(User.email == "hr@slotsync.vn", User.role == UserRole.HR))
            employee = db.scalar(
                select(Employee)
                .join(User, Employee.user_id == User.id)
                .where(User.email == "employee@slotsync.vn", User.role == UserRole.EMPLOYEE)
            )
            if hr is None or employee is None:
                raise RuntimeError("The HR and employee demo accounts are required.")

            period = db.scalar(select(TimesheetPeriod).where(TimesheetPeriod.period_month == month_start))
            prefix = f"attendance-demo:{month_start}:"

            if reset:
                if period is not None:
                    # Unlock guard only inside explicit demo reset (dedicated Neon demo branch)
                    if period.status == "LOCKED":
                        db.execute(
                            text("ALTER TABLE slotsync.timesheet_periods DISABLE TRIGGER USER")
                        )
                        db.execute(
                            text("ALTER TABLE slotsync.attendance_entries DISABLE TRIGGER USER")
                        )
                        db.execute(
                            text("ALTER TABLE slotsync.timesheet_lines DISABLE TRIGGER USER")
                        )
                        db.execute(
                            text("ALTER TABLE slotsync.attendance_events DISABLE TRIGGER USER")
                        )
                    db.execute(
                        delete(AttendanceAdjustment).where(
                            (AttendanceAdjustment.period_id == period.id)
                            | (
                                (AttendanceAdjustment.work_date >= month_start)
                                & (AttendanceAdjustment.work_date < next_month)
                            )
                        )
                    )
                    db.execute(delete(AttendanceEntry).where(AttendanceEntry.period_id == period.id))
                    db.execute(delete(TimesheetLine).where(TimesheetLine.period_id == period.id))
                    db.execute(delete(TimesheetPeriodHistory).where(TimesheetPeriodHistory.period_id == period.id))
                    db.execute(delete(TimesheetPeriod).where(TimesheetPeriod.id == period.id))
                    db.execute(
                        delete(AttendanceEvent).where(
                            AttendanceEvent.occurred_at.between(start - timedelta(hours=14), end + timedelta(hours=14))
                        )
                    )
                    if period.status == "LOCKED":
                        db.execute(
                            text("ALTER TABLE slotsync.timesheet_periods ENABLE TRIGGER USER")
                        )
                        db.execute(
                            text("ALTER TABLE slotsync.attendance_entries ENABLE TRIGGER USER")
                        )
                        db.execute(
                            text("ALTER TABLE slotsync.timesheet_lines ENABLE TRIGGER USER")
                        )
                        db.execute(
                            text("ALTER TABLE slotsync.attendance_events ENABLE TRIGGER USER")
                        )
                    db.commit()
                    period = None
                else:
                    db.execute(
                        delete(AttendanceEvent).where(
                            AttendanceEvent.occurred_at.between(start - timedelta(hours=14), end + timedelta(hours=14))
                        )
                    )
                    db.commit()
            elif period is not None and period.status != "OPEN":
                print(f"Demo period {month_start} is already {period.status}; pass --reset to rebuild on a demo branch.")
                return

            shift_rows = (
                select(Assignment.shift_id)
                .join(ScheduleVersion, Assignment.version_id == ScheduleVersion.id)
                .where(
                    ScheduleVersion.status == ScheduleStatus.PUBLISHED,
                    Assignment.start_at >= start,
                    Assignment.end_at <= cutoff,
                )
                .distinct()
            )
            assignments = db.scalars(
                select(Assignment)
                .join(ScheduleVersion, Assignment.version_id == ScheduleVersion.id)
                .where(ScheduleVersion.status == ScheduleStatus.PUBLISHED, Assignment.shift_id.in_(shift_rows))
                .order_by(Assignment.start_at, Assignment.employee_id, Assignment.shift_id)
            )
            shifts: dict[tuple, list[Assignment]] = {}
            for assignment in assignments:
                shifts.setdefault((assignment.employee_id, assignment.shift_id), []).append(assignment)

            bounds = {
                key: (min(a.start_at for a in segments), max(a.end_at for a in segments))
                for key, segments in shifts.items()
            }
            if not bounds:
                raise RuntimeError(f"No completed published shifts found in {month_start:%Y-%m}.")

            demo_shifts = [
                key for key, (check_in, check_out) in bounds.items()
                if key[0] == employee.id and start <= check_in < check_out <= cutoff
            ]
            if not demo_shifts:
                raise RuntimeError("The demo employee needs at least one published shift within the month.")

            # Pick deterministic missing check-out shift on demo employee (prefer night shift)
            missing_checkout = next(
                (
                    key for key in demo_shifts
                    if bounds[key][0].astimezone(VN_TZ).date() != bounds[key][1].astimezone(VN_TZ).date()
                ),
                demo_shifts[0],
            )
            # Pick deterministic pending OT shift (+120m past scheduled end), preferring a day shift != missing_checkout
            day_candidates = [
                key for key, (ci, co) in bounds.items()
                if key != missing_checkout and ci.astimezone(VN_TZ).date() == co.astimezone(VN_TZ).date()
            ]
            ot_shift = next(
                (k for k in day_candidates if k[0] == employee.id),
                day_candidates[0] if day_candidates else next(k for k in bounds if k != missing_checkout),
            )

            existing_ids = set(
                db.scalars(select(AttendanceEvent.external_event_id).where(AttendanceEvent.external_event_id.startswith(prefix)))
            )
            foreign_events = db.scalar(
                select(AttendanceEvent.id)
                .where(
                    AttendanceEvent.occurred_at.between(start - timedelta(hours=14), end + timedelta(hours=14)),
                    AttendanceEvent.external_event_id.is_(None) | ~AttendanceEvent.external_event_id.startswith(prefix),
                )
                .limit(1)
            )
            if foreign_events is not None:
                raise RuntimeError(
                    "This period already contains other attendance events; run on an isolated Neon demo branch or pass --reset."
                )

            day_count = 0
            night_count = 0
            added = 0
            for key, (check_in, check_out) in bounds.items():
                employee_id, shift_id = key
                is_night = check_in.astimezone(VN_TZ).date() != check_out.astimezone(VN_TZ).date()
                if is_night:
                    night_count += 1
                else:
                    day_count += 1

                effective_out = check_out + timedelta(minutes=120) if key == ot_shift else check_out
                punches = [("CHECK_IN", check_in)]
                if key != missing_checkout:
                    punches.append(("CHECK_OUT", effective_out))

                for event_type, occurred_at in punches:
                    external_id = f"{prefix}{employee_id}:{shift_id}:{event_type}"
                    if external_id in existing_ids:
                        continue
                    db.add(
                        AttendanceEvent(
                            employee_id=employee_id,
                            event_type=event_type,
                            occurred_at=occurred_at,
                            source="DEMO_SEED",
                            external_event_id=external_id,
                            shift_id=shift_id,
                            module_id=shifts[key][0].module_id,
                            created_by=hr.id,
                            note="Dữ liệu mô phỏng chấm công (kịch bản demo lặp lại)",
                            raw_payload={"simulation": True, "demo_month": f"{month_start:%Y-%m}"},
                        )
                    )
                    added += 1

            db.commit()

            vm = AttendanceViewModel(db)
            if period is None:
                period = vm.create_period(
                    hr,
                    TimesheetPeriodCreate(
                        period_month=month_start,
                        note=f"Kỳ chấm công demo lặp lại {month_start:%Y-%m}",
                    ),
                )
            vm.reconcile_period(hr, period.id)
            readiness = vm.get_period_readiness(hr, period.id)

            print(f"Demo {month_start:%Y-%m} ready (status={period.status}): {added} punches, {len(bounds)} shifts ({day_count} day, {night_count} night).")
            print(f"  Missing check-out shift: employee={missing_checkout[0]} expected_out={bounds[missing_checkout][1].astimezone(VN_TZ).isoformat()}")
            print(f"  Pending OT shift (+120m): employee={ot_shift[0]} actual_out={(bounds[ot_shift][1] + timedelta(minutes=120)).astimezone(VN_TZ).isoformat()}")
            print(
                f"  Readiness: unresolved_anomalies={readiness.unresolved_anomalies_count}, "
                f"pending_ot_entries={readiness.pending_ot_entries_count} ({readiness.pending_ot_minutes}m), "
                f"blockers={[b.code for b in readiness.blockers]}"
            )
    finally:
        if eng is not None:
            eng.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Seed SlotSync baseline data")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--year-2026", action="store_true", help="Generate and publish missing 2026 weeks")
    modes.add_argument("--year-2027", action="store_true", help="Publish 2027 annual and January monthly plans")
    modes.add_argument("--attendance-demo-month", metavar="YYYY-MM", help="Seed repeatable attendance demo for existing shifts")
    parser.add_argument("--reset", action="store_true", help="Reset and rebuild the target demo month (for isolated Neon demo branch)")
    parser.add_argument("--database-url", metavar="URL", help="Target Neon demo branch database URL (defaults to DATABASE_ADMIN_URL)")
    args = parser.parse_args()
    if args.attendance_demo_month:
        try:
            month_start = datetime.strptime(args.attendance_demo_month, "%Y-%m").date()
        except ValueError:
            parser.error("--attendance-demo-month must be YYYY-MM")
        seed_attendance_demo(month_start, reset=args.reset, database_url=args.database_url)
    else:
        main(year_2026=args.year_2026, year_2027=args.year_2027)

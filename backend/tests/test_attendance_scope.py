"""Regression checks against PostgreSQL; every test rolls back its records."""
from datetime import date, datetime
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import maintenance_session_factory
from app.core.errors import BusinessRuleError, ForbiddenError, NotFoundError
from app.core.time import VN_TZ
from app.models.enums import UserRole
from app.models.hr import Employee, Team
from app.models.identity import User
from app.models.payroll import (
    AttendanceEntry,
    AttendanceEvent,
    TimesheetLine,
    TimesheetPeriod,
)
from app.models.planning import AnnualOperatingPlan, EmployeeModule, Module
from app.schemas.attendance import (
    AttendanceAdjustmentCreate,
    AttendanceAdjustmentDecision,
)
from app.schemas.planning import GenerateWeekFromMonthly, MonthlyPlanCreate
from app.viewmodels.attendance_vm import AttendanceViewModel
from app.viewmodels.planning_vm import PlanningViewModel

engine = maintenance_session_factory().kw["bind"]


@pytest.fixture
def context():
    with engine.connect() as conn:
        outer = conn.begin()
        try:
            with Session(bind=conn, join_transaction_mode="create_savepoint", expire_on_commit=False) as db:
                tag = uuid4().hex[:12]
                actors = {role: User(id=uuid4(), email=f"{tag}-{role.value}@example.com", role=role,
                                    is_active=True, token_version=1) for role in UserRole}
                db.add_all(actors.values())
                db.flush()
                teams = [Team(code=f"{tag}-{i}", name="Scope regression", lead_user_id=actors[UserRole.TEAM_LEAD].id if i == 0 else None)
                         for i in range(2)]
                module = Module(code=f"{tag}-MOD", name="Scope regression", shift_lead_user_id=actors[UserRole.SHIFT_LEAD].id)
                db.add_all([*teams, module])
                db.flush()
                employees = [Employee(emp_code=f"{tag}-{i}", full_name="Scope regression", team_id=teams[i].id,
                                      user_id=actors[UserRole.EMPLOYEE].id if i == 0 else None) for i in range(2)]
                db.add_all(employees)
                db.flush()
                period = TimesheetPeriod(period_month=date(2041, 2, 1), status="OPEN", revision=1)
                db.add(period)
                db.flush()
                db.add(EmployeeModule(employee_id=employees[0].id, module_id=module.id,
                                      valid_from=date(2041, 2, 1), valid_to=date(2041, 2, 15)))
                entries = [AttendanceEntry(period_id=period.id, employee_id=emp.id, work_date=date(2041, 2, 10),
                                           anomaly_code="MISSING_CHECK_OUT") for emp in employees]
                db.add_all(entries)
                db.add_all([TimesheetLine(period_id=period.id, employee_id=emp.id) for emp in employees])
                db.add_all([AttendanceEvent(employee_id=emp.id, event_type="CHECK_IN", source="HR_MANUAL",
                                           occurred_at=datetime(2041, 2, 10, 7, tzinfo=VN_TZ)) for emp in employees])
                db.flush()
                yield db, actors, employees, period, entries, module
        finally:
            outer.rollback()


@pytest.mark.parametrize("role", [UserRole.TEAM_LEAD, UserRole.SHIFT_LEAD, UserRole.EMPLOYEE])
def test_attendance_reads_are_scoped(context, role):
    db, actors, employees, period, entries, _ = context
    vm = AttendanceViewModel(db)
    assert [e.id for e in vm.list_entries(actors[role], period.id)] == [entries[0].id]
    assert {e.employee_id for e in vm.list_events(actors[role], month=period.period_month)} == {employees[0].id}
    if role == UserRole.EMPLOYEE:
        assert {e.employee_id for e in vm.list_lines(actors[role], period.id)} == {employees[0].id}
    else:
        with pytest.raises(ForbiddenError):
            vm.list_lines(actors[role], period.id)


@pytest.mark.parametrize("role", [UserRole.TEAM_LEAD, UserRole.SHIFT_LEAD])
def test_cannot_confirm_another_scope_or_locked_period(context, role):
    db, actors, _, period, entries, _ = context
    vm = AttendanceViewModel(db)
    with pytest.raises(NotFoundError):
        vm.confirm_entry(actors[role], entries[1].id)
    vm.confirm_entry(actors[role], entries[0].id)
    assert entries[0].confirmed_by_lead_id == actors[role].id
    period.status = "LOCKED"
    db.flush()
    with pytest.raises(BusinessRuleError, match="Kỳ công đã khóa"):
        vm.confirm_entry(actors[role], entries[0].id)


def test_expired_module_membership_is_not_visible(context):
    db, actors, _, period, entries, _ = context
    entries[0].work_date = date(2041, 2, 16)
    db.flush()
    assert AttendanceViewModel(db).list_entries(actors[UserRole.SHIFT_LEAD], period.id) == []


def test_employee_cannot_reference_someone_elses_entry(context):
    db, actors, _, _, entries, _ = context
    payload = AttendanceAdjustmentCreate(entry_id=entries[1].id, work_date=entries[1].work_date,
                                        requested_check_out=datetime(2041, 2, 10, 19, tzinfo=VN_TZ), reason="Quên chấm ra")
    with pytest.raises(NotFoundError):
        AttendanceViewModel(db).create_adjustment(actors[UserRole.EMPLOYEE], payload)


def test_locked_adjustment_cannot_change_original_attendance(context):
    db, actors, _, period, entries, _ = context
    vm = AttendanceViewModel(db)
    row = vm.create_adjustment(actors[UserRole.EMPLOYEE], AttendanceAdjustmentCreate(
        entry_id=entries[0].id, work_date=entries[0].work_date,
        requested_check_out=datetime(2041, 2, 10, 19, tzinfo=VN_TZ), reason="Quên chấm ra"))
    period.status = "LOCKED"
    db.flush()
    orig_out = entries[0].check_out_at
    decided = vm.decide_adjustment(actors[UserRole.HR], row.id, AttendanceAdjustmentDecision(approved=True))
    assert decided.is_post_lock is True
    assert decided.status == "APPROVED"
    assert entries[0].check_out_at == orig_out
    assert not entries[0].anomaly_resolved


def test_manager_hr_and_admin_attendance_boundaries(context):
    db, actors, _, period, entries, _ = context
    vm = AttendanceViewModel(db)
    for role in (UserRole.HR, UserRole.MANAGER):
        assert len(vm.list_entries(actors[role], period.id)) == 2
        assert len(vm.list_lines(actors[role], period.id)) == 2
    with pytest.raises(ForbiddenError):
        vm.list_entries(actors[UserRole.ADMIN], period.id)
    for role in (UserRole.ADMIN, UserRole.HR, UserRole.EMPLOYEE):
        with pytest.raises(ForbiddenError):
            vm.confirm_entry(actors[role], entries[0].id)
    period.status = "LOCKED"
    db.flush()
    with pytest.raises(BusinessRuleError):
        vm.confirm_entry(actors[UserRole.MANAGER], entries[0].id)


def test_shift_lead_cannot_generate_or_create_monthly_outside_module(context):
    db, actors, _, _, _, owned = context
    foreign = Module(code=uuid4().hex, name="Other module")
    db.add(foreign)
    db.flush()
    annual = AnnualOperatingPlan(plan_year=2041, module_id=foreign.id, working_weekdays=[1], status="ACTIVE", revision=1)
    db.add(annual)
    db.flush()
    vm = PlanningViewModel(db)
    with pytest.raises(ForbiddenError):
        vm.generate_week_from_monthly(actors[UserRole.SHIFT_LEAD], GenerateWeekFromMonthly(annual_plan_id=annual.id, week_start=date(2041, 2, 4)))
    with pytest.raises(ForbiddenError):
        vm.create_monthly(actors[UserRole.SHIFT_LEAD], MonthlyPlanCreate(annual_plan_id=annual.id, month_start=date(2041, 2, 1)))
    annual.module_id = owned.id
    annual.status = "DRAFT"
    db.flush()
    with pytest.raises(BusinessRuleError) as exc:
        vm.generate_week_from_monthly(actors[UserRole.SHIFT_LEAD], GenerateWeekFromMonthly(annual_plan_id=annual.id, week_start=date(2041, 2, 4)))
    assert exc.value.code == "ERR_ANNUAL_NOT_ACTIVE"


def test_plan_reads_follow_module_and_team_scope(context):
    db, actors, _, _, _, owned = context
    annual = AnnualOperatingPlan(plan_year=2041, module_id=owned.id, working_weekdays=[1], revision=1)
    foreign = Module(code=uuid4().hex, name="Other module")
    db.add_all([annual, foreign])
    db.flush()
    other = AnnualOperatingPlan(plan_year=2041, module_id=foreign.id, working_weekdays=[1], revision=1)
    db.add(other)
    db.flush()
    vm = PlanningViewModel(db)
    for role in (UserRole.SHIFT_LEAD, UserRole.TEAM_LEAD):
        assert [p.id for p in vm.list_annual_for_actor(actors[role], 2041)] == [annual.id]
        with pytest.raises(NotFoundError):
            vm.assert_annual_read_scope(actors[role], other.id)
    for role in (UserRole.HR, UserRole.MANAGER):
        assert {p.id for p in vm.list_annual_for_actor(actors[role], 2041)} == {annual.id, other.id}
    with pytest.raises(ForbiddenError):
        vm.list_annual_for_actor(actors[UserRole.ADMIN], 2041)


def test_atomic_week_mutations_cannot_touch_foreign_modules(context):
    from datetime import timedelta

    from app.core.deps import RequestMeta
    from app.models.shifts import ShiftInstance, ShiftTemplate
    from app.schemas.scheduling import OptimizationRunCreate
    from app.viewmodels.schedule_vm import ScheduleViewModel

    db, actors, _, _, _, owned = context
    template = db.scalar(select(ShiftTemplate).where(ShiftTemplate.is_active.is_(True)))
    assert template is not None, "Run official baseline seed before integration tests"
    start = datetime(2041, 2, 4, 7, tzinfo=VN_TZ)
    shift = ShiftInstance(template_id=template.id, module_id=owned.id, week_start=date(2041, 2, 4),
                          start_at=start, end_at=start + timedelta(minutes=template.duration_minutes))
    db.add(shift)
    db.flush()
    vm = ScheduleViewModel(db)
    vm.assert_week_scope(actors[UserRole.SHIFT_LEAD], shift.week_start)
    shift.module_id = None
    db.flush()
    with pytest.raises(ForbiddenError):
        vm.create_optimization_run(actors[UserRole.SHIFT_LEAD], OptimizationRunCreate(week_start=shift.week_start),
                                   RequestMeta(None, None, None, None))
    vm.assert_week_scope(actors[UserRole.MANAGER], shift.week_start)


def test_rls_scope_function_and_employee_repository(context):
    from sqlalchemy import text

    from app.core.deps import apply_rls_context
    from app.repositories.hr_repo import HRRepository

    db, actors, employees, _, entries, _ = context
    scoped = HRRepository(db).list_employees(module_lead_user_id=actors[UserRole.SHIFT_LEAD].id, active_on=date(2041, 2, 10))
    assert [e.id for e in scoped] == [employees[0].id]
    for role in UserRole:
        apply_rls_context(db, actors[role])
        allowed = db.scalar(text("SELECT slotsync.can_read_attendance(:emp, :day)"),
                            {"emp": employees[1].id, "day": entries[1].work_date})
        assert bool(allowed) == (role in {UserRole.MANAGER, UserRole.HR})


@pytest.mark.parametrize("role", list(UserRole))
def test_actual_api_database_role_filters_rows(role):
    from sqlalchemy import text

    from app.core.database import SessionLocal, assert_runtime_connection
    from app.core.deps import apply_rls_context
    from seed.load_baseline import DEMO_USERS
    email = next(email for email, _, candidate in DEMO_USERS if candidate == role)
    with Session(engine) as owner:
        actor = owner.scalar(select(User).where(User.email == email))
        assert actor is not None, "Run official baseline seed before integration tests"
        if role in {UserRole.MANAGER, UserRole.HR}:
            expected = set(owner.scalars(select(Employee.id)))
        elif role == UserRole.EMPLOYEE:
            expected = set(owner.scalars(select(Employee.id).where(Employee.user_id == actor.id)))
        elif role == UserRole.TEAM_LEAD:
            expected = set(owner.scalars(select(Employee.id).join(Team).where(Team.lead_user_id == actor.id)))
        elif role == UserRole.SHIFT_LEAD:
            expected = set(owner.scalars(select(EmployeeModule.employee_id).join(Module).where(Module.shift_lead_user_id == actor.id)))
        else:
            expected = set()
        with SessionLocal() as db:
            assert_runtime_connection(db)
            apply_rls_context(db, actor)
            assert db.scalar(text("SELECT current_user")) == "slotsync_api"
            assert set(db.scalars(select(Employee.id))) == expected
            visible = db.scalar(text("SELECT count(*) FROM slotsync.compensation_terms"))
            if role not in {UserRole.HR, UserRole.EMPLOYEE}:
                assert visible == 0


def test_runtime_context_survives_commit_and_pool_isolation():
    from sqlalchemy import text

    from app.core.database import SessionLocal, assert_runtime_connection
    from app.core.deps import apply_rls_context

    with engine.connect() as owner:
        row = owner.execute(text("SELECT id,role,token_version FROM slotsync.users WHERE email='employee@slotsync.vn'")).one()
    with SessionLocal() as db:
        assert_runtime_connection(db)
        user = User(id=row.id, role=UserRole.EMPLOYEE, token_version=row.token_version)
        apply_rls_context(db, user)
        own = list(db.scalars(select(Employee.id)))
        assert len(own) == 1
        db.commit()
        assert list(db.scalars(select(Employee.id))) == own
        assert db.scalar(text("SELECT slotsync.current_app_employee_id()")) == own[0]
        db.execute(text("SELECT set_config('app.current_role','HR',true)"))
        assert db.scalar(text("SELECT slotsync.current_app_role()")) == "EMPLOYEE"
    with SessionLocal() as db:
        assert db.scalar(text("SELECT count(*) FROM slotsync.employees")) == 0


def test_worker_role_cannot_read_payroll():
    from sqlalchemy import text
    from sqlalchemy.exc import ProgrammingError

    from app.core.database import assert_runtime_connection, worker_session_factory
    with worker_session_factory()() as db:
        assert_runtime_connection(db)
        with pytest.raises(ProgrammingError, match="permission denied"):
            with db.begin_nested():
                db.execute(text("SELECT * FROM slotsync.compensation_terms"))
        with pytest.raises(ProgrammingError, match="permission denied"):
            with db.begin_nested():
                db.execute(text("SELECT * FROM slotsync.notifications"))
        assert set(db.scalars(text("SELECT audit_scope::text FROM slotsync.audit_logs"))) <= {"SCHEDULING", "SYSTEM"}
        rule_id = db.scalar(text("SELECT id FROM slotsync.rule_versions WHERE is_active LIMIT 1"))
        assert rule_id is not None
        with pytest.raises(ProgrammingError, match="row-level security"):
            with db.begin_nested():
                db.execute(text("INSERT INTO slotsync.schedule_versions "
                    "(week_start,version_no,rule_version_id,data_fingerprint,status) "
                    "VALUES ('2042-01-06',999999,:rule,repeat('0',64),'PUBLISHED')"), {"rule": rule_id})


def test_login_and_password_change_under_rls(context):
    from sqlalchemy import text

    from app.core.deps import RequestMeta
    from app.core.security import hash_password
    from app.schemas.auth import LoginRequest, PasswordChangeRequest
    from app.viewmodels.auth_vm import AuthViewModel

    db, actors, _, _, _, _ = context
    if not db.scalar(text("SELECT pg_has_role(current_user,'slotsync_api','SET')")):
        pytest.skip("Run this rollback/SET ROLE case on the isolated restored cluster; cloud owner cannot SET ROLE")
    actor = actors[UserRole.EMPLOYEE]
    actor.password_hash = hash_password("Regression-Old-Password-2026")
    db.flush()
    db.execute(text("SET LOCAL ROLE slotsync_api"))
    meta = RequestMeta(None, None, None, None)
    vm = AuthViewModel(db)
    response = vm.login(LoginRequest(email=actor.email, password="Regression-Old-Password-2026"), meta)
    assert response.user.employee_id is not None
    vm.change_password(actor, PasswordChangeRequest(current_password="Regression-Old-Password-2026",
                                                    new_password="Regression-New-Password-2026"), meta)
    assert actor.token_version == 2


def test_database_rejects_direct_writes_to_locked_attendance(context):
    from sqlalchemy import text
    from sqlalchemy.exc import IntegrityError

    db, _, _, period, entries, _ = context
    period.status = "LOCKED"
    db.flush()
    with pytest.raises(IntegrityError, match="ERR_TIMESHEET_LOCKED"):
        with db.begin_nested():
            db.execute(text("UPDATE slotsync.attendance_entries SET anomaly_resolved=true WHERE id=:id"), {"id": entries[0].id})
    with pytest.raises(IntegrityError, match="ERR_TIMESHEET_LOCKED"):
        with db.begin_nested():
            db.execute(text("UPDATE slotsync.timesheet_periods SET status='OPEN' WHERE id=:id"), {"id": period.id})


@pytest.mark.parametrize("role", list(UserRole))
def test_attendance_http_role_and_scope(context, role):
    import asyncio

    import httpx

    from app.core.database import get_db
    from app.core.deps import get_current_user
    from app.main import app

    db, actors, employees, period, entries, _ = context
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: actors[role]

    async def check_routes():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get(f"/api/v1/attendance/periods/{period.id}/entries")
            assert response.status_code == (403 if role == UserRole.ADMIN else 200)
            if response.status_code == 200:
                expected = {e.id for e in employees} if role in {UserRole.HR, UserRole.MANAGER} else {employees[0].id}
                assert {e["employee_id"] for e in response.json()} == {str(e) for e in expected}
            response = await client.get(f"/api/v1/attendance/periods/{period.id}/lines")
            assert response.status_code == (200 if role in {UserRole.HR, UserRole.MANAGER, UserRole.EMPLOYEE} else 403)
            response = await client.post(
                f"/api/v1/attendance/entries/{entries[1].id}/confirm",
                json={"note": "Xác nhận dòng chấm công"},
            )
            assert response.status_code == (200 if role == UserRole.MANAGER else
                                            404 if role in {UserRole.TEAM_LEAD, UserRole.SHIFT_LEAD} else 403)
    try:
        asyncio.run(check_routes())
    finally:
        app.dependency_overrides.clear()


def test_two_shift_leads_isolated_across_two_modules(context):
    """Verify two distinct SHIFT_LEAD users owning two modules cannot see or confirm each other's attendance."""
    from sqlalchemy import text

    from app.core.deps import apply_rls_context
    from app.models.payroll import AttendanceAdjustment

    db, actors, employees, period, entries, mod_a = context
    shift_lead_a = actors[UserRole.SHIFT_LEAD]
    shift_lead_b = User(
        id=uuid4(),
        email=f"{uuid4().hex[:10]}-shift-lead-b@example.com",
        role=UserRole.SHIFT_LEAD,
        is_active=True,
        token_version=1,
    )
    db.add(shift_lead_b)
    db.flush()

    mod_b = Module(
        code=f"{uuid4().hex[:8]}-MOD-B",
        name="Module B (other Shift Lead)",
        shift_lead_user_id=shift_lead_b.id,
        is_active=True,
    )
    db.add(mod_b)
    db.flush()

    # Bind employee[1] to mod_b (employee[0] is already bound to mod_a)
    db.add(
        EmployeeModule(
            employee_id=employees[1].id,
            module_id=mod_b.id,
            valid_from=date(2041, 2, 1),
            valid_to=date(2041, 2, 28),
        )
    )
    adj_a = AttendanceAdjustment(
        entry_id=entries[0].id,
        period_id=period.id,
        employee_id=employees[0].id,
        module_id=mod_a.id,
        work_date=entries[0].work_date,
        requested_check_out=datetime(2041, 2, 10, 19, tzinfo=VN_TZ),
        reason="Giải trình module A",
        requested_by=actors[UserRole.EMPLOYEE].id,
        status="PENDING",
    )
    adj_b = AttendanceAdjustment(
        entry_id=entries[1].id,
        period_id=period.id,
        employee_id=employees[1].id,
        module_id=mod_b.id,
        work_date=entries[1].work_date,
        requested_check_out=datetime(2041, 2, 10, 19, tzinfo=VN_TZ),
        reason="Giải trình module B",
        requested_by=actors[UserRole.HR].id,
        status="PENDING",
    )
    db.add_all([adj_a, adj_b])
    db.flush()

    vm = AttendanceViewModel(db)

    # Shift Lead A sees ONLY Module A
    assert [e.id for e in vm.list_entries(shift_lead_a, period.id)] == [entries[0].id]
    assert {e.employee_id for e in vm.list_events(shift_lead_a, month=period.period_month)} == {employees[0].id}
    assert [a.id for a in vm.list_adjustments(shift_lead_a, period_id=period.id)] == [adj_a.id]
    with pytest.raises(NotFoundError):
        vm.confirm_entry(shift_lead_a, entries[1].id)
    confirmed_a = vm.confirm_entry(shift_lead_a, entries[0].id)
    assert confirmed_a.confirmed_by_lead_id == shift_lead_a.id
    assert confirmed_a.confirmed_by_lead_role == "SHIFT_LEAD"

    # Shift Lead B sees ONLY Module B
    assert [e.id for e in vm.list_entries(shift_lead_b, period.id)] == [entries[1].id]
    assert {e.employee_id for e in vm.list_events(shift_lead_b, month=period.period_month)} == {employees[1].id}
    assert [a.id for a in vm.list_adjustments(shift_lead_b, period_id=period.id)] == [adj_b.id]
    with pytest.raises(NotFoundError):
        vm.confirm_entry(shift_lead_b, entries[0].id)
    confirmed_b = vm.confirm_entry(shift_lead_b, entries[1].id)
    assert confirmed_b.confirmed_by_lead_id == shift_lead_b.id
    assert confirmed_b.confirmed_by_lead_role == "SHIFT_LEAD"

    # PostgreSQL RLS function can_read_attendance enforces the same isolation
    apply_rls_context(db, shift_lead_a)
    assert bool(db.scalar(text("SELECT slotsync.can_read_attendance(:emp, :day)"), {"emp": employees[0].id, "day": entries[0].work_date})) is True
    assert bool(db.scalar(text("SELECT slotsync.can_read_attendance(:emp, :day)"), {"emp": employees[1].id, "day": entries[1].work_date})) is False

    apply_rls_context(db, shift_lead_b)
    assert bool(db.scalar(text("SELECT slotsync.can_read_attendance(:emp, :day)"), {"emp": employees[0].id, "day": entries[0].work_date})) is False
    assert bool(db.scalar(text("SELECT slotsync.can_read_attendance(:emp, :day)"), {"emp": employees[1].id, "day": entries[1].work_date})) is True

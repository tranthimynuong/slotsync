from datetime import date, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest

from app.core.deps import ROLE_PERMISSIONS
from app.core.errors import ForbiddenError
from app.core.time import VN_TZ, weekly_cutoff_schedule
from app.models.enums import OptimizationMode, UserRole
from app.models.identity import User
from app.scheduling.attendance_engine import EmploymentTermRule, reconcile_shift_attendance
from app.scheduling.cpsat_solver import CPSATSolver
from app.scheduling.domain import (
    CapabilityWindow,
    DemandSpec,
    EmployeeSpec,
    RuleConfig,
    SchedulingSnapshot,
    ShiftSpec,
)
from app.scheduling.greedy_solver import GreedySolver
from app.scheduling.payroll_engine import (
    CompensationSlice,
    PolicySpec,
    TimesheetInput,
    calculate_payslip,
)
from app.viewmodels.payroll_vm import PayrollViewModel


def test_unified_weekly_cutoff_thursday_2359_vn() -> None:
    """BR12: For week starting Monday 2026-12-07, cutoff is Thursday 23:59 VN (Friday 00:00 exclusive)."""
    info = weekly_cutoff_schedule(date(2026, 12, 7))
    assert info["employee_cutoff_exclusive"] == datetime(2026, 12, 4, 0, 0, tzinfo=VN_TZ)
    assert "23:59 Thứ Năm, 03/12/2026 (giờ VN)" == info["employee_cutoff_display"]
    assert info["leader_window_end"] == datetime(2026, 12, 4, 12, 0, tzinfo=VN_TZ)
    assert info["manager_review_end"] == datetime(2026, 12, 4, 16, 0, tzinfo=VN_TZ)
    assert info["publish_target_at"] == datetime(2026, 12, 4, 17, 0, tzinfo=VN_TZ)


def test_six_role_rbac_and_payroll_isolation() -> None:
    """SHIFT_LEAD cannot publish schedules or read payroll; ADMIN/MANAGER/TEAM_LEAD cannot read payroll."""
    assert UserRole.SHIFT_LEAD in ROLE_PERMISSIONS
    assert "schedule.draft" in ROLE_PERMISSIONS[UserRole.SHIFT_LEAD]
    assert "schedule.review" in ROLE_PERMISSIONS[UserRole.SHIFT_LEAD]
    assert "planning.monthly" in ROLE_PERMISSIONS[UserRole.SHIFT_LEAD]
    assert "schedule.publish" not in ROLE_PERMISSIONS[UserRole.SHIFT_LEAD]
    assert "planning.publish" not in ROLE_PERMISSIONS[UserRole.SHIFT_LEAD]

    for non_hr in (UserRole.ADMIN, UserRole.MANAGER, UserRole.SHIFT_LEAD, UserRole.TEAM_LEAD):
        assert "payroll.read" not in ROLE_PERMISSIONS[non_hr]
        assert "payroll.manage" not in ROLE_PERMISSIONS[non_hr]
        actor = User(id=uuid4(), email=f"{non_hr.value.lower()}@slotsync.vn", role=non_hr, is_active=True, token_version=1)
        vm = PayrollViewModel(None)  # type: ignore[arg-type]
        with pytest.raises(ForbiddenError):
            vm.list_compensation_terms(actor)
        with pytest.raises(ForbiddenError):
            vm.list_payslips(actor)

    assert "payroll.read" in ROLE_PERMISSIONS[UserRole.HR]
    assert "payroll.manage" in ROLE_PERMISSIONS[UserRole.HR]


def test_ot_registration_prioritized_by_cpsat_and_greedy_respecting_hard_rules() -> None:
    """When OT is needed, both solvers pick the approved OT registrant over a non-registrant,
    while still rejecting an OT registrant who has an approved leave conflict."""
    team_id = uuid4()
    cap_id = uuid4()
    pos_id = uuid4()
    week_start = date(2026, 12, 7)
    s_start = datetime(2026, 12, 7, 7, 0, tzinfo=VN_TZ)
    s_end = datetime(2026, 12, 7, 19, 0, tzinfo=VN_TZ)
    shift_id = uuid4()

    # Neither employee has work_plan for this shift -> assigning either incurs OT (split 6h/6h -> 360 min/seg?
    # Give both a 6h work_plan covering segment 1 so segment 2 = 360m OT <= 360m daily cap)
    wp = ((s_start, s_start + timedelta(hours=6)),)
    cap_win = (CapabilityWindow(capability_id=cap_id, valid_from=s_start - timedelta(days=1), valid_to=None),)

    emp_a = EmployeeSpec(id=uuid4(), emp_code="EMP001", full_name="Non-Registrant", team_id=team_id, capabilities=cap_win, work_plan_intervals=wp)
    emp_b = EmployeeSpec(id=uuid4(), emp_code="EMP002", full_name="Approved OT Registrant", team_id=team_id, capabilities=cap_win, work_plan_intervals=wp)
    emp_c = EmployeeSpec(
        id=uuid4(), emp_code="EMP000", full_name="Registrant On Leave", team_id=team_id,
        capabilities=cap_win, work_plan_intervals=wp,
        approved_leaves=((s_start, s_end),),
    )

    snapshot = SchedulingSnapshot(
        week_start=week_start,
        rules=RuleConfig(),
        employees=(emp_a, emp_b, emp_c),
        position_required_caps={pos_id: frozenset({cap_id})},
        shifts=(ShiftSpec(id=shift_id, week_start=week_start, start_at=s_start, end_at=s_end, expected_team_id=team_id),),
        demands=(DemandSpec(shift_id=shift_id, position_id=pos_id, position_code="OPERATOR", required_count=1),),
        approved_ot_registrations=(
            (emp_b.id, shift_id, pos_id, 2),
            (emp_c.id, shift_id, pos_id, 2),  # on leave -> must be rejected by hard rule BR02
        ),
        mode=OptimizationMode.INITIAL,
    )

    cp_res = CPSATSolver().solve(snapshot, time_limit_seconds=5.0, seed=42)
    gr_res = GreedySolver().solve(snapshot)

    assert not cp_res.shortages
    assert not gr_res.shortages
    assert {a.employee_id for a in cp_res.assignments} == {emp_b.id}
    assert {a.employee_id for a in gr_res.assignments} == {emp_b.id}


def test_attendance_engine_12h_shift_break_and_cross_midnight_holiday() -> None:
    """12h shift deducts 60m break -> 660m worked; night shift crossing holiday & month end slices cleanly."""
    term = EmploymentTermRule(
        standard_daily_minutes=480,
        shift_break_minutes=60,
        max_regular_shift_minutes=660,
        weekly_rest_weekday=7,
        is_paid_break=False,
    )

    # 1. Normal 12h day shift (Monday 07:00-19:00)
    day_rec = reconcile_shift_attendance(
        scheduled_start=datetime(2026, 12, 7, 7, 0, tzinfo=VN_TZ),
        scheduled_end=datetime(2026, 12, 7, 19, 0, tzinfo=VN_TZ),
        check_in=datetime(2026, 12, 7, 7, 0, tzinfo=VN_TZ),
        check_out=datetime(2026, 12, 7, 19, 0, tzinfo=VN_TZ),
        term=term,
        holidays=set(),
    )
    assert day_rec.break_minutes == 60
    assert day_rec.actual_worked_minutes == 660
    assert day_rec.regular_minutes == 660
    assert day_rec.night_minutes == 0
    assert day_rec.anomaly_code is None

    # 2. Night shift 19:00 Dec 31 -> 07:00 Jan 1 (Jan 1 is Holiday), clipped to Dec 31..Jan 2
    night_rec = reconcile_shift_attendance(
        scheduled_start=datetime(2026, 12, 31, 19, 0, tzinfo=VN_TZ),
        scheduled_end=datetime(2027, 1, 1, 7, 0, tzinfo=VN_TZ),
        check_in=datetime(2026, 12, 31, 19, 0, tzinfo=VN_TZ),
        check_out=datetime(2027, 1, 1, 7, 0, tzinfo=VN_TZ),
        term=term,
        holidays={date(2027, 1, 1)},
    )
    assert night_rec.break_minutes == 60
    assert night_rec.actual_worked_minutes == 660
    # Dec 31: 19:00-22:00 (180m - 60m break = 120m regular day) + 22:00-00:00 (120m regular night)
    # Jan 1 (Holiday): 00:00-06:00 (360m holiday night OT) + 06:00-07:00 (60m holiday day OT)
    assert night_rec.regular_minutes == 240
    assert night_rec.night_minutes == 120
    assert night_rec.ot_night_holiday_minutes == 360
    assert night_rec.ot_holiday_minutes == 60
    assert (
        night_rec.regular_minutes
        + night_rec.ot_holiday_minutes
        + night_rec.ot_night_holiday_minutes
    ) == night_rec.actual_worked_minutes

    # 3. Missing check-out never auto-fills worked hours
    missing = reconcile_shift_attendance(
        scheduled_start=datetime(2026, 12, 7, 7, 0, tzinfo=VN_TZ),
        scheduled_end=datetime(2026, 12, 7, 19, 0, tzinfo=VN_TZ),
        check_in=datetime(2026, 12, 7, 7, 0, tzinfo=VN_TZ),
        check_out=None,
        term=term,
        holidays=set(),
    )
    assert missing.actual_worked_minutes == 0
    assert missing.anomaly_code == "MISSING_CHECK_OUT"


def test_payroll_engine_monthly_proration_midmonth_raise_ot_insurance_pit() -> None:
    """Verify full-month salary, mid-month salary split, Decree 145 OT, insurance cap, 2026 PIT, and determinism."""
    policy = PolicySpec()

    # Case A: Full standard month (27 workdays in Dec = 216h = 12960m) receives 100% of 20M salary
    ts_full = TimesheetInput(
        standard_minutes=12960,
        regular_minutes=12960,
        paid_leave_minutes=0,
        unpaid_leave_minutes=0,
        night_minutes=480,  # 8h regular night
        ot_weekday_minutes=120,  # 2h weekday OT (150%)
        ot_weekend_minutes=0,
        ot_holiday_minutes=0,
        ot_night_weekday_minutes=0,
        ot_night_weekend_minutes=0,
        ot_night_holiday_minutes=0,
        dependents_count=1,
    )
    comp = [
        CompensationSlice(
            active_days=31,
            total_month_days=31,
            base_monthly_salary=Decimal("20000000"),
            insurance_salary_base=Decimal("20000000"),
            meal_allowance=Decimal("730000"),
        )
    ]
    calc1 = calculate_payslip(timesheet=ts_full, comp_slices=comp, policy=policy)
    calc2 = calculate_payslip(timesheet=ts_full, comp_slices=comp, policy=policy)

    assert calc1 == calc2  # Bit-identical determinism
    assert calc1.base_salary_amount == Decimal("20000000")
    assert calc1.employee_insurance_total == Decimal("2100000")  # (8% + 1.5% + 1%) * 20M = 10.5% * 20M
    assert calc1.employer_insurance_total == Decimal("4300000")  # (17.5% + 3% + 1%) * 20M = 21.5% * 20M
    # Employer insurance is NEVER deducted from employee net pay
    assert calc1.net_pay == calc1.gross_income - calc1.employee_insurance_total - calc1.pit_amount
    # 2026 deductions: 15.5M personal + 6.2M (1 dependent) = 21.7M > taxable_gross - 2.1M -> PIT = 0
    assert calc1.pit_amount == Decimal("0")

    # Case B: Mid-month salary change (15 days @ 20M + 15 days @ 30M in 30-day month => 25M weighted base)
    comp_split = [
        CompensationSlice(active_days=15, total_month_days=30, base_monthly_salary=Decimal("20000000"), insurance_salary_base=Decimal("20000000")),
        CompensationSlice(active_days=15, total_month_days=30, base_monthly_salary=Decimal("30000000"), insurance_salary_base=Decimal("60000000")),
    ]
    ts_mid = TimesheetInput(
        standard_minutes=12000, regular_minutes=12000, paid_leave_minutes=0, unpaid_leave_minutes=0,
        night_minutes=0, ot_weekday_minutes=0, ot_weekend_minutes=0, ot_holiday_minutes=0,
        ot_night_weekday_minutes=0, ot_night_weekend_minutes=0, ot_night_holiday_minutes=0,
        dependents_count=0,
    )
    calc_split = calculate_payslip(timesheet=ts_mid, comp_slices=comp_split, policy=policy)
    assert calc_split.base_salary_amount == Decimal("25000000")
    # Weighted insurance base = 40M <= 46.8M cap => 10.5% = 4.2M
    assert calc_split.employee_insurance_total == Decimal("4200000")
    # Taxable = 25M - 4.2M - 15.5M = 5.3M -> 5% bracket = 265,000
    assert calc_split.taxable_income == Decimal("5300000.00")
    assert calc_split.pit_amount == Decimal("265000")

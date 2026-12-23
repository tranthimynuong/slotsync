from datetime import date
from decimal import Decimal

import pytest

from app.scheduling.payroll_engine import (
    CompensationSlice,
    PolicySpec,
    TimesheetInput,
    calculate_payslip,
    get_statutory_regional_minimum_wage,
)


def _base_timesheet(**overrides) -> TimesheetInput:
    defaults = dict(
        standard_minutes=12480,  # 26 days x 8h = 208h
        regular_minutes=12480,
        paid_leave_minutes=0,
        unpaid_leave_minutes=0,
        night_minutes=0,
        ot_weekday_minutes=0,
        ot_weekend_minutes=0,
        ot_holiday_minutes=0,
        ot_night_weekday_minutes=0,
        ot_night_weekend_minutes=0,
        ot_night_holiday_minutes=0,
        dependents_count=0,
        tax_residency="RESIDENT",
        social_insurance_eligible=True,
        health_insurance_eligible=True,
        unemployment_insurance_eligible=True,
    )
    defaults.update(overrides)
    return TimesheetInput(**defaults)


def test_mid_month_joiner_not_double_prorated_and_hourly_rate_preserved() -> None:
    """Employee joining mid-month (15/30 days, working half standard hours + 2h weekday OT) must not lose 50% hourly rate."""
    policy = PolicySpec()
    ts = _base_timesheet(
        standard_minutes=12480,  # 208h
        regular_minutes=6240,    # 104h = exactly 50% of month
        ot_weekday_minutes=120,  # 2h weekday OT @ 1.5x
    )
    comp = [
        CompensationSlice(
            active_days=15,
            total_month_days=30,
            base_monthly_salary=Decimal("20800000"),  # exact 100,000 VND / hour
            insurance_salary_base=Decimal("20800000"),
            shift_allowance=Decimal("1000000"),
            meal_allowance=Decimal("730000"),
        )
    ]
    calc = calculate_payslip(timesheet=ts, comp_slices=comp, policy=policy, period_month=date(2026, 6, 1))
    # Base salary prorated ONCE: 50% of 20,800,000 = 10,400,000 (NOT 5,200,000!)
    assert calc.base_salary_amount == Decimal("10400000")
    # Hourly rate stays 100,000 VND/h -> 2h x 100,000 x 1.5 = 300,000 (NOT 150,000!)
    assert calc.ot_amount == Decimal("300000")
    # Allowances prorated once by 15/30 = 500,000 + 365,000 = 865,000
    assert calc.allowance_amount == Decimal("865000")


def test_bhtn_cap_separate_from_bhxh_bhyt_cap() -> None:
    """BHXH/BHYT capped at 46.8M while BHTN capped at 20 x regional minimum wage (106.2M for 2026 Region I)."""
    policy = PolicySpec(
        insurance_salary_cap=Decimal("46800000"),
        regional_minimum_wage=Decimal("5310000"),
        bhtn_salary_cap=None,  # defaults to 20 x 5,310,000 = 106,200,000
    )
    ts = _base_timesheet()
    comp = [
        CompensationSlice(
            active_days=30,
            total_month_days=30,
            base_monthly_salary=Decimal("120000000"),
            insurance_salary_base=Decimal("120000000"),
        )
    ]
    calc = calculate_payslip(timesheet=ts, comp_slices=comp, policy=policy, period_month=date(2026, 6, 1))
    by_code = {line.code: line for line in calc.lines}
    assert by_code["BHXH_EMP"].rate == Decimal("46800000.00")
    assert by_code["BHYT_EMP"].rate == Decimal("46800000.00")
    assert by_code["BHTN_EMP"].rate == Decimal("106200000.00")
    assert by_code["BHTN_EMP"].amount == Decimal("1062000")  # 1% of 106.2M
    assert by_code["BHXH_EMP"].amount == Decimal("3744000")  # 8% of 46.8M
    assert by_code["BHYT_EMP"].amount == Decimal("702000")   # 1.5% of 46.8M
    assert calc.employee_insurance_total == Decimal("5508000")


def test_regional_minimum_wage_floors_2026_and_2027() -> None:
    assert get_statutory_regional_minimum_wage(date(2026, 5, 1), 1) == Decimal("5310000.00")
    assert get_statutory_regional_minimum_wage(date(2027, 1, 1), 1) == Decimal("5700000.00")

    policy = PolicySpec(regional_minimum_wage=Decimal("5310000"))
    ts = _base_timesheet()
    # 5,500,000 passes 2026 Region I (5,310,000) but fails 2027 Region I (5,700,000)
    comp = [
        CompensationSlice(
            active_days=31,
            total_month_days=31,
            base_monthly_salary=Decimal("5500000"),
            insurance_salary_base=Decimal("5500000"),
        )
    ]
    calc_2026 = calculate_payslip(timesheet=ts, comp_slices=comp, policy=policy, period_month=date(2026, 12, 1), region=1)
    assert calc_2026.base_salary_amount == Decimal("5500000")

    with pytest.raises(ValueError, match="399/2026"):
        calculate_payslip(timesheet=ts, comp_slices=comp, policy=policy, period_month=date(2027, 1, 1), region=1)


def test_non_resident_pit_rate_and_formula_note() -> None:
    policy = PolicySpec()
    ts = _base_timesheet(tax_residency="NON_RESIDENT", dependents_count=2)
    comp = [
        CompensationSlice(
            active_days=30,
            total_month_days=30,
            base_monthly_salary=Decimal("20000000"),
            insurance_salary_base=Decimal("20000000"),
        )
    ]
    calc = calculate_payslip(timesheet=ts, comp_slices=comp, policy=policy, period_month=date(2026, 6, 1))
    assert calc.pit_amount == Decimal("4000000")  # flat 20%
    pit_line = next(ln for ln in calc.lines if ln.code == "PIT")
    assert "không cư trú" in pit_line.formula_note.lower()
    assert "Giảm trừ bản thân" not in pit_line.formula_note

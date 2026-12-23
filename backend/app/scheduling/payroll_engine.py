"""Pure Decimal Payroll Calculation Engine (Section 3.7.2 — Vietnam Labor Code 2019, Decree 145/2020, Decree 293/2025, Decree 399/2026)."""

from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

ZERO = Decimal("0")
SIXTY = Decimal("60")
BHTN_CAP_MULTIPLIER = Decimal("20")

# Nghị định 293/2025/NĐ-CP (hiệu lực từ 01/01/2026)
REGIONAL_MIN_WAGE_2026: dict[int, Decimal] = {
    1: Decimal("5310000.00"),
    2: Decimal("4730000.00"),
    3: Decimal("4140000.00"),
    4: Decimal("3700000.00"),
}

# Nghị định 399/2026/NĐ-CP (hiệu lực từ 01/01/2027)
REGIONAL_MIN_WAGE_2027: dict[int, Decimal] = {
    1: Decimal("5700000.00"),
    2: Decimal("5080000.00"),
    3: Decimal("4450000.00"),
    4: Decimal("4040000.00"),
}


def get_statutory_regional_minimum_wage(period_month: date, region: int = 1) -> Decimal:
    """Return statutory monthly regional minimum wage by period effective date and region (1..4)."""
    if region not in (1, 2, 3, 4):
        raise ValueError("region must be 1, 2, 3, or 4")
    if period_month >= date(2027, 1, 1):
        return REGIONAL_MIN_WAGE_2027[region]
    return REGIONAL_MIN_WAGE_2026[region]


@dataclass(frozen=True)
class PolicySpec:
    ot_weekday_rate: Decimal = Decimal("1.500")
    ot_weekend_rate: Decimal = Decimal("2.000")
    ot_holiday_rate: Decimal = Decimal("3.000")
    night_premium_rate: Decimal = Decimal("0.300")
    night_ot_extra_rate: Decimal = Decimal("0.200")
    bhxh_employee_rate: Decimal = Decimal("0.0800")
    bhyt_employee_rate: Decimal = Decimal("0.0150")
    bhtn_employee_rate: Decimal = Decimal("0.0100")
    bhxh_employer_rate: Decimal = Decimal("0.1750")
    bhyt_employer_rate: Decimal = Decimal("0.0300")
    bhtn_employer_rate: Decimal = Decimal("0.0100")
    insurance_salary_cap: Decimal = Decimal("46800000.00")
    regional_minimum_wage: Decimal = Decimal("5310000.00")
    bhtn_salary_cap: Decimal | None = None
    personal_tax_deduction: Decimal = Decimal("15500000.00")
    dependent_tax_deduction: Decimal = Decimal("6200000.00")
    rounding_unit: Decimal = Decimal("1.00")
    tax_brackets: tuple[dict[str, Any], ...] = (
        {"up_to": 10000000, "rate": 0.05},
        {"up_to": 30000000, "rate": 0.10},
        {"up_to": 60000000, "rate": 0.20},
        {"up_to": 100000000, "rate": 0.30},
        {"up_to": None, "rate": 0.35},
    )

    @property
    def effective_bhtn_salary_cap(self) -> Decimal:
        """Điều 58 Luật Việc làm: trần đóng BHTN = 20 × mức lương tối thiểu vùng."""
        if self.bhtn_salary_cap is not None and self.bhtn_salary_cap > ZERO:
            return self.bhtn_salary_cap
        return self.regional_minimum_wage * BHTN_CAP_MULTIPLIER


@dataclass(frozen=True)
class CompensationSlice:
    active_days: int
    total_month_days: int
    base_monthly_salary: Decimal
    insurance_salary_base: Decimal
    shift_allowance: Decimal = ZERO
    meal_allowance: Decimal = ZERO
    transport_allowance: Decimal = ZERO
    other_taxable_allowance: Decimal = ZERO
    other_nontaxable_allowance: Decimal = ZERO


@dataclass(frozen=True)
class TimesheetInput:
    standard_minutes: int
    regular_minutes: int
    paid_leave_minutes: int
    unpaid_leave_minutes: int
    night_minutes: int
    ot_weekday_minutes: int
    ot_weekend_minutes: int
    ot_holiday_minutes: int
    ot_night_weekday_minutes: int
    ot_night_weekend_minutes: int
    ot_night_holiday_minutes: int
    dependents_count: int = 0
    tax_residency: str = "RESIDENT"
    social_insurance_eligible: bool = True
    health_insurance_eligible: bool = True
    unemployment_insurance_eligible: bool = True


@dataclass(frozen=True)
class PayslipLineSpec:
    line_order: int
    category: str
    code: str
    label: str
    quantity: Decimal
    unit: str
    rate: Decimal
    amount: Decimal
    unrounded_amount: Decimal
    is_taxable: bool
    formula_note: str


@dataclass(frozen=True)
class PayslipCalculation:
    base_salary_amount: Decimal
    ot_amount: Decimal
    night_premium_amount: Decimal
    allowance_amount: Decimal
    gross_income: Decimal
    employee_insurance_total: Decimal
    employer_insurance_total: Decimal
    taxable_income: Decimal
    pit_amount: Decimal
    other_deductions: Decimal
    net_pay: Decimal
    unrounded_net_pay: Decimal
    lines: list[PayslipLineSpec] = field(default_factory=list)


def _round_money(value: Decimal, unit: Decimal) -> Decimal:
    if unit <= ZERO:
        return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return (value / unit).quantize(Decimal("1"), rounding=ROUND_HALF_UP) * unit


def _compute_progressive_pit(taxable_income: Decimal, brackets: tuple[dict[str, Any], ...]) -> Decimal:
    if taxable_income <= ZERO:
        return ZERO
    if not brackets:
        raise ValueError("Payroll policy has empty progressive tax_brackets")
    tax = ZERO
    prev_cap = ZERO
    for br in brackets:
        cap = Decimal(str(br["up_to"])) if br.get("up_to") is not None else None
        rate = Decimal(str(br["rate"]))
        if cap is None:
            tax += (taxable_income - prev_cap) * rate
            break
        if taxable_income <= cap:
            tax += (taxable_income - prev_cap) * rate
            break
        tax += (cap - prev_cap) * rate
        prev_cap = cap
    return tax


def calculate_payslip(
    *,
    timesheet: TimesheetInput,
    comp_slices: list[CompensationSlice],
    policy: PolicySpec,
    period_month: date | None = None,
    region: int = 1,
) -> PayslipCalculation:
    if not comp_slices:
        raise ValueError("Employee has no active compensation_terms for this payroll period")
    if timesheet.standard_minutes <= 0:
        raise ValueError("standard_minutes must be positive")

    total_active_days = sum(sl.active_days for sl in comp_slices)
    if total_active_days <= 0:
        raise ValueError("Total active_days in compensation slices must be positive")
    for sl in comp_slices:
        if sl.active_days < 0 or sl.total_month_days <= 0:
            raise ValueError("Invalid active_days or total_month_days in compensation slice")

    # Weight full-month reference salary & insurance base by active_days / total_active_days
    # so mid-month joiners/leavers are NOT double-prorated and hourly_rate stays exact.
    # Fixed monthly allowances are prorated once by active_days / total_month_days.
    weighted_base = ZERO
    weighted_ins_base = ZERO
    shift_allow = ZERO
    meal_allow = ZERO
    transport_allow = ZERO
    other_tax_allow = ZERO
    other_nontax_allow = ZERO

    for sl in comp_slices:
        active_weight = Decimal(sl.active_days) / Decimal(total_active_days)
        month_weight = Decimal(sl.active_days) / Decimal(sl.total_month_days)
        weighted_base += sl.base_monthly_salary * active_weight
        weighted_ins_base += sl.insurance_salary_base * active_weight
        shift_allow += sl.shift_allowance * month_weight
        meal_allow += sl.meal_allowance * month_weight
        transport_allow += sl.transport_allowance * month_weight
        other_tax_allow += sl.other_taxable_allowance * month_weight
        other_nontax_allow += sl.other_nontaxable_allowance * month_weight

    # Validate statutory regional minimum wage floor (NĐ 293/2025 for 2026 & NĐ 399/2026 for 2027)
    if period_month is not None:
        statutory_floor = get_statutory_regional_minimum_wage(period_month, region)
        min_wage_floor = max(policy.regional_minimum_wage, statutory_floor)
        decree_label = "NĐ 399/2026/NĐ-CP" if period_month >= date(2027, 1, 1) else "NĐ 293/2025/NĐ-CP"
    else:
        min_wage_floor = policy.regional_minimum_wage
        decree_label = "NĐ 293/2025/NĐ-CP"

    if min_wage_floor > ZERO and weighted_base < min_wage_floor:
        raise ValueError(
            f"Lương cơ bản tháng ({weighted_base:,.0f} VND) thấp hơn mức lương tối thiểu vùng "
            f"({min_wage_floor:,.0f} VND theo {decree_label})."
        )

    standard_hours = Decimal(timesheet.standard_minutes) / SIXTY
    hourly_rate = weighted_base / standard_hours

    lines: list[PayslipLineSpec] = []
    order = 1

    # 1. Base monthly salary prorated once by actual paid regular + paid leave minutes (capped at 100% of month)
    paid_regular_mins = min(timesheet.standard_minutes, timesheet.regular_minutes + timesheet.paid_leave_minutes)
    paid_ratio = Decimal(paid_regular_mins) / Decimal(timesheet.standard_minutes)
    base_unrounded = weighted_base * paid_ratio
    base_rounded = _round_money(base_unrounded, policy.rounding_unit)
    lines.append(PayslipLineSpec(
        line_order=order, category="EARNING", code="BASE_SALARY",
        label="Lương cơ bản theo công hưởng lương",
        quantity=paid_ratio.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP),
        unit="MONTH", rate=weighted_base.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        amount=base_rounded, unrounded_amount=base_unrounded.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP),
        is_taxable=True,
        formula_note=f"{paid_regular_mins}/{timesheet.standard_minutes} phút chuẩn × {weighted_base:,.0f}",
    ))
    order += 1

    # 2. Regular night shift premium (+30%)
    night_hours = Decimal(timesheet.night_minutes) / SIXTY
    night_unrounded = night_hours * hourly_rate * policy.night_premium_rate
    night_rounded = _round_money(night_unrounded, policy.rounding_unit)
    if timesheet.night_minutes > 0:
        lines.append(PayslipLineSpec(
            line_order=order, category="NIGHT_PREMIUM", code="NIGHT_PREMIUM",
            label="Phụ cấp làm đêm (22:00–06:00)",
            quantity=night_hours.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP),
            unit="HOUR", rate=(hourly_rate * policy.night_premium_rate).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
            amount=night_rounded, unrounded_amount=night_unrounded.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP),
            is_taxable=False,  # Night shift differential exempt per PIT guidance
            formula_note=f"{night_hours:.2f}h × {hourly_rate:,.0f} × {policy.night_premium_rate}",
        ))
        order += 1

    # 3. OT components (Decree 145/2020 Art. 55-57)
    # Night OT multiplier = base_ot_rate + night_premium_rate (0.30) + night_ot_extra_rate (0.20) * daytime_base_multiplier
    ot_specs = [
        ("OT_WEEKDAY", "Tăng ca ngày thường (150%)", timesheet.ot_weekday_minutes, policy.ot_weekday_rate),
        ("OT_WEEKEND", "Tăng ca ngày nghỉ hàng tuần (200%)", timesheet.ot_weekend_minutes, policy.ot_weekend_rate),
        ("OT_HOLIDAY", "Tăng ca ngày lễ/Tết (300%)", timesheet.ot_holiday_minutes, policy.ot_holiday_rate),
        (
            "OT_NIGHT_WEEKDAY",
            "Tăng ca ban đêm ngày thường (NĐ 145 Đ.57)",
            timesheet.ot_night_weekday_minutes,
            policy.ot_weekday_rate + policy.night_premium_rate + policy.night_ot_extra_rate * Decimal("1.0"),
        ),
        (
            "OT_NIGHT_WEEKEND",
            "Tăng ca ban đêm ngày nghỉ tuần (NĐ 145 Đ.57)",
            timesheet.ot_night_weekend_minutes,
            policy.ot_weekend_rate + policy.night_premium_rate + policy.night_ot_extra_rate * policy.ot_weekend_rate,
        ),
        (
            "OT_NIGHT_HOLIDAY",
            "Tăng ca ban đêm ngày lễ (NĐ 145 Đ.57)",
            timesheet.ot_night_holiday_minutes,
            policy.ot_holiday_rate + policy.night_premium_rate + policy.night_ot_extra_rate * policy.ot_holiday_rate,
        ),
    ]

    ot_total_rounded = ZERO
    ot_total_unrounded = ZERO
    ot_taxable_base = ZERO  # Only 100% base portion of OT is taxable; excess differential is PIT-exempt
    for code, label, mins, mult in ot_specs:
        if mins <= 0:
            continue
        hrs = Decimal(mins) / SIXTY
        amt_unrounded = hrs * hourly_rate * mult
        amt_rounded = _round_money(amt_unrounded, policy.rounding_unit)
        ot_total_rounded += amt_rounded
        ot_total_unrounded += amt_unrounded
        ot_taxable_base += hrs * hourly_rate
        lines.append(PayslipLineSpec(
            line_order=order, category="OT", code=code, label=label,
            quantity=hrs.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP),
            unit="HOUR", rate=(hourly_rate * mult).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
            amount=amt_rounded, unrounded_amount=amt_unrounded.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP),
            is_taxable=True,
            formula_note=f"{hrs:.2f}h × {hourly_rate:,.0f} × {mult:.2f} (miễn thuế phần chênh lệch >100%)",
        ))
        order += 1

    # 4. Allowances
    allowances = [
        ("ALLOW_SHIFT", "Phụ cấp ca", shift_allow, True),
        ("ALLOW_MEAL", "Phụ cấp ăn ca", meal_allow, False),
        ("ALLOW_TRANSPORT", "Phụ cấp đi lại", transport_allow, True),
        ("ALLOW_OTHER_TAX", "Phụ cấp chịu thuế khác", other_tax_allow, True),
        ("ALLOW_OTHER_NONTAX", "Phụ cấp không chịu thuế khác", other_nontax_allow, False),
    ]
    allowance_total_rounded = ZERO
    allowance_total_unrounded = ZERO
    taxable_allowances = ZERO
    for code, label, val, is_taxable in allowances:
        if val <= ZERO:
            continue
        r_val = _round_money(val, policy.rounding_unit)
        allowance_total_rounded += r_val
        allowance_total_unrounded += val
        if is_taxable:
            taxable_allowances += r_val
        lines.append(PayslipLineSpec(
            line_order=order, category="ALLOWANCE", code=code, label=label,
            quantity=Decimal("1"), unit="MONTH", rate=r_val,
            amount=r_val, unrounded_amount=val.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP),
            is_taxable=is_taxable,
            formula_note="Theo điều khoản lương hiệu lực",
        ))
        order += 1

    gross_income = base_rounded + ot_total_rounded + night_rounded + allowance_total_rounded
    gross_unrounded = base_unrounded + ot_total_unrounded + night_unrounded + allowance_total_unrounded

    # 5. Mandatory Insurance (Employee & Employer separated; Employer NEVER deducted from net)
    # BHXH & BHYT cap = insurance_salary_cap (20 × mức tham chiếu/lương cơ sở)
    # BHTN cap = 20 × regional_minimum_wage (Điều 58 Luật Việc làm)
    capped_bhxh_bhyt = min(weighted_ins_base, policy.insurance_salary_cap)
    bhtn_cap = (
        policy.bhtn_salary_cap
        if policy.bhtn_salary_cap is not None and policy.bhtn_salary_cap > ZERO
        else min_wage_floor * BHTN_CAP_MULTIPLIER
    )
    capped_bhtn = min(weighted_ins_base, bhtn_cap)

    emp_ins_total = ZERO
    emp_ins_unrounded = ZERO
    empr_ins_total = ZERO

    ins_items = [
        ("BHXH", "Bảo hiểm xã hội", timesheet.social_insurance_eligible, policy.bhxh_employee_rate, policy.bhxh_employer_rate, capped_bhxh_bhyt),
        ("BHYT", "Bảo hiểm y tế", timesheet.health_insurance_eligible, policy.bhyt_employee_rate, policy.bhyt_employer_rate, capped_bhxh_bhyt),
        ("BHTN", "Bảo hiểm thất nghiệp", timesheet.unemployment_insurance_eligible, policy.bhtn_employee_rate, policy.bhtn_employer_rate, capped_bhtn),
    ]
    for code, label, eligible, emp_rate, empr_rate, ins_base in ins_items:
        if not eligible or ins_base <= ZERO:
            continue
        e_unr = ins_base * emp_rate
        e_rnd = _round_money(e_unr, policy.rounding_unit)
        emp_ins_total += e_rnd
        emp_ins_unrounded += e_unr
        lines.append(PayslipLineSpec(
            line_order=order, category="INSURANCE_EMP", code=f"{code}_EMP",
            label=f"{label} NLĐ ({emp_rate * 100:.1f}%)",
            quantity=emp_rate, unit="RATE", rate=ins_base.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
            amount=e_rnd, unrounded_amount=e_unr.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP),
            is_taxable=False,
            formula_note=f"Căn cứ đóng {code}: {ins_base:,.0f} × {emp_rate * 100:.1f}%",
        ))
        order += 1

        er_unr = ins_base * empr_rate
        er_rnd = _round_money(er_unr, policy.rounding_unit)
        empr_ins_total += er_rnd
        lines.append(PayslipLineSpec(
            line_order=order, category="INSURANCE_EMPLOYER", code=f"{code}_EMPLOYER",
            label=f"{label} DN đóng ({empr_rate * 100:.1f}% — không trừ vào thực lĩnh)",
            quantity=empr_rate, unit="RATE", rate=ins_base.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
            amount=er_rnd, unrounded_amount=er_unr.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP),
            is_taxable=False,
            formula_note=f"Chi phí DN ({code}): {ins_base:,.0f} × {empr_rate * 100:.1f}%",
        ))
        order += 1

    # 6. Personal Income Tax (2026 deductions: 15.5M personal + 6.2M/dependent)
    taxable_gross = base_rounded + _round_money(ot_taxable_base, policy.rounding_unit) + taxable_allowances
    if timesheet.tax_residency == "NON_RESIDENT":
        taxable_income = max(ZERO, taxable_gross)
        pit_unrounded = taxable_income * Decimal("0.20")
        pit_formula_note = (
            f"Cá nhân không cư trú: 20% × thu nhập chịu thuế {taxable_income:,.0f} "
            "(không áp dụng giảm trừ gia cảnh)"
        )
    else:
        family_deductions = policy.personal_tax_deduction + Decimal(timesheet.dependents_count) * policy.dependent_tax_deduction
        taxable_income = max(ZERO, taxable_gross - emp_ins_total - family_deductions)
        pit_unrounded = _compute_progressive_pit(taxable_income, policy.tax_brackets)
        pit_formula_note = (
            f"Thu nhập tính thuế {taxable_income:,.0f} "
            f"(Giảm trừ bản thân {policy.personal_tax_deduction:,.0f} + {timesheet.dependents_count} NPT × {policy.dependent_tax_deduction:,.0f})"
        )

    pit_rounded = _round_money(pit_unrounded, policy.rounding_unit)
    lines.append(PayslipLineSpec(
        line_order=order, category="TAX", code="PIT",
        label="Thuế TNCN khấu trừ",
        quantity=Decimal("1"), unit="MONTH", rate=taxable_income.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        amount=pit_rounded, unrounded_amount=pit_unrounded.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP),
        is_taxable=False,
        formula_note=pit_formula_note,
    ))

    net_pay = gross_income - emp_ins_total - pit_rounded
    unrounded_net = gross_unrounded - emp_ins_unrounded - pit_unrounded

    return PayslipCalculation(
        base_salary_amount=base_rounded,
        ot_amount=ot_total_rounded,
        night_premium_amount=night_rounded,
        allowance_amount=allowance_total_rounded,
        gross_income=gross_income,
        employee_insurance_total=emp_ins_total,
        employer_insurance_total=empr_ins_total,
        taxable_income=taxable_income.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        pit_amount=pit_rounded,
        other_deductions=ZERO,
        net_pay=net_pay,
        unrounded_net_pay=unrounded_net.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP),
        lines=lines,
    )

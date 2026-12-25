from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

PayrollRunKind = Literal["REGULAR", "ADJUSTMENT"]


class CompensationTermCreate(BaseModel):
    employee_id: UUID
    effective_from: date
    effective_to: date | None = None
    base_monthly_salary: Decimal = Field(ge=0)
    insurance_salary_base: Decimal = Field(ge=0)
    shift_allowance: Decimal = Field(default=Decimal("0"), ge=0)
    meal_allowance: Decimal = Field(default=Decimal("0"), ge=0)
    transport_allowance: Decimal = Field(default=Decimal("0"), ge=0)
    other_taxable_allowance: Decimal = Field(default=Decimal("0"), ge=0)
    other_nontaxable_allowance: Decimal = Field(default=Decimal("0"), ge=0)
    currency: str = Field(default="VND", max_length=8)
    bank_account_masked: str | None = Field(default=None, max_length=64)
    tax_code_masked: str | None = Field(default=None, max_length=64)
    note: str | None = None

    @model_validator(mode="after")
    def validate_dates(self):
        if self.effective_to is not None and self.effective_to < self.effective_from:
            raise ValueError("effective_to must be >= effective_from")
        return self


class CompensationTermOut(CompensationTermCreate):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    created_at: datetime


class EmployeeAccrualOut(BaseModel):
    month: date
    timesheet_status: str | None
    standard_minutes: int | None
    recorded_minutes: int | None
    paid_leave_minutes: int | None
    night_minutes: int | None
    overtime_minutes: int | None
    unresolved_anomalies: int | None
    base_accrued_vnd: Decimal | None
    estimate_note: str


class PayrollPolicyOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    code: str
    name: str
    effective_from: date
    effective_to: date | None
    ot_weekday_rate: Decimal
    ot_weekend_rate: Decimal
    ot_holiday_rate: Decimal
    night_premium_rate: Decimal
    night_ot_extra_rate: Decimal
    bhxh_employee_rate: Decimal
    bhyt_employee_rate: Decimal
    bhtn_employee_rate: Decimal
    insurance_salary_cap: Decimal
    regional_minimum_wage: Decimal
    bhtn_salary_cap: Decimal
    personal_tax_deduction: Decimal
    dependent_tax_deduction: Decimal
    rounding_unit: Decimal
    is_active: bool


class PayrollPeriodCreate(BaseModel):
    period_month: date
    timesheet_period_id: UUID
    policy_id: UUID | None = None
    note: str | None = None

    @model_validator(mode="after")
    def check_first_day(self):
        if self.period_month.day != 1:
            raise ValueError("period_month must be the 1st day of the month")
        return self


class PayrollPeriodOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    period_month: date
    timesheet_period_id: UUID
    policy_id: UUID
    status: str
    revision: int
    finalized_by: UUID | None
    finalized_at: datetime | None
    paid_by: UUID | None
    paid_at: datetime | None
    payment_reference: str | None
    note: str | None
    created_at: datetime


class PayrollRunAction(BaseModel):
    revision: int = Field(ge=1)
    note: str | None = None
    payment_reference: str | None = None


class PayrollRunOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    payroll_period_id: UUID
    run_no: int
    run_kind: PayrollRunKind
    reference_run_id: UUID | None
    status: str
    total_gross: Decimal
    total_net: Decimal
    total_employer_insurance: Decimal
    approved_by: UUID | None
    approved_at: datetime | None
    note: str | None
    created_at: datetime


class PayslipLineOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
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
    formula_note: str | None


class PayslipOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    payroll_run_id: UUID
    payroll_period_id: UUID
    employee_id: UUID
    status: str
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
    calculation_snapshot: dict[str, Any] = Field(default_factory=dict)
    lines: list[PayslipLineOut] = Field(default_factory=list)

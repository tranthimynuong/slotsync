from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    Numeric,
    SmallInteger,
    Text,
    func,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import SCHEMA_NAME, Base, CreatedAtMixin, TimestampMixin, UUIDMixin


class EmploymentTerm(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "employment_terms"

    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="RESTRICT"), nullable=False
    )
    contract_type: Mapped[str] = mapped_column(Text, nullable=False, default="INDEFINITE")
    effective_from: Mapped[date] = mapped_column(Date, nullable=False)
    effective_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    standard_daily_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=480)
    shift_break_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=60)
    max_regular_shift_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=660)
    weekly_rest_weekday: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=7)
    is_paid_break: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    dependents_count: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0)
    tax_residency: Mapped[str] = mapped_column(Text, nullable=False, default="RESIDENT")
    social_insurance_eligible: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    health_insurance_eligible: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    unemployment_insurance_eligible: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )


class CompensationTerm(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "compensation_terms"

    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="RESTRICT"), nullable=False
    )
    effective_from: Mapped[date] = mapped_column(Date, nullable=False)
    effective_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    base_monthly_salary: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    insurance_salary_base: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    shift_allowance: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    meal_allowance: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    transport_allowance: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    other_taxable_allowance: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    other_nontaxable_allowance: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    currency: Mapped[str] = mapped_column(Text, nullable=False, default="VND")
    bank_account_masked: Mapped[str | None] = mapped_column(Text, nullable=True)
    tax_code_masked: Mapped[str | None] = mapped_column(Text, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )


class AttendanceEvent(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "attendance_events"

    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="RESTRICT"), nullable=False
    )
    event_type: Mapped[str] = mapped_column(Text, nullable=False)  # CHECK_IN | CHECK_OUT
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    source: Mapped[str] = mapped_column(Text, nullable=False, default="HR_MANUAL")
    external_event_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    device_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    shift_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.shift_instances.id", ondelete="SET NULL"), nullable=True
    )
    module_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.modules.id", ondelete="SET NULL"), nullable=True
    )
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    raw_payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    risk_score: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    risk_level: Mapped[str] = mapped_column(Text, nullable=False, default="LOW")
    fraud_flags: Mapped[list[str]] = mapped_column(ARRAY(Text), nullable=False, default=list)
    device_hash: Mapped[str | None] = mapped_column(Text, nullable=True)
    coord_hash: Mapped[str | None] = mapped_column(Text, nullable=True)
    gate_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.attendance_gates.id", ondelete="SET NULL"), nullable=True
    )
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )


class AttendanceGeofence(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "attendance_geofences"

    name: Mapped[str] = mapped_column(Text, nullable=False)
    latitude: Mapped[float] = mapped_column(nullable=False)
    longitude: Mapped[float] = mapped_column(nullable=False)
    radius_m: Mapped[int] = mapped_column(Integer, nullable=False)
    boundary: Mapped[list[list[float]] | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    max_accuracy_m: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    edge_tolerance_m: Mapped[int] = mapped_column(Integer, nullable=False, default=20)
    allowed_cidrs: Mapped[list[str]] = mapped_column(ARRAY(Text), nullable=False, default=list)
    network_mode: Mapped[str] = mapped_column(Text, nullable=False, default="SIGNAL")
    require_gate_qr: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    qr_window_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=30)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class AttendanceGate(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "attendance_gates"

    geofence_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.attendance_geofences.id", ondelete="CASCADE"), nullable=False
    )
    gate_code: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    secret_key: Mapped[str] = mapped_column(Text, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class DataPrivacyConsent(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "data_privacy_consents"

    user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="CASCADE"), nullable=False
    )
    purpose: Mapped[str] = mapped_column(Text, nullable=False)
    is_sensitive_data: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    policy_version: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False)  # GRANTED | WITHDRAWN
    consent_text_snapshot: Mapped[str] = mapped_column(Text, nullable=False)
    ip_address: Mapped[str | None] = mapped_column(Text, nullable=True)
    user_agent: Mapped[str | None] = mapped_column(Text, nullable=True)


class TimesheetPeriod(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "timesheet_periods"

    period_month: Mapped[date] = mapped_column(Date, nullable=False, unique=True)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="OPEN")  # OPEN | REVIEW | APPROVED | LOCKED
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    submitted_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    approved_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    return_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    locked_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )
    locked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )


class TimesheetPeriodHistory(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "timesheet_period_history"

    period_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.timesheet_periods.id", ondelete="CASCADE"), nullable=False
    )
    action: Mapped[str] = mapped_column(Text, nullable=False)
    from_status: Mapped[str | None] = mapped_column(Text, nullable=True)
    to_status: Mapped[str] = mapped_column(Text, nullable=False)
    actor_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )
    note: Mapped[str | None] = mapped_column(Text, nullable=True)


class AttendanceEntry(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "attendance_entries"

    period_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.timesheet_periods.id", ondelete="RESTRICT"), nullable=False
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="RESTRICT"), nullable=False
    )
    work_date: Mapped[date] = mapped_column(Date, nullable=False)
    shift_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.shift_instances.id", ondelete="SET NULL"), nullable=True
    )
    assignment_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.assignments.id", ondelete="SET NULL"), nullable=True
    )
    check_in_event_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.attendance_events.id", ondelete="SET NULL"), nullable=True
    )
    check_out_event_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.attendance_events.id", ondelete="SET NULL"), nullable=True
    )
    check_in_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    check_out_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    scheduled_start_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    scheduled_end_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    scheduled_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    break_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    actual_worked_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    regular_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    night_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ot_weekday_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ot_weekend_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ot_holiday_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ot_night_weekday_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ot_night_weekend_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ot_night_holiday_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    pending_ot_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ot_approved: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    ot_confirmed_by_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )
    ot_confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    paid_leave_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    unpaid_leave_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    late_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    early_leave_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    anomaly_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    anomaly_resolved: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    resolution_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    confirmed_by_lead_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )
    confirmed_by_lead_role: Mapped[str | None] = mapped_column(Text, nullable=True)
    confirmed_by_lead_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    confirmed_by_manager_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )
    confirmed_by_manager_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class AttendanceAdjustment(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "attendance_adjustments"

    entry_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.attendance_entries.id", ondelete="SET NULL"), nullable=True
    )
    period_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.timesheet_periods.id", ondelete="RESTRICT"), nullable=True
    )
    shift_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.shift_instances.id", ondelete="SET NULL"), nullable=True
    )
    module_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.modules.id", ondelete="SET NULL"), nullable=True
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="RESTRICT"), nullable=False
    )
    work_date: Mapped[date] = mapped_column(Date, nullable=False)
    requested_check_in: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    requested_check_out: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="PENDING")
    is_post_lock: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    delta_regular_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    delta_ot_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    delta_breakdown: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    applied_period_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.timesheet_periods.id", ondelete="SET NULL"), nullable=True
    )
    requested_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="RESTRICT"), nullable=False
    )
    reviewed_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    review_note: Mapped[str | None] = mapped_column(Text, nullable=True)


class TimesheetLine(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "timesheet_lines"

    period_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.timesheet_periods.id", ondelete="RESTRICT"), nullable=False
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="RESTRICT"), nullable=False
    )
    standard_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    actual_worked_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    regular_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    paid_leave_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    unpaid_leave_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    night_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ot_weekday_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ot_weekend_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ot_holiday_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ot_night_weekday_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ot_night_weekend_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ot_night_holiday_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    late_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    early_leave_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    pending_ot_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    unresolved_anomalies: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    snapshot_meta: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)


class PayrollPolicy(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "payroll_policies"

    code: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    effective_from: Mapped[date] = mapped_column(Date, nullable=False)
    effective_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    ot_weekday_rate: Mapped[Decimal] = mapped_column(Numeric(5, 3), nullable=False, default=Decimal("1.500"))
    ot_weekend_rate: Mapped[Decimal] = mapped_column(Numeric(5, 3), nullable=False, default=Decimal("2.000"))
    ot_holiday_rate: Mapped[Decimal] = mapped_column(Numeric(5, 3), nullable=False, default=Decimal("3.000"))
    night_premium_rate: Mapped[Decimal] = mapped_column(Numeric(5, 3), nullable=False, default=Decimal("0.300"))
    night_ot_extra_rate: Mapped[Decimal] = mapped_column(Numeric(5, 3), nullable=False, default=Decimal("0.200"))
    bhxh_employee_rate: Mapped[Decimal] = mapped_column(Numeric(5, 4), nullable=False, default=Decimal("0.0800"))
    bhyt_employee_rate: Mapped[Decimal] = mapped_column(Numeric(5, 4), nullable=False, default=Decimal("0.0150"))
    bhtn_employee_rate: Mapped[Decimal] = mapped_column(Numeric(5, 4), nullable=False, default=Decimal("0.0100"))
    bhxh_employer_rate: Mapped[Decimal] = mapped_column(Numeric(5, 4), nullable=False, default=Decimal("0.1750"))
    bhyt_employer_rate: Mapped[Decimal] = mapped_column(Numeric(5, 4), nullable=False, default=Decimal("0.0300"))
    bhtn_employer_rate: Mapped[Decimal] = mapped_column(Numeric(5, 4), nullable=False, default=Decimal("0.0100"))
    insurance_salary_cap: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("46800000.00"))
    personal_tax_deduction: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("15500000.00"))
    dependent_tax_deduction: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("6200000.00"))
    rounding_unit: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False, default=Decimal("1.00"))
    tax_brackets: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False, default=list)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )


class PayrollPeriod(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "payroll_periods"

    period_month: Mapped[date] = mapped_column(Date, nullable=False, unique=True)
    timesheet_period_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.timesheet_periods.id", ondelete="RESTRICT"), nullable=False
    )
    policy_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.payroll_policies.id", ondelete="RESTRICT"), nullable=False
    )
    status: Mapped[str] = mapped_column(Text, nullable=False, default="DRAFT")
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    finalized_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )
    finalized_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    paid_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    payment_reference: Mapped[str | None] = mapped_column(Text, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )


class PayrollRun(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "payroll_runs"

    payroll_period_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.payroll_periods.id", ondelete="RESTRICT"), nullable=False
    )
    run_no: Mapped[int] = mapped_column(Integer, nullable=False)
    run_kind: Mapped[str] = mapped_column(Text, nullable=False, default="REGULAR")
    reference_run_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.payroll_runs.id", ondelete="RESTRICT"), nullable=True
    )
    status: Mapped[str] = mapped_column(Text, nullable=False, default="DRAFT")
    input_snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    total_gross: Mapped[Decimal] = mapped_column(Numeric(16, 2), nullable=False, default=Decimal("0"))
    total_net: Mapped[Decimal] = mapped_column(Numeric(16, 2), nullable=False, default=Decimal("0"))
    total_employer_insurance: Mapped[Decimal] = mapped_column(Numeric(16, 2), nullable=False, default=Decimal("0"))
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )
    approved_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"), nullable=True
    )
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)

    payslips = relationship("Payslip", back_populates="payroll_run")


class Payslip(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "payslips"

    payroll_run_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.payroll_runs.id", ondelete="RESTRICT"), nullable=False
    )
    payroll_period_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.payroll_periods.id", ondelete="RESTRICT"), nullable=False
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="RESTRICT"), nullable=False
    )
    status: Mapped[str] = mapped_column(Text, nullable=False, default="DRAFT")
    base_salary_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    ot_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    night_premium_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    allowance_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    gross_income: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    employee_insurance_total: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    employer_insurance_total: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    taxable_income: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    pit_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    other_deductions: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    net_pay: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    unrounded_net_pay: Mapped[Decimal] = mapped_column(Numeric(16, 4), nullable=False, default=Decimal("0"))
    calculation_snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)

    payroll_run = relationship("PayrollRun", back_populates="payslips")
    lines = relationship("PayslipLine", back_populates="payslip", cascade="all, delete-orphan", order_by="PayslipLine.line_order")


class PayslipLine(Base, UUIDMixin):
    __tablename__ = "payslip_lines"

    payslip_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.payslips.id", ondelete="CASCADE"), nullable=False
    )
    line_order: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0)
    category: Mapped[str] = mapped_column(Text, nullable=False)
    code: Mapped[str] = mapped_column(Text, nullable=False)
    label: Mapped[str] = mapped_column(Text, nullable=False)
    quantity: Mapped[Decimal] = mapped_column(Numeric(12, 4), nullable=False, default=Decimal("1"))
    unit: Mapped[str] = mapped_column(Text, nullable=False, default="MONTH")
    rate: Mapped[Decimal] = mapped_column(Numeric(14, 4), nullable=False, default=Decimal("0"))
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=Decimal("0"))
    unrounded_amount: Mapped[Decimal] = mapped_column(Numeric(16, 4), nullable=False, default=Decimal("0"))
    is_taxable: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    formula_note: Mapped[str | None] = mapped_column(Text, nullable=True)

    payslip = relationship("Payslip", back_populates="lines")

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


class EmploymentTermCreate(BaseModel):
    employee_id: UUID
    contract_type: str = Field(default="INDEFINITE")
    effective_from: date
    effective_to: date | None = None
    standard_daily_minutes: int = Field(default=480, ge=240, le=720)
    shift_break_minutes: int = Field(default=30, ge=0, le=180)
    max_regular_shift_minutes: int = Field(default=480, ge=240, le=720)
    weekly_rest_weekday: int = Field(default=7, ge=1, le=7)
    is_paid_break: bool = True
    dependents_count: int = Field(default=0, ge=0, le=20)
    tax_residency: str = Field(default="RESIDENT")
    social_insurance_eligible: bool = True
    health_insurance_eligible: bool = True
    unemployment_insurance_eligible: bool = True
    note: str | None = None

    @model_validator(mode="after")
    def validate_dates(self):
        if self.effective_to is not None and self.effective_to < self.effective_from:
            raise ValueError("effective_to must be >= effective_from")
        if self.contract_type not in {"PROBATION", "FIXED_TERM", "INDEFINITE", "PART_TIME"}:
            raise ValueError("Invalid contract_type")
        if self.tax_residency not in {"RESIDENT", "NON_RESIDENT"}:
            raise ValueError("Invalid tax_residency")
        return self


class EmploymentTermOut(EmploymentTermCreate):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    created_at: datetime


class AttendanceEventCreate(BaseModel):
    employee_id: UUID
    event_type: Literal["CHECK_IN", "CHECK_OUT"]
    occurred_at: datetime
    source: Literal["HR_MANUAL", "IMPORT_CSV", "DEVICE", "ADJUSTMENT"] = "HR_MANUAL"
    external_event_id: str | None = Field(default=None, max_length=128)
    device_code: str | None = Field(default=None, max_length=64)
    note: str | None = None

    @model_validator(mode="after")
    def validate_tz(self):
        if self.occurred_at.tzinfo is None or self.occurred_at.utcoffset() is None:
            raise ValueError("occurred_at must include a timezone")
        return self


class AttendanceEventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    employee_id: UUID
    event_type: str
    occurred_at: datetime
    source: str
    external_event_id: str | None = None
    device_code: str | None = None
    shift_id: UUID | None = None
    module_id: UUID | None = None
    note: str | None = None
    created_at: datetime


class FingerprintEventRow(BaseModel):
    employee_id: UUID | None = None
    emp_code: str | None = Field(default=None, max_length=32)
    event_type: Literal["CHECK_IN", "CHECK_OUT"]
    occurred_at: datetime
    device_code: str = Field(min_length=1, max_length=64)
    external_event_id: str | None = Field(default=None, max_length=128)
    note: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def validate_row(self):
        if self.employee_id is None and (not self.emp_code or not self.emp_code.strip()):
            raise ValueError("Cần cung cấp employee_id hoặc emp_code")
        if self.occurred_at.tzinfo is None or self.occurred_at.utcoffset() is None:
            raise ValueError("occurred_at must include a timezone")
        return self


class FingerprintImportRequest(BaseModel):
    source: Literal["DEVICE", "IMPORT_CSV"] = "DEVICE"
    events: list[FingerprintEventRow] = Field(min_length=1, max_length=5000)


class FingerprintImportError(BaseModel):
    row_index: int
    external_event_id: str | None = None
    emp_code: str | None = None
    message: str


class FingerprintImportResult(BaseModel):
    imported_count: int
    skipped_duplicates: int
    errors: list[FingerprintImportError] = Field(default_factory=list)


class TimesheetPeriodCreate(BaseModel):
    period_month: date
    note: str | None = None

    @model_validator(mode="after")
    def check_first_day(self):
        if self.period_month.day != 1:
            raise ValueError("period_month must be the 1st day of the month")
        return self


class TimesheetPeriodAction(BaseModel):
    revision: int = Field(ge=1)
    note: str | None = None


class TimesheetPeriodReturn(BaseModel):
    revision: int = Field(ge=1)
    reason: str = Field(min_length=3, max_length=500)

    @model_validator(mode="after")
    def validate_reason(self):
        if not self.reason.strip():
            raise ValueError("reason must not be blank")
        return self


class TimesheetPeriodHistoryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    period_id: UUID
    action: str
    from_status: str | None = None
    to_status: str
    actor_user_id: UUID | None = None
    note: str | None = None
    created_at: datetime


class TimesheetPeriodOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    period_month: date
    status: str
    revision: int
    submitted_by: UUID | None = None
    submitted_at: datetime | None = None
    approved_by: UUID | None = None
    approved_at: datetime | None = None
    return_reason: str | None = None
    locked_by: UUID | None = None
    locked_at: datetime | None = None
    note: str | None = None
    created_at: datetime


class TimesheetPeriodBlocker(BaseModel):
    code: str
    message: str
    count: int = 0


class TimesheetPeriodReadinessOut(BaseModel):
    period_id: UUID
    status: str
    reconciled: bool
    is_stale: bool
    unresolved_anomalies_count: int
    pending_ot_entries_count: int
    pending_ot_minutes: int
    pending_adjustments_count: int
    can_approve: bool
    can_lock: bool
    blockers: list[TimesheetPeriodBlocker]


class AttendanceEntryConfirm(BaseModel):
    note: str | None = Field(default=None, max_length=500)
    approve_ot: bool = False


class AttendanceEntryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    period_id: UUID
    employee_id: UUID
    work_date: date
    shift_id: UUID | None
    assignment_id: UUID | None
    check_in_at: datetime | None
    check_out_at: datetime | None
    scheduled_start_at: datetime | None = None
    scheduled_end_at: datetime | None = None
    scheduled_minutes: int
    break_minutes: int
    actual_worked_minutes: int
    regular_minutes: int
    night_minutes: int
    ot_weekday_minutes: int
    ot_weekend_minutes: int
    ot_holiday_minutes: int
    ot_night_weekday_minutes: int
    ot_night_weekend_minutes: int
    ot_night_holiday_minutes: int
    pending_ot_minutes: int = 0
    ot_approved: bool = False
    ot_confirmed_by_id: UUID | None = None
    paid_leave_minutes: int
    unpaid_leave_minutes: int
    late_minutes: int
    early_leave_minutes: int
    anomaly_code: str | None
    anomaly_resolved: bool
    resolution_note: str | None = None
    confirmed_by_lead_id: UUID | None
    confirmed_by_lead_role: Literal["TEAM_LEAD"] | None = None
    confirmed_by_manager_id: UUID | None


class AttendanceAdjustmentCreate(BaseModel):
    entry_id: UUID | None = None
    employee_id: UUID | None = None
    work_date: date
    requested_check_in: datetime | None = None
    requested_check_out: datetime | None = None
    explanation_only: bool = False
    reason: str = Field(min_length=3, max_length=500)

    @model_validator(mode="after")
    def validate_request(self):
        from app.core.time import to_vn

        if not self.reason.strip():
            raise ValueError("reason must not be blank")
        if not self.explanation_only and self.requested_check_in is None and self.requested_check_out is None:
            raise ValueError("Cần nhập ít nhất giờ vào hoặc giờ ra đề nghị sửa (hoặc chọn giải trình không đổi giờ).")
        for value in (self.requested_check_in, self.requested_check_out):
            if value is not None:
                if value.tzinfo is None or value.utcoffset() is None:
                    raise ValueError("Attendance timestamps require a timezone")
                if to_vn(value).date() not in {self.work_date, self.work_date.fromordinal(self.work_date.toordinal() + 1)}:
                    raise ValueError("Requested time must belong to the work date or its overnight shift")
        if self.requested_check_in and self.requested_check_out and self.requested_check_out <= self.requested_check_in:
            raise ValueError("Check-out must be after check-in")
        return self


class AttendanceAdjustmentDecision(BaseModel):
    approved: bool
    note: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def validate_decision(self):
        if not self.approved and (not self.note or not self.note.strip()):
            raise ValueError("Cần nhập lý do khi từ chối giải trình chấm công.")
        return self


class AttendanceAdjustmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    entry_id: UUID | None
    period_id: UUID | None = None
    employee_id: UUID
    work_date: date
    requested_check_in: datetime | None
    requested_check_out: datetime | None
    reason: str
    status: str
    is_post_lock: bool = False
    delta_regular_minutes: int = 0
    delta_ot_minutes: int = 0
    applied_period_id: UUID | None = None
    requested_by: UUID
    reviewed_by: UUID | None
    reviewed_at: datetime | None
    review_note: str | None
    created_at: datetime


class TimesheetLineOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    period_id: UUID
    employee_id: UUID
    standard_minutes: int
    actual_worked_minutes: int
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
    pending_ot_minutes: int = 0
    late_minutes: int
    early_leave_minutes: int
    unresolved_anomalies: int

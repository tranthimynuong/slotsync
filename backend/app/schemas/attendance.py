from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


class EmploymentTermCreate(BaseModel):
    employee_id: UUID
    contract_type: str = Field(default="INDEFINITE")
    effective_from: date
    effective_to: date | None = None
    standard_daily_minutes: int = Field(default=480, ge=240, le=720)
    shift_break_minutes: int = Field(default=60, ge=0, le=180)
    max_regular_shift_minutes: int = Field(default=660, ge=240, le=720)
    weekly_rest_weekday: int = Field(default=7, ge=1, le=7)
    is_paid_break: bool = False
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
    event_type: str
    occurred_at: datetime
    source: str = Field(default="HR_MANUAL")
    external_event_id: str | None = None
    device_code: str | None = None
    note: str | None = None

    @model_validator(mode="after")
    def validate_type(self):
        if self.event_type not in {"CHECK_IN", "CHECK_OUT"}:
            raise ValueError("event_type must be CHECK_IN or CHECK_OUT")
        if self.source not in {"HR_MANUAL", "IMPORT_CSV", "DEVICE", "ADJUSTMENT", "EMPLOYEE_GEOFENCE"}:
            raise ValueError("Invalid attendance event source")
        return self


class AttendanceEventOut(AttendanceEventCreate):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    created_at: datetime


class GeofenceConfig(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    radius_m: int = Field(ge=30, le=2000)
    max_accuracy_m: int = Field(default=100, ge=10, le=500)


class GeofenceOut(GeofenceConfig):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    is_active: bool


class EmployeePunch(BaseModel):
    event_type: str
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    accuracy_m: float = Field(ge=0, le=5000)

    @model_validator(mode="after")
    def validate_type(self):
        if self.event_type not in {"CHECK_IN", "CHECK_OUT"}:
            raise ValueError("event_type must be CHECK_IN or CHECK_OUT")
        return self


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


class TimesheetPeriodOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    period_month: date
    status: str
    revision: int
    locked_by: UUID | None = None
    locked_at: datetime | None = None
    note: str | None = None
    created_at: datetime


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
    paid_leave_minutes: int
    unpaid_leave_minutes: int
    late_minutes: int
    early_leave_minutes: int
    anomaly_code: str | None
    anomaly_resolved: bool
    confirmed_by_lead_id: UUID | None
    confirmed_by_manager_id: UUID | None


class AttendanceAdjustmentCreate(BaseModel):
    entry_id: UUID | None = None
    employee_id: UUID | None = None
    work_date: date
    requested_check_in: datetime | None = None
    requested_check_out: datetime | None = None
    reason: str = Field(min_length=3, max_length=500)


class AttendanceAdjustmentDecision(BaseModel):
    approved: bool
    note: str | None = Field(default=None, max_length=500)


class AttendanceAdjustmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    entry_id: UUID | None
    employee_id: UUID
    work_date: date
    requested_check_in: datetime | None
    requested_check_out: datetime | None
    reason: str
    status: str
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
    late_minutes: int
    early_leave_minutes: int
    unresolved_anomalies: int

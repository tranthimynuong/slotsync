from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.scheduling.attendance_antifraud import validate_cidrs
from app.scheduling.geofence import validate_boundary

Longitude = Annotated[float, Field(ge=-180, le=180)]
Latitude = Annotated[float, Field(ge=-90, le=90)]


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
    risk_score: int = 0
    risk_level: Literal["LOW", "MEDIUM", "HIGH"] = "LOW"
    fraud_flags: list[str] = Field(default_factory=list)
    gate_id: UUID | None = None
    created_at: datetime


class GeofenceConfig(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    radius_m: int = Field(ge=30, le=2000)
    max_accuracy_m: int = Field(default=100, ge=10, le=500)
    edge_tolerance_m: int = Field(default=20, ge=0, le=100)
    allowed_cidrs: list[str] = Field(default_factory=list, max_length=32)
    network_mode: Literal["OFF", "SIGNAL", "STRICT"] = "SIGNAL"
    require_gate_qr: bool = False
    qr_window_seconds: int = Field(default=30, ge=15, le=120)
    boundary: list[tuple[Longitude, Latitude]] | None = Field(default=None, min_length=4, max_length=121)

    @field_validator("boundary")
    @classmethod
    def check_boundary(cls, boundary: list[tuple[float, float]] | None):
        if boundary is not None:
            validate_boundary(boundary)
        return boundary

    @field_validator("allowed_cidrs")
    @classmethod
    def check_cidrs(cls, cidrs: list[str]):
        return validate_cidrs(cidrs)


class GeofenceOut(GeofenceConfig):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    is_active: bool


class EmployeeGeofenceOut(BaseModel):
    """Sanitized geofence metadata for EMPLOYEE role — never leaks factory coordinates."""
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    name: str
    max_accuracy_m: int
    edge_tolerance_m: int
    network_mode: Literal["OFF", "SIGNAL", "STRICT"]
    require_gate_qr: bool
    is_active: bool


class GpsSampleIn(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    accuracy_m: float = Field(ge=0, le=5000)
    timestamp_ms: int = Field(ge=0)
    altitude_m: float | None = None
    speed_mps: float | None = None


class EmployeeLocationCheck(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    accuracy_m: float = Field(ge=0, le=5000)
    gps_timestamp_ms: int | None = Field(default=None, ge=0)


class LocationCheckOut(BaseModel):
    status: Literal["INSIDE", "INSIDE_NEAR_EDGE", "EDGE_TOLERANCE", "OUTSIDE", "LOW_ACCURACY", "INVALID_ACCURACY"]
    allowed: bool
    near_boundary: bool
    accuracy_m: float
    max_accuracy_m: int
    on_factory_network: bool | None = None
    network_mode: Literal["OFF", "SIGNAL", "STRICT"] = "SIGNAL"
    require_gate_qr: bool = False
    message: str


class EmployeePunch(BaseModel):
    event_type: str
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    accuracy_m: float = Field(ge=0, le=5000)
    idempotency_key: str | None = Field(default=None, min_length=4, max_length=128)
    qr_token: str | None = Field(default=None, max_length=256)
    device_id: str | None = Field(default=None, min_length=8, max_length=128)
    gps_timestamp_ms: int | None = Field(default=None, ge=0)
    samples: list[GpsSampleIn] = Field(default_factory=list, max_length=5)

    @model_validator(mode="after")
    def validate_type(self):
        if self.event_type not in {"CHECK_IN", "CHECK_OUT"}:
            raise ValueError("event_type must be CHECK_IN or CHECK_OUT")
        return self


class AttendanceGateCreate(BaseModel):
    gate_code: str = Field(min_length=2, max_length=32, pattern=r"^[A-Za-z0-9_-]+$")
    name: str = Field(min_length=2, max_length=120)


class AttendanceGateOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    geofence_id: UUID
    gate_code: str
    name: str
    is_active: bool
    created_at: datetime


class GateQrTokenOut(BaseModel):
    gate_id: UUID
    gate_code: str
    gate_name: str
    qr_token: str
    window_seconds: int
    expires_at: datetime


class GpsConsentAction(BaseModel):
    granted: bool
    policy_version: str = Field(default="2026-12-v1", min_length=3, max_length=32)
    consent_text_snapshot: str = Field(min_length=10, max_length=1000)


class GpsConsentStatusOut(BaseModel):
    purpose: str = "ATTENDANCE_GPS_LOCATION"
    is_sensitive_data: bool = True
    granted: bool
    status: Literal["NONE", "GRANTED", "WITHDRAWN"]
    policy_version: str | None = None
    recorded_at: datetime | None = None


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
    unconfirmed_high_risk_count: int = 0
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
    confirmed_by_lead_role: Literal["TEAM_LEAD", "SHIFT_LEAD"] | None = None
    confirmed_by_manager_id: UUID | None
    risk_score: int = 0
    risk_level: Literal["LOW", "MEDIUM", "HIGH"] = "LOW"
    fraud_flags: list[str] = Field(default_factory=list)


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

from datetime import date, datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, Field

from app.models.enums import (
    OptimizationMode,
    OptimizationStatus,
    ScheduleReadiness,
    ScheduleStatus,
    SolverAlgorithm,
    SolverOutcome,
)
from app.schemas.common import ORMModel


class OptimizationRunCreate(BaseModel):
    week_start: date
    algorithm: SolverAlgorithm = SolverAlgorithm.CP_SAT
    mode: OptimizationMode = OptimizationMode.INITIAL
    base_version_id: UUID | None = None
    leave_request_id: UUID | None = None
    seed: int = 42
    execute_sync: bool = False


class OptimizationRunOut(ORMModel):
    id: UUID
    week_start: date
    target_version_id: UUID | None = None
    base_version_id: UUID | None = None
    rule_version_id: UUID
    algorithm: SolverAlgorithm
    mode: OptimizationMode
    status: OptimizationStatus
    solver_outcome: SolverOutcome | None = None
    seed: int
    snapshot_hash: str
    metrics: dict[str, Any] = {}
    runtime_ms: int | None = None
    error_message: str | None = None
    created_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None


class AssignmentOut(ORMModel):
    id: UUID
    version_id: UUID
    employee_id: UUID
    shift_id: UUID
    position_id: UUID
    slot_no: int
    segment_no: int
    is_split: bool
    home_team_id: UUID
    assigned_team_id: UUID | None = None
    start_at: datetime
    end_at: datetime
    overtime_minutes: int
    is_locked: bool


class MyAssignmentOut(AssignmentOut):
    module_name: str | None = None


class ShortageOut(ORMModel):
    id: UUID
    shift_id: UUID
    position_id: UUID
    segment_no: int
    missing_count: int
    missing_minutes: int
    reason_code: str


class ScheduleVersionSummaryOut(ORMModel):
    id: UUID
    week_start: date
    version_no: int
    parent_version_id: UUID | None = None
    leave_request_id: UUID | None = None
    rule_version_id: UUID
    status: ScheduleStatus
    readiness: ScheduleReadiness
    data_fingerprint: str
    revision: int
    assignment_count: int
    shortage_count: int
    published_at: datetime | None = None
    created_at: datetime


class ScheduleVersionDetailOut(ScheduleVersionSummaryOut):
    assignments: list[AssignmentOut] = []
    shortages: list[ShortageOut] = []


class AssignmentEditItem(BaseModel):
    employee_id: UUID
    shift_id: UUID
    position_id: UUID
    slot_no: int = Field(ge=1)
    segment_no: int = Field(ge=1, le=2)
    is_split: bool = False


class AssignmentPatchRequest(BaseModel):
    revision: int = Field(ge=1)
    upserts: list[AssignmentEditItem] = []
    delete_assignment_ids: list[UUID] = []


class ValidationViolationOut(BaseModel):
    code: str
    message: str
    details: dict[str, Any] = {}


class ScheduleValidationOut(BaseModel):
    version_id: UUID
    readiness: ScheduleReadiness
    is_valid: bool
    stale: bool
    pending_ot_count: int
    rejected_or_expired_ot_count: int
    total_missing_minutes: int
    total_ot_minutes: int
    violations: list[ValidationViolationOut] = []
    shortages: list[ShortageOut] = []


class SchedulePublishRequest(BaseModel):
    revision: int = Field(ge=1)


class SchedulePublishBatchItem(BaseModel):
    version_id: UUID
    revision: int = Field(ge=1)


class SchedulePublishBatchRequest(BaseModel):
    versions: list[SchedulePublishBatchItem] = Field(min_length=1)
    leave_request_id: UUID | None = None


class CandidateViolationOut(BaseModel):
    code: str
    message: str


class CandidateOut(BaseModel):
    employee_id: UUID
    eligible: bool
    score: int = 0
    overtime_minutes: int
    weekly_minutes: int = 0
    same_team: bool
    preferred: bool
    avoid: bool = False
    reasons: list[str] = []
    violations: list[CandidateViolationOut] = []


class ScheduleDiffItemOut(BaseModel):
    change_type: str  # ADDED, REMOVED
    employee_id: UUID
    shift_id: UUID
    position_id: UUID
    slot_no: int
    segment_no: int
    start_at: datetime
    end_at: datetime


class ScheduleDiffOut(BaseModel):
    version_id: UUID
    compare_to_id: UUID
    changed_count: int
    items: list[ScheduleDiffItemOut] = []


class RuleVersionCreate(BaseModel):
    min_rest_hours: int = Field(default=12, ge=0, le=24)
    max_shifts_week: int = Field(default=6, ge=1, le=7)
    max_hours_week: int = Field(default=48, ge=12, le=84)
    ot_daily_limit_minutes: int = Field(default=240, ge=0, le=720)
    ot_monthly_limit_minutes: int = Field(default=2400, ge=0, le=7200)
    ot_yearly_limit_minutes: int = Field(default=12000, ge=0, le=36000)
    ot_response_ttl_hours: int = Field(default=24, ge=1, le=168)
    ot_min_lead_hours: int = Field(default=2, ge=0, le=24)


class RuleVersionOut(ORMModel):
    id: UUID
    version_no: int
    min_rest_hours: int
    max_shifts_week: int
    max_hours_week: int
    ot_daily_limit_minutes: int
    ot_monthly_limit_minutes: int
    ot_yearly_limit_minutes: int
    ot_response_ttl_hours: int
    ot_min_lead_hours: int
    effective_from: datetime
    is_active: bool
    created_at: datetime

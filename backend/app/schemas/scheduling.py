import uuid
from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

ConsentStatusLiteral = Literal["not_required", "not_requested", "pending", "approved", "rejected"]
SolverStatusLiteral = Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN", "MODEL_INVALID", "ERROR"]


class RequirementIn(BaseModel):
    shift_id: uuid.UUID
    position_id: uuid.UUID
    team_id: uuid.UUID | None = None
    required_count: int = Field(gt=0)


class RequirementOut(BaseModel):
    id: uuid.UUID
    shift_id: uuid.UUID
    position_id: uuid.UUID
    team_id: uuid.UUID | None = None
    starts_at: datetime
    ends_at: datetime
    required_count: int


class AssignmentIn(BaseModel):
    id: uuid.UUID | None = None
    requirement_id: uuid.UUID
    employee_id: uuid.UUID
    starts_at: datetime
    ends_at: datetime


class AssignmentOut(BaseModel):
    id: uuid.UUID
    requirement_id: uuid.UUID
    employee_id: uuid.UUID
    starts_at: datetime
    ends_at: datetime
    overtime_minutes: int
    consent_status: ConsentStatusLiteral
    locked: bool
    kind: Literal["regular", "transfer", "overtime"] = "regular"


class ShortageOut(BaseModel):
    requirement_id: uuid.UUID
    shift_id: uuid.UUID
    position_id: uuid.UUID
    starts_at: datetime
    ends_at: datetime
    missing_count: int


class ChangeOut(BaseModel):
    type: Literal["added", "removed", "modified"]
    before: AssignmentOut | None = None
    after: AssignmentOut | None = None


class ObjectiveMetricsOut(BaseModel):
    shortage_person_minutes: int
    preferences_satisfied: int
    off_team_or_rotation_assignments: int
    changed_assignments: int


class SolverInfoOut(BaseModel):
    solver_status: SolverStatusLiteral
    elapsed_ms: int
    ran_at: datetime
    objective_metrics: ObjectiveMetricsOut | None = None


class DraftSummaryOut(BaseModel):
    id: uuid.UUID
    week_start: date
    revision: int
    base_version_id: uuid.UUID | None = None
    leave_request_id: uuid.UUID | None = None
    shortage_count: int = 0
    pending_consents: int = 0
    stale: bool = False
    solver_status: SolverStatusLiteral | None = None
    updated_at: datetime


class DraftOut(BaseModel):
    id: uuid.UUID
    week_start: date
    revision: int
    base_version_id: uuid.UUID | None = None
    leave_request_id: uuid.UUID | None = None
    requirements: list[RequirementOut] = Field(default_factory=list)
    assignments: list[AssignmentOut] = Field(default_factory=list)
    shortages: list[ShortageOut] = Field(default_factory=list)
    changes: list[ChangeOut] = Field(default_factory=list)
    solver: SolverInfoOut | None = None
    stale: bool = False
    stale_reason: str | None = None
    created_at: datetime
    updated_at: datetime


class DraftCreateRequest(BaseModel):
    leave_request_id: uuid.UUID | None = None
    title: str | None = None


class PutRequirementsRequest(BaseModel):
    expected_revision: int = Field(gt=0)
    items: list[RequirementIn]


class PutAssignmentsRequest(BaseModel):
    expected_revision: int = Field(gt=0)
    items: list[AssignmentIn]


class OptimizeDraftRequest(BaseModel):
    expected_revision: int = Field(gt=0)


class DraftRef(BaseModel):
    id: uuid.UUID
    expected_revision: int = Field(gt=0)


class OptimizeMultiDraftsRequest(BaseModel):
    leave_request_id: uuid.UUID | None = None
    drafts: list[DraftRef] = Field(min_length=1)


class OptimizeResultOut(BaseModel):
    solver_status: SolverStatusLiteral
    elapsed_ms: int
    draft_updated: bool
    draft: DraftOut | None = None
    drafts: list[DraftOut] | None = None
    objective_metrics: ObjectiveMetricsOut | None = None


class ValidateDraftRequest(BaseModel):
    expected_revision: int = Field(gt=0)


class ValidationIssueOut(BaseModel):
    code: str
    message: str
    action: Literal["add_people", "send_consent", "reload", "reoptimize", "fix_assignment"]
    details: dict[str, Any] = Field(default_factory=dict)


class ValidateResultOut(BaseModel):
    valid: bool
    revision: int
    coverage: dict[str, Any]
    consent: dict[str, Any]
    errors: list[ValidationIssueOut] = Field(default_factory=list)
    warnings: list[ValidationIssueOut] = Field(default_factory=list)
    checked_at: datetime


class PublishRequest(BaseModel):
    drafts: list[DraftRef] = Field(min_length=1)
    leave_request_id: uuid.UUID | None = None


class PublishedVersionItemOut(BaseModel):
    week_start: date
    version_id: uuid.UUID
    number: int


class PublishResultOut(BaseModel):
    published_versions: list[PublishedVersionItemOut]
    leave_status: Literal["pending", "approved", "rejected", "cancelled"] | None = None


class LeaveRequestCreate(BaseModel):
    starts_at: datetime
    ends_at: datetime
    reason: str = ""


class LeaveDecisionRequest(BaseModel):
    decision: Literal["approve", "reject"]
    note: str | None = None


class AffectedShiftOut(BaseModel):
    shift_id: uuid.UUID
    assignment_id: uuid.UUID
    week_start: date
    position_id: uuid.UUID
    starts_at: datetime
    ends_at: datetime


class AffectedWeekOut(BaseModel):
    week_start: date
    draft_id: uuid.UUID | None = None
    draft_status: Literal["none", "draft", "short", "pending_consent", "ready", "stale"]


class LeaveRequestOut(BaseModel):
    id: uuid.UUID
    employee_id: uuid.UUID
    starts_at: datetime
    ends_at: datetime
    reason: str
    status: Literal["pending", "approved", "rejected", "cancelled"]
    created_at: datetime
    decided_at: datetime | None = None
    affected: list[AffectedShiftOut] = Field(default_factory=list)
    affected_weeks: list[AffectedWeekOut] = Field(default_factory=list)


class RequestOvertimeConsentsIn(BaseModel):
    assignment_ids: list[uuid.UUID] = Field(min_length=1)


class RespondOvertimeConsentIn(BaseModel):
    decision: Literal["approve", "reject"]


class OvertimeConsentOut(BaseModel):
    id: uuid.UUID
    assignment_id: uuid.UUID
    employee_id: uuid.UUID
    draft_id: uuid.UUID
    shift_id: uuid.UUID
    position_id: uuid.UUID
    starts_at: datetime
    ends_at: datetime
    overtime_minutes: int
    status: Literal["pending", "approved", "rejected", "invalidated"]
    requested_at: datetime
    responded_at: datetime | None = None

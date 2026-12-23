from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, Field

from app.models.enums import (
    AuditScope,
    IncidentStatus,
    OTRequestStatus,
    ProposalStatus,
    UserRole,
)
from app.schemas.common import ORMModel


class RbacOverrideItem(BaseModel):
    role: UserRole
    permission_key: str
    granted: bool


class OvertimeRespondRequest(BaseModel):
    decision: OTRequestStatus  # ACCEPTED or REJECTED
    response_note: str | None = Field(default=None, max_length=500)


class OvertimeRequestOut(ORMModel):
    id: UUID
    version_id: UUID
    assignment_id: UUID
    employee_id: UUID
    ot_minutes: int
    status: OTRequestStatus
    expires_at: datetime
    responded_at: datetime | None = None
    response_note: str | None = None
    created_at: datetime


class IncidentCreate(BaseModel):
    shift_id: UUID
    employee_id: UUID
    unavailable_from: datetime
    leave_request_id: UUID | None = None
    resolution_note: str | None = None


class IncidentResolveRequest(BaseModel):
    resolution_note: str = Field(min_length=1, max_length=1000)


class IncidentOut(ORMModel):
    id: UUID
    shift_id: UUID
    employee_id: UUID
    leave_request_id: UUID | None = None
    reported_by: UUID
    unavailable_from: datetime
    status: IncidentStatus
    resolution_note: str | None = None
    resolved_by: UUID | None = None
    resolved_at: datetime | None = None
    created_at: datetime


class TransferProposalCreate(BaseModel):
    target_shift_id: UUID
    source_shift_id: UUID | None = None
    position_id: UUID
    segment_no: int | None = Field(default=None, ge=1, le=2)
    employee_id: UUID
    reason: str | None = Field(default=None, max_length=500)


class TransferProposalReview(BaseModel):
    decision: ProposalStatus  # APPROVED or REJECTED
    review_note: str | None = Field(default=None, max_length=500)


class TransferProposalOut(ORMModel):
    id: UUID
    team_id: UUID
    proposer_id: UUID
    target_shift_id: UUID
    target_start_at: datetime | None = None
    source_shift_id: UUID | None = None
    position_id: UUID
    segment_no: int | None = None
    employee_id: UUID
    reason: str | None = None
    status: ProposalStatus
    reviewed_by: UUID | None = None
    reviewed_at: datetime | None = None
    review_note: str | None = None
    created_at: datetime


class NotificationOut(ORMModel):
    id: UUID
    user_id: UUID
    type: str
    title: str
    body: str
    payload: dict[str, Any] = {}
    read_at: datetime | None = None
    created_at: datetime


class AuditLogOut(ORMModel):
    id: UUID
    actor_user_id: UUID | None = None
    audit_scope: AuditScope
    action: str
    entity_type: str
    entity_id: UUID | None = None
    description: str | None = None
    before_state: dict[str, Any] | None = None
    after_state: dict[str, Any] | None = None
    request_id: str | None = None
    created_at: datetime


class DashboardOut(BaseModel):
    role: str
    metrics: dict[str, Any]

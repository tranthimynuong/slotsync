from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.models.enums import LeaveStatus, LeaveType, PreferenceType
from app.schemas.common import ORMModel


class PreferenceItemIn(BaseModel):
    shift_id: UUID
    preference_type: PreferenceType


class PreferencesUpsertRequest(BaseModel):
    items: list[PreferenceItemIn]


class PreferenceOut(ORMModel):
    id: UUID
    employee_id: UUID
    shift_id: UUID
    preference_type: PreferenceType
    updated_at: datetime


class LeaveRequestCreate(BaseModel):
    leave_type: LeaveType
    start_at: datetime
    end_at: datetime
    reason: str | None = Field(default=None, max_length=500)


class LeaveDecisionRequest(BaseModel):
    decision: LeaveStatus  # APPROVED or REJECTED
    review_note: str | None = Field(default=None, max_length=500)
    replacement_version_ids: list[UUID] = []


class AffectedShiftOut(BaseModel):
    shift_id: UUID
    assignment_id: UUID
    week_start: date
    position_id: UUID
    starts_at: datetime
    ends_at: datetime


class AffectedWeekOut(BaseModel):
    week_start: date
    draft_id: UUID | None = None
    draft_status: Literal["none", "draft", "short", "pending_consent", "ready", "stale"] = "none"


class LeaveRequestOut(ORMModel):
    id: UUID
    employee_id: UUID
    leave_type: LeaveType
    start_at: datetime
    end_at: datetime
    reason: str | None = None
    status: LeaveStatus
    reviewer_id: UUID | None = None
    reviewed_at: datetime | None = None
    review_note: str | None = None
    created_at: datetime
    affected: list[AffectedShiftOut] = Field(default_factory=list)
    affected_weeks: list[AffectedWeekOut] = Field(default_factory=list)

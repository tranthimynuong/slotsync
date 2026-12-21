from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.models.enums import LeaveStatus, LeaveType, PreferenceType, SwapMode, SwapStatus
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


class ShiftSwapCreate(BaseModel):
    requester_assignment_id: UUID
    mode: SwapMode
    target_employee_id: UUID | None = None
    reason: str | None = Field(default=None, max_length=500)


class ShiftSwapRespond(BaseModel):
    accept: bool = True
    accepted_overtime_minutes: int | None = None
    note: str | None = Field(default=None, max_length=500)


class ShiftSwapPreviewOut(BaseModel):
    swap_id: UUID
    eligible: bool
    target_overtime_minutes: int = 0
    violations: list[dict[str, str]] = Field(default_factory=list)


class ShiftSwapDecision(BaseModel):
    approved: bool
    review_note: str | None = Field(default=None, max_length=500)


class SwapPeerCandidateOut(BaseModel):
    employee_id: UUID
    employee_code: str
    employee_name: str
    team_name: str | None = None
    score: int
    overtime_minutes: int
    weekly_minutes: int
    same_team: bool
    reasons: list[str] = Field(default_factory=list)


class ShiftSwapOut(ORMModel):
    id: UUID
    version_id: UUID
    week_start: date
    requester_employee_id: UUID
    requester_employee_name: str | None = None
    requester_assignment_id: UUID
    shift_id: UUID
    shift_start_at: datetime | None = None
    shift_end_at: datetime | None = None
    position_id: UUID
    position_name: str | None = None
    segment_no: int | None = None
    mode: SwapMode
    target_employee_id: UUID | None = None
    target_employee_name: str | None = None
    target_assignment_id: UUID | None = None
    target_overtime_minutes: int = 0
    requester_overtime_minutes: int = 0
    reason: str | None = None
    status: SwapStatus
    peer_responded_at: datetime | None = None
    reviewer_id: UUID | None = None
    reviewed_at: datetime | None = None
    review_note: str | None = None
    resulting_version_id: UUID | None = None
    created_at: datetime
    updated_at: datetime

import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field


class TeamCreate(BaseModel):
    code: str = Field(min_length=1, max_length=50)
    name: str = Field(min_length=1, max_length=200)
    description: str | None = None
    cycle_start: date | None = None
    first_phase: Literal["day", "night"] = "day"
    work_days: list[int] = Field(default_factory=lambda: [1, 2, 3, 4])


class TeamUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None
    is_active: bool | None = None
    cycle_start: date | None = None
    first_phase: Literal["day", "night"] | None = None
    work_days: list[int] | None = None


class TeamOut(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    description: str | None = None
    cycle_start: date | None = None
    first_phase: Literal["day", "night"] = "day"
    work_days: list[int] = Field(default_factory=list)
    member_count: int = 0


class PositionCreate(BaseModel):
    code: str = Field(min_length=1, max_length=50)
    name: str = Field(min_length=1, max_length=200)
    description: str | None = None
    required_qualification_ids: list[uuid.UUID] = Field(default_factory=list)


class PositionUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None
    is_active: bool | None = None


class PositionOut(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    description: str | None = None
    required_certs: list[str] = Field(default_factory=list)


class QualificationItemIn(BaseModel):
    qualification_id: uuid.UUID
    valid_from: date
    valid_to: date | None = None
    note: str | None = None


class QualificationOut(BaseModel):
    id: uuid.UUID
    qualification_id: uuid.UUID
    code: str
    cert_name: str
    valid_from: date
    valid_to: date | None = None


class EmployeeQualificationsPut(BaseModel):
    items: list[QualificationItemIn]


class WorkPlanIntervalIn(BaseModel):
    starts_at: datetime
    ends_at: datetime
    position_id: uuid.UUID | None = None
    team_id: uuid.UUID | None = None


class WorkPlanPut(BaseModel):
    week_start: date
    items: list[WorkPlanIntervalIn]


class WorkPlanOut(BaseModel):
    week_start: date
    items: list[WorkPlanIntervalIn]


class EmployeeCreate(BaseModel):
    code: str = Field(min_length=1, max_length=50)
    name: str = Field(min_length=1, max_length=200)
    email: str | None = None
    password: str | None = None
    phone: str | None = None
    team_id: uuid.UUID | None = None
    hire_date: date | None = None
    active: bool = True


class EmployeeUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    phone: str | None = None
    team_id: uuid.UUID | None = None
    active: bool | None = None


class EmployeeOut(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    email: str | None = None
    team_id: uuid.UUID | None = None
    active: bool
    qualifications: list[QualificationOut] = Field(default_factory=list)
    overtime_month_minutes: int = 0
    overtime_year_minutes: int = 0

from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel, Field

from app.models.enums import CapabilityType, EmployeeStatus, WorkPlanSource
from app.schemas.common import ORMModel


class TeamOut(ORMModel):
    id: UUID
    code: str
    name: str
    lead_user_id: UUID | None = None
    is_active: bool


class CapabilityOut(ORMModel):
    id: UUID
    code: str
    name: str
    type: CapabilityType
    is_active: bool


class PositionOut(ORMModel):
    id: UUID
    code: str
    name: str
    is_active: bool
    required_capability_ids: list[UUID] = []


class EmployeeCapabilityCreate(BaseModel):
    capability_id: UUID
    valid_from: datetime
    valid_to: datetime | None = None
    note: str | None = None


class EmployeeCapabilityUpdate(BaseModel):
    valid_from: datetime | None = None
    valid_to: datetime | None = None
    note: str | None = None


class EmployeeCapabilityOut(ORMModel):
    id: UUID
    employee_id: UUID
    capability_id: UUID
    valid_from: datetime
    valid_to: datetime | None = None
    note: str | None = None


class EmployeeCreate(BaseModel):
    emp_code: str = Field(min_length=2, max_length=32)
    full_name: str = Field(min_length=2, max_length=120)
    team_id: UUID
    user_id: UUID | None = None
    status: EmployeeStatus = EmployeeStatus.ACTIVE
    effective_from: datetime | None = None
    effective_to: datetime | None = None


class EmployeeUpdate(BaseModel):
    full_name: str | None = Field(default=None, min_length=2, max_length=120)
    team_id: UUID | None = None
    user_id: UUID | None = None
    status: EmployeeStatus | None = None
    effective_to: datetime | None = None


class EmployeeOut(ORMModel):
    id: UUID
    user_id: UUID | None = None
    emp_code: str
    full_name: str
    team_id: UUID
    status: EmployeeStatus
    effective_from: datetime
    effective_to: datetime | None = None
    capabilities: list[EmployeeCapabilityOut] = []


class WorkPlanGenerateRequest(BaseModel):
    week_start: date
    rotation_code: str = "ROT_4T_3S_8H"
    overwrite: bool = False


class WorkPlanUpdate(BaseModel):
    start_at: datetime | None = None
    end_at: datetime | None = None
    revision: int | None = Field(default=None, ge=1)


class WorkPlanOut(ORMModel):
    id: UUID
    employee_id: UUID
    shift_id: UUID | None = None
    week_start: date
    start_at: datetime
    end_at: datetime
    source: WorkPlanSource
    revision: int


class InitialOTBalanceCreate(BaseModel):
    employee_id: UUID
    calendar_date: date
    ot_minutes: int = Field(gt=0, le=1440)

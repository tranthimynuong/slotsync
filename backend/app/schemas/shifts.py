from datetime import date, datetime, time
from uuid import UUID

from pydantic import BaseModel, Field

from app.models.enums import ShiftType
from app.schemas.common import ORMModel


class ShiftTemplateOut(ORMModel):
    id: UUID
    code: str
    name: str
    shift_type: ShiftType
    start_time: time
    duration_minutes: int
    split_minutes: int
    is_active: bool


class GenerateWeekShiftsRequest(BaseModel):
    week_start: date
    default_operator_count: int = Field(default=4, ge=0)
    default_maintenance_count: int = Field(default=1, ge=0)


class DemandOut(ORMModel):
    id: UUID
    shift_id: UUID
    position_id: UUID
    required_count: int
    revision: int


class DemandUpdate(BaseModel):
    required_count: int = Field(ge=0)
    revision: int = Field(ge=1)


class ShiftOut(ORMModel):
    id: UUID
    template_id: UUID
    module_id: UUID | None = None
    monthly_plan_id: UUID | None = None
    week_start: date
    start_at: datetime
    end_at: datetime
    revision: int
    demands: list[DemandOut] = []

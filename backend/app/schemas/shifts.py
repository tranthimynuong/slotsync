import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field


class ShiftTemplateCreate(BaseModel):
    code: str | None = None
    name: str = Field(min_length=1, max_length=200)
    shift_type: Literal["day", "night"]
    start_time: str = Field(pattern=r"^\d{2}:\d{2}$")
    end_time: str = Field(pattern=r"^\d{2}:\d{2}$")


class ShiftTemplateUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    shift_type: Literal["day", "night"] | None = None
    start_time: str | None = Field(default=None, pattern=r"^\d{2}:\d{2}$")
    end_time: str | None = Field(default=None, pattern=r"^\d{2}:\d{2}$")


class ShiftTemplateOut(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    shift_type: Literal["day", "night"]
    start_time: str
    end_time: str


class ShiftCreate(BaseModel):
    shift_type: Literal["day", "night"]
    starts_at: datetime
    ends_at: datetime
    shift_label: str | None = None
    template_id: uuid.UUID | None = None


class ShiftOut(BaseModel):
    id: uuid.UUID
    code: str
    shift_type: Literal["day", "night"]
    starts_at: datetime
    ends_at: datetime
    week_start: date
    template_id: uuid.UUID | None = None


class ShiftGenerateRequest(BaseModel):
    week_start: date
    template_ids: list[uuid.UUID] = Field(min_length=1)


class ShiftGenerateResponse(BaseModel):
    week_start: date
    created: list[uuid.UUID]
    reused: list[uuid.UUID]
    items: list[ShiftOut]

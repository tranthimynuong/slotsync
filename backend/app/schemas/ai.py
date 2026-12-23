from datetime import date
from typing import Literal

from pydantic import BaseModel, Field


class CopilotRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=2000)


class CopilotResponse(BaseModel):
    reply: str
    model: str


class ParsePreferenceRequest(BaseModel):
    text: str = Field(min_length=1, max_length=1000)
    week_start: date


class ParsePreferenceResponse(BaseModel):
    preferred_dates: list[str]
    avoid_dates: list[str]
    preferred_shift_kind: Literal["ANY", "DAY", "NIGHT"] = "ANY"
    avoid_shift_kind: Literal["NONE", "DAY", "NIGHT"] = "NONE"
    reason: str
    warnings: list[str] = Field(default_factory=list)

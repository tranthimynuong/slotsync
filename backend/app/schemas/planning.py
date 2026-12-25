from datetime import date, datetime
from uuid import UUID

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, model_validator


class ModuleCreate(BaseModel):
    code: str = Field(min_length=1, max_length=32)
    name: str = Field(min_length=1, max_length=120)
    module_lead_user_id: UUID | None = Field(
        default=None,
        validation_alias=AliasChoices("module_lead_user_id", "shift_lead_user_id"),
    )


class ModuleAssignLead(BaseModel):
    module_lead_user_id: UUID | None = Field(
        default=None,
        validation_alias=AliasChoices("module_lead_user_id", "shift_lead_user_id"),
    )


class ModuleOut(BaseModel):
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)
    id: UUID
    code: str
    name: str
    module_lead_user_id: UUID | None = Field(
        default=None,
        validation_alias=AliasChoices("shift_lead_user_id", "module_lead_user_id"),
    )
    is_active: bool


class RotationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    code: str
    name: str
    cycle_days: int
    anchor_date: date


class EmployeeModuleCreate(BaseModel):
    employee_id: UUID
    module_id: UUID
    valid_from: date
    valid_to: date | None = None

    @model_validator(mode="after")
    def valid_range(self):
        if self.valid_to is not None and self.valid_to < self.valid_from:
            raise ValueError("valid_to must follow valid_from")
        return self


class EmployeeModuleOut(EmployeeModuleCreate):
    model_config = ConfigDict(from_attributes=True)


class AnnualPlanCreate(BaseModel):
    plan_year: int = Field(ge=1900, le=2100)
    module_id: UUID
    team_id: UUID | None = None
    working_weekdays: set[int] = Field(default_factory=lambda: {1, 2, 3, 4, 5})

    @model_validator(mode="after")
    def check_weekdays(self):
        if not self.working_weekdays <= set(range(1, 8)):
            raise ValueError("working_weekdays must use ISO weekday values 1..7")
        return self


class AnnualPlanOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    plan_year: int
    module_id: UUID | None
    team_id: UUID | None
    working_weekdays: list[int]
    status: str
    revision: int
    effective_from: date | None = None
    effective_to: date | None = None
    published_by: UUID | None = None
    published_at: datetime | None = None
    approved_by: UUID | None = None
    approved_at: datetime | None = None
    review_note: str | None = None


class PlanSubmitReviewRequest(BaseModel):
    revision: int = Field(ge=1)
    note: str | None = Field(default=None, max_length=500)


class PlanPublishRequest(BaseModel):
    revision: int = Field(ge=1)
    effective_from: date | None = None
    effective_to: date | None = None
    note: str | None = Field(default=None, max_length=500)


class WeeklyCutoffOut(BaseModel):
    week_start: date
    employee_cutoff_exclusive: datetime
    employee_cutoff_display: str
    leader_window_start: datetime
    leader_window_end: datetime
    manager_review_start: datetime
    manager_review_end: datetime
    publish_target_at: datetime


class AnnualRuleCreate(BaseModel):
    start_date: date
    end_date: date
    kind: str
    is_working: bool | None = None
    rotation_config_id: UUID | None = None
    shift_template_id: UUID | None = None
    note: str | None = None
    priority: int = 0

    @model_validator(mode="after")
    def check_rule(self):
        if self.end_date < self.start_date:
            raise ValueError("end_date must follow start_date")
        if self.kind not in {"HOLIDAY", "FACTORY_OFF", "WORKDAY", "PATTERN"}:
            raise ValueError("Invalid annual rule kind")
        if self.kind == "PATTERN" and self.rotation_config_id is None:
            raise ValueError("PATTERN requires rotation_config_id")
        if self.kind != "PATTERN" and self.is_working is None:
            raise ValueError("Day override requires is_working")
        return self


class AnnualRuleOut(AnnualRuleCreate):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    plan_id: UUID


class AnnualStaffingRuleCreate(BaseModel):
    start_date: date
    end_date: date
    shift_template_id: UUID
    position_id: UUID
    required_count: int = Field(ge=0)

    @model_validator(mode="after")
    def check_dates(self):
        if self.end_date < self.start_date:
            raise ValueError("end_date must follow start_date")
        return self


class AnnualStaffingRuleOut(AnnualStaffingRuleCreate):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    plan_id: UUID


class OperatingDayOut(BaseModel):
    work_date: date
    is_working: bool
    source_rule_id: UUID | None = None
    rule_kind: str | None = None
    note: str | None = None


class MonthlyPlanCreate(BaseModel):
    annual_plan_id: UUID
    month_start: date


class MonthlyPlanOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    annual_plan_id: UUID
    month_start: date
    source_annual_revision: int
    status: str
    revision: int
    effective_from: date | None = None
    effective_to: date | None = None
    published_by: UUID | None = None
    published_at: datetime | None = None
    approved_by: UUID | None = None
    approved_at: datetime | None = None
    review_note: str | None = None


class MonthlyDayOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    plan_id: UUID
    work_date: date
    is_working: bool
    is_manual: bool
    source_rule_id: UUID | None
    note: str | None


class MonthlyDayPatch(BaseModel):
    revision: int = Field(ge=1)
    is_working: bool
    note: str | None = None


class MonthlyRequirementOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    plan_id: UUID
    work_date: date
    shift_template_id: UUID
    position_id: UUID
    required_count: int
    is_manual: bool


class MonthlyRequirementPatch(BaseModel):
    revision: int = Field(ge=1)
    required_count: int = Field(ge=0)


class MonthlyRequirementCreate(MonthlyRequirementPatch):
    work_date: date
    shift_template_id: UUID
    position_id: UUID


class MonthlyRebaseRequest(BaseModel):
    revision: int = Field(ge=1)


class GenerateWeekFromMonthly(BaseModel):
    annual_plan_id: UUID
    week_start: date


class GeneratedWeekOut(BaseModel):
    week_start: date
    shift_count: int
    requirement_count: int


class OvertimeRegistrationCreate(BaseModel):
    shift_id: UUID
    position_id: UUID
    segment_no: int = Field(ge=1, le=2)


class OvertimeRegistrationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    employee_id: UUID
    shift_id: UUID
    position_id: UUID
    segment_no: int
    week_start: date
    start_at: datetime
    end_at: datetime
    status: str
    review_note: str | None


class OvertimeRegistrationDecision(BaseModel):
    approved: bool
    note: str | None = None

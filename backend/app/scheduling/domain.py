from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any
from uuid import UUID

from app.models.enums import OptimizationMode, PreferenceType, SolverAlgorithm, SolverOutcome


@dataclass(frozen=True)
class RuleConfig:
    min_rest_hours: int = 12
    max_shifts_week: int = 6
    max_hours_week: int = 48
    ot_daily_limit_minutes: int = 240
    ot_monthly_limit_minutes: int = 2400
    ot_yearly_limit_minutes: int = 12000
    ot_response_ttl_hours: int = 24
    ot_min_lead_hours: int = 2


@dataclass(frozen=True)
class CapabilityWindow:
    capability_id: UUID
    valid_from: datetime
    valid_to: datetime | None


@dataclass(frozen=True)
class ModuleWindow:
    module_id: UUID
    valid_from: date
    valid_to: date | None


@dataclass(frozen=True)
class EmployeeSpec:
    id: UUID
    emp_code: str
    full_name: str
    team_id: UUID
    effective_from: datetime | None = None
    effective_to: datetime | None = None
    allowed_modules: tuple[ModuleWindow, ...] = ()
    capabilities: tuple[CapabilityWindow, ...] = ()
    work_plan_intervals: tuple[tuple[datetime, datetime], ...] = ()
    approved_leaves: tuple[tuple[datetime, datetime], ...] = ()
    boundary_assignments: tuple[tuple[datetime, datetime], ...] = ()
    committed_ot_by_day: dict[date, int] = field(default_factory=dict)


@dataclass(frozen=True)
class ShiftSpec:
    id: UUID
    week_start: date
    start_at: datetime
    end_at: datetime
    module_id: UUID | None = None
    split_minutes: int = 240
    duration_minutes: int = 480
    expected_team_id: UUID | None = None

    def __post_init__(self) -> None:
        actual_mins = int((self.end_at - self.start_at).total_seconds() // 60)
        if actual_mins > 0 and self.duration_minutes != actual_mins:
            object.__setattr__(self, "duration_minutes", actual_mins)
            if self.split_minutes == 240 or self.split_minutes >= actual_mins:
                object.__setattr__(self, "split_minutes", actual_mins // 2)


@dataclass(frozen=True)
class DemandSpec:
    shift_id: UUID
    position_id: UUID
    position_code: str
    required_count: int


@dataclass(frozen=True)
class AssignmentSpec:
    employee_id: UUID
    shift_id: UUID
    position_id: UUID
    slot_no: int
    segment_no: int
    start_at: datetime
    end_at: datetime
    home_team_id: UUID
    assigned_team_id: UUID | None = None
    overtime_minutes: int = 0
    is_split: bool = False
    is_locked: bool = False


@dataclass(frozen=True)
class ShortageSpec:
    shift_id: UUID
    position_id: UUID
    segment_no: int
    missing_count: int
    missing_minutes: int
    reason_code: str


@dataclass(frozen=True)
class RuleViolation:
    code: str
    message: str
    details: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class ValidationReport:
    is_valid: bool
    violations: list[RuleViolation]
    shortages: list[ShortageSpec]
    total_missing_minutes: int
    total_ot_minutes: int


@dataclass(frozen=True)
class SchedulingSnapshot:
    week_start: date
    rules: RuleConfig
    employees: tuple[EmployeeSpec, ...]
    position_required_caps: dict[UUID, frozenset[UUID]]
    shifts: tuple[ShiftSpec, ...]
    demands: tuple[DemandSpec, ...]
    preferences: dict[tuple[UUID, UUID], PreferenceType] = field(default_factory=dict)
    approved_ot_registrations: tuple[tuple[UUID, UUID, UUID, int], ...] = ()
    source_plan_revisions: tuple[tuple[str, int, int], ...] = ()
    base_assignments: tuple[AssignmentSpec, ...] = ()
    mode: OptimizationMode = OptimizationMode.INITIAL
    replan_at: datetime | None = None


@dataclass(frozen=True)
class SolverResult:
    algorithm: SolverAlgorithm
    outcome: SolverOutcome
    assignments: list[AssignmentSpec]
    shortages: list[ShortageSpec]
    runtime_ms: int
    metrics: dict[str, Any]

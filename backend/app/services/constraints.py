import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

from app.core.config import settings
from app.core.security import stable_sha256
from app.core.time import (
    duration_minutes,
    intervals_overlap,
    split_by_local_day,
    subtract_intervals,
    to_vn,
    week_start_of,
)


@dataclass(frozen=True)
class Interval:
    starts_at: datetime
    ends_at: datetime

    @property
    def minutes(self) -> int:
        return duration_minutes(self.starts_at, self.ends_at)


@dataclass
class EmployeeContext:
    id: uuid.UUID
    code: str
    full_name: str
    is_active: bool
    home_team_id: uuid.UUID | None
    # qualification_id -> list of (valid_from, valid_until)
    qualifications: dict[uuid.UUID, list[tuple[date, date | None]]] = field(default_factory=dict)
    # Normal work plan intervals
    work_plan_intervals: list[Interval] = field(default_factory=list)
    # Active leave intervals (APPROVED + target PENDING leave when rescheduling)
    leave_intervals: list[Interval] = field(default_factory=list)
    # Historical overtime minutes by local_date (from overtime_history + outside-scope published)
    ot_minutes_by_day: dict[date, int] = field(default_factory=dict)
    ot_minutes_by_month: dict[tuple[int, int], int] = field(default_factory=dict)
    ot_minutes_by_year: dict[int, int] = field(default_factory=dict)
    # External published assignments outside current draft scope(s)
    external_assignments: list[Interval] = field(default_factory=list)
    # Preferred shift IDs
    preferred_shift_ids: set[uuid.UUID] = field(default_factory=set)
    # Team rotation expected shift_type per date (date -> "DAY" | "NIGHT" | "OFF")
    rotation_by_date: dict[date, str] = field(default_factory=dict)


@dataclass
class RequirementContext:
    id: uuid.UUID
    shift_id: uuid.UUID
    position_id: uuid.UUID
    position_code: str
    team_id: uuid.UUID | None
    team_code: str
    shift_type: str  # "DAY" | "NIGHT"
    starts_at: datetime
    ends_at: datetime
    week_start: date
    required_count: int
    required_qualification_ids: set[uuid.UUID] = field(default_factory=set)


@dataclass
class AssignmentCandidate:
    requirement_id: uuid.UUID
    slot_number: int
    employee_id: uuid.UUID
    starts_at: datetime
    ends_at: datetime
    locked: bool = False
    assignment_id: uuid.UUID | None = None
    source_assignment_id: uuid.UUID | None = None


@dataclass
class Violation:
    code: str
    message: str


@dataclass
class ConstraintLimits:
    rule_mode: str = settings.shift_rule_mode  # default | shift_8h_4crew | shift_12h_alt_sat
    min_rest_minutes: int = settings.min_rest_minutes
    max_shifts_per_week: int = settings.max_shifts_per_week
    ot_daily_limit_minutes: int = settings.ot_daily_limit_minutes
    ot_monthly_limit_minutes: int = settings.ot_monthly_limit_minutes
    ot_yearly_limit_minutes: int = settings.ot_yearly_limit_minutes
    max_consecutive_work_days: int | None = None
    sunday_off: bool = False
    alternating_saturday_off: bool = False

    def __post_init__(self) -> None:
        if self.rule_mode == "shift_8h_4crew":
            if self.max_consecutive_work_days is None:
                self.max_consecutive_work_days = 4
            if self.min_rest_minutes == 720:
                self.min_rest_minutes = 480  # 8h shift cycle
            if self.max_shifts_per_week == 4:
                self.max_shifts_per_week = 6
        elif self.rule_mode == "shift_12h_alt_sat":
            self.sunday_off = True
            self.alternating_saturday_off = True
            if self.max_shifts_per_week == 4:
                self.max_shifts_per_week = 6


def classify_8h_shift_slot(starts_at: datetime) -> str:
    """Classify an 8h shift by local start hour: Ca 1 (05-12), Ca 2 (12-20), Ca 3 (20-05)."""
    hour = to_vn(starts_at).hour
    if 5 <= hour < 12:
        return "SHIFT_1"
    if 12 <= hour < 20:
        return "SHIFT_2"
    return "SHIFT_3"


def required_rest_days_after_8h_shift(shift_slot: str) -> int:
    """Ca 1 & Ca 3 -> nghỉ 2 ngày; Ca 2 -> nghỉ 1 ngày."""
    return 2 if shift_slot in ("SHIFT_1", "SHIFT_3") else 1


def has_required_qualifications(
    emp: EmployeeContext,
    req: RequirementContext,
) -> bool:
    if not req.required_qualification_ids:
        return True
    shift_date = to_vn(req.starts_at).date()
    for q_id in req.required_qualification_ids:
        records = emp.qualifications.get(q_id, [])
        valid = any(
            valid_from <= shift_date and (valid_until is None or shift_date <= valid_until)
            for valid_from, valid_until in records
        )
        if not valid:
            return False
    return True


def compute_overtime_segments(
    emp: EmployeeContext,
    starts_at: datetime,
    ends_at: datetime,
) -> list[tuple[datetime, datetime, int]]:
    """Compute overtime segments outside the employee's work plan."""
    if not emp.work_plan_intervals:
        # Fallback to team rotation if no explicit work_plan_intervals exist
        shift_date = to_vn(starts_at).date()
        expected = emp.rotation_by_date.get(shift_date)
        if expected in ("DAY", "NIGHT"):
            return []
        mins = duration_minutes(starts_at, ends_at)
        return [(starts_at, ends_at, mins)] if mins > 0 else []

    covered = [(iv.starts_at, iv.ends_at) for iv in emp.work_plan_intervals]
    gaps = subtract_intervals((starts_at, ends_at), covered)
    return [(s, e, duration_minutes(s, e)) for s, e in gaps if duration_minutes(s, e) > 0]


def compute_assignment_signature(
    employee_id: uuid.UUID,
    starts_at: datetime,
    ends_at: datetime,
    ot_segments: list[tuple[datetime, datetime, int]],
) -> str:
    normalized = {
        "employee_id": str(employee_id),
        "starts_at": to_vn(starts_at).isoformat(),
        "ends_at": to_vn(ends_at).isoformat(),
        "overtime_segments": [
            {
                "starts_at": to_vn(s).isoformat(),
                "ends_at": to_vn(e).isoformat(),
                "minutes": m,
            }
            for s, e, m in sorted(ot_segments, key=lambda x: x[0])
        ],
    }
    return stable_sha256(normalized)


def is_off_team_or_rotation(emp: EmployeeContext, req: RequirementContext) -> bool:
    if req.team_id and emp.home_team_id and req.team_id != emp.home_team_id:
        return True
    shift_date = to_vn(req.starts_at).date()
    expected = emp.rotation_by_date.get(shift_date)
    return bool(expected and expected != req.shift_type)


def rest_gap_ok(
    a_start: datetime,
    a_end: datetime,
    b_start: datetime,
    b_end: datetime,
    min_rest_minutes: int,
) -> bool:
    if intervals_overlap(a_start, a_end, b_start, b_end):
        return False
    min_delta = timedelta(minutes=min_rest_minutes)
    if a_end <= b_start:
        return (b_start - a_end) >= min_delta
    return (a_start - b_end) >= min_delta


def check_single_candidate_violations(
    emp: EmployeeContext,
    req: RequirementContext,
    starts_at: datetime,
    ends_at: datetime,
    existing_emp_intervals: list[Interval],
    limits: ConstraintLimits | None = None,
) -> tuple[list[Violation], int, list[tuple[datetime, datetime, int]]]:
    """Validate assigning emp to [starts_at, ends_at) for req given their existing intervals."""
    lim = limits or ConstraintLimits()
    violations: list[Violation] = []

    if not emp.is_active:
        violations.append(Violation("INACTIVE", f"Nhân viên {emp.code} đang không hoạt động."))

    if not has_required_qualifications(emp, req):
        violations.append(
            Violation("SKILL_MISSING", f"Nhân viên {emp.code} thiếu kỹ năng hoặc chứng nhận còn hiệu lực.")
        )

    for lv in emp.leave_intervals:
        if intervals_overlap(starts_at, ends_at, lv.starts_at, lv.ends_at):
            violations.append(
                Violation("LEAVE_CONFLICT", f"Nhân viên {emp.code} trùng thời gian nghỉ phép.")
            )
            break

    all_intervals = [*emp.external_assignments, *existing_emp_intervals]
    overlap_found = False
    rest_violated = False
    for iv in all_intervals:
        if intervals_overlap(starts_at, ends_at, iv.starts_at, iv.ends_at):
            overlap_found = True
            break
        if not rest_gap_ok(starts_at, ends_at, iv.starts_at, iv.ends_at, lim.min_rest_minutes):
            rest_violated = True

    if overlap_found:
        violations.append(Violation("OVERLAP", f"Nhân viên {emp.code} bị trùng giờ làm việc."))
    elif rest_violated:
        violations.append(
            Violation(
                "REST_LT_12H",
                f"Nhân viên {emp.code} không đủ {lim.min_rest_minutes // 60} giờ nghỉ giữa hai ca.",
            )
        )

    # Weekly shift cap for full-shift regular assignments
    ws = week_start_of(starts_at)
    same_week_count = sum(1 for iv in all_intervals if week_start_of(iv.starts_at) == ws)
    if same_week_count >= lim.max_shifts_per_week and duration_minutes(starts_at, ends_at) >= 600:
        violations.append(
            Violation(
                "OVERTIME_LIMIT",
                f"Nhân viên {emp.code} vượt giới hạn {lim.max_shifts_per_week} ca/tuần.",
            )
        )

    ot_segments = compute_overtime_segments(emp, starts_at, ends_at)
    ot_total = sum(m for _, _, m in ot_segments)
    if ot_total > 0:
        add_day: dict[date, int] = defaultdict(int)
        add_month: dict[tuple[int, int], int] = defaultdict(int)
        add_year: dict[int, int] = defaultdict(int)
        for seg_s, seg_e, _ in ot_segments:
            for d, _, _, mins in split_by_local_day(seg_s, seg_e):
                add_day[d] += mins
                add_month[(d.year, d.month)] += mins
                add_year[d.year] += mins

        ot_exceeded = False
        for d, mins in add_day.items():
            if emp.ot_minutes_by_day.get(d, 0) + mins > lim.ot_daily_limit_minutes:
                ot_exceeded = True
        for ym, mins in add_month.items():
            if emp.ot_minutes_by_month.get(ym, 0) + mins > lim.ot_monthly_limit_minutes:
                ot_exceeded = True
        for y, mins in add_year.items():
            if emp.ot_minutes_by_year.get(y, 0) + mins > lim.ot_yearly_limit_minutes:
                ot_exceeded = True
        if ot_exceeded:
            violations.append(
                Violation("OVERTIME_LIMIT", f"Nhân viên {emp.code} vượt hạn mức làm thêm giờ.")
            )

    return violations, ot_total, ot_segments


def compute_requirement_shortages(
    req: RequirementContext,
    assignments: list[AssignmentCandidate],
) -> list[tuple[datetime, datetime, int]]:
    """Compute uncovered (starts_at, ends_at, missing_count) segments for a requirement."""
    by_slot: dict[int, list[tuple[datetime, datetime]]] = defaultdict(list)
    for a in assignments:
        by_slot[a.slot_number].append((a.starts_at, a.ends_at))

    gap_counts: dict[tuple[datetime, datetime], int] = defaultdict(int)
    for slot_num in range(1, req.required_count + 1):
        covered = by_slot.get(slot_num, [])
        gaps = subtract_intervals((req.starts_at, req.ends_at), covered)
        for g in gaps:
            gap_counts[g] += 1

    return [(s, e, cnt) for (s, e), cnt in sorted(gap_counts.items(), key=lambda x: x[0][0])]

from collections import defaultdict
from datetime import date, datetime, timedelta
from uuid import UUID

from app.core.time import (
    VN_TZ,
    overlap_minutes,
    segment_bounds,
    split_interval_by_local_day,
    subtract_intervals,
    week_bounds_utc,
)
from app.models.enums import OptimizationMode
from app.scheduling.domain import (
    AssignmentSpec,
    EmployeeSpec,
    RuleViolation,
    SchedulingSnapshot,
    ShiftSpec,
    ShortageSpec,
    ValidationReport,
)


def is_employee_employed(emp: EmployeeSpec, start_at: datetime, end_at: datetime) -> bool:
    """Employee must be within [effective_from, effective_to] for the full assignment interval."""
    if emp.effective_from is not None and start_at < emp.effective_from:
        return False
    if emp.effective_to is not None and end_at > emp.effective_to:
        return False
    return True


def is_module_allowed(emp: EmployeeSpec, shift: ShiftSpec) -> bool:
    if shift.module_id is None:
        return True
    work_date = shift.start_at.astimezone(VN_TZ).date()
    return any(
        window.module_id == shift.module_id
        and window.valid_from <= work_date
        and (window.valid_to is None or work_date <= window.valid_to)
        for window in emp.allowed_modules
    )


def compute_ot_slices(
    emp: EmployeeSpec,
    start_at: datetime,
    end_at: datetime,
) -> tuple[int, dict[date, int]]:
    """BR07 & BR04: OT minutes = portion outside union of work_plan intervals, sliced by local calendar date."""
    ot_intervals = subtract_intervals(start_at, end_at, list(emp.work_plan_intervals))
    daily: dict[date, int] = {}
    total = 0
    for ot_s, ot_e in ot_intervals:
        for cal_day, mins in split_interval_by_local_day(ot_s, ot_e).items():
            daily[cal_day] = daily.get(cal_day, 0) + mins
            total += mins
    return total, daily


def is_employee_capable(
    emp: EmployeeSpec,
    required_caps: frozenset[UUID],
    start_at: datetime,
    end_at: datetime,
) -> bool:
    """BR02 & T16: Every required capability must cover the entire [start_at, end_at) segment."""
    if not required_caps:
        return True
    for req_cap in required_caps:
        covered = any(
            cap.capability_id == req_cap
            and cap.valid_from <= start_at
            and (cap.valid_to is None or cap.valid_to >= end_at)
            for cap in emp.capabilities
        )
        if not covered:
            return False
    return True


def has_approved_leave_conflict(
    emp: EmployeeSpec,
    start_at: datetime,
    end_at: datetime,
) -> bool:
    return any(overlap_minutes(start_at, end_at, lv_s, lv_e) > 0 for lv_s, lv_e in emp.approved_leaves)


class RuleValidator:
    """Independent validator decoupled from CP-SAT and Greedy (Decision D06)."""

    def validate(
        self,
        snapshot: SchedulingSnapshot,
        assignments: list[AssignmentSpec],
    ) -> ValidationReport:
        violations: list[RuleViolation] = []
        emp_map = {e.id: e for e in snapshot.employees}
        shift_map = {s.id: s for s in snapshot.shifts}
        week_start_utc, week_end_utc = week_bounds_utc(snapshot.week_start)
        rules = snapshot.rules

        # 1. Per-assignment checks (BR02: capability, leave)
        emp_assignments: dict[UUID, list[AssignmentSpec]] = defaultdict(list)
        slot_segments: dict[tuple[UUID, UUID, int], dict[int, AssignmentSpec]] = defaultdict(dict)
        coverage: dict[tuple[UUID, UUID, int], int] = defaultdict(int)
        demand_map = {(d.shift_id, d.position_id): d.required_count for d in snapshot.demands}
        total_ot_minutes = 0

        for asgn in assignments:
            shift = shift_map.get(asgn.shift_id)
            required = demand_map.get((asgn.shift_id, asgn.position_id), 0)
            if shift is None or not 1 <= asgn.slot_no <= required or asgn.segment_no not in (1, 2):
                violations.append(RuleViolation(code="BR01", message="Phân công không thuộc suất định biên hợp lệ.", details={"employee_id": str(asgn.employee_id), "shift_id": str(asgn.shift_id)}))
                continue
            expected_start, expected_end = segment_bounds(shift.start_at, shift.split_minutes, shift.duration_minutes, asgn.segment_no)
            if (asgn.start_at, asgn.end_at) != (expected_start, expected_end):
                violations.append(RuleViolation(code="BR01", message="Khoảng thời gian phân công không khớp đoạn ca.", details={"employee_id": str(asgn.employee_id), "shift_id": str(asgn.shift_id)}))
                continue
            emp = emp_map.get(asgn.employee_id)
            if emp is None:
                violations.append(
                    RuleViolation(
                        code="BR02",
                        message="Nhân viên không tồn tại hoặc không hoạt động.",
                        details={"employee_id": str(asgn.employee_id)},
                    )
                )
                continue

            historical = (
                snapshot.mode == OptimizationMode.REPLAN
                and snapshot.replan_at is not None
                and shift.start_at <= snapshot.replan_at
                and any(
                    (a.employee_id, a.shift_id, a.position_id, a.slot_no, a.segment_no, a.start_at, a.end_at)
                    == (asgn.employee_id, asgn.shift_id, asgn.position_id, asgn.slot_no, asgn.segment_no, asgn.start_at, asgn.end_at)
                    for a in snapshot.base_assignments
                )
            )
            if not historical and not is_employee_employed(emp, asgn.start_at, asgn.end_at):
                violations.append(
                    RuleViolation(
                        code="BR02",
                        message="Nhân viên chưa vào làm hoặc đã nghỉ việc tại thời điểm ca.",
                        details={"employee_id": str(asgn.employee_id), "shift_id": str(asgn.shift_id)},
                    )
                )
            if not historical and not is_module_allowed(emp, shift):
                violations.append(RuleViolation(
                    code="BR02", message="Nhân viên không được phép làm tại module của ca.",
                    details={"employee_id": str(emp.id), "shift_id": str(shift.id), "module_id": str(shift.module_id)},
                ))

            req_caps = snapshot.position_required_caps.get(asgn.position_id, frozenset())
            if not historical and not is_employee_capable(emp, req_caps, asgn.start_at, asgn.end_at):
                violations.append(
                    RuleViolation(
                        code="BR02",
                        message=f"Nhân viên {emp.emp_code} không đủ kỹ năng/chứng nhận còn hiệu lực trọn đoạn ca.",
                        details={
                            "employee_id": str(emp.id),
                            "shift_id": str(asgn.shift_id),
                            "segment_no": asgn.segment_no,
                        },
                    )
                )

            if not historical and has_approved_leave_conflict(emp, asgn.start_at, asgn.end_at):
                violations.append(
                    RuleViolation(
                        code="BR02",
                        message=f"Nhân viên {emp.emp_code} bị trùng lịch nghỉ phép đã duyệt.",
                        details={
                            "employee_id": str(emp.id),
                            "shift_id": str(asgn.shift_id),
                            "segment_no": asgn.segment_no,
                        },
                    )
                )

            emp_assignments[emp.id].append(asgn)
            slot_key = (asgn.shift_id, asgn.position_id, asgn.slot_no)
            if asgn.segment_no in slot_segments[slot_key]:
                violations.append(
                    RuleViolation(
                        code="BR06",
                        message="Hai phân công bị trùng cùng suất định biên và đoạn ca.",
                        details={
                            "shift_id": str(asgn.shift_id),
                            "position_id": str(asgn.position_id),
                            "slot_no": asgn.slot_no,
                            "segment_no": asgn.segment_no,
                        },
                    )
                )
            slot_segments[slot_key][asgn.segment_no] = asgn
            coverage[(asgn.shift_id, asgn.position_id, asgn.segment_no)] += 1

        # 2. Split-shift rule (BR06 & T10)
        for (shift_id, pos_id, slot_no), seg_map in slot_segments.items():
            seg1 = seg_map.get(1)
            seg2 = seg_map.get(2)
            if snapshot.mode == OptimizationMode.INITIAL and ((seg1 is None) != (seg2 is None)):
                orphan = seg1 or seg2
                violations.append(
                    RuleViolation(
                        code="BR06",
                        message="Không được xếp nửa ca lẻ ở chế độ lập lịch mới (INITIAL).",
                        details={
                            "shift_id": str(shift_id),
                            "position_id": str(pos_id),
                            "slot_no": slot_no,
                            "employee_id": str(orphan.employee_id) if orphan else "",
                        },
                    )
                )
            if seg1 and seg2 and seg1.employee_id != seg2.employee_id and snapshot.mode == OptimizationMode.INITIAL:
                violations.append(RuleViolation(code="BR06", message="Chỉ được chia ca khi tái lập lịch.", details={"shift_id": str(shift_id), "position_id": str(pos_id), "slot_no": slot_no}))
            if seg1 and seg2 and seg1.employee_id == seg2.employee_id and (seg1.is_split or seg2.is_split):
                violations.append(
                    RuleViolation(
                        code="BR06",
                        message="Không được gán cùng một nhân viên cho cả 2 đoạn dưới dạng chia ca.",
                        details={
                            "shift_id": str(shift_id),
                            "position_id": str(pos_id),
                            "slot_no": slot_no,
                            "employee_id": str(seg1.employee_id),
                        },
                    )
                )

        # 3. Per-employee checks: overlap (BR02), 12h rest (BR03), 4 shifts/week & 48h/week & OT caps (BR04)
        min_rest = timedelta(hours=rules.min_rest_hours)
        for emp_id, asgn_list in emp_assignments.items():
            emp = emp_map[emp_id]
            ordered = sorted(asgn_list, key=lambda a: (a.start_at, a.end_at))

            # Merge contiguous segments of the same shift into continuous sessions (BR03 exception).
            # Boundary assignments from adjacent published weeks also arrive as 6h segments and must
            # be merged into continuous sessions before checking 12h rest against this week's shifts.
            sessions: list[tuple[datetime, datetime, bool]] = []
            for b_s, b_e in sorted(emp.boundary_assignments, key=lambda x: (x[0], x[1])):
                if sessions and b_s <= sessions[-1][1]:
                    sessions[-1] = (sessions[-1][0], max(sessions[-1][1], b_e), False)
                else:
                    sessions.append((b_s, b_e, False))
            i = 0
            while i < len(ordered):
                cur = ordered[i]
                sess_start, sess_end = cur.start_at, cur.end_at
                # Check overlap with next assignment
                while i + 1 < len(ordered):
                    nxt = ordered[i + 1]
                    if nxt.start_at < sess_end:
                        violations.append(
                            RuleViolation(
                                code="BR02",
                                message=f"Nhân viên {emp.emp_code} bị xếp trùng giờ giữa 2 phân công.",
                                details={"employee_id": str(emp.id), "shift_id": str(nxt.shift_id)},
                            )
                        )
                        sess_end = max(sess_end, nxt.end_at)
                        i += 1
                    elif nxt.shift_id == cur.shift_id and nxt.start_at == sess_end:
                        # Contiguous segment 1 + segment 2 of the same shift -> merge
                        sess_end = nxt.end_at
                        i += 1
                    else:
                        break
                sessions.append((sess_start, sess_end, True))
                i += 1

            sessions.sort(key=lambda x: (x[0], x[1]))
            for idx in range(len(sessions) - 1):
                _, prev_end, prev_current = sessions[idx]
                next_start, _, next_current = sessions[idx + 1]
                if not prev_current and not next_current:
                    continue
                if next_start - prev_end < min_rest:
                    violations.append(
                        RuleViolation(
                            code="BR03",
                            message=(
                                f"Nhân viên {emp.emp_code} vi phạm thời gian nghỉ tối thiểu "
                                f"{rules.min_rest_hours} giờ giữa hai lượt làm việc."
                            ),
                            details={
                                "employee_id": str(emp.id),
                                "prev_end": prev_end.isoformat(),
                                "next_start": next_start.isoformat(),
                            },
                        )
                    )

            # BR04: Max distinct shifts starting in week_start
            distinct_week_shifts = {
                a.shift_id
                for a in ordered
                if a.shift_id in shift_map and shift_map[a.shift_id].week_start == snapshot.week_start
            }
            if len(distinct_week_shifts) > rules.max_shifts_week:
                violations.append(
                    RuleViolation(
                        code="BR04",
                        message=(
                            f"Nhân viên {emp.emp_code} vượt giới hạn {rules.max_shifts_week} ca/tuần "
                            f"(hiện có {len(distinct_week_shifts)} ca)."
                        ),
                        details={"employee_id": str(emp.id), "shift_count": len(distinct_week_shifts)},
                    )
                )

            # BR04: Max 48h (2880m) actual minutes intersecting local week [Mon 00:00, next Mon 00:00)
            week_mins = sum(
                overlap_minutes(b_s, b_e, week_start_utc, week_end_utc)
                for b_s, b_e in emp.boundary_assignments
            ) + sum(
                overlap_minutes(a.start_at, a.end_at, week_start_utc, week_end_utc)
                for a in ordered
            )
            if week_mins > rules.max_hours_week * 60:
                violations.append(
                    RuleViolation(
                        code="BR04",
                        message=(
                            f"Nhân viên {emp.emp_code} vượt trần {rules.max_hours_week} giờ/tuần "
                            f"({week_mins} phút > {rules.max_hours_week * 60} phút)."
                        ),
                        details={"employee_id": str(emp.id), "week_minutes": week_mins},
                    )
                )

            # BR04 & BR07: OT daily / monthly / yearly caps by local calendar date
            # Only enforce caps on days/months/years where this week actually incurs > 0 OT.
            ot_by_day: dict[date, int] = dict(emp.committed_ot_by_day)
            added_ot_by_day: dict[date, int] = defaultdict(int)
            added_ot_by_month: dict[tuple[int, int], int] = defaultdict(int)
            added_ot_by_year: dict[int, int] = defaultdict(int)
            for a in ordered:
                ot_mins, day_slices = compute_ot_slices(emp, a.start_at, a.end_at)
                total_ot_minutes += ot_mins
                for cal_day, mins in day_slices.items():
                    if mins > 0:
                        ot_by_day[cal_day] = ot_by_day.get(cal_day, 0) + mins
                        added_ot_by_day[cal_day] += mins
                        added_ot_by_month[(cal_day.year, cal_day.month)] += mins
                        added_ot_by_year[cal_day.year] += mins

            ot_by_month: dict[tuple[int, int], int] = defaultdict(int)
            ot_by_year: dict[int, int] = defaultdict(int)
            for cal_day, mins in ot_by_day.items():
                if added_ot_by_day.get(cal_day, 0) > 0 and mins > rules.ot_daily_limit_minutes:
                    violations.append(
                        RuleViolation(
                            code="BR04",
                            message=(
                                f"Nhân viên {emp.emp_code} vượt trần OT ngày {cal_day.isoformat()} "
                                f"({mins} > {rules.ot_daily_limit_minutes} phút)."
                            ),
                            details={"employee_id": str(emp.id), "date": cal_day.isoformat(), "ot_minutes": mins},
                        )
                    )
                ot_by_month[(cal_day.year, cal_day.month)] += mins
                ot_by_year[cal_day.year] += mins

            for (yr, mo), mins in ot_by_month.items():
                if added_ot_by_month.get((yr, mo), 0) > 0 and mins > rules.ot_monthly_limit_minutes:
                    violations.append(
                        RuleViolation(
                            code="BR04",
                            message=(
                                f"Nhân viên {emp.emp_code} vượt trần OT tháng {yr}-{mo:02d} "
                                f"({mins} > {rules.ot_monthly_limit_minutes} phút)."
                            ),
                            details={"employee_id": str(emp.id), "month": f"{yr}-{mo:02d}", "ot_minutes": mins},
                        )
                    )

            for yr, mins in ot_by_year.items():
                if added_ot_by_year.get(yr, 0) > 0 and mins > rules.ot_yearly_limit_minutes:
                    violations.append(
                        RuleViolation(
                            code="BR04",
                            message=(
                                f"Nhân viên {emp.emp_code} vượt trần OT năm {yr} "
                                f"({mins} > {rules.ot_yearly_limit_minutes} phút)."
                            ),
                            details={"employee_id": str(emp.id), "year": yr, "ot_minutes": mins},
                        )
                    )

        # 4. BR09: Locked started shifts in REPLAN mode must not be altered
        if snapshot.mode == OptimizationMode.REPLAN and snapshot.replan_at is not None:
            new_set = {
                (a.employee_id, a.shift_id, a.position_id, a.slot_no, a.segment_no, a.start_at, a.end_at, a.home_team_id, a.assigned_team_id, a.is_split)
                for a in assignments
                if a.shift_id in shift_map and shift_map[a.shift_id].start_at <= snapshot.replan_at
            }
            old_locked = {
                (a.employee_id, a.shift_id, a.position_id, a.slot_no, a.segment_no, a.start_at, a.end_at, a.home_team_id, a.assigned_team_id, a.is_split)
                for a in snapshot.base_assignments
                if a.shift_id in shift_map and shift_map[a.shift_id].start_at <= snapshot.replan_at
            }
            if new_set != old_locked:
                violations.append(
                    RuleViolation(
                        code="BR09",
                        message="Không được phép chỉnh sửa hoặc xóa các đoạn ca đã bắt đầu.",
                        details={"replan_at": snapshot.replan_at.isoformat()},
                    )
                )

            # BR05: Protect unaffected source shifts from losing coverage (all 4 BR02 conditions)
            base_cov: dict[tuple[UUID, UUID, int], int] = defaultdict(int)
            for a in snapshot.base_assignments:
                emp = emp_map.get(a.employee_id)
                sh = shift_map.get(a.shift_id)
                req_caps = snapshot.position_required_caps.get(a.position_id, frozenset())
                if (
                    emp is not None
                    and sh is not None
                    and is_employee_employed(emp, a.start_at, a.end_at)
                    and is_module_allowed(emp, sh)
                    and is_employee_capable(emp, req_caps, a.start_at, a.end_at)
                    and not has_approved_leave_conflict(emp, a.start_at, a.end_at)
                ):
                    base_cov[(a.shift_id, a.position_id, a.segment_no)] += 1
            for demand in snapshot.demands:
                for seg_no in (1, 2):
                    key = (demand.shift_id, demand.position_id, seg_no)
                    if base_cov[key] >= demand.required_count and coverage[key] < demand.required_count:
                        violations.append(
                            RuleViolation(
                                code="BR05",
                                message="Không được rút nhân sự làm thiếu định biên ở ca nguồn đang đủ người.",
                                details={
                                    "shift_id": str(demand.shift_id),
                                    "position_id": str(demand.position_id),
                                    "segment_no": seg_no,
                                },
                            )
                        )

        # 5. Coverage shortages per [Shift - Position - Segment] (BR08 & NFR13)
        shortages: list[ShortageSpec] = []
        total_missing_minutes = 0
        for demand in snapshot.demands:
            shift = shift_map.get(demand.shift_id)
            if shift is None:
                continue
            for seg_no in (1, 2):
                seg_s, seg_e = segment_bounds(
                    shift.start_at,
                    shift.split_minutes,
                    shift.duration_minutes,
                    seg_no,
                )
                seg_mins = int((seg_e - seg_s).total_seconds() // 60)
                assigned_cnt = coverage.get((demand.shift_id, demand.position_id, seg_no), 0)
                missing = demand.required_count - assigned_cnt
                if missing > 0:
                    miss_mins = missing * seg_mins
                    total_missing_minutes += miss_mins
                    shortages.append(
                        ShortageSpec(
                            shift_id=demand.shift_id,
                            position_id=demand.position_id,
                            segment_no=seg_no,
                            missing_count=missing,
                            missing_minutes=miss_mins,
                            reason_code="INSUFFICIENT_ELIGIBLE_STAFF",
                        )
                    )

        return ValidationReport(
            is_valid=(len(violations) == 0 and len(shortages) == 0),
            violations=violations,
            shortages=shortages,
            total_missing_minutes=total_missing_minutes,
            total_ot_minutes=total_ot_minutes,
        )

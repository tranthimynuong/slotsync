import time
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

from ortools.sat.python import cp_model

from app.core.config import settings
from app.core.time import (
    duration_minutes,
    intervals_overlap,
    midpoint,
    split_by_local_day,
    to_vn,
    week_start_of,
)
from app.services.constraints import (
    AssignmentCandidate,
    ConstraintLimits,
    EmployeeContext,
    Interval,
    RequirementContext,
    check_single_candidate_violations,
    classify_8h_shift_slot,
    compute_overtime_segments,
    compute_requirement_shortages,
    has_required_qualifications,
    is_off_team_or_rotation,
    rest_gap_ok,
)


@dataclass
class ObjectiveMetrics:
    shortage_person_minutes: int
    preferences_satisfied: int
    off_team_or_rotation_assignments: int
    changed_assignments: int


@dataclass
class SolverOutput:
    solver_status: str  # OPTIMAL | FEASIBLE | INFEASIBLE | UNKNOWN | MODEL_INVALID
    elapsed_ms: int
    assignments: list[AssignmentCandidate] = field(default_factory=list)
    shortages: list[tuple[RequirementContext, datetime, datetime, int]] = field(default_factory=list)
    objective_metrics: ObjectiveMetrics | None = None


@dataclass(frozen=True)
class _SegmentOption:
    req: RequirementContext
    slot_number: int
    seg_kind: str  # "FULL" | "FIRST_HALF" | "SECOND_HALF"
    starts_at: datetime
    ends_at: datetime
    minutes: int


def _build_segment_options(req: RequirementContext) -> list[_SegmentOption]:
    mid = midpoint(req.starts_at, req.ends_at)
    full_min = duration_minutes(req.starts_at, req.ends_at)
    first_min = duration_minutes(req.starts_at, mid)
    second_min = duration_minutes(mid, req.ends_at)
    options: list[_SegmentOption] = []
    for slot_num in range(1, req.required_count + 1):
        options.append(
            _SegmentOption(req, slot_num, "FULL", req.starts_at, req.ends_at, full_min)
        )
        if first_min > 0 and second_min > 0:
            options.append(
                _SegmentOption(req, slot_num, "FIRST_HALF", req.starts_at, mid, first_min)
            )
            options.append(
                _SegmentOption(req, slot_num, "SECOND_HALF", mid, req.ends_at, second_min)
            )
    return options


def _can_employee_take_option(
    emp: EmployeeContext,
    opt: _SegmentOption,
    limits: ConstraintLimits,
) -> tuple[bool, int, list[tuple[datetime, datetime, int]]]:
    if not emp.is_active:
        return False, 0, []
    if not has_required_qualifications(emp, opt.req):
        return False, 0, []
    for lv in emp.leave_intervals:
        if intervals_overlap(opt.starts_at, opt.ends_at, lv.starts_at, lv.ends_at):
            return False, 0, []
    for ext in emp.external_assignments:
        if not rest_gap_ok(opt.starts_at, opt.ends_at, ext.starts_at, ext.ends_at, limits.min_rest_minutes):
            return False, 0, []
    ot_segments = compute_overtime_segments(emp, opt.starts_at, opt.ends_at)
    ot_total = sum(m for _, _, m in ot_segments)
    return True, ot_total, ot_segments


def solve_cp_sat(
    *,
    requirements: list[RequirementContext],
    employees: list[EmployeeContext],
    locked_assignments: list[AssignmentCandidate] | None = None,
    base_assignments: list[AssignmentCandidate] | None = None,
    rescheduling: bool = False,
    limits: ConstraintLimits | None = None,
    time_limit_seconds: float | None = None,
) -> SolverOutput:
    """Solve weekly or multi-week rescheduling using OR-Tools CP-SAT."""
    t0 = time.perf_counter()
    lim = limits or ConstraintLimits()
    locked = locked_assignments or []
    base = base_assignments or []

    model = cp_model.CpModel()
    emp_by_id = {e.id: e for e in employees}

    # Index locked slots so we preserve them untouched
    locked_by_slot: dict[tuple[uuid.UUID, int], list[AssignmentCandidate]] = defaultdict(list)
    for la in locked:
        locked_by_slot[(la.requirement_id, la.slot_number)].append(la)

    # Index base assignments for rescheduling change minimization
    base_keys: set[tuple[uuid.UUID, uuid.UUID, datetime, datetime]] = {
        (b.requirement_id, b.employee_id, b.starts_at, b.ends_at) for b in base
    }

    # Decision variables x[(emp_id, req_id, slot_num, seg_kind)] in {0, 1}
    x_vars: dict[tuple[uuid.UUID, uuid.UUID, int, str], cp_model.IntVar] = {}
    option_meta: dict[tuple[uuid.UUID, uuid.UUID, int, str], tuple[_SegmentOption, int, list[tuple[datetime, datetime, int]]]] = {}
    vars_by_slot: dict[tuple[uuid.UUID, int], dict[str, list[cp_model.IntVar]]] = defaultdict(lambda: defaultdict(list))
    vars_by_emp: dict[uuid.UUID, list[tuple[cp_model.IntVar, _SegmentOption, list[tuple[datetime, datetime, int]]]]] = defaultdict(list)
    vars_by_emp_shift: dict[tuple[uuid.UUID, uuid.UUID], list[cp_model.IntVar]] = defaultdict(list)
    vars_by_emp_week: dict[tuple[uuid.UUID, date], list[cp_model.IntVar]] = defaultdict(list)

    # Track locked intervals per employee
    locked_intervals_by_emp: dict[uuid.UUID, list[Interval]] = defaultdict(list)
    for la in locked:
        locked_intervals_by_emp[la.employee_id].append(Interval(la.starts_at, la.ends_at))

    # Build variables for all unlocked slots
    all_slots: list[tuple[RequirementContext, int]] = []
    for req in requirements:
        opts = _build_segment_options(req)
        for slot_num in range(1, req.required_count + 1):
            all_slots.append((req, slot_num))
            if (req.id, slot_num) in locked_by_slot:
                continue
            slot_opts = [o for o in opts if o.slot_number == slot_num]
            for opt in slot_opts:
                for emp in employees:
                    ok, ot_total, ot_segs = _can_employee_take_option(emp, opt, lim)
                    if not ok:
                        continue
                    # Also check rest/overlap against locked assignments of same employee
                    conflict_locked = any(
                        not rest_gap_ok(opt.starts_at, opt.ends_at, liv.starts_at, liv.ends_at, lim.min_rest_minutes)
                        for liv in locked_intervals_by_emp.get(emp.id, [])
                    )
                    if conflict_locked:
                        continue
                    key = (emp.id, req.id, slot_num, opt.seg_kind)
                    var = model.new_bool_var(f"x_{emp.code}_{req.id.hex[:6]}_{slot_num}_{opt.seg_kind}")
                    x_vars[key] = var
                    option_meta[key] = (opt, ot_total, ot_segs)
                    vars_by_slot[(req.id, slot_num)][opt.seg_kind].append(var)
                    vars_by_emp[emp.id].append((var, opt, ot_segs))
                    vars_by_emp_shift[(emp.id, req.shift_id)].append(var)
                    vars_by_emp_week[(emp.id, req.week_start)].append(var)

    # 1. Slot coverage constraints & shortage variables
    shortage_terms: list[tuple[cp_model.IntVar, int]] = []
    split_penalties: list[cp_model.IntVar] = []
    for req, slot_num in all_slots:
        if (req.id, slot_num) in locked_by_slot:
            continue
        slot_dict = vars_by_slot[(req.id, slot_num)]
        full_vars = slot_dict.get("FULL", [])
        h1_vars = slot_dict.get("FIRST_HALF", [])
        h2_vars = slot_dict.get("SECOND_HALF", [])

        mid = midpoint(req.starts_at, req.ends_at)
        h1_min = duration_minutes(req.starts_at, mid)
        h2_min = duration_minutes(mid, req.ends_at)

        # At most 1 FULL, at most 1 FIRST_HALF, at most 1 SECOND_HALF, and FULL mutually exclusive with halves
        s_full = sum(full_vars) if full_vars else 0
        s_h1 = sum(h1_vars) if h1_vars else 0
        s_h2 = sum(h2_vars) if h2_vars else 0

        model.add(s_full + s_h1 <= 1)
        model.add(s_full + s_h2 <= 1)

        # Two halves of the same slot must be different employees (also enforced by emp_shift <= 1)
        short_h1 = model.new_bool_var(f"sh1_{req.id.hex[:6]}_{slot_num}")
        short_h2 = model.new_bool_var(f"sh2_{req.id.hex[:6]}_{slot_num}")
        model.add(s_full + s_h1 + short_h1 == 1)
        model.add(s_full + s_h2 + short_h2 == 1)

        shortage_terms.append((short_h1, h1_min))
        shortage_terms.append((short_h2, h2_min))

        # Slight preference for full-shift over split-shift when both achieve full coverage
        if h1_vars:
            split_penalties.extend(h1_vars)
        if h2_vars:
            split_penalties.extend(h2_vars)

    # 2. At most one position/segment per shift per employee
    for svars in vars_by_emp_shift.values():
        if len(svars) > 1:
            model.add(sum(svars) <= 1)

    # 3. No overlapping & >= 12h rest between any pair of options for same employee
    for emp_id, items in vars_by_emp.items():
        n = len(items)
        for i in range(n):
            v1, o1, _ = items[i]
            for j in range(i + 1, n):
                v2, o2, _ = items[j]
                if o1.req.shift_id == o2.req.shift_id:
                    continue  # already handled by emp_shift <= 1
                if not rest_gap_ok(o1.starts_at, o1.ends_at, o2.starts_at, o2.ends_at, lim.min_rest_minutes):
                    model.add(v1 + v2 <= 1)

    # 4. Max shifts per week (regular cap)
    for (emp_id, ws), wvars in vars_by_emp_week.items():
        emp = emp_by_id[emp_id]
        already_in_week = sum(
            1 for iv in [*emp.external_assignments, *locked_intervals_by_emp.get(emp_id, [])]
            if week_start_of(iv.starts_at) == ws
        )
        remaining_cap = max(0, lim.max_shifts_per_week - already_in_week)
        # Count full-shift assignments against weekly cap
        model.add(sum(wvars) <= remaining_cap)

    # 5. Overtime daily, monthly, yearly limits
    for emp_id, items in vars_by_emp.items():
        emp = emp_by_id[emp_id]
        day_terms: dict[date, list[tuple[cp_model.IntVar, int]]] = defaultdict(list)
        month_terms: dict[tuple[int, int], list[tuple[cp_model.IntVar, int]]] = defaultdict(list)
        year_terms: dict[int, list[tuple[cp_model.IntVar, int]]] = defaultdict(list)

        for var, _opt, ot_segs in items:
            if not ot_segs:
                continue
            for seg_s, seg_e, _ in ot_segs:
                for d, _, _, mins in split_by_local_day(seg_s, seg_e):
                    day_terms[d].append((var, mins))
                    month_terms[(d.year, d.month)].append((var, mins))
                    year_terms[d.year].append((var, mins))

        for d, terms in day_terms.items():
            base_ot = emp.ot_minutes_by_day.get(d, 0)
            model.add(sum(v * m for v, m in terms) <= max(0, lim.ot_daily_limit_minutes - base_ot))
        for ym, terms in month_terms.items():
            base_ot = emp.ot_minutes_by_month.get(ym, 0)
            model.add(sum(v * m for v, m in terms) <= max(0, lim.ot_monthly_limit_minutes - base_ot))
        for y, terms in year_terms.items():
            base_ot = emp.ot_minutes_by_year.get(y, 0)
            model.add(sum(v * m for v, m in terms) <= max(0, lim.ot_yearly_limit_minutes - base_ot))

    # 5b. Shift-mode rest rules (8h 4-crew & 12h Sunday off + alternating Saturday)
    if lim.max_consecutive_work_days or lim.sunday_off or lim.alternating_saturday_off or lim.rule_mode == "shift_8h_4crew":
        all_req_dates = sorted({to_vn(r.starts_at).date() for r in requirements})
        if all_req_dates:
            min_d = all_req_dates[0] - timedelta(days=7)
            max_d = all_req_dates[-1] + timedelta(days=2)
            span_days = [min_d + timedelta(days=i) for i in range((max_d - min_d).days + 1)]

            for emp in employees:
                emp_items = vars_by_emp.get(emp.id, [])
                vars_on_day: dict[date, list[cp_model.IntVar]] = defaultdict(list)
                vars_on_day_slot: dict[tuple[date, str], list[cp_model.IntVar]] = defaultdict(list)

                for var, opt, _ in emp_items:
                    d = to_vn(opt.starts_at).date()
                    if lim.sunday_off and d.weekday() == 6:
                        model.add(var == 0)
                        continue
                    vars_on_day[d].append(var)
                    if lim.rule_mode == "shift_8h_4crew":
                        vars_on_day_slot[(d, classify_8h_shift_slot(opt.starts_at))].append(var)

                fixed_days: set[date] = set()
                fixed_day_slots: set[tuple[date, str]] = set()
                for iv in [*emp.external_assignments, *locked_intervals_by_emp.get(emp.id, [])]:
                    d = to_vn(iv.starts_at).date()
                    fixed_days.add(d)
                    if lim.rule_mode == "shift_8h_4crew":
                        fixed_day_slots.add((d, classify_8h_shift_slot(iv.starts_at)))

                works_day: dict[date, cp_model.LinearExprT] = {}
                for d in span_days:
                    if d in fixed_days:
                        works_day[d] = 1
                    elif d in vars_on_day:
                        wvar = model.new_bool_var(f"wd_{emp.code}_{d.isoformat()}")
                        for v in vars_on_day[d]:
                            model.add(wvar >= v)
                        model.add(wvar <= sum(vars_on_day[d]))
                        works_day[d] = wvar
                    else:
                        works_day[d] = 0

                # Max consecutive work days (e.g., 4 days on -> at least 1 day off)
                if lim.max_consecutive_work_days:
                    k = lim.max_consecutive_work_days
                    for i in range(len(span_days) - k):
                        window = [works_day[span_days[i + j]] for j in range(k + 1)]
                        if any(not isinstance(w, int) for w in window):
                            model.add(sum(window) <= k)

                # 12h alternating Saturday off: cannot work two consecutive Saturdays
                if lim.alternating_saturday_off:
                    for d in span_days:
                        if d.weekday() == 5:
                            next_sat = d + timedelta(days=7)
                            if next_sat in works_day:
                                w1, w2 = works_day[d], works_day[next_sat]
                                if not (isinstance(w1, int) and isinstance(w2, int)):
                                    model.add(w1 + w2 <= 1)

                # 8h 4-crew: Ca 1 & Ca 3 -> nghỉ 2 ngày; Ca 2 -> nghỉ 1 ngày
                if lim.rule_mode == "shift_8h_4crew":
                    slots_8h = ("SHIFT_1", "SHIFT_2", "SHIFT_3")
                    works_slot: dict[tuple[date, str], cp_model.LinearExprT] = {}
                    for d in span_days:
                        for sl in slots_8h:
                            if (d, sl) in fixed_day_slots:
                                works_slot[(d, sl)] = 1
                            elif (d, sl) in vars_on_day_slot:
                                svar = model.new_bool_var(f"ws_{emp.code}_{d.isoformat()}_{sl}")
                                for v in vars_on_day_slot[(d, sl)]:
                                    model.add(svar >= v)
                                model.add(svar <= sum(vars_on_day_slot[(d, sl)]))
                                works_slot[(d, sl)] = svar
                            else:
                                works_slot[(d, sl)] = 0

                    for d in span_days:
                        d1 = d + timedelta(days=1)
                        d2 = d + timedelta(days=2)
                        # Transition rest between different shift slots
                        for sl_a in slots_8h:
                            wa = works_slot[(d, sl_a)]
                            rest_days = 2 if sl_a in ("SHIFT_1", "SHIFT_3") else 1
                            for sl_b in slots_8h:
                                if sl_b == sl_a:
                                    continue
                                if d1 in works_day:
                                    wb1 = works_slot[(d1, sl_b)]
                                    if not (isinstance(wa, int) and isinstance(wb1, int)):
                                        model.add(wa + wb1 <= 1)
                                if rest_days >= 2 and d2 in works_day:
                                    wb2 = works_slot[(d2, sl_b)]
                                    if not (isinstance(wa, int) and isinstance(wb2, int)):
                                        model.add(wa + wb2 <= 1)

                        # After 4 consecutive days of SHIFT_1 or SHIFT_3, enforce 2 full rest days (d+1 & d+2 off)
                        if all((d - timedelta(days=j)) in works_day for j in range(4)) and d2 in works_day:
                            for sl_2rest in ("SHIFT_1", "SHIFT_3"):
                                block4 = [works_slot[(d - timedelta(days=j), sl_2rest)] for j in range(4)]
                                if any(not isinstance(x, int) for x in [*block4, works_day[d1], works_day[d2]]):
                                    model.add(sum(block4) + works_day[d1] <= 4)
                                    model.add(sum(block4) + works_day[d2] <= 4)

    # 6. Lexicographic-style weighted objective (minimize)
    # Priority:
    # Weekly: shortage_person_minutes >> split_penalty >> off_team_or_rotation >> -preferences
    # Rescheduling: shortage_person_minutes >> changed_assignments >> split_penalty >> off_team_or_rotation >> -preferences
    obj_terms = []
    for var, mins in shortage_terms:
        obj_terms.append(var * mins * 1_000_000)

    for var in split_penalties:
        obj_terms.append(var * 5_000)

    for (emp_id, req_id, _slot_num, _seg_kind), var in x_vars.items():
        emp = emp_by_id[emp_id]
        opt, _ot_total, _ot_segs = option_meta[(emp_id, req_id, _slot_num, _seg_kind)]
        off_team = is_off_team_or_rotation(emp, opt.req)
        preferred = opt.req.shift_id in emp.preferred_shift_ids

        if rescheduling:
            is_unchanged = (req_id, emp_id, opt.starts_at, opt.ends_at) in base_keys
            if not is_unchanged:
                obj_terms.append(var * 50_000)
            if off_team:
                obj_terms.append(var * 1_000)
            if preferred:
                obj_terms.append(var * -10)
        else:
            if off_team:
                obj_terms.append(var * 10_000)
            if preferred:
                obj_terms.append(var * -100)

    model.minimize(sum(obj_terms))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = time_limit_seconds or settings.solver_time_limit_seconds
    solver.parameters.num_search_workers = 4
    status_code = solver.solve(model)
    elapsed_ms = round((time.perf_counter() - t0) * 1000)

    status_map = {
        cp_model.OPTIMAL: "OPTIMAL",
        cp_model.FEASIBLE: "FEASIBLE",
        cp_model.INFEASIBLE: "INFEASIBLE",
        cp_model.MODEL_INVALID: "MODEL_INVALID",
        cp_model.UNKNOWN: "UNKNOWN",
    }
    status_str = status_map.get(status_code, "UNKNOWN")
    if status_str not in ("OPTIMAL", "FEASIBLE"):
        return SolverOutput(solver_status=status_str, elapsed_ms=elapsed_ms)

    chosen: list[AssignmentCandidate] = list(locked)
    for (emp_id, req_id, slot_num, _seg_kind), var in x_vars.items():
        if solver.value(var) == 1:
            opt, _, _ = option_meta[(emp_id, req_id, slot_num, _seg_kind)]
            chosen.append(
                AssignmentCandidate(
                    requirement_id=req_id,
                    slot_number=slot_num,
                    employee_id=emp_id,
                    starts_at=opt.starts_at,
                    ends_at=opt.ends_at,
                    locked=False,
                )
            )

    return _finalize_output(
        solver_status=status_str,
        elapsed_ms=elapsed_ms,
        requirements=requirements,
        employees=employees,
        assignments=chosen,
        base_assignments=base,
    )


def solve_greedy(
    *,
    requirements: list[RequirementContext],
    employees: list[EmployeeContext],
    locked_assignments: list[AssignmentCandidate] | None = None,
    base_assignments: list[AssignmentCandidate] | None = None,
    limits: ConstraintLimits | None = None,
) -> SolverOutput:
    """Greedy baseline from KE_HOACH.md:
    Sort requirements by (starts_at, position_code, team_code).
    For each slot, pick eligible employee by (preferred desc, employee_code asc), no backtracking.
    """
    t0 = time.perf_counter()
    lim = limits or ConstraintLimits()
    locked = list(locked_assignments or [])
    base = base_assignments or []

    chosen: list[AssignmentCandidate] = list(locked)
    locked_slots = {(a.requirement_id, a.slot_number) for a in locked}
    emp_intervals: dict[uuid.UUID, list[Interval]] = defaultdict(list)
    for a in locked:
        emp_intervals[a.employee_id].append(Interval(a.starts_at, a.ends_at))

    sorted_reqs = sorted(requirements, key=lambda r: (r.starts_at, r.position_code, r.team_code))
    for req in sorted_reqs:
        mid = midpoint(req.starts_at, req.ends_at)
        for slot_num in range(1, req.required_count + 1):
            if (req.id, slot_num) in locked_slots:
                continue
            candidates = sorted(
                employees,
                key=lambda e: (0 if req.shift_id in e.preferred_shift_ids else 1, e.code),
            )
            # Try full shift first
            assigned_full = False
            for emp in candidates:
                violations, _, _ = check_single_candidate_violations(
                    emp, req, req.starts_at, req.ends_at, emp_intervals[emp.id], lim
                )
                if not violations:
                    chosen.append(
                        AssignmentCandidate(req.id, slot_num, emp.id, req.starts_at, req.ends_at)
                    )
                    emp_intervals[emp.id].append(Interval(req.starts_at, req.ends_at))
                    assigned_full = True
                    break
            if assigned_full:
                continue

            # Otherwise try midpoint split into two halves
            for seg_s, seg_e in [(req.starts_at, mid), (mid, req.ends_at)]:
                for emp in candidates:
                    violations, _, _ = check_single_candidate_violations(
                        emp, req, seg_s, seg_e, emp_intervals[emp.id], lim
                    )
                    if not violations:
                        chosen.append(AssignmentCandidate(req.id, slot_num, emp.id, seg_s, seg_e))
                        emp_intervals[emp.id].append(Interval(seg_s, seg_e))
                        break

    elapsed_ms = round((time.perf_counter() - t0) * 1000)
    return _finalize_output(
        solver_status="FEASIBLE",
        elapsed_ms=elapsed_ms,
        requirements=requirements,
        employees=employees,
        assignments=chosen,
        base_assignments=base,
    )


def _finalize_output(
    *,
    solver_status: str,
    elapsed_ms: int,
    requirements: list[RequirementContext],
    employees: list[EmployeeContext],
    assignments: list[AssignmentCandidate],
    base_assignments: list[AssignmentCandidate],
) -> SolverOutput:
    emp_by_id = {e.id: e for e in employees}
    req_by_id = {r.id: r for r in requirements}
    asg_by_req: dict[uuid.UUID, list[AssignmentCandidate]] = defaultdict(list)
    for a in assignments:
        asg_by_req[a.requirement_id].append(a)

    shortages: list[tuple[RequirementContext, datetime, datetime, int]] = []
    shortage_person_minutes = 0
    for req in requirements:
        req_shortages = compute_requirement_shortages(req, asg_by_req.get(req.id, []))
        for s, e, missing in req_shortages:
            shortages.append((req, s, e, missing))
            shortage_person_minutes += missing * duration_minutes(s, e)

    prefs_satisfied = 0
    off_team_or_rotation = 0
    for a in assignments:
        emp = emp_by_id.get(a.employee_id)
        req = req_by_id.get(a.requirement_id)
        if not emp or not req:
            continue
        if req.shift_id in emp.preferred_shift_ids:
            prefs_satisfied += 1
        if is_off_team_or_rotation(emp, req):
            off_team_or_rotation += 1

    base_keys = {(b.requirement_id, b.employee_id, b.starts_at, b.ends_at) for b in base_assignments}
    cur_keys = {(a.requirement_id, a.employee_id, a.starts_at, a.ends_at) for a in assignments}
    changed = len(base_keys.symmetric_difference(cur_keys)) if base_assignments else 0

    return SolverOutput(
        solver_status=solver_status,
        elapsed_ms=elapsed_ms,
        assignments=assignments,
        shortages=shortages,
        objective_metrics=ObjectiveMetrics(
            shortage_person_minutes=shortage_person_minutes,
            preferences_satisfied=prefs_satisfied,
            off_team_or_rotation_assignments=off_team_or_rotation,
            changed_assignments=changed,
        ),
    )

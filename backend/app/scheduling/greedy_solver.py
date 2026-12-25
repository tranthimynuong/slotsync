import time as pytime
from collections import defaultdict
from datetime import date, datetime, timedelta
from uuid import UUID

from app.core.time import overlap_minutes, segment_bounds, week_bounds_utc
from app.models.enums import OptimizationMode, PreferenceType, SolverAlgorithm, SolverOutcome
from app.scheduling.domain import (
    AssignmentSpec,
    EmployeeSpec,
    SchedulingSnapshot,
    ShortageSpec,
    SolverResult,
)
from app.scheduling.validator import (
    compute_ot_slices,
    has_approved_leave_conflict,
    is_employee_capable,
    is_employee_employed,
    is_module_allowed,
)


class GreedySolver:
    """Deterministic Greedy baseline solver (Section 3.2.4 — no backtracking)."""

    def solve(self, snapshot: SchedulingSnapshot, *, time_limit_seconds: float = 10.0) -> SolverResult:
        t0 = pytime.perf_counter()
        emp_map = {e.id: e for e in snapshot.employees}
        shift_map = {s.id: s for s in snapshot.shifts}
        week_start_utc, week_end_utc = week_bounds_utc(snapshot.week_start)
        rules = snapshot.rules
        min_rest = timedelta(hours=rules.min_rest_hours)

        # Track per-employee state incrementally
        emp_sessions: dict[UUID, list[tuple[UUID | None, datetime, datetime]]] = {
            e.id: [(None, b_s, b_e) for b_s, b_e in e.boundary_assignments]
            for e in snapshot.employees
        }
        emp_shifts: dict[UUID, set[UUID]] = defaultdict(set)
        emp_week_mins: dict[UUID, int] = {
            e.id: sum(
                overlap_minutes(b_s, b_e, week_start_utc, week_end_utc)
                for b_s, b_e in e.boundary_assignments
            )
            for e in snapshot.employees
        }
        emp_ot_day: dict[UUID, dict[date, int]] = {
            e.id: dict(e.committed_ot_by_day) for e in snapshot.employees
        }

        assignments: list[AssignmentSpec] = []
        filled_slots: dict[tuple[UUID, UUID, int, int], UUID] = {}

        # Preserve locked assignments in REPLAN mode (BR09)
        if snapshot.mode == OptimizationMode.REPLAN and snapshot.replan_at is not None:
            for base in snapshot.base_assignments:
                if base.shift_id in shift_map and shift_map[base.shift_id].start_at <= snapshot.replan_at:
                    assignments.append(
                        AssignmentSpec(
                            employee_id=base.employee_id,
                            shift_id=base.shift_id,
                            position_id=base.position_id,
                            slot_no=base.slot_no,
                            segment_no=base.segment_no,
                            start_at=base.start_at,
                            end_at=base.end_at,
                            home_team_id=base.home_team_id,
                            assigned_team_id=base.assigned_team_id,
                            overtime_minutes=base.overtime_minutes,
                            is_split=base.is_split,
                            is_locked=True,
                        )
                    )
                    filled_slots[(base.shift_id, base.position_id, base.slot_no, base.segment_no)] = base.employee_id
                    emp_sessions[base.employee_id].append((base.shift_id, base.start_at, base.end_at))
                    emp_shifts[base.employee_id].add(base.shift_id)
                    emp_week_mins[base.employee_id] += overlap_minutes(
                        base.start_at, base.end_at, week_start_utc, week_end_utc
                    )
                    _, day_slices = compute_ot_slices(emp_map[base.employee_id], base.start_at, base.end_at)
                    for d, m in day_slices.items():
                        emp_ot_day[base.employee_id][d] = emp_ot_day[base.employee_id].get(d, 0) + m

        def can_assign(
            emp: EmployeeSpec,
            shift_id: UUID,
            position_id: UUID,
            seg_intervals: list[tuple[datetime, datetime]],
        ) -> tuple[bool, int, dict[date, int]]:
            if not is_module_allowed(emp, shift_map[shift_id]):
                return False, 0, {}
            req_caps = snapshot.position_required_caps.get(position_id, frozenset())
            for seg_s, seg_e in seg_intervals:
                if not is_employee_employed(emp, seg_s, seg_e):
                    return False, 0, {}
                if not is_employee_capable(emp, req_caps, seg_s, seg_e):
                    return False, 0, {}
                if has_approved_leave_conflict(emp, seg_s, seg_e):
                    return False, 0, {}

            # Check overlap and 12h rest against existing sessions
            cand_start = min(s for s, _ in seg_intervals)
            cand_end = max(e for _, e in seg_intervals)
            for exist_shift_id, ex_s, ex_e in emp_sessions[emp.id]:
                if overlap_minutes(cand_start, cand_end, ex_s, ex_e) > 0:
                    return False, 0, {}
                if exist_shift_id == shift_id and (cand_start == ex_e or ex_s == cand_end):
                    continue
                if cand_start >= ex_e and (cand_start - ex_e) < min_rest:
                    return False, 0, {}
                if ex_s >= cand_end and (ex_s - cand_end) < min_rest:
                    return False, 0, {}

            # Check max 4 shifts/week
            new_shift_count = len(emp_shifts[emp.id] | {shift_id})
            if new_shift_count > rules.max_shifts_week:
                return False, 0, {}

            # Check max 48h/week
            added_week_mins = sum(
                overlap_minutes(seg_s, seg_e, week_start_utc, week_end_utc)
                for seg_s, seg_e in seg_intervals
            )
            if emp_week_mins[emp.id] + added_week_mins > rules.max_hours_week * 60:
                return False, 0, {}

            # Check OT daily/monthly/yearly caps
            added_ot_total = 0
            added_ot_days: dict[date, int] = {}
            for seg_s, seg_e in seg_intervals:
                ot_m, slices = compute_ot_slices(emp, seg_s, seg_e)
                added_ot_total += ot_m
                for d, m in slices.items():
                    added_ot_days[d] = added_ot_days.get(d, 0) + m

            if added_ot_total > 0:
                merged_days = dict(emp_ot_day[emp.id])
                for d, m in added_ot_days.items():
                    merged_days[d] = merged_days.get(d, 0) + m
                    if merged_days[d] > rules.ot_daily_limit_minutes:
                        return False, 0, {}
                # Monthly & yearly checks for touched months/years
                touched_months = {(d.year, d.month) for d in added_ot_days}
                touched_years = {d.year for d in added_ot_days}
                for yr, mo in touched_months:
                    m_sum = sum(v for k, v in merged_days.items() if k.year == yr and k.month == mo)
                    if m_sum > rules.ot_monthly_limit_minutes:
                        return False, 0, {}
                for yr in touched_years:
                    y_sum = sum(v for k, v in merged_days.items() if k.year == yr)
                    if y_sum > rules.ot_yearly_limit_minutes:
                        return False, 0, {}

            return True, added_ot_total, added_ot_days

        approved_ot_set = set(snapshot.approved_ot_registrations)

        def rank_key(
            emp: EmployeeSpec,
            shift_id: UUID,
            position_id: UUID,
            segment_nos: tuple[int, ...],
            ot_mins: int,
        ) -> tuple[int, int, int, int, int, int, str]:
            shift = shift_map[shift_id]
            off_team = 0 if (shift.expected_team_id is None or emp.team_id == shift.expected_team_id) else 1
            pref = snapshot.preferences.get((emp.id, shift_id))
            pref_rank = 0 if pref == PreferenceType.PREFER else (2 if pref == PreferenceType.AVOID else 1)
            is_ot = 1 if ot_mins > 0 else 0
            # When OT is required, strictly prioritize employees with approved OT registrations
            ot_reg_rank = 0
            if is_ot:
                registered_segs = sum(
                    1 for seg in segment_nos if (emp.id, shift_id, position_id, seg) in approved_ot_set
                )
                ot_reg_rank = 0 if registered_segs == len(segment_nos) else (1 if registered_segs > 0 else 2)
            return (is_ot, ot_reg_rank, ot_mins, off_team, pref_rank, emp_week_mins[emp.id], emp.emp_code)

        # Sort demands: start_at ASC, MAINTENANCE before OPERATOR (Section 3.2.4)
        sorted_demands = sorted(
            snapshot.demands,
            key=lambda d: (
                shift_map[d.shift_id].start_at,
                0 if d.position_code == "MAINTENANCE" else 1,
                d.position_code,
            ),
        )

        # Phase 1: Full-shift assignment (both segment 1 and segment 2 to same employee)
        for demand in sorted_demands:
            shift = shift_map[demand.shift_id]
            if snapshot.mode == OptimizationMode.REPLAN and snapshot.replan_at is not None and shift.start_at <= snapshot.replan_at:
                continue
            s1_s, s1_e = segment_bounds(shift.start_at, shift.split_minutes, shift.duration_minutes, 1)
            s2_s, s2_e = segment_bounds(shift.start_at, shift.split_minutes, shift.duration_minutes, 2)
            for slot_no in range(1, demand.required_count + 1):
                if (demand.shift_id, demand.position_id, slot_no, 1) in filled_slots or (
                    demand.shift_id,
                    demand.position_id,
                    slot_no,
                    2,
                ) in filled_slots:
                    continue
                candidates: list[tuple[tuple[int, int, int, int, int, int, str], EmployeeSpec, dict[date, int]]] = []
                for emp in snapshot.employees:
                    ok, ot_m, ot_days = can_assign(emp, demand.shift_id, demand.position_id, [(s1_s, s1_e), (s2_s, s2_e)])
                    if ok:
                        candidates.append((rank_key(emp, demand.shift_id, demand.position_id, (1, 2), ot_m), emp, ot_days))
                if not candidates:
                    continue
                candidates.sort(key=lambda item: item[0])
                _, chosen, chosen_ot_days = candidates[0]

                ot1, _ = compute_ot_slices(chosen, s1_s, s1_e)
                ot2, _ = compute_ot_slices(chosen, s2_s, s2_e)
                for seg_no, seg_s, seg_e, seg_ot in ((1, s1_s, s1_e, ot1), (2, s2_s, s2_e, ot2)):
                    assignments.append(
                        AssignmentSpec(
                            employee_id=chosen.id,
                            shift_id=demand.shift_id,
                            position_id=demand.position_id,
                            slot_no=slot_no,
                            segment_no=seg_no,
                            start_at=seg_s,
                            end_at=seg_e,
                            home_team_id=chosen.team_id,
                            assigned_team_id=shift.expected_team_id or chosen.team_id,
                            overtime_minutes=seg_ot,
                            is_split=False,
                            is_locked=False,
                        )
                    )
                    filled_slots[(demand.shift_id, demand.position_id, slot_no, seg_no)] = chosen.id
                    emp_sessions[chosen.id].append((demand.shift_id, seg_s, seg_e))
                    emp_week_mins[chosen.id] += overlap_minutes(seg_s, seg_e, week_start_utc, week_end_utc)
                emp_shifts[chosen.id].add(demand.shift_id)
                for d, m in chosen_ot_days.items():
                    emp_ot_day[chosen.id][d] = emp_ot_day[chosen.id].get(d, 0) + m

        # Phase 2: Split-shift fallback ONLY in REPLAN mode (BR06)
        phase1_has_shortage = any(
            (d.shift_id, d.position_id, slot_no, segment_no) not in filled_slots
            for d in sorted_demands
            for slot_no in range(1, d.required_count + 1)
            for segment_no in (1, 2)
        )
        if (snapshot.mode == OptimizationMode.REPLAN and phase1_has_shortage
                and time_limit_seconds - (pytime.perf_counter() - t0) >= 3.0):
            for demand in sorted_demands:
                shift = shift_map[demand.shift_id]
                if snapshot.replan_at is not None and shift.start_at <= snapshot.replan_at:
                    continue
                for slot_no in range(1, demand.required_count + 1):
                    seg1_emp = filled_slots.get((demand.shift_id, demand.position_id, slot_no, 1))
                    seg2_emp = filled_slots.get((demand.shift_id, demand.position_id, slot_no, 2))
                    if seg1_emp and seg2_emp:
                        continue
                    for seg_no in (1, 2):
                        if (demand.shift_id, demand.position_id, slot_no, seg_no) in filled_slots:
                            continue
                        other_emp = filled_slots.get((demand.shift_id, demand.position_id, slot_no, 2 if seg_no == 1 else 1))
                        seg_s, seg_e = segment_bounds(shift.start_at, shift.split_minutes, shift.duration_minutes, seg_no)
                        candidates_seg: list[tuple[tuple[int, int, int, int, int, int, str], EmployeeSpec, int, dict[date, int]]] = []
                        for emp in snapshot.employees:
                            if other_emp is not None and emp.id == other_emp:
                                continue  # BR06: two distinct employees for split-shift
                            ok, ot_m, ot_days = can_assign(emp, demand.shift_id, demand.position_id, [(seg_s, seg_e)])
                            if ok:
                                candidates_seg.append((rank_key(emp, demand.shift_id, demand.position_id, (seg_no,), ot_m), emp, ot_m, ot_days))
                        if not candidates_seg:
                            continue
                        candidates_seg.sort(key=lambda item: item[0])
                        _, chosen, seg_ot, chosen_ot_days = candidates_seg[0]
                        assignments.append(
                            AssignmentSpec(
                                employee_id=chosen.id,
                                shift_id=demand.shift_id,
                                position_id=demand.position_id,
                                slot_no=slot_no,
                                segment_no=seg_no,
                                start_at=seg_s,
                                end_at=seg_e,
                                home_team_id=chosen.team_id,
                                assigned_team_id=shift.expected_team_id or chosen.team_id,
                                overtime_minutes=seg_ot,
                                is_split=True,
                                is_locked=False,
                            )
                        )
                        filled_slots[(demand.shift_id, demand.position_id, slot_no, seg_no)] = chosen.id
                        emp_sessions[chosen.id].append((demand.shift_id, seg_s, seg_e))
                        emp_shifts[chosen.id].add(demand.shift_id)
                        emp_week_mins[chosen.id] += overlap_minutes(seg_s, seg_e, week_start_utc, week_end_utc)
                        for d, m in chosen_ot_days.items():
                            emp_ot_day[chosen.id][d] = emp_ot_day[chosen.id].get(d, 0) + m

        # Compute shortages
        shortages: list[ShortageSpec] = []
        total_missing_minutes = 0
        for demand in sorted_demands:
            shift = shift_map[demand.shift_id]
            for seg_no in (1, 2):
                seg_s, seg_e = segment_bounds(shift.start_at, shift.split_minutes, shift.duration_minutes, seg_no)
                seg_mins = int((seg_e - seg_s).total_seconds() // 60)
                filled = sum(
                    1
                    for slot_no in range(1, demand.required_count + 1)
                    if (demand.shift_id, demand.position_id, slot_no, seg_no) in filled_slots
                )
                missing = demand.required_count - filled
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

        runtime_ms = int((pytime.perf_counter() - t0) * 1000)
        return SolverResult(
            algorithm=SolverAlgorithm.GREEDY,
            outcome=SolverOutcome.FEASIBLE,
            assignments=assignments,
            shortages=shortages,
            runtime_ms=runtime_ms,
            metrics={
                "total_missing_minutes": total_missing_minutes,
                "total_ot_minutes": sum(a.overtime_minutes for a in assignments),
                "assignment_count": len(assignments),
                "split_count": sum(1 for a in assignments if a.is_split),
            },
        )

import time as pytime
from collections import defaultdict
from dataclasses import replace
from datetime import date, timedelta
from uuid import UUID

from ortools.sat.python import cp_model

from app.core.time import overlap_minutes, segment_bounds, week_bounds_utc
from app.models.enums import OptimizationMode, PreferenceType, SolverAlgorithm, SolverOutcome
from app.scheduling.domain import (
    AssignmentSpec,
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


class CPSATSolver:
    """OR-Tools CP-SAT Lexicographic Solver (Section 3.2 — 5-tier INITIAL / 7-tier REPLAN + BR06 split)."""

    def solve(
        self,
        snapshot: SchedulingSnapshot,
        *,
        time_limit_seconds: float = 10.0,
        seed: int = 42,
    ) -> SolverResult:
        t0 = pytime.perf_counter()

        # Phase 1: Full-shift mode (x[e,s,r,1] == x[e,s,r,2])
        phase1_budget = time_limit_seconds * 0.65 if snapshot.mode == OptimizationMode.REPLAN else time_limit_seconds
        res = self._solve_phase(
            snapshot,
            allow_split_keys=set(),
            time_budget=phase1_budget,
            seed=seed,
        )

        # Phase 2 (BR06): Only in REPLAN if shortages remain and >= 3.0s budget left
        elapsed = pytime.perf_counter() - t0
        remaining = time_limit_seconds - elapsed
        if (
            snapshot.mode == OptimizationMode.REPLAN
            and res.shortages
            and remaining >= 3.0
        ):
            split_keys = {(sh.shift_id, sh.position_id) for sh in res.shortages}
            res2 = self._solve_phase(
                snapshot,
                allow_split_keys=split_keys,
                time_budget=remaining,
                seed=seed,
            )
            if res2.metrics["total_missing_minutes"] < res.metrics["total_missing_minutes"]:
                res = res2

        total_ms = int((pytime.perf_counter() - t0) * 1000)
        return SolverResult(
            algorithm=SolverAlgorithm.CP_SAT,
            outcome=res.outcome,
            assignments=res.assignments,
            shortages=res.shortages,
            runtime_ms=total_ms,
            metrics=res.metrics,
        )

    def _solve_phase(
        self,
        snapshot: SchedulingSnapshot,
        *,
        allow_split_keys: set[tuple[UUID, UUID]],
        time_budget: float,
        seed: int,
    ) -> SolverResult:
        t_start = pytime.perf_counter()
        model = cp_model.CpModel()

        employees = list(snapshot.employees)
        emp_idx = {e.id: i for i, e in enumerate(employees)}
        shift_map = {s.id: s for s in snapshot.shifts}
        demands = list(snapshot.demands)
        rules = snapshot.rules
        min_rest = timedelta(hours=rules.min_rest_hours)
        week_start_utc, week_end_utc = week_bounds_utc(snapshot.week_start)

        # Precompute segment bounds & OT slices
        seg_time: dict[tuple[UUID, int], tuple] = {}
        for s in snapshot.shifts:
            for p in (1, 2):
                seg_time[(s.id, p)] = segment_bounds(s.start_at, s.split_minutes, s.duration_minutes, p)

        # Base assignment lookup for REPLAN
        base_set: set[tuple[UUID, UUID, UUID, int]] = {
            (a.employee_id, a.shift_id, a.position_id, a.segment_no)
            for a in snapshot.base_assignments
        }
        locked_set: set[tuple[UUID, UUID, UUID, int]] = set()
        if snapshot.mode == OptimizationMode.REPLAN and snapshot.replan_at is not None:
            locked_set = {
                (a.employee_id, a.shift_id, a.position_id, a.segment_no)
                for a in snapshot.base_assignments
                if a.shift_id in shift_map and shift_map[a.shift_id].start_at <= snapshot.replan_at
            }

        # Decision variables x[(e_i, shift_id, pos_id, seg_no)] in {0, 1}
        x: dict[tuple[int, UUID, UUID, int], cp_model.IntVar] = {}
        ot_mins_map: dict[tuple[int, UUID, int], int] = {}
        ot_day_map: dict[tuple[int, UUID, int], dict[date, int]] = {}

        for e_i, emp in enumerate(employees):
            for s in snapshot.shifts:
                for p in (1, 2):
                    seg_s, seg_e = seg_time[(s.id, p)]
                    ot_m, day_slices = compute_ot_slices(emp, seg_s, seg_e)
                    ot_mins_map[(e_i, s.id, p)] = ot_m
                    ot_day_map[(e_i, s.id, p)] = day_slices

        for d in demands:
            req_caps = snapshot.position_required_caps.get(d.position_id, frozenset())
            for p in (1, 2):
                seg_s, seg_e = seg_time[(d.shift_id, p)]
                for e_i, emp in enumerate(employees):
                    var = model.NewBoolVar(f"x_{e_i}_{d.shift_id.hex[:6]}_{d.position_id.hex[:6]}_{p}")
                    x[(e_i, d.shift_id, d.position_id, p)] = var

                    # BR09: Lock started assignments
                    if snapshot.mode == OptimizationMode.REPLAN and snapshot.replan_at is not None and shift_map[d.shift_id].start_at <= snapshot.replan_at:
                        if (emp.id, d.shift_id, d.position_id, p) in locked_set:
                            model.Add(var == 1)
                        else:
                            model.Add(var == 0)
                        continue

                    # BR02: Capability & approved leave eligibility
                    if (
                        not is_employee_employed(emp, seg_s, seg_e)
                        or not is_module_allowed(emp, shift_map[d.shift_id])
                        or not is_employee_capable(emp, req_caps, seg_s, seg_e)
                        or has_approved_leave_conflict(emp, seg_s, seg_e)
                    ):
                        model.Add(var == 0)
                        continue

                    # BR03 against boundary assignments from adjacent weeks
                    eligible = True
                    for b_s, b_e in emp.boundary_assignments:
                        if overlap_minutes(seg_s, seg_e, b_s, b_e) > 0:
                            model.Add(var == 0)
                            eligible = False
                            break
                        if seg_s >= b_e and (seg_s - b_e) < min_rest:
                            model.Add(var == 0)
                            eligible = False
                            break
                        if b_s >= seg_e and (b_s - seg_e) < min_rest:
                            model.Add(var == 0)
                            eligible = False
                            break
                    if (
                        eligible
                        and snapshot.mode == OptimizationMode.REPLAN
                        and (emp.id, d.shift_id, d.position_id, p) in base_set
                    ):
                        model.AddHint(var, 1)

        # Shortage variables u[(shift_id, pos_id, seg_no)]
        u: dict[tuple[UUID, UUID, int], cp_model.IntVar] = {}
        for d in demands:
            for p in (1, 2):
                u_var = model.NewIntVar(0, d.required_count, f"u_{d.shift_id.hex[:6]}_{d.position_id.hex[:6]}_{p}")
                u[(d.shift_id, d.position_id, p)] = u_var
                model.Add(
                    sum(x[(e_i, d.shift_id, d.position_id, p)] for e_i in range(len(employees))) + u_var
                    == d.required_count
                )

        # Full-shift vs split-shift (BR06)
        split_indicator: dict[tuple[UUID, UUID], cp_model.IntVar] = {}
        for d in demands:
            started = snapshot.mode == OptimizationMode.REPLAN and snapshot.replan_at is not None and shift_map[d.shift_id].start_at <= snapshot.replan_at
            if started:
                continue
            if (d.shift_id, d.position_id) not in allow_split_keys:
                for e_i in range(len(employees)):
                    model.Add(x[(e_i, d.shift_id, d.position_id, 1)] == x[(e_i, d.shift_id, d.position_id, 2)])
            else:
                y_var = model.NewBoolVar(f"split_{d.shift_id.hex[:6]}_{d.position_id.hex[:6]}")
                split_indicator[(d.shift_id, d.position_id)] = y_var
                for e_i in range(len(employees)):
                    v1 = x[(e_i, d.shift_id, d.position_id, 1)]
                    v2 = x[(e_i, d.shift_id, d.position_id, 2)]
                    # If v1 != v2, y_var must be 1
                    model.Add(v1 - v2 <= y_var)
                    model.Add(v2 - v1 <= y_var)

        # BR02: At most 1 position per (employee, shift, segment)
        demands_by_shift: dict[UUID, list[UUID]] = defaultdict(list)
        for d in demands:
            demands_by_shift[d.shift_id].append(d.position_id)

        seg_active: dict[tuple[int, UUID, int], cp_model.IntVar] = {}
        for e_i in range(len(employees)):
            for s in snapshot.shifts:
                pos_ids = demands_by_shift.get(s.id, [])
                for p in (1, 2):
                    act = model.NewBoolVar(f"act_{e_i}_{s.id.hex[:6]}_{p}")
                    seg_active[(e_i, s.id, p)] = act
                    if pos_ids:
                        model.Add(sum(x[(e_i, s.id, pid, p)] for pid in pos_ids) == act)
                    else:
                        model.Add(act == 0)

        # BR03: Min rest 12h between any two non-contiguous segments
        all_segs = [(s.id, p, seg_time[(s.id, p)][0], seg_time[(s.id, p)][1]) for s in snapshot.shifts for p in (1, 2)]
        conflict_pairs: list[tuple[tuple[UUID, int], tuple[UUID, int]]] = []
        for i in range(len(all_segs)):
            s1, p1, st1, en1 = all_segs[i]
            for j in range(i + 1, len(all_segs)):
                s2, p2, st2, en2 = all_segs[j]
                if s1 == s2 and (en1 == st2 or en2 == st1):
                    continue  # contiguous segments of same shift
                if overlap_minutes(st1, en1, st2, en2) > 0:
                    conflict_pairs.append(((s1, p1), (s2, p2)))
                elif st2 >= en1 and (st2 - en1) < min_rest:
                    conflict_pairs.append(((s1, p1), (s2, p2)))
                elif st1 >= en2 and (st1 - en2) < min_rest:
                    conflict_pairs.append(((s1, p1), (s2, p2)))

        for e_i in range(len(employees)):
            for (s1, p1), (s2, p2) in conflict_pairs:
                model.Add(seg_active[(e_i, s1, p1)] + seg_active[(e_i, s2, p2)] <= 1)

        # BR04: Max 4 distinct shifts/week
        for e_i in range(len(employees)):
            w_vars = []
            for s in snapshot.shifts:
                if s.week_start != snapshot.week_start:
                    continue
                w = model.NewBoolVar(f"w_{e_i}_{s.id.hex[:6]}")
                model.AddMaxEquality(w, [seg_active[(e_i, s.id, 1)], seg_active[(e_i, s.id, 2)]])
                w_vars.append(w)
            if w_vars:
                model.Add(sum(w_vars) <= rules.max_shifts_week)

        # BR04: Max 48h/week actual intersection minutes
        emp_assigned_mins_expr: list[cp_model.LinearExpr] = []
        for e_i, emp in enumerate(employees):
            boundary_mins = sum(
                overlap_minutes(b_s, b_e, week_start_utc, week_end_utc)
                for b_s, b_e in emp.boundary_assignments
            )
            week_terms = []
            for s in snapshot.shifts:
                for p in (1, 2):
                    seg_s, seg_e = seg_time[(s.id, p)]
                    w_m = overlap_minutes(seg_s, seg_e, week_start_utc, week_end_utc)
                    if w_m > 0:
                        week_terms.append(w_m * seg_active[(e_i, s.id, p)])
            total_week_expr = boundary_mins + sum(week_terms)
            model.Add(total_week_expr <= rules.max_hours_week * 60)
            emp_assigned_mins_expr.append(total_week_expr)

        # BR04 & BR07: OT daily / monthly / yearly caps
        for e_i, emp in enumerate(employees):
            day_terms: dict[date, list[cp_model.LinearExpr]] = defaultdict(list)
            for s in snapshot.shifts:
                for p in (1, 2):
                    for cal_day, mins in ot_day_map[(e_i, s.id, p)].items():
                        if mins > 0:
                            day_terms[cal_day].append(mins * seg_active[(e_i, s.id, p)])

            all_days = set(emp.committed_ot_by_day.keys()) | set(day_terms.keys())
            month_terms: dict[tuple[int, int], list[cp_model.LinearExpr]] = defaultdict(list)
            year_terms: dict[int, list[cp_model.LinearExpr]] = defaultdict(list)

            for cal_day in all_days:
                base_m = emp.committed_ot_by_day.get(cal_day, 0)
                terms = day_terms.get(cal_day, [])
                if terms:
                    model.Add(base_m + sum(terms) <= rules.ot_daily_limit_minutes)
                month_terms[(cal_day.year, cal_day.month)].append(base_m + sum(terms) if terms else base_m)
                year_terms[cal_day.year].append(base_m + sum(terms) if terms else base_m)

            for (_, _), m_exprs in month_terms.items():
                if any(not isinstance(t, int) for t in m_exprs):
                    model.Add(sum(m_exprs) <= rules.ot_monthly_limit_minutes)

            for _, y_exprs in year_terms.items():
                if any(not isinstance(t, int) for t in y_exprs):
                    model.Add(sum(y_exprs) <= rules.ot_yearly_limit_minutes)

        # BR05: Protect unaffected source shifts in REPLAN mode (all 4 BR02 conditions)
        if snapshot.mode == OptimizationMode.REPLAN and snapshot.base_assignments:
            base_valid_cov: dict[tuple[UUID, UUID, int], int] = defaultdict(int)
            for a in snapshot.base_assignments:
                if a.employee_id in emp_idx and a.shift_id in shift_map:
                    emp = employees[emp_idx[a.employee_id]]
                    req_caps = snapshot.position_required_caps.get(a.position_id, frozenset())
                    if (
                        is_employee_employed(emp, a.start_at, a.end_at)
                        and is_module_allowed(emp, shift_map[a.shift_id])
                        and is_employee_capable(emp, req_caps, a.start_at, a.end_at)
                        and not has_approved_leave_conflict(emp, a.start_at, a.end_at)
                    ):
                        base_valid_cov[(a.shift_id, a.position_id, a.segment_no)] += 1
            for d in demands:
                for p in (1, 2):
                    if base_valid_cov[(d.shift_id, d.position_id, p)] >= d.required_count:
                        model.Add(u[(d.shift_id, d.position_id, p)] == 0)

        # Build Lexicographic Objective Tiers (Section 3.2.3)
        shortage_expr = sum(
            int((seg_time[(d.shift_id, p)][1] - seg_time[(d.shift_id, p)][0]).total_seconds() // 60)
            * u[(d.shift_id, d.position_id, p)]
            for d in demands
            for p in (1, 2)
        )
        ot_expr = sum(
            ot_mins_map[(e_i, s.id, p)] * seg_active[(e_i, s.id, p)]
            for e_i in range(len(employees))
            for s in snapshot.shifts
            for p in (1, 2)
            if ot_mins_map[(e_i, s.id, p)] > 0
        )
        approved_ot_set = set(snapshot.approved_ot_registrations)
        unregistered_ot_terms = [
            ot_mins_map[(e_i, d.shift_id, p)] * x[(e_i, d.shift_id, d.position_id, p)]
            for d in demands
            for p in (1, 2)
            for e_i, emp in enumerate(employees)
            if ot_mins_map[(e_i, d.shift_id, p)] > 0
            and (emp.id, d.shift_id, d.position_id, p) not in approved_ot_set
        ]
        unregistered_ot_expr = sum(unregistered_ot_terms) if unregistered_ot_terms else 0
        team_dev_expr = sum(
            seg_active[(e_i, s.id, p)]
            for e_i, emp in enumerate(employees)
            for s in snapshot.shifts
            for p in (1, 2)
            if s.expected_team_id is not None and emp.team_id != s.expected_team_id
        )
        # Workload balance vs work_plan minutes (upper bound >= wp_mins avoids INFEASIBLE when on leave)
        balance_vars = []
        for e_i, emp in enumerate(employees):
            wp_mins = sum(
                overlap_minutes(w_s, w_e, week_start_utc, week_end_utc)
                for w_s, w_e in emp.work_plan_intervals
            )
            diff_var = model.NewIntVar(0, max(rules.max_hours_week * 60, wp_mins), f"bal_{e_i}")
            model.Add(emp_assigned_mins_expr[e_i] - wp_mins <= diff_var)
            model.Add(wp_mins - emp_assigned_mins_expr[e_i] <= diff_var)
            balance_vars.append(diff_var)
        balance_expr = sum(balance_vars)

        # Workload fairness (min-max spread across employees available for at least 1 shift)
        active_emp_indices = [
            e_i
            for e_i, emp in enumerate(employees)
            if any(
                is_employee_employed(emp, s.start_at, s.end_at)
                and not has_approved_leave_conflict(emp, s.start_at, s.end_at)
                for s in snapshot.shifts
            )
        ]
        if len(active_emp_indices) >= 2:
            max_cap = rules.max_hours_week * 60
            min_assigned = model.NewIntVar(0, max_cap, "fair_min_mins")
            max_assigned = model.NewIntVar(0, max_cap, "fair_max_mins")
            for e_i in active_emp_indices:
                model.Add(min_assigned <= emp_assigned_mins_expr[e_i])
                model.Add(emp_assigned_mins_expr[e_i] <= max_assigned)
            fairness_expr: cp_model.LinearExpr | int = max_assigned - min_assigned
        else:
            fairness_expr = 0

        # Preference penalty (minimize: PREFER=-1, NEUTRAL=0, AVOID=+1)
        pref_terms = []
        for e_i, emp in enumerate(employees):
            for s in snapshot.shifts:
                pref = snapshot.preferences.get((emp.id, s.id))
                if pref == PreferenceType.PREFER:
                    for p in (1, 2):
                        pref_terms.append(-1 * seg_active[(e_i, s.id, p)])
                elif pref == PreferenceType.AVOID:
                    for p in (1, 2):
                        pref_terms.append(1 * seg_active[(e_i, s.id, p)])
        pref_expr = sum(pref_terms) if pref_terms else 0

        if snapshot.mode == OptimizationMode.INITIAL:
            tiers = [
                ("shortage", shortage_expr, 0.28),
                ("ot", ot_expr, 0.19),
                ("ot_volunteer", unregistered_ot_expr, 0.14),
                ("team_dev", team_dev_expr, 0.11),
                ("balance", balance_expr, 0.12),
                ("preference", pref_expr, 0.09),
                ("fairness", fairness_expr, 0.07),
            ]
        else:
            # Change count vs base_assignments
            change_terms = []
            for d in demands:
                for p in (1, 2):
                    for e_i, emp in enumerate(employees):
                        v = x[(e_i, d.shift_id, d.position_id, p)]
                        if (emp.id, d.shift_id, d.position_id, p) in base_set:
                            change_terms.append(1 - v)
                        else:
                            change_terms.append(v)
            change_expr = sum(change_terms) if change_terms else 0
            split_expr = sum(split_indicator.values()) if split_indicator else 0
            tiers = [
                ("shortage", shortage_expr, 0.26),
                ("changes", change_expr, 0.17),
                ("ot", ot_expr, 0.13),
                ("ot_volunteer", unregistered_ot_expr, 0.10),
                ("splits", split_expr, 0.09),
                ("team_dev", team_dev_expr, 0.08),
                ("balance", balance_expr, 0.07),
                ("preference", pref_expr, 0.05),
                ("fairness", fairness_expr, 0.05),
            ]

        solver = cp_model.CpSolver()
        solver.parameters.random_seed = seed
        solver.parameters.num_search_workers = 1

        last_status = cp_model.UNKNOWN
        has_solution = False
        best_values: dict[tuple[int, UUID, UUID, int], int] = {}
        best_u: dict[tuple[UUID, UUID, int], int] = {}

        for _tier_name, expr, weight in tiers:
            elapsed = pytime.perf_counter() - t_start
            rem = max(0.05, time_budget - elapsed)
            if elapsed >= time_budget and has_solution:
                break
            if isinstance(expr, int):
                continue

            model.Minimize(expr)
            solver.parameters.max_time_in_seconds = min(rem, max(0.25, time_budget * weight))
            status = solver.Solve(model)
            last_status = status

            if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                has_solution = True
                best_values = {k: int(solver.Value(v)) for k, v in x.items()}
                best_u = {k: int(solver.Value(v)) for k, v in u.items()}
                model.ClearHints()
                for k, v in x.items():
                    model.AddHint(v, best_values[k])
                for k, v in u.items():
                    model.AddHint(v, best_u[k])
                if status == cp_model.OPTIMAL:
                    opt_val = int(round(solver.ObjectiveValue()))
                    model.Add(expr <= opt_val)
                else:
                    break
            else:
                break

        if not has_solution:
            outcome = SolverOutcome.INFEASIBLE if last_status == cp_model.INFEASIBLE else SolverOutcome.TIMEOUT
            unresolved = [
                ShortageSpec(
                    shift_id=d.shift_id,
                    position_id=d.position_id,
                    segment_no=segment,
                    missing_count=d.required_count,
                    missing_minutes=d.required_count * int((seg_time[(d.shift_id, segment)][1] - seg_time[(d.shift_id, segment)][0]).total_seconds() // 60),
                    reason_code="HARD_CONSTRAINT_INFEASIBLE" if outcome == SolverOutcome.INFEASIBLE else "SOLVER_TIMEOUT_UNVERIFIED",
                )
                for d in demands for segment in (1, 2) if d.required_count > 0
            ]
            return SolverResult(
                algorithm=SolverAlgorithm.CP_SAT,
                outcome=outcome,
                assignments=[],
                shortages=unresolved,
                runtime_ms=int((pytime.perf_counter() - t_start) * 1000),
                metrics={"total_missing_minutes": sum(item.missing_minutes for item in unresolved), "total_ot_minutes": 0},
            )

        # Reconstruct slot-paired AssignmentSpec list
        assignments: list[AssignmentSpec] = []
        for d in demands:
            shift = shift_map[d.shift_id]
            seg1_emps = [e_i for e_i in range(len(employees)) if best_values.get((e_i, d.shift_id, d.position_id, 1), 0) == 1]
            seg2_emps = [e_i for e_i in range(len(employees)) if best_values.get((e_i, d.shift_id, d.position_id, 2), 0) == 1]

            # Pair full-shift employees first so they occupy matching slot_no
            full_emps = [e_i for e_i in seg1_emps if e_i in seg2_emps]
            only_seg1 = [e_i for e_i in seg1_emps if e_i not in full_emps]
            only_seg2 = [e_i for e_i in seg2_emps if e_i not in full_emps]

            slot_no = 1
            for e_i in full_emps:
                emp = employees[e_i]
                for p in (1, 2):
                    seg_s, seg_e = seg_time[(d.shift_id, p)]
                    assignments.append(
                        AssignmentSpec(
                            employee_id=emp.id,
                            shift_id=d.shift_id,
                            position_id=d.position_id,
                            slot_no=slot_no,
                            segment_no=p,
                            start_at=seg_s,
                            end_at=seg_e,
                            home_team_id=emp.team_id,
                            assigned_team_id=shift.expected_team_id or emp.team_id,
                            overtime_minutes=ot_mins_map[(e_i, d.shift_id, p)],
                            is_split=False,
                            is_locked=(emp.id, d.shift_id, d.position_id, p) in locked_set,
                        )
                    )
                slot_no += 1

            # Pair split-shift employees into remaining slots
            max_split = max(len(only_seg1), len(only_seg2))
            for idx in range(max_split):
                if idx < len(only_seg1):
                    e_i = only_seg1[idx]
                    emp = employees[e_i]
                    seg_s, seg_e = seg_time[(d.shift_id, 1)]
                    assignments.append(
                        AssignmentSpec(
                            employee_id=emp.id,
                            shift_id=d.shift_id,
                            position_id=d.position_id,
                            slot_no=slot_no,
                            segment_no=1,
                            start_at=seg_s,
                            end_at=seg_e,
                            home_team_id=emp.team_id,
                            assigned_team_id=shift.expected_team_id or emp.team_id,
                            overtime_minutes=ot_mins_map[(e_i, d.shift_id, 1)],
                            is_split=True,
                            is_locked=(emp.id, d.shift_id, d.position_id, 1) in locked_set,
                        )
                    )
                if idx < len(only_seg2):
                    e_i = only_seg2[idx]
                    emp = employees[e_i]
                    seg_s, seg_e = seg_time[(d.shift_id, 2)]
                    assignments.append(
                        AssignmentSpec(
                            employee_id=emp.id,
                            shift_id=d.shift_id,
                            position_id=d.position_id,
                            slot_no=slot_no,
                            segment_no=2,
                            start_at=seg_s,
                            end_at=seg_e,
                            home_team_id=emp.team_id,
                            assigned_team_id=shift.expected_team_id or emp.team_id,
                            overtime_minutes=ot_mins_map[(e_i, d.shift_id, 2)],
                            is_split=True,
                            is_locked=(emp.id, d.shift_id, d.position_id, 2) in locked_set,
                        )
                    )
                slot_no += 1

        if snapshot.mode == OptimizationMode.REPLAN and snapshot.replan_at is not None:
            started_ids = {s.id for s in snapshot.shifts if s.start_at <= snapshot.replan_at}
            assignments = [a for a in assignments if a.shift_id not in started_ids]
            assignments.extend(replace(a, is_locked=True) for a in snapshot.base_assignments if a.shift_id in started_ids)

        shortages: list[ShortageSpec] = []
        total_missing_minutes = 0
        for d in demands:
            for p in (1, 2):
                miss = best_u.get((d.shift_id, d.position_id, p), 0)
                if miss > 0:
                    seg_s, seg_e = seg_time[(d.shift_id, p)]
                    miss_mins = miss * int((seg_e - seg_s).total_seconds() // 60)
                    total_missing_minutes += miss_mins
                    shortages.append(
                        ShortageSpec(
                            shift_id=d.shift_id,
                            position_id=d.position_id,
                            segment_no=p,
                            missing_count=miss,
                            missing_minutes=miss_mins,
                            reason_code="INSUFFICIENT_ELIGIBLE_STAFF",
                        )
                    )

        outcome = SolverOutcome.OPTIMAL if last_status == cp_model.OPTIMAL else SolverOutcome.FEASIBLE
        return SolverResult(
            algorithm=SolverAlgorithm.CP_SAT,
            outcome=outcome,
            assignments=assignments,
            shortages=shortages,
            runtime_ms=int((pytime.perf_counter() - t_start) * 1000),
            metrics={
                "total_missing_minutes": total_missing_minutes,
                "total_ot_minutes": sum(a.overtime_minutes for a in assignments),
                "assignment_count": len(assignments),
                "split_count": sum(1 for a in assignments if a.is_split),
            },
        )

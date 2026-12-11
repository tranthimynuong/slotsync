"""DS01-DS06 solver experiment derived in memory from a live PostgreSQL snapshot.

No database writes or mock files. Run python -m scripts.benchmark_solvers --week 2027-01-04.
JSON lines on stdout include source hash, coverage, violations, OT, splits and timing.
"""
import argparse
import json
from dataclasses import replace
from datetime import date, timedelta
from statistics import median
from uuid import NAMESPACE_URL, uuid5

from app.core.database import maintenance_session_factory
from app.models.enums import OptimizationMode, PreferenceType
from app.scheduling.cpsat_solver import CPSATSolver
from app.scheduling.domain import SchedulingSnapshot
from app.scheduling.fingerprint import compute_data_fingerprint, serialize_snapshot
from app.scheduling.greedy_solver import GreedySolver
from app.scheduling.validator import RuleValidator
from app.viewmodels.schedule_vm import ScheduleViewModel


def scaled_snapshot(base: SchedulingSnapshot, count: int) -> SchedulingSnapshot:
    employees = tuple(replace(base.employees[i % len(base.employees)],
        id=uuid5(NAMESPACE_URL, f"slotsync-{base.week_start}-{i}"),
        emp_code=f"BENCH-{i + 1:03d}") for i in range(count))
    demands = tuple(replace(d, required_count=max(1, round(d.required_count * count / len(base.employees))))
                    for d in base.demands)
    return replace(base, employees=employees, demands=demands, preferences={},
                   approved_ot_registrations=(), base_assignments=())


def scenarios(base):
    if len(base.employees) < 4 or not base.shifts or not base.demands:
        raise ValueError("Seed an actual scheduling week with at least four employees and staffing demand")
    start = min(s.start_at for s in base.shifts)
    end = max(s.end_at for s in base.shifts)
    employees = list(base.employees)
    # Three short absences on separate days and 40 deterministic preferences.
    for i in range(3):
        lo = start + timedelta(days=i, hours=2)
        employees[i] = replace(employees[i], approved_leaves=employees[i].approved_leaves + ((lo, lo + timedelta(hours=2)),))
    pairs = [(e.id, s.id) for e in base.employees for s in base.shifts][:40]
    normal = replace(base, employees=tuple(employees),
        preferences={pair: PreferenceType.PREFER if i % 2 else PreferenceType.AVOID for i, pair in enumerate(pairs)})
    yield "DS01", normal
    maintenance_positions = {d.position_id for d in base.demands if "MAINT" in d.position_code.upper() or "BAO_TRI" in d.position_code.upper()}
    if not maintenance_positions:
        raise ValueError("Live snapshot must contain a maintenance position for DS02")
    required = set().union(*(base.position_required_caps.get(pos, frozenset()) for pos in maintenance_positions))
    maintainers = [e for e in base.employees if required <= {c.capability_id for c in e.capabilities}]
    if len(maintainers) < 3:
        raise ValueError("DS02 requires at least three qualified maintenance employees")
    absent = {e.id for e in maintainers[:3]}
    yield "DS02", replace(base, employees=tuple(replace(e, approved_leaves=e.approved_leaves + ((start, end),))
        if e.id in absent else e for e in base.employees))
    # A focused emergency replan: two unavailable employees, two remaining half-shift candidates.
    demand = next(d for d in base.demands if d.position_id not in maintenance_positions)
    shift = next(s for s in base.shifts if s.id == demand.shift_id)
    required = base.position_required_caps.get(demand.position_id, frozenset())
    candidates = [e for e in base.employees if required <= {c.capability_id for c in e.capabilities}
                  and (shift.module_id is None or any(w.module_id == shift.module_id and w.valid_from <= shift.start_at.date()
                      and (w.valid_to is None or w.valid_to >= shift.start_at.date()) for w in e.allowed_modules))]
    if len(candidates) < 4:
        raise ValueError("DS03 requires four eligible employees")
    mid = shift.start_at + timedelta(minutes=shift.split_minutes)
    windows = ((shift.start_at, shift.end_at), (shift.start_at, shift.end_at),
               (mid, shift.end_at), (shift.start_at, mid))
    split_employees = tuple(replace(e, work_plan_intervals=((shift.start_at, shift.end_at),),
        approved_leaves=(window,), boundary_assignments=(), committed_ot_by_day={})
        for e, window in zip(candidates[:4], windows, strict=True))
    yield "DS03", replace(base, employees=split_employees, shifts=(shift,),
        demands=(replace(demand, required_count=1),), mode=OptimizationMode.REPLAN,
        replan_at=shift.start_at - timedelta(days=1), preferences={}, base_assignments=(),
        approved_ot_registrations=())
    yield "DS04", replace(base, employees=tuple(replace(e, boundary_assignments=e.boundary_assignments +
        ((start - timedelta(hours=18), start - timedelta(hours=6)),)) if i < 3 else e
        for i, e in enumerate(base.employees)))
    # July permits separate current-month 20h and earlier-year 94h ledgers,
    # including when the live source week is in January.
    july = date(base.week_start.year, 7, 1)
    stress_week = july + timedelta(days=(-july.weekday()) % 7)
    delta = stress_week - base.week_start
    ledger = {date(stress_week.year, month, day): minutes
              for month in (1, 2, 3, 4) for day, minutes in enumerate((360, 360, 360, 330), 1)}
    ledger.update({date(stress_week.year, 7, day): minutes
                   for day, minutes in enumerate((360, 360, 360, 120), 1)})
    yield "DS05", replace(base, week_start=stress_week,
        shifts=tuple(replace(s, week_start=stress_week, start_at=s.start_at + delta,
                             end_at=s.end_at + delta) for s in base.shifts),
        employees=tuple(replace(e, work_plan_intervals=(),
            boundary_assignments=tuple((lo + delta, hi + delta) for lo, hi in e.boundary_assignments),
            approved_leaves=tuple((lo + delta, hi + delta) for lo, hi in e.approved_leaves),
            committed_ot_by_day=ledger.copy())
            for e in base.employees), base_assignments=(), preferences={}, approved_ot_registrations=())
    for count in (60, 100):
        yield f"DS06_{count}", scaled_snapshot(base, count)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--week", type=date.fromisoformat, default=date(2027, 1, 4))
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--time-limit", type=float, default=10.0)
    parser.add_argument("--dataset", help="Run just DS01, DS02, DS03, DS04, DS05, DS06_60 or DS06_100")
    args = parser.parse_args()
    if args.runs < 1 or args.time_limit <= 0 or args.week.weekday() != 0:
        parser.error("runs/time-limit must be positive; week must be Monday")
    with maintenance_session_factory()() as db:
        base, _, source_hash = ScheduleViewModel(db).build_snapshot(args.week)
    any_violation = False
    matched = False
    for name, snapshot in scenarios(base):
        if args.dataset and args.dataset != name:
            continue
        matched = True
        fingerprint = compute_data_fingerprint(serialize_snapshot(snapshot))
        for solver in (GreedySolver(), CPSATSolver()):
            times, reports, outcomes, splits = [], [], [], []
            for _ in range(args.runs):
                result = solver.solve(snapshot) if isinstance(solver, GreedySolver) else solver.solve(
                    snapshot, seed=42, time_limit_seconds=args.time_limit)
                reports.append(RuleValidator().validate(snapshot, result.assignments))
                times.append(result.runtime_ms)
                outcomes.append(result.outcome.value)
                splits.append(sum(a.is_split for a in result.assignments))
            violations = max(len(r.violations) for r in reports)
            any_violation |= violations > 0 or any(outcome == "ERROR" for outcome in outcomes)
            if name in {"DS01", "DS03", "DS06_60", "DS06_100"}:
                any_violation |= not all(r.is_valid for r in reports)
            print(json.dumps({"dataset": name, "source_snapshot_hash": source_hash, "snapshot_hash": fingerprint,
                "employees": len(snapshot.employees), "algorithm": result.algorithm.value,
                "runs": args.runs, "outcomes": outcomes, "runtime_ms_median": median(times),
                "runtime_ms_max": max(times), "valid": all(r.is_valid for r in reports),
                "missing_minutes_max": max(r.total_missing_minutes for r in reports),
                "overtime_minutes_max": max(r.total_ot_minutes for r in reports),
                "split_segments_max": max(splits), "violations_max": violations}), flush=True)
    if not matched:
        parser.error("Unknown dataset")
    if any_violation:
        raise SystemExit("Benchmark failed: hard-rule violations, solver error or missing required coverage")


if __name__ == "__main__":
    main()

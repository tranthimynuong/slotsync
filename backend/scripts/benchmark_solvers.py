"""Offline solver benchmark using the existing DS01 domain test fixture.

Run from backend: python -m scripts.benchmark_solvers
The benchmark never creates or modifies database records.
"""

import json
from dataclasses import replace
from statistics import median
from uuid import NAMESPACE_URL, uuid5

from app.scheduling.cpsat_solver import CPSATSolver
from app.scheduling.domain import SchedulingSnapshot
from app.scheduling.fingerprint import compute_data_fingerprint, serialize_snapshot
from app.scheduling.greedy_solver import GreedySolver
from app.scheduling.validator import RuleValidator
from tests.test_solvers import _build_ds01_snapshot


def scaled_snapshot(base: SchedulingSnapshot, count: int) -> SchedulingSnapshot:
    employees = tuple(
        replace(
            base.employees[i % len(base.employees)],
            id=uuid5(NAMESPACE_URL, f"slotsync-ds01-{i}"),
            emp_code=f"BENCH-{i + 1:03d}",
            full_name=f"Benchmark employee {i + 1}",
        )
        for i in range(count)
    )
    demands = tuple(replace(d, required_count=max(1, round(d.required_count * count / len(base.employees)))) for d in base.demands)
    return replace(base, employees=employees, demands=demands)


def main() -> None:
    base = _build_ds01_snapshot()
    for count in (30, 60, 100):
        snapshot = scaled_snapshot(base, count)
        fingerprint = compute_data_fingerprint(serialize_snapshot(snapshot))
        for solver in (GreedySolver(), CPSATSolver()):
            runtimes, reports, outcomes = [], [], []
            for _ in range(5):
                result = solver.solve(snapshot) if isinstance(solver, GreedySolver) else solver.solve(snapshot, seed=42, time_limit_seconds=10)
                runtimes.append(result.runtime_ms)
                reports.append(RuleValidator().validate(snapshot, result.assignments))
                outcomes.append(result.outcome.value)
            print(json.dumps({
                "employees": count, "snapshot_hash": fingerprint,
                "algorithm": result.algorithm.value, "outcomes": outcomes,
                "runs": 5, "runtime_ms_median": median(runtimes), "runtime_ms_max": max(runtimes),
                "valid": all(r.is_valid for r in reports),
                "missing_minutes_max": max(r.total_missing_minutes for r in reports),
                "overtime_minutes_max": max(r.total_ot_minutes for r in reports),
                "violations_max": max(len(r.violations) for r in reports),
            }, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()

from collections import defaultdict
from dataclasses import replace
from datetime import date, datetime, time, timedelta
from uuid import uuid4

from app.core.time import VN_TZ
from app.models.enums import OptimizationMode, SolverOutcome
from app.scheduling.cpsat_solver import CPSATSolver
from app.scheduling.domain import (
    CapabilityWindow,
    DemandSpec,
    EmployeeSpec,
    RuleConfig,
    SchedulingSnapshot,
    ShiftSpec,
)
from app.scheduling.validator import RuleValidator


def _build_fairness_snapshot() -> SchedulingSnapshot:
    """Build a balanced single-team pool where multiple eligible workers share shifts."""
    week_start = date(2027, 2, 1)
    team_id = uuid4()
    op_pos = uuid4()
    cap_op = uuid4()
    v_from = datetime(2026, 1, 1, 0, 0, tzinfo=VN_TZ)
    v_to = datetime(2028, 12, 31, 23, 59, tzinfo=VN_TZ)

    shifts: list[ShiftSpec] = []
    demands: list[DemandSpec] = []
    work_plan: list[tuple[datetime, datetime]] = []

    for offset in range(6):
        d = week_start + timedelta(days=offset)
        st = datetime.combine(d, time(7, 0), tzinfo=VN_TZ)
        en = st + timedelta(hours=12)
        sid = uuid4()
        shifts.append(ShiftSpec(sid, week_start, st, en, expected_team_id=team_id))
        demands.append(DemandSpec(sid, op_pos, "OPERATOR", 2))
        work_plan.append((st, en))

    employees = [
        EmployeeSpec(
            id=uuid4(),
            emp_code=f"NVF{i:02d}",
            full_name=f"Worker {i}",
            team_id=team_id,
            capabilities=(CapabilityWindow(cap_op, v_from, v_to),),
            work_plan_intervals=tuple(work_plan),
        )
        for i in range(1, 5)
    ]

    return SchedulingSnapshot(
        week_start=week_start,
        mode=OptimizationMode.INITIAL,
        rules=RuleConfig(),
        shifts=shifts,
        demands=demands,
        employees=employees,
        position_required_caps={op_pos: frozenset({cap_op})},
    )


def test_cpsat_workload_fairness_spread_and_validation() -> None:
    snap = _build_fairness_snapshot()
    res = CPSATSolver().solve(snap, time_limit_seconds=6.0, seed=42)

    assert res.outcome in (SolverOutcome.OPTIMAL, SolverOutcome.FEASIBLE)
    assert not res.shortages
    report = RuleValidator().validate(snap, res.assignments)
    assert report.is_valid
    assert not report.violations

    hours_by_emp: dict = defaultdict(float)
    for a in res.assignments:
        hours_by_emp[a.employee_id] += (a.end_at - a.start_at).total_seconds() / 3600.0

    # 6 shifts * 2 workers * 12h = 144h across 4 workers -> ideal 36h each
    assert len(hours_by_emp) == 4
    spread = max(hours_by_emp.values()) - min(hours_by_emp.values())
    assert spread <= 12.0


def test_cpsat_replan_with_warm_start_preserves_valid_assignments() -> None:
    snap = _build_fairness_snapshot()
    initial = CPSATSolver().solve(snap, time_limit_seconds=6.0, seed=42)
    assert initial.assignments

    replan_snap = replace(
        snap,
        mode=OptimizationMode.REPLAN,
        base_assignments=initial.assignments,
        replan_at=snap.shifts[0].start_at + timedelta(hours=1),
    )
    replanned = CPSATSolver().solve(replan_snap, time_limit_seconds=6.0, seed=42)

    assert replanned.outcome in (SolverOutcome.OPTIMAL, SolverOutcome.FEASIBLE)
    assert not replanned.shortages
    report = RuleValidator().validate(replan_snap, replanned.assignments)
    assert report.is_valid
    assert not report.violations

    before_keys = {(a.employee_id, a.shift_id, a.position_id, a.segment_no) for a in initial.assignments}
    after_keys = {(a.employee_id, a.shift_id, a.position_id, a.segment_no) for a in replanned.assignments}
    assert before_keys == after_keys

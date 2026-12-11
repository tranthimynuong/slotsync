from dataclasses import replace
from datetime import date, datetime, time, timedelta
from uuid import UUID, uuid4

from app.core.time import VN_TZ
from app.models.enums import OptimizationMode
from app.scheduling.cpsat_solver import CPSATSolver
from app.scheduling.domain import (
    CapabilityWindow,
    DemandSpec,
    EmployeeSpec,
    ModuleWindow,
    RuleConfig,
    SchedulingSnapshot,
    ShiftSpec,
)
from app.scheduling.fingerprint import (
    compute_data_fingerprint,
    deserialize_snapshot,
    serialize_snapshot,
)
from app.scheduling.greedy_solver import GreedySolver
from app.scheduling.validator import RuleValidator


def _build_ds01_snapshot() -> SchedulingSnapshot:
    """Build exact 30-employee, 4-team, 42-day cycle baseline dataset (Section 4.1)."""
    week_start = date(2027, 1, 4)
    teams = {code: uuid4() for code in ("TEAM_A", "TEAM_B", "TEAM_C", "TEAM_D")}
    op_pos, maint_pos = uuid4(), uuid4()
    cap_op, cap_maint, cap_cert = uuid4(), uuid4(), uuid4()
    v_from = datetime(2026, 1, 1, 0, 0, tzinfo=VN_TZ)
    v_to = datetime(2028, 12, 31, 23, 59, tzinfo=VN_TZ)

    # Generate 14 shifts (7 days x 2 shifts) and team cycle mapping
    shifts: list[ShiftSpec] = []
    demands: list[DemandSpec] = []
    team_work_plans: dict[UUID, list[tuple[datetime, datetime]]] = {tid: [] for tid in teams.values()}

    for offset in range(7):
        d = week_start + timedelta(days=offset)
        day_team = teams["TEAM_A"] if offset % 2 == 0 else teams["TEAM_B"]
        night_team = teams["TEAM_C"] if offset % 2 == 0 else teams["TEAM_D"]

        for start_clock, exp_team in ((time(7, 0), day_team), (time(19, 0), night_team)):
            sid = uuid4()
            st = datetime.combine(d, start_clock, tzinfo=VN_TZ)
            en = st + timedelta(hours=12)
            shifts.append(ShiftSpec(sid, week_start, st, en, expected_team_id=exp_team))
            demands.append(DemandSpec(sid, op_pos, "OPERATOR", 4))
            demands.append(DemandSpec(sid, maint_pos, "MAINTENANCE", 1))
            team_work_plans[exp_team].append((st, en))

    composition = [("TEAM_A", 6, 2), ("TEAM_B", 6, 2), ("TEAM_C", 5, 2), ("TEAM_D", 5, 2)]
    employees: list[EmployeeSpec] = []
    idx = 1
    for t_code, op_n, m_n in composition:
        tid = teams[t_code]
        wps = tuple(team_work_plans[tid])
        for _ in range(op_n):
            employees.append(
                EmployeeSpec(
                    id=uuid4(),
                    emp_code=f"NV{idx:03d}",
                    full_name=f"Op {idx}",
                    team_id=tid,
                    capabilities=(
                        CapabilityWindow(cap_op, v_from, v_to),
                        CapabilityWindow(cap_cert, v_from, v_to),
                    ),
                    work_plan_intervals=wps,
                )
            )
            idx += 1
        for j in range(m_n):
            caps = [CapabilityWindow(cap_maint, v_from, v_to), CapabilityWindow(cap_cert, v_from, v_to)]
            if j == 0:
                caps.append(CapabilityWindow(cap_op, v_from, v_to))
            employees.append(
                EmployeeSpec(
                    id=uuid4(),
                    emp_code=f"NV{idx:03d}",
                    full_name=f"Maint {idx}",
                    team_id=tid,
                    capabilities=tuple(caps),
                    work_plan_intervals=wps,
                )
            )
            idx += 1

    return SchedulingSnapshot(
        week_start=week_start,
        rules=RuleConfig(),
        employees=tuple(employees),
        position_required_caps={
            op_pos: frozenset({cap_op, cap_cert}),
            maint_pos: frozenset({cap_maint, cap_cert}),
        },
        shifts=tuple(shifts),
        demands=tuple(demands),
        mode=OptimizationMode.INITIAL,
    )


def test_t01_cpsat_and_greedy_achieve_100pct_coverage_zero_ot_on_ds01() -> None:
    """T01: Both CP-SAT and Greedy reach 100% coverage, 0 OT, and pass independent RuleValidator."""
    snap = _build_ds01_snapshot()
    validator = RuleValidator()

    greedy_res = GreedySolver().solve(snap)
    greedy_report = validator.validate(snap, greedy_res.assignments)
    assert greedy_report.is_valid, f"Greedy violations: {greedy_report.violations}"
    assert greedy_report.total_missing_minutes == 0
    assert greedy_report.total_ot_minutes == 0

    cpsat_res = CPSATSolver().solve(snap, time_limit_seconds=8.0, seed=42)
    cpsat_report = validator.validate(snap, cpsat_res.assignments)
    assert cpsat_report.is_valid, f"CP-SAT violations: {cpsat_report.violations}"
    assert cpsat_report.total_missing_minutes == 0
    assert cpsat_report.total_ot_minutes == 0
    assert cpsat_res.runtime_ms <= 10_000


def test_snapshot_archive_is_complete_and_order_independent() -> None:
    snap = _build_ds01_snapshot()
    payload = serialize_snapshot(snap)
    restored = deserialize_snapshot(payload)
    assert serialize_snapshot(restored) == payload
    assert compute_data_fingerprint(payload) == compute_data_fingerprint(
        serialize_snapshot(replace(snap, employees=tuple(reversed(snap.employees)), demands=tuple(reversed(snap.demands))))
    )
    changed = replace(snap, demands=(replace(snap.demands[0], required_count=9), *snap.demands[1:]))
    assert compute_data_fingerprint(payload) != compute_data_fingerprint(serialize_snapshot(changed))


def test_fingerprint_ignores_module_membership_query_order() -> None:
    snap = _build_ds01_snapshot()
    windows = (ModuleWindow(uuid4(), snap.week_start, None), ModuleWindow(uuid4(), snap.week_start, None))
    first = replace(snap, employees=(replace(snap.employees[0], allowed_modules=windows), *snap.employees[1:]))
    second = replace(first, employees=(replace(first.employees[0], allowed_modules=tuple(reversed(windows))), *first.employees[1:]))
    assert compute_data_fingerprint(serialize_snapshot(first)) == compute_data_fingerprint(serialize_snapshot(second))


def test_module_membership_is_hard_constraint_for_both_solvers() -> None:
    week = date(2027, 1, 4)
    module_a, module_b = uuid4(), uuid4()
    team, position, shift_id = uuid4(), uuid4(), uuid4()
    start = datetime(2027, 1, 4, 7, tzinfo=VN_TZ)
    end = start + timedelta(hours=12)
    employee = EmployeeSpec(
        id=uuid4(), emp_code="MOD01", full_name="Module A worker", team_id=team,
        allowed_modules=(ModuleWindow(module_a, week, None),),
        work_plan_intervals=((start, end),),
    )
    snap = SchedulingSnapshot(
        week_start=week, rules=RuleConfig(), employees=(employee,),
        position_required_caps={position: frozenset()},
        shifts=(ShiftSpec(shift_id, week, start, end, module_id=module_b),),
        demands=(DemandSpec(shift_id, position, "OPERATOR", 1),),
    )
    for solver in (GreedySolver(), CPSATSolver()):
        result = solver.solve(snap) if isinstance(solver, GreedySolver) else solver.solve(snap, time_limit_seconds=2, seed=42)
        assert result.assignments == []
        assert result.shortages
    allowed = replace(snap, shifts=(replace(snap.shifts[0], module_id=module_a),))
    result = CPSATSolver().solve(allowed, time_limit_seconds=2, seed=42)
    assert result.assignments
    assert RuleValidator().validate(allowed, result.assignments).is_valid


def test_t09_cpsat_replan_activates_split_shift_when_no_full_shift_candidate() -> None:
    """T09: Two employees can only cover half-shifts (e1 free 07-13, e2 free 13-19) -> CP-SAT splits 6h+6h."""
    week_start = date(2027, 1, 4)
    team_a = uuid4()
    op_pos = uuid4()
    sid = uuid4()
    st = datetime(2027, 1, 4, 7, 0, tzinfo=VN_TZ)
    mid = datetime(2027, 1, 4, 13, 0, tzinfo=VN_TZ)
    en = datetime(2027, 1, 4, 19, 0, tzinfo=VN_TZ)

    e1 = EmployeeSpec(
        id=uuid4(),
        emp_code="NV001",
        full_name="Half 1",
        team_id=team_a,
        work_plan_intervals=((st, en),),
        approved_leaves=((mid, en),),  # unavailable segment 2
    )
    e2 = EmployeeSpec(
        id=uuid4(),
        emp_code="NV002",
        full_name="Half 2",
        team_id=team_a,
        work_plan_intervals=((st, en),),
        approved_leaves=((st, mid),),  # unavailable segment 1
    )
    snap = SchedulingSnapshot(
        week_start=week_start,
        rules=RuleConfig(),
        employees=(e1, e2),
        position_required_caps={op_pos: frozenset()},
        shifts=(ShiftSpec(sid, week_start, st, en),),
        demands=(DemandSpec(sid, op_pos, "OPERATOR", 1),),
        mode=OptimizationMode.REPLAN,
    )
    res = CPSATSolver().solve(snap, time_limit_seconds=6.0, seed=42)
    report = RuleValidator().validate(snap, res.assignments)

    assert report.is_valid, f"Split-shift violations: {report.violations}"
    assert report.total_missing_minutes == 0
    assert len(res.assignments) == 2
    assert {a.employee_id for a in res.assignments} == {e1.id, e2.id}
    assert all(a.is_split for a in res.assignments)


def test_br06_greedy_requires_three_seconds_before_split() -> None:
    week_start = date(2027, 1, 4)
    team_id, position_id, shift_id = uuid4(), uuid4(), uuid4()
    start = datetime(2027, 1, 4, 7, tzinfo=VN_TZ)
    middle = start + timedelta(hours=6)
    end = start + timedelta(hours=12)
    first = EmployeeSpec(id=uuid4(), emp_code="HALF1", full_name="First", team_id=team_id,
                         approved_leaves=((middle, end),), work_plan_intervals=((start, end),))
    second = EmployeeSpec(id=uuid4(), emp_code="HALF2", full_name="Second", team_id=team_id,
                          approved_leaves=((start, middle),), work_plan_intervals=((start, end),))
    snapshot = SchedulingSnapshot(
        week_start=week_start, rules=RuleConfig(), employees=(first, second),
        position_required_caps={position_id: frozenset()},
        shifts=(ShiftSpec(shift_id, week_start, start, end),),
        demands=(DemandSpec(shift_id, position_id, "OPERATOR", 1),), mode=OptimizationMode.REPLAN,
    )
    short_budget = GreedySolver().solve(snapshot, time_limit_seconds=2.0)
    assert short_budget.shortages and not short_budget.assignments
    enough_budget = GreedySolver().solve(snapshot, time_limit_seconds=6.0)
    assert not enough_budget.shortages
    assert len(enough_budget.assignments) == 2
    assert all(a.is_split for a in enough_budget.assignments)

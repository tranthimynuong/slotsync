from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

from app.core.time import VN_TZ
from app.models.enums import OptimizationMode, PreferenceType, SolverOutcome
from app.scheduling.cpsat_solver import CPSATSolver
from app.scheduling.domain import (
    AssignmentSpec,
    DemandSpec,
    EmployeeSpec,
    RuleConfig,
    SchedulingSnapshot,
    ShiftSpec,
)
from app.scheduling.fingerprint import (
    compute_assignment_signature,
    compute_data_fingerprint,
    serialize_snapshot,
)
from app.scheduling.greedy_solver import GreedySolver
from app.scheduling.recommender import evaluate_candidates
from app.scheduling.validator import RuleValidator


def test_cpsat_balance_diff_var_does_not_infeasible_when_wp_exceeds_max_hours_and_on_leave() -> None:
    """When wp_mins > max_hours_week*60 and employee is on leave (assigned=0), solver must remain FEASIBLE/OPTIMAL."""
    week_start = date(2027, 1, 4)
    team = uuid4()
    pos = uuid4()
    s_start = datetime(2027, 1, 4, 6, 0, tzinfo=VN_TZ)
    s_end = s_start + timedelta(hours=8)
    shift = ShiftSpec(id=uuid4(), week_start=week_start, start_at=s_start, end_at=s_end)

    # Employee with 56h work plan (> 48h max_hours_week) on approved leave all week
    wp_intervals = tuple(
        (datetime(2027, 1, 4 + d, 6, 0, tzinfo=VN_TZ), datetime(2027, 1, 4 + d, 14, 0, tzinfo=VN_TZ))
        for d in range(7)
    )
    emp_on_leave = EmployeeSpec(
        id=uuid4(),
        emp_code="NV01",
        full_name="On Leave",
        team_id=team,
        work_plan_intervals=wp_intervals,
        approved_leaves=((datetime(2027, 1, 4, 0, 0, tzinfo=VN_TZ), datetime(2027, 1, 11, 0, 0, tzinfo=VN_TZ)),),
    )
    emp_avail = EmployeeSpec(
        id=uuid4(),
        emp_code="NV02",
        full_name="Available",
        team_id=team,
        work_plan_intervals=((s_start, s_end),),
    )
    snap = SchedulingSnapshot(
        week_start=week_start,
        rules=RuleConfig(max_hours_week=48),
        employees=(emp_on_leave, emp_avail),
        position_required_caps={pos: frozenset()},
        shifts=(shift,),
        demands=(DemandSpec(shift.id, pos, "KV01_OP", 1),),
        mode=OptimizationMode.INITIAL,
    )
    res = CPSATSolver().solve(snap, time_limit_seconds=5.0)
    assert res.outcome in (SolverOutcome.OPTIMAL, SolverOutcome.FEASIBLE)
    assert len(res.assignments) == 2
    assert all(a.employee_id == emp_avail.id for a in res.assignments)


def test_validator_br04_ignores_historical_ot_over_cap_when_zero_ot_added_this_week() -> None:
    week_start = date(2027, 1, 4)
    team = uuid4()
    pos = uuid4()
    s_start = datetime(2027, 1, 4, 6, 0, tzinfo=VN_TZ)
    s_mid = s_start + timedelta(hours=4)
    s_end = s_start + timedelta(hours=8)
    shift = ShiftSpec(id=uuid4(), week_start=week_start, start_at=s_start, end_at=s_end)

    emp = EmployeeSpec(
        id=uuid4(),
        emp_code="NV01",
        full_name="Regular Worker",
        team_id=team,
        work_plan_intervals=((s_start, s_end),),
        committed_ot_by_day={date(2027, 1, 2): 3000},  # historical > monthly limit 2400
    )
    snap = SchedulingSnapshot(
        week_start=week_start,
        rules=RuleConfig(),
        employees=(emp,),
        position_required_caps={pos: frozenset()},
        shifts=(shift,),
        demands=(DemandSpec(shift.id, pos, "KV01_OP", 1),),
    )
    asgns = [
        AssignmentSpec(emp.id, shift.id, pos, 1, 1, s_start, s_mid, team, team, 0),
        AssignmentSpec(emp.id, shift.id, pos, 1, 2, s_mid, s_end, team, team, 0),
    ]
    report = RuleValidator().validate(snap, asgns)
    assert report.is_valid


def test_validator_rejects_orphan_half_shift_in_initial_mode() -> None:
    week_start = date(2027, 1, 4)
    team = uuid4()
    pos = uuid4()
    s_start = datetime(2027, 1, 4, 6, 0, tzinfo=VN_TZ)
    s_mid = s_start + timedelta(hours=4)
    s_end = s_start + timedelta(hours=8)
    shift = ShiftSpec(id=uuid4(), week_start=week_start, start_at=s_start, end_at=s_end)
    emp = EmployeeSpec(id=uuid4(), emp_code="NV01", full_name="Worker", team_id=team, work_plan_intervals=((s_start, s_end),))
    snap = SchedulingSnapshot(
        week_start=week_start,
        rules=RuleConfig(),
        employees=(emp,),
        position_required_caps={pos: frozenset()},
        shifts=(shift,),
        demands=(DemandSpec(shift.id, pos, "KV01_OP", 1),),
        mode=OptimizationMode.INITIAL,
    )
    report = RuleValidator().validate(snap, [AssignmentSpec(emp.id, shift.id, pos, 1, 1, s_start, s_mid, team, team, 0)])
    assert any(v.code == "BR06" for v in report.violations)


def test_greedy_replan_preserves_base_and_guards_missing_locked_employee() -> None:
    week_start = date(2027, 1, 4)
    team = uuid4()
    pos = uuid4()
    s1_start = datetime(2027, 1, 4, 6, 0, tzinfo=VN_TZ)
    s1_mid = s1_start + timedelta(hours=4)
    s1_end = s1_start + timedelta(hours=8)
    s2_start = datetime(2027, 1, 5, 6, 0, tzinfo=VN_TZ)
    s2_mid = s2_start + timedelta(hours=4)
    s2_end = s2_start + timedelta(hours=8)
    sh1 = ShiftSpec(id=uuid4(), week_start=week_start, start_at=s1_start, end_at=s1_end)
    sh2 = ShiftSpec(id=uuid4(), week_start=week_start, start_at=s2_start, end_at=s2_end)

    departed_id = uuid4()
    emp_keep = EmployeeSpec(id=uuid4(), emp_code="NV02", full_name="Keep", team_id=team, work_plan_intervals=((s2_start, s2_end),))
    emp_other = EmployeeSpec(id=uuid4(), emp_code="NV01", full_name="Other", team_id=team, work_plan_intervals=((s2_start, s2_end),))
    base = (
        AssignmentSpec(departed_id, sh1.id, pos, 1, 1, s1_start, s1_mid, team, team, 0),
        AssignmentSpec(departed_id, sh1.id, pos, 1, 2, s1_mid, s1_end, team, team, 0),
        AssignmentSpec(emp_keep.id, sh2.id, pos, 1, 1, s2_start, s2_mid, team, team, 0),
        AssignmentSpec(emp_keep.id, sh2.id, pos, 1, 2, s2_mid, s2_end, team, team, 0),
    )
    snap = SchedulingSnapshot(
        week_start=week_start,
        rules=RuleConfig(),
        employees=(emp_other, emp_keep),
        position_required_caps={pos: frozenset()},
        shifts=(sh1, sh2),
        demands=(DemandSpec(sh1.id, pos, "KV01_OP", 1), DemandSpec(sh2.id, pos, "KV01_OP", 1)),
        base_assignments=base,
        mode=OptimizationMode.REPLAN,
        replan_at=s1_start + timedelta(hours=1),
    )
    res = GreedySolver().solve(snap)
    # Departed locked assignment preserved without KeyError; future base assignment for emp_keep preserved
    sh2_emps = {a.employee_id for a in res.assignments if a.shift_id == sh2.id}
    assert sh2_emps == {emp_keep.id}


def test_recommender_hides_colleague_preferences_and_counts_boundary_hours() -> None:
    week_start = date(2027, 1, 4)
    team = uuid4()
    pos = uuid4()
    s_start = datetime(2027, 1, 5, 6, 0, tzinfo=VN_TZ)
    s_mid = s_start + timedelta(hours=4)
    s_end = s_start + timedelta(hours=8)
    shift = ShiftSpec(id=uuid4(), week_start=week_start, start_at=s_start, end_at=s_end)

    # 4h boundary overlap on Monday 00:00-04:00 from previous week's Sunday night shift
    emp = EmployeeSpec(
        id=uuid4(),
        emp_code="NV01",
        full_name="Peer",
        team_id=team,
        work_plan_intervals=((s_start, s_end),),
        boundary_assignments=((datetime(2027, 1, 3, 22, 0, tzinfo=VN_TZ), datetime(2027, 1, 4, 6, 0, tzinfo=VN_TZ)),),
    )
    snap = SchedulingSnapshot(
        week_start=week_start,
        rules=RuleConfig(),
        employees=(emp,),
        position_required_caps={pos: frozenset()},
        shifts=(shift,),
        demands=(DemandSpec(shift.id, pos, "KV01_OP", 1),),
        preferences={(emp.id, shift.id): PreferenceType.PREFER},
    )
    cands = evaluate_candidates(
        snap,
        [],
        shift,
        pos,
        [(1, s_start, s_mid), (2, s_mid, s_end)],
        RuleValidator(),
        include_ineligible=False,
    )
    assert len(cands) == 1
    assert cands[0]["weekly_minutes"] == 360  # 6h boundary inside Mon 00:00..06:00
    assert cands[0]["preferred"] is False
    assert all("nguyện vọng" not in r.lower() for r in cands[0]["reasons"])


def test_fingerprint_sorts_source_revisions_and_normalizes_utc() -> None:
    week_start = date(2027, 1, 4)
    shift_id = uuid4()
    pos_id = uuid4()
    dt_vn = datetime(2027, 1, 4, 6, 0, tzinfo=VN_TZ)
    dt_utc = dt_vn.astimezone(UTC)
    end_vn = dt_vn + timedelta(hours=8)
    end_utc = end_vn.astimezone(UTC)

    snap_a = SchedulingSnapshot(
        week_start=week_start,
        rules=RuleConfig(),
        employees=(),
        position_required_caps={},
        shifts=(ShiftSpec(id=shift_id, week_start=week_start, start_at=dt_vn, end_at=end_vn),),
        demands=(),
        source_plan_revisions=(("plan-b", 2, 1), ("plan-a", 1, 1)),
    )
    snap_b = SchedulingSnapshot(
        week_start=week_start,
        rules=RuleConfig(),
        employees=(),
        position_required_caps={},
        shifts=(ShiftSpec(id=shift_id, week_start=week_start, start_at=dt_utc, end_at=end_utc),),
        demands=(),
        source_plan_revisions=(("plan-a", 1, 1), ("plan-b", 2, 1)),
    )
    assert compute_data_fingerprint(serialize_snapshot(snap_a)) == compute_data_fingerprint(serialize_snapshot(snap_b))
    asgn_id = uuid4()
    assert compute_assignment_signature(
        assignment_id=asgn_id, shift_id=shift_id, start_at=dt_vn, end_at=end_vn, position_id=pos_id
    ) == compute_assignment_signature(
        assignment_id=asgn_id, shift_id=shift_id, start_at=dt_utc, end_at=end_utc, position_id=pos_id
    )

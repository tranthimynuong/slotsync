from datetime import date, datetime
from uuid import uuid4

from app.core.time import VN_TZ
from app.models.enums import OptimizationMode
from app.scheduling.domain import (
    AssignmentSpec,
    CapabilityWindow,
    DemandSpec,
    EmployeeSpec,
    RuleConfig,
    SchedulingSnapshot,
    ShiftSpec,
)
from app.scheduling.validator import RuleValidator, compute_ot_slices


def _dt(y: int, m: int, d: int, h: int, mi: int = 0) -> datetime:
    return datetime(y, m, d, h, mi, tzinfo=VN_TZ)


def test_t03_night_shift_boundary_12h_rest_violation() -> None:
    """T03: Sunday night (19:00 Sun -> 07:00 Mon) + Monday day (07:00 Mon -> 19:00 Mon) violates BR03."""
    team_a = uuid4()
    op_pos = uuid4()
    shift_mon_day = uuid4()
    emp = EmployeeSpec(
        id=uuid4(),
        emp_code="NV001",
        full_name="Test Op",
        team_id=team_a,
        boundary_assignments=((_dt(2027, 1, 3, 19), _dt(2027, 1, 4, 7)),),
    )
    shift = ShiftSpec(
        id=shift_mon_day,
        week_start=date(2027, 1, 4),
        start_at=_dt(2027, 1, 4, 7),
        end_at=_dt(2027, 1, 4, 19),
    )
    snap = SchedulingSnapshot(
        week_start=date(2027, 1, 4),
        rules=RuleConfig(),
        employees=(emp,),
        position_required_caps={op_pos: frozenset()},
        shifts=(shift,),
        demands=(DemandSpec(shift_mon_day, op_pos, "OPERATOR", 1),),
    )
    asgns = [
        AssignmentSpec(emp.id, shift_mon_day, op_pos, 1, 1, _dt(2027, 1, 4, 7), _dt(2027, 1, 4, 13), team_a),
        AssignmentSpec(emp.id, shift_mon_day, op_pos, 1, 2, _dt(2027, 1, 4, 13), _dt(2027, 1, 4, 19), team_a),
    ]
    report = RuleValidator().validate(snap, asgns)
    assert not report.is_valid
    assert any(v.code == "BR03" for v in report.violations)


def test_t04_week_boundary_48h_cap_includes_sunday_night_spillover() -> None:
    """T04: 7h Monday spillover from Sunday night + 4x12h shifts = 55h > 48h violates BR04."""
    team_a = uuid4()
    op_pos = uuid4()
    emp = EmployeeSpec(
        id=uuid4(),
        emp_code="NV002",
        full_name="Boundary Op",
        team_id=team_a,
        boundary_assignments=((_dt(2027, 1, 3, 19), _dt(2027, 1, 4, 7)),),
    )
    shifts = []
    demands = []
    asgns = []
    # 4 day shifts on Tue, Wed, Thu, Fri (each 12h = 48h + 7h spillover = 55h)
    for d in (5, 6, 7, 8):
        sid = uuid4()
        shifts.append(ShiftSpec(sid, date(2027, 1, 4), _dt(2027, 1, d, 7), _dt(2027, 1, d, 19)))
        demands.append(DemandSpec(sid, op_pos, "OPERATOR", 1))
        asgns.append(AssignmentSpec(emp.id, sid, op_pos, 1, 1, _dt(2027, 1, d, 7), _dt(2027, 1, d, 13), team_a))
        asgns.append(AssignmentSpec(emp.id, sid, op_pos, 1, 2, _dt(2027, 1, d, 13), _dt(2027, 1, d, 19), team_a))

    snap = SchedulingSnapshot(
        week_start=date(2027, 1, 4),
        rules=RuleConfig(),
        employees=(emp,),
        position_required_caps={op_pos: frozenset()},
        shifts=tuple(shifts),
        demands=tuple(demands),
    )
    report = RuleValidator().validate(snap, asgns)
    assert not report.is_valid
    assert any(v.code == "BR04" and "48 giờ/tuần" in v.message for v in report.violations)


def test_t10_block_split_shift_same_employee() -> None:
    """T10: Same employee assigned both segments with is_split=True violates BR06."""
    team_a = uuid4()
    op_pos = uuid4()
    sid = uuid4()
    emp = EmployeeSpec(id=uuid4(), emp_code="NV003", full_name="Split Op", team_id=team_a)
    shift = ShiftSpec(sid, date(2027, 1, 4), _dt(2027, 1, 4, 7), _dt(2027, 1, 4, 19))
    snap = SchedulingSnapshot(
        week_start=date(2027, 1, 4),
        rules=RuleConfig(),
        employees=(emp,),
        position_required_caps={op_pos: frozenset()},
        shifts=(shift,),
        demands=(DemandSpec(sid, op_pos, "OPERATOR", 1),),
    )
    asgns = [
        AssignmentSpec(emp.id, sid, op_pos, 1, 1, _dt(2027, 1, 4, 7), _dt(2027, 1, 4, 13), team_a, is_split=True),
        AssignmentSpec(emp.id, sid, op_pos, 1, 2, _dt(2027, 1, 4, 13), _dt(2027, 1, 4, 19), team_a, is_split=True),
    ]
    report = RuleValidator().validate(snap, asgns)
    assert not report.is_valid
    assert any(v.code == "BR06" for v in report.violations)


def test_br05_replan_cannot_empty_a_covered_source_shift() -> None:
    week = date(2027, 1, 4)
    team_id, position_id, source_id, target_id = uuid4(), uuid4(), uuid4(), uuid4()
    employee = EmployeeSpec(id=uuid4(), emp_code="SOURCE", full_name="Source worker", team_id=team_id)
    source = ShiftSpec(source_id, week, _dt(2027, 1, 4, 7), _dt(2027, 1, 4, 19))
    target = ShiftSpec(target_id, week, _dt(2027, 1, 5, 7), _dt(2027, 1, 5, 19))
    base = tuple(AssignmentSpec(employee.id, source_id, position_id, 1, segment,
                                _dt(2027, 1, 4, 7 if segment == 1 else 13),
                                _dt(2027, 1, 4, 13 if segment == 1 else 19), team_id)
                 for segment in (1, 2))
    moved = tuple(AssignmentSpec(employee.id, target_id, position_id, 1, segment,
                                 _dt(2027, 1, 5, 7 if segment == 1 else 13),
                                 _dt(2027, 1, 5, 13 if segment == 1 else 19), team_id)
                  for segment in (1, 2))
    snapshot = SchedulingSnapshot(
        week_start=week, rules=RuleConfig(), employees=(employee,),
        position_required_caps={position_id: frozenset()}, shifts=(source, target),
        demands=(DemandSpec(source_id, position_id, "OPERATOR", 1),
                 DemandSpec(target_id, position_id, "OPERATOR", 1)),
        mode=OptimizationMode.REPLAN, base_assignments=base, replan_at=_dt(2027, 1, 3, 12),
    )
    report = RuleValidator().validate(snapshot, moved)
    assert any(v.code == "BR05" for v in report.violations)


def test_br07_ot_excludes_union_of_overlapping_work_plans() -> None:
    employee = EmployeeSpec(
        id=uuid4(), emp_code="OT_UNION", full_name="Union", team_id=uuid4(),
        work_plan_intervals=((_dt(2027, 1, 4, 7), _dt(2027, 1, 4, 11)),
                             (_dt(2027, 1, 4, 10), _dt(2027, 1, 4, 15))),
    )
    minutes, by_day = compute_ot_slices(employee, _dt(2027, 1, 4, 7), _dt(2027, 1, 4, 19))
    assert minutes == 240
    assert by_day == {date(2027, 1, 4): 240}


def test_br04_counts_five_half_shifts_as_five_shifts() -> None:
    week = date(2027, 1, 4)
    employee = EmployeeSpec(id=uuid4(), emp_code="FIVE", full_name="Five", team_id=uuid4(),
                            work_plan_intervals=((_dt(2027, 1, 4, 0), _dt(2027, 1, 9, 0)),))
    position = uuid4()
    shifts = []
    demands = []
    assignments = []
    for day in range(4, 9):
        shift_id = uuid4()
        shifts.append(ShiftSpec(shift_id, week, _dt(2027, 1, day, 7), _dt(2027, 1, day, 19)))
        demands.append(DemandSpec(shift_id, position, "OPERATOR", 1))
        assignments.append(AssignmentSpec(employee.id, shift_id, position, 1, 1,
                                          _dt(2027, 1, day, 7), _dt(2027, 1, day, 13), employee.team_id))
    snapshot = SchedulingSnapshot(week_start=week, rules=RuleConfig(max_shifts_week=4), employees=(employee,),
                                  position_required_caps={position: frozenset()},
                                  shifts=tuple(shifts), demands=tuple(demands))
    report = RuleValidator().validate(snapshot, assignments)
    assert any(v.code == "BR04" and v.details.get("shift_count") == 5 for v in report.violations)


def test_t15_ot_daily_cap_across_midnight() -> None:
    """T15: Full night OT shift (19:00-07:00) puts 420m on next day > 360m daily cap (BR04)."""
    team_a = uuid4()
    op_pos = uuid4()
    sid = uuid4()
    # No work plan -> entire night shift is OT (300m on Jan 4 + 420m on Jan 5 > 360m)
    emp = EmployeeSpec(id=uuid4(), emp_code="NV004", full_name="OT Op", team_id=team_a)
    shift = ShiftSpec(sid, date(2027, 1, 4), _dt(2027, 1, 4, 19), _dt(2027, 1, 5, 7))
    snap = SchedulingSnapshot(
        week_start=date(2027, 1, 4),
        rules=RuleConfig(),
        employees=(emp,),
        position_required_caps={op_pos: frozenset()},
        shifts=(shift,),
        demands=(DemandSpec(sid, op_pos, "OPERATOR", 1),),
    )
    asgns = [
        AssignmentSpec(emp.id, sid, op_pos, 1, 1, _dt(2027, 1, 4, 19), _dt(2027, 1, 5, 1), team_a),
        AssignmentSpec(emp.id, sid, op_pos, 1, 2, _dt(2027, 1, 5, 1), _dt(2027, 1, 5, 7), team_a),
    ]
    report = RuleValidator().validate(snap, asgns)
    assert not report.is_valid
    assert any(v.code == "BR04" and "2027-01-05" in v.message for v in report.violations)


def test_t16_cert_expiring_mid_segment_is_rejected() -> None:
    """T16: CERT_OP expires at 12:00 -> rejected for segment 1 [07:00, 13:00)."""
    team_a = uuid4()
    op_pos = uuid4()
    cert_op = uuid4()
    sid = uuid4()
    emp = EmployeeSpec(
        id=uuid4(),
        emp_code="NV005",
        full_name="Expiring Cert Op",
        team_id=team_a,
        capabilities=(CapabilityWindow(cert_op, _dt(2026, 1, 1, 0), _dt(2027, 1, 4, 12)),),
        work_plan_intervals=((_dt(2027, 1, 4, 7), _dt(2027, 1, 4, 19)),),
    )
    shift = ShiftSpec(sid, date(2027, 1, 4), _dt(2027, 1, 4, 7), _dt(2027, 1, 4, 19))
    snap = SchedulingSnapshot(
        week_start=date(2027, 1, 4),
        rules=RuleConfig(),
        employees=(emp,),
        position_required_caps={op_pos: frozenset({cert_op})},
        shifts=(shift,),
        demands=(DemandSpec(sid, op_pos, "OPERATOR", 1),),
    )
    asgns = [
        AssignmentSpec(emp.id, sid, op_pos, 1, 1, _dt(2027, 1, 4, 7), _dt(2027, 1, 4, 13), team_a),
    ]
    report = RuleValidator().validate(snap, asgns)
    assert not report.is_valid
    assert any(v.code == "BR02" for v in report.violations)


def test_br09_locked_started_shift_cannot_be_altered() -> None:
    """BR09: In REPLAN mode, altering an assignment with start_at <= replan_at triggers BR09."""
    team_a = uuid4()
    op_pos = uuid4()
    sid = uuid4()
    e1 = EmployeeSpec(id=uuid4(), emp_code="NV001", full_name="E1", team_id=team_a)
    e2 = EmployeeSpec(id=uuid4(), emp_code="NV002", full_name="E2", team_id=team_a)
    shift = ShiftSpec(sid, date(2027, 1, 4), _dt(2027, 1, 4, 7), _dt(2027, 1, 4, 19))
    base = (
        AssignmentSpec(e1.id, sid, op_pos, 1, 1, _dt(2027, 1, 4, 7), _dt(2027, 1, 4, 13), team_a),
        AssignmentSpec(e1.id, sid, op_pos, 1, 2, _dt(2027, 1, 4, 13), _dt(2027, 1, 4, 19), team_a),
    )
    snap = SchedulingSnapshot(
        week_start=date(2027, 1, 4),
        rules=RuleConfig(),
        employees=(e1, e2),
        position_required_caps={op_pos: frozenset()},
        shifts=(shift,),
        demands=(DemandSpec(sid, op_pos, "OPERATOR", 1),),
        base_assignments=base,
        mode=OptimizationMode.REPLAN,
        replan_at=_dt(2027, 1, 4, 10, 30),
    )
    # Try swapping e1 out of already-started segment 1
    altered = [
        AssignmentSpec(e2.id, sid, op_pos, 1, 1, _dt(2027, 1, 4, 7), _dt(2027, 1, 4, 13), team_a),
        AssignmentSpec(e1.id, sid, op_pos, 1, 2, _dt(2027, 1, 4, 13), _dt(2027, 1, 4, 19), team_a),
    ]
    report = RuleValidator().validate(snap, altered)
    assert not report.is_valid
    assert any(v.code == "BR09" for v in report.violations)
    future_segment_changed = [
        base[0],
        AssignmentSpec(e2.id, sid, op_pos, 1, 2, _dt(2027, 1, 4, 13), _dt(2027, 1, 4, 19), team_a),
    ]
    assert any(v.code == "BR09" for v in RuleValidator().validate(snap, future_segment_changed).violations)

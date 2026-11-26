import uuid
from datetime import date, time, timedelta

from app.core.time import combine_vn
from app.services.constraints import (
    ConstraintLimits,
    EmployeeContext,
    Interval,
    RequirementContext,
    check_single_candidate_violations,
    compute_assignment_signature,
)
from app.services.optimizer import solve_cp_sat, solve_greedy


def _make_emp(
    code: str,
    team_id: uuid.UUID,
    qual_id: uuid.UUID,
    *,
    work_days: list[int] | None = None,
    week_start: date = date(2026, 11, 23),
    shift_type: str = "DAY",
    leave_intervals: list[Interval] | None = None,
    external_assignments: list[Interval] | None = None,
    work_plan_intervals: list[Interval] | None = None,
    ot_month_minutes: int = 0,
    preferred_shift_ids: set[uuid.UUID] | None = None,
) -> EmployeeContext:
    rot = {}
    for offset in range(7):
        d = week_start + timedelta(days=offset)
        dow = offset + 1
        rot[d] = shift_type if (work_days is None or dow in work_days) else "OFF"
    return EmployeeContext(
        id=uuid.uuid4(),
        code=code,
        full_name=f"Employee {code}",
        is_active=True,
        home_team_id=team_id,
        qualifications={qual_id: [(date(2025, 1, 1), date(2028, 12, 31))]},
        work_plan_intervals=work_plan_intervals or [],
        leave_intervals=leave_intervals or [],
        ot_minutes_by_month={(week_start.year, week_start.month): ot_month_minutes} if ot_month_minutes else {},
        ot_minutes_by_year={week_start.year: ot_month_minutes} if ot_month_minutes else {},
        external_assignments=external_assignments or [],
        preferred_shift_ids=preferred_shift_ids or set(),
        rotation_by_date=rot,
    )


def test_cp_sat_full_coverage_weekly():
    ws = date(2026, 11, 23)
    team_a = uuid.uuid4()
    pos_op = uuid.uuid4()
    qual_op = uuid.uuid4()

    emps = [_make_emp(f"NV00{i}", team_a, qual_op, work_days=[1, 2, 3, 4], week_start=ws) for i in range(1, 6)]
    reqs = []
    for offset in range(4):
        day = ws + timedelta(days=offset)
        s = combine_vn(day, time(7, 0))
        e = s + timedelta(hours=12)
        reqs.append(
            RequirementContext(
                id=uuid.uuid4(),
                shift_id=uuid.uuid4(),
                position_id=pos_op,
                position_code="OPERATOR",
                team_id=team_a,
                team_code="A",
                shift_type="DAY",
                starts_at=s,
                ends_at=e,
                week_start=ws,
                required_count=3,
                required_qualification_ids={qual_op},
            )
        )

    res = solve_cp_sat(requirements=reqs, employees=emps)
    assert res.solver_status == "OPTIMAL"
    assert res.objective_metrics is not None
    assert res.objective_metrics.shortage_person_minutes == 0
    assert len(res.shortages) == 0
    assert len(res.assignments) == 12


def test_cp_sat_reports_shortage_when_understaffed():
    ws = date(2026, 11, 23)
    team_a = uuid.uuid4()
    pos_bt = uuid.uuid4()
    qual_bt = uuid.uuid4()

    emps = [_make_emp("NV001", team_a, qual_bt, work_days=[1], week_start=ws)]
    s = combine_vn(ws, time(7, 0))
    e = s + timedelta(hours=12)
    req = RequirementContext(
        id=uuid.uuid4(),
        shift_id=uuid.uuid4(),
        position_id=pos_bt,
        position_code="MAINTENANCE",
        team_id=team_a,
        team_code="A",
        shift_type="DAY",
        starts_at=s,
        ends_at=e,
        week_start=ws,
        required_count=2,
        required_qualification_ids={qual_bt},
    )

    res = solve_cp_sat(requirements=[req], employees=emps)
    assert res.solver_status == "OPTIMAL"
    assert res.objective_metrics is not None
    assert res.objective_metrics.shortage_person_minutes == 720
    assert len(res.shortages) == 1
    assert res.shortages[0][3] == 1


def test_split_shift_midpoint_coverage_by_two_employees():
    """Nobody can cover the full 19:00-07:00 shift, so solver splits at 01:00 between two employees."""
    ws = date(2026, 11, 23)
    team_c = uuid.uuid4()
    pos_bt = uuid.uuid4()
    qual_bt = uuid.uuid4()

    s = combine_vn(ws, time(19, 0))
    mid = combine_vn(ws + timedelta(days=1), time(1, 0))
    e = combine_vn(ws + timedelta(days=1), time(7, 0))

    # Emp 1 is on leave from 01:00-07:00 (can only do first half 19:00-01:00)
    emp1 = _make_emp(
        "NV017",
        team_c,
        qual_bt,
        work_days=[1],
        week_start=ws,
        shift_type="NIGHT",
        work_plan_intervals=[Interval(s, mid)],
        leave_intervals=[Interval(mid, e)],
    )
    # Emp 2 is on leave from 19:00-01:00 (can only do second half 01:00-07:00)
    emp2 = _make_emp(
        "NV018",
        team_c,
        qual_bt,
        work_days=[1],
        week_start=ws,
        shift_type="NIGHT",
        work_plan_intervals=[Interval(mid, e)],
        leave_intervals=[Interval(s, mid)],
    )

    req = RequirementContext(
        id=uuid.uuid4(),
        shift_id=uuid.uuid4(),
        position_id=pos_bt,
        position_code="MAINTENANCE",
        team_id=team_c,
        team_code="C",
        shift_type="NIGHT",
        starts_at=s,
        ends_at=e,
        week_start=ws,
        required_count=1,
        required_qualification_ids={qual_bt},
    )

    res = solve_cp_sat(requirements=[req], employees=[emp1, emp2], rescheduling=True)
    assert res.solver_status == "OPTIMAL"
    assert res.objective_metrics is not None
    assert res.objective_metrics.shortage_person_minutes == 0
    assert len(res.assignments) == 2
    by_emp = {a.employee_id: (a.starts_at, a.ends_at) for a in res.assignments}
    assert by_emp[emp1.id] == (s, mid)
    assert by_emp[emp2.id] == (mid, e)


def test_12h_rest_enforced_across_midnight_and_adjacent_week():
    ws = date(2026, 11, 23)
    team_c = uuid.uuid4()
    pos_bt = uuid.uuid4()
    qual_bt = uuid.uuid4()

    # Employee just finished a Sunday day shift at 19:00 on 2026-11-22
    prev_start = combine_vn(date(2026, 11, 22), time(7, 0))
    prev_end = combine_vn(date(2026, 11, 22), time(19, 0))
    emp = _make_emp(
        "NV024",
        team_c,
        qual_bt,
        work_days=[1],
        week_start=ws,
        shift_type="NIGHT",
        external_assignments=[Interval(prev_start, prev_end)],
    )

    # Candidate segment starting at 01:00 on Monday (only 6h rest after 19:00) -> MUST FAIL REST_LT_12H
    seg_s = combine_vn(date(2026, 11, 23), time(1, 0))
    seg_e = combine_vn(date(2026, 11, 23), time(7, 0))
    req = RequirementContext(
        id=uuid.uuid4(),
        shift_id=uuid.uuid4(),
        position_id=pos_bt,
        position_code="MAINTENANCE",
        team_id=team_c,
        team_code="C",
        shift_type="NIGHT",
        starts_at=combine_vn(date(2026, 11, 22), time(19, 0)),
        ends_at=seg_e,
        week_start=date(2026, 11, 16),
        required_count=1,
        required_qualification_ids={qual_bt},
    )

    violations, _, _ = check_single_candidate_violations(emp, req, seg_s, seg_e, [], ConstraintLimits())
    codes = {v.code for v in violations}
    assert "REST_LT_12H" in codes


def test_overtime_signature_changes_when_interval_changes():
    emp_id = uuid.uuid4()
    s = combine_vn(date(2026, 11, 25), time(19, 0))
    m = combine_vn(date(2026, 11, 26), time(1, 0))
    e = combine_vn(date(2026, 11, 26), time(7, 0))
    sig1 = compute_assignment_signature(emp_id, s, m, [(s, m, 360)])
    sig2 = compute_assignment_signature(emp_id, m, e, [(m, e, 360)])
    assert sig1 != sig2


def test_greedy_baseline_runs_cleanly():
    ws = date(2026, 11, 23)
    team_a = uuid.uuid4()
    pos_op = uuid.uuid4()
    qual_op = uuid.uuid4()
    emps = [_make_emp(f"NV00{i}", team_a, qual_op, work_days=[1, 2], week_start=ws) for i in range(1, 5)]
    reqs = [
        RequirementContext(
            id=uuid.uuid4(),
            shift_id=uuid.uuid4(),
            position_id=pos_op,
            position_code="OPERATOR",
            team_id=team_a,
            team_code="A",
            shift_type="DAY",
            starts_at=combine_vn(ws, time(7, 0)),
            ends_at=combine_vn(ws, time(19, 0)),
            week_start=ws,
            required_count=2,
            required_qualification_ids={qual_op},
        )
    ]
    res = solve_greedy(requirements=reqs, employees=emps)
    assert res.objective_metrics is not None
    assert res.objective_metrics.shortage_person_minutes == 0
    assert len(res.assignments) == 2


def test_8h_4crew_max_4_consecutive_days_and_rest_2_after_shift1():
    """In shift_8h_4crew mode: after 4 consecutive days of Ca 1, must rest 2 full days (d+1 & d+2 off)."""
    ws = date(2026, 11, 23)  # Monday
    team_a = uuid.uuid4()
    pos_op = uuid.uuid4()
    qual_op = uuid.uuid4()

    # Employee just finished 4 consecutive days of Ca 1 (Nov 19, 20, 21, 22)
    prev_4_days = [
        Interval(combine_vn(date(2026, 11, 19 + i), time(6, 0)), combine_vn(date(2026, 11, 19 + i), time(14, 0)))
        for i in range(4)
    ]
    emp = _make_emp(
        "NV001",
        team_a,
        qual_op,
        work_days=[1, 2, 3, 4, 5, 6, 7],
        week_start=ws,
        external_assignments=prev_4_days,
    )
    reqs = []
    for offset in range(4):  # Nov 23, 24, 25, 26
        d = ws + timedelta(days=offset)
        s = combine_vn(d, time(6, 0))
        reqs.append(
            RequirementContext(
                id=uuid.uuid4(),
                shift_id=uuid.uuid4(),
                position_id=pos_op,
                position_code="OPERATOR",
                team_id=team_a,
                team_code="A",
                shift_type="DAY",
                starts_at=s,
                ends_at=s + timedelta(hours=8),
                week_start=ws,
                required_count=1,
                required_qualification_ids={qual_op},
            )
        )

    res = solve_cp_sat(
        requirements=reqs,
        employees=[emp],
        limits=ConstraintLimits(rule_mode="shift_8h_4crew"),
    )
    assert res.solver_status == "OPTIMAL"
    worked_days = {a.starts_at.date() for a in res.assignments}
    # Nov 23 and Nov 24 MUST be off (2 rest days after 4-day Ca 1 block); Nov 25 & 26 allowed
    assert date(2026, 11, 23) not in worked_days
    assert date(2026, 11, 24) not in worked_days
    assert date(2026, 11, 25) in worked_days


def test_12h_sunday_off_and_alternating_saturday():
    """In shift_12h_alt_sat mode: Sunday is always off, and employee cannot work two consecutive Saturdays."""
    ws = date(2026, 11, 23)  # Monday; Saturday = 2026-11-28, Sunday = 2026-11-29
    prev_sat = date(2026, 11, 21)
    team_a = uuid.uuid4()
    pos_op = uuid.uuid4()
    qual_op = uuid.uuid4()

    # Employee already worked previous Saturday (2026-11-21) -> must get 2026-11-28 Saturday off + Sunday off
    emp = _make_emp(
        "NV001",
        team_a,
        qual_op,
        work_days=[1, 2, 3, 4, 5, 6, 7],
        week_start=ws,
        external_assignments=[Interval(combine_vn(prev_sat, time(7, 0)), combine_vn(prev_sat, time(19, 0)))],
    )
    reqs = []
    for offset in (4, 5, 6):  # Fri, Sat, Sun
        d = ws + timedelta(days=offset)
        s = combine_vn(d, time(7, 0))
        reqs.append(
            RequirementContext(
                id=uuid.uuid4(),
                shift_id=uuid.uuid4(),
                position_id=pos_op,
                position_code="OPERATOR",
                team_id=team_a,
                team_code="A",
                shift_type="DAY",
                starts_at=s,
                ends_at=s + timedelta(hours=12),
                week_start=ws,
                required_count=1,
                required_qualification_ids={qual_op},
            )
        )

    res = solve_cp_sat(
        requirements=reqs,
        employees=[emp],
        limits=ConstraintLimits(rule_mode="shift_12h_alt_sat"),
    )
    assert res.solver_status == "OPTIMAL"
    worked_weekdays = {a.starts_at.weekday() for a in res.assignments}
    assert 4 in worked_weekdays  # Friday allowed
    assert 5 not in worked_weekdays  # Consecutive Saturday blocked
    assert 6 not in worked_weekdays  # Sunday blocked


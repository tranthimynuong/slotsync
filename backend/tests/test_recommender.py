from datetime import date, datetime
from uuid import uuid4

from app.core.time import VN_TZ, segment_bounds
from app.models.enums import PreferenceType
from app.scheduling.domain import (
    CapabilityWindow,
    DemandSpec,
    EmployeeSpec,
    RuleConfig,
    SchedulingSnapshot,
    ShiftSpec,
)
from app.scheduling.recommender import evaluate_candidates
from app.scheduling.validator import RuleValidator


def _dt(y: int, m: int, d: int, h: int, mi: int = 0) -> datetime:
    return datetime(y, m, d, h, mi, tzinfo=VN_TZ)


def test_recommender_ranks_same_team_zero_ot_prefer_first_and_explains_ineligible() -> None:
    team_a = uuid4()
    team_b = uuid4()
    pos_id = uuid4()
    cert_id = uuid4()
    shift_id = uuid4()

    start_at = _dt(2027, 1, 5, 7)
    end_at = _dt(2027, 1, 5, 19)
    shift = ShiftSpec(
        id=shift_id,
        week_start=date(2027, 1, 4),
        start_at=start_at,
        end_at=end_at,
        expected_team_id=team_a,
    )
    valid_cap = (CapabilityWindow(cert_id, _dt(2026, 1, 1, 0), _dt(2028, 1, 1, 0)),)

    # Best: same team, in work_plan (0 OT), PREFER
    emp_best = EmployeeSpec(
        id=uuid4(),
        emp_code="NV01",
        full_name="Best Peer",
        team_id=team_a,
        capabilities=valid_cap,
        work_plan_intervals=((start_at, end_at),),
    )
    # Second: cross team, 0 OT, AVOID
    emp_avoid = EmployeeSpec(
        id=uuid4(),
        emp_code="NV02",
        full_name="Avoid Peer",
        team_id=team_b,
        capabilities=valid_cap,
        work_plan_intervals=((start_at, end_at),),
    )
    # Ineligible (BR02): approved leave overlaps shift
    emp_leave = EmployeeSpec(
        id=uuid4(),
        emp_code="NV03",
        full_name="On Leave",
        team_id=team_a,
        capabilities=valid_cap,
        approved_leaves=((_dt(2027, 1, 5, 0), _dt(2027, 1, 6, 0)),),
    )
    # Ineligible (BR02): missing required certification
    emp_no_cert = EmployeeSpec(
        id=uuid4(),
        emp_code="NV04",
        full_name="No Cert",
        team_id=team_a,
        capabilities=(),
    )

    snap = SchedulingSnapshot(
        week_start=date(2027, 1, 4),
        rules=RuleConfig(),
        employees=(emp_avoid, emp_leave, emp_no_cert, emp_best),
        position_required_caps={pos_id: frozenset({cert_id})},
        shifts=(shift,),
        demands=(DemandSpec(shift_id, pos_id, "OPERATOR", 1),),
        preferences={
            (emp_best.id, shift_id): PreferenceType.PREFER,
            (emp_avoid.id, shift_id): PreferenceType.AVOID,
        },
    )
    requested = [(p, *segment_bounds(shift.start_at, shift.split_minutes, shift.duration_minutes, p)) for p in (1, 2)]

    # Manager view: include_ineligible=True
    manager_rows = evaluate_candidates(
        snap,
        [],
        shift,
        pos_id,
        requested,
        RuleValidator(),
        include_ineligible=True,
    )
    assert len(manager_rows) == 4
    assert manager_rows[0]["employee_id"] == emp_best.id
    assert manager_rows[0]["eligible"] is True
    assert manager_rows[0]["score"] > manager_rows[1]["score"]
    assert "Đúng tổ trực" in manager_rows[0]["reasons"]
    assert manager_rows[1]["employee_id"] == emp_avoid.id
    assert manager_rows[1]["avoid"] is True

    ineligible_by_id = {r["employee_id"]: r for r in manager_rows if not r["eligible"]}
    assert set(ineligible_by_id.keys()) == {emp_leave.id, emp_no_cert.id}
    assert all(any(v["code"] == "BR02" for v in r["violations"]) for r in ineligible_by_id.values())

    # Employee view (NFR03): include_ineligible=False hides colleagues on leave / missing certs
    emp_rows = evaluate_candidates(
        snap,
        [],
        shift,
        pos_id,
        requested,
        RuleValidator(),
        exclude_employee_ids={emp_avoid.id},
        include_ineligible=False,
    )
    assert [r["employee_id"] for r in emp_rows] == [emp_best.id]
    assert emp_rows[0]["violations"] == []

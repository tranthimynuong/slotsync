from datetime import date, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.core.deps import ROLE_PERMISSIONS
from app.core.errors import BusinessRuleError
from app.core.time import VN_TZ, now_utc
from app.models.enums import OptimizationMode, UserRole
from app.scheduling.domain import (
    DemandSpec,
    EmployeeSpec,
    RuleConfig,
    SchedulingSnapshot,
    ShiftSpec,
)
from app.scheduling.validator import RuleValidator
from app.viewmodels.swap_vm import MIN_SWAP_LEAD_HOURS, SwapViewModel


def test_swap_rbac_permissions_matrix() -> None:
    assert set(ROLE_PERMISSIONS.keys()) == {
        UserRole.ADMIN,
        UserRole.MANAGER,
        UserRole.TEAM_LEAD,
        UserRole.HR,
        UserRole.EMPLOYEE,
    }
    assert "swap.read" in ROLE_PERMISSIONS[UserRole.MANAGER]
    assert "swap.decide" in ROLE_PERMISSIONS[UserRole.MANAGER]
    assert "swap.read" in ROLE_PERMISSIONS[UserRole.TEAM_LEAD]
    assert "swap.decide" not in ROLE_PERMISSIONS[UserRole.TEAM_LEAD]
    assert "swap.read" not in ROLE_PERMISSIONS[UserRole.ADMIN]


def test_swap_rejects_shift_within_two_hours_br09() -> None:
    vm = SwapViewModel.__new__(SwapViewModel)
    soon_shift = ShiftSpec(
        id=uuid4(),
        week_start=date(2027, 1, 4),
        start_at=now_utc() + timedelta(minutes=90),
        end_at=now_utc() + timedelta(hours=13, minutes=30),
    )
    with pytest.raises(BusinessRuleError) as exc:
        vm._assert_lead_time(soon_shift)
    assert exc.value.code == "BR09"

    ok_shift = ShiftSpec(
        id=uuid4(),
        week_start=date(2027, 1, 4),
        start_at=now_utc() + timedelta(hours=MIN_SWAP_LEAD_HOURS + 1),
        end_at=now_utc() + timedelta(hours=MIN_SWAP_LEAD_HOURS + 13),
    )
    vm._assert_lead_time(ok_shift)


def test_evaluate_target_for_swap_computes_voluntary_ot_and_enforces_br03() -> None:
    vm = SwapViewModel.__new__(SwapViewModel)
    vm.validator = RuleValidator()
    vm.schedule_vm = SimpleNamespace(
        _to_assignment_spec=lambda a: a,
    )

    team_a = uuid4()
    pos_id = uuid4()
    shift_id = uuid4()
    # 8h shift (4h split segment = 240m, within default 240m/day OT cap BR04)
    start_at = now_utc().astimezone(VN_TZ).replace(hour=6, minute=0, second=0, microsecond=0) + timedelta(days=3)
    mid_at = start_at + timedelta(hours=4)
    end_at = start_at + timedelta(hours=8)
    week_start = start_at.date() - timedelta(days=start_at.weekday())

    requester = EmployeeSpec(id=uuid4(), emp_code="NV01", full_name="Req", team_id=team_a)
    peer_ok = EmployeeSpec(id=uuid4(), emp_code="NV02", full_name="Peer OT", team_id=team_a)
    peer_tired = EmployeeSpec(
        id=uuid4(),
        emp_code="NV03",
        full_name="Peer Tired",
        team_id=team_a,
        boundary_assignments=((start_at - timedelta(hours=6), start_at),),
    )

    shift = ShiftSpec(
        id=shift_id,
        week_start=week_start,
        start_at=start_at,
        end_at=end_at,
        duration_minutes=480,
        split_minutes=240,
        expected_team_id=team_a,
    )
    other_emp = EmployeeSpec(id=uuid4(), emp_code="NV04", full_name="Other Seg2", team_id=team_a, work_plan_intervals=((mid_at, end_at),))
    snap = SchedulingSnapshot(
        week_start=week_start,
        rules=RuleConfig(),
        employees=(requester, peer_ok, peer_tired, other_emp),
        position_required_caps={pos_id: frozenset()},
        shifts=(shift,),
        demands=(DemandSpec(shift_id, pos_id, "OPERATOR", 1),),
        mode=OptimizationMode.REPLAN,
    )
    seg1 = SimpleNamespace(
        id=uuid4(),
        employee_id=requester.id,
        shift_id=shift_id,
        position_id=pos_id,
        slot_no=1,
        segment_no=1,
        start_at=start_at,
        end_at=mid_at,
        home_team_id=team_a,
        assigned_team_id=team_a,
        overtime_minutes=0,
        is_split=True,
        is_locked=False,
    )
    seg2 = SimpleNamespace(
        id=uuid4(),
        employee_id=other_emp.id,
        shift_id=shift_id,
        position_id=pos_id,
        slot_no=1,
        segment_no=2,
        start_at=mid_at,
        end_at=end_at,
        home_team_id=team_a,
        assigned_team_id=team_a,
        overtime_minutes=0,
        is_split=True,
        is_locked=False,
    )
    ver = SimpleNamespace(assignments=[seg1, seg2])

    proposed, target_ot = vm._evaluate_target_for_swap(ver, snap, [seg1], peer_ok.id)
    assert len(proposed) == 2
    assert any(a.employee_id == peer_ok.id and a.segment_no == 1 for a in proposed)
    assert target_ot == 240  # 4h voluntary OT outside work_plan

    with pytest.raises(BusinessRuleError) as exc:
        vm._evaluate_target_for_swap(ver, snap, [seg1], peer_tired.id)
    assert exc.value.code == "BR03"

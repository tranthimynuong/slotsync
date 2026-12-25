from datetime import UTC, date, datetime, time, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from sqlalchemy.exc import IntegrityError

from app.core.config import Settings
from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, classify_integrity_error
from app.core.time import VN_TZ, rotation_team_code
from app.models.enums import (
    IncidentStatus,
    LeaveType,
    ProposalStatus,
    ScheduleStatus,
    ShiftType,
    SwapMode,
    UserRole,
)
from app.models.hr import Employee, Position, Team
from app.models.identity import User
from app.models.shifts import RotationConfig, ShiftInstance, ShiftTemplate
from app.schemas.attendance import FingerprintEventRow, FingerprintImportRequest
from app.schemas.hr import WorkPlanGenerateRequest, WorkPlanUpdate
from app.schemas.operations import IncidentResolveRequest, TransferProposalReview
from app.schemas.payroll import PayrollRunAction
from app.schemas.planning import GenerateWeekFromMonthly
from app.schemas.requests import LeaveRequestCreate, ShiftSwapCreate
from app.schemas.shifts import GenerateWeekShiftsRequest
from app.viewmodels.attendance_vm import AttendanceViewModel
from app.viewmodels.hr_vm import HRViewModel
from app.viewmodels.ops_vm import OperationsViewModel
from app.viewmodels.payroll_vm import PayrollViewModel
from app.viewmodels.planning_vm import PlanningViewModel
from app.viewmodels.request_vm import RequestViewModel
from app.viewmodels.schedule_vm import ScheduleViewModel
from app.viewmodels.shift_vm import ShiftViewModel
from app.viewmodels.swap_vm import SwapViewModel


def _user(role: UserRole) -> User:
    return User(
        id=uuid4(),
        email=f"{role.value.lower()}@slotsync.vn",
        role=role,
        is_active=True,
        token_version=1,
    )


def test_default_gemini_model_is_flash_lite(monkeypatch) -> None:
    monkeypatch.delenv("GEMINI_MODEL", raising=False)
    assert Settings(_env_file=None).gemini_model == "gemini-2.5-flash-lite"


def test_rotation_team_code_supports_rot_4t_3s_8h_and_legacy_cycle() -> None:
    anchor = date(2026, 1, 5)
    phase_rules_3x8 = {
        "pattern": ["M", "M", "A", "A", "N", "N", "O", "O"],
        "team_offsets": {"TEAM_A": 0, "TEAM_B": 2, "TEAM_C": 4, "TEAM_D": 6},
    }
    assert rotation_team_code(date(2026, 1, 5), anchor, 8, phase_rules_3x8, "M") == "TEAM_A"
    assert rotation_team_code(date(2026, 1, 5), anchor, 8, phase_rules_3x8, "A") == "TEAM_B"
    assert rotation_team_code(date(2026, 1, 5), anchor, 8, phase_rules_3x8, "N") == "TEAM_C"
    assert rotation_team_code(date(2026, 1, 7), anchor, 8, phase_rules_3x8, "M") == "TEAM_D"
    assert rotation_team_code(date(2026, 1, 7), anchor, 8, phase_rules_3x8, "A") == "TEAM_A"
    assert rotation_team_code(date(2026, 1, 7), anchor, 8, phase_rules_3x8, "N") == "TEAM_B"

    legacy_rules = {
        "block_1": {"DAY_EVEN": "TEAM_A", "DAY_ODD": "TEAM_B", "NIGHT_EVEN": "TEAM_C", "NIGHT_ODD": "TEAM_D"},
        "block_2": {"DAY_EVEN": "TEAM_C", "DAY_ODD": "TEAM_D", "NIGHT_EVEN": "TEAM_A", "NIGHT_ODD": "TEAM_B"},
    }
    assert rotation_team_code(date(2026, 1, 5), anchor, 42, legacy_rules, "DAY") == "TEAM_A"
    assert rotation_team_code(date(2026, 1, 6), anchor, 42, legacy_rules, "NIGHT") == "TEAM_D"


def test_generate_work_plans_from_cycle_defaults_to_rot_4t_3s_8h_3x8h() -> None:
    req = WorkPlanGenerateRequest(week_start=date(2026, 1, 5))
    assert req.rotation_code == "ROT_4T_3S_8H"

    vm = HRViewModel.__new__(HRViewModel)
    vm.db = MagicMock()
    vm.hr_repo = MagicMock()
    vm.shift_repo = MagicMock()
    vm.sched_repo = MagicMock()
    vm.ops_repo = MagicMock()

    rot = RotationConfig(
        code="ROT_4T_3S_8H",
        name="3x8h",
        cycle_days=8,
        anchor_date=date(2026, 1, 5),
        phase_rules={
            "pattern": ["M", "M", "A", "A", "N", "N", "O", "O"],
            "team_offsets": {"TEAM_A": 0, "TEAM_B": 2, "TEAM_C": 4, "TEAM_D": 6},
        },
    )
    team_a = Team(id=uuid4(), code="TEAM_A", name="Tổ A")
    emp_a = Employee(id=uuid4(), emp_code="NV001", full_name="Test A", team_id=team_a.id)
    tpl_m = ShiftTemplate(id=uuid4(), code="M", name="Ca sáng", shift_type=ShiftType.DAY, start_time=time(6, 0), duration_minutes=480, split_minutes=240)
    shift_mon_m = ShiftInstance(
        id=uuid4(),
        template_id=tpl_m.id,
        week_start=date(2026, 1, 5),
        start_at=datetime(2026, 1, 5, 6, 0, tzinfo=VN_TZ),
        end_at=datetime(2026, 1, 5, 14, 0, tzinfo=VN_TZ),
    )
    shift_mon_m.template = tpl_m

    vm.hr_repo.get_rotation_config.return_value = rot
    vm.hr_repo.list_teams.return_value = [team_a]
    vm.hr_repo.list_employees.return_value = [emp_a]
    vm.shift_repo.list_shifts_for_week.return_value = [shift_mon_m]

    created = vm.generate_work_plans_from_cycle(
        _user(UserRole.HR), req, RequestMeta("req-1", None, None, None)
    )
    assert len(created) > 0
    assert all((wp.end_at - wp.start_at) == timedelta(hours=8) for wp in created)
    assert any(wp.shift_id == shift_mon_m.id for wp in created)


def test_shift_vm_generate_week_assigns_operator_count_for_kv_positions() -> None:
    vm = ShiftViewModel.__new__(ShiftViewModel)
    vm.db = MagicMock()
    vm.shift_repo = MagicMock()
    vm.hr_repo = MagicMock()
    vm.sched_repo = MagicMock()
    vm.ops_repo = MagicMock()

    vm.ops_repo.find_idempotency.return_value = None
    vm.shift_repo.list_shifts_for_week.side_effect = [[], []]
    tpl = ShiftTemplate(id=uuid4(), code="M", name="Ca sáng", shift_type=ShiftType.DAY, start_time=time(6, 0), duration_minutes=480, split_minutes=240)
    pos_op = Position(id=uuid4(), code="KV01_OP", name="Vận hành")
    pos_pkg = Position(id=uuid4(), code="KV05_PKG", name="Đóng gói")
    pos_mnt = Position(id=uuid4(), code="KV04_MNT", name="Bảo trì")
    vm.shift_repo.list_templates.return_value = [tpl]
    vm.hr_repo.list_positions.return_value = [pos_op, pos_pkg, pos_mnt]

    demands_added = []
    vm.shift_repo.add_demand.side_effect = demands_added.append

    vm.generate_week_shifts(
        _user(UserRole.MANAGER),
        GenerateWeekShiftsRequest(
            week_start=date(2027, 1, 4),
            default_operator_count=3,
            default_maintenance_count=1,
        ),
        RequestMeta("req-1", None, None, None),
    )
    counts_by_pos = {d.position_id: d.required_count for d in demands_added}
    assert counts_by_pos[pos_op.id] == 3
    assert counts_by_pos[pos_pkg.id] == 3
    assert counts_by_pos[pos_mnt.id] == 1


def test_classify_integrity_error_distinguishes_fk_check_and_unique() -> None:
    fk_exc = IntegrityError("INSERT", {}, SimpleNamespace(sqlstate="23503"))
    assert classify_integrity_error(fk_exc)[:2] == (422, "ERR_FOREIGN_KEY_VIOLATION")

    chk_exc = IntegrityError("UPDATE", {}, SimpleNamespace(sqlstate="23514"))
    assert classify_integrity_error(chk_exc)[:2] == (422, "ERR_CHECK_VIOLATION")

    uq_exc = IntegrityError("INSERT", {}, SimpleNamespace(sqlstate="23505"))
    assert classify_integrity_error(uq_exc)[:2] == (409, "ERR_UNIQUE_CONFLICT")

    locked_exc = IntegrityError("UPDATE", {}, Exception("ERR_TIMESHEET_LOCKED"))
    assert classify_integrity_error(locked_exc)[:2] == (409, "ERR_TIMESHEET_LOCKED")


def test_payroll_calculate_replays_via_ops_repo_idempotency() -> None:
    vm = PayrollViewModel.__new__(PayrollViewModel)
    vm.db = MagicMock()
    vm.payroll_repo = MagicMock()
    vm.ops_repo = MagicMock()

    period_id = uuid4()
    run_id = uuid4()
    cached_run = SimpleNamespace(id=run_id, status="DRAFT")
    vm.ops_repo.find_idempotency.return_value = SimpleNamespace(response_body={"run_id": str(run_id)})
    vm.payroll_repo.get_run.return_value = cached_run

    res = vm.calculate_draft_run(
        _user(UserRole.HR),
        period_id,
        run_kind="REGULAR",
        meta=RequestMeta("req-1", None, None, "idem-pay-1"),
    )
    assert res is cached_run
    vm.ops_repo.find_idempotency.assert_called_once()
    vm.payroll_repo.get_period.assert_not_called()


def test_idempotency_replay_across_endpoints() -> None:
    actor_hr = _user(UserRole.HR)
    actor_emp = _user(UserRole.EMPLOYEE)
    actor_mgr = _user(UserRole.MANAGER)
    meta = RequestMeta("req-1", None, None, "same-key")

    # 1. attendance/events/import
    att_vm = AttendanceViewModel(MagicMock())
    att_vm.events_vm.ops_repo = MagicMock()
    att_vm.events_vm.ops_repo.find_idempotency.return_value = SimpleNamespace(
        response_body={"imported_count": 2, "skipped_duplicates": 1, "errors": []}
    )
    imp = att_vm.import_fingerprint_events(
        actor_hr,
        FingerprintImportRequest(
            events=[
                FingerprintEventRow(
                    emp_code="NV001",
                    event_type="CHECK_IN",
                    occurred_at=datetime(2027, 1, 4, 6, 0, tzinfo=UTC),
                    device_code="FP-01",
                )
            ]
        ),
        meta,
    )
    assert imp.imported_count == 2
    assert imp.skipped_duplicates == 1

    # 2. attendance/reconcile
    att_vm.reconcile_vm.ops_repo = MagicMock()
    att_vm.reconcile_vm.att_repo = MagicMock()
    att_vm.reconcile_vm.ops_repo.find_idempotency.return_value = SimpleNamespace(response_body={"line_count": 1})
    att_vm.reconcile_vm.att_repo.list_lines.return_value = ["cached-line"]
    assert att_vm.reconcile_period(actor_hr, uuid4(), meta) == ["cached-line"]

    # 3. payroll/finalize & mark-paid
    pay_vm = PayrollViewModel.__new__(PayrollViewModel)
    pay_vm.db = MagicMock()
    pay_vm.ops_repo = MagicMock()
    pay_vm.payroll_repo = MagicMock()
    run_id = uuid4()
    pay_vm.ops_repo.find_idempotency.return_value = SimpleNamespace(response_body={"run_id": str(run_id)})
    pay_vm.payroll_repo.get_run.return_value = "cached-final-run"
    assert pay_vm.finalize_run(actor_hr, run_id, PayrollRunAction(revision=1), meta) == "cached-final-run"

    period_id = uuid4()
    pay_vm.ops_repo.find_idempotency.return_value = SimpleNamespace(response_body={"period_id": str(period_id)})
    pay_vm.payroll_repo.get_period.return_value = "cached-paid-period"
    assert pay_vm.mark_paid(actor_hr, period_id, PayrollRunAction(revision=2, payment_reference="TX-1"), meta) == "cached-paid-period"

    # 4. leave-requests
    req_vm = RequestViewModel.__new__(RequestViewModel)
    req_vm.db = MagicMock()
    req_vm.hr_repo = MagicMock()
    req_vm.req_repo = MagicMock()
    req_vm.ops_repo = MagicMock()
    req_vm.hr_repo.get_employee_by_user.return_value = SimpleNamespace(id=uuid4())
    req_vm.ops_repo.find_idempotency.return_value = SimpleNamespace(response_body={"leave_id": str(uuid4())})
    req_vm.req_repo.get_leave_request.return_value = "cached-leave"
    assert req_vm.create_leave_request(
        actor_emp,
        LeaveRequestCreate(
            leave_type=LeaveType.PLANNED,
            start_at=datetime(2027, 1, 5, 6, 0, tzinfo=UTC),
            end_at=datetime(2027, 1, 5, 14, 0, tzinfo=UTC),
            reason="Nghỉ phép năm",
        ),
        meta,
    ) == "cached-leave"

    # 5. shift-swaps
    swap_vm = SwapViewModel.__new__(SwapViewModel)
    swap_vm.db = MagicMock()
    swap_vm.hr_repo = MagicMock()
    swap_vm.ops_repo = MagicMock()
    swap_vm.swap_repo = MagicMock()
    swap_vm.hr_repo.get_employee_by_user.return_value = SimpleNamespace(id=uuid4())
    swap_vm.ops_repo.find_idempotency.return_value = SimpleNamespace(response_body={"swap_id": str(uuid4())})
    swap_vm.swap_repo.get_swap.return_value = SimpleNamespace(id=uuid4())
    swap_vm._build_swap_out = MagicMock(return_value=["cached-swap-out"])
    assert swap_vm.create_swap(
        actor_emp,
        ShiftSwapCreate(requester_assignment_id=uuid4(), mode=SwapMode.OPEN),
        meta,
    ) == "cached-swap-out"

    # 6. planning/weekly/generate
    plan_vm = PlanningViewModel.__new__(PlanningViewModel)
    plan_vm.db = MagicMock()
    plan_vm.ops_repo = MagicMock()
    plan_vm.ops_repo.find_idempotency.return_value = SimpleNamespace(
        response_body={"week_start": "2027-01-04", "shift_count": 21, "requirement_count": 105}
    )
    gen = plan_vm.generate_week_from_monthly(
        actor_mgr,
        GenerateWeekFromMonthly(annual_plan_id=uuid4(), week_start=date(2027, 1, 4)),
        meta,
    )
    assert gen == {"week_start": date(2027, 1, 4), "shift_count": 21, "requirement_count": 105}


def test_schedule_publish_state_and_team_lead_batch_query() -> None:
    vm = ScheduleViewModel.__new__(ScheduleViewModel)
    vm.db = MagicMock()
    vm.ops_repo = MagicMock()
    vm.sched_repo = MagicMock()
    vm.hr_repo = MagicMock()
    vm.ops_repo.find_idempotency.return_value = None

    vid = uuid4()
    vm.sched_repo.get_schedule_version.return_value = SimpleNamespace(
        id=vid, revision=1, status=ScheduleStatus.PUBLISHED, week_start=date(2027, 1, 4), leave_request_id=None
    )
    with pytest.raises(BusinessRuleError) as exc:
        vm.publish_batch(_user(UserRole.MANAGER), [(vid, 1)], None, RequestMeta("r", None, None, None))
    assert exc.value.code == "BR08"

    # Verify list_schedules_for_actor batches TEAM_LEAD counts without calling get_schedule
    v1 = SimpleNamespace(id=uuid4())
    v2 = SimpleNamespace(id=uuid4())
    team_id = uuid4()
    vm.sched_repo.list_schedule_versions.return_value = [v1, v2]
    vm.hr_repo.get_teams_by_lead.return_value = [SimpleNamespace(id=team_id)]
    vm.sched_repo.get_team_counts_for_versions.return_value = {v1.id: (4, 1)}
    vm.get_schedule = MagicMock()

    rows = vm.list_schedules_for_actor(_user(UserRole.TEAM_LEAD))
    assert rows == [v1]
    assert v1._assignment_count == 4
    assert v1._shortage_count == 1
    vm.get_schedule.assert_not_called()


def test_concurrency_status_and_revision_guards_and_ops_dtos() -> None:
    # HR work plan revision guard
    hr_vm = HRViewModel.__new__(HRViewModel)
    hr_vm.db = MagicMock()
    hr_vm.hr_repo = MagicMock()
    hr_vm.hr_repo.get_work_plan.return_value = SimpleNamespace(id=uuid4(), revision=2, week_start=date(2027, 1, 4))
    with pytest.raises(ConflictError):
        hr_vm.update_work_plan(
            _user(UserRole.HR),
            uuid4(),
            WorkPlanUpdate(revision=1),
            RequestMeta("r", None, None, None),
        )
    hr_vm.hr_repo.get_work_plan.assert_called_with(hr_vm.hr_repo.get_work_plan.call_args.args[0], for_update=True)

    # OperationsViewModel resolve_incident & review_transfer_proposal guards + DTOs
    ops_vm = OperationsViewModel.__new__(OperationsViewModel)
    ops_vm.db = MagicMock()
    ops_vm.ops_repo = MagicMock()
    ops_vm.ops_repo.get_incident.return_value = SimpleNamespace(id=uuid4(), status=IncidentStatus.RESOLVED)
    with pytest.raises(ConflictError):
        ops_vm.resolve_incident(
            _user(UserRole.MANAGER),
            uuid4(),
            IncidentResolveRequest(resolution_note="Done"),
            RequestMeta("r", None, None, None),
        )
    assert ops_vm.ops_repo.get_incident.call_args.kwargs.get("for_update") is True

    ops_vm.ops_repo.get_transfer_proposal.return_value = SimpleNamespace(id=uuid4(), status=ProposalStatus.APPROVED)
    with pytest.raises(ConflictError):
        ops_vm.review_transfer_proposal(
            _user(UserRole.MANAGER),
            uuid4(),
            TransferProposalReview(decision=ProposalStatus.REJECTED),
            RequestMeta("r", None, None, None),
        )
    assert ops_vm.ops_repo.get_transfer_proposal.call_args.kwargs.get("for_update") is True

    perms = OperationsViewModel.get_rbac_permissions()
    assert {p.role for p in perms} == {
        UserRole.ADMIN,
        UserRole.MANAGER,
        UserRole.TEAM_LEAD,
        UserRole.HR,
        UserRole.EMPLOYEE,
    }


def test_openapi_schema_exposes_module_lead_and_pagination_params() -> None:
    from app.main import app

    schema = app.openapi()
    paths = schema["paths"]
    assert "/api/v1/planning/modules/{module_id}/module-lead" in paths
    for route in (
        "/api/v1/leave-requests",
        "/api/v1/shift-swaps",
        "/api/v1/employees",
        "/api/v1/planning/annual",
        "/api/v1/planning/monthly",
        "/api/v1/planning/overtime-registrations",
        "/api/v1/incidents",
        "/api/v1/transfer-proposals",
        "/api/v1/overtime-requests",
    ):
        param_names = {p["name"] for p in paths[route]["get"].get("parameters", [])}
        assert {"limit", "offset"}.issubset(param_names), f"Missing pagination params on {route}"


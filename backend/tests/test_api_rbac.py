import asyncio
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.database import get_db
from app.core.deps import get_current_user
from app.main import app
from app.models.enums import UserRole
from app.models.identity import User


def _fake_user(role: UserRole) -> User:
    return User(
        id=uuid4(),
        email=f"{role.value.lower()}@slotsync.vn",
        role=role,
        is_active=True,
        token_version=1,
    )


def _dummy_db():
    yield None


async def _request(method: str, path: str, **kwargs) -> httpx.Response:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.request(method, path, **kwargs)


def test_health_and_openapi_routes() -> None:
    app.dependency_overrides[get_db] = _dummy_db
    try:
        with TestClient(app) as client:
            resp = client.get("/health")
            assert resp.status_code == 200
            assert resp.json()["status"] == "ok"

            schema = client.get("/openapi.json").json()
            paths = set(schema["paths"].keys())
            expected_prefixes = {
                "/api/v1/auth/login",
                "/api/v1/users",
                "/api/v1/employees",
                "/api/v1/shifts/generate-week",
                "/api/v1/optimization-runs",
                "/api/v1/schedules/{version_id}/publish",
                "/api/v1/overtime-requests/{ot_id}/respond",
                "/api/v1/audit-logs",
            }
            assert expected_prefixes.issubset(paths)
    finally:
        app.dependency_overrides.clear()


def test_t21_rbac_blocks_admin_and_employee_from_publishing_schedule() -> None:
    """T21: Neither ADMIN, EMPLOYEE, HR nor TEAM_LEAD may publish a schedule (403 Forbidden)."""
    app.dependency_overrides[get_db] = _dummy_db
    try:
        assert {r.value for r in UserRole} == {"ADMIN", "MANAGER", "TEAM_LEAD", "HR", "EMPLOYEE"}
        for role in (UserRole.ADMIN, UserRole.EMPLOYEE, UserRole.HR, UserRole.TEAM_LEAD):
            app.dependency_overrides[get_current_user] = lambda r=role: _fake_user(r)
            resp = asyncio.run(
                _request(
                    "POST",
                    f"/api/v1/schedules/{uuid4()}/publish",
                    json={"revision": 1},
                )
            )
            assert resp.status_code == 403
            body = resp.json()
            assert body["error"]["code"] == "ERR_FORBIDDEN"
    finally:
        app.dependency_overrides.clear()


def test_br10_emergency_replan_accepts_only_owners_approved_emergency_leave() -> None:
    from app.core.deps import RequestMeta
    from app.core.errors import ForbiddenError
    from app.models.enums import LeaveStatus, LeaveType, OptimizationMode
    from app.scheduling.domain import DemandSpec, RuleConfig, SchedulingSnapshot, ShiftSpec
    from app.schemas.scheduling import OptimizationRunCreate
    from app.viewmodels.schedule_vm import ScheduleViewModel

    actor = _fake_user(UserRole.EMPLOYEE)
    employee_id, leave_id = uuid4(), uuid4()
    vm = object.__new__(ScheduleViewModel)
    vm.req_repo = MagicMock()
    vm.hr_repo = MagicMock()
    vm.ops_repo = MagicMock()
    vm.sched_repo = MagicMock()
    vm.shift_repo = MagicMock()
    vm.db = MagicMock()
    vm.settings = SimpleNamespace(solver_time_limit_seconds=10.0)
    vm.hr_repo.get_employee_by_user.return_value = SimpleNamespace(id=employee_id)
    vm.req_repo.get_leave_request.return_value = SimpleNamespace(
        employee_id=employee_id, leave_type=LeaveType.EMERGENCY, status=LeaveStatus.APPROVED,
        start_at=datetime(2027, 1, 4, 0, tzinfo=UTC),
        end_at=datetime(2027, 1, 4, 0, tzinfo=UTC) + timedelta(hours=12),
    )
    vm.sched_repo.get_published_version.return_value = SimpleNamespace(id=uuid4())
    shift_id, position_id = uuid4(), uuid4()
    vm.build_snapshot = MagicMock(return_value=(
        SchedulingSnapshot(
            week_start=date(2027, 1, 4), rules=RuleConfig(), employees=(),
            position_required_caps={position_id: frozenset()},
            shifts=(ShiftSpec(shift_id, date(2027, 1, 4),
                              datetime(2027, 1, 4, 0, tzinfo=UTC),
                              datetime(2027, 1, 4, 12, tzinfo=UTC)),),
            demands=(DemandSpec(shift_id, position_id, "OPERATOR", 1),),
        ), SimpleNamespace(id=uuid4()), "fingerprint",
    ))
    vm.shift_repo.list_shifts_for_week.return_value = []
    payload = OptimizationRunCreate(week_start=date(2027, 1, 4), mode=OptimizationMode.REPLAN,
                                    leave_request_id=leave_id)
    meta = RequestMeta(uuid4(), None, None, "same-request")

    run = vm.create_optimization_run(actor, payload, meta, emergency_leave_trigger=True)
    assert run.requested_by == actor.id
    vm.sched_repo.add_optimization_run.assert_called_once()
    vm.ops_repo.save_idempotency.assert_not_called()
    vm.req_repo.get_leave_request.return_value.employee_id = uuid4()
    with pytest.raises(ForbiddenError):
        vm.create_optimization_run(actor, payload, meta, emergency_leave_trigger=True)
    vm.req_repo.get_leave_request.return_value.employee_id = employee_id
    vm.req_repo.get_leave_request.return_value.start_at += timedelta(days=7)
    vm.req_repo.get_leave_request.return_value.end_at += timedelta(days=7)
    with pytest.raises(ForbiddenError):
        vm.create_optimization_run(actor, payload, meta, emergency_leave_trigger=True)


@pytest.mark.parametrize("readiness", ["INVALID", "STALE", "WAITING_OT"])
def test_br08_publication_rejects_non_ready_versions(readiness: str) -> None:
    from app.core.deps import RequestMeta
    from app.core.errors import BusinessRuleError
    from app.models.enums import ScheduleReadiness, ScheduleStatus
    from app.viewmodels.schedule_vm import ScheduleViewModel

    vm = object.__new__(ScheduleViewModel)
    vm.ops_repo = MagicMock()
    vm.sched_repo = MagicMock()
    vm.req_repo = MagicMock()
    vm.db = MagicMock()
    vm.ops_repo.find_idempotency.return_value = None
    version_id = uuid4()
    version = SimpleNamespace(id=version_id, revision=1, status=ScheduleStatus.REVIEW,
                              week_start=date(2027, 1, 4), leave_request_id=None)
    vm.sched_repo.get_schedule_version.return_value = version
    vm._build_version_snapshot = MagicMock(return_value=(object(), object(), "fingerprint"))
    vm._validate_version_internal = MagicMock(
        return_value=SimpleNamespace(readiness=ScheduleReadiness(readiness)))
    vm._commit_single_publish = MagicMock()

    with pytest.raises(BusinessRuleError) as exc:
        vm.publish_batch(_fake_user(UserRole.MANAGER), [(version_id, 1)], None,
                         RequestMeta(uuid4(), None, None, None))
    assert exc.value.code == "BR08"
    vm._commit_single_publish.assert_not_called()
    vm.db.rollback.assert_called_once()


def test_unauthenticated_request_returns_standard_401_envelope() -> None:
    app.dependency_overrides[get_db] = _dummy_db
    try:
        resp = asyncio.run(_request("GET", "/api/v1/me"))
        assert resp.status_code == 401
        assert resp.json()["error"]["code"] == "ERR_UNAUTHORIZED"
    finally:
        app.dependency_overrides.clear()


def test_get_current_user_queries_db_without_stale_in_process_cache() -> None:
    from app.core.security import create_access_token
    from app.models.scheduling import ScheduleVersion

    user_id = uuid4()
    token = create_access_token(user_id=user_id, role=UserRole.MANAGER.value, token_version=1)
    creds = SimpleNamespace(credentials=token)

    class CountingDB:
        def __init__(self) -> None:
            self.calls = 0

        def get(self, model, pk):
            self.calls += 1
            return User(
                id=pk,
                email="mgr@slotsync.vn",
                role=UserRole.MANAGER,
                is_active=True,
                token_version=1,
            )

    db = CountingDB()
    u1 = get_current_user(db=db, credentials=creds)
    u2 = get_current_user(db=db, credentials=creds)
    assert db.calls == 2
    assert u1.id == u2.id == user_id

    ver = ScheduleVersion(week_start=None, version_no=1, rule_version_id=uuid4(), data_fingerprint="a" * 64)
    ver._assignment_count = 7
    ver._shortage_count = 2
    assert ver.assignment_count == 7
    assert ver.shortage_count == 2


def test_v7_fingerprint_routes_and_rbac_hardening() -> None:
    app.dependency_overrides[get_db] = _dummy_db
    try:
        with TestClient(app) as client:
            paths = set(client.get("/openapi.json").json()["paths"].keys())
            assert "/api/v1/attendance/events/import" in paths
            for removed in (
                "/api/v1/attendance/geofences",
                "/api/v1/attendance/gates",
                "/api/v1/attendance/events/self",
                "/api/v1/attendance/consents",
            ):
                assert removed not in paths

        # EMPLOYEE blocked from period history
        app.dependency_overrides[get_current_user] = lambda: _fake_user(UserRole.EMPLOYEE)
        resp_hist = asyncio.run(_request("GET", f"/api/v1/attendance/periods/{uuid4()}/history"))
        assert resp_hist.status_code == 403

        # Only HR may bulk-import fingerprint device events
        for role in (UserRole.ADMIN, UserRole.MANAGER, UserRole.TEAM_LEAD, UserRole.EMPLOYEE):
            app.dependency_overrides[get_current_user] = lambda r=role: _fake_user(r)
            resp_imp = asyncio.run(
                _request(
                    "POST",
                    "/api/v1/attendance/events/import",
                    json={"events": []},
                )
            )
            assert resp_imp.status_code == 403
    finally:
        app.dependency_overrides.clear()


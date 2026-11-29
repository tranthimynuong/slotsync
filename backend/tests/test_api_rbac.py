import asyncio
from uuid import uuid4

import httpx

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
    resp = asyncio.run(_request("GET", "/health"))
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"

    schema = asyncio.run(_request("GET", "/openapi.json")).json()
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


def test_t21_rbac_blocks_admin_and_employee_from_publishing_schedule() -> None:
    """T21: Neither ADMIN, EMPLOYEE, HR nor TEAM_LEAD may publish a schedule (403 Forbidden)."""
    app.dependency_overrides[get_db] = _dummy_db
    try:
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


def test_unauthenticated_request_returns_standard_401_envelope() -> None:
    app.dependency_overrides[get_db] = _dummy_db
    try:
        resp = asyncio.run(_request("GET", "/api/v1/me"))
        assert resp.status_code == 401
        assert resp.json()["error"]["code"] == "ERR_UNAUTHORIZED"
    finally:
        app.dependency_overrides.clear()

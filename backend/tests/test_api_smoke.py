import anyio
import httpx

from app.main import app


def _request(method: str, path: str, **kwargs) -> httpx.Response:
    async def _call() -> httpx.Response:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            return await client.request(method, path, **kwargs)

    return anyio.run(_call)


def test_health_endpoint():
    res = _request("GET", "/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["service"] == "slotsync-backend"
    assert body["timezone"] == "Asia/Ho_Chi_Minh"


def test_unauthenticated_error_contract():
    res = _request("GET", "/api/v1/auth/me")
    assert res.status_code == 401
    body = res.json()
    assert body["error"]["code"] == "UNAUTHENTICATED"
    assert "message" in body["error"]
    assert "details" in body["error"]


def test_validation_error_contract():
    res = _request("POST", "/api/v1/auth/login", json={"email": "not-an-email"})
    assert res.status_code == 422
    body = res.json()
    assert body["error"]["code"] == "INVALID_INPUT"


def test_openapi_contains_core_v1_routes():
    res = _request("GET", "/openapi.json")
    assert res.status_code == 200
    paths = set(res.json()["paths"].keys())
    expected = {
        "/health",
        "/health/db",
        "/api/v1/auth/login",
        "/api/v1/auth/me",
        "/api/v1/teams",
        "/api/v1/positions",
        "/api/v1/employees",
        "/api/v1/shift-templates",
        "/api/v1/shifts",
        "/api/v1/shifts/generate",
        "/api/v1/me/shifts",
        "/api/v1/me/schedule",
        "/api/v1/me/leave-requests",
        "/api/v1/me/overtime-consents",
        "/api/v1/leave-requests",
        "/api/v1/leave-requests/{leave_id}/decision",
        "/api/v1/schedule-weeks/{week_start}",
        "/api/v1/schedule-weeks/{week_start}/drafts",
        "/api/v1/schedule-drafts/{draft_id}",
        "/api/v1/schedule-drafts/{draft_id}/requirements",
        "/api/v1/schedule-drafts/{draft_id}/assignments",
        "/api/v1/schedule-drafts/{draft_id}/optimize",
        "/api/v1/schedule-drafts/optimize",
        "/api/v1/schedule-drafts/{draft_id}/validate",
        "/api/v1/schedule-drafts/{draft_id}/overtime-consents",
        "/api/v1/schedule-publications",
    }
    missing = expected - paths
    assert not missing, f"Missing routes: {missing}"

"""Six-role Live API smoke checks; only authentication sessions are written."""
import argparse
import os
from uuid import uuid4

import httpx

from seed.load_baseline import DEMO_PASSWORD, DEMO_USERS


def expect(response, status, label):
    if response.status_code != status:
        raise AssertionError(f"{label}: expected {status}, got {response.status_code}")
    print(f"PASS {label}")
    return response.json() if response.content else None


def verify(base_url):
    with httpx.Client(base_url=base_url.rstrip("/"), timeout=30) as client:
        expect(client.get("/ready"), 200, "database readiness")
        expect(client.get("/api/v1/me"), 401, "anonymous denied")
        for email, _, role in DEMO_USERS:
            auth = expect(client.post("/api/v1/auth/login", json={
                "email": email, "password": os.getenv("SLOTSYNC_TEST_PASSWORD", DEMO_PASSWORD),
            }), 200, f"{role.value} login")
            assert auth["user"]["role"] == role.value
            headers = {"Authorization": f"Bearer {auth['access_token']}"}
            try:
                me = expect(client.get("/api/v1/me", headers=headers), 200, f"{role.value} identity")
                expect(client.get("/api/v1/planning/annual", headers=headers),
                       403 if role.value in {"ADMIN", "EMPLOYEE"} else 200, f"{role.value} annual read")
                expect(client.get("/api/v1/planning/monthly", headers=headers),
                       403 if role.value in {"ADMIN", "EMPLOYEE"} else 200, f"{role.value} monthly read")
                expect(client.get("/api/v1/users", headers=headers), 200 if role.value == "ADMIN" else 403,
                       f"{role.value} account administration")
                expect(client.get("/api/v1/payroll/compensation-terms", headers=headers),
                       200 if role.value == "HR" else 403, f"{role.value} compensation isolation")
                expect(client.get("/api/v1/payroll/payslips", headers=headers),
                       200 if role.value in {"HR", "EMPLOYEE"} else 403, f"{role.value} payslip access")
                if role.value != "MANAGER":
                    expect(client.post(f"/api/v1/schedules/{uuid4()}/publish", headers=headers,
                                       json={"revision": 1}), 403, f"{role.value} cannot publish")
                if role.value == "ADMIN":
                    expect(client.get("/api/v1/attendance/periods", headers=headers), 403, "ADMIN cannot read attendance")
                    continue
                employees = expect(client.get("/api/v1/employees", headers=headers), 200, f"{role.value} employee scope")
                if role.value == "EMPLOYEE":
                    assert all(e["id"] == me["employee_id"] for e in employees)
                elif role.value == "TEAM_LEAD":
                    assert all(e["team_id"] in me["managed_team_ids"] for e in employees)
                periods = expect(client.get("/api/v1/attendance/periods", headers=headers), 200, f"{role.value} periods")
                for period in periods[:2]:
                    entries = expect(client.get(f"/api/v1/attendance/periods/{period['id']}/entries", headers=headers),
                                     200, f"{role.value} daily attendance")
                    if role.value in {"EMPLOYEE", "TEAM_LEAD"}:
                        assert {e["employee_id"] for e in entries} <= {e["id"] for e in employees}
                    expect(client.get(f"/api/v1/attendance/periods/{period['id']}/lines", headers=headers),
                           403 if role.value in {"SHIFT_LEAD", "TEAM_LEAD"} else 200, f"{role.value} monthly totals")
            finally:
                expect(client.post("/api/v1/auth/logout", headers=headers,
                                   json={"refresh_token": auth["refresh_token"]}), 200, f"{role.value} logout")
    print("All six-role Live API smoke checks passed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    verify(parser.parse_args().base_url)

"""Live E2E API verification script against running SlotSync v5.1 server.

Usage:
    uv run python scripts/test_live_api.py
"""

from datetime import date
import sys

import httpx

BASE_URL = "http://127.0.0.1:8000"
API = f"{BASE_URL}/api/v1"
DEMO_PASSWORD = "SlotSync@2027"
WEEK_START = date(2027, 1, 4).isoformat()


def check(cond: bool, msg: str) -> None:
    if not cond:
        print(f"  [FAIL] {msg}")
        sys.exit(1)
    print(f"  [PASS] {msg}")


def login(client: httpx.Client, email: str, password: str = DEMO_PASSWORD) -> dict:
    r = client.post(f"{API}/auth/login", json={"email": email, "password": password})
    check(r.status_code == 200, f"Login {email} -> 200 (got {r.status_code}: {r.text[:160]})")
    return r.json()


def hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def main() -> None:
    with httpx.Client(timeout=30.0) as client:
        print("=== 1. Health & Root ===")
        r = client.get(f"{BASE_URL}/health")
        check(r.status_code == 200 and r.json()["status"] == "ok", "GET /health -> 200 ok")
        r = client.get(f"{BASE_URL}/")
        check(r.status_code == 200, "GET / -> 200")

        print("\n=== 2. Auth & 5-Role Login ===")
        bad = client.post(f"{API}/auth/login", json={"email": "admin@slotsync.vn", "password": "wrong"})
        check(bad.status_code == 401 and bad.json()["error"]["code"] == "ERR_UNAUTHORIZED", "Wrong password -> 401")

        admin = login(client, "admin@slotsync.vn")
        manager = login(client, "quanly@slotsync.vn")
        lead = login(client, "totruong@slotsync.vn")
        hr = login(client, "hr@slotsync.vn")
        emp = login(client, "khoa@slotsync.vn")

        check(admin["user"]["role"] == "ADMIN", "ADMIN role verified")
        check(manager["user"]["role"] == "MANAGER", "MANAGER role verified")
        check(lead["user"]["role"] == "TEAM_LEAD" and len(lead["user"]["managed_team_ids"]) == 1, "TEAM_LEAD scope verified")
        check(hr["user"]["role"] == "HR", "HR role verified")
        check(emp["user"]["role"] == "EMPLOYEE" and emp["user"]["employee_id"] is not None, "EMPLOYEE profile linked")

        print("\n=== 3. RBAC Matrix & Data Scope (T21) ===")
        check(client.get(f"{API}/users", headers=hdr(admin["access_token"])).status_code == 200, "ADMIN GET /users -> 200")
        check(client.get(f"{API}/users", headers=hdr(manager["access_token"])).status_code == 403, "MANAGER GET /users -> 403")
        check(client.get(f"{API}/audit-logs", headers=hdr(emp["access_token"])).status_code == 403, "EMPLOYEE GET /audit-logs -> 403")

        hr_emps = client.get(f"{API}/employees", headers=hdr(hr["access_token"])).json()
        lead_emps = client.get(f"{API}/employees", headers=hdr(lead["access_token"])).json()
        emp_emps = client.get(f"{API}/employees", headers=hdr(emp["access_token"])).json()
        check(len(hr_emps) == 30, f"HR sees all 30 employees (got {len(hr_emps)})")
        check(len(lead_emps) == 8, f"TEAM_LEAD sees only TEAM_A = 8 employees (got {len(lead_emps)})")
        check(len(emp_emps) == 1, f"EMPLOYEE sees only self = 1 employee (got {len(emp_emps)})")

        print("\n=== 4. Shifts, Demands & Work Plans ===")
        shifts = client.get(f"{API}/shifts?week_start={WEEK_START}", headers=hdr(manager["access_token"])).json()
        demands = client.get(f"{API}/demands?week_start={WEEK_START}", headers=hdr(manager["access_token"])).json()
        wps = client.get(f"{API}/work-plans?week_start={WEEK_START}", headers=hdr(hr["access_token"])).json()
        check(len(shifts) == 14, f"Week {WEEK_START} has 14 shifts (got {len(shifts)})")
        check(len(demands) == 28, f"Week {WEEK_START} has 28 demands (got {len(demands)})")
        check(len(wps) > 0, f"Week {WEEK_START} has {len(wps)} work plan rows")

        print("\n=== 5. Employee Preferences ===")
        pref_res = client.put(
            f"{API}/preferences",
            headers=hdr(emp["access_token"]),
            json={"items": [{"shift_id": shifts[0]["id"], "preference_type": "PREFER"}]},
        )
        check(pref_res.status_code == 200 and len(pref_res.json()) == 1, "EMPLOYEE PUT /preferences -> 200")

        print("\n=== 6. Optimization: GREEDY & CP_SAT (T01) ===")
        for algo in ("GREEDY", "CP_SAT"):
            opt = client.post(
                f"{API}/optimization-runs",
                headers=hdr(manager["access_token"]),
                json={
                    "week_start": WEEK_START,
                    "algorithm": algo,
                    "mode": "INITIAL",
                    "seed": 42,
                    "execute_sync": True,
                },
            )
            check(opt.status_code == 202, f"POST /optimization-runs ({algo}) -> 202 (got {opt.status_code}: {opt.text[:160]})")
            data = opt.json()
            check(data["status"] == "SUCCEEDED", f"{algo} status=SUCCEEDED (runtime={data['runtime_ms']}ms)")
            check(data["metrics"]["total_missing_minutes"] == 0, f"{algo} missing_minutes=0")
            check(data["metrics"]["total_ot_minutes"] == 0, f"{algo} ot_minutes=0")
            if algo == "CP_SAT":
                cpsat_version_id = data["target_version_id"]

        print("\n=== 7. Validate & Publish Schedule (FR10, T19, T21) ===")
        val = client.post(
            f"{API}/schedules/{cpsat_version_id}/validate",
            headers=hdr(manager["access_token"]),
        )
        check(val.status_code == 200 and val.json()["readiness"] == "READY", f"Validate CP-SAT draft -> READY ({val.json()['readiness']})")

        # T21: Admin cannot publish
        forbid_pub = client.post(
            f"{API}/schedules/{cpsat_version_id}/publish",
            headers=hdr(admin["access_token"]),
            json={"revision": 1},
        )
        check(forbid_pub.status_code == 403, "ADMIN POST /publish -> 403 Forbidden")

        # Manager publishes
        pub = client.post(
            f"{API}/schedules/{cpsat_version_id}/publish",
            headers=hdr(manager["access_token"]),
            json={"revision": 1},
        )
        check(pub.status_code == 200 and pub.json()["status"] == "PUBLISHED", "MANAGER POST /publish -> 200 PUBLISHED")

        print("\n=== 8. Employee Published Schedule, Notifications & Audit (T22) ===")
        my_sched = client.get(
            f"{API}/me/schedule?week_start={WEEK_START}",
            headers=hdr(emp["access_token"]),
        )
        check(my_sched.status_code == 200 and len(my_sched.json()) > 0, f"EMPLOYEE GET /me/schedule -> {len(my_sched.json())} segments")

        notifs = client.get(f"{API}/notifications", headers=hdr(emp["access_token"])).json()
        check(any(n["type"] == "SCHEDULE_PUBLISHED" for n in notifs), "EMPLOYEE received SCHEDULE_PUBLISHED notification")

        mgr_audits = client.get(f"{API}/audit-logs", headers=hdr(manager["access_token"])).json()
        check(any(a["action"] == "SCHEDULE_PUBLISHED" for a in mgr_audits), "MANAGER audit log recorded SCHEDULE_PUBLISHED")

        dash = client.get(f"{API}/dashboard", headers=hdr(manager["access_token"])).json()
        check(dash["role"] == "MANAGER" and "metrics" in dash, "MANAGER GET /dashboard -> 200")

        print("\nALL LIVE E2E API CHECKS PASSED!")


if __name__ == "__main__":
    main()

"""Live E2E verification + latency benchmark against running FastAPI server + Supabase.

Usage:
    cd backend
    uv run python -m scripts.e2e_verify
"""

import time

import httpx

BASE_URL = "http://127.0.0.1:8000/api/v1"


def main() -> None:
    with httpx.Client(base_url=BASE_URL, timeout=60) as client:
        # 1. Login
        t0 = time.perf_counter()
        r = client.post("/auth/login", json={"email": "manager@slotsync.vn", "password": "slotsync"})
        print(f"1. LOGIN: {r.status_code} ({(time.perf_counter() - t0) * 1000:.0f} ms)")
        assert r.status_code == 200, r.text
        token = r.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}

        # 2. Dashboard + Employees + Schedule week
        for path in [
            "/auth/me",
            "/dashboard?week_start=2026-11-30",
            "/employees",
            "/schedule-weeks/2026-11-30",
        ]:
            t0 = time.perf_counter()
            r = client.get(path, headers=headers)
            print(f"2. GET {path}: {r.status_code} ({(time.perf_counter() - t0) * 1000:.0f} ms)")
            assert r.status_code == 200, r.text

        # 3. Create draft for 2026-11-30
        t0 = time.perf_counter()
        r = client.post(
            "/schedule-weeks/2026-11-30/drafts",
            headers=headers,
            json={"title": "E2E CP-SAT Verify"},
        )
        print(f"3. CREATE DRAFT: {r.status_code} ({(time.perf_counter() - t0) * 1000:.0f} ms)")
        assert r.status_code == 201, r.text
        draft = r.json()
        draft_id, rev = draft["id"], draft["revision"]

        # 4. Run OR-Tools CP-SAT optimizer
        t0 = time.perf_counter()
        r = client.post(
            f"/schedule-drafts/{draft_id}/optimize",
            headers=headers,
            json={"expected_revision": rev},
        )
        opt_ms = (time.perf_counter() - t0) * 1000
        print(f"4. OPTIMIZE: {r.status_code} ({opt_ms:.0f} ms total)")
        assert r.status_code == 200, r.text
        opt = r.json()
        new_rev = opt["draft"]["revision"]
        print(
            f"   solver_status={opt['solver_status']}, solver_ms={opt['elapsed_ms']}, "
            f"assignments={len(opt['draft']['assignments'])}, shortages={len(opt['draft']['shortages'])}"
        )

        # 5. Validate draft
        t0 = time.perf_counter()
        r = client.post(
            f"/schedule-drafts/{draft_id}/validate",
            headers=headers,
            json={"expected_revision": new_rev},
        )
        print(f"5. VALIDATE: {r.status_code} ({(time.perf_counter() - t0) * 1000:.0f} ms)")
        assert r.status_code == 200, r.text
        val = r.json()
        print(f"   valid={val['valid']}, errors={len(val['errors'])}")

        # 6. Clean up test draft
        r = client.delete(f"/schedule-drafts/{draft_id}", headers=headers)
        print(f"6. CLEANUP DRAFT: {r.status_code}")
        assert r.status_code == 204, r.text


if __name__ == "__main__":
    main()

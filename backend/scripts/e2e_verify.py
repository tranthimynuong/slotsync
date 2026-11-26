"""Live E2E verification against running FastAPI server + Supabase.

Usage:
    cd backend
    uv run python -m scripts.e2e_verify
"""

import httpx

BASE_URL = "http://127.0.0.1:8000/api/v1"


def main() -> None:
    with httpx.Client(base_url=BASE_URL, timeout=60) as client:
        # 1. Login
        r = client.post("/auth/login", json={"email": "manager@slotsync.vn", "password": "slotsync"})
        print("1. LOGIN:", r.status_code)
        assert r.status_code == 200, r.text
        token = r.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}

        # 2. Me
        r = client.get("/auth/me", headers=headers)
        print("2. ME:", r.status_code, r.json()["email"], r.json()["role"])
        assert r.status_code == 200, r.text

        # 3. Create draft for 2026-11-30 (future week so no shifts are locked)
        r = client.post(
            "/schedule-weeks/2026-11-30/drafts",
            headers=headers,
            json={"title": "E2E CP-SAT Verify"},
        )
        print("3. CREATE DRAFT:", r.status_code)
        assert r.status_code == 201, r.text
        draft = r.json()
        draft_id, rev = draft["id"], draft["revision"]
        print(f"   draft_id={draft_id}, rev={rev}, requirements={len(draft['requirements'])}")

        # 4. Run OR-Tools CP-SAT optimizer
        r = client.post(
            f"/schedule-drafts/{draft_id}/optimize",
            headers=headers,
            json={"expected_revision": rev},
        )
        print("4. OPTIMIZE:", r.status_code)
        assert r.status_code == 200, r.text
        opt = r.json()
        new_rev = opt["draft"]["revision"]
        print(
            f"   solver_status={opt['solver_status']}, elapsed_ms={opt['elapsed_ms']}, "
            f"assignments={len(opt['draft']['assignments'])}, shortages={len(opt['draft']['shortages'])}"
        )
        print(f"   metrics={opt['objective_metrics']}")

        # 5. Validate draft
        r = client.post(
            f"/schedule-drafts/{draft_id}/validate",
            headers=headers,
            json={"expected_revision": new_rev},
        )
        print("5. VALIDATE:", r.status_code)
        assert r.status_code == 200, r.text
        val = r.json()
        print(f"   valid={val['valid']}, errors={len(val['errors'])}")
        if not val["valid"]:
            for err in val["errors"][:5]:
                print("   ERROR:", err)

        # 6. Clean up test draft
        r = client.delete(f"/schedule-drafts/{draft_id}", headers=headers)
        print("6. CLEANUP DRAFT:", r.status_code)
        assert r.status_code == 204, r.text


if __name__ == "__main__":
    main()

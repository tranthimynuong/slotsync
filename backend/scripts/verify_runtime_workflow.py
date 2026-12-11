"""Mutating RLS acceptance; refuses to run outside the disposable loopback restore DB."""
import asyncio
import os
import subprocess
import sys
from datetime import datetime, timedelta

import httpx
from sqlalchemy import select
from sqlalchemy.engine import make_url

from app.core.config import get_settings
from app.core.database import maintenance_session_factory, worker_session_factory
from app.main import app
from app.models.enums import OptimizationMode, ScheduleStatus
from app.models.scheduling import OptimizationRun, ScheduleVersion
from app.scheduling.fingerprint import serialize_snapshot
from app.viewmodels.schedule_vm import ScheduleViewModel
from seed.load_baseline import BASELINE_WEEK, DEMO_PASSWORD


async def verify():
    settings = get_settings()
    for value in (settings.database_url, settings.worker_database_url, settings.maintenance_database_url):
        url = make_url(value or "")
        if os.getenv("SLOTSYNC_DISPOSABLE_DATABASE") != "1" or url.host != "127.0.0.1" or url.database != "slotsync_restore":
            raise RuntimeError("Mutating acceptance requires the disposable local restore database")
    with maintenance_session_factory()() as db:
        published = db.scalar(select(ScheduleVersion).where(ScheduleVersion.week_start == BASELINE_WEEK,
                                                           ScheduleVersion.status == ScheduleStatus.PUBLISHED))
        base_id = str(published.id) if published else None

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://acceptance", timeout=60) as client:
        async def call(method, path, role=None, status=200, **kwargs):
            response = await client.request(method, "/api/v1" + path, headers=tokens.get(role, {}), **kwargs)
            if response.status_code != status:
                raise RuntimeError(f"{method} {path}: expected {status}, got {response.status_code}")
            print(f"PASS runtime workflow: {method} {path}", flush=True)
            return response.json()

        tokens = {}
        for role, email in (("manager", "manager@slotsync.vn"), ("employee", "employee@slotsync.vn"), ("hr", "hr@slotsync.vn")):
            auth = await call("POST", "/auth/login", json={"email": email, "password": os.getenv("SLOTSYNC_TEST_PASSWORD", DEMO_PASSWORD)})
            tokens[role] = {"Authorization": "Bearer " + auth["access_token"]}
        shifts = await call("GET", f"/shifts?week_start={BASELINE_WEEK}", "manager")
        assert shifts, "Official baseline week is required"
        await call("PUT", "/preferences", "employee", json={"items": [{"shift_id": shifts[0]["id"], "preference_type": "PREFER"}]})
        start = datetime.fromisoformat(shifts[0]["start_at"]) - timedelta(hours=5)
        leave = await call("POST", "/leave-requests", "employee", status=201, json={
            "leave_type": "PLANNED", "start_at": start.isoformat(), "end_at": (start + timedelta(hours=1)).isoformat(),
            "reason": "Disposable restore acceptance"})
        await call("POST", f"/leave-requests/{leave['id']}/cancel", "employee")
        run = await call("POST", "/optimization-runs", "manager", status=202, json={
            "week_start": BASELINE_WEEK.isoformat(), "algorithm": "CP_SAT", "mode": "REPLAN" if base_id else "INITIAL",
            "base_version_id": base_id, "execute_sync": False})
        with maintenance_session_factory()() as db:
            archived = db.get(OptimizationRun, run["id"]).input_snapshot["snapshot"]
        with worker_session_factory()() as db:
            snapshot, _, worker_fp = ScheduleViewModel(db).build_snapshot(BASELINE_WEEK,
                mode=OptimizationMode.REPLAN if base_id else OptimizationMode.INITIAL, base_version_id=base_id)
            current = serialize_snapshot(snapshot)
        def differences(left, right, path="snapshot"):
            if type(left) is not type(right):
                return [path + ":type"]
            if isinstance(left, dict):
                return [item for key in set(left) | set(right) for item in (
                    differences(left.get(key), right.get(key), path + "." + str(key)))]
            if isinstance(left, list):
                if len(left) != len(right):
                    return [path + f":length {len(left)} vs {len(right)}"]
                return [item for index, (a, b) in enumerate(zip(left, right, strict=True))
                        for item in differences(a, b, path + f"[{index}]")]
            return [] if left == right else [path]
        if worker_fp != run["snapshot_hash"]:
            raise RuntimeError("API/worker snapshot drift at: " + ", ".join(differences(archived, current)[:12]))
        worker = subprocess.run([sys.executable, "-m", "app.worker", "--once"], check=False)
        if worker.returncode:
            raise RuntimeError("Isolated worker failed")
        run = await call("GET", f"/optimization-runs/{run['id']}", "manager")
        assert run["status"] == "SUCCEEDED", run["status"]
        version = await call("GET", f"/schedules/{run['target_version_id']}", "manager")
        checked = await call("POST", f"/schedules/{version['id']}/validate", "manager")
        assert checked["readiness"] == "READY", checked["readiness"]
        reviewed = await call("POST", f"/schedules/{version['id']}/review", "manager", json={"revision": version["revision"]})
        published = await call("POST", f"/schedules/{version['id']}/publish", "manager", json={"revision": reviewed["revision"]})
        assert published["status"] == "PUBLISHED"
        personal = await call("GET", f"/me/schedule?week_start={BASELINE_WEEK}", "employee")
        notifications = await call("GET", "/notifications", "employee")
        assert any(row["type"] == "SCHEDULE_PUBLISHED" for row in notifications)
        await call("GET", "/audit-logs", "manager")
        await call("GET", "/payroll/compensation-terms", "manager", status=403)
        await call("GET", "/payroll/compensation-terms", "hr")
        assert personal, "The seeded employee must have an assignment in the published acceptance week"
        shift_id = personal[0]["shift_id"]
        segments = [row for row in personal if row["shift_id"] == shift_id]
        emergency = await call("POST", "/leave-requests", "employee", status=201, json={
            "leave_type": "EMERGENCY", "start_at": min(row["start_at"] for row in segments),
            "end_at": max(row["end_at"] for row in segments), "reason": "Disposable emergency acceptance"})
        notices = await call("GET", "/notifications", "manager")
        assert any(row["type"] == "EMERGENCY_LEAVE" and row["payload"].get("leave_request_id") == emergency["id"] for row in notices)
        runs = await call("GET", "/optimization-runs", "manager")
        assert any(row["mode"] == "REPLAN" and row["status"] == "QUEUED" for row in runs)
        with maintenance_session_factory()() as db:
            emergency_run = db.scalar(select(OptimizationRun).where(
                OptimizationRun.input_snapshot["leave_request_id"].astext == emergency["id"]))
            assert emergency_run is not None
            emergency_run_id = str(emergency_run.id)
        if subprocess.run([sys.executable, "-m", "app.worker", "--once"], check=False).returncode:
            raise RuntimeError("Emergency replan worker failed")
        emergency_run = await call("GET", f"/optimization-runs/{emergency_run_id}", "manager")
        assert emergency_run["status"] == "SUCCEEDED"
    print("PASS complete disposable runtime workflow: preferences, leave, worker, review, publish, notifications, audit and payroll isolation")


if __name__ == "__main__":
    asyncio.run(verify())

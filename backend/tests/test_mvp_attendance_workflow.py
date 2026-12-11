"""Automated end-to-end MVP attendance workflow test across all 6 roles.

Covers the complete lifecycle from published schedule to locked timesheet:
1. Published schedule with day shift, night shift, missing check-out, and pending OT
2. HR period creation & reconciliation + exact worked/night/OT minute verification
3. Role & scope isolation (ADMIN, HR, MANAGER, 2x SHIFT_LEAD across 2 modules, TEAM_LEAD, EMPLOYEE)
4. Approval rejection when unresolved anomalies or unconfirmed OT remain
5. HR return to OPEN with return_reason visible to employee
6. Employee adjustment rejection (with reason) -> resubmission -> HR approval -> instant recalculation
7. Manager OT confirmation (+120m moves from pending_ot to ot_weekday_minutes)
8. HR re-reconciliation & readiness check (0 blockers)
9. Review -> Approve -> Lock + full approval history trail + final monthly totals
10. Post-lock mutation blocking across HR, Manager, Shift Lead, and raw events

Every assertion carries a step prefix so failures pinpoint the exact broken step.
"""

import asyncio
from datetime import date, datetime, timedelta
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db, maintenance_session_factory
from app.core.deps import get_current_user
from app.core.time import VN_TZ
from app.main import app
from app.models.enums import EmployeeStatus, ScheduleReadiness, ScheduleStatus, UserRole
from app.models.hr import Employee, Position, Team
from app.models.identity import User
from app.models.payroll import AttendanceEvent, EmploymentTerm
from app.models.planning import EmployeeModule, Module
from app.models.scheduling import Assignment, RuleVersion, ScheduleVersion
from app.models.shifts import ShiftInstance, ShiftTemplate

engine = maintenance_session_factory().kw["bind"]


@pytest.fixture
def mvp_context():
    with engine.connect() as conn:
        outer = conn.begin()
        try:
            with Session(bind=conn, join_transaction_mode="create_savepoint", expire_on_commit=False) as db:
                tag = uuid4().hex[:10]

                # 1. Create isolated users for all 6 roles + a second SHIFT_LEAD for dual-module isolation
                actors: dict[str, User] = {}
                for role in UserRole:
                    actors[role.value] = User(
                        id=uuid4(),
                        email=f"{tag}-{role.value.lower()}@example.com",
                        role=role,
                        is_active=True,
                        token_version=1,
                    )
                actors["SHIFT_LEAD_B"] = User(
                    id=uuid4(),
                    email=f"{tag}-shift_lead_b@example.com",
                    role=UserRole.SHIFT_LEAD,
                    is_active=True,
                    token_version=1,
                )
                db.add_all(actors.values())
                db.flush()

                # 2. Two teams & two modules with different leads
                team_a = Team(code=f"{tag}-TA", name="MVP Team A", lead_user_id=actors["TEAM_LEAD"].id, is_active=True)
                team_b = Team(code=f"{tag}-TB", name="MVP Team B", lead_user_id=None, is_active=True)
                mod_a = Module(code=f"{tag}-MA", name="MVP Module A", shift_lead_user_id=actors["SHIFT_LEAD"].id, is_active=True)
                mod_b = Module(code=f"{tag}-MB", name="MVP Module B", shift_lead_user_id=actors["SHIFT_LEAD_B"].id, is_active=True)
                db.add_all([team_a, team_b, mod_a, mod_b])
                db.flush()

                # 3. Two active employees (Emp1 in Team A / Mod A linked to EMPLOYEE; Emp2 in Team B / Mod B)
                # Use an isolated future month (2042-05) so no existing DB records collide
                month_start = date(2042, 5, 1)
                week_start = date(2042, 5, 5)  # Monday 2042-05-05

                emp_a = Employee(
                    emp_code=f"{tag}-E1",
                    full_name="MVP Employee A",
                    team_id=team_a.id,
                    user_id=actors["EMPLOYEE"].id,
                    status=EmployeeStatus.ACTIVE,
                    effective_from=datetime(2042, 1, 1, tzinfo=VN_TZ),
                )
                emp_b = Employee(
                    emp_code=f"{tag}-E2",
                    full_name="MVP Employee B",
                    team_id=team_b.id,
                    user_id=None,
                    status=EmployeeStatus.ACTIVE,
                    effective_from=datetime(2042, 1, 1, tzinfo=VN_TZ),
                )
                db.add_all([emp_a, emp_b])
                db.flush()

                db.add_all([
                    EmployeeModule(employee_id=emp_a.id, module_id=mod_a.id, valid_from=date(2042, 1, 1), valid_to=None),
                    EmployeeModule(employee_id=emp_b.id, module_id=mod_b.id, valid_from=date(2042, 1, 1), valid_to=None),
                    EmploymentTerm(
                        employee_id=emp_a.id,
                        contract_type="INDEFINITE",
                        effective_from=date(2042, 1, 1),
                        standard_daily_minutes=480,
                        shift_break_minutes=60,
                        max_regular_shift_minutes=660,
                        weekly_rest_weekday=7,
                        is_paid_break=False,
                        created_by=actors["HR"].id,
                    ),
                    EmploymentTerm(
                        employee_id=emp_b.id,
                        contract_type="INDEFINITE",
                        effective_from=date(2042, 1, 1),
                        standard_daily_minutes=480,
                        shift_break_minutes=60,
                        max_regular_shift_minutes=660,
                        weekly_rest_weekday=7,
                        is_paid_break=False,
                        created_by=actors["HR"].id,
                    ),
                ])

                # 4. Lookup baseline templates, position, and rule version
                day_tpl = db.scalar(select(ShiftTemplate).where(ShiftTemplate.shift_type == "DAY", ShiftTemplate.is_active.is_(True)))
                night_tpl = db.scalar(select(ShiftTemplate).where(ShiftTemplate.shift_type == "NIGHT", ShiftTemplate.is_active.is_(True)))
                pos = db.scalar(select(Position).where(Position.is_active.is_(True)))
                rule_ver = db.scalar(select(RuleVersion).where(RuleVersion.is_active.is_(True)))
                assert day_tpl and night_tpl and pos and rule_ver, "Run baseline seed before running MVP workflow test."

                # 5. Create published schedule for week 2042-05-05 (Mon-Thu: 4 shifts for Emp A, 1 shift for Emp B)
                sched = ScheduleVersion(
                    week_start=week_start,
                    version_no=1,
                    rule_version_id=rule_ver.id,
                    status=ScheduleStatus.PUBLISHED,
                    readiness=ScheduleReadiness.READY,
                    data_fingerprint=f"mvp-{tag}",
                    revision=1,
                    created_by=actors["MANAGER"].id,
                )
                db.add(sched)
                db.flush()

                # Shifts for Emp A (Module A):
                # - Day 1 (2042-05-05 Mon): Day shift 07:00-19:00 (normal)
                # - Day 2 (2042-05-06 Tue): Night shift 19:00-07:00+1 (normal night)
                # - Day 3 (2042-05-08 Thu): Day shift 07:00-19:00 (MISSING_CHECK_OUT)
                # - Day 4 (2042-05-09 Fri): Day shift 07:00-19:00 (pending OT +120m -> check_out 21:00)
                s_day = ShiftInstance(
                    template_id=day_tpl.id, module_id=mod_a.id, week_start=week_start,
                    start_at=datetime(2042, 5, 5, 7, 0, tzinfo=VN_TZ),
                    end_at=datetime(2042, 5, 5, 19, 0, tzinfo=VN_TZ),
                )
                s_night = ShiftInstance(
                    template_id=night_tpl.id, module_id=mod_a.id, week_start=week_start,
                    start_at=datetime(2042, 5, 6, 19, 0, tzinfo=VN_TZ),
                    end_at=datetime(2042, 5, 7, 7, 0, tzinfo=VN_TZ),
                )
                s_missing = ShiftInstance(
                    template_id=day_tpl.id, module_id=mod_a.id, week_start=week_start,
                    start_at=datetime(2042, 5, 8, 7, 0, tzinfo=VN_TZ),
                    end_at=datetime(2042, 5, 8, 19, 0, tzinfo=VN_TZ),
                )
                s_ot = ShiftInstance(
                    template_id=day_tpl.id, module_id=mod_a.id, week_start=week_start,
                    start_at=datetime(2042, 5, 9, 7, 0, tzinfo=VN_TZ),
                    end_at=datetime(2042, 5, 9, 19, 0, tzinfo=VN_TZ),
                )
                # Shift for Emp B (Module B):
                s_mod_b = ShiftInstance(
                    template_id=day_tpl.id, module_id=mod_b.id, week_start=week_start,
                    start_at=datetime(2042, 5, 5, 7, 0, tzinfo=VN_TZ),
                    end_at=datetime(2042, 5, 5, 19, 0, tzinfo=VN_TZ),
                )
                db.add_all([s_day, s_night, s_missing, s_ot, s_mod_b])
                db.flush()

                for idx, (sh, emp, team, mod) in enumerate([
                    (s_day, emp_a, team_a, mod_a),
                    (s_night, emp_a, team_a, mod_a),
                    (s_missing, emp_a, team_a, mod_a),
                    (s_ot, emp_a, team_a, mod_a),
                    (s_mod_b, emp_b, team_b, mod_b),
                ], start=1):
                    db.add(
                        Assignment(
                            version_id=sched.id,
                            employee_id=emp.id,
                            shift_id=sh.id,
                            position_id=pos.id,
                            slot_no=idx,
                            segment_no=1,
                            is_split=False,
                            home_team_id=team.id,
                            assigned_team_id=team.id,
                            module_id=mod.id,
                            start_at=sh.start_at,
                            end_at=sh.end_at,
                            overtime_minutes=0,
                            is_locked=False,
                        )
                    )

                # 6. Raw attendance events matching the 4 demo scenarios + Emp B
                events = [
                    # Day shift normal (660m regular)
                    AttendanceEvent(employee_id=emp_a.id, event_type="CHECK_IN", occurred_at=s_day.start_at, source="HR_MANUAL", shift_id=s_day.id, module_id=mod_a.id, created_by=actors["HR"].id),
                    AttendanceEvent(employee_id=emp_a.id, event_type="CHECK_OUT", occurred_at=s_day.end_at, source="HR_MANUAL", shift_id=s_day.id, module_id=mod_a.id, created_by=actors["HR"].id),
                    # Night shift normal (660m regular, night minutes 22:00-06:00)
                    AttendanceEvent(employee_id=emp_a.id, event_type="CHECK_IN", occurred_at=s_night.start_at, source="HR_MANUAL", shift_id=s_night.id, module_id=mod_a.id, created_by=actors["HR"].id),
                    AttendanceEvent(employee_id=emp_a.id, event_type="CHECK_OUT", occurred_at=s_night.end_at, source="HR_MANUAL", shift_id=s_night.id, module_id=mod_a.id, created_by=actors["HR"].id),
                    # Missing check-out shift (only CHECK_IN)
                    AttendanceEvent(employee_id=emp_a.id, event_type="CHECK_IN", occurred_at=s_missing.start_at, source="HR_MANUAL", shift_id=s_missing.id, module_id=mod_a.id, created_by=actors["HR"].id),
                    # Pending OT shift (+120m past scheduled end -> 21:00)
                    AttendanceEvent(employee_id=emp_a.id, event_type="CHECK_IN", occurred_at=s_ot.start_at, source="HR_MANUAL", shift_id=s_ot.id, module_id=mod_a.id, created_by=actors["HR"].id),
                    AttendanceEvent(employee_id=emp_a.id, event_type="CHECK_OUT", occurred_at=s_ot.end_at + timedelta(minutes=120), source="HR_MANUAL", shift_id=s_ot.id, module_id=mod_a.id, created_by=actors["HR"].id),
                    # Module B employee normal day shift
                    AttendanceEvent(employee_id=emp_b.id, event_type="CHECK_IN", occurred_at=s_mod_b.start_at, source="HR_MANUAL", shift_id=s_mod_b.id, module_id=mod_b.id, created_by=actors["HR"].id),
                    AttendanceEvent(employee_id=emp_b.id, event_type="CHECK_OUT", occurred_at=s_mod_b.end_at, source="HR_MANUAL", shift_id=s_mod_b.id, module_id=mod_b.id, created_by=actors["HR"].id),
                ]
                db.add_all(events)
                db.flush()

                yield {
                    "db": db,
                    "actors": actors,
                    "emp_a": emp_a,
                    "emp_b": emp_b,
                    "month_start": month_start,
                    "shifts": {"day": s_day, "night": s_night, "missing": s_missing, "ot": s_ot, "mod_b": s_mod_b},
                }
        finally:
            outer.rollback()


def test_mvp_attendance_e2e_workflow(mvp_context):
    db = mvp_context["db"]
    actors = mvp_context["actors"]
    emp_a = mvp_context["emp_a"]
    emp_b = mvp_context["emp_b"]
    month_start = mvp_context["month_start"]

    current_actor = {"user": actors["HR"]}
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: current_actor["user"]

    def as_role(role_key: str):
        current_actor["user"] = actors[role_key]

    async def run_flow():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # --- STEP 1: Role guard on creating period ---
            for forbidden_role in ("ADMIN", "MANAGER", "SHIFT_LEAD", "TEAM_LEAD", "EMPLOYEE"):
                as_role(forbidden_role)
                r = await client.post("/api/v1/attendance/periods", json={"period_month": month_start.isoformat()})
                assert r.status_code == 403, f"[Step 1] {forbidden_role} must not create timesheet period, got {r.status_code}"

            # --- STEP 2: HR opens period & reconciles from published schedule ---
            as_role("HR")
            r = await client.post("/api/v1/attendance/periods", json={"period_month": month_start.isoformat(), "note": "MVP E2E"})
            assert r.status_code == 201, f"[Step 2] HR create period failed: {r.text}"
            period = r.json()
            period_id = period["id"]
            assert period["status"] == "OPEN" and period["revision"] == 1, f"[Step 2] Unexpected initial period: {period}"

            r = await client.post(f"/api/v1/attendance/periods/{period_id}/reconcile")
            assert r.status_code == 200, f"[Step 2] HR reconcile failed: {r.text}"
            period = next(p for p in (await client.get("/api/v1/attendance/periods")).json() if p["id"] == period_id)

            entries = (await client.get(f"/api/v1/attendance/periods/{period_id}/entries")).json()
            emp_a_entries = {e["work_date"]: e for e in entries if e["employee_id"] == str(emp_a.id)}
            emp_b_entries = [e for e in entries if e["employee_id"] == str(emp_b.id)]
            assert len(emp_a_entries) == 4, f"[Step 2] Expected 4 entries for Emp A, got {len(emp_a_entries)}"
            assert len(emp_b_entries) == 1, f"[Step 2] Expected 1 entry for Emp B, got {len(emp_b_entries)}"

            # Verify exact reconciled minutes for all 4 shift types
            e_day = emp_a_entries["2042-05-05"]
            assert e_day["actual_worked_minutes"] == 660 and e_day["regular_minutes"] == 660 and e_day["night_minutes"] == 0, f"[Step 2] Day shift minutes wrong: {e_day}"
            e_night = emp_a_entries["2042-05-06"]
            assert e_night["actual_worked_minutes"] == 660 and e_night["regular_minutes"] == 660 and e_night["night_minutes"] > 0, f"[Step 2] Night shift minutes wrong: {e_night}"
            e_missing = emp_a_entries["2042-05-08"]
            assert e_missing["actual_worked_minutes"] == 0 and e_missing["anomaly_code"] == "MISSING_CHECK_OUT" and not e_missing["anomaly_resolved"], f"[Step 2] Missing check-out wrong: {e_missing}"
            e_ot = emp_a_entries["2042-05-09"]
            assert e_ot["actual_worked_minutes"] == 780 and e_ot["regular_minutes"] == 660 and e_ot["pending_ot_minutes"] == 120 and not e_ot["ot_approved"] and e_ot["ot_weekday_minutes"] == 0, f"[Step 2] Pending OT shift wrong: {e_ot}"

            # Check readiness endpoint for HR & Manager
            rdy = (await client.get(f"/api/v1/attendance/periods/{period_id}/readiness")).json()
            assert rdy["unresolved_anomalies_count"] == 1, f"[Step 2] Expected 1 unresolved anomaly: {rdy}"
            assert rdy["pending_ot_entries_count"] == 1 and rdy["pending_ot_minutes"] == 120, f"[Step 2] Expected 120m pending OT: {rdy}"
            assert not rdy["can_approve"] and {b["code"] for b in rdy["blockers"]} == {"ERR_UNRESOLVED_ANOMALIES", "ERR_UNCONFIRMED_OT"}, f"[Step 2] Blockers mismatch: {rdy}"

            # --- STEP 3: Role & dual-module scope checks ---
            as_role("ADMIN")
            assert (await client.get(f"/api/v1/attendance/periods/{period_id}/entries")).status_code == 403, "[Step 3] ADMIN must not read attendance entries"
            assert (await client.get(f"/api/v1/attendance/periods/{period_id}/readiness")).status_code == 403, "[Step 3] ADMIN must not read readiness"

            as_role("TEAM_LEAD")
            tl_entries = (await client.get(f"/api/v1/attendance/periods/{period_id}/entries")).json()
            assert {e["employee_id"] for e in tl_entries} == {str(emp_a.id)}, f"[Step 3] TEAM_LEAD saw out-of-team employees: {tl_entries}"
            assert (await client.get(f"/api/v1/attendance/periods/{period_id}/lines")).status_code == 403, "[Step 3] TEAM_LEAD must not read timesheet lines"
            assert (await client.post(f"/api/v1/attendance/entries/{emp_b_entries[0]['id']}/confirm")).status_code == 404, "[Step 3] TEAM_LEAD must not confirm other team entry"

            as_role("SHIFT_LEAD")
            sla_entries = (await client.get(f"/api/v1/attendance/periods/{period_id}/entries")).json()
            assert {e["employee_id"] for e in sla_entries} == {str(emp_a.id)}, "[Step 3] SHIFT_LEAD A saw Module B entries"
            assert (await client.post(f"/api/v1/attendance/entries/{emp_b_entries[0]['id']}/confirm")).status_code == 404, "[Step 3] SHIFT_LEAD A must not confirm Module B entry"
            r_conf_a = await client.post(f"/api/v1/attendance/entries/{e_day['id']}/confirm", json={"note": "Trưởng ca A xác nhận"})
            assert r_conf_a.status_code == 200 and r_conf_a.json()["confirmed_by_lead_role"] == "SHIFT_LEAD", f"[Step 3] SHIFT_LEAD A confirm failed: {r_conf_a.text}"

            as_role("SHIFT_LEAD_B")
            slb_entries = (await client.get(f"/api/v1/attendance/periods/{period_id}/entries")).json()
            assert {e["employee_id"] for e in slb_entries} == {str(emp_b.id)}, "[Step 3] SHIFT_LEAD B saw Module A entries"
            assert (await client.post(f"/api/v1/attendance/entries/{e_day['id']}/confirm")).status_code == 404, "[Step 3] SHIFT_LEAD B must not confirm Module A entry"
            r_conf_b = await client.post(f"/api/v1/attendance/entries/{emp_b_entries[0]['id']}/confirm", json={"note": "Trưởng ca B xác nhận"})
            assert r_conf_b.status_code == 200 and r_conf_b.json()["confirmed_by_lead_role"] == "SHIFT_LEAD", f"[Step 3] SHIFT_LEAD B confirm failed: {r_conf_b.text}"

            # --- STEP 4: Submit to REVIEW -> HR approve MUST BE REJECTED while anomalies remain ---
            as_role("MANAGER")
            r = await client.post(f"/api/v1/attendance/periods/{period_id}/review", json={"revision": period["revision"]})
            assert r.status_code == 200, f"[Step 4] Manager submit review failed: {r.text}"
            period = r.json()
            assert period["status"] == "REVIEW"

            as_role("HR")
            r_bad_approve = await client.post(f"/api/v1/attendance/periods/{period_id}/approve", json={"revision": period["revision"]})
            assert r_bad_approve.status_code == 422, f"[Step 4] HR approve must fail when anomalies remain, got {r_bad_approve.status_code}"
            assert "ERR_UNRESOLVED_ANOMALIES" in r_bad_approve.text, f"[Step 4] Expected ERR_UNRESOLVED_ANOMALIES, got {r_bad_approve.text}"

            # --- STEP 5: HR returns period to OPEN with return_reason ---
            return_reason = "Còn 1 ca thiếu giờ ra ngày 08/05 và 120p OT chưa xác nhận"
            r_ret = await client.post(
                f"/api/v1/attendance/periods/{period_id}/return",
                json={"revision": period["revision"], "reason": return_reason},
            )
            assert r_ret.status_code == 200, f"[Step 5] HR return period failed: {r_ret.text}"
            period = r_ret.json()
            assert period["status"] == "OPEN" and period["return_reason"] == return_reason, f"[Step 5] Return reason not persisted: {period}"

            # --- STEP 6: Employee submits adjustment -> HR rejects with reason -> Employee sees reason -> Resubmits & HR approves ---
            as_role("EMPLOYEE")
            emp_periods = (await client.get("/api/v1/attendance/periods")).json()
            matched_p = next(p for p in emp_periods if p["id"] == period_id)
            assert matched_p["return_reason"] == return_reason, "[Step 6] Employee cannot see period return_reason"

            r_adj1 = await client.post(
                "/api/v1/attendance/adjustments",
                json={
                    "entry_id": e_missing["id"],
                    "work_date": "2042-05-08",
                    "requested_check_out": "2042-05-08T18:00:00+07:00",
                    "reason": "Quên bấm thẻ ra ca ngày",
                },
            )
            assert r_adj1.status_code == 201, f"[Step 6] Employee create adjustment 1 failed: {r_adj1.text}"
            adj1_id = r_adj1.json()["id"]

            as_role("HR")
            reject_note = "Giờ ra 18:00 không khớp sổ bàn giao 19:00"
            r_rej = await client.post(
                f"/api/v1/attendance/adjustments/{adj1_id}/decision",
                json={"approved": False, "note": reject_note},
            )
            assert r_rej.status_code == 200 and r_rej.json()["status"] == "REJECTED", f"[Step 6] Reject adjustment failed: {r_rej.text}"

            as_role("EMPLOYEE")
            emp_adjs = (await client.get(f"/api/v1/attendance/adjustments?period_id={period_id}")).json()
            rej_row = next(a for a in emp_adjs if a["id"] == adj1_id)
            assert rej_row["status"] == "REJECTED" and rej_row["review_note"] == reject_note, f"[Step 6] Employee missing rejection reason: {rej_row}"

            r_adj2 = await client.post(
                "/api/v1/attendance/adjustments",
                json={
                    "entry_id": e_missing["id"],
                    "work_date": "2042-05-08",
                    "requested_check_out": "2042-05-08T19:00:00+07:00",
                    "reason": "Bổ sung đúng giờ ra 19:00 theo sổ bàn giao",
                },
            )
            assert r_adj2.status_code == 201, f"[Step 6] Employee resubmit adjustment failed: {r_adj2.text}"
            adj2_id = r_adj2.json()["id"]

            as_role("HR")
            r_app_adj = await client.post(
                f"/api/v1/attendance/adjustments/{adj2_id}/decision",
                json={"approved": True, "note": "Đã đối chiếu sổ bàn giao"},
            )
            assert r_app_adj.status_code == 200 and r_app_adj.json()["status"] == "APPROVED", f"[Step 6] Approve adjustment failed: {r_app_adj.text}"

            # --- STEP 7: Manager confirms pending OT (+120m) ---
            as_role("HR")
            assert (await client.post(f"/api/v1/attendance/entries/{e_ot['id']}/confirm", json={"approve_ot": True})).status_code == 403, "[Step 7] HR must not confirm OT directly"

            as_role("MANAGER")
            r_ot = await client.post(
                f"/api/v1/attendance/entries/{e_ot['id']}/confirm",
                json={"approve_ot": True, "note": "Xác nhận 2 giờ tăng ca thực tế"},
            )
            assert r_ot.status_code == 200, f"[Step 7] Manager approve OT failed: {r_ot.text}"
            ot_updated = r_ot.json()
            assert ot_updated["ot_approved"] is True and ot_updated["pending_ot_minutes"] == 0 and ot_updated["ot_weekday_minutes"] == 120, f"[Step 7] OT minutes mismatch: {ot_updated}"

            # --- STEP 8: HR re-reconciles cleanly & verifies 0 blockers ---
            as_role("HR")
            r_rec2 = await client.post(f"/api/v1/attendance/periods/{period_id}/reconcile")
            assert r_rec2.status_code == 200, f"[Step 8] HR re-reconcile failed: {r_rec2.text}"
            period = next(p for p in (await client.get("/api/v1/attendance/periods")).json() if p["id"] == period_id)
            rdy2 = (await client.get(f"/api/v1/attendance/periods/{period_id}/readiness")).json()
            assert rdy2["unresolved_anomalies_count"] == 0 and rdy2["pending_ot_entries_count"] == 0 and rdy2["blockers"] == [], f"[Step 8] Period still has blockers after fixes: {rdy2}"

            # --- STEP 9: Submit -> Approve -> Lock + verify history & exact monthly totals ---
            as_role("SHIFT_LEAD")
            r_sub2 = await client.post(f"/api/v1/attendance/periods/{period_id}/review", json={"revision": period["revision"]})
            assert r_sub2.status_code == 200, f"[Step 9] Re-submit review failed: {r_sub2.text}"
            period = r_sub2.json()

            as_role("HR")
            rdy3 = (await client.get(f"/api/v1/attendance/periods/{period_id}/readiness")).json()
            assert rdy3["can_approve"] is True, f"[Step 9] Expected can_approve=True: {rdy3}"

            r_app = await client.post(f"/api/v1/attendance/periods/{period_id}/approve", json={"revision": period["revision"]})
            assert r_app.status_code == 200, f"[Step 9] HR approve failed: {r_app.text}"
            period = r_app.json()
            assert period["status"] == "APPROVED"

            rdy4 = (await client.get(f"/api/v1/attendance/periods/{period_id}/readiness")).json()
            assert rdy4["can_lock"] is True, f"[Step 9] Expected can_lock=True: {rdy4}"

            r_lock = await client.post(f"/api/v1/attendance/periods/{period_id}/lock", json={"revision": period["revision"]})
            assert r_lock.status_code == 200, f"[Step 9] HR lock failed: {r_lock.text}"
            period = r_lock.json()
            assert period["status"] == "LOCKED"

            # Verify approval history trail (all transitions recorded in exact order)
            history = (await client.get(f"/api/v1/attendance/periods/{period_id}/history")).json()
            expected_trail = ["CREATED", "SUBMIT_REVIEW", "RETURNED", "SUBMIT_REVIEW", "APPROVED", "LOCKED"]
            actions = [h["action"] for h in history]
            assert actions == expected_trail or list(reversed(actions)) == expected_trail, (
                f"[Step 9] History mismatch: {actions}"
            )

            # Verify exact monthly minutes on Emp A's TimesheetLine
            lines = (await client.get(f"/api/v1/attendance/periods/{period_id}/lines")).json()
            line_a = next(ln for ln in lines if ln["employee_id"] == str(emp_a.id))
            assert line_a["regular_minutes"] == 2640, f"[Step 9] Expected 2640 regular minutes (4x660), got {line_a['regular_minutes']}"
            assert line_a["night_minutes"] > 0, f"[Step 9] Expected night_minutes > 0, got {line_a['night_minutes']}"
            assert line_a["ot_weekday_minutes"] == 120, f"[Step 9] Expected 120 ot_weekday_minutes, got {line_a['ot_weekday_minutes']}"
            assert line_a["pending_ot_minutes"] == 0 and line_a["unresolved_anomalies"] == 0, f"[Step 9] Residual pending/anomalies: {line_a}"

            # --- STEP 10: Block all direct mutations after LOCKED ---
            as_role("HR")
            assert (await client.post(f"/api/v1/attendance/periods/{period_id}/reconcile")).status_code == 422, "[Step 10] Reconcile must be blocked after LOCKED"
            assert (await client.post(f"/api/v1/attendance/periods/{period_id}/return", json={"revision": period["revision"], "reason": "Thử trả lại sau khóa"})).status_code == 422, "[Step 10] Return must be blocked after LOCKED"
            assert (await client.post("/api/v1/attendance/events", json={"employee_id": str(emp_a.id), "event_type": "CHECK_IN", "occurred_at": "2042-05-10T07:00:00+07:00", "source": "HR_MANUAL"})).status_code == 422, "[Step 10] New event in locked month must be blocked"

            as_role("MANAGER")
            assert (await client.post(f"/api/v1/attendance/entries/{e_day['id']}/confirm", json={"note": "Thử sửa sau khóa"})).status_code == 422, "[Step 10] Manager confirm must be blocked after LOCKED"

            as_role("SHIFT_LEAD")
            assert (await client.post(f"/api/v1/attendance/entries/{e_day['id']}/confirm", json={"note": "Thử sửa sau khóa"})).status_code == 422, "[Step 10] Shift Lead confirm must be blocked after LOCKED"

    try:
        asyncio.run(run_flow())
    finally:
        app.dependency_overrides.clear()

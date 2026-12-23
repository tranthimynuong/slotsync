"""Reset and seed clean SlotSync v7 baseline:
- 5 Demo Roles (ADMIN, MANAGER, TEAM_LEAD, HR, EMPLOYEE)
- 5 Positions (KV-01..KV-05), 4 Teams (A-D), 48 Employees (12/team)
- 3 x 8h Shifts (M 06:00-14:00, A 14:00-22:00, N 22:00-06:00), 8-day cycle (2M-2A-2N-2O)
- Current + next week PUBLISHED schedules + sample leaves, OT, transfers, incident.

Usage:
    cd backend && .venv/Scripts/python.exe -m seed.load_clean_v7
"""

import calendar
import hashlib
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from sqlalchemy import select, text

from app.core.database import maintenance_session_factory
from app.core.security import hash_password
from app.core.time import VN_TZ
from app.models.enums import (
    CapabilityType,
    EmployeeStatus,
    IncidentStatus,
    LeaveStatus,
    LeaveType,
    ProposalStatus,
    ScheduleReadiness,
    ScheduleStatus,
    ShiftType,
    UserRole,
    WorkPlanSource,
)
from app.models.hr import (
    Capability,
    Employee,
    EmployeeCapability,
    EmployeeTeamHistory,
    Position,
    PositionCapability,
    Team,
)
from app.models.identity import User
from app.models.operations import Incident, TransferProposal
from app.models.payroll import (
    AttendanceEntry,
    AttendanceEvent,
    CompensationTerm,
    EmploymentTerm,
    PayrollPeriod,
    PayrollPolicy,
    PayrollRun,
    Payslip,
    PayslipLine,
    TimesheetLine,
    TimesheetPeriod,
)
from app.models.planning import AnnualOperatingPlan, OvertimeRegistration
from app.models.requests import LeaveRequest
from app.models.scheduling import Assignment, PublicationBatch, RuleVersion, ScheduleVersion
from app.models.shifts import RotationConfig, ShiftInstance, ShiftTemplate, StaffingDemand, WorkPlan
from app.scheduling.payroll_engine import CompensationSlice, PolicySpec, TimesheetInput, calculate_payslip

DEMO_PASSWORD = "SlotSync@2027"
ROTATION_8D = ("M", "M", "A", "A", "N", "N", "O", "O")
CYCLE_ANCHOR = date(2026, 1, 5)
FINGERPRINT_DEVICES = ("FP-GATE-01", "FP-GATE-02")

POSITIONS_SPEC = [
    ("KV01_OP", "KV-01 · Vận hành máy", 3),
    ("KV02_ASM", "KV-02 · Lắp ráp", 3),
    ("KV03_QC", "KV-03 · Kiểm tra QC", 2),
    ("KV04_MNT", "KV-04 · Kỹ thuật bảo trì", 2),
    ("KV05_PKG", "KV-05 · Đóng gói", 2),
]

SURNAMES = ("Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Phan", "Vũ", "Đặng", "Bùi", "Đỗ")
GIVEN_NAMES = (
    "Minh Anh", "Quốc Bảo", "Thu Hà", "Văn Hùng", "Ngọc Linh", "Đức Nam",
    "Thanh Hương", "Hữu Phúc", "Thùy Dương", "Gia Huy", "Kim Ngân", "Trung Kiên",
)


def monday_of(d: date) -> date:
    return d - timedelta(days=d.weekday())


def shift_code_for(team_idx: int, d: date) -> str:
    diff = (d - CYCLE_ANCHOR).days
    idx = (diff + team_idx * 2) % 8
    return ROTATION_8D[idx]


def main() -> None:
    with maintenance_session_factory()() as db:
        # 1. Clean operational data (keep alembic_version, rule_versions, payroll_policies)
        tables_to_clear = [
            "payslip_lines", "payslips", "payroll_runs", "payroll_periods",
            "timesheet_period_history", "timesheet_lines", "attendance_adjustments",
            "attendance_entries", "attendance_events", "timesheet_periods",
            "shift_swap_requests", "overtime_requests", "overtime_ledger",
            "overtime_registrations", "transfer_proposals", "incidents",
            "leave_requests", "preferences", "notifications", "audit_logs",
            "idempotency_keys", "user_sessions",
            "schedule_shortages", "assignments", "optimization_runs",
            "schedule_versions", "publication_batches", "work_plans",
            "staffing_demands", "shift_instances",
            "monthly_staffing_requirements", "monthly_plan_days", "monthly_workforce_plans",
            "annual_staffing_rules", "annual_plan_rules", "annual_operating_plans",
            "employee_modules", "modules",
            "compensation_terms", "employment_terms",
            "employee_capabilities", "employee_team_history", "position_capabilities",
            "employees", "positions", "capabilities", "teams",
            "rotation_configs", "shift_templates", "users",
        ]
        existing = {
            row[0]
            for row in db.execute(
                text("SELECT tablename FROM pg_tables WHERE schemaname = 'slotsync'")
            )
        }
        target_tables = [f"slotsync.{t}" for t in tables_to_clear if t in existing]
        if target_tables:
            db.execute(text(f"TRUNCATE TABLE {', '.join(target_tables)} RESTART IDENTITY CASCADE"))

        # Ensure an active RuleVersion configured for 3x8h shifts exists
        rule_ver = db.scalar(select(RuleVersion).limit(1))
        if not rule_ver:
            rule_ver = RuleVersion(
                version_no=1,
                min_rest_hours=12,
                max_shifts_week=6,
                max_hours_week=48,
                ot_daily_limit_minutes=240,
                ot_monthly_limit_minutes=2400,
                ot_yearly_limit_minutes=12000,
                ot_response_ttl_hours=24,
                ot_min_lead_hours=2,
                is_active=True,
            )
            db.add(rule_ver)
        else:
            rule_ver.min_rest_hours = 12
            rule_ver.max_shifts_week = 6
            rule_ver.max_hours_week = 48
            rule_ver.ot_daily_limit_minutes = 240
            rule_ver.ot_monthly_limit_minutes = 2400
            rule_ver.ot_yearly_limit_minutes = 12000
            rule_ver.is_active = True
        db.flush()

        # 2. Seed 5 Core Users
        pw_hash = hash_password(DEMO_PASSWORD)
        users: dict[UserRole, User] = {}
        for email, username, role in [
            ("admin@slotsync.vn", "ADMIN", UserRole.ADMIN),
            ("manager@slotsync.vn", "MANAGER", UserRole.MANAGER),
            ("team_lead@slotsync.vn", "TEAM_LEAD", UserRole.TEAM_LEAD),
            ("hr@slotsync.vn", "HR", UserRole.HR),
            ("employee@slotsync.vn", "EMPLOYEE", UserRole.EMPLOYEE),
        ]:
            u = User(email=email, username=username, password_hash=pw_hash, role=role, is_active=True)
            db.add(u)
            users[role] = u
        db.flush()

        # 3. Seed 4 Teams
        teams: list[Team] = []
        for idx, (code, name) in enumerate([
            ("TEAM_A", "Tổ A"), ("TEAM_B", "Tổ B"), ("TEAM_C", "Tổ C"), ("TEAM_D", "Tổ D"),
        ]):
            t = Team(code=code, name=name, lead_user_id=users[UserRole.TEAM_LEAD].id if idx == 0 else None, is_active=True)
            db.add(t)
            teams.append(t)
        db.flush()

        # 4. Seed 5 Positions & Capabilities
        positions: list[Position] = []
        cap_by_pos: dict = {}
        for code, name, _req in POSITIONS_SPEC:
            cap = Capability(code=f"CAP_{code}", name=f"Chứng nhận {name}", type=CapabilityType.SKILL, is_active=True)
            pos = Position(code=code, name=name, is_active=True)
            db.add_all([cap, pos])
            db.flush()
            db.add(PositionCapability(position_id=pos.id, capability_id=cap.id))
            positions.append(pos)
            cap_by_pos[pos.id] = cap
        db.flush()

        # 5. Seed 48 Employees (12 per team, matching 3+3+2+2+2 positions)
        valid_from = datetime(2025, 1, 1, 0, 0, tzinfo=VN_TZ)
        valid_to = datetime(2029, 12, 31, 23, 59, tzinfo=VN_TZ)
        emp_by_team_pos: dict[tuple[int, int], list[Employee]] = {}
        all_employees: list[Employee] = []
        emp_seq = 1
        for t_idx, team in enumerate(teams):
            for p_idx, (_pcode, _pname, count) in enumerate(POSITIONS_SPEC):
                bucket: list[Employee] = []
                for _ in range(count):
                    is_demo_emp = t_idx == 0 and p_idx == 0 and len(bucket) == 0
                    full_name = "Phạm Minh Anh" if is_demo_emp else f"{SURNAMES[(emp_seq - 1) % len(SURNAMES)]} {GIVEN_NAMES[(emp_seq - 1) % len(GIVEN_NAMES)]}"
                    emp = Employee(
                        user_id=users[UserRole.EMPLOYEE].id if is_demo_emp else None,
                        emp_code=f"NV{emp_seq:03d}",
                        full_name=full_name,
                        team_id=team.id,
                        status=EmployeeStatus.ACTIVE,
                        effective_from=valid_from,
                    )
                    db.add(emp)
                    db.flush()
                    db.add(EmployeeCapability(employee_id=emp.id, capability_id=cap_by_pos[positions[p_idx].id].id, valid_from=valid_from, valid_to=valid_to))
                    db.add(EmployeeTeamHistory(employee_id=emp.id, team_id=team.id, valid_from=date(2025, 1, 1), created_by=users[UserRole.HR].id))
                    db.add(EmploymentTerm(employee_id=emp.id, effective_from=date(2025, 1, 1), standard_daily_minutes=480))
                    db.add(CompensationTerm(employee_id=emp.id, effective_from=date(2025, 1, 1), base_monthly_salary=Decimal("12500000"), insurance_salary_base=Decimal("12500000"), shift_allowance=Decimal("1200000"), meal_allowance=Decimal("730000")))
                    bucket.append(emp)
                    all_employees.append(emp)
                    emp_seq += 1
                emp_by_team_pos[(t_idx, p_idx)] = bucket
        db.flush()

        # 6. Seed 3 x 8h Shift Templates + Rotation Config
        templates: dict[str, ShiftTemplate] = {}
        for code, name, stype, stime in [
            ("M", "Ca sáng (06:00–14:00)", ShiftType.DAY, time(6, 0)),
            ("A", "Ca chiều (14:00–22:00)", ShiftType.DAY, time(14, 0)),
            ("N", "Ca đêm (22:00–06:00)", ShiftType.NIGHT, time(22, 0)),
        ]:
            tpl = ShiftTemplate(code=code, name=name, shift_type=stype, start_time=stime, duration_minutes=480, split_minutes=240, is_active=True)
            db.add(tpl)
            templates[code] = tpl
        rot = RotationConfig(
            code="ROT_4T_3S_8H",
            name="Chu kỳ 4 Tổ / 3 Ca 8 tiếng (2M-2A-2N-2O)",
            cycle_days=8,
            anchor_date=CYCLE_ANCHOR,
            phase_rules={"pattern": list(ROTATION_8D), "team_offsets": {"TEAM_A": 0, "TEAM_B": 2, "TEAM_C": 4, "TEAM_D": 6}},
            is_active=True,
        )
        db.add(rot)
        db.flush()

        # 7. Seed Annual Operating Plans (2026 & 2027 ACTIVE)
        for yr in (2026, 2027):
            db.add(AnnualOperatingPlan(
                plan_year=yr,
                working_weekdays=[1, 2, 3, 4, 5, 6, 7],
                status="ACTIVE",
                revision=1,
                created_by=users[UserRole.MANAGER].id,
                published_by=users[UserRole.MANAGER].id,
                published_at=datetime.now(VN_TZ),
            ))
        db.flush()

        # 8. Seed Current Week & Next Week PUBLISHED Schedules (3x8h shifts)
        this_mon = monday_of(datetime.now(VN_TZ).date())
        seeded_shifts: list[ShiftInstance] = []
        for w_offset in (0, 7):
            ws = this_mon + timedelta(days=w_offset)
            batch = PublicationBatch(published_by=users[UserRole.MANAGER].id)
            db.add(batch)
            db.flush()
            ver = ScheduleVersion(
                week_start=ws,
                version_no=1,
                status=ScheduleStatus.PUBLISHED,
                readiness=ScheduleReadiness.READY,
                data_fingerprint=hashlib.sha256(f"slotsync-v7-{ws.isoformat()}".encode()).hexdigest(),
                rule_version_id=rule_ver.id,
                publication_batch_id=batch.id,
                created_by=users[UserRole.MANAGER].id,
                published_by=users[UserRole.MANAGER].id,
                published_at=datetime.now(VN_TZ),
            )
            db.add(ver)
            db.flush()

            for day_i in range(7):
                d = ws + timedelta(days=day_i)
                for code in ("M", "A", "N"):
                    tpl = templates[code]
                    st = datetime.combine(d, tpl.start_time, tzinfo=VN_TZ)
                    en = st + timedelta(hours=8)
                    mid = st + timedelta(hours=4)
                    sh = ShiftInstance(template_id=tpl.id, week_start=ws, start_at=st, end_at=en, revision=1)
                    db.add(sh)
                    db.flush()
                    seeded_shifts.append(sh)

                    # Find which team works this shift code on day d
                    working_t_idx = next((ti for ti in range(4) if shift_code_for(ti, d) == code), 0)
                    for p_idx, (_pcode, _pname, req_count) in enumerate(POSITIONS_SPEC):
                        db.add(StaffingDemand(shift_id=sh.id, position_id=positions[p_idx].id, required_count=req_count))
                        workers = emp_by_team_pos[(working_t_idx, p_idx)]
                        for slot_no, emp in enumerate(workers, start=1):
                            db.add(WorkPlan(employee_id=emp.id, shift_id=sh.id, week_start=ws, start_at=st, end_at=en, source=WorkPlanSource.CYCLE_42D, created_by=users[UserRole.HR].id))
                            for seg_no, (seg_s, seg_e) in ((1, (st, mid)), (2, (mid, en))):
                                db.add(Assignment(
                                    version_id=ver.id,
                                    shift_id=sh.id,
                                    position_id=positions[p_idx].id,
                                    employee_id=emp.id,
                                    slot_no=slot_no,
                                    segment_no=seg_no,
                                    start_at=seg_s,
                                    end_at=seg_e,
                                    home_team_id=emp.team_id,
                                    assigned_team_id=teams[working_t_idx].id,
                                    overtime_minutes=0,
                                    is_split=False,
                                    is_locked=False,
                                ))
            db.flush()

        # 9. Seed Sample Leaves, OT Registrations, Transfers, Incident
        next_mon = this_mon + timedelta(days=7)
        for i in range(6):
            emp = all_employees[i * 4]
            d = next_mon + timedelta(days=i % 5)
            st = datetime.combine(d, time(6, 0), tzinfo=VN_TZ)
            db.add(LeaveRequest(
                employee_id=emp.id,
                leave_type=LeaveType.PLANNED,
                start_at=st,
                end_at=st + timedelta(hours=8),
                reason="Nghỉ phép năm, đã bàn giao tiến độ cho tổ trưởng.",
                status=LeaveStatus.PENDING,
            ))
        for i in range(3):
            sh = seeded_shifts[i + 3]
            emp = all_employees[20 + i]
            db.add(OvertimeRegistration(
                employee_id=emp.id,
                shift_id=sh.id,
                position_id=positions[i % 5].id,
                week_start=sh.week_start,
                segment_no=1,
                start_at=sh.start_at,
                end_at=sh.start_at + timedelta(hours=4),
                status="PENDING",
            ))
        for i in range(2):
            sh = seeded_shifts[i + 6]
            db.add(TransferProposal(
                team_id=teams[0].id,
                proposer_id=users[UserRole.TEAM_LEAD].id,
                employee_id=all_employees[12 + i].id,
                target_shift_id=sh.id,
                position_id=positions[i].id,
                reason="Hỗ trợ bù nhân sự vị trí trọng yếu.",
                status=ProposalStatus.PENDING,
            ))
        db.add(Incident(
            shift_id=seeded_shifts[0].id,
            employee_id=all_employees[1].id,
            reported_by=users[UserRole.TEAM_LEAD].id,
            unavailable_from=seeded_shifts[0].start_at + timedelta(hours=4),
            resolution_note="Nhân viên xin về sớm kiểm tra y tế, cần bố trí người trực thay nửa ca sau.",
            status=IncidentStatus.OPEN,
        ))
        db.flush()

        # 10. Seed Previous Month Timesheet (OPEN -> TimesheetLines -> LOCKED) + PAID Payroll & Current Month OPEN Timesheet
        now_vn = datetime.now(VN_TZ)
        curr_month = date(now_vn.year, now_vn.month, 1)
        prev_month = date(now_vn.year - 1, 12, 1) if now_vn.month == 1 else date(now_vn.year, now_vn.month - 1, 1)
        prev_month_days = calendar.monthrange(prev_month.year, prev_month.month)[1]

        prev_ts = TimesheetPeriod(
            period_month=prev_month,
            status="OPEN",
            revision=1,
            created_by=users[UserRole.HR].id,
            note="Bảng công tháng trước (3 ca 8 tiếng) đã khóa để tính lương.",
        )
        curr_ts = TimesheetPeriod(
            period_month=curr_month,
            status="OPEN",
            revision=1,
            created_by=users[UserRole.HR].id,
            note="Kỳ chấm công tháng hiện tại đang mở.",
        )
        db.add_all([prev_ts, curr_ts])
        db.flush()

        # Seed current month fingerprint device events (FP-GATE-01/02) and attendance entries
        for idx, sh in enumerate(seeded_shifts[:15]):
            emp = all_employees[idx % len(all_employees)]
            is_late = idx % 5 == 0
            has_pending_ot = idx % 6 == 0
            device_code = FINGERPRINT_DEVICES[idx % len(FINGERPRINT_DEVICES)]
            ci_at = sh.start_at + timedelta(minutes=15 if is_late else 0)
            co_at = sh.end_at + timedelta(minutes=120 if has_pending_ot else 0)
            ci_ev = AttendanceEvent(
                employee_id=emp.id,
                event_type="CHECK_IN",
                occurred_at=ci_at,
                source="DEVICE",
                external_event_id=f"{device_code}-IN-{emp.emp_code}-{idx:03d}",
                device_code=device_code,
                shift_id=sh.id,
                note=f"Quét vân tay vào ca tại {device_code}",
                raw_payload={"device_code": device_code, "verify_mode": "FINGERPRINT"},
                created_by=users[UserRole.HR].id,
            )
            co_ev = AttendanceEvent(
                employee_id=emp.id,
                event_type="CHECK_OUT",
                occurred_at=co_at,
                source="DEVICE",
                external_event_id=f"{device_code}-OUT-{emp.emp_code}-{idx:03d}",
                device_code=device_code,
                shift_id=sh.id,
                note=f"Quét vân tay tan ca tại {device_code}",
                raw_payload={"device_code": device_code, "verify_mode": "FINGERPRINT"},
                created_by=users[UserRole.HR].id,
            )
            db.add_all([ci_ev, co_ev])
            db.flush()
            db.add(AttendanceEntry(
                period_id=curr_ts.id,
                employee_id=emp.id,
                shift_id=sh.id,
                work_date=sh.start_at.astimezone(VN_TZ).date(),
                check_in_event_id=ci_ev.id,
                check_out_event_id=co_ev.id,
                check_in_at=ci_at,
                check_out_at=co_at,
                scheduled_start_at=sh.start_at,
                scheduled_end_at=sh.end_at,
                scheduled_minutes=480,
                actual_worked_minutes=465 if is_late else (600 if has_pending_ot else 480),
                regular_minutes=465 if is_late else 480,
                night_minutes=480 if sh.start_at.astimezone(VN_TZ).hour >= 20 else 0,
                late_minutes=15 if is_late else 0,
                pending_ot_minutes=120 if has_pending_ot else 0,
                anomaly_code="LATE_ARRIVAL" if is_late else ("UNAPPROVED_OT" if has_pending_ot else None),
                anomaly_resolved=not (is_late or has_pending_ot),
            ))

        # Ensure active PayrollPolicy exists
        policy = db.scalar(select(PayrollPolicy).where(PayrollPolicy.is_active.is_(True)).limit(1))
        if policy is None:
            policy = PayrollPolicy(
                code="VN_2026_V7",
                name="Chính sách lương Việt Nam 2026 (NĐ 293/2025 & Luật Thuế TNCN 109/2025)",
                effective_from=date(2026, 1, 1),
                regional_minimum_wage=Decimal("5310000.00"),
                bhtn_salary_cap=Decimal("106200000.00"),
                is_active=True,
                created_by=users[UserRole.HR].id,
            )
            db.add(policy)
            db.flush()

        # Insert previous month TimesheetLines while prev_ts is still OPEN
        emp_ot_map: dict = {}
        for idx, emp in enumerate(all_employees):
            ot_wd = 240 if idx % 3 == 0 else 0
            night_m = 2880
            emp_ot_map[emp.id] = (ot_wd, night_m)
            db.add(TimesheetLine(
                period_id=prev_ts.id,
                employee_id=emp.id,
                standard_minutes=12480,
                actual_worked_minutes=10560 + ot_wd,
                regular_minutes=10560,
                night_minutes=night_m,
                ot_weekday_minutes=ot_wd,
            ))
        db.flush()

        # Transition prev_ts -> LOCKED after TimesheetLines are persisted
        prev_ts.status = "LOCKED"
        prev_ts.submitted_by = users[UserRole.TEAM_LEAD].id
        prev_ts.submitted_at = now_vn - timedelta(days=5)
        prev_ts.approved_by = users[UserRole.HR].id
        prev_ts.approved_at = now_vn - timedelta(days=4)
        prev_ts.locked_by = users[UserRole.HR].id
        prev_ts.locked_at = now_vn - timedelta(days=3)
        db.flush()

        policy_spec = PolicySpec(
            ot_weekday_rate=policy.ot_weekday_rate,
            ot_weekend_rate=policy.ot_weekend_rate,
            ot_holiday_rate=policy.ot_holiday_rate,
            night_premium_rate=policy.night_premium_rate,
            night_ot_extra_rate=policy.night_ot_extra_rate,
            bhxh_employee_rate=policy.bhxh_employee_rate,
            bhyt_employee_rate=policy.bhyt_employee_rate,
            bhtn_employee_rate=policy.bhtn_employee_rate,
            bhxh_employer_rate=policy.bhxh_employer_rate,
            bhyt_employer_rate=policy.bhyt_employer_rate,
            bhtn_employer_rate=policy.bhtn_employer_rate,
            insurance_salary_cap=policy.insurance_salary_cap,
            regional_minimum_wage=policy.regional_minimum_wage,
            bhtn_salary_cap=policy.bhtn_salary_cap,
            personal_tax_deduction=policy.personal_tax_deduction,
            dependent_tax_deduction=policy.dependent_tax_deduction,
            rounding_unit=policy.rounding_unit,
            tax_brackets=tuple(policy.tax_brackets),
        )
        pay_period = PayrollPeriod(
            period_month=prev_month,
            timesheet_period_id=prev_ts.id,
            policy_id=policy.id,
            status="PAID",
            revision=1,
            created_by=users[UserRole.HR].id,
            finalized_by=users[UserRole.HR].id,
            finalized_at=now_vn - timedelta(days=2),
            paid_by=users[UserRole.HR].id,
            paid_at=now_vn - timedelta(days=1),
            payment_reference=f"PAY-{prev_month.strftime('%Y%m')}-001",
        )
        db.add(pay_period)
        db.flush()

        pay_run = PayrollRun(
            payroll_period_id=pay_period.id,
            run_no=1,
            run_kind="REGULAR",
            status="PAID",
            created_by=users[UserRole.HR].id,
            approved_by=users[UserRole.HR].id,
            approved_at=now_vn - timedelta(days=2),
        )
        db.add(pay_run)
        db.flush()

        total_gross = Decimal("0")
        total_net = Decimal("0")
        total_emp_ins = Decimal("0")
        for emp in all_employees:
            ot_wd, night_m = emp_ot_map[emp.id]
            calc = calculate_payslip(
                timesheet=TimesheetInput(
                    standard_minutes=12480,
                    regular_minutes=10560,
                    paid_leave_minutes=0,
                    unpaid_leave_minutes=0,
                    night_minutes=night_m,
                    ot_weekday_minutes=ot_wd,
                    ot_weekend_minutes=0,
                    ot_holiday_minutes=0,
                    ot_night_weekday_minutes=0,
                    ot_night_weekend_minutes=0,
                    ot_night_holiday_minutes=0,
                    dependents_count=0,
                    tax_residency="RESIDENT",
                    social_insurance_eligible=True,
                    health_insurance_eligible=True,
                    unemployment_insurance_eligible=True,
                ),
                comp_slices=[
                    CompensationSlice(
                        active_days=prev_month_days,
                        total_month_days=prev_month_days,
                        base_monthly_salary=Decimal("12500000"),
                        insurance_salary_base=Decimal("12500000"),
                        shift_allowance=Decimal("1200000"),
                        meal_allowance=Decimal("730000"),
                        transport_allowance=Decimal("0"),
                        other_taxable_allowance=Decimal("0"),
                        other_nontaxable_allowance=Decimal("0"),
                    )
                ],
                policy=policy_spec,
            )
            ps = Payslip(
                payroll_run_id=pay_run.id,
                payroll_period_id=pay_period.id,
                employee_id=emp.id,
                status="PAID",
                base_salary_amount=calc.base_salary_amount,
                ot_amount=calc.ot_amount,
                night_premium_amount=calc.night_premium_amount,
                allowance_amount=calc.allowance_amount,
                gross_income=calc.gross_income,
                employee_insurance_total=calc.employee_insurance_total,
                employer_insurance_total=calc.employer_insurance_total,
                taxable_income=calc.taxable_income,
                pit_amount=calc.pit_amount,
                other_deductions=calc.other_deductions,
                net_pay=calc.net_pay,
                unrounded_net_pay=calc.unrounded_net_pay,
            )
            db.add(ps)
            db.flush()
            for ln in calc.lines:
                db.add(PayslipLine(
                    payslip_id=ps.id,
                    line_order=ln.line_order,
                    category=ln.category,
                    code=ln.code,
                    label=ln.label,
                    quantity=ln.quantity,
                    unit=ln.unit,
                    rate=ln.rate,
                    amount=ln.amount,
                    unrounded_amount=ln.unrounded_amount,
                    is_taxable=ln.is_taxable,
                    formula_note=ln.formula_note,
                ))
            total_gross += calc.gross_income
            total_net += calc.net_pay
            total_emp_ins += calc.employer_insurance_total
        pay_run.total_gross = total_gross
        pay_run.total_net = total_net
        pay_run.total_employer_insurance = total_emp_ins

        db.commit()
        print("Seed v7 clean hoàn tất: 5 roles, 5 vị trí, 4 tổ, 48 nhân viên, 3 ca 8h (M/A/N), máy chấm công vân tay FP-GATE-01/02, lịch 2 tuần PUBLISHED, Bảng công & 48 Phiếu lương PAID.")


if __name__ == "__main__":
    main()

"""Seed baseline 5 RBAC demo users + 30 employees (Section 4.1) + Week 2027-01-04 shifts & work plans.

Usage:
    uv run python -m seed.load_baseline
"""

from datetime import date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import select

from app.core.database import SessionLocal
from app.core.deps import RequestMeta
from app.core.security import hash_password
from app.core.time import VN_TZ
from app.models.enums import EmployeeStatus, UserRole
from app.models.hr import Capability, Employee, EmployeeCapability, Team
from app.models.identity import User
from app.models.payroll import CompensationTerm, EmploymentTerm
from app.models.planning import Module
from app.schemas.hr import WorkPlanGenerateRequest
from app.schemas.shifts import GenerateWeekShiftsRequest
from app.viewmodels.hr_vm import HRViewModel
from app.viewmodels.shift_vm import ShiftViewModel

DEMO_PASSWORD = "SlotSync@2027"
BASELINE_WEEK = date(2027, 1, 4)

DEMO_USERS = [
    ("admin@slotsync.vn", "admin", UserRole.ADMIN),
    ("quanly@slotsync.vn", "manager", UserRole.MANAGER),
    ("truongca@slotsync.vn", "shiftlead", UserRole.SHIFT_LEAD),
    ("totruong@slotsync.vn", "teamlead_a", UserRole.TEAM_LEAD),
    ("hr@slotsync.vn", "hr", UserRole.HR),
    ("khoa@slotsync.vn", "khoa", UserRole.EMPLOYEE),
]

# Section 4.1: 30 employees (22 Operators, 8 Maintenance, 4 multi-skill)
TEAM_COMPOSITION = [
    ("TEAM_A", 6, 2),
    ("TEAM_B", 6, 2),
    ("TEAM_C", 5, 2),
    ("TEAM_D", 5, 2),
]


def main() -> None:
    meta = RequestMeta(request_id="seed-baseline", ip_address=None, user_agent="seed", idempotency_key=None)
    with SessionLocal() as db:
        # 1. Seed 5 RBAC demo accounts
        users_by_email: dict[str, User] = {}
        for email, username, role in DEMO_USERS:
            user = db.scalar(select(User).where(User.email == email))
            if user is None:
                user = User(
                    email=email,
                    username=username,
                    password_hash=hash_password(DEMO_PASSWORD),
                    role=role,
                    is_active=True,
                )
                db.add(user)
                db.flush()
            users_by_email[email] = user

        # Assign Team Lead A to TEAM_A and Shift Lead to active modules
        teams_by_code = {t.code: t for t in db.scalars(select(Team)).all()}
        teams_by_code["TEAM_A"].lead_user_id = users_by_email["totruong@slotsync.vn"].id

        shift_lead_user = users_by_email["truongca@slotsync.vn"]
        for mod in db.scalars(select(Module).where(Module.is_active.is_(True))).all():
            if mod.shift_lead_user_id is None:
                mod.shift_lead_user_id = shift_lead_user.id

        caps_by_code = {c.code: c for c in db.scalars(select(Capability)).all()}
        valid_from = datetime(2026, 1, 1, 0, 0, tzinfo=VN_TZ)
        valid_to = datetime(2028, 12, 31, 23, 59, tzinfo=VN_TZ)

        # 2. Seed 30 employees
        emp_counter = 1
        khoa_linked = False
        for team_code, op_count, maint_count in TEAM_COMPOSITION:
            team = teams_by_code[team_code]
            for i in range(op_count):
                emp_code = f"NV{emp_counter:03d}"
                existing = db.scalar(select(Employee).where(Employee.emp_code == emp_code))
                if existing is None:
                    link_user_id = None
                    full_name = f"Nhân viên Vận hành {emp_counter:02d} ({team_code})"
                    if not khoa_linked and team_code == "TEAM_A" and i == 0:
                        link_user_id = users_by_email["khoa@slotsync.vn"].id
                        full_name = "Nguyễn Minh Khoa"
                        khoa_linked = True
                    emp = Employee(
                        user_id=link_user_id,
                        emp_code=emp_code,
                        full_name=full_name,
                        team_id=team.id,
                        status=EmployeeStatus.ACTIVE,
                        effective_from=valid_from,
                    )
                    db.add(emp)
                    db.flush()
                    for cap_code in ("OP_MACHINE", "CERT_OP"):
                        db.add(
                            EmployeeCapability(
                                employee_id=emp.id,
                                capability_id=caps_by_code[cap_code].id,
                                valid_from=valid_from,
                                valid_to=valid_to,
                            )
                        )
                emp_counter += 1

            for j in range(maint_count):
                emp_code = f"NV{emp_counter:03d}"
                existing = db.scalar(select(Employee).where(Employee.emp_code == emp_code))
                if existing is None:
                    is_multi_skill = j == 0  # 1 multi-skill maintenance tech per team (4 total)
                    emp = Employee(
                        emp_code=emp_code,
                        full_name=f"Kỹ thuật Bảo trì {emp_counter:02d} ({team_code})",
                        team_id=team.id,
                        status=EmployeeStatus.ACTIVE,
                        effective_from=valid_from,
                    )
                    db.add(emp)
                    db.flush()
                    cap_codes = ["MAINT_TECH", "CERT_OP"]
                    if is_multi_skill:
                        cap_codes.append("OP_MACHINE")
                    for cap_code in cap_codes:
                        db.add(
                            EmployeeCapability(
                                employee_id=emp.id,
                                capability_id=caps_by_code[cap_code].id,
                                valid_from=valid_from,
                                valid_to=valid_to,
                            )
                        )
                emp_counter += 1

        db.commit()

        # 2b. Seed baseline EmploymentTerm & CompensationTerm for active employees (idempotent)
        hr_user = users_by_email["hr@slotsync.vn"]
        all_emps = list(db.scalars(select(Employee).where(Employee.status == EmployeeStatus.ACTIVE)).all())
        for idx, emp in enumerate(all_emps):
            has_emp_term = db.scalar(select(EmploymentTerm.id).where(EmploymentTerm.employee_id == emp.id))
            if not has_emp_term:
                db.add(
                    EmploymentTerm(
                        employee_id=emp.id,
                        contract_type="INDEFINITE",
                        effective_from=date(2026, 1, 1),
                        standard_daily_minutes=480,
                        shift_break_minutes=60,
                        max_regular_shift_minutes=660,
                        weekly_rest_weekday=7,
                        is_paid_break=False,
                        dependents_count=1 if idx % 3 == 0 else 0,
                        created_by=hr_user.id,
                    )
                )
            has_comp_term = db.scalar(select(CompensationTerm.id).where(CompensationTerm.employee_id == emp.id))
            if not has_comp_term:
                is_maint = "Bảo trì" in emp.full_name
                base_salary = Decimal("22000000") if is_maint else Decimal("18000000")
                db.add(
                    CompensationTerm(
                        employee_id=emp.id,
                        effective_from=date(2026, 1, 1),
                        base_monthly_salary=base_salary,
                        insurance_salary_base=base_salary,
                        shift_allowance=Decimal("1000000"),
                        meal_allowance=Decimal("730000"),
                        transport_allowance=Decimal("500000"),
                        created_by=hr_user.id,
                    )
                )
        db.commit()

        # 3. Generate baseline week shifts & 42-day work plans for 2027-01-04
        shift_vm = ShiftViewModel(db)
        if not shift_vm.list_shifts_for_week(BASELINE_WEEK):
            shift_vm.generate_week_shifts(
                users_by_email["quanly@slotsync.vn"],
                GenerateWeekShiftsRequest(week_start=BASELINE_WEEK),
                meta,
            )

        hr_vm = HRViewModel(db)
        if not hr_vm.list_work_plans(users_by_email["hr@slotsync.vn"], week_start=BASELINE_WEEK):
            hr_vm.generate_work_plans_from_cycle(
                users_by_email["hr@slotsync.vn"],
                WorkPlanGenerateRequest(week_start=BASELINE_WEEK, overwrite=True),
                meta,
            )

    print(
        f"Seeded 6 RBAC demo users (password={DEMO_PASSWORD}), 30 employees + employment/compensation terms, "
        f"module shift_lead assignments, shifts & work plans for week {BASELINE_WEEK} -> {BASELINE_WEEK + timedelta(days=6)}."
    )


if __name__ == "__main__":
    main()

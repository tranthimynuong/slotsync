"""Idempotent seed script for SlotSync PostgreSQL / Supabase database.

Usage:
    cd backend
    uv run python -m scripts.seed
"""

from datetime import date, time, timedelta

from sqlalchemy import func, select, text

from app.core.database import SessionLocal, engine
from app.core.security import hash_password
from app.core.time import combine_vn, now_vn, week_start_of
from app.models import (
    Employee,
    EmployeeQualification,
    EmployeeStatus,
    OvertimeHistory,
    Position,
    Qualification,
    RotationPattern,
    RotationPatternWeek,
    Shift,
    ShiftTemplate,
    StaffingRequirement,
    Team,
    TeamMembership,
    TeamRotation,
    User,
    UserRole,
)

DEMO_PASSWORD = "slotsync"

TEAMS_SEED = [
    ("A", "Tổ A", "DAY", [1, 2, 3, 4]),
    ("B", "Tổ B", "DAY", [5, 6, 7]),
    ("C", "Tổ C", "NIGHT", [1, 2, 3, 4]),
    ("D", "Tổ D", "NIGHT", [5, 6, 7]),
]

# (code, full_name, team_code, pos_code, email_override, active, ot_month_minutes)
EMPLOYEES_SEED = [
    ("NV001", "Nguyễn Thị Mai Anh", "A", "OPERATOR", None, True, 0),
    ("NV002", "Lê Hoàng Long", "A", "OPERATOR", None, True, 0),
    ("NV003", "Phạm Thu Trang", "A", "OPERATOR", None, True, 0),
    ("NV004", "Hồ Quang Vinh", "A", "OPERATOR", None, True, 0),
    ("NV005", "Đỗ Minh Châu", "A", "OPERATOR", None, True, 0),
    ("NV006", "Trịnh Văn Dũng", "A", "MAINTENANCE", None, True, 0),
    ("NV007", "Bùi Thị Ngọc", "A", "MAINTENANCE", None, True, 0),
    ("NV008", "Vũ Hoàng Nam", "B", "OPERATOR", "nam@slotsync.vn", True, 0),
    ("NV009", "Nguyễn Văn Phúc", "B", "OPERATOR", None, True, 0),
    ("NV010", "Lý Thị Hồng", "B", "OPERATOR", None, True, 0),
    ("NV011", "Đinh Công Sơn", "B", "OPERATOR", None, True, 0),
    ("NV012", "Tạ Thị Yến", "B", "OPERATOR", None, True, 0),
    ("NV013", "Cao Văn Tài", "B", "MAINTENANCE", None, True, 36 * 60),
    ("NV014", "Mạc Thị Thảo", "B", "MAINTENANCE", None, True, 0),
    ("NV015", "Trần Minh Khoa", "C", "MAINTENANCE", "khoa@slotsync.vn", True, 0),
    ("NV016", "Ngô Thanh Tùng", "C", "MAINTENANCE", None, True, 0),
    ("NV017", "Phạm Quốc Bảo", "C", "MAINTENANCE", "bao@slotsync.vn", True, 0),
    ("NV018", "Đặng Thu Hà", "C", "MAINTENANCE", "ha@slotsync.vn", True, 38 * 60),
    ("NV019", "Hoàng Gia Huy", "C", "OPERATOR", None, True, 0),
    ("NV020", "Lâm Thị Kim", "C", "OPERATOR", None, True, 0),
    ("NV021", "Dương Văn Lực", "C", "OPERATOR", None, True, 0),
    ("NV022", "Phan Thị Nhung", "C", "OPERATOR", None, True, 0),
    ("NV023", "Kiều Minh Quân", "C", "OPERATOR", None, True, 0),
    ("NV024", "Lê Văn Hùng", "D", "MAINTENANCE", "hung@slotsync.vn", True, 12 * 60),
    ("NV025", "Võ Thị Lan", "D", "MAINTENANCE", None, True, 36 * 60),
    ("NV026", "Châu Văn Bình", "D", "OPERATOR", None, True, 0),
    ("NV027", "Tống Thị Hạnh", "D", "OPERATOR", None, True, 0),
    ("NV028", "Quách Văn Toàn", "D", "OPERATOR", None, True, 0),
    ("NV029", "Lưu Thị Diệu", "D", "OPERATOR", None, True, 0),
    ("NV030", "Ông Văn Khải", "D", "OPERATOR", None, False, 0),
]


def _days_mask(days: list[int]) -> int:
    mask = 0
    for d in days:
        mask |= 1 << (d - 1)
    return mask


def seed() -> None:
    # Ensure extended role enum values exist in PostgreSQL before inserting seed users
    with engine.begin() as conn:
        for role_val in ("ADMIN", "TEAM_LEAD", "HR"):
            conn.execute(text(f"ALTER TYPE slotsync.user_role ADD VALUE IF NOT EXISTS '{role_val}'"))

    db = SessionLocal()
    try:
        pw_hash = hash_password(DEMO_PASSWORD)
        w0 = week_start_of(now_vn())
        w1 = w0 + timedelta(days=7)

        # 1. Admin, Manager, Team Lead, and HR accounts
        system_accounts = [
            ("admin@slotsync.vn", UserRole.ADMIN),
            ("quanly@slotsync.vn", UserRole.MANAGER),
            ("manager@slotsync.vn", UserRole.MANAGER),
            ("totruong@slotsync.vn", UserRole.TEAM_LEAD),
            ("hr@slotsync.vn", UserRole.HR),
        ]
        for acct_email, acct_role in system_accounts:
            existing_u = db.execute(select(User).where(func.lower(User.email) == acct_email)).scalar_one_or_none()
            if not existing_u:
                db.add(
                    User(
                        email=acct_email,
                        password_hash=pw_hash,
                        role=acct_role,
                        is_active=True,
                    )
                )
        db.flush()

        # 2. Teams & 3+3 rotations
        team_by_code: dict[str, Team] = {}
        for code, name, first_phase, days in TEAMS_SEED:
            team = db.execute(select(Team).where(Team.code == code)).scalar_one_or_none()
            if not team:
                team = Team(code=code, name=name, description=f"{name} sản xuất 24/7")
                db.add(team)
                db.flush()
            team_by_code[code] = team

            mask = _days_mask(days)
            pat_code = f"PAT_{code}_{first_phase}_{mask}"
            pat = db.execute(select(RotationPattern).where(RotationPattern.code == pat_code)).scalar_one_or_none()
            if not pat:
                pat = RotationPattern(code=pat_code, name=f"Chu kỳ 3+3 {name}", cycle_weeks=6)
                db.add(pat)
                db.flush()
                second_phase = "NIGHT" if first_phase == "DAY" else "DAY"
                for idx in range(6):
                    db.add(
                        RotationPatternWeek(
                            pattern_id=pat.id,
                            week_index=idx,
                            shift_type=first_phase if idx < 3 else second_phase,
                            days_mask=mask,
                        )
                    )
                db.flush()

            rot = db.execute(
                select(TeamRotation).where(TeamRotation.team_id == team.id, TeamRotation.cycle_start_date == w0)
            ).scalar_one_or_none()
            if not rot:
                db.add(TeamRotation(team_id=team.id, pattern_id=pat.id, cycle_start_date=w0, is_active=True))

        # 3. Qualifications & Positions (seeded by SQL migration)
        qual_by_code = {q.code: q for q in db.execute(select(Qualification)).scalars().all()}
        pos_by_code = {p.code: p for p in db.execute(select(Position)).scalars().all()}
        tpl_by_type = {t.shift_type: t for t in db.execute(select(ShiftTemplate)).scalars().all()}

        # 4. 30 Employees
        for code, full_name, team_code, pos_code, email_override, active, ot_mins in EMPLOYEES_SEED:
            email = (email_override or f"{code.lower()}@slotsync.vn").lower()
            user = db.execute(select(User).where(func.lower(User.email) == email)).scalar_one_or_none()
            if not user:
                user = User(email=email, password_hash=pw_hash, role=UserRole.EMPLOYEE, is_active=active)
                db.add(user)
                db.flush()

            emp = db.execute(select(Employee).where(Employee.employee_code == code)).scalar_one_or_none()
            if not emp:
                emp = Employee(
                    user_id=user.id,
                    employee_code=code,
                    full_name=full_name,
                    status=EmployeeStatus.ACTIVE if active else EmployeeStatus.INACTIVE,
                    hire_date=date(2025, 1, 1),
                )
                db.add(emp)
                db.flush()

                db.add(
                    TeamMembership(
                        employee_id=emp.id,
                        team_id=team_by_code[team_code].id,
                        valid_from=date(2025, 1, 1),
                        is_home_team=True,
                    )
                )

                q_code = "MACHINE_OPERATION" if pos_code == "OPERATOR" else "MAINTENANCE_BASIC"
                if q_code in qual_by_code:
                    db.add(
                        EmployeeQualification(
                            employee_id=emp.id,
                            qualification_id=qual_by_code[q_code].id,
                            valid_from=date(2025, 1, 1),
                            valid_until=date(2027, 12, 31),
                        )
                    )
                if "SAFETY_CERT" in qual_by_code:
                    db.add(
                        EmployeeQualification(
                            employee_id=emp.id,
                            qualification_id=qual_by_code["SAFETY_CERT"].id,
                            valid_from=date(2025, 1, 1),
                            valid_until=date(2027, 12, 31),
                        )
                    )

                if ot_mins > 0:
                    # Spread historical OT across earlier days in the current month (max 240m/day)
                    rem = ot_mins
                    hist_day = date(w0.year, w0.month, 1)
                    while rem > 0 and hist_day < w0:
                        chunk = min(rem, 240)
                        db.add(OvertimeHistory(employee_id=emp.id, local_date=hist_day, overtime_minutes=chunk))
                        rem -= chunk
                        hist_day += timedelta(days=1)

        # 5. Generate shifts & default staffing requirements for W0 and W1
        for ws in (w0, w1):
            for offset in range(7):
                day = ws + timedelta(days=offset)
                dow = offset + 1
                for stype, start_t, prefix in (("DAY", time(7, 0), "N"), ("NIGHT", time(19, 0), "Đ")):
                    starts_at = combine_vn(day, start_t)
                    ends_at = starts_at + timedelta(hours=12)
                    sh = db.execute(
                        select(Shift).where(
                            Shift.shift_type == stype,
                            Shift.starts_at == starts_at,
                            Shift.ends_at == ends_at,
                        )
                    ).scalar_one_or_none()
                    if not sh:
                        tpl = tpl_by_type.get(stype)
                        sh = Shift(
                            template_id=tpl.id if tpl else None,
                            starts_at=starts_at,
                            ends_at=ends_at,
                            week_start=ws,
                            shift_label=f"{prefix}-{day.strftime('%d%m')}",
                            shift_type=stype,
                        )
                        db.add(sh)
                        db.flush()

                    # Responsible team for this day & shift_type
                    resp_code = ("A" if dow <= 4 else "B") if stype == "DAY" else ("C" if dow <= 4 else "D")
                    resp_team = team_by_code[resp_code]

                    for pos_code, count in (("OPERATOR", 3), ("MAINTENANCE", 2)):
                        pos = pos_by_code.get(pos_code)
                        if not pos:
                            continue
                        existing_sr = db.execute(
                            select(StaffingRequirement).where(
                                StaffingRequirement.shift_id == sh.id,
                                StaffingRequirement.position_id == pos.id,
                                StaffingRequirement.team_id == resp_team.id,
                            )
                        ).scalar_one_or_none()
                        if not existing_sr:
                            db.add(
                                StaffingRequirement(
                                    shift_id=sh.id,
                                    position_id=pos.id,
                                    team_id=resp_team.id,
                                    starts_at=starts_at,
                                    ends_at=ends_at,
                                    required_count=count,
                                )
                            )

        db.commit()
        print(f"Seeded SlotSync successfully! Weeks: {w0.isoformat()} & {w1.isoformat()}")
        print("Manager login: manager@slotsync.vn / slotsync")
        print("Employee sample logins: khoa@slotsync.vn, hung@slotsync.vn, bao@slotsync.vn / slotsync")
    finally:
        db.close()


if __name__ == "__main__":
    seed()

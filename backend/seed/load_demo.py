"""Add an isolated, repeatable 2026/2027 demo to the migrated PostgreSQL database.

Run from backend: uv run python -m seed.load_demo [--dry-run]
Set SLOTSYNC_DEMO_PASSWORD to override the baseline demo password for NEW users.
No baseline seed is called: it changes existing team/module ownership.

Counts belong to this demo namespace, in addition to existing business data:
207 users (2 ADMIN, 2 MANAGER, 4 HR, 4 SHIFT_LEAD, 15 TEAM_LEAD,
180 EMPLOYEE), 35 modules, 6 positions, 120 leaves, 180 OT registrations,
35 incidents and 35 transfer proposals. Leader means TEAM_LEAD.

2026 has 53 published weeks touching the year; 2027 has published annual
and monthly plans and a January draft demonstrating shortages. Twenty modules
are fully staffed, ten have shortages in that draft, three are on maintenance,
and two are inactive. Module has no status enum: maintenance is FACTORY_OFF;
understaffing is represented by real demands and ScheduleShortage records.

Legacy seed names and descriptions are migrated in place; UUIDs are preserved.
Only missing rows are inserted. Shared published weeks and monthly periods are
reused; existing assignments and employee aggregates are preserved, including
demo aggregates already edited through the app. Completed timesheet periods are
locked after adding missing demo employees so payroll uses a locked snapshot.
Skipped scopes are printed; exact totals cannot be guaranteed
on a populated database with conflicting periods. A December payroll DRAFT
uses a LOCKED, completed-shifts-only timesheet snapshot (required by the payroll
domain); it is explicitly marked provisional. It is not refreshed on reruns.
No future punches, reset, deletes, disabled triggers, RLS changes or schema DDL.
Immutable historical snapshots retain their original provenance metadata.
All writes commit together; --dry-run exercises the same path then rolls back.
"""

import argparse
import os
from calendar import monthrange
from collections import Counter, defaultdict
from dataclasses import asdict, fields, replace
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from uuid import NAMESPACE_URL, UUID, uuid5

from sqlalchemy import func, insert, select, text, update
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import set_committed_value

from app.core.database import maintenance_session_factory
from app.core.security import hash_password
from app.core.time import VN_TZ
from app.models.base import Base
from app.models.enums import (
    AuditScope,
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
from app.models.operations import AuditLog, Incident, TransferProposal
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
    TimesheetPeriodHistory,
)
from app.models.planning import (
    AnnualOperatingPlan,
    AnnualPlanRule,
    AnnualStaffingRule,
    EmployeeModule,
    Module,
    MonthlyPlanDay,
    MonthlyStaffingRequirement,
    MonthlyWorkforcePlan,
    OvertimeRegistration,
)
from app.models.requests import LeaveRequest
from app.models.scheduling import (
    Assignment,
    PublicationBatch,
    RuleVersion,
    ScheduleShortage,
    ScheduleVersion,
)
from app.models.shifts import ShiftInstance, ShiftTemplate, StaffingDemand, WorkPlan
from app.scheduling.attendance_engine import EmploymentTermRule, reconcile_shift_attendance
from app.scheduling.domain import AssignmentSpec
from app.scheduling.payroll_engine import (
    CompensationSlice,
    PolicySpec,
    TimesheetInput,
    calculate_payslip,
)
from app.scheduling.validator import RuleValidator
from app.viewmodels.schedule_vm import ScheduleViewModel

# Keep the UUID namespace and advisory lock stable for existing installations.
PREFIX = "slotsync-demo-v1"
SOURCE = "slotsync-factory-v1"
BUSINESS_NOTE = "Kế hoạch vận hành và bố trí nhân sự nhà máy năm 2026–2027"
ROLE_PREFIXES = {
    UserRole.ADMIN: "qt", UserRole.MANAGER: "ql", UserRole.HR: "ns",
    UserRole.SHIFT_LEAD: "ca", UserRole.TEAM_LEAD: "to", UserRole.EMPLOYEE: "nv",
}
LEAVE_REASONS = (
    "Nghỉ để khám sức khỏe theo lịch hẹn tại bệnh viện.",
    "Giải quyết công việc gia đình đã sắp xếp trước.",
    "Đưa con đi khám bệnh, đã bàn giao công việc cho tổ trưởng.",
    "Về quê giải quyết việc gia đình.",
    "Nghỉ phép năm, đã bàn giao tiến độ sản xuất cho tổ.",
)
INCIDENT_NOTES = (
    "Nhân viên có dấu hiệu mệt, đã chuyển đến phòng y tế; cần bố trí người thay ca.",
    "Nhân viên phải về sớm do việc gia đình; tổ trưởng đang liên hệ người thay thế.",
    "Nhân viên đau tay khi thao tác, tạm dừng công việc để kiểm tra sức khỏe.",
)
TRANSFER_REASONS = (
    "Bổ sung nhân sự thay người nghỉ đột xuất để duy trì tiến độ sản xuất.",
    "Điều chuyển nhân sự có kỹ năng phù hợp để hoàn thành đơn hàng trong ca.",
    "Hỗ trợ bàn giao và vận hành thiết bị trong thời gian thiếu nhân sự.",
)


def employee_name(index: int) -> str:
    surnames = ("Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Huỳnh", "Phan", "Vũ", "Đặng", "Bùi", "Đỗ", "Hồ")
    given_names = (
        "Minh Anh", "Quốc Bảo", "Thu Hà", "Văn Hùng", "Ngọc Linh", "Đức Nam",
        "Thanh Hương", "Hữu Phúc", "Thùy Dương", "Gia Huy", "Kim Ngân", "Trung Kiên",
        "Phương Thảo", "Tuấn Anh", "Bảo Châu",
    )
    return f"{surnames[index // len(given_names)]} {given_names[index % len(given_names)]}"


def module_name(index: int) -> str:
    area = ("Dây chuyền Lắp ráp", "Tổ Đóng gói", "Khu Kiểm tra QC", "Xưởng Bảo trì", "Kho Thành phẩm")
    return f"{area[index // 7]} {index + 1:02d}"


def has_legacy_label(value: object) -> bool:
    return isinstance(value, str) and any(word in value.lower() for word in ("demo", "test"))


def overtime_note(status: str) -> str:
    return {
        "APPROVED": "Đồng ý bố trí tăng ca theo nhu cầu hoàn thành đơn hàng.",
        "REJECTED": "Chưa bố trí tăng ca do dây chuyền đã đủ nhân sự đăng ký.",
        "PENDING": "Đăng ký tăng ca hỗ trợ hoàn thành kế hoạch sản xuất, chờ quản lý xét duyệt.",
        "CANCELLED": "Nhân viên xin rút đăng ký tăng ca do có việc gia đình.",
    }[status]


START = date(2026, 1, 1)
END = date(2027, 1, 3)
DRAFT_WEEK = date(2027, 1, 4)
ROLE_COUNTS = {
    UserRole.ADMIN: 2, UserRole.MANAGER: 2, UserRole.HR: 4,
    UserRole.SHIFT_LEAD: 4, UserRole.TEAM_LEAD: 15, UserRole.EMPLOYEE: 180,
}
POSITION_NAMES = (
    "Vận hành máy", "Kỹ thuật bảo trì", "Kiểm tra chất lượng",
    "Đóng gói", "Kho vận", "An toàn sản xuất",
)
MINUTE_FIELDS = (
    "actual_worked_minutes", "regular_minutes", "night_minutes",
    "ot_weekday_minutes", "ot_weekend_minutes", "ot_holiday_minutes",
    "ot_night_weekday_minutes", "ot_night_weekend_minutes", "ot_night_holiday_minutes",
    "late_minutes", "early_leave_minutes",
)


def demo_id(kind: str, key: object) -> UUID:
    return uuid5(NAMESPACE_URL, f"{PREFIX}/{kind}/{key}")


def midnight(day: date) -> datetime:
    return datetime.combine(day, time.min, tzinfo=VN_TZ)


def monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def days(first: date, last: date):
    while first <= last:
        yield first
        first += timedelta(days=1)


def employee_index(module: int, day: date, night: int) -> int:
    """Six employees/module: three fixed day/night pairs, one shift per 3 days."""
    return module * 6 + ((day - START).days % 3) * 2 + night


class DemoLoader:
    def __init__(self, db: Session, password: str) -> None:
        self.db = db
        self.password = password
        self.now = datetime.now(VN_TZ)
        self.added: Counter = Counter()
        self.migrated: Counter = Counter()
        self.label_updates: dict[type, list[dict]] = defaultdict(list)
        self.skipped: list[str] = []
        self.users: dict[UserRole, list[User]] = {}
        self.employees: list[Employee] = []
        self.modules: list[Module] = []
        self.positions: list[Position] = []
        self.templates: list[ShiftTemplate] = []
        self.months: dict[tuple[int, date], UUID] = {}
        self.week_versions: dict[date, UUID] = {}
        self.employment_terms: dict[UUID, EmploymentTerm] = {}
        self.compensation_terms: dict[UUID, CompensationTerm] = {}
        self.cache: dict[type, dict] = {}
        self.pending: dict[type, list[dict]] = defaultdict(list)
        self.audits: list[dict] = []

    def lookup(self, model, key):
        if model not in self.cache:
            primary_key = model.__mapper__.primary_key
            self.cache[model] = {}
            for row in self.db.scalars(select(model)):
                parts = tuple(getattr(row, column.key) for column in primary_key)
                self.cache[model][parts[0] if len(parts) == 1 else parts] = row
        return self.cache[model].get(key)

    def flush_pending(self) -> None:
        # Insert parents before children without a round trip per employee.
        ordered = {table.name: i for i, table in enumerate(Base.metadata.sorted_tables)}
        for model in sorted(self.pending, key=lambda cls: ordered[cls.__tablename__]):
            batch = self.pending[model]
            for offset in range(0, len(batch), 500):
                self.db.execute(insert(model), batch[offset:offset + 500])
        self.pending.clear()

    def rows(self, model, rows: list[dict]) -> None:
        """Bounded batches, filtered BEFORE INSERT so immutable-row triggers never fire.

        Natural-key collisions deliberately fail instead of adopting real records.
        No ON CONFLICT UPDATE, even for demo rows modified by a human.
        """
        self.flush_pending()
        for offset in range(0, len(rows), 500):
            batch = rows[offset:offset + 500]
            present = set(self.db.scalars(select(model.id).where(
                model.id.in_([row["id"] for row in batch]),
            )))
            missing = [row for row in batch if row["id"] not in present]
            if missing:
                self.db.execute(insert(model), missing)
                self.added[model.__tablename__] += len(missing)

    def migrate_labels(self, model, row, values: dict) -> None:
        """Rename only legacy labels on seed-owned UUIDs; preserve human edits.

        Unique constraints reject collisions rather than adopting another record.
        Primary keys and foreign keys never change. Historical audit/snapshot
        records are deliberately excluded because they are immutable evidence.
        """
        changes = {}
        legacy_employee = model is Employee and has_legacy_label(row.emp_code)
        for field in ("code", "email", "username", "emp_code", "name", "full_name",
                      "note", "review_note", "reason", "resolution_note"):
            if field not in values:
                continue
            old = getattr(row, field)
            if old != values[field] and (has_legacy_label(old) or (field == "full_name" and legacy_employee)):
                changes[field] = values[field]
        if changes:
            self.label_updates[model].append({"id": row.id, **changes})
            for field, value in changes.items():
                set_committed_value(row, field, value)
            self.migrated[model.__tablename__] += 1

    def flush_label_updates(self) -> None:
        for model, records in self.label_updates.items():
            self.db.execute(update(model), records, execution_options={"synchronize_session": False})
        self.label_updates.clear()

    def migrate_legacy_records(self) -> None:
        """Clean descriptions even when existing plans/requests are skipped later."""
        scopes = [
            (EmploymentTerm, [(i, {"note": BUSINESS_NOTE}) for i in range(180)]),
            (CompensationTerm, [(i, {"note": BUSINESS_NOTE}) for i in range(180)]),
            (AnnualOperatingPlan, [(f"{m}/{year}", {"review_note": BUSINESS_NOTE})
                                   for m in range(35) for year in (2026, 2027)]),
            (MonthlyWorkforcePlan, [(f"{m}/{year}-{month:02d}-01", {"review_note": BUSINESS_NOTE})
                                    for m in range(35) for year in (2026, 2027) for month in range(1, 13)]),
            (LeaveRequest, [(i, {"reason": LEAVE_REASONS[i % len(LEAVE_REASONS)]}) for i in range(120)]),
            (Incident, [(i, {"resolution_note": INCIDENT_NOTES[i % len(INCIDENT_NOTES)]}) for i in range(35)]),
            (TransferProposal, [(i, {"reason": TRANSFER_REASONS[i % len(TRANSFER_REASONS)]}) for i in range(35)]),
            (PayrollPeriod, [(date(2026, month, 1), {"note": "Bảng lương theo kết quả chấm công đã đối soát."
                             if month < 12 else "Tạm tính lương tháng 12 theo các ca đã kết thúc."})
                            for month in range(1, 13)]),
        ]
        for model, records in scopes:
            for key, values in records:
                row = self.lookup(model, demo_id(model.__tablename__, key))
                # Requests historically used singular UUID kinds.
                if model in (LeaveRequest, Incident, TransferProposal):
                    kind = {LeaveRequest: "leave", Incident: "incident", TransferProposal: "transfer"}[model]
                    row = self.lookup(model, demo_id(kind, key))
                if row is not None:
                    self.migrate_labels(model, row, values)
        for i in range(180):
            row = self.lookup(OvertimeRegistration, demo_id("ot_registration", i))
            if row is not None:
                self.migrate_labels(OvertimeRegistration, row, {"review_note": overtime_note(row.status)})
        for month in range(1, 13):
            first = date(2026, month, 1)
            row = self.lookup(TimesheetPeriod, demo_id("timesheet_periods", first))
            if row is not None and has_legacy_label(row.note):
                if row.status == "LOCKED":
                    self.skipped.append(f"timesheet {first:%Y-%m}: original note retained by immutable-period guard")
                else:
                    self.migrate_labels(TimesheetPeriod, row, {"note": "Chấm công tháng đang đối soát."})
            history = self.lookup(TimesheetPeriodHistory, demo_id("timesheet_history", first))
            if history is not None:
                self.migrate_labels(TimesheetPeriodHistory, history, {
                    "note": "Hoàn tất đối soát và khóa bảng chấm công tháng.",
                })
        self.flush_label_updates()

    def entity(self, model, key: object, **values):
        pk = demo_id(model.__tablename__, key)
        existing = self.lookup(model, pk)
        if existing is not None:
            self.migrate_labels(model, existing, values)
            # Identity collisions or human edits must never be silently repurposed.
            for field in ("code", "email", "role", "emp_code", "user_id", "team_id"):
                if field in values and getattr(existing, field) != values[field]:
                    raise RuntimeError(f"Edited demo identity: {model.__tablename__}/{key}/{field}")
            if hasattr(existing, "is_active") and not existing.is_active:
                raise RuntimeError(f"Inactive demo identity: {model.__tablename__}/{key}")
            return existing
        # Materialize Python defaults for the returned object as well as INSERT.
        # These new objects are not ORM-attached: no implicit UPDATE can happen.
        for column in model.__table__.columns:
            if column.default is not None and column.key not in values and column.key != "id":
                default = column.default.arg
                values[column.key] = default(None) if callable(default) else default
        row = model(id=pk, **values)
        self.cache[model][pk] = row
        self.pending[model].append({"id": pk, **values})
        self.added[model.__tablename__] += 1
        return row

    def audit(self, kind: str, key: object, scope: AuditScope, entity_id: UUID) -> None:
        self.audits.append({
            "id": demo_id("audit", f"{kind}/{key}"),
            "actor_user_id": self.users[UserRole.MANAGER][0].id,
            "audit_scope": scope, "action": "FACTORY_DATA_LOADED",
            "entity_type": kind, "entity_id": entity_id,
            "after_state": {"source": SOURCE, "key": str(key)},
        })

    def masters(self) -> None:
        password_hash = None
        for role, count in ROLE_COUNTS.items():
            self.users[role] = []
            for number in range(1, count + 1):
                key = f"{role.value.lower()}.{number:03d}"
                pk = demo_id("users", key)
                if self.lookup(User, pk) is None and password_hash is None:
                    password_hash = hash_password(self.password)
                self.users[role].append(self.entity(
                    User, key, email=f"{ROLE_PREFIXES[role]}.{number:03d}@slotsync.vn",
                    username=f"{ROLE_PREFIXES[role]}.{number:03d}",
                    role=role, password_hash=password_hash, is_active=True,
                ))
        teams = [self.entity(
            Team, i, code=f"TO-{i + 1:02d}", name=f"Tổ Sản xuất {i + 1:02d}",
            lead_user_id=self.users[UserRole.TEAM_LEAD][i].id,
        ) for i in range(15)]
        for i in range(35):
            # Inactive modules are intentionally allowed on repeat runs.
            pk = demo_id("modules", i)
            module = self.lookup(Module, pk)
            if module is None:
                module = self.entity(
                    Module, i, code=f"MOD-{i + 1:02d}",
                    name=module_name(i), is_active=i < 33,
                    shift_lead_user_id=self.users[UserRole.SHIFT_LEAD][i // 9].id,
                )
            else:
                self.migrate_labels(Module, module, {"code": f"MOD-{i + 1:02d}", "name": module_name(i)})
            if module.code != f"MOD-{i + 1:02d}" or module.is_active != (i < 33):
                raise RuntimeError(f"Edited demo module {i + 1}; review it before adding dependent data")
            self.modules.append(module)
        caps = []
        for i, name in enumerate(POSITION_NAMES):
            position = self.entity(Position, i, code=f"VT-{i + 1:02d}", name=name)
            cap = self.entity(Capability, i, code=f"KN-{i + 1:02d}", name=name, type=CapabilityType.SKILL)
            self.positions.append(position)
            caps.append(cap)
            if self.lookup(PositionCapability, (position.id, cap.id)) is None:
                self.pending[PositionCapability].append({"position_id": position.id, "capability_id": cap.id})
                self.added[PositionCapability.__tablename__] += 1
        for i in range(180):
            emp = self.entity(
                Employee, i, emp_code=f"NV-{i + 1:03d}", full_name=employee_name(i),
                user_id=self.users[UserRole.EMPLOYEE][i].id,
                team_id=teams[i // 12].id, status=EmployeeStatus.ACTIVE,
                effective_from=midnight(START),
            )
            self.employees.append(emp)
            self.entity(EmployeeTeamHistory, i, employee_id=emp.id, team_id=emp.team_id,
                        valid_from=START, created_by=self.users[UserRole.HR][0].id)
            cap = caps[(i // 6) % 6]
            self.entity(EmployeeCapability, i, employee_id=emp.id, capability_id=cap.id,
                        valid_from=midnight(START), valid_to=midnight(date(2028, 1, 1)))
            membership_key = (emp.id, self.modules[i // 6].id, START)
            if self.lookup(EmployeeModule, membership_key) is None:
                self.pending[EmployeeModule].append({"employee_id": emp.id, "module_id": membership_key[1], "valid_from": START})
                self.added[EmployeeModule.__tablename__] += 1
            self.employment_terms[emp.id] = self.entity(EmploymentTerm, i, employee_id=emp.id, effective_from=START,
                        standard_daily_minutes=660, shift_break_minutes=60,
                        max_regular_shift_minutes=660, is_paid_break=False, dependents_count=i % 3,
                        note=BUSINESS_NOTE, created_by=self.users[UserRole.HR][0].id)
            salary = Decimal(12_000_000 + (i % 6) * 1_500_000)
            self.compensation_terms[emp.id] = self.entity(CompensationTerm, i, employee_id=emp.id, effective_from=START,
                        base_monthly_salary=salary, insurance_salary_base=salary,
                        meal_allowance=Decimal(730_000), transport_allowance=Decimal(500_000),
                        note=BUSINESS_NOTE, created_by=self.users[UserRole.HR][0].id)
        for i, hour in enumerate((6, 18)):
            self.templates.append(self.entity(
                ShiftTemplate, i, code=f"CA-{'NGAY' if i == 0 else 'DEM'}",
                name="Ca ngày" if i == 0 else "Ca đêm",
                shift_type=ShiftType.DAY if i == 0 else ShiftType.NIGHT,
                start_time=time(hour), duration_minutes=720, split_minutes=360,
            ))
        self.flush_label_updates()
        self.flush_pending()

    def plans(self) -> None:
        manager = self.users[UserRole.MANAGER][0].id
        plan_days, requirements = [], []
        for year in (2026, 2027):
            for m, module in enumerate(self.modules):
                annual_key = f"{m}/{year}"
                annual_id = demo_id("annual_operating_plans", annual_key)
                annual = self.lookup(AnnualOperatingPlan, annual_id)
                if annual is not None:
                    if annual.status != "ACTIVE":
                        self.skipped.append(f"annual plan {module.code}/{year}: {annual.status}")
                        continue
                else:
                    annual = self.entity(
                        AnnualOperatingPlan, annual_key, plan_year=year, module_id=module.id,
                        working_weekdays=list(range(1, 8)) if m < 30 else [],
                        status="ACTIVE", effective_from=date(year, 1, 1), effective_to=date(year, 12, 31),
                        published_by=manager, published_at=self.now, approved_by=manager,
                        approved_at=self.now, created_by=manager, review_note=BUSINESS_NOTE,
                    )
                    if m >= 30:
                        self.entity(AnnualPlanRule, annual_key, plan_id=annual.id,
                                    start_date=date(year, 1, 1), end_date=date(year, 12, 31),
                                    kind="FACTORY_OFF", is_working=False,
                                    note="Bảo trì dài hạn" if m < 33 else "Ngừng hoạt động")
                    else:
                        for t, template in enumerate(self.templates):
                            self.entity(AnnualStaffingRule, f"{annual_key}/{t}", plan_id=annual.id,
                                        start_date=date(year, 1, 1), end_date=date(year, 12, 31),
                                        shift_template_id=template.id, position_id=self.positions[m % 6].id,
                                        required_count=1)
                    self.audit("annual_plan", annual_key, AuditScope.SCHEDULING, annual.id)
                for month in range(1, 13):
                    first = date(year, month, 1)
                    last = date(year, month, monthrange(year, month)[1])
                    key = f"{m}/{first}"
                    pk = demo_id("monthly_workforce_plans", key)
                    existing = self.lookup(MonthlyWorkforcePlan, pk)
                    if existing is not None:
                        if existing.status == "ACTIVE" and existing.source_annual_revision == annual.revision:
                            self.months[m, first] = pk
                        else:
                            self.skipped.append(f"monthly plan {key}: edited or stale")
                        continue
                    plan = self.entity(
                        MonthlyWorkforcePlan, key, annual_plan_id=annual.id, month_start=first,
                        source_annual_revision=annual.revision, status="ACTIVE",
                        effective_from=first, effective_to=last, published_by=manager,
                        published_at=self.now, approved_by=manager, approved_at=self.now,
                        created_by=manager, review_note=BUSINESS_NOTE,
                    )
                    self.months[m, first] = plan.id
                    plan_days.extend([{
                        "id": demo_id("monthly_day", f"{m}/{day}"), "plan_id": plan.id,
                        "work_date": day, "is_working": m < 30,
                    } for day in days(first, last)])
                    if m < 30:
                        requirements.extend([{
                            "id": demo_id("monthly_requirement", f"{m}/{day}/{t}"),
                            "plan_id": plan.id, "work_date": day,
                            "shift_template_id": template.id, "position_id": self.positions[m % 6].id,
                            "required_count": 2 if (m >= 20 and DRAFT_WEEK <= day <= DRAFT_WEEK + timedelta(days=6)) else 1,
                            "is_manual": DRAFT_WEEK <= day <= DRAFT_WEEK + timedelta(days=6) and m >= 20,
                        } for day in days(first, last) for t, template in enumerate(self.templates)])
        self.rows(MonthlyPlanDay, plan_days)
        self.rows(MonthlyStaffingRequirement, requirements)

    def week(self, week: date, *, draft: bool = False) -> None:
        # There can be only one published version per week. Reuse that parent
        # for demo assignments without changing existing assignments or metadata.
        self.db.execute(text("SELECT pg_advisory_xact_lock(59601, :day)"), {"day": week.toordinal()})
        existing = self.db.scalar(select(ScheduleVersion).where(
            ScheduleVersion.week_start == week,
            ScheduleVersion.status == (ScheduleStatus.DRAFT if draft else ScheduleStatus.PUBLISHED),
        ).order_by(ScheduleVersion.version_no.desc()).limit(1))
        if draft and existing is not None and existing.id != demo_id("schedule_versions", week):
            # A demo shortage draft must not acquire a human-owned draft parent.
            existing = None
        module_ids = [module.id for module in self.modules]
        demo_shifts = select(ShiftInstance.id).where(
            ShiftInstance.week_start == week, ShiftInstance.module_id.in_(module_ids),
        )
        has_shifts = self.db.scalar(demo_shifts.limit(1)) is not None
        has_plans = self.db.scalar(select(WorkPlan.id).where(
            WorkPlan.week_start == week,
            WorkPlan.employee_id.in_([emp.id for emp in self.employees]),
        ).limit(1)) is not None
        if has_shifts or has_plans:
            if existing is not None:
                self.week_versions[week] = existing.id
            self.skipped.append(f"week {week}: existing demo shifts/work plans preserved")
            return
        last = week + timedelta(days=6) if draft else min(week + timedelta(days=6), END)
        work_days = list(days(max(week, START), last))
        if any((m, day.replace(day=1)) not in self.months for m in range(30) for day in work_days):
            self.skipped.append(f"week {week}: source plan missing or edited")
            return
        shifts, demands, work_plans, assignments = [], [], [], []
        version_id = existing.id if existing is not None else demo_id("schedule_versions", week)
        self.week_versions[week] = version_id
        for day in work_days:
            for m in range(30):
                for t, template in enumerate(self.templates):
                    shift_id = demo_id("shift", f"{m}/{day}/{t}")
                    start = datetime.combine(day, template.start_time, tzinfo=VN_TZ)
                    end = start + timedelta(hours=12)
                    emp = self.employees[employee_index(m, day, t)]
                    position = self.positions[m % 6]
                    shifts.append({"id": shift_id, "module_id": self.modules[m].id,
                                   "monthly_plan_id": self.months[m, day.replace(day=1)],
                                   "template_id": template.id, "week_start": week, "start_at": start, "end_at": end})
                    demands.append({"id": demo_id("demand", shift_id), "shift_id": shift_id,
                                    "module_id": self.modules[m].id, "position_id": position.id,
                                    "required_count": 2 if draft and m >= 20 else 1})
                    work_plans.append({"id": demo_id("work_plan", shift_id), "employee_id": emp.id,
                                       "shift_id": shift_id, "week_start": week, "start_at": start,
                                       "end_at": end, "source": WorkPlanSource.HR_MANUAL,
                                       "created_by": self.users[UserRole.HR][0].id})
                    for segment in (1, 2):
                        assignments.append({
                            "id": demo_id("assignment", f"{shift_id}/{segment}"),
                            "version_id": version_id, "employee_id": emp.id, "shift_id": shift_id,
                            "module_id": self.modules[m].id, "position_id": position.id,
                            "slot_no": 1, "segment_no": segment, "home_team_id": emp.team_id,
                            "assigned_team_id": emp.team_id,
                            "start_at": start + timedelta(hours=6 * (segment - 1)),
                            "end_at": start + timedelta(hours=6 * segment), "overtime_minutes": 0,
                        })
        self.rows(ShiftInstance, shifts)
        self.rows(StaffingDemand, demands)
        self.rows(WorkPlan, work_plans)
        snapshot, rule, fingerprint = ScheduleViewModel(self.db).build_snapshot(week)
        # Validate just the new modules; baseline demands have their own assignments.
        shift_ids = {row["id"] for row in shifts}
        snapshot = replace(snapshot,
                           shifts=tuple(s for s in snapshot.shifts if s.id in shift_ids),
                           demands=tuple(d for d in snapshot.demands if d.shift_id in shift_ids))
        specs = [AssignmentSpec(**{field.name: row[field.name] for field in fields(AssignmentSpec)
                                  if field.name in row}) for row in assignments]
        report = RuleValidator().validate(snapshot, specs)
        if report.violations or (not draft and not report.is_valid):
            raise RuntimeError(f"Week {week} failed RuleValidator: {report.violations[:5]}; shortages={len(report.shortages)}")
        manager = self.users[UserRole.MANAGER][0].id
        batch_id = demo_id("publication_batches", week)
        if not draft and existing is None:
            self.rows(PublicationBatch, [{"id": batch_id, "published_by": manager,
                                        "published_at": self.now,
                                        "validation_summary": {"source": SOURCE, "valid": True, "shortages": 0}}])
        version_no = 1 + (self.db.scalar(select(func.max(ScheduleVersion.version_no)).where(
            ScheduleVersion.week_start == week,
        )) or 0)
        self.rows(ScheduleVersion, [] if existing is not None else [{
            "id": version_id, "week_start": week, "version_no": version_no,
            "rule_version_id": rule.id, "data_fingerprint": fingerprint,
            "status": ScheduleStatus.DRAFT if draft else ScheduleStatus.PUBLISHED,
            "readiness": ScheduleReadiness.INVALID if draft else ScheduleReadiness.READY,
            "created_by": manager, "published_by": None if draft else manager,
            "published_at": None if draft else self.now,
            "publication_batch_id": None if draft else batch_id,
        }])
        self.rows(Assignment, assignments)
        self.rows(ScheduleShortage, [{"id": demo_id("shortage", f"{version_id}/{i}"),
                                    "version_id": version_id, **asdict(shortage)}
                                   for i, shortage in enumerate(report.shortages)])
        self.audit("schedule", week, AuditScope.SCHEDULING, version_id)

    def requests(self) -> None:
        manager = self.users[UserRole.MANAGER][0].id
        # A leave INSERT invalidates ALL overlapping drafts via a DB trigger,
        # even when the employee is demo-only. Choose days outside such scopes.
        blocked = set(self.db.scalars(select(ScheduleVersion.week_start).where(
            ScheduleVersion.status.in_((ScheduleStatus.DRAFT, ScheduleStatus.REVIEW)),
        )))
        candidates = [day for day in days(START, date(2026, 12, 31)) if monday(day) not in blocked]
        if not candidates:
            self.skipped.append("120 leaves: every 2026 week has an existing draft")
        else:
            leaves = []
            for i in range(120):
                emp = self.employees[i]
                # An off-duty date guarantees approved leave never overlaps a
                # published assignment (including the previous night's shift).
                day = next((d for d in candidates[i % len(candidates):] + candidates[:i % len(candidates)]
                            if (d - START).days % 3 == ((i % 6) // 2 + 1) % 3), None)
                # Use noon on the rest day: previous night finished at 06:00.
                if day is None:
                    self.skipped.append(f"leave {i}: no safe off-duty date")
                    continue
                start = midnight(day) + timedelta(hours=8)
                status = (LeaveStatus.APPROVED, LeaveStatus.REJECTED, LeaveStatus.PENDING, LeaveStatus.CANCELLED)[i % 4]
                reviewed = status in (LeaveStatus.APPROVED, LeaveStatus.REJECTED)
                leaves.append({"id": demo_id("leave", i), "employee_id": emp.id,
                               "leave_type": LeaveType.EMERGENCY if i % 5 == 0 else LeaveType.PLANNED,
                               "start_at": start, "end_at": start + timedelta(hours=8),
                               "status": status, "reason": LEAVE_REASONS[i % len(LEAVE_REASONS)],
                               "reviewer_id": manager if reviewed else None,
                               "reviewed_at": self.now if reviewed else None})
            self.rows(LeaveRequest, leaves)
        shifts = list(self.db.scalars(select(ShiftInstance).where(
            ShiftInstance.id.in_(select(Assignment.shift_id).join(
                ScheduleVersion, Assignment.version_id == ScheduleVersion.id,
            ).where(Assignment.module_id.in_([module.id for module in self.modules]),
                    ScheduleVersion.status == ScheduleStatus.PUBLISHED)),
        ).order_by(ShiftInstance.start_at, ShiftInstance.id)))
        shifts = [s for s in shifts if s.id == demo_id("shift", f"{self.module_number(s.module_id)}/{s.start_at.astimezone(VN_TZ).date()}/{0 if s.template_id == self.templates[0].id else 1}")
                  and s.week_start not in blocked and s.end_at <= self.now]
        if not shifts:
            self.skipped.append("OT/incidents/transfers: no completed demo shifts")
            return
        registrations, incidents, transfers = [], [], []
        if len(shifts) < 180:
            self.skipped.append(f"only {len(shifts)} completed shifts available for 180 OT registrations")
        for i in range(min(180, len(shifts))):
            shift = shifts[i * len(shifts) // min(180, len(shifts))]
            day = shift.start_at.astimezone(VN_TZ).date()
            m = self.module_number(shift.module_id)
            t = 0 if shift.template_id == self.templates[0].id else 1
            # Volunteer is a different, rested pair; this is registration only,
            # never a fabricated accepted OT assignment or payroll OT payment.
            emp = self.employees[m * 6 + (((day - START).days + 1) % 3) * 2 + t]
            status = ("APPROVED", "REJECTED", "PENDING", "CANCELLED")[i % 4]
            reviewed = status in ("APPROVED", "REJECTED")
            registrations.append({"id": demo_id("ot_registration", i), "employee_id": emp.id,
                                  "shift_id": shift.id, "position_id": self.positions[m % 6].id,
                                  "segment_no": 1, "week_start": shift.week_start,
                                  "start_at": shift.start_at, "end_at": shift.start_at + timedelta(hours=6),
                                  "status": status, "reviewed_by": manager if reviewed else None,
                                  "reviewed_at": self.now if reviewed else None, "review_note": overtime_note(status)})
            if i >= 35:
                continue
            assigned = self.employees[employee_index(m, day, t)]
            # Open cases are operational records; no false claim of a resolved
            # incident or approved transfer without actually revising the schedule.
            incidents.append({"id": demo_id("incident", i), "employee_id": assigned.id,
                              "shift_id": shift.id, "reported_by": self.users[UserRole.SHIFT_LEAD][m // 9].id,
                              "unavailable_from": shift.start_at + timedelta(hours=10),
                              "status": IncidentStatus.OPEN,
                              "resolution_note": INCIDENT_NOTES[i % len(INCIDENT_NOTES)]})
            team = self.lookup(Team, emp.team_id)
            transfers.append({"id": demo_id("transfer", i), "team_id": emp.team_id,
                              "proposer_id": team.lead_user_id, "employee_id": emp.id,
                              "target_shift_id": shift.id, "position_id": self.positions[m % 6].id,
                              "segment_no": 2, "status": ProposalStatus.PENDING,
                              "reason": TRANSFER_REASONS[i % len(TRANSFER_REASONS)]})
        self.rows(OvertimeRegistration, registrations)
        self.rows(Incident, incidents)
        self.rows(TransferProposal, transfers)

    def module_number(self, pk: UUID) -> int:
        return next(i for i, module in enumerate(self.modules) if module.id == pk)

    def attendance_and_payroll(self) -> None:
        hr = self.users[UserRole.HR][0].id
        manager = self.users[UserRole.MANAGER][0].id
        policy = self.entity(PayrollPolicy, "policy", code="LUONG-2026",
                             name="Chính sách tiền lương nhà máy năm 2026",
                             effective_from=START, effective_to=date(2026, 12, 31),
                             tax_brackets=list(PolicySpec.tax_brackets), created_by=hr)
        owned_weeks = set(self.week_versions.values())
        assignments = list(self.db.scalars(select(Assignment).join(
            ScheduleVersion, ScheduleVersion.id == Assignment.version_id,
        ).where(Assignment.version_id.in_(owned_weeks),
                Assignment.employee_id.in_([emp.id for emp in self.employees]),
                Assignment.module_id.in_([module.id for module in self.modules]),
                ScheduleVersion.status == ScheduleStatus.PUBLISHED)
            .order_by(Assignment.start_at)))
        grouped: dict[tuple, list[Assignment]] = defaultdict(list)
        for assignment in assignments:
            grouped[assignment.employee_id, assignment.shift_id].append(assignment)
        for month in range(1, 13):
            first = date(2026, month, 1)
            last = date(2026, month, monthrange(2026, month)[1])
            period_end = midnight(last + timedelta(days=1))
            if midnight(first) >= self.now:
                continue
            period = self.db.scalar(select(TimesheetPeriod).where(TimesheetPeriod.period_month == first))
            payroll_period = self.db.scalar(select(PayrollPeriod).where(PayrollPeriod.period_month == first))
            employee_ids = {emp.id for emp in self.employees}
            preserved = set(self.db.scalars(select(TimesheetLine.employee_id).join(
                TimesheetPeriod, TimesheetLine.period_id == TimesheetPeriod.id,
            ).where(TimesheetPeriod.period_month == first, TimesheetLine.employee_id.in_(employee_ids))))
            preserved.update(self.db.scalars(select(Payslip.employee_id).join(
                PayrollPeriod, Payslip.payroll_period_id == PayrollPeriod.id,
            ).where(PayrollPeriod.period_month == first, Payslip.employee_id.in_(employee_ids))))
            preserved.update(self.db.scalars(select(AttendanceEvent.employee_id).where(
                AttendanceEvent.employee_id.in_(employee_ids),
                AttendanceEvent.occurred_at >= midnight(first) - timedelta(hours=12),
                AttendanceEvent.occurred_at < period_end + timedelta(hours=12),
                (AttendanceEvent.external_event_id.is_(None)
                 | (~AttendanceEvent.external_event_id.startswith(f"{PREFIX}:")
                    & ~AttendanceEvent.external_event_id.startswith(f"{SOURCE}:"))),
            )))
            if preserved:
                self.skipped.append(f"attendance/payroll {first:%Y-%m}: {len(preserved)} existing demo employees preserved")
            missing_employees = [emp for emp in self.employees if emp.id not in preserved]
            if not missing_employees:
                continue
            if period is not None and period.status in ("LOCKED", "APPROVED"):
                self.skipped.append(f"attendance/payroll {first:%Y-%m}: {len(missing_employees)} missing demo employees; period {period.status}")
                continue
            # A source month must be complete before we lock historical payroll.
            expected_weeks = {self.week_versions.get(monday(day)) for day in days(first, last)}
            published = set(self.db.scalars(select(ScheduleVersion.id).where(
                ScheduleVersion.id.in_(expected_weeks), ScheduleVersion.status == ScheduleStatus.PUBLISHED,
            )))
            if published != expected_weeks or (month < 12 and self.now < period_end):
                self.skipped.append(f"attendance/payroll {first:%Y-%m}: incomplete demo schedule/month")
                continue
            period = period or self.entity(TimesheetPeriod, first, period_month=first, status="OPEN", created_by=hr,
                                 note="Tạm tính tháng 12 theo các ca đã kết thúc." if month == 12 else "Chấm công tháng đã đối soát.")
            totals: dict[UUID, Counter] = defaultdict(Counter)
            standard_minutes: Counter = Counter()
            events, entries = [], []
            for (employee_id, shift_id), segments in grouped.items():
                if employee_id in preserved:
                    continue
                start = min(a.start_at for a in segments).astimezone(VN_TZ)
                end = max(a.end_at for a in segments).astimezone(VN_TZ)
                if start >= period_end or end <= midnight(first):
                    continue
                rec = reconcile_shift_attendance(
                    scheduled_start=start, scheduled_end=end, check_in=start, check_out=end,
                    term=EmploymentTermRule(standard_daily_minutes=660), holidays=set(),
                    period_start=midnight(first), period_end=period_end,
                )
                standard_minutes[employee_id] += rec.regular_minutes
                if end > self.now:
                    continue
                event_ids = [demo_id("punch", f"{employee_id}/{shift_id}/{event_type}")
                             for event_type in ("CHECK_IN", "CHECK_OUT")]
                for event_id, event_type, at in zip(event_ids, ("CHECK_IN", "CHECK_OUT"), (start, end), strict=True):
                    events.append({"id": event_id, "employee_id": employee_id, "shift_id": shift_id,
                                   "module_id": segments[0].module_id, "event_type": event_type,
                                   "occurred_at": at, "source": "DEMO_SEED",
                                   "external_event_id": f"{SOURCE}:{event_id}", "created_by": hr,
                                   "note": "Dữ liệu chấm công nạp từ kế hoạch ca; chưa xác minh bằng thiết bị tại nhà máy.",
                                   "raw_payload": {"source": SOURCE}})
                entries.append({"id": demo_id("attendance_entry", f"{first}/{employee_id}/{shift_id}"),
                                "period_id": period.id, "employee_id": employee_id,
                                "work_date": max(first, start.date()), "shift_id": shift_id,
                                "assignment_id": segments[0].id,
                                "check_in_event_id": event_ids[0], "check_out_event_id": event_ids[1],
                                "check_in_at": start, "check_out_at": end,
                                "scheduled_start_at": start, "scheduled_end_at": end,
                                "confirmed_by_lead_id": self.modules[self.module_number(segments[0].module_id)].shift_lead_user_id,
                                "confirmed_by_lead_role": "SHIFT_LEAD", "confirmed_by_lead_at": self.now,
                                "confirmed_by_manager_id": manager, "confirmed_by_manager_at": self.now,
                                **asdict(rec)})
                totals[employee_id].update({field: getattr(rec, field) for field in MINUTE_FIELDS})
            self.rows(AttendanceEvent, events)
            self.rows(AttendanceEntry, entries)
            lines = []
            for emp in missing_employees:
                total = totals[emp.id]
                # Calendar standard comes from the full month's planned shifts,
                # so December pay is prorated against a full-month denominator.
                standard = standard_minutes[emp.id]
                if not standard:
                    raise RuntimeError(f"No planned monthly minutes for {emp.emp_code}/{first}")
                lines.append({"id": demo_id("timesheet_line", f"{first}/{emp.id}"),
                              "period_id": period.id, "employee_id": emp.id,
                              "standard_minutes": standard,
                              **{field: total[field] for field in MINUTE_FIELDS if field not in ("late_minutes", "early_leave_minutes")},
                              "snapshot_meta": {"source": SOURCE, "as_of": self.now.isoformat(),
                                                "provisional": month == 12}})
            self.rows(TimesheetLine, lines)
            # Lock the shared snapshot only after inserting missing employees.
            previous_status = period.status
            self.db.execute(update(TimesheetPeriod).where(
                TimesheetPeriod.id == period.id, TimesheetPeriod.status.in_(("OPEN", "REVIEW")),
            ).values(status="LOCKED", submitted_by=hr, submitted_at=self.now,
                     approved_by=manager, approved_at=self.now,
                     locked_by=hr, locked_at=self.now))
            self.rows(TimesheetPeriodHistory, [{
                "id": demo_id("timesheet_history", first), "period_id": period.id,
                "action": "FACTORY_DATA_LOADED", "from_status": previous_status, "to_status": "LOCKED",
                "actor_user_id": hr, "note": "Hoàn tất đối soát và khóa bảng chấm công tháng.",
            }])
            self.payroll(first, period.id, policy, lines, period=payroll_period)

    def payroll(self, month: date, timesheet_id: UUID, policy: PayrollPolicy, lines: list[dict],
                *, period: PayrollPeriod | None = None) -> None:
        hr = self.users[UserRole.HR][0].id
        status = "FINALIZED" if month.month < 12 else "DRAFT"
        period = period or self.entity(PayrollPeriod, month, period_month=month, timesheet_period_id=timesheet_id,
                             policy_id=policy.id, status=status, created_by=hr,
                             finalized_by=hr if status == "FINALIZED" else None,
                             finalized_at=self.now if status == "FINALIZED" else None,
                             note="Tạm tính lương tháng 12 theo các ca đã kết thúc." if month.month == 12 else "Bảng lương theo kết quả chấm công đã đối soát.")
        policy_values = {field.name: getattr(policy, field.name) for field in fields(PolicySpec)}
        policy_values["tax_brackets"] = tuple(policy.tax_brackets)
        spec = PolicySpec(**policy_values)
        run_id = demo_id("payroll_run", month)
        run_no = 1 + (self.db.scalar(select(func.max(PayrollRun.run_no)).where(
            PayrollRun.payroll_period_id == period.id,
        )) or 0)
        slips, details = [], []
        gross = net = insurance = Decimal(0)
        for line in lines:
            emp_id = line["employee_id"]
            comp = self.compensation_terms[emp_id]
            term = self.employment_terms[emp_id]
            n_days = monthrange(month.year, month.month)[1]
            inputs = {field.name: line.get(field.name, 0) for field in fields(TimesheetInput)}
            for name in ("dependents_count", "tax_residency", "social_insurance_eligible",
                         "health_insurance_eligible", "unemployment_insurance_eligible"):
                inputs[name] = getattr(term, name)
            calc = calculate_payslip(
                timesheet=TimesheetInput(**inputs),
                comp_slices=[CompensationSlice(active_days=n_days, total_month_days=n_days,
                                              **{field.name: getattr(comp, field.name) for field in fields(CompensationSlice)
                                                 if field.name not in ("active_days", "total_month_days")})],
                policy=spec,
            )
            slip_id = demo_id("payslip", f"{month}/{emp_id}")
            amounts = asdict(calc)
            amounts.pop("lines")
            slips.append({"id": slip_id, "payroll_run_id": run_id, "payroll_period_id": period.id,
                          "employee_id": emp_id, "status": status, **amounts,
                          "calculation_snapshot": {"source": SOURCE, "timesheet_id": str(timesheet_id),
                                                   "policy_code": policy.code,
                                                   "as_of": self.now.isoformat(),
                                                   "standard_minutes": line["standard_minutes"],
                                                   "regular_minutes": line["regular_minutes"]}})
            for item in calc.lines:
                details.append({"id": demo_id("payslip_detail", f"{slip_id}/{item.line_order}"),
                                "payslip_id": slip_id, **asdict(item)})
            gross += calc.gross_income
            net += calc.net_pay
            insurance += calc.employer_insurance_total
        self.rows(PayrollRun, [{"id": run_id, "payroll_period_id": period.id, "run_no": run_no,
                               "run_kind": "REGULAR", "status": status, "created_by": hr,
                               "approved_by": hr if status == "FINALIZED" else None,
                               "approved_at": self.now if status == "FINALIZED" else None,
                               "total_gross": gross, "total_net": net, "total_employer_insurance": insurance,
                               "input_snapshot": {"source": SOURCE, "policy_code": policy.code,
                                                  "timesheet_period_id": str(timesheet_id),
                                                  "provisional": month.month == 12}}])
        self.rows(Payslip, slips)
        self.rows(PayslipLine, details)
        self.audit("payroll", month, AuditScope.PAYROLL, period.id)

    def run(self) -> None:
        # Same advisory locks as baseline scheduling plus table locks prevent an
        # API request racing our existence checks, and block trigger side effects
        # from touching drafts inserted concurrently during the seed.
        self.db.execute(text("SET LOCAL lock_timeout = '15s'"))
        self.db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": PREFIX})
        self.db.execute(text("LOCK TABLE slotsync.schedule_versions, slotsync.shift_instances, "
                             "slotsync.timesheet_periods, slotsync.payroll_periods "
                             "IN SHARE ROW EXCLUSIVE MODE"))
        print("Checking demo identities, skills and employment terms...", flush=True)
        self.migrate_legacy_records()
        self.masters()
        if self.db.scalar(select(RuleVersion.id).where(RuleVersion.is_active.is_(True)).limit(1)) is None:
            if self.db.scalar(select(RuleVersion.id).limit(1)) is not None:
                raise RuntimeError("Rule versions exist but none is active; choose an active rule in the app first")
            self.entity(RuleVersion, "rules", version_no=1, effective_from=midnight(START),
                        created_by=self.users[UserRole.ADMIN][0].id)
        print("Checking 2026/2027 annual and monthly plans...", flush=True)
        self.plans()
        week = monday(START)
        while week <= monday(date(2026, 12, 31)):
            self.week(week)
            print(f"Checked week {week}", flush=True)
            week += timedelta(days=7)
        # Requests precede our shortage draft so their triggers cannot change
        # existing drafts; the method excludes any pre-existing draft scopes.
        print("Checking leave, OT, incidents and transfer proposals...", flush=True)
        self.requests()
        self.week(DRAFT_WEEK, draft=True)
        print("Checking attendance and payroll...", flush=True)
        self.attendance_and_payroll()
        self.flush_label_updates()
        self.rows(AuditLog, self.audits)


def main(*, dry_run: bool = False) -> None:
    password = os.environ.get("SLOTSYNC_DEMO_PASSWORD", "SlotSync@2027")
    with maintenance_session_factory()() as db:
        loader = DemoLoader(db, password)
        try:
            loader.run()
            if dry_run:
                db.rollback()
            else:
                db.commit()
        except Exception:
            db.rollback()
            raise
        print("DRY RUN — rolled back" if dry_run else "Factory data committed")
        for table, count in sorted(loader.added.items()):
            print(f"  {table}: +{count}")
        for table, count in sorted(loader.migrated.items()):
            print(f"  {table}: {count} legacy labels migrated")
        for reason in loader.skipped:
            print(f"  PRESERVED/SKIPPED: {reason}")
        print("Accounts: nv/ql/ca/to/ns/qt.<001...>@slotsync.vn; username matches the email local part.")
        print("Password: SLOTSYNC_DEMO_PASSWORD, or the baseline default SlotSync@2027; existing passwords preserved.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true", help="Validate all writes, then roll back")
    args = parser.parse_args()
    main(dry_run=args.dry_run)

from datetime import date, datetime, time, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import VN_TZ, now_utc, rotation_team_code, to_vn
from app.models.enums import (
    AuditScope,
    EmployeeStatus,
    OTLedgerSource,
    OTLedgerStatus,
    UserRole,
    WorkPlanSource,
)
from app.models.hr import Employee, EmployeeCapability, EmployeeTeamHistory, Position, Team
from app.models.identity import User
from app.models.operations import AuditLog, OvertimeLedger
from app.models.shifts import WorkPlan
from app.repositories.hr_repo import HRRepository
from app.repositories.ops_repo import OperationsRepository
from app.repositories.schedule_repo import ScheduleRepository
from app.repositories.shift_repo import ShiftRepository
from app.schemas.hr import (
    EmployeeCapabilityCreate,
    EmployeeCapabilityUpdate,
    EmployeeCreate,
    EmployeeUpdate,
    InitialOTBalanceCreate,
    PositionOut,
    WorkPlanGenerateRequest,
    WorkPlanUpdate,
)


class HRViewModel:
    def __init__(self, db: Session) -> None:
        self.db = db
        self.hr_repo = HRRepository(db)
        self.shift_repo = ShiftRepository(db)
        self.sched_repo = ScheduleRepository(db)
        self.ops_repo = OperationsRepository(db)

    def list_teams(self, actor: User) -> list[Team]:
        if actor.role == UserRole.TEAM_LEAD:
            return self.hr_repo.get_teams_by_lead(actor.id)
        return self.hr_repo.list_teams()

    def list_positions(self) -> list[PositionOut]:
        positions: list[Position] = self.hr_repo.list_positions()
        return [
            PositionOut(
                id=p.id,
                code=p.code,
                name=p.name,
                is_active=p.is_active,
                required_capability_ids=[
                    rc.capability_id for rc in p.required_capabilities if rc.is_required
                ],
            )
            for p in positions
        ]

    def list_employees(
        self,
        actor: User,
        status: EmployeeStatus | None = None,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[Employee]:
        if actor.role == UserRole.TEAM_LEAD:
            teams = self.hr_repo.get_teams_by_lead(actor.id)
            return self.hr_repo.list_employees(
                team_ids=[t.id for t in teams], status=status, limit=limit, offset=offset
            )
        if actor.role == UserRole.EMPLOYEE:
            emp = self.hr_repo.get_employee_by_user(actor.id, include_capabilities=True)
            if emp is None or offset > 0:
                return []
            return [emp]
        return self.hr_repo.list_employees(status=status, limit=limit, offset=offset)

    def create_employee(self, actor: User, payload: EmployeeCreate, meta: RequestMeta) -> Employee:
        emp = Employee(
            emp_code=payload.emp_code.strip().upper(),
            full_name=payload.full_name.strip(),
            team_id=payload.team_id,
            user_id=payload.user_id,
            status=payload.status,
            effective_from=payload.effective_from or now_utc(),
            effective_to=payload.effective_to,
        )
        try:
            self.hr_repo.add_employee(emp)
        except IntegrityError as exc:
            self.db.rollback()
            raise ConflictError("Mã nhân viên hoặc tài khoản liên kết đã tồn tại.") from exc

        self.db.add(
            EmployeeTeamHistory(
                employee_id=emp.id,
                team_id=emp.team_id,
                valid_from=to_vn(emp.effective_from).date(),
                valid_to=to_vn(emp.effective_to).date() if emp.effective_to else None,
                created_by=actor.id,
            )
        )

        self.sched_repo.mark_drafts_stale()
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.HR_MASTER,
                action="EMPLOYEE_CREATED",
                entity_type="employee",
                entity_id=emp.id,
                after_state={"emp_code": emp.emp_code, "team_id": str(emp.team_id)},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return self.hr_repo.get_employee(emp.id) or emp

    def update_employee(
        self,
        actor: User,
        employee_id: UUID,
        payload: EmployeeUpdate,
        meta: RequestMeta,
    ) -> Employee:
        emp = self.hr_repo.get_employee(employee_id)
        if emp is None:
            raise NotFoundError("Không tìm thấy hồ sơ nhân viên.")
        before = {"full_name": emp.full_name, "team_id": str(emp.team_id), "status": emp.status.value}
        if payload.full_name is not None:
            emp.full_name = payload.full_name.strip()
        if payload.team_id is not None and payload.team_id != emp.team_id:
            today_vn = to_vn(now_utc()).date()
            open_history = self.db.scalar(
                select(EmployeeTeamHistory)
                .where(EmployeeTeamHistory.employee_id == emp.id, EmployeeTeamHistory.valid_to.is_(None))
                .order_by(EmployeeTeamHistory.valid_from.desc())
                .limit(1)
            )
            if open_history is not None:
                if open_history.valid_from >= today_vn:
                    open_history.team_id = payload.team_id
                else:
                    open_history.valid_to = today_vn - timedelta(days=1)
                    self.db.add(
                        EmployeeTeamHistory(
                            employee_id=emp.id,
                            team_id=payload.team_id,
                            valid_from=today_vn,
                            valid_to=to_vn(emp.effective_to).date() if emp.effective_to else None,
                            created_by=actor.id,
                        )
                    )
            else:
                self.db.add(
                    EmployeeTeamHistory(
                        employee_id=emp.id,
                        team_id=payload.team_id,
                        valid_from=today_vn,
                        valid_to=to_vn(emp.effective_to).date() if emp.effective_to else None,
                        created_by=actor.id,
                    )
                )
            emp.team_id = payload.team_id
        if payload.user_id is not None:
            emp.user_id = payload.user_id
        if payload.status is not None:
            emp.status = payload.status
        if payload.effective_to is not None:
            emp.effective_to = payload.effective_to

        self.sched_repo.mark_drafts_stale()
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.HR_MASTER,
                action="EMPLOYEE_PROFILE_UPDATED",
                entity_type="employee",
                entity_id=emp.id,
                before_state=before,
                after_state={"full_name": emp.full_name, "team_id": str(emp.team_id), "status": emp.status.value},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return emp

    def add_employee_capability(
        self,
        actor: User,
        employee_id: UUID,
        payload: EmployeeCapabilityCreate,
        meta: RequestMeta,
    ) -> EmployeeCapability:
        emp = self.hr_repo.get_employee(employee_id)
        if emp is None:
            raise NotFoundError("Không tìm thấy nhân viên.")
        emp_cap = EmployeeCapability(
            employee_id=employee_id,
            capability_id=payload.capability_id,
            valid_from=payload.valid_from,
            valid_to=payload.valid_to,
            note=payload.note,
        )
        try:
            self.hr_repo.add_employee_capability(emp_cap)
        except IntegrityError as exc:
            self.db.rollback()
            raise ConflictError("Khoảng hiệu lực kỹ năng/chứng nhận bị chồng lấn.") from exc

        self.sched_repo.mark_drafts_stale()
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.HR_MASTER,
                action="QUALIFICATION_UPDATED",
                entity_type="employee_capability",
                entity_id=emp_cap.id,
                after_state={
                    "employee_id": str(employee_id),
                    "capability_id": str(payload.capability_id),
                    "valid_from": payload.valid_from.isoformat(),
                    "valid_to": payload.valid_to.isoformat() if payload.valid_to else None,
                },
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return emp_cap

    def update_employee_capability(
        self,
        actor: User,
        cap_id: UUID,
        payload: EmployeeCapabilityUpdate,
        meta: RequestMeta,
    ) -> EmployeeCapability:
        emp_cap = self.hr_repo.get_employee_capability(cap_id)
        if emp_cap is None:
            raise NotFoundError("Không tìm thấy bản ghi kỹ năng/chứng nhận.")
        if payload.valid_from is not None:
            emp_cap.valid_from = payload.valid_from
        if payload.valid_to is not None:
            emp_cap.valid_to = payload.valid_to
        if payload.note is not None:
            emp_cap.note = payload.note

        self.sched_repo.mark_drafts_stale()
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.HR_MASTER,
                action="QUALIFICATION_UPDATED",
                entity_type="employee_capability",
                entity_id=emp_cap.id,
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        try:
            self.db.commit()
        except IntegrityError as exc:
            self.db.rollback()
            raise ConflictError("Khoảng hiệu lực cập nhật không hợp lệ hoặc bị chồng lấn.") from exc
        return emp_cap

    def replace_employee_capabilities(
        self,
        actor: User,
        employee_id: UUID,
        items: list[EmployeeCapabilityCreate],
        meta: RequestMeta,
    ) -> list[EmployeeCapability]:
        emp = self.hr_repo.get_employee(employee_id)
        if emp is None:
            raise NotFoundError("Không tìm thấy nhân viên.")
        emp.capabilities.clear()
        self.db.flush()
        created: list[EmployeeCapability] = []
        for item in items:
            ec = EmployeeCapability(
                employee_id=employee_id,
                capability_id=item.capability_id,
                valid_from=item.valid_from,
                valid_to=item.valid_to,
                note=item.note,
            )
            self.hr_repo.add_employee_capability(ec)
            created.append(ec)
        self.sched_repo.mark_drafts_stale()
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.HR_MASTER,
                action="QUALIFICATION_UPDATED",
                entity_type="employee",
                entity_id=employee_id,
                after_state={"capability_count": len(created)},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        try:
            self.db.commit()
        except IntegrityError as exc:
            self.db.rollback()
            raise ConflictError("Khoảng hiệu lực kỹ năng/chứng nhận bị chồng lấn hoặc không hợp lệ.") from exc
        return created

    def list_work_plans(self, actor: User, week_start: date | None = None) -> list[WorkPlan]:
        if actor.role == UserRole.EMPLOYEE:
            emp = self.hr_repo.get_employee_by_user(actor.id)
            if emp is None:
                return []
            return self.hr_repo.list_work_plans(week_start=week_start, employee_id=emp.id)
        if actor.role == UserRole.TEAM_LEAD:
            teams = self.hr_repo.get_teams_by_lead(actor.id)
            return self.hr_repo.list_work_plans(
                week_start=week_start,
                team_ids=[t.id for t in teams],
            )
        return self.hr_repo.list_work_plans(week_start=week_start)

    def generate_work_plans_from_cycle(
        self,
        actor: User,
        payload: WorkPlanGenerateRequest,
        meta: RequestMeta,
    ) -> list[WorkPlan]:
        if payload.week_start.weekday() != 0:
            raise BusinessRuleError("BR01", "week_start bắt buộc phải là ngày Thứ Hai.")

        rot = self.hr_repo.get_rotation_config(payload.rotation_code)
        if rot is None:
            raise NotFoundError(f"Không tìm thấy cấu hình chu kỳ {payload.rotation_code}.")

        if payload.overwrite:
            self.hr_repo.delete_work_plans_for_week(payload.week_start)
            self.db.flush()

        teams_by_code = {t.code: t for t in self.hr_repo.list_teams()}
        active_emps = self.hr_repo.list_employees(status=EmployeeStatus.ACTIVE)
        emps_by_team: dict[UUID, list[Employee]] = {}
        for emp in active_emps:
            emps_by_team.setdefault(emp.team_id, []).append(emp)

        is_pattern_3x8 = "pattern" in (rot.phase_rules or {}) and "team_offsets" in (rot.phase_rules or {})
        shift_slots = (
            (("M", time(6, 0), 8), ("A", time(14, 0), 8), ("N", time(22, 0), 8))
            if is_pattern_3x8
            else (("DAY", time(7, 0), 12), ("NIGHT", time(19, 0), 12))
        )

        shifts_by_key = {}
        ambiguous_shift_keys = set()
        for sh in self.shift_repo.list_shifts_for_week(payload.week_start):
            code_or_type = sh.template.code if is_pattern_3x8 else sh.template.shift_type.value
            key = (sh.start_at.astimezone(VN_TZ).date(), code_or_type)
            if key in shifts_by_key:
                ambiguous_shift_keys.add(key)
            else:
                shifts_by_key[key] = sh

        created: list[WorkPlan] = []
        for offset in range(7):
            day = payload.week_start + timedelta(days=offset)
            for shift_kind, start_clock, duration_hours in shift_slots:
                team_code = rotation_team_code(day, rot.anchor_date, rot.cycle_days, rot.phase_rules, shift_kind)
                team = teams_by_code.get(team_code)
                if team is None:
                    continue
                start_dt = datetime.combine(day, start_clock, tzinfo=VN_TZ)
                end_dt = start_dt + timedelta(hours=duration_hours)
                shift_key = (day, shift_kind)
                # A cycle work plan reserves a time window, not an arbitrary module.
                shift_obj = None if shift_key in ambiguous_shift_keys else shifts_by_key.get(shift_key)
                for emp in emps_by_team.get(team.id, []):
                    wp = WorkPlan(
                        employee_id=emp.id,
                        shift_id=shift_obj.id if shift_obj else None,
                        week_start=payload.week_start,
                        start_at=start_dt,
                        end_at=end_dt,
                        source=WorkPlanSource.CYCLE_42D,
                        created_by=actor.id,
                    )
                    self.hr_repo.add_work_plan(wp)
                    created.append(wp)

        self.sched_repo.mark_drafts_stale(payload.week_start)
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.HR_MASTER,
                action="WORK_PLAN_UPDATED",
                entity_type="work_plan",
                description=f"Sinh {len(created)} dòng work plan cho tuần {payload.week_start}",
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        try:
            self.db.commit()
        except IntegrityError as exc:
            self.db.rollback()
            raise ConflictError("Work plan tuần này đã tồn tại (dùng overwrite=true để sinh lại).") from exc
        return created

    def update_work_plan(
        self,
        actor: User,
        wp_id: UUID,
        payload: WorkPlanUpdate,
        meta: RequestMeta,
    ) -> WorkPlan:
        wp = self.hr_repo.get_work_plan(wp_id, for_update=True)
        if wp is None:
            raise NotFoundError("Không tìm thấy work plan.")
        if payload.revision is not None and wp.revision != payload.revision:
            raise ConflictError("Work plan đã bị thay đổi bởi thao tác khác (revision không khớp).")
        if payload.start_at is not None:
            wp.start_at = payload.start_at
        if payload.end_at is not None:
            wp.end_at = payload.end_at
        if wp.end_at <= wp.start_at:
            raise BusinessRuleError("BR01", "Thời điểm kết thúc work plan phải sau thời điểm bắt đầu.")
        wp.source = WorkPlanSource.HR_MANUAL
        wp.revision += 1

        self.sched_repo.mark_drafts_stale(wp.week_start)
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.HR_MASTER,
                action="WORK_PLAN_UPDATED",
                entity_type="work_plan",
                entity_id=wp.id,
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return wp

    def add_initial_ot_balance(
        self,
        actor: User,
        payload: InitialOTBalanceCreate,
        meta: RequestMeta,
    ) -> OvertimeLedger:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR được nạp lịch sử OT đầu kỳ.")
        entry = OvertimeLedger(
            employee_id=payload.employee_id,
            source=OTLedgerSource.INITIAL_BALANCE,
            version_id=None,
            assignment_id=None,
            calendar_date=payload.calendar_date,
            ot_minutes=payload.ot_minutes,
            status=OTLedgerStatus.COMMITTED,
        )
        self.ops_repo.add_ot_ledger(entry)
        self.sched_repo.mark_drafts_stale()
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.HR_MASTER,
                action="INITIAL_OT_BALANCE_RECORDED",
                entity_type="overtime_ledger",
                entity_id=entry.id,
                after_state={
                    "employee_id": str(payload.employee_id),
                    "calendar_date": payload.calendar_date.isoformat(),
                    "ot_minutes": payload.ot_minutes,
                },
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return entry

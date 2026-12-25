from calendar import monthrange
from datetime import date, datetime, timedelta
from uuid import UUID

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import (
    VN_TZ,
    now_utc,
    overlap_minutes,
    segment_bounds,
    split_interval_by_local_day,
    subtract_intervals,
    week_bounds_utc,
    weekly_cutoff_schedule,
)
from app.models.enums import (
    AuditScope,
    LeaveStatus,
    OTLedgerStatus,
    ScheduleReadiness,
    ScheduleStatus,
    UserRole,
)
from app.models.hr import Employee, EmployeeCapability, Position, PositionCapability, Team
from app.models.identity import User
from app.models.operations import AuditLog, OvertimeLedger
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
from app.models.scheduling import Assignment, RuleVersion, ScheduleVersion
from app.models.shifts import RotationConfig, ShiftInstance, ShiftTemplate, StaffingDemand, WorkPlan
from app.repositories.ops_repo import OperationsRepository
from app.repositories.planning_repo import PlanningRepository
from app.scheduling.fingerprint import compute_data_fingerprint
from app.scheduling.plan_calendar import expand_operating_days
from app.schemas.planning import (
    AnnualPlanCreate,
    AnnualRuleCreate,
    AnnualStaffingRuleCreate,
    EmployeeModuleCreate,
    GenerateWeekFromMonthly,
    ModuleCreate,
    MonthlyDayPatch,
    MonthlyPlanCreate,
    MonthlyRebaseRequest,
    MonthlyRequirementCreate,
    MonthlyRequirementPatch,
    OvertimeRegistrationCreate,
    OvertimeRegistrationDecision,
    PlanPublishRequest,
    PlanSubmitReviewRequest,
)


class PlanningViewModel:
    def __init__(self, db: Session) -> None:
        self.db = db
        self.planning_repo = PlanningRepository(db)
        self.ops_repo = OperationsRepository(db)

    def _assert_module_scope(self, actor: User, module_id: UUID | None) -> None:
        if actor.role == UserRole.MANAGER:
            return
        raise ForbiddenError(f"Vai trò {actor.role.value} không có quyền thao tác kế hoạch module.")

    def get_weekly_cutoff(self, week_start: date) -> dict:
        if week_start.weekday() != 0:
            raise BusinessRuleError("BR01", "week_start bắt buộc phải là ngày Thứ Hai.")
        rule = self.db.scalar(select(RuleVersion).where(RuleVersion.is_active.is_(True)))
        return weekly_cutoff_schedule(week_start, rule.extra_config if rule else None)

    def assign_module_lead(
        self,
        actor: User,
        module_id: UUID,
        module_lead_user_id: UUID | None,
        meta: RequestMeta | None = None,
    ) -> Module:
        if actor.role != UserRole.MANAGER:
            raise ForbiddenError("Chỉ MANAGER mới được gán người phụ trách module.")
        mod = self.planning_repo.get_module(module_id)
        if not mod:
            raise NotFoundError("Module không tồn tại")
        if module_lead_user_id is not None:
            target = self.db.get(User, module_lead_user_id)
            if target is None or not target.is_active or target.role != UserRole.MANAGER:
                raise BusinessRuleError("ERR_INVALID_MANAGER", "Người được gán phải có vai trò MANAGER đang hoạt động.")
        before_lead = str(mod.shift_lead_user_id) if mod.shift_lead_user_id else None
        mod.shift_lead_user_id = module_lead_user_id
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="MODULE_LEAD_ASSIGNED",
                entity_type="module",
                entity_id=mod.id,
                before_state={"module_lead_user_id": before_lead},
                after_state={"module_lead_user_id": str(module_lead_user_id) if module_lead_user_id else None},
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        self.db.commit()
        self.db.refresh(mod)
        return mod

    def assign_module_shift_lead(
        self,
        actor: User,
        module_id: UUID,
        shift_lead_user_id: UUID | None,
        meta: RequestMeta | None = None,
    ) -> Module:
        return self.assign_module_lead(actor, module_id, shift_lead_user_id, meta=meta)

    def list_modules(self, actor: User | None = None) -> list[Module]:
        return self.planning_repo.list_modules(active_only=True)

    def list_rotations(self) -> list[RotationConfig]:
        return self.planning_repo.list_rotations()

    def create_module(
        self,
        payload: ModuleCreate,
        actor: User | None = None,
        meta: RequestMeta | None = None,
    ) -> Module:
        if self.db.scalar(select(Module).where(Module.code == payload.code)):
            raise ConflictError("Module code already exists")
        row = Module(
            code=payload.code.strip(),
            name=payload.name.strip(),
            shift_lead_user_id=payload.module_lead_user_id,
        )
        self.db.add(row)
        self.db.flush()
        if actor is not None:
            self.ops_repo.add_audit_log(
                AuditLog(
                    actor_user_id=actor.id,
                    audit_scope=AuditScope.SCHEDULING,
                    action="MODULE_CREATED",
                    entity_type="module",
                    entity_id=row.id,
                    after_state={"code": row.code, "name": row.name},
                    request_id=meta.request_id if meta else None,
                    ip_address=meta.ip_address if meta else None,
                    user_agent=meta.user_agent if meta else None,
                )
            )
        self.db.commit()
        self.db.refresh(row)
        return row

    def assign_employee_module(
        self,
        payload: EmployeeModuleCreate,
        actor: User | None = None,
        meta: RequestMeta | None = None,
    ) -> EmployeeModule:
        if not self.db.get(Employee, payload.employee_id) or not self.db.get(Module, payload.module_id):
            raise NotFoundError("Employee or module not found")
        overlap = self.db.scalar(select(EmployeeModule).where(
            EmployeeModule.employee_id == payload.employee_id,
            EmployeeModule.module_id == payload.module_id,
            EmployeeModule.valid_from <= (payload.valid_to or date.max),
            (EmployeeModule.valid_to.is_(None) | (EmployeeModule.valid_to >= payload.valid_from)),
        ))
        if overlap:
            raise ConflictError("Employee module interval overlaps an existing interval")
        row = EmployeeModule(**payload.model_dump())
        self.db.add(row)
        self.db.commit()
        return row

    def list_annual(self, year: int | None = None) -> list[AnnualOperatingPlan]:
        return self.planning_repo.list_annual_plans(year=year)

    def _annual_read_query(self, actor: User):
        query = select(AnnualOperatingPlan)
        if actor.role in {UserRole.MANAGER, UserRole.HR}:
            return query
        if actor.role == UserRole.TEAM_LEAD:
            return query.outerjoin(EmployeeModule, EmployeeModule.module_id == AnnualOperatingPlan.module_id).outerjoin(
                Employee, Employee.id == EmployeeModule.employee_id).outerjoin(Team, Team.id == Employee.team_id).where(
                    (AnnualOperatingPlan.module_id.is_(None))
                    | (
                        (Team.lead_user_id == actor.id)
                        & Team.is_active.is_(True)
                        & (AnnualOperatingPlan.team_id.is_(None) | (AnnualOperatingPlan.team_id == Team.id))
                        & (EmployeeModule.valid_from <= func.make_date(AnnualOperatingPlan.plan_year, 12, 31))
                        & (EmployeeModule.valid_to.is_(None) | (EmployeeModule.valid_to >= func.make_date(AnnualOperatingPlan.plan_year, 1, 1)))
                    )
                ).distinct()
        raise ForbiddenError()

    def list_annual_for_actor(
        self,
        actor: User,
        year: int | None = None,
        *,
        limit: int = 100,
        offset: int = 0,
    ):
        query = self._annual_read_query(actor)
        if year is not None:
            query = query.where(AnnualOperatingPlan.plan_year == year)
        return list(
            self.db.scalars(
                query.order_by(AnnualOperatingPlan.plan_year.desc()).limit(limit).offset(offset)
            )
        )

    def assert_annual_read_scope(self, actor: User, plan_id: UUID):
        if self.db.scalar(self._annual_read_query(actor).where(AnnualOperatingPlan.id == plan_id)) is None:
            raise NotFoundError("Kế hoạch không tồn tại trong phạm vi được giao.")

    def create_annual(
        self,
        actor: User,
        payload: AnnualPlanCreate,
        meta: RequestMeta | None = None,
    ) -> AnnualOperatingPlan:
        if self.db.get(Module, payload.module_id) is None:
            raise NotFoundError("Module không tồn tại")
        duplicate = self.db.scalar(select(AnnualOperatingPlan).where(
            AnnualOperatingPlan.plan_year == payload.plan_year,
            AnnualOperatingPlan.module_id == payload.module_id,
            AnnualOperatingPlan.team_id == payload.team_id,
            AnnualOperatingPlan.status != "ARCHIVED",
        ))
        if duplicate:
            raise ConflictError("Kế hoạch năm cho phạm vi này đã tồn tại")
        row = AnnualOperatingPlan(
            plan_year=payload.plan_year, module_id=payload.module_id,
            team_id=payload.team_id, working_weekdays=sorted(payload.working_weekdays),
            created_by=actor.id,
        )
        self.db.add(row)
        self.db.commit()
        self.db.refresh(row)
        return row

    def add_rule(
        self,
        plan_id: UUID,
        payload: AnnualRuleCreate,
        actor: User | None = None,
        meta: RequestMeta | None = None,
    ) -> AnnualPlanRule:
        plan = self.planning_repo.get_annual_plan(plan_id, for_update=True)
        if not plan:
            raise NotFoundError("Kế hoạch năm không tồn tại")
        if plan.status == "ARCHIVED" or payload.start_date.year != plan.plan_year or payload.end_date.year != plan.plan_year:
            raise BusinessRuleError("ERR_ANNUAL_RANGE", "Khoảng ngày phải thuộc năm của kế hoạch đang hoạt động")
        row = AnnualPlanRule(plan_id=plan_id, **payload.model_dump())
        self.db.add(row)
        plan.revision += 1
        self.db.commit()
        self.db.refresh(row)
        return row

    def add_staffing_rule(
        self,
        plan_id: UUID,
        payload: AnnualStaffingRuleCreate,
        actor: User | None = None,
        meta: RequestMeta | None = None,
    ) -> AnnualStaffingRule:
        plan = self.db.get(AnnualOperatingPlan, plan_id, with_for_update=True)
        if not plan:
            raise NotFoundError("Annual plan not found")
        if payload.start_date.year != plan.plan_year or payload.end_date.year != plan.plan_year:
            raise BusinessRuleError("ERR_ANNUAL_RANGE", "Staffing rule must be within the plan year")
        if not self.db.get(ShiftTemplate, payload.shift_template_id) or not self.db.get(Position, payload.position_id):
            raise NotFoundError("Shift template or position not found")
        conflict = self.db.scalar(select(AnnualStaffingRule).where(
            AnnualStaffingRule.plan_id == plan_id,
            AnnualStaffingRule.shift_template_id == payload.shift_template_id,
            AnnualStaffingRule.position_id == payload.position_id,
            AnnualStaffingRule.start_date <= payload.end_date,
            AnnualStaffingRule.end_date >= payload.start_date,
        ))
        if conflict:
            raise ConflictError("Overlapping staffing rule for this shift and position")
        row = AnnualStaffingRule(plan_id=plan_id, **payload.model_dump())
        self.db.add(row)
        plan.revision += 1
        self.db.commit()
        self.db.refresh(row)
        return row

    def list_annual_staffing_rules(self, plan_id: UUID) -> list[AnnualStaffingRule]:
        if self.db.get(AnnualOperatingPlan, plan_id) is None:
            raise NotFoundError("Annual plan not found")
        return list(self.db.scalars(select(AnnualStaffingRule).where(
            AnnualStaffingRule.plan_id == plan_id,
        ).order_by(AnnualStaffingRule.start_date, AnnualStaffingRule.shift_template_id)))

    def annual_days(self, plan_id: UUID, start: date, end: date) -> list[dict]:
        plan = self.db.get(AnnualOperatingPlan, plan_id)
        if not plan:
            raise NotFoundError("Kế hoạch năm không tồn tại")
        if start > end or start.year != plan.plan_year or end.year != plan.plan_year:
            raise BusinessRuleError("ERR_ANNUAL_RANGE", "Khoảng xem phải thuộc năm kế hoạch")
        rules = list(self.db.scalars(select(AnnualPlanRule).where(
            AnnualPlanRule.plan_id == plan_id,
            AnnualPlanRule.start_date <= end,
            AnnualPlanRule.end_date >= start,
        ).order_by(AnnualPlanRule.priority.desc(), AnnualPlanRule.created_at.desc())))
        base_working_days = set(expand_operating_days(plan.plan_year, set(plan.working_weekdays), {}))
        result = []
        day = start
        while day <= end:
            rule = next((r for r in rules if r.kind != "PATTERN" and r.start_date <= day <= r.end_date), None)
            result.append({
                "work_date": day,
                "is_working": rule.is_working if rule else day in base_working_days,
                "source_rule_id": rule.id if rule else None,
                "rule_kind": rule.kind if rule else None,
                "note": rule.note if rule else None,
            })
            day += timedelta(days=1)
        return result

    def submit_annual_review(
        self,
        actor: User,
        plan_id: UUID,
        payload: PlanSubmitReviewRequest,
        meta: RequestMeta | None = None,
    ) -> AnnualOperatingPlan:
        plan = self.db.get(AnnualOperatingPlan, plan_id, with_for_update=True)
        if not plan:
            raise NotFoundError("Kế hoạch năm không tồn tại")
        self._assert_module_scope(actor, plan.module_id)
        if plan.status != "DRAFT":
            raise BusinessRuleError("ERR_PLAN_STATE", "Chỉ kế hoạch năm ở trạng thái DRAFT mới được gửi duyệt.")
        if plan.revision != payload.revision:
            raise ConflictError("Kế hoạch năm đã thay đổi; vui lòng tải lại trước khi gửi duyệt.")
        if not plan.working_weekdays:
            raise BusinessRuleError("ERR_ANNUAL_NO_WORKDAYS", "Kế hoạch năm phải có ít nhất 1 ngày làm việc trong tuần.")
        staffing_count = self.db.scalar(select(func.count(AnnualStaffingRule.id)).where(
            AnnualStaffingRule.plan_id == plan.id,
            AnnualStaffingRule.required_count > 0,
        ))
        if not staffing_count:
            raise BusinessRuleError("ERR_ANNUAL_NO_STAFFING", "Cần ít nhất 1 quy tắc định biên (>0) trước khi gửi duyệt kế hoạch năm.")
        before_state = {"status": plan.status, "revision": plan.revision}
        plan.status = "REVIEW"
        plan.review_note = payload.note
        plan.revision += 1
        self.db.add(AuditLog(
            actor_user_id=actor.id,
            audit_scope=AuditScope.SCHEDULING,
            action="ANNUAL_PLAN_SUBMITTED_REVIEW",
            entity_type="annual_operating_plan",
            entity_id=plan.id,
            before_state=before_state,
            after_state={"status": plan.status, "revision": plan.revision, "note": payload.note},
            request_id=meta.request_id if meta else None,
            ip_address=meta.ip_address if meta else None,
            user_agent=meta.user_agent if meta else None,
        ))
        self.db.commit()
        self.db.refresh(plan)
        return plan

    def publish_annual(
        self,
        actor: User,
        plan_id: UUID,
        payload: PlanPublishRequest,
        meta: RequestMeta | None = None,
    ) -> AnnualOperatingPlan:
        if actor.role != UserRole.MANAGER:
            raise ForbiddenError("Chỉ MANAGER mới có thẩm quyền công bố kế hoạch năm.")
        plan = self.db.get(AnnualOperatingPlan, plan_id, with_for_update=True)
        if not plan:
            raise NotFoundError("Kế hoạch năm không tồn tại")
        if plan.status not in {"DRAFT", "REVIEW"}:
            raise BusinessRuleError("ERR_PLAN_STATE", f"Không thể công bố kế hoạch năm từ trạng thái {plan.status}.")
        if plan.revision != payload.revision:
            raise ConflictError("Kế hoạch năm đã thay đổi; vui lòng tải lại trước khi công bố.")
        if not plan.working_weekdays:
            raise BusinessRuleError("ERR_ANNUAL_NO_WORKDAYS", "Kế hoạch năm phải có ít nhất 1 ngày làm việc trong tuần.")
        staffing_count = self.db.scalar(select(func.count(AnnualStaffingRule.id)).where(
            AnnualStaffingRule.plan_id == plan.id,
            AnnualStaffingRule.required_count > 0,
        ))
        if not staffing_count:
            raise BusinessRuleError("ERR_ANNUAL_NO_STAFFING", "Cần ít nhất 1 quy tắc định biên (>0) trước khi công bố kế hoạch năm.")
        eff_from = payload.effective_from or date(plan.plan_year, 1, 1)
        eff_to = payload.effective_to or date(plan.plan_year, 12, 31)
        if eff_to < eff_from or eff_from.year != plan.plan_year or eff_to.year != plan.plan_year:
            raise BusinessRuleError("ERR_ANNUAL_EFFECTIVE", "Khoảng hiệu lực phải hợp lệ và nằm trong năm kế hoạch.")

        # Supersede any previous ACTIVE plan in the same scope
        prev_active = list(self.db.scalars(select(AnnualOperatingPlan).where(
            AnnualOperatingPlan.plan_year == plan.plan_year,
            AnnualOperatingPlan.module_id == plan.module_id,
            AnnualOperatingPlan.team_id == plan.team_id,
            AnnualOperatingPlan.status == "ACTIVE",
            AnnualOperatingPlan.id != plan.id,
        )))
        for old in prev_active:
            old.status = "SUPERSEDED"
            old.revision += 1

        now = now_utc()
        before_state = {"status": plan.status, "revision": plan.revision}
        plan.status = "ACTIVE"
        plan.effective_from = eff_from
        plan.effective_to = eff_to
        plan.approved_by = actor.id
        plan.approved_at = now
        plan.published_by = actor.id
        plan.published_at = now
        plan.review_note = payload.note
        plan.revision += 1

        # Mark downstream weekly drafts tied to monthly plans of this annual plan STALE
        monthly_ids = list(self.db.scalars(select(MonthlyWorkforcePlan.id).where(
            MonthlyWorkforcePlan.annual_plan_id == plan.id
        )))
        if monthly_ids:
            affected_weeks = list(self.db.scalars(select(ShiftInstance.week_start).where(
                ShiftInstance.monthly_plan_id.in_(monthly_ids)
            )))
            if affected_weeks:
                self.db.execute(update(ScheduleVersion).where(
                    ScheduleVersion.week_start.in_(affected_weeks),
                    ScheduleVersion.status.in_((ScheduleStatus.DRAFT, ScheduleStatus.REVIEW)),
                ).values(readiness=ScheduleReadiness.STALE))

        self.db.add(AuditLog(
            actor_user_id=actor.id,
            audit_scope=AuditScope.SCHEDULING,
            action="ANNUAL_PLAN_PUBLISHED",
            entity_type="annual_operating_plan",
            entity_id=plan.id,
            before_state=before_state,
            after_state={
                "status": plan.status,
                "revision": plan.revision,
                "effective_from": eff_from.isoformat(),
                "effective_to": eff_to.isoformat(),
                "superseded_ids": [str(o.id) for o in prev_active],
            },
            request_id=meta.request_id if meta else None,
            ip_address=meta.ip_address if meta else None,
            user_agent=meta.user_agent if meta else None,
        ))
        self.db.commit()
        self.db.refresh(plan)
        return plan

    def submit_monthly_review(
        self,
        actor: User,
        plan_id: UUID,
        payload: PlanSubmitReviewRequest,
        meta: RequestMeta | None = None,
    ) -> MonthlyWorkforcePlan:
        plan = self.db.get(MonthlyWorkforcePlan, plan_id, with_for_update=True)
        if not plan:
            raise NotFoundError("Kế hoạch tháng không tồn tại")
        annual = self.db.get(AnnualOperatingPlan, plan.annual_plan_id)
        if not annual:
            raise NotFoundError("Kế hoạch năm nguồn không tồn tại")
        self._assert_module_scope(actor, annual.module_id)
        if plan.status != "DRAFT":
            raise BusinessRuleError("ERR_PLAN_STATE", "Chỉ kế hoạch tháng ở trạng thái DRAFT mới được gửi duyệt.")
        if plan.revision != payload.revision:
            raise ConflictError("Kế hoạch tháng đã thay đổi; vui lòng tải lại trước khi gửi duyệt.")
        self._validate_monthly_pre_publish(plan, annual)
        before_state = {"status": plan.status, "revision": plan.revision}
        plan.status = "REVIEW"
        plan.review_note = payload.note
        plan.revision += 1
        self.db.add(AuditLog(
            actor_user_id=actor.id,
            audit_scope=AuditScope.SCHEDULING,
            action="MONTHLY_PLAN_SUBMITTED_REVIEW",
            entity_type="monthly_workforce_plan",
            entity_id=plan.id,
            before_state=before_state,
            after_state={"status": plan.status, "revision": plan.revision, "note": payload.note},
            request_id=meta.request_id if meta else None,
            ip_address=meta.ip_address if meta else None,
            user_agent=meta.user_agent if meta else None,
        ))
        self.db.commit()
        self.db.refresh(plan)
        return plan

    def _validate_monthly_pre_publish(self, plan: MonthlyWorkforcePlan, annual: AnnualOperatingPlan) -> None:
        if annual.status != "ACTIVE":
            raise BusinessRuleError("ERR_ANNUAL_NOT_ACTIVE", "Kế hoạch năm nguồn phải được công bố (ACTIVE) trước khi duyệt/công bố kế hoạch tháng.")
        if plan.source_annual_revision != annual.revision:
            raise ConflictError("Kế hoạch tháng đang lệch phiên bản với kế hoạch năm; hãy đồng bộ (rebase) trước.")
        expected_days = monthrange(plan.month_start.year, plan.month_start.month)[1]
        days = list(self.db.scalars(select(MonthlyPlanDay).where(MonthlyPlanDay.plan_id == plan.id)))
        if len(days) != expected_days:
            raise BusinessRuleError("ERR_MONTH_DAYS", "Kế hoạch tháng chưa đủ tất cả các ngày trong tháng.")
        working_dates = {d.work_date for d in days if d.is_working}
        if not working_dates:
            raise BusinessRuleError("ERR_MONTH_NO_WORKDAYS", "Kế hoạch tháng phải có ít nhất 1 ngày làm việc.")
        reqs = list(self.db.scalars(select(MonthlyStaffingRequirement).where(
            MonthlyStaffingRequirement.plan_id == plan.id,
            MonthlyStaffingRequirement.required_count > 0,
        )))
        covered_dates = {r.work_date for r in reqs}
        missing = sorted(working_dates - covered_dates)
        if missing:
            raise BusinessRuleError(
                "ERR_NO_DEMAND",
                f"Còn {len(missing)} ngày làm việc chưa có định biên (>0), ví dụ {missing[0].isoformat()}.",
            )

    def publish_monthly(
        self,
        actor: User,
        plan_id: UUID,
        payload: PlanPublishRequest,
        meta: RequestMeta | None = None,
    ) -> MonthlyWorkforcePlan:
        if actor.role != UserRole.MANAGER:
            raise ForbiddenError("Chỉ MANAGER mới có thẩm quyền công bố kế hoạch tháng.")
        plan = self.db.get(MonthlyWorkforcePlan, plan_id, with_for_update=True)
        if not plan:
            raise NotFoundError("Kế hoạch tháng không tồn tại")
        if plan.status not in {"DRAFT", "REVIEW"}:
            raise BusinessRuleError("ERR_PLAN_STATE", f"Không thể công bố kế hoạch tháng từ trạng thái {plan.status}.")
        if plan.revision != payload.revision:
            raise ConflictError("Kế hoạch tháng đã thay đổi; vui lòng tải lại trước khi công bố.")
        annual = self.db.get(AnnualOperatingPlan, plan.annual_plan_id)
        if not annual:
            raise NotFoundError("Kế hoạch năm nguồn không tồn tại")
        self._validate_monthly_pre_publish(plan, annual)

        month_end = date(plan.month_start.year, plan.month_start.month, monthrange(plan.month_start.year, plan.month_start.month)[1])
        eff_from = payload.effective_from or plan.month_start
        eff_to = payload.effective_to or month_end
        if eff_to < eff_from or eff_from < plan.month_start or eff_to > month_end:
            raise BusinessRuleError("ERR_MONTH_EFFECTIVE", "Khoảng hiệu lực phải nằm trong tháng kế hoạch.")

        now = now_utc()
        before_state = {"status": plan.status, "revision": plan.revision}
        plan.status = "ACTIVE"
        plan.effective_from = eff_from
        plan.effective_to = eff_to
        plan.approved_by = actor.id
        plan.approved_at = now
        plan.published_by = actor.id
        plan.published_at = now
        plan.review_note = payload.note
        plan.revision += 1

        # Mark downstream weekly DRAFT/REVIEW schedules as STALE (never overwrite PUBLISHED)
        affected_weeks = list(self.db.scalars(select(ShiftInstance.week_start).where(
            ShiftInstance.monthly_plan_id == plan.id
        )))
        if affected_weeks:
            self.db.execute(update(ScheduleVersion).where(
                ScheduleVersion.week_start.in_(affected_weeks),
                ScheduleVersion.status.in_((ScheduleStatus.DRAFT, ScheduleStatus.REVIEW)),
            ).values(readiness=ScheduleReadiness.STALE))

        self.db.add(AuditLog(
            actor_user_id=actor.id,
            audit_scope=AuditScope.SCHEDULING,
            action="MONTHLY_PLAN_PUBLISHED",
            entity_type="monthly_workforce_plan",
            entity_id=plan.id,
            before_state=before_state,
            after_state={
                "status": plan.status,
                "revision": plan.revision,
                "effective_from": eff_from.isoformat(),
                "effective_to": eff_to.isoformat(),
            },
            request_id=meta.request_id if meta else None,
            ip_address=meta.ip_address if meta else None,
            user_agent=meta.user_agent if meta else None,
        ))
        self.db.commit()
        self.db.refresh(plan)
        return plan

    def create_monthly(
        self,
        actor: User,
        payload: MonthlyPlanCreate,
        meta: RequestMeta | None = None,
    ) -> MonthlyWorkforcePlan:
        annual = self.db.get(AnnualOperatingPlan, payload.annual_plan_id)
        if not annual:
            raise NotFoundError("Kế hoạch năm không tồn tại")
        self._assert_module_scope(actor, annual.module_id)
        if payload.month_start.day != 1 or payload.month_start.year != annual.plan_year:
            raise BusinessRuleError("ERR_MONTH_RANGE", "Tháng không thuộc kế hoạch năm")
        old = self.db.scalar(select(MonthlyWorkforcePlan).where(
            MonthlyWorkforcePlan.annual_plan_id == annual.id,
            MonthlyWorkforcePlan.month_start == payload.month_start,
        ))
        if old:
            raise ConflictError("Kế hoạch tháng đã tồn tại; hãy chỉnh sửa bản hiện có")
        last = date(payload.month_start.year, payload.month_start.month, monthrange(payload.month_start.year, payload.month_start.month)[1])
        days = self.annual_days(annual.id, payload.month_start, last)
        row = MonthlyWorkforcePlan(
            annual_plan_id=annual.id, month_start=payload.month_start,
            source_annual_revision=annual.revision, created_by=actor.id,
        )
        self.db.add(row)
        self.db.flush()
        self.db.add_all(
            MonthlyPlanDay(
                plan_id=row.id,
                work_date=day["work_date"],
                is_working=day["is_working"],
                source_rule_id=day["source_rule_id"],
                note=day["note"],
            )
            for day in days
        )
        staffing_rules = list(self.db.scalars(select(AnnualStaffingRule).where(
            AnnualStaffingRule.plan_id == annual.id,
            AnnualStaffingRule.start_date <= last,
            AnnualStaffingRule.end_date >= payload.month_start,
        )))
        for day in days:
            if not day["is_working"]:
                continue
            for rule in staffing_rules:
                if rule.start_date <= day["work_date"] <= rule.end_date:
                    self.db.add(MonthlyStaffingRequirement(
                        plan_id=row.id, work_date=day["work_date"],
                        shift_template_id=rule.shift_template_id,
                        position_id=rule.position_id, required_count=rule.required_count,
                    ))
        self.db.commit()
        self.db.refresh(row)
        return row

    def list_monthly(
        self,
        actor: User,
        month_start: date | None = None,
        *,
        limit: int = 100,
        offset: int = 0,
    ) -> list[MonthlyWorkforcePlan]:
        query = select(MonthlyWorkforcePlan).where(MonthlyWorkforcePlan.annual_plan_id.in_(
            self._annual_read_query(actor).with_only_columns(AnnualOperatingPlan.id)))
        if month_start:
            query = query.where(MonthlyWorkforcePlan.month_start == month_start)
        return list(
            self.db.scalars(
                query.order_by(MonthlyWorkforcePlan.month_start.desc()).limit(limit).offset(offset)
            )
        )

    def monthly_days(self, actor: User, plan_id: UUID) -> list[MonthlyPlanDay]:
        plan = self.db.get(MonthlyWorkforcePlan, plan_id)
        if not plan:
            raise NotFoundError("Kế hoạch tháng không tồn tại")
        self.assert_annual_read_scope(actor, plan.annual_plan_id)
        return list(self.db.scalars(select(MonthlyPlanDay).where(MonthlyPlanDay.plan_id == plan_id).order_by(MonthlyPlanDay.work_date)))

    def monthly_requirements(self, actor: User, plan_id: UUID) -> list[MonthlyStaffingRequirement]:
        plan = self.db.get(MonthlyWorkforcePlan, plan_id)
        if not plan:
            raise NotFoundError("Monthly plan not found")
        self.assert_annual_read_scope(actor, plan.annual_plan_id)
        return list(self.db.scalars(select(MonthlyStaffingRequirement).where(
            MonthlyStaffingRequirement.plan_id == plan_id,
        ).order_by(MonthlyStaffingRequirement.work_date)))

    def patch_monthly_requirement(
        self,
        actor: User,
        plan_id: UUID,
        item_id: UUID,
        payload: MonthlyRequirementPatch,
        meta: RequestMeta | None = None,
    ) -> MonthlyStaffingRequirement:
        plan = self.db.get(MonthlyWorkforcePlan, plan_id, with_for_update=True)
        item = self.db.get(MonthlyStaffingRequirement, item_id)
        if not plan or not item or item.plan_id != plan_id:
            raise NotFoundError("Monthly requirement not found")
        self._assert_module_scope(actor, self.db.get(AnnualOperatingPlan, plan.annual_plan_id).module_id)
        if plan.status in {"ACTIVE", "ARCHIVED"}:
            raise BusinessRuleError("ERR_PLAN_LOCKED", "Monthly plan is locked")
        if plan.revision != payload.revision:
            raise ConflictError("Monthly plan changed; reload before editing")
        item.required_count = payload.required_count
        item.is_manual = True
        plan.revision += 1
        self.db.commit()
        self.db.refresh(item)
        return item

    def add_monthly_requirement(
        self,
        actor: User,
        plan_id: UUID,
        payload: MonthlyRequirementCreate,
        meta: RequestMeta | None = None,
    ) -> MonthlyStaffingRequirement:
        plan = self.db.get(MonthlyWorkforcePlan, plan_id, with_for_update=True)
        if not plan:
            raise NotFoundError("Monthly plan not found")
        self._assert_module_scope(actor, self.db.get(AnnualOperatingPlan, plan.annual_plan_id).module_id)
        if plan.status in {"ACTIVE", "ARCHIVED"}:
            raise BusinessRuleError("ERR_PLAN_LOCKED", "Monthly plan is locked")
        if plan.revision != payload.revision:
            raise ConflictError("Monthly plan changed; reload before editing")
        day = self.db.scalar(select(MonthlyPlanDay).where(MonthlyPlanDay.plan_id == plan_id, MonthlyPlanDay.work_date == payload.work_date))
        if not day or not day.is_working:
            raise BusinessRuleError("ERR_NONWORKING_DAY", "Requirement needs a working day")
        if not self.db.get(ShiftTemplate, payload.shift_template_id) or not self.db.get(Position, payload.position_id):
            raise NotFoundError("Shift template or position not found")
        existing = self.db.scalar(select(MonthlyStaffingRequirement).where(
            MonthlyStaffingRequirement.plan_id == plan_id,
            MonthlyStaffingRequirement.work_date == payload.work_date,
            MonthlyStaffingRequirement.shift_template_id == payload.shift_template_id,
            MonthlyStaffingRequirement.position_id == payload.position_id,
        ))
        if existing:
            raise ConflictError("Requirement already exists; edit its count")
        row = MonthlyStaffingRequirement(plan_id=plan_id, work_date=payload.work_date,
            shift_template_id=payload.shift_template_id, position_id=payload.position_id,
            required_count=payload.required_count, is_manual=True)
        self.db.add(row)
        plan.revision += 1
        self.db.commit()
        self.db.refresh(row)
        return row

    def patch_monthly_day(
        self,
        actor: User,
        plan_id: UUID,
        day_id: UUID,
        payload: MonthlyDayPatch,
        meta: RequestMeta | None = None,
    ) -> MonthlyPlanDay:
        plan = self.db.get(MonthlyWorkforcePlan, plan_id, with_for_update=True)
        day = self.db.get(MonthlyPlanDay, day_id)
        if not plan or not day or day.plan_id != plan_id:
            raise NotFoundError("Ngày kế hoạch không tồn tại")
        self._assert_module_scope(actor, self.db.get(AnnualOperatingPlan, plan.annual_plan_id).module_id)
        if plan.status in {"ACTIVE", "ARCHIVED"}:
            raise BusinessRuleError("ERR_PLAN_LOCKED", "Kế hoạch đã khóa")
        if plan.revision != payload.revision:
            raise ConflictError("Kế hoạch tháng đã thay đổi")
        if not payload.is_working:
            demand = self.db.scalar(select(MonthlyStaffingRequirement).where(
                MonthlyStaffingRequirement.plan_id == plan_id,
                MonthlyStaffingRequirement.work_date == day.work_date,
                MonthlyStaffingRequirement.required_count > 0,
            ))
            if demand:
                raise BusinessRuleError("ERR_DAY_IN_USE", "Remove staffing demand before marking the day off")
        day.is_working = payload.is_working
        day.note = payload.note
        day.is_manual = True
        plan.revision += 1
        self.db.commit()
        self.db.refresh(day)
        return day

    def rebase_monthly(
        self,
        actor: User,
        plan_id: UUID,
        payload: MonthlyRebaseRequest,
        meta: RequestMeta | None = None,
    ) -> MonthlyWorkforcePlan:
        plan = self.db.get(MonthlyWorkforcePlan, plan_id, with_for_update=True)
        if not plan:
            raise NotFoundError("Monthly plan not found")
        self._assert_module_scope(actor, self.db.get(AnnualOperatingPlan, plan.annual_plan_id).module_id)
        if plan.status == "ARCHIVED":
            raise BusinessRuleError("ERR_PLAN_LOCKED", "Archived plan cannot be rebased")
        if plan.revision != payload.revision:
            raise ConflictError("Monthly plan changed; reload before syncing")
        annual = self.db.get(AnnualOperatingPlan, plan.annual_plan_id)
        if not annual or annual.status == "ARCHIVED":
            raise BusinessRuleError("ERR_ANNUAL_PLAN", "Annual source is unavailable")
        month_end = date(plan.month_start.year, plan.month_start.month, monthrange(plan.month_start.year, plan.month_start.month)[1])
        affected_weeks = set(self.db.scalars(select(ShiftInstance.week_start).where(ShiftInstance.monthly_plan_id == plan.id)))
        if affected_weeks and self.db.scalar(select(ScheduleVersion).where(
            ScheduleVersion.week_start.in_(affected_weeks),
            ScheduleVersion.status == ScheduleStatus.PUBLISHED,
        )):
            raise BusinessRuleError("BR09", "Published weeks cannot be changed through monthly rebase")
        source_days = {item["work_date"]: item for item in self.annual_days(annual.id, plan.month_start, month_end)}
        days = list(self.db.scalars(select(MonthlyPlanDay).where(MonthlyPlanDay.plan_id == plan.id)))
        for day in days:
            if not day.is_manual:
                source = source_days[day.work_date]
                day.is_working = source["is_working"]
                day.source_rule_id = source["source_rule_id"]
        working_dates = {day.work_date for day in days if day.is_working}
        annual_rules = list(self.db.scalars(select(AnnualStaffingRule).where(
            AnnualStaffingRule.plan_id == annual.id,
            AnnualStaffingRule.start_date <= month_end,
            AnnualStaffingRule.end_date >= plan.month_start,
        )))
        desired: dict[tuple[date, UUID, UUID], int] = {}
        for work_date in working_dates:
            for rule in annual_rules:
                if rule.start_date <= work_date <= rule.end_date:
                    desired[(work_date, rule.shift_template_id, rule.position_id)] = rule.required_count
        existing = list(self.db.scalars(select(MonthlyStaffingRequirement).where(MonthlyStaffingRequirement.plan_id == plan.id)))
        existing_by_key = {(r.work_date, r.shift_template_id, r.position_id): r for r in existing}
        for key, row in existing_by_key.items():
            if row.is_manual:
                continue
            if key not in desired:
                self.db.delete(row)
            else:
                row.required_count = desired[key]
        for key, count in desired.items():
            if key not in existing_by_key:
                work_date, template_id, position_id = key
                self.db.add(MonthlyStaffingRequirement(
                    plan_id=plan.id, work_date=work_date,
                    shift_template_id=template_id, position_id=position_id,
                    required_count=count,
                ))
        plan.source_annual_revision = annual.revision
        plan.revision += 1
        if affected_weeks:
            self.db.execute(update(ScheduleVersion).where(
                ScheduleVersion.week_start.in_(affected_weeks),
                ScheduleVersion.status.in_((ScheduleStatus.DRAFT, ScheduleStatus.REVIEW)),
            ).values(readiness=ScheduleReadiness.STALE))
        self.db.commit()
        self.db.refresh(plan)
        return plan

    def generate_week_from_monthly(
        self,
        actor: User,
        payload: GenerateWeekFromMonthly,
        meta: RequestMeta | None = None,
    ) -> dict:
        if payload.week_start.weekday() != 0:
            raise BusinessRuleError("BR01", "Week must start on Monday")
        request_hash = compute_data_fingerprint(payload.model_dump(mode="json"))
        idem_key = meta.idempotency_key if meta else None
        previous = self.ops_repo.find_idempotency(
            actor.id, "planning/weekly/generate", idem_key, request_hash
        )
        if previous is not None:
            body = previous.response_body or {}
            return {
                "week_start": date.fromisoformat(str(body["week_start"])),
                "shift_count": int(body.get("shift_count", 0)),
                "requirement_count": int(body.get("requirement_count", 0)),
            }
        annual = self.db.get(AnnualOperatingPlan, payload.annual_plan_id)
        if not annual or annual.status == "ARCHIVED":
            raise NotFoundError("Annual plan not found")
        self._assert_module_scope(actor, annual.module_id)
        if annual.status != "ACTIVE":
            raise BusinessRuleError("ERR_ANNUAL_NOT_ACTIVE", "Cần công bố kế hoạch năm trước khi sinh tuần.")
        self.db.execute(select(func.pg_advisory_xact_lock(59601, payload.week_start.toordinal())))
        published = self.db.scalar(select(ScheduleVersion).where(
            ScheduleVersion.week_start == payload.week_start,
            ScheduleVersion.status == ScheduleStatus.PUBLISHED,
        ))
        if published:
            raise BusinessRuleError("BR09", "Published week cannot be overwritten; create a new version")
        first = payload.week_start
        last = first + timedelta(days=6)
        if annual.plan_year not in {first.year, last.year}:
            raise BusinessRuleError("ERR_WEEK_YEAR", "Week does not touch the selected annual plan")
        months = {date((first + timedelta(days=i)).year, (first + timedelta(days=i)).month, 1) for i in range(7)}
        plans = list(self.db.scalars(select(MonthlyWorkforcePlan).join(
            AnnualOperatingPlan, MonthlyWorkforcePlan.annual_plan_id == AnnualOperatingPlan.id,
        ).where(
            AnnualOperatingPlan.module_id == annual.module_id,
            AnnualOperatingPlan.team_id == annual.team_id,
            MonthlyWorkforcePlan.month_start.in_(months),
            MonthlyWorkforcePlan.status != "ARCHIVED",
        )))
        if len(plans) != len(months):
            raise BusinessRuleError("ERR_MONTH_MISSING", "Create monthly plans for every month touched by this week")
        if any(p.status != "ACTIVE" for p in plans):
            raise BusinessRuleError("ERR_MONTH_NOT_ACTIVE", "Cần công bố tất cả kế hoạch tháng nguồn trước khi sinh tuần.")
        if any(p.source_annual_revision != self.db.get(AnnualOperatingPlan, p.annual_plan_id).revision for p in plans):
            raise ConflictError("A monthly plan is stale because the annual plan changed")
        plan_by_month = {p.month_start: p for p in plans}
        plan_ids = [p.id for p in plans]
        day_rows = list(self.db.scalars(select(MonthlyPlanDay).where(
            MonthlyPlanDay.plan_id.in_(plan_ids),
            MonthlyPlanDay.work_date >= first, MonthlyPlanDay.work_date <= last,
        )))
        days = {d.work_date: d for d in day_rows}
        if len(days) != 7:
            raise BusinessRuleError("ERR_MONTH_DAYS", "Monthly plan does not cover the full week")
        requirements = list(self.db.scalars(select(MonthlyStaffingRequirement).where(
            MonthlyStaffingRequirement.plan_id.in_(plan_ids),
            MonthlyStaffingRequirement.work_date >= first,
            MonthlyStaffingRequirement.work_date <= last,
        )))
        reqs_by_day: dict[date, list[MonthlyStaffingRequirement]] = {}
        for req in requirements:
            if req.required_count > 0:
                reqs_by_day.setdefault(req.work_date, []).append(req)
        if any(day.is_working and not reqs_by_day.get(day.work_date) for day in days.values()):
            raise BusinessRuleError("ERR_NO_DEMAND", "A working day has no staffing requirement")
        template_ids = {r.shift_template_id for r in requirements}
        templates = {t.id: t for t in self.db.scalars(select(ShiftTemplate).where(ShiftTemplate.id.in_(template_ids)))}
        shifts_created = 0
        demands_created = 0
        for work_date, day_reqs in sorted(reqs_by_day.items()):
            plan = plan_by_month[date(work_date.year, work_date.month, 1)]
            for template_id in {r.shift_template_id for r in day_reqs}:
                template = templates[template_id]
                start_at = datetime.combine(work_date, template.start_time, tzinfo=VN_TZ)
                existing = self.db.scalar(select(ShiftInstance).where(
                    ShiftInstance.template_id == template_id,
                    ShiftInstance.start_at == start_at,
                    ShiftInstance.module_id == annual.module_id,
                ))
                if existing is None:
                    existing = self.db.scalar(select(ShiftInstance).where(
                        ShiftInstance.template_id == template_id,
                        ShiftInstance.start_at == start_at,
                        ShiftInstance.module_id.is_(None),
                        ShiftInstance.monthly_plan_id.is_(None),
                    ))
                if existing and existing.monthly_plan_id not in (None, plan.id):
                    raise ConflictError("Shift was generated from a different monthly plan")
                shift = existing or ShiftInstance(
                    template_id=template_id, module_id=annual.module_id,
                    monthly_plan_id=plan.id, week_start=first,
                    start_at=start_at, end_at=start_at + timedelta(minutes=template.duration_minutes),
                )
                if existing is None:
                    self.db.add(shift)
                    self.db.flush()
                    shifts_created += 1
                else:
                    shift.module_id = annual.module_id
                    shift.monthly_plan_id = plan.id
                for req in (r for r in day_reqs if r.shift_template_id == template_id):
                    demand = self.db.scalar(select(StaffingDemand).where(
                        StaffingDemand.shift_id == shift.id, StaffingDemand.position_id == req.position_id,
                    ))
                    if demand is None:
                        self.db.add(StaffingDemand(shift_id=shift.id, module_id=annual.module_id,
                            position_id=req.position_id, required_count=req.required_count))
                        demands_created += 1
                    elif demand.required_count != req.required_count:
                        demand.required_count = req.required_count
                        demand.revision += 1
        self.db.execute(update(ScheduleVersion).where(
            ScheduleVersion.week_start == first,
            ScheduleVersion.status.in_((ScheduleStatus.DRAFT, ScheduleStatus.REVIEW)),
        ).values(readiness=ScheduleReadiness.STALE))
        self.ops_repo.save_idempotency(
            actor.id,
            "planning/weekly/generate",
            idem_key,
            request_hash,
            200,
            {
                "week_start": first.isoformat(),
                "shift_count": shifts_created,
                "requirement_count": demands_created,
            },
        )
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="WEEKLY_SHIFTS_GENERATED_FROM_MONTHLY",
                entity_type="monthly_workforce_plan",
                entity_id=plans[0].id if plans else None,
                after_state={
                    "week_start": first.isoformat(),
                    "shift_count": shifts_created,
                    "requirement_count": demands_created,
                },
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        self.db.commit()
        return {"week_start": first, "shift_count": shifts_created, "requirement_count": demands_created}

    def register_overtime(
        self,
        actor: User,
        payload: OvertimeRegistrationCreate,
        meta: RequestMeta | None = None,
    ) -> OvertimeRegistration:
        employee = self.db.scalar(select(Employee).where(Employee.user_id == actor.id))
        if not employee:
            raise BusinessRuleError("ERR_EMPLOYEE", "Tài khoản chưa gắn với nhân viên")
        shift = self.db.get(ShiftInstance, payload.shift_id)
        if not shift:
            raise NotFoundError("Shift not found")
        demand = self.db.scalar(select(StaffingDemand).where(
            StaffingDemand.shift_id == shift.id,
            StaffingDemand.position_id == payload.position_id,
            StaffingDemand.required_count > 0,
        ))
        if not demand:
            raise BusinessRuleError("ERR_NO_DEMAND", "No staffing requirement for the chosen position")
        start_at, end_at = segment_bounds(
            shift.start_at, shift.template.split_minutes, shift.template.duration_minutes, payload.segment_no,
        )
        if start_at <= datetime.now(VN_TZ):
            raise BusinessRuleError("ERR_OT_PAST", "Cannot register for a shift that has started")
        week_start = shift.week_start
        current_week = datetime.now(VN_TZ).date() - timedelta(days=datetime.now(VN_TZ).weekday())
        if week_start != current_week + timedelta(days=7):
            raise BusinessRuleError("ERR_OT_WEEK", "Chỉ đăng ký tăng ca cho tuần tiếp theo")
        if shift.module_id:
            work_date = shift.start_at.astimezone(VN_TZ).date()
            membership = self.db.scalar(select(EmployeeModule).where(
                EmployeeModule.employee_id == employee.id,
                EmployeeModule.module_id == shift.module_id,
                EmployeeModule.valid_from <= work_date,
                (EmployeeModule.valid_to.is_(None) | (EmployeeModule.valid_to >= work_date)),
            ))
            if not membership:
                raise BusinessRuleError("BR02", "Employee is not eligible for this module")
        required_caps = list(self.db.scalars(select(PositionCapability).where(
            PositionCapability.position_id == payload.position_id,
            PositionCapability.is_required.is_(True),
        )))
        for required in required_caps:
            qualified = self.db.scalar(select(EmployeeCapability).where(
                EmployeeCapability.employee_id == employee.id,
                EmployeeCapability.capability_id == required.capability_id,
                EmployeeCapability.valid_from <= start_at,
                (EmployeeCapability.valid_to.is_(None) | (EmployeeCapability.valid_to >= end_at)),
            ))
            if not qualified:
                raise BusinessRuleError("BR02", "Employee lacks a required valid qualification")
        leave = self.db.scalar(select(LeaveRequest).where(
            LeaveRequest.employee_id == employee.id,
            LeaveRequest.status == LeaveStatus.APPROVED,
            LeaveRequest.start_at < end_at,
            LeaveRequest.end_at > start_at,
        ))
        if leave:
            raise BusinessRuleError("BR02", "Approved leave overlaps the selected shift")
        work_plans = list(self.db.scalars(select(WorkPlan).where(
            WorkPlan.employee_id == employee.id,
            WorkPlan.start_at < end_at, WorkPlan.end_at > start_at,
        )))
        ot_slices: dict[date, int] = {}
        for interval_start, interval_end in subtract_intervals(
            start_at, end_at, [(w.start_at, w.end_at) for w in work_plans]
        ):
            for day, minutes in split_interval_by_local_day(interval_start, interval_end).items():
                ot_slices[day] = ot_slices.get(day, 0) + minutes
        if not ot_slices:
            raise BusinessRuleError("ERR_NOT_OT", "Selected interval is already in the employee work plan")
        rule = self.db.scalar(select(RuleVersion).where(RuleVersion.is_active.is_(True)))
        if not rule:
            raise BusinessRuleError("ERR_NO_ACTIVE_RULE", "No active scheduling rules")
        week_begin, week_end = week_bounds_utc(week_start)
        rest = timedelta(hours=rule.min_rest_hours)
        assigned = list(self.db.scalars(select(Assignment).join(
            ScheduleVersion, Assignment.version_id == ScheduleVersion.id,
        ).where(
            Assignment.employee_id == employee.id,
            ScheduleVersion.status == ScheduleStatus.PUBLISHED,
            Assignment.start_at < end_at + rest,
            Assignment.end_at > start_at - rest,
        )))
        for assignment in assigned:
            if overlap_minutes(start_at, end_at, assignment.start_at, assignment.end_at) > 0:
                raise BusinessRuleError("BR02", "Selected overtime overlaps a published assignment")
            if start_at >= assignment.end_at and start_at - assignment.end_at < rest:
                raise BusinessRuleError("BR03", "Minimum rest before overtime is not met")
            if assignment.start_at >= end_at and assignment.start_at - end_at < rest:
                raise BusinessRuleError("BR03", "Minimum rest after overtime is not met")
        published_week = list(self.db.scalars(select(Assignment).join(
            ScheduleVersion, Assignment.version_id == ScheduleVersion.id,
        ).where(
            Assignment.employee_id == employee.id,
            ScheduleVersion.status == ScheduleStatus.PUBLISHED,
            Assignment.start_at < week_end,
            Assignment.end_at > week_begin,
        )))
        week_minutes = sum(overlap_minutes(a.start_at, a.end_at, week_begin, week_end) for a in published_week)
        week_minutes += overlap_minutes(start_at, end_at, week_begin, week_end)
        if week_minutes > rule.max_hours_week * 60:
            raise BusinessRuleError("BR04", "Weekly working hours limit exceeded")
        if len({a.shift_id for a in published_week} | {shift.id}) > rule.max_shifts_week:
            raise BusinessRuleError("BR04", "Weekly shift count limit exceeded")
        committed = list(self.db.scalars(select(OvertimeLedger).where(
            OvertimeLedger.employee_id == employee.id,
            OvertimeLedger.status == OTLedgerStatus.COMMITTED,
            OvertimeLedger.calendar_date >= date(week_start.year - 1, 1, 1),
            OvertimeLedger.calendar_date < date(week_start.year + 2, 1, 1),
        )))
        by_day: dict[date, int] = {}
        for entry in committed:
            by_day[entry.calendar_date] = by_day.get(entry.calendar_date, 0) + entry.ot_minutes
        for day, minutes in ot_slices.items():
            if by_day.get(day, 0) + minutes > rule.ot_daily_limit_minutes:
                raise BusinessRuleError("BR04", "Daily overtime limit exceeded")
            month_total = sum(v for d, v in by_day.items() if d.year == day.year and d.month == day.month)
            month_total += sum(v for d, v in ot_slices.items() if d.year == day.year and d.month == day.month)
            if month_total > rule.ot_monthly_limit_minutes:
                raise BusinessRuleError("BR04", "Monthly overtime limit exceeded")
            year_total = sum(v for d, v in by_day.items() if d.year == day.year)
            year_total += sum(v for d, v in ot_slices.items() if d.year == day.year)
            if year_total > rule.ot_yearly_limit_minutes:
                raise BusinessRuleError("BR04", "Yearly overtime limit exceeded")
        config = rule.extra_config if rule else {}
        cutoff_info = weekly_cutoff_schedule(week_start, config)
        cutoff = cutoff_info["employee_cutoff_exclusive"]
        assert isinstance(cutoff, datetime)
        status = "EXCEPTION" if datetime.now(VN_TZ) >= cutoff else "PENDING"
        row = OvertimeRegistration(
            employee_id=employee.id, week_start=week_start,
            shift_id=shift.id, position_id=payload.position_id, segment_no=payload.segment_no,
            start_at=start_at, end_at=end_at, status=status,
        )
        self.db.add(row)
        self.db.commit()
        self.db.refresh(row)
        return row

    def list_overtime_registrations(
        self,
        actor: User,
        week_start: date | None = None,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[OvertimeRegistration]:
        query = select(OvertimeRegistration)
        if actor.role == UserRole.EMPLOYEE:
            employee = self.db.scalar(select(Employee).where(Employee.user_id == actor.id))
            if not employee:
                return []
            query = query.where(OvertimeRegistration.employee_id == employee.id)
        if week_start:
            query = query.where(OvertimeRegistration.week_start == week_start)
        return list(
            self.db.scalars(
                query.order_by(OvertimeRegistration.created_at.desc()).limit(limit).offset(offset)
            )
        )

    def decide_overtime_registration(
        self,
        actor: User,
        registration_id: UUID,
        payload: OvertimeRegistrationDecision,
        meta: RequestMeta | None = None,
    ) -> OvertimeRegistration:
        row = self.db.get(OvertimeRegistration, registration_id, with_for_update=True)
        if not row:
            raise NotFoundError("Overtime registration not found")
        shift = self.db.get(ShiftInstance, row.shift_id)
        if shift is not None:
            self._assert_module_scope(actor, shift.module_id)
        if row.status not in {"PENDING", "EXCEPTION"}:
            raise ConflictError("Overtime registration has already been decided")
        row.status = "APPROVED" if payload.approved else "REJECTED"
        row.review_note = payload.note
        row.reviewed_by = actor.id
        row.reviewed_at = datetime.now(VN_TZ)
        self.db.commit()
        self.db.refresh(row)
        return row

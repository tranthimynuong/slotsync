from collections import defaultdict
from datetime import date, datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import VN_TZ, now_utc, rotation_team_code, segment_bounds, week_bounds_utc
from app.models.enums import (
    AuditScope,
    EmployeeStatus,
    LeaveStatus,
    LeaveType,
    OptimizationMode,
    OptimizationStatus,
    OTLedgerSource,
    OTLedgerStatus,
    OTRequestStatus,
    PreferenceType,
    ScheduleReadiness,
    ScheduleStatus,
    SolverAlgorithm,
    SolverOutcome,
    UserRole,
)
from app.models.identity import User
from app.models.operations import AuditLog, Notification, OvertimeLedger, OvertimeRequest
from app.models.planning import (
    AnnualOperatingPlan,
    AnnualPlanRule,
    EmployeeModule,
    Module,
    MonthlyWorkforcePlan,
    OvertimeRegistration,
)
from app.models.scheduling import (
    Assignment,
    OptimizationRun,
    PublicationBatch,
    RuleVersion,
    ScheduleShortage,
    ScheduleVersion,
)
from app.models.shifts import RotationConfig, ShiftInstance
from app.repositories.hr_repo import HRRepository
from app.repositories.ops_repo import OperationsRepository
from app.repositories.request_repo import RequestRepository
from app.repositories.schedule_repo import ScheduleRepository
from app.repositories.shift_repo import ShiftRepository
from app.scheduling.cpsat_solver import CPSATSolver
from app.scheduling.domain import (
    AssignmentSpec,
    CapabilityWindow,
    DemandSpec,
    EmployeeSpec,
    ModuleWindow,
    RuleConfig,
    SchedulingSnapshot,
    ShiftSpec,
)
from app.scheduling.fingerprint import (
    compute_assignment_signature,
    compute_data_fingerprint,
    deserialize_snapshot,
    serialize_snapshot,
)
from app.scheduling.greedy_solver import GreedySolver
from app.scheduling.validator import RuleValidator, compute_ot_slices
from app.schemas.scheduling import (
    AssignmentPatchRequest,
    OptimizationRunCreate,
    ScheduleDiffItemOut,
    ScheduleDiffOut,
    SchedulePublishRequest,
    ScheduleValidationOut,
    ScheduleVersionDetailOut,
    ShortageOut,
    ValidationViolationOut,
)


class ScheduleViewModel:
    def assert_week_scope(self, actor: User, week_start: date) -> None:
        """A weekly version is atomic: a lead may mutate it only if every module is theirs."""
        if actor.role == UserRole.MANAGER:
            return
        if actor.role != UserRole.SHIFT_LEAD:
            raise ForbiddenError()
        module_ids = set(self.db.scalars(select(ShiftInstance.module_id).where(ShiftInstance.week_start == week_start)))
        owned = set(self.db.scalars(select(Module.id).where(Module.shift_lead_user_id == actor.id, Module.is_active.is_(True))))
        if not module_ids or None in module_ids or not module_ids <= owned:
            raise ForbiddenError("Lịch tuần gồm module ngoài phạm vi được giao; cần MANAGER xử lý lịch liên module.")

    def assert_version_scope(self, actor: User, version_id: UUID) -> None:
        version = self.sched_repo.get_schedule_version(version_id)
        if version is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        self.assert_week_scope(actor, version.week_start)

    def __init__(self, db: Session) -> None:
        self.db = db
        self.hr_repo = HRRepository(db)
        self.shift_repo = ShiftRepository(db)
        self.req_repo = RequestRepository(db)
        self.sched_repo = ScheduleRepository(db)
        self.ops_repo = OperationsRepository(db)
        self.validator = RuleValidator()
        self.settings = get_settings()

    # ---- Snapshot & Data Fingerprint (BR11, NFR10) ----
    def build_snapshot(
        self,
        week_start: date,
        *,
        mode: OptimizationMode = OptimizationMode.INITIAL,
        base_version_id: UUID | None = None,
        replan_at: datetime | None = None,
        exclude_ot_version_id: UUID | None = None,
        leave_request_id: UUID | None = None,
    ) -> tuple[SchedulingSnapshot, RuleVersion, str]:
        rv = self.sched_repo.get_active_rule_version()
        if rv is None:
            raise BusinessRuleError("ERR_NO_ACTIVE_RULE", "Chưa có phiên bản quy tắc nghiệp vụ hiệu lực.")

        rules = RuleConfig(
            min_rest_hours=rv.min_rest_hours,
            max_shifts_week=rv.max_shifts_week,
            max_hours_week=rv.max_hours_week,
            ot_daily_limit_minutes=rv.ot_daily_limit_minutes,
            ot_monthly_limit_minutes=rv.ot_monthly_limit_minutes,
            ot_yearly_limit_minutes=rv.ot_yearly_limit_minutes,
            ot_response_ttl_hours=rv.ot_response_ttl_hours,
            ot_min_lead_hours=rv.ot_min_lead_hours,
        )

        week_start_utc, week_end_utc = week_bounds_utc(week_start)
        boundary_start = week_start_utc - timedelta(hours=36)
        boundary_end = week_end_utc + timedelta(hours=36)

        active_emps = self.hr_repo.list_employees(status=EmployeeStatus.ACTIVE)
        week_end = week_start + timedelta(days=6)
        module_rows = list(self.db.scalars(select(EmployeeModule).where(
            EmployeeModule.valid_from <= week_end,
            (EmployeeModule.valid_to.is_(None) | (EmployeeModule.valid_to >= week_start)),
        )))
        modules_by_emp: dict[UUID, list[ModuleWindow]] = defaultdict(list)
        for membership in module_rows:
            modules_by_emp[membership.employee_id].append(ModuleWindow(
                module_id=membership.module_id,
                valid_from=membership.valid_from,
                valid_to=membership.valid_to,
            ))
        pos_caps = self.hr_repo.get_position_required_caps_map()
        shifts = self.shift_repo.list_shifts_for_week(week_start)
        demands = self.shift_repo.list_demands_for_week(week_start)
        work_plans = self.hr_repo.list_work_plans(week_start=week_start)
        approved_leaves = self.req_repo.list_leave_requests(
            status=LeaveStatus.APPROVED,
            overlap_start=boundary_start,
            overlap_end=boundary_end,
        )
        if leave_request_id is not None:
            proposed_leave = self.req_repo.get_leave_request(leave_request_id)
            if proposed_leave is None or proposed_leave.status not in (LeaveStatus.PENDING, LeaveStatus.APPROVED):
                raise BusinessRuleError("BR10", "Đơn nghỉ liên quan không còn hợp lệ.")
            if proposed_leave.end_at <= boundary_start or proposed_leave.start_at >= boundary_end:
                raise BusinessRuleError("BR10", "Đơn nghỉ không liên quan đến tuần lập lịch.")
            if all(leave.id != proposed_leave.id for leave in approved_leaves):
                approved_leaves.append(proposed_leave)
        prefs = self.req_repo.list_preferences(week_start=week_start)
        boundary_asgns = self.sched_repo.list_published_assignments_in_window(
            window_start=boundary_start,
            window_end=boundary_end,
            exclude_week=week_start,
        )
        current_published = self.sched_repo.get_published_version(week_start)
        committed_ot = self.ops_repo.get_committed_ot_by_employee_day(
            year=week_start.year,
            end_year=(week_start + timedelta(days=7)).year,
            exclude_version_id=current_published.id if current_published else exclude_ot_version_id,
        )

        wp_by_emp: dict[UUID, list[tuple[datetime, datetime]]] = defaultdict(list)
        for wp in work_plans:
            wp_by_emp[wp.employee_id].append((wp.start_at, wp.end_at))

        leaves_by_emp: dict[UUID, list[tuple[datetime, datetime]]] = defaultdict(list)
        for lv in approved_leaves:
            leaves_by_emp[lv.employee_id].append((lv.start_at, lv.end_at))

        boundary_by_emp: dict[UUID, list[tuple[datetime, datetime]]] = defaultdict(list)
        for ba in boundary_asgns:
            boundary_by_emp[ba.employee_id].append((ba.start_at, ba.end_at))

        emp_specs = tuple(
            EmployeeSpec(
                id=e.id,
                emp_code=e.emp_code,
                full_name=e.full_name,
                team_id=e.team_id,
                effective_from=e.effective_from,
                effective_to=e.effective_to,
                allowed_modules=tuple(modules_by_emp.get(e.id, [])),
                capabilities=tuple(
                    CapabilityWindow(
                        capability_id=c.capability_id,
                        valid_from=c.valid_from,
                        valid_to=c.valid_to,
                    )
                    for c in e.capabilities
                ),
                work_plan_intervals=tuple(wp_by_emp.get(e.id, [])),
                approved_leaves=tuple(leaves_by_emp.get(e.id, [])),
                boundary_assignments=tuple(boundary_by_emp.get(e.id, [])),
                committed_ot_by_day=dict(committed_ot.get(e.id, {})),
            )
            for e in active_emps
        )

        rotation = self.hr_repo.get_rotation_config("CYCLE_42D_4TEAMS")
        teams_by_code = {t.code: t.id for t in self.hr_repo.list_teams()}
        monthly_ids = {s.monthly_plan_id for s in shifts if s.monthly_plan_id is not None}
        monthly_map = {p.id: p for p in self.db.scalars(select(MonthlyWorkforcePlan).where(MonthlyWorkforcePlan.id.in_(monthly_ids)))} if monthly_ids else {}
        annual_ids = {p.annual_plan_id for p in monthly_map.values()}
        patterns = list(self.db.scalars(select(AnnualPlanRule).where(
            AnnualPlanRule.plan_id.in_(annual_ids),
            AnnualPlanRule.kind == "PATTERN",
            AnnualPlanRule.start_date <= week_start + timedelta(days=6),
            AnnualPlanRule.end_date >= week_start,
        ).order_by(AnnualPlanRule.priority.desc(), AnnualPlanRule.created_at.desc()))) if annual_ids else []
        rotation_ids = {r.rotation_config_id for r in patterns if r.rotation_config_id is not None}
        rotations = {r.id: r for r in self.db.scalars(select(RotationConfig).where(RotationConfig.id.in_(rotation_ids)))} if rotation_ids else {}

        def expected_team_id(shift) -> UUID | None:
            shift_rotation = rotation
            monthly = monthly_map.get(shift.monthly_plan_id)
            work_date = shift.start_at.astimezone(VN_TZ).date()
            if monthly:
                matching = next((r for r in patterns if
                    r.plan_id == monthly.annual_plan_id and r.start_date <= work_date <= r.end_date
                    and (r.shift_template_id is None or r.shift_template_id == shift.template_id)), None)
                if matching:
                    shift_rotation = rotations.get(matching.rotation_config_id)
            if not shift_rotation or not shift.template:
                return None
            return teams_by_code.get(rotation_team_code(
                work_date, shift_rotation.anchor_date, shift_rotation.cycle_days,
                shift_rotation.phase_rules, shift.template.shift_type.value,
            ))

        shift_specs = tuple(
            ShiftSpec(
                id=s.id,
                week_start=s.week_start,
                start_at=s.start_at,
                end_at=s.end_at,
                module_id=s.module_id,
                split_minutes=s.template.split_minutes if s.template else 360,
                duration_minutes=s.template.duration_minutes if s.template else 720,
                expected_team_id=expected_team_id(s),
            )
            for s in shifts
        )

        demand_specs = tuple(
            DemandSpec(
                shift_id=d.shift_id,
                position_id=d.position_id,
                position_code=d.position.code if d.position else "",
                required_count=d.required_count,
            )
            for d in demands
        )

        pref_map = {(p.employee_id, p.shift_id): p.preference_type for p in prefs}
        approved_ot_keys: list[tuple[UUID, UUID, UUID, int]] = []
        shift_ids = {s.id for s in shifts}
        if shift_ids:
            approved_ot = list(self.db.scalars(select(OvertimeRegistration).where(
                OvertimeRegistration.shift_id.in_(shift_ids),
                OvertimeRegistration.status == "APPROVED",
            )))
            for registration in approved_ot:
                approved_ot_keys.append(
                    (registration.employee_id, registration.shift_id, registration.position_id, int(registration.segment_no))
                )
                pref_map.setdefault((registration.employee_id, registration.shift_id), PreferenceType.PREFER)
        plan_ids = {s.monthly_plan_id for s in shifts if s.monthly_plan_id is not None}
        source_plan_revisions: list[tuple[str, int, int]] = []
        if plan_ids:
            for plan in self.db.scalars(select(MonthlyWorkforcePlan).where(MonthlyWorkforcePlan.id.in_(plan_ids))):
                annual = self.db.get(AnnualOperatingPlan, plan.annual_plan_id)
                source_plan_revisions.append((str(plan.id), plan.revision, annual.revision if annual else -1))

        base_asgn_specs: list[AssignmentSpec] = []
        if base_version_id is not None:
            base_ver = self.sched_repo.get_schedule_version(base_version_id)
            if base_ver is not None:
                base_asgn_specs = [self._to_assignment_spec(a) for a in base_ver.assignments]

        snapshot = SchedulingSnapshot(
            week_start=week_start,
            rules=rules,
            employees=emp_specs,
            position_required_caps=pos_caps,
            shifts=shift_specs,
            demands=demand_specs,
            preferences=pref_map,
            approved_ot_registrations=tuple(sorted(set(approved_ot_keys), key=lambda k: tuple(map(str, k)))),
            source_plan_revisions=tuple(sorted(source_plan_revisions)),
            base_assignments=tuple(base_asgn_specs),
            mode=mode,
            replan_at=replan_at,
        )
        fp_payload = serialize_snapshot(snapshot)
        fp_payload.pop("replan_at", None)
        fp_payload["rule_version_id"] = str(rv.id)
        fp_payload["demand_revisions"] = sorted((str(d.id), d.revision) for d in demands)
        fp_payload["work_plan_revisions"] = sorted((str(w.id), w.revision) for w in work_plans)
        fingerprint = compute_data_fingerprint(fp_payload)
        return snapshot, rv, fingerprint

    def _build_version_snapshot(self, ver: ScheduleVersion) -> tuple[SchedulingSnapshot, RuleVersion, str]:
        published = self.sched_repo.get_published_version(ver.week_start)
        if ver.status in (ScheduleStatus.DRAFT, ScheduleStatus.REVIEW) and (published.id if published else None) != ver.parent_version_id:
            raise ConflictError("Lịch công bố nguồn đã thay đổi; cần tạo lại bản nháp.")
        return self.build_snapshot(
            ver.week_start,
            mode=OptimizationMode.REPLAN if ver.parent_version_id else OptimizationMode.INITIAL,
            base_version_id=ver.parent_version_id,
            replan_at=now_utc() if ver.parent_version_id else None,
            exclude_ot_version_id=ver.id,
            leave_request_id=ver.leave_request_id,
        )

    # ---- Optimization Runs (FR05, FR07, D05) ----
    def create_optimization_run(
        self,
        actor: User,
        payload: OptimizationRunCreate,
        meta: RequestMeta,
        *,
        emergency_leave_trigger: bool = False,
    ) -> OptimizationRun:
        if emergency_leave_trigger:
            leave = self.req_repo.get_leave_request(payload.leave_request_id) if payload.leave_request_id else None
            employee = self.hr_repo.get_employee_by_user(actor.id)
            week_start_at, week_end_at = week_bounds_utc(payload.week_start)
            if (leave is None or employee is None or leave.employee_id != employee.id
                    or leave.leave_type != LeaveType.EMERGENCY or leave.status != LeaveStatus.APPROVED
                    or payload.mode != OptimizationMode.REPLAN
                    or leave.start_at >= week_end_at or leave.end_at <= week_start_at):
                raise ForbiddenError("Chỉ đơn nghỉ khẩn cấp đã ghi nhận mới được tự động tái lập lịch.")
        else:
            self.assert_week_scope(actor, payload.week_start)
        request_hash = compute_data_fingerprint(payload.model_dump(mode="json"))
        previous = None if emergency_leave_trigger else self.ops_repo.find_idempotency(actor.id, "optimization-runs", meta.idempotency_key, request_hash)
        if previous:
            run = self.sched_repo.get_optimization_run(UUID(previous.response_body["run_id"]))
            if run is None:
                raise ConflictError("Tác vụ tối ưu trước đó không còn tồn tại.")
            return run
        if payload.week_start.weekday() != 0:
            raise BusinessRuleError("BR01", "week_start bắt buộc phải là ngày Thứ Hai.")

        base_id = payload.base_version_id
        if payload.mode == OptimizationMode.REPLAN and base_id is None:
            pub = self.sched_repo.get_published_version(payload.week_start)
            base_id = pub.id if pub else None
        published = self.sched_repo.get_published_version(payload.week_start)
        if payload.mode == OptimizationMode.REPLAN and (published is None or base_id != published.id):
            raise BusinessRuleError("BR09", "Tái lập lịch cần phiên bản công bố hiện hành.")
        if payload.mode == OptimizationMode.INITIAL and published is not None:
            raise BusinessRuleError("BR09", "Tuần đã công bố lịch; hãy sử dụng tái lập lịch.")
        if payload.mode == OptimizationMode.INITIAL and base_id is not None:
            raise BusinessRuleError("BR09", "Lập lịch ban đầu không có phiên bản nguồn.")

        snapshot, rv, fp = self.build_snapshot(
            payload.week_start,
            mode=payload.mode,
            base_version_id=base_id,
            replan_at=now_utc() if payload.mode == OptimizationMode.REPLAN else None,
            leave_request_id=payload.leave_request_id,
        )
        if not snapshot.shifts or not snapshot.demands:
            raise BusinessRuleError("ERR_NO_DEMANDS", "Tuần này chưa được khởi tạo ca làm việc và định biên.")

        generated_plan_ids = {s.monthly_plan_id for s in self.shift_repo.list_shifts_for_week(payload.week_start) if s.monthly_plan_id is not None}
        monthly_plan_id = next(iter(generated_plan_ids)) if len(generated_plan_ids) == 1 else None

        run = OptimizationRun(
            week_start=payload.week_start,
            monthly_plan_id=monthly_plan_id,
            base_version_id=base_id,
            rule_version_id=rv.id,
            algorithm=payload.algorithm,
            mode=payload.mode,
            status=OptimizationStatus.RUNNING if payload.execute_sync else OptimizationStatus.QUEUED,
            locked_by="api-sync" if payload.execute_sync else None,
            locked_at=now_utc() if payload.execute_sync else None,
            started_at=now_utc() if payload.execute_sync else None,
            seed=payload.seed,
            snapshot_hash=fp,
            input_snapshot={
                "snapshot": serialize_snapshot(snapshot),
                "solver": {"algorithm": payload.algorithm.value, "seed": payload.seed, "time_limit_seconds": self.settings.solver_time_limit_seconds, "num_search_workers": 1},
                "leave_request_id": str(payload.leave_request_id) if payload.leave_request_id else None,
            },
            requested_by=actor.id,
        )
        self.sched_repo.add_optimization_run(run)
        if not emergency_leave_trigger:
            self.ops_repo.save_idempotency(actor.id, "optimization-runs", meta.idempotency_key, request_hash, 202, {"run_id": str(run.id)})
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="SCHEDULE_OPTIMIZED",
                entity_type="optimization_run",
                entity_id=run.id,
                after_state={
                    "week_start": payload.week_start.isoformat(),
                    "algorithm": payload.algorithm.value,
                    "mode": payload.mode.value,
                },
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()

        if payload.execute_sync:
            return self.execute_optimization_run(run.id, worker_id="api-sync")
        return run

    def execute_optimization_run(self, run_id: UUID, worker_id: str = "worker") -> OptimizationRun:
        run = self.sched_repo.get_optimization_run(run_id, for_update=True)
        if run is None:
            raise NotFoundError("Không tìm thấy job tối ưu.")

        now = now_utc()
        if run.status == OptimizationStatus.QUEUED:
            run.status = OptimizationStatus.RUNNING
            run.locked_by = worker_id
            run.locked_at = now
            run.started_at = now
            self.db.commit()
        elif run.status != OptimizationStatus.RUNNING or run.locked_by != worker_id:
            return run

        try:
            leave_id = UUID(run.input_snapshot["leave_request_id"]) if run.input_snapshot.get("leave_request_id") else None
            snapshot, rv, current_fp = self.build_snapshot(
                run.week_start,
                mode=run.mode,
                base_version_id=run.base_version_id,
                replan_at=run.started_at if run.mode == OptimizationMode.REPLAN else None,
                leave_request_id=leave_id,
            )

            # T17: Detect source data drift while queued/running
            if current_fp != run.snapshot_hash:
                run.status = OptimizationStatus.STALE
                run.error_message = "Dữ liệu nguồn đã thay đổi trong lúc chạy tối ưu."
                run.finished_at = now_utc()
                self.db.commit()
                return run

            run.input_snapshot = {**run.input_snapshot, "snapshot": serialize_snapshot(snapshot)}
            snapshot = deserialize_snapshot(run.input_snapshot["snapshot"])

            if run.algorithm == SolverAlgorithm.GREEDY:
                result = GreedySolver().solve(
                    snapshot,
                    time_limit_seconds=run.input_snapshot.get("solver", {}).get("time_limit_seconds", self.settings.solver_time_limit_seconds),
                )
            else:
                result = CPSATSolver().solve(
                    snapshot,
                    time_limit_seconds=run.input_snapshot.get("solver", {}).get("time_limit_seconds", self.settings.solver_time_limit_seconds),
                    seed=run.seed,
                )

            if result.outcome in (SolverOutcome.TIMEOUT, SolverOutcome.ERROR, SolverOutcome.INFEASIBLE):
                run.status = OptimizationStatus.FAILED
                run.solver_outcome = result.outcome
                run.runtime_ms = result.runtime_ms
                run.finished_at = now_utc()
                run.error_message = "Solver did not complete successfully."
                self.db.commit()
                return run

            # Refresh ORM identity-map before comparing current sources.
            self.db.flush()
            self.db.expire_all()
            self.sched_repo.lock_week(run.week_start)
            # Verify fingerprint again before committing draft (T17)
            _, _, post_fp = self.build_snapshot(run.week_start, mode=run.mode, base_version_id=run.base_version_id, leave_request_id=leave_id)
            published = self.sched_repo.get_published_version(run.week_start)
            if post_fp != run.snapshot_hash or (published.id if published else None) != run.base_version_id:
                run.status = OptimizationStatus.STALE
                run.error_message = "Dữ liệu nguồn đã thay đổi trước khi lưu kết quả."
                run.finished_at = now_utc()
                self.db.commit()
                return run

            # Create DRAFT schedule_version
            ver = ScheduleVersion(
                week_start=run.week_start,
                monthly_plan_id=run.monthly_plan_id,
                version_no=self.sched_repo.get_next_schedule_version_no(run.week_start),
                parent_version_id=run.base_version_id,
                leave_request_id=leave_id,
                rule_version_id=rv.id,
                status=ScheduleStatus.DRAFT,
                readiness=ScheduleReadiness.INVALID,
                data_fingerprint=current_fp,
                created_by=run.requested_by,
            )
            self.sched_repo.add_schedule_version(ver)

            orm_assignments = [
                Assignment(
                    version_id=ver.id,
                    module_id=next((s.module_id for s in snapshot.shifts if s.id == a.shift_id), None),
                    employee_id=a.employee_id,
                    shift_id=a.shift_id,
                    position_id=a.position_id,
                    slot_no=a.slot_no,
                    segment_no=a.segment_no,
                    is_split=a.is_split,
                    home_team_id=a.home_team_id,
                    assigned_team_id=a.assigned_team_id,
                    start_at=a.start_at,
                    end_at=a.end_at,
                    overtime_minutes=a.overtime_minutes,
                    is_locked=a.is_locked,
                )
                for a in result.assignments
            ]
            orm_shortages = [
                ScheduleShortage(
                    version_id=ver.id,
                    shift_id=sh.shift_id,
                    position_id=sh.position_id,
                    segment_no=sh.segment_no,
                    missing_count=sh.missing_count,
                    missing_minutes=sh.missing_minutes,
                    reason_code=sh.reason_code,
                )
                for sh in result.shortages
            ]
            self.sched_repo.replace_version_assignments_and_shortages(ver.id, orm_assignments, orm_shortages)

            # Sync OT requests & projected OT ledger (BR07)
            self._sync_ot_for_version(ver, snapshot, rv, actor_id=run.requested_by)

            # Independent validation (D06)
            report = self.validator.validate(snapshot, result.assignments)
            ver.readiness = self._compute_readiness(ver.id, report.is_valid, is_stale=False)

            run.target_version_id = ver.id
            run.status = OptimizationStatus.SUCCEEDED
            run.solver_outcome = result.outcome
            run.runtime_ms = result.runtime_ms
            run.metrics = result.metrics
            run.finished_at = now_utc()
            self.db.commit()
            return run
        except Exception as exc:
            self.db.rollback()
            run_reload = self.sched_repo.get_optimization_run(run_id)
            if run_reload is not None:
                run_reload.status = OptimizationStatus.FAILED
                run_reload.solver_outcome = SolverOutcome.ERROR
                run_reload.error_message = f"Không thể lưu kết quả tối ưu ({type(exc).__name__})."
                run_reload.finished_at = now_utc()
                self.ops_repo.notify_admins(
                    notif_type="SOLVER_JOB_FAILED",
                    title=f"Lỗi kỹ thuật worker tối ưu tuần {run_reload.week_start}",
                    body=f"Job {run_reload.id} ({run_reload.algorithm.value}) thất bại. Xem nhật ký kỹ thuật.",
                    payload={"run_id": str(run_reload.id), "algorithm": run_reload.algorithm.value},
                )
                self.db.commit()
                return run_reload
            raise

    # ---- Schedule Queries, Manual Edit, Diff, Validate, Publish ----
    def list_schedules(self, week_start: date | None = None) -> list[ScheduleVersion]:
        return self.sched_repo.list_schedule_versions(week_start=week_start)

    def list_optimization_runs(self, limit: int = 100) -> list[OptimizationRun]:
        return self.sched_repo.list_optimization_runs(limit=limit)

    def list_runs_for_actor(self, actor: User, limit: int = 100):
        runs = self.list_optimization_runs(limit)
        if actor.role != UserRole.SHIFT_LEAD:
            return runs
        scoped = []
        for run in runs:
            try:
                self.assert_week_scope(actor, run.week_start)
                scoped.append(run)
            except ForbiddenError:
                continue
        return scoped

    def list_schedules_for_actor(self, actor: User, week_start: date | None = None):
        rows = self.list_schedules(week_start)
        if actor.role in {UserRole.SHIFT_LEAD, UserRole.TEAM_LEAD}:
            rows = [self.get_schedule(actor, row.id) for row in rows]
            rows = [row for row in rows if row.assignment_count or
                    (actor.role == UserRole.SHIFT_LEAD and row.shortage_count)]
        return rows

    def diff_for_actor(self, actor: User, version_id: UUID, compare_to: UUID):
        result = self.diff_schedules(version_id, compare_to)
        if actor.role in {UserRole.SHIFT_LEAD, UserRole.TEAM_LEAD}:
            allowed = {(a.employee_id, a.shift_id) for key in (version_id, compare_to)
                       for a in self.get_schedule(actor, key).assignments}
            result.items = [item for item in result.items if (item.employee_id, item.shift_id) in allowed]
            result.changed_count = len(result.items)
        return result

    def delete_draft(self, actor: User, version_id: UUID, meta: RequestMeta) -> None:
        self.assert_version_scope(actor, version_id)
        ver = self.sched_repo.get_schedule_version(version_id, for_update=True)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        if ver.status != ScheduleStatus.DRAFT:
            raise BusinessRuleError("BR08", "Chỉ được phép xóa bản nháp (DRAFT), không được xóa lịch đã công bố.")
        self.sched_repo.delete_schedule_version(ver)
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="DRAFT_DELETED",
                entity_type="schedule_version",
                entity_id=version_id,
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()

    def list_candidates(
        self,
        version_id: UUID,
        shift_id: UUID,
        position_id: UUID,
        start_at: datetime,
        end_at: datetime,
        exclude_assignment_ids: set[UUID] | None = None,
    ) -> list[dict]:
        ver = self.sched_repo.get_schedule_version(version_id)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        snapshot, _, _ = self._build_version_snapshot(ver)
        shift_map = {s.id: s for s in snapshot.shifts}
        shift = shift_map.get(shift_id)
        if shift is None:
            raise NotFoundError("Không tìm thấy ca làm việc.")

        excl = exclude_assignment_ids or set()
        kept_specs = [self._to_assignment_spec(a) for a in ver.assignments if a.id not in excl]
        segment_pairs = [(p, *segment_bounds(shift.start_at, shift.split_minutes, shift.duration_minutes, p)) for p in (1, 2)]
        requested = [(p, s, e) for p, s, e in segment_pairs if start_at <= s and e <= end_at]
        if not requested or requested[0][1] != start_at or requested[-1][2] != end_at:
            raise BusinessRuleError("BR01", "Khoảng thời gian phải khớp một hoặc hai đoạn ca.")
        required = next((d.required_count for d in snapshot.demands if d.shift_id == shift_id and d.position_id == position_id), 0)
        occupied = {(a.slot_no, a.segment_no) for a in kept_specs if a.shift_id == shift_id and a.position_id == position_id}
        slot = next((n for n in range(1, required + 1) if all((n,p) not in occupied for p,_,_ in requested)), None)
        if slot is None:
            return []
        candidates: list[dict] = []

        for emp in snapshot.employees:
            ot_mins, _ = compute_ot_slices(emp, start_at, end_at)
            trials = [AssignmentSpec(
                employee_id=emp.id,
                shift_id=shift_id,
                position_id=position_id,
                slot_no=slot,
                segment_no=p,
                start_at=s,
                end_at=e,
                home_team_id=emp.team_id,
                assigned_team_id=shift.expected_team_id or emp.team_id,
                overtime_minutes=compute_ot_slices(emp,s,e)[0],
                is_split=len(requested)==1,
                is_locked=False,
            ) for p,s,e in requested]
            report = self.validator.validate(snapshot, [*kept_specs, *trials])
            emp_violations = [
                {"code": v.code, "message": v.message}
                for v in report.violations
                if str(emp.id) == str(v.details.get("employee_id", ""))
            ]
            pref = snapshot.preferences.get((emp.id, shift_id))
            candidates.append(
                {
                    "employee_id": emp.id,
                    "eligible": len(emp_violations) == 0,
                    "overtime_minutes": ot_mins,
                    "same_team": shift.expected_team_id is None or emp.team_id == shift.expected_team_id,
                    "preferred": pref is not None and pref.value == "PREFER",
                    "violations": emp_violations,
                }
            )
        candidates.sort(key=lambda c: (not c["eligible"], c["overtime_minutes"], not c["same_team"], not c["preferred"]))
        return candidates

    def request_overtime_consents(
        self,
        actor: User,
        version_id: UUID,
        meta: RequestMeta,
    ) -> tuple[ScheduleVersion, list[OvertimeRequest]]:
        ver = self.sched_repo.get_schedule_version(version_id, for_update=True)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        if ver.status != ScheduleStatus.DRAFT:
            raise BusinessRuleError("BR07", "Chỉ có thể gửi đề nghị OT trên bản nháp DRAFT.")
        snapshot, rv, current_fp = self._build_version_snapshot(ver)
        self._sync_ot_for_version(ver, snapshot, rv, actor_id=actor.id)
        self._validate_version_internal(ver, snapshot, current_fp)
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="OVERTIME_REQUESTS_DISPATCHED",
                entity_type="schedule_version",
                entity_id=ver.id,
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        ot_reqs = self.ops_repo.list_overtime_requests(version_id=ver.id)
        return ver, ot_reqs

    def publish_batch(
        self,
        actor: User,
        version_items: list[tuple[UUID, int]],
        leave_request_id: UUID | None,
        meta: RequestMeta,
        *,
        commit: bool = True,
    ) -> list[ScheduleVersion]:
        """Atomic multi-week publication (+ optional leave approval) in ONE ACID transaction (BR10, T06)."""
        now = now_utc()
        request_hash = compute_data_fingerprint({"versions": sorted((str(vid), rev) for vid, rev in version_items), "leave_request_id": str(leave_request_id) if leave_request_id else None})
        key = meta.idempotency_key if commit else None
        previous = self.ops_repo.find_idempotency(actor.id, "schedules/publish", key, request_hash)
        if previous:
            prior = [self.sched_repo.get_schedule_version(UUID(vid)) for vid in previous.response_body["version_ids"]]
            if any(ver is None for ver in prior):
                raise ConflictError("Phiên bản công bố trước đó không còn tồn tại.")
            return prior
        if not version_items or len({vid for vid, _ in version_items}) != len(version_items):
            raise BusinessRuleError("BR10", "Danh sách phiên bản công bố phải khác rỗng và không trùng lặp.")
        versions: list[ScheduleVersion] = []
        for vid, expected_rev in sorted(version_items, key=lambda x: str(x[0])):
            ver = self.sched_repo.get_schedule_version(vid, for_update=True)
            if ver is None:
                raise NotFoundError(f"Không tìm thấy phiên bản lịch {vid}.")
            if ver.revision != expected_rev:
                raise ConflictError("Bản nháp đã bị thay đổi đồng thời (409 Conflict).")
            if ver.status != ScheduleStatus.REVIEW:
                raise BusinessRuleError("BR08", f"Phiên bản lịch {vid} không ở trạng thái DRAFT.")
            versions.append(ver)
        if len({ver.week_start for ver in versions}) != len(versions):
            raise BusinessRuleError("BR10", "Chỉ được công bố một phiên bản cho mỗi tuần.")
        for week_start in sorted({ver.week_start for ver in versions}):
            self.sched_repo.lock_week(week_start)
        if any(ver.leave_request_id != leave_request_id for ver in versions):
            raise BusinessRuleError("BR10", "Bản nháp không thuộc đúng đơn nghỉ được chọn.")

        leave_obj = None
        if leave_request_id is not None:
            leave_obj = self.req_repo.get_leave_request(leave_request_id)
            if leave_obj is None:
                raise NotFoundError("Không tìm thấy đơn nghỉ phép liên quan.")
            if leave_obj.status not in (LeaveStatus.PENDING, LeaveStatus.APPROVED):
                raise BusinessRuleError("BR10", "Đơn nghỉ không còn hợp lệ.")
            affected_weeks = {
                a.version.week_start for a in self.sched_repo.list_published_assignments_in_window(
                    window_start=leave_obj.start_at, window_end=leave_obj.end_at
                ) if a.employee_id == leave_obj.employee_id
            }
            if not affected_weeks.issubset({ver.week_start for ver in versions}):
                raise BusinessRuleError("BR10", "Thiếu bản nháp thay thế cho tuần bị ảnh hưởng.")
            if leave_obj.status == LeaveStatus.PENDING:
                leave_obj.status = LeaveStatus.APPROVED
                leave_obj.reviewer_id = actor.id
                leave_obj.reviewed_at = now
                self.db.flush()
                employee = self.hr_repo.get_employee(leave_obj.employee_id)
                if employee and employee.user_id:
                    self.ops_repo.add_notification(Notification(
                        user_id=employee.user_id, type="LEAVE_DECISION",
                        title="Đơn nghỉ đã được duyệt", body="Lịch thay thế đã được chuẩn bị để công bố.",
                        payload={"leave_request_id": str(leave_obj.id)},
                    ))
                self.ops_repo.add_audit_log(AuditLog(
                    actor_user_id=actor.id, audit_scope=AuditScope.SCHEDULING,
                    action="LEAVE_DECISION_RECORDED", entity_type="leave_request", entity_id=leave_obj.id,
                    before_state={"status": LeaveStatus.PENDING.value}, after_state={"status": LeaveStatus.APPROVED.value},
                    request_id=meta.request_id, ip_address=meta.ip_address, user_agent=meta.user_agent,
                ))

        batch = PublicationBatch(
            leave_request_id=leave_request_id,
            published_by=actor.id,
        )
        self.sched_repo.add_publication_batch(batch)

        try:
            validated = []
            for ver in versions:
                snapshot, _, current_fp = self._build_version_snapshot(ver)
                validation = self._validate_version_internal(ver, snapshot, current_fp)
                if validation.readiness != ScheduleReadiness.READY:
                    raise BusinessRuleError(
                        "BR08",
                        f"Bản nháp tuần {ver.week_start} chưa đạt READY ({validation.readiness.value}). Đã rollback toàn bộ.",
                        details={"week_start": ver.week_start.isoformat(), "readiness": validation.readiness.value},
                    )
                validated.append((ver, snapshot))
            for ver, snapshot in validated:
                self._commit_single_publish(actor, ver, batch, meta, snapshot=snapshot)
            self.db.flush()
            # Check adjacent replacement weeks together before transaction commit.
            for ver in versions:
                snapshot, _, _ = self._build_version_snapshot(ver)
                report = self.validator.validate(snapshot, [self._to_assignment_spec(a) for a in ver.assignments])
                if not report.is_valid:
                    raise BusinessRuleError("BR10", "Lịch thay thế nhiều tuần chưa hợp lệ khi kiểm tra chung.")
            if commit:
                self.ops_repo.save_idempotency(actor.id, "schedules/publish", key, request_hash, 200, {"version_ids": [str(ver.id) for ver in versions]})
                self.db.commit()
        except Exception:
            self.db.rollback()
            raise
        return versions

    def get_schedule(self, actor: User, version_id: UUID) -> ScheduleVersionDetailOut:
        ver = self.sched_repo.get_schedule_version(version_id)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        detail = ScheduleVersionDetailOut.model_validate(ver)
        if actor.role == UserRole.SHIFT_LEAD:
            owned = set(self.db.scalars(select(Module.id).where(Module.shift_lead_user_id == actor.id, Module.is_active.is_(True))))
            shifts = set(self.db.scalars(select(ShiftInstance.id).where(ShiftInstance.module_id.in_(owned))))
            detail.assignments = [a for a in detail.assignments if a.shift_id in shifts]
            detail.shortages = [s for s in detail.shortages if s.shift_id in shifts]
            detail.assignment_count = len(detail.assignments)
            detail.shortage_count = len(detail.shortages)
        if actor.role == UserRole.TEAM_LEAD:
            team_ids = {t.id for t in self.hr_repo.get_teams_by_lead(actor.id)}
            detail.assignments = [
                a for a in detail.assignments if a.home_team_id in team_ids or a.assigned_team_id in team_ids
            ]
            detail.assignment_count = len(detail.assignments)
            visible_shifts = {a.shift_id for a in detail.assignments}
            detail.shortages = [s for s in detail.shortages if s.shift_id in visible_shifts]
            detail.shortage_count = len(detail.shortages)
        return detail

    def get_my_published_schedule(self, actor: User, week_start: date) -> list[Assignment]:
        emp = self.hr_repo.get_employee_by_user(actor.id)
        if emp is None:
            return []
        pub = self.sched_repo.get_published_version(week_start)
        if pub is None:
            return []
        return [a for a in pub.assignments if a.employee_id == emp.id]

    def patch_assignments(
        self,
        actor: User,
        version_id: UUID,
        payload: AssignmentPatchRequest,
        meta: RequestMeta,
    ) -> ScheduleValidationOut:
        self.assert_version_scope(actor, version_id)
        ver = self.sched_repo.get_schedule_version(version_id, for_update=True)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        if ver.status != ScheduleStatus.DRAFT:
            raise BusinessRuleError("BR08", "Chỉ được chỉnh sửa trên phiên bản lịch DRAFT.")
        if ver.revision != payload.revision:
            raise ConflictError("Bản nháp đã bị thay đổi bởi thao tác khác (revision không khớp).")

        emp_map = {e.id: e for e in self.hr_repo.list_employees(status=EmployeeStatus.ACTIVE)}
        shift_map = {s.id: s for s in self.shift_repo.list_shifts_for_week(ver.week_start)}

        # Delete requested assignments (block locked ones per BR09)
        delete_ids = set(payload.delete_assignment_ids)
        kept: list[Assignment] = []
        for a in ver.assignments:
            if a.id in delete_ids:
                if a.is_locked:
                    raise BusinessRuleError("BR09", "Không được xóa phân công của ca đã bắt đầu.")
                self.db.delete(a)
            else:
                kept.append(a)
        self.db.flush()

        # Apply upserts
        for item in payload.upserts:
            emp = emp_map.get(item.employee_id)
            shift = shift_map.get(item.shift_id)
            if emp is None or shift is None:
                raise BusinessRuleError("BR02", "Nhân viên hoặc ca làm việc không hợp lệ.")
            seg_s, seg_e = segment_bounds(
                shift.start_at,
                shift.template.split_minutes if shift.template else 360,
                shift.template.duration_minutes if shift.template else 720,
                item.segment_no,
            )
            new_asgn = Assignment(
                version_id=ver.id,
                module_id=shift.module_id,
                employee_id=emp.id,
                shift_id=shift.id,
                position_id=item.position_id,
                slot_no=item.slot_no,
                segment_no=item.segment_no,
                is_split=item.is_split,
                home_team_id=emp.team_id,
                assigned_team_id=emp.team_id,
                start_at=seg_s,
                end_at=seg_e,
                overtime_minutes=0,
                is_locked=False,
            )
            self.db.add(new_asgn)
        self.db.flush()

        ver.revision += 1
        self.db.flush()
        self.db.refresh(ver)

        snapshot, rv, current_fp = self._build_version_snapshot(ver)
        emp_spec_map = {e.id: e for e in snapshot.employees}
        shift_spec_map = {s.id: s for s in snapshot.shifts}
        for a in ver.assignments:
            sh_spec = shift_spec_map.get(a.shift_id)
            if sh_spec is not None:
                a.module_id = sh_spec.module_id
                if sh_spec.expected_team_id is not None:
                    a.assigned_team_id = sh_spec.expected_team_id
            if a.employee_id in emp_spec_map:
                ot_m, _ = compute_ot_slices(emp_spec_map[a.employee_id], a.start_at, a.end_at)
                a.overtime_minutes = ot_m

        self._sync_ot_for_version(ver, snapshot, rv, actor_id=actor.id)
        ver.data_fingerprint = current_fp

        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="ASSIGNMENT_UPDATED",
                entity_type="schedule_version",
                entity_id=ver.id,
                after_state={"revision": ver.revision},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        validation = self._validate_version_internal(ver, snapshot, current_fp)
        if validation.violations:
            self.db.rollback()
            raise BusinessRuleError(
                "ERR_INVALID_ASSIGNMENTS",
                "Phân công vi phạm quy tắc nghiệp vụ.",
                details=[v.model_dump(mode="json") for v in validation.violations],
            )
        self.db.commit()
        return validation

    def validate_schedule(self, version_id: UUID) -> ScheduleValidationOut:
        ver = self.sched_repo.get_schedule_version(version_id, for_update=True)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        snapshot, _, current_fp = self._build_version_snapshot(ver)
        result = self._validate_version_internal(ver, snapshot, current_fp)
        self.db.commit()
        return result

    def submit_review(
        self, actor: User, version_id: UUID, payload: SchedulePublishRequest, meta: RequestMeta,
    ) -> ScheduleVersion:
        self.assert_version_scope(actor, version_id)
        ver = self.sched_repo.get_schedule_version(version_id, for_update=True)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        if ver.revision != payload.revision:
            raise ConflictError("Bản nháp đã được thay đổi đồng thời (409 Conflict).")
        if ver.status != ScheduleStatus.DRAFT:
            raise BusinessRuleError("BR08", "Chỉ bản nháp mới có thể gửi kiểm tra.")
        snapshot, _, current_fp = self._build_version_snapshot(ver)
        result = self._validate_version_internal(ver, snapshot, current_fp)
        if result.readiness != ScheduleReadiness.READY:
            self.db.commit()
            raise BusinessRuleError("BR08", f"Lịch chưa sẵn sàng: {result.readiness.value}.")
        ver.status = ScheduleStatus.REVIEW
        ver.revision += 1
        self.ops_repo.add_audit_log(AuditLog(
            actor_user_id=actor.id, audit_scope=AuditScope.SCHEDULING,
            action="SCHEDULE_SUBMITTED_FOR_REVIEW", entity_type="schedule_version", entity_id=ver.id,
            before_state={"status": ScheduleStatus.DRAFT.value},
            after_state={"status": ScheduleStatus.REVIEW.value},
            request_id=meta.request_id, ip_address=meta.ip_address, user_agent=meta.user_agent,
        ))
        self.db.commit()
        self.db.refresh(ver)
        return ver

    def diff_schedules(self, version_id: UUID, compare_to_id: UUID) -> ScheduleDiffOut:
        v1 = self.sched_repo.get_schedule_version(version_id)
        v2 = self.sched_repo.get_schedule_version(compare_to_id)
        if v1 is None or v2 is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch để so sánh.")

        def key_fn(a: Assignment):
            return (a.employee_id, a.shift_id, a.position_id, a.slot_no, a.segment_no)
        map1 = {key_fn(a): a for a in v1.assignments}
        map2 = {key_fn(a): a for a in v2.assignments}

        items: list[ScheduleDiffItemOut] = []
        for k, a in map1.items():
            if k not in map2:
                items.append(
                    ScheduleDiffItemOut(
                        change_type="ADDED",
                        employee_id=a.employee_id,
                        shift_id=a.shift_id,
                        position_id=a.position_id,
                        slot_no=a.slot_no,
                        segment_no=a.segment_no,
                        start_at=a.start_at,
                        end_at=a.end_at,
                    )
                )
        for k, a in map2.items():
            if k not in map1:
                items.append(
                    ScheduleDiffItemOut(
                        change_type="REMOVED",
                        employee_id=a.employee_id,
                        shift_id=a.shift_id,
                        position_id=a.position_id,
                        slot_no=a.slot_no,
                        segment_no=a.segment_no,
                        start_at=a.start_at,
                        end_at=a.end_at,
                    )
                )
        return ScheduleDiffOut(
            version_id=version_id,
            compare_to_id=compare_to_id,
            changed_count=len(items),
            items=items,
        )

    def publish_schedule(
        self,
        actor: User,
        version_id: UUID,
        payload: SchedulePublishRequest,
        meta: RequestMeta,
    ) -> ScheduleVersion:
        return self.publish_batch(actor, [(version_id, payload.revision)], None, meta)[0]

    def publish_multi_week_atomic(
        self,
        *,
        actor: User,
        version_ids: list[UUID],
        required_weeks: list[date],
        leave_request_id: UUID,
        meta: RequestMeta,
    ) -> list[ScheduleVersion]:
        items = []
        covered = set()
        for vid in sorted(version_ids):
            ver = self.sched_repo.get_schedule_version(vid, for_update=True)
            if ver is None:
                raise NotFoundError("Không tìm thấy bản nháp thay thế.")
            if ver.status == ScheduleStatus.DRAFT:
                snapshot, _, current_fp = self._build_version_snapshot(ver)
                validation = self._validate_version_internal(ver, snapshot, current_fp)
                if validation.readiness != ScheduleReadiness.READY:
                    raise BusinessRuleError("BR08", "Bản nháp thay thế chưa sẵn sàng để công bố.")
                ver.status = ScheduleStatus.REVIEW
                ver.revision += 1
                self.ops_repo.add_audit_log(AuditLog(
                    actor_user_id=actor.id, audit_scope=AuditScope.SCHEDULING,
                    action="SCHEDULE_SUBMITTED_FOR_REVIEW", entity_type="schedule_version", entity_id=ver.id,
                    before_state={"status": ScheduleStatus.DRAFT.value},
                    after_state={"status": ScheduleStatus.REVIEW.value},
                    request_id=meta.request_id, ip_address=meta.ip_address, user_agent=meta.user_agent,
                ))
            items.append((ver.id, ver.revision))
            covered.add(ver.week_start)
        if not set(required_weeks).issubset(covered):
            raise BusinessRuleError("BR10", "Thiếu bản nháp thay thế cho tuần bị ảnh hưởng.")
        return self.publish_batch(actor, items, leave_request_id, meta, commit=False)

    # ---- Internal helpers ----
    def _commit_single_publish(
        self,
        actor: User,
        ver: ScheduleVersion,
        batch: PublicationBatch,
        meta: RequestMeta,
        *,
        snapshot: SchedulingSnapshot | None = None,
    ) -> None:
        now = now_utc()
        old_pub = self.sched_repo.get_published_version(ver.week_start)
        if old_pub is not None and old_pub.id != ver.id:
            old_pub.status = ScheduleStatus.SUPERSEDED
            self.db.flush()

        ver.status = ScheduleStatus.PUBLISHED
        ver.readiness = ScheduleReadiness.READY
        ver.publication_batch_id = batch.id
        ver.published_by = actor.id
        ver.published_at = now
        ver.revision += 1

        # Commit projected OT ledger entries & batch-load employees (eliminates N+1 queries)
        if snapshot is None:
            snapshot, _, _ = self._build_version_snapshot(ver)
        emp_spec_map = {e.id: e for e in snapshot.employees}
        emp_orm_map = {e.id: e for e in self.hr_repo.list_employees()}

        committed_entries: list[OvertimeLedger] = []
        notified_users: set[UUID] = set()
        for a in ver.assignments:
            if a.employee_id in emp_spec_map and a.overtime_minutes > 0:
                _, slices = compute_ot_slices(emp_spec_map[a.employee_id], a.start_at, a.end_at)
                for cal_day, mins in slices.items():
                    committed_entries.append(
                        OvertimeLedger(
                            employee_id=a.employee_id,
                            source=OTLedgerSource.SCHEDULE_ASSIGNMENT,
                            version_id=ver.id,
                            assignment_id=a.id,
                            calendar_date=cal_day,
                            ot_minutes=mins,
                            status=OTLedgerStatus.COMMITTED,
                        )
                    )
            emp_orm = emp_orm_map.get(a.employee_id)
            if emp_orm and emp_orm.user_id and emp_orm.user_id not in notified_users:
                notified_users.add(emp_orm.user_id)
                self.ops_repo.add_notification(
                    Notification(
                        user_id=emp_orm.user_id,
                        type="SCHEDULE_PUBLISHED",
                        title=f"Lịch làm việc tuần {ver.week_start} đã được công bố",
                        body="Vui lòng kiểm tra ca làm việc cá nhân của bạn.",
                        payload={"version_id": str(ver.id), "week_start": ver.week_start.isoformat()},
                    )
                )

        self.ops_repo.replace_version_ot_ledger(ver.id, committed_entries)
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="SCHEDULE_PUBLISHED",
                entity_type="schedule_version",
                entity_id=ver.id,
                after_state={"week_start": ver.week_start.isoformat(), "version_no": ver.version_no},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )

    def _sync_ot_for_version(
        self,
        ver: ScheduleVersion,
        snapshot: SchedulingSnapshot,
        rv: RuleVersion,
        *,
        actor_id: UUID | None,
    ) -> None:
        now = now_utc()
        existing_ot = self.ops_repo.list_overtime_requests(version_id=ver.id)
        existing_by_asgn = {
            r.assignment_id: r
            for r in existing_ot
            if r.status in (OTRequestStatus.PENDING, OTRequestStatus.ACCEPTED)
        }
        emp_map = {e.id: e for e in snapshot.employees}
        emp_orm_map = {e.id: e for e in self.hr_repo.list_employees()}
        projected_entries: list[OvertimeLedger] = []

        for a in ver.assignments:
            if a.overtime_minutes <= 0:
                if a.id in existing_by_asgn:
                    existing_by_asgn[a.id].status = OTRequestStatus.CANCELLED
                continue

            sig = compute_assignment_signature(
                assignment_id=a.id,
                shift_id=a.shift_id,
                start_at=a.start_at,
                end_at=a.end_at,
                position_id=a.position_id,
            )
            cur_req = existing_by_asgn.get(a.id)
            if cur_req is not None and cur_req.assignment_signature_hash == sig and cur_req.employee_id == a.employee_id and cur_req.ot_minutes == a.overtime_minutes:
                pass  # unchanged assignment keeps its OT request
            else:
                if cur_req is not None:
                    cur_req.status = OTRequestStatus.CANCELLED  # BR07 & T14
                ttl_deadline = now + timedelta(hours=rv.ot_response_ttl_hours)
                shift_deadline = a.start_at - timedelta(hours=rv.ot_min_lead_hours)
                expires_at = min(ttl_deadline, shift_deadline)
                self.ops_repo.add_overtime_request(
                    OvertimeRequest(
                        version_id=ver.id,
                        assignment_id=a.id,
                        employee_id=a.employee_id,
                        ot_minutes=a.overtime_minutes,
                        assignment_signature_hash=sig,
                        status=OTRequestStatus.PENDING if expires_at > now else OTRequestStatus.EXPIRED,
                        expires_at=expires_at,
                        created_by=actor_id,
                    )
                )
                emp_orm = emp_orm_map.get(a.employee_id)
                if emp_orm and emp_orm.user_id:
                    self.ops_repo.add_notification(
                        Notification(
                            user_id=emp_orm.user_id,
                            type="OT_REQUEST",
                            title="Bạn có đề nghị làm thêm giờ (OT) mới",
                            body=f"Thời lượng OT: {a.overtime_minutes} phút. Vui lòng phản hồi trước hạn.",
                            payload={"version_id": str(ver.id), "assignment_id": str(a.id)},
                        )
                    )

            if a.employee_id in emp_map:
                _, slices = compute_ot_slices(emp_map[a.employee_id], a.start_at, a.end_at)
                for cal_day, mins in slices.items():
                    projected_entries.append(
                        OvertimeLedger(
                            employee_id=a.employee_id,
                            source=OTLedgerSource.SCHEDULE_ASSIGNMENT,
                            version_id=ver.id,
                            assignment_id=a.id,
                            calendar_date=cal_day,
                            ot_minutes=mins,
                            status=OTLedgerStatus.PROJECTED,
                        )
                    )

        self.ops_repo.replace_version_ot_ledger(ver.id, projected_entries)

    def _validate_version_internal(
        self,
        ver: ScheduleVersion,
        snapshot: SchedulingSnapshot,
        current_fp: str,
    ) -> ScheduleValidationOut:
        now = now_utc()
        # Expire overdue PENDING OT requests
        ot_reqs = self.ops_repo.list_overtime_requests(version_id=ver.id)
        for r in ot_reqs:
            if r.status == OTRequestStatus.PENDING and r.expires_at <= now:
                r.status = OTRequestStatus.EXPIRED

        specs = [self._to_assignment_spec(a) for a in ver.assignments]
        report = self.validator.validate(snapshot, specs)

        # Persist updated shortages
        ver.shortages.clear()
        self.db.flush()
        for sh in report.shortages:
            ver.shortages.append(
                ScheduleShortage(
                    version_id=ver.id,
                    shift_id=sh.shift_id,
                    position_id=sh.position_id,
                    segment_no=sh.segment_no,
                    missing_count=sh.missing_count,
                    missing_minutes=sh.missing_minutes,
                    reason_code=sh.reason_code,
                )
            )
        self.db.flush()

        is_stale = ver.data_fingerprint != current_fp or ver.rule_version_id != self.sched_repo.get_active_rule_version().id
        pending_ot = sum(1 for r in ot_reqs if r.status == OTRequestStatus.PENDING)
        bad_ot = sum(1 for r in ot_reqs if r.status in (OTRequestStatus.REJECTED, OTRequestStatus.EXPIRED))
        readiness = self._compute_readiness(ver.id, report.is_valid, is_stale=is_stale)
        ver.readiness = readiness

        return ScheduleValidationOut(
            version_id=ver.id,
            readiness=readiness,
            is_valid=report.is_valid and bad_ot == 0,
            stale=is_stale,
            pending_ot_count=pending_ot,
            rejected_or_expired_ot_count=bad_ot,
            total_missing_minutes=report.total_missing_minutes,
            total_ot_minutes=report.total_ot_minutes,
            violations=[
                ValidationViolationOut(code=v.code, message=v.message, details=v.details)
                for v in report.violations
            ],
            shortages=[ShortageOut.model_validate(s) for s in ver.shortages],
        )

    def _compute_readiness(self, version_id: UUID, rules_and_coverage_ok: bool, *, is_stale: bool) -> ScheduleReadiness:
        if is_stale:
            return ScheduleReadiness.STALE
        if not rules_and_coverage_ok:
            return ScheduleReadiness.INVALID
        ver = self.sched_repo.get_schedule_version(version_id)
        if ver is None:
            return ScheduleReadiness.INVALID
        ot_reqs = self.ops_repo.list_overtime_requests(version_id=version_id)
        waiting = False
        for assignment in ver.assignments:
            if assignment.overtime_minutes <= 0:
                continue
            signature = compute_assignment_signature(
                assignment_id=assignment.id,
                shift_id=assignment.shift_id,
                start_at=assignment.start_at,
                end_at=assignment.end_at,
                position_id=assignment.position_id,
            )
            matching = [
                r for r in ot_reqs
                if r.assignment_id == assignment.id
                and r.assignment_signature_hash == signature
                and r.employee_id == assignment.employee_id
                and r.ot_minutes == assignment.overtime_minutes
                and r.status != OTRequestStatus.CANCELLED
            ]
            if not matching or any(r.status in (OTRequestStatus.REJECTED, OTRequestStatus.EXPIRED) for r in matching):
                return ScheduleReadiness.INVALID
            if not any(r.status == OTRequestStatus.ACCEPTED for r in matching):
                waiting = True
        if waiting:
            return ScheduleReadiness.WAITING_OT
        return ScheduleReadiness.READY

    @staticmethod
    def _to_assignment_spec(a: Assignment) -> AssignmentSpec:
        return AssignmentSpec(
            employee_id=a.employee_id,
            shift_id=a.shift_id,
            position_id=a.position_id,
            slot_no=a.slot_no,
            segment_no=a.segment_no,
            start_at=a.start_at,
            end_at=a.end_at,
            home_team_id=a.home_team_id,
            assigned_team_id=a.assigned_team_id,
            overtime_minutes=a.overtime_minutes,
            is_split=a.is_split,
            is_locked=a.is_locked,
        )

from typing import Any
from uuid import UUID

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import now_utc, week_bounds_utc
from app.models.enums import (
    AuditScope,
    LeaveStatus,
    LeaveType,
    OptimizationMode,
    OptimizationStatus,
    ScheduleReadiness,
    ScheduleStatus,
    SolverAlgorithm,
    SolverOutcome,
)
from app.models.identity import User
from app.models.operations import AuditLog, OvertimeRequest
from app.models.scheduling import (
    Assignment,
    OptimizationRun,
    ScheduleShortage,
    ScheduleVersion,
)
from app.repositories.hr_repo import HRRepository
from app.repositories.ops_repo import OperationsRepository
from app.repositories.request_repo import RequestRepository
from app.repositories.schedule_repo import ScheduleRepository
from app.repositories.shift_repo import ShiftRepository
from app.scheduling.automatic_solver import AutomaticSolver
from app.scheduling.fingerprint import (
    compute_data_fingerprint,
    deserialize_snapshot,
    serialize_snapshot,
)
from app.scheduling.greedy_solver import GreedySolver
from app.scheduling.validator import RuleValidator
from app.schemas.scheduling import OptimizationRunCreate
from app.viewmodels.schedule_editor_vm import ScheduleEditorViewModel
from app.viewmodels.schedule_snapshot_builder import ScheduleSnapshotBuilder


class ScheduleOptimizationViewModel:
    """Focused ViewModel for optimization run queueing, CP-SAT/Greedy execution, and OT consent dispatch."""

    def __init__(self, db: Session, *, owner: Any = None) -> None:
        self.db = db
        self._owner = owner
        self.hr_repo = HRRepository(db)
        self.shift_repo = ShiftRepository(db)
        self.req_repo = RequestRepository(db)
        self.sched_repo = ScheduleRepository(db)
        self.ops_repo = OperationsRepository(db)
        self.validator = RuleValidator()
        self.settings = get_settings()

    def _attr(self, name: str):
        if self._owner is not None and hasattr(self._owner, name):
            return getattr(self._owner, name)
        return getattr(self, name)

    def list_optimization_runs(self, limit: int = 100) -> list[OptimizationRun]:
        return self._attr("sched_repo").list_optimization_runs(limit=limit)

    def list_runs_for_actor(self, _actor: User, limit: int = 100) -> list[OptimizationRun]:
        return self.list_optimization_runs(limit=limit)

    def create_optimization_run(
        self,
        actor: User,
        payload: OptimizationRunCreate,
        meta: RequestMeta,
        *,
        emergency_leave_trigger: bool = False,
    ) -> OptimizationRun:
        db = self._attr("db")
        req_repo = self._attr("req_repo")
        hr_repo = self._attr("hr_repo")
        ops_repo = self._attr("ops_repo")
        sched_repo = self._attr("sched_repo")
        shift_repo = self._attr("shift_repo")
        settings = self._attr("settings")

        if emergency_leave_trigger:
            leave = req_repo.get_leave_request(payload.leave_request_id) if payload.leave_request_id else None
            employee = hr_repo.get_employee_by_user(actor.id)
            week_start_at, week_end_at = week_bounds_utc(payload.week_start)
            if (
                leave is None
                or employee is None
                or leave.employee_id != employee.id
                or leave.leave_type != LeaveType.EMERGENCY
                or leave.status != LeaveStatus.APPROVED
                or payload.mode != OptimizationMode.REPLAN
                or leave.start_at >= week_end_at
                or leave.end_at <= week_start_at
            ):
                raise ForbiddenError("Chỉ đơn nghỉ khẩn cấp đã ghi nhận mới được tự động tái lập lịch.")
        else:
            if self._owner is not None and hasattr(self._owner, "assert_week_scope"):
                self._owner.assert_week_scope(actor, payload.week_start)
            else:
                ScheduleEditorViewModel(db).assert_week_scope(actor, payload.week_start)

        request_hash = compute_data_fingerprint(payload.model_dump(mode="json"))
        previous = (
            None
            if emergency_leave_trigger
            else ops_repo.find_idempotency(actor.id, "optimization-runs", meta.idempotency_key, request_hash)
        )
        if previous:
            run = sched_repo.get_optimization_run(UUID(previous.response_body["run_id"]))
            if run is None:
                raise ConflictError("Tác vụ tối ưu trước đó không còn tồn tại.")
            return run
        if payload.week_start.weekday() != 0:
            raise BusinessRuleError("BR01", "week_start bắt buộc phải là ngày Thứ Hai.")

        base_id = payload.base_version_id
        if payload.mode == OptimizationMode.REPLAN and base_id is None:
            pub = sched_repo.get_published_version(payload.week_start)
            base_id = pub.id if pub else None
        published = sched_repo.get_published_version(payload.week_start)
        if payload.mode == OptimizationMode.REPLAN and (published is None or base_id != published.id):
            raise BusinessRuleError("BR09", "Tái lập lịch cần phiên bản công bố hiện hành.")
        if payload.mode == OptimizationMode.INITIAL and published is not None:
            raise BusinessRuleError("BR09", "Tuần đã công bố lịch; hãy sử dụng tái lập lịch.")
        if payload.mode == OptimizationMode.INITIAL and base_id is not None:
            raise BusinessRuleError("BR09", "Lập lịch ban đầu không có phiên bản nguồn.")

        builder = ScheduleSnapshotBuilder(db, owner=self._owner)
        build_fn = (
            self._owner.build_snapshot
            if self._owner is not None and hasattr(self._owner, "build_snapshot")
            else builder.build_snapshot
        )
        snapshot, rv, fp = build_fn(
            payload.week_start,
            mode=payload.mode,
            base_version_id=base_id,
            replan_at=now_utc() if payload.mode == OptimizationMode.REPLAN else None,
            leave_request_id=payload.leave_request_id,
        )
        if not snapshot.shifts or not snapshot.demands:
            raise BusinessRuleError("ERR_NO_DEMANDS", "Tuần này chưa được khởi tạo ca làm việc và định biên.")

        generated_plan_ids = {
            s.monthly_plan_id
            for s in shift_repo.list_shifts_for_week(payload.week_start)
            if s.monthly_plan_id is not None
        }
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
                "solver": {
                    "algorithm": payload.algorithm.value,
                    "seed": payload.seed,
                    "time_limit_seconds": settings.solver_time_limit_seconds,
                    "num_search_workers": 1,
                },
                "leave_request_id": str(payload.leave_request_id) if payload.leave_request_id else None,
            },
            requested_by=actor.id,
        )
        sched_repo.add_optimization_run(run)
        if not emergency_leave_trigger:
            ops_repo.save_idempotency(
                actor.id, "optimization-runs", meta.idempotency_key, request_hash, 202, {"run_id": str(run.id)}
            )
        ops_repo.add_audit_log(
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
        db.commit()

        if payload.execute_sync:
            exec_fn = (
                self._owner.execute_optimization_run
                if self._owner is not None and hasattr(self._owner, "execute_optimization_run")
                else self.execute_optimization_run
            )
            return exec_fn(run.id, worker_id="api-sync")
        return run

    def execute_optimization_run(self, run_id: UUID, worker_id: str = "worker") -> OptimizationRun:
        db = self._attr("db")
        sched_repo = self._attr("sched_repo")
        ops_repo = self._attr("ops_repo")
        validator = self._attr("validator")
        settings = self._attr("settings")
        builder = ScheduleSnapshotBuilder(db, owner=self._owner)
        build_fn = (
            self._owner.build_snapshot
            if self._owner is not None and hasattr(self._owner, "build_snapshot")
            else builder.build_snapshot
        )
        sync_ot_fn = (
            self._owner._sync_ot_for_version
            if self._owner is not None and hasattr(self._owner, "_sync_ot_for_version")
            else builder.sync_ot_for_version
        )
        compute_readiness_fn = (
            self._owner._compute_readiness
            if self._owner is not None and hasattr(self._owner, "_compute_readiness")
            else builder.compute_readiness
        )

        run = sched_repo.get_optimization_run(run_id, for_update=True)
        if run is None:
            raise NotFoundError("Không tìm thấy job tối ưu.")

        now = now_utc()
        if run.status == OptimizationStatus.QUEUED:
            run.status = OptimizationStatus.RUNNING
            run.locked_by = worker_id
            run.locked_at = now
            run.started_at = now
            db.commit()
        elif run.status != OptimizationStatus.RUNNING or run.locked_by != worker_id:
            return run

        try:
            leave_id = UUID(run.input_snapshot["leave_request_id"]) if run.input_snapshot.get("leave_request_id") else None
            snapshot, rv, current_fp = build_fn(
                run.week_start,
                mode=run.mode,
                base_version_id=run.base_version_id,
                replan_at=run.started_at if run.mode == OptimizationMode.REPLAN else None,
                leave_request_id=leave_id,
            )

            if current_fp != run.snapshot_hash:
                run.status = OptimizationStatus.STALE
                run.error_message = "Dữ liệu nguồn đã thay đổi trong lúc chạy tối ưu."
                run.finished_at = now_utc()
                db.commit()
                return run

            run.input_snapshot = {**run.input_snapshot, "snapshot": serialize_snapshot(snapshot)}
            snapshot = deserialize_snapshot(run.input_snapshot["snapshot"])

            if run.algorithm == SolverAlgorithm.GREEDY:
                result = GreedySolver().solve(
                    snapshot,
                    time_limit_seconds=run.input_snapshot.get("solver", {}).get(
                        "time_limit_seconds", settings.solver_time_limit_seconds
                    ),
                )
            else:
                result = AutomaticSolver().solve(
                    snapshot,
                    time_limit_seconds=run.input_snapshot.get("solver", {}).get(
                        "time_limit_seconds", settings.solver_time_limit_seconds
                    ),
                    seed=run.seed,
                )

            if result.outcome in (SolverOutcome.TIMEOUT, SolverOutcome.ERROR, SolverOutcome.INFEASIBLE):
                run.status = OptimizationStatus.FAILED
                run.solver_outcome = result.outcome
                run.runtime_ms = result.runtime_ms
                run.finished_at = now_utc()
                run.error_message = "Solver did not complete successfully."
                db.commit()
                return run

            db.flush()
            db.expire_all()
            sched_repo.lock_week(run.week_start)
            _, _, post_fp = build_fn(
                run.week_start,
                mode=run.mode,
                base_version_id=run.base_version_id,
                leave_request_id=leave_id,
            )
            published = sched_repo.get_published_version(run.week_start)
            if post_fp != run.snapshot_hash or (published.id if published else None) != run.base_version_id:
                run.status = OptimizationStatus.STALE
                run.error_message = "Dữ liệu nguồn đã thay đổi trước khi lưu kết quả."
                run.finished_at = now_utc()
                db.commit()
                return run

            ver = ScheduleVersion(
                week_start=run.week_start,
                monthly_plan_id=run.monthly_plan_id,
                version_no=sched_repo.get_next_schedule_version_no(run.week_start),
                parent_version_id=run.base_version_id,
                leave_request_id=leave_id,
                rule_version_id=rv.id,
                status=ScheduleStatus.DRAFT,
                readiness=ScheduleReadiness.INVALID,
                data_fingerprint=current_fp,
                created_by=run.requested_by,
            )
            sched_repo.add_schedule_version(ver)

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
            sched_repo.replace_version_assignments_and_shortages(ver.id, orm_assignments, orm_shortages)
            sync_ot_fn(ver, snapshot, rv, actor_id=run.requested_by)

            report = validator.validate(snapshot, result.assignments)
            ver.readiness = compute_readiness_fn(ver.id, report.is_valid, is_stale=False)

            run.target_version_id = ver.id
            run.status = OptimizationStatus.SUCCEEDED
            run.solver_outcome = result.outcome
            run.runtime_ms = result.runtime_ms
            run.metrics = result.metrics
            run.finished_at = now_utc()
            db.commit()
            return run
        except Exception as exc:
            db.rollback()
            run_reload = sched_repo.get_optimization_run(run_id)
            if run_reload is not None:
                run_reload.status = OptimizationStatus.FAILED
                run_reload.solver_outcome = SolverOutcome.ERROR
                run_reload.error_message = f"Không thể lưu kết quả tối ưu ({type(exc).__name__})."
                run_reload.finished_at = now_utc()
                ops_repo.notify_admins(
                    notif_type="SOLVER_JOB_FAILED",
                    title=f"Lỗi kỹ thuật worker tối ưu tuần {run_reload.week_start}",
                    body=f"Job {run_reload.id} ({run_reload.algorithm.value}) thất bại. Xem nhật ký kỹ thuật.",
                    payload={"run_id": str(run_reload.id), "algorithm": run_reload.algorithm.value},
                )
                db.commit()
                return run_reload
            raise

    def request_overtime_consents(
        self,
        actor: User,
        version_id: UUID,
        meta: RequestMeta,
    ) -> tuple[ScheduleVersion, list[OvertimeRequest]]:
        db = self._attr("db")
        sched_repo = self._attr("sched_repo")
        ops_repo = self._attr("ops_repo")
        builder = ScheduleSnapshotBuilder(db, owner=self._owner)
        build_ver_fn = (
            self._owner._build_version_snapshot
            if self._owner is not None and hasattr(self._owner, "_build_version_snapshot")
            else builder.build_version_snapshot
        )
        sync_ot_fn = (
            self._owner._sync_ot_for_version
            if self._owner is not None and hasattr(self._owner, "_sync_ot_for_version")
            else builder.sync_ot_for_version
        )
        validate_fn = (
            self._owner._validate_version_internal
            if self._owner is not None and hasattr(self._owner, "_validate_version_internal")
            else builder.validate_version_internal
        )

        ver = sched_repo.get_schedule_version(version_id, for_update=True)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        if ver.status != ScheduleStatus.DRAFT:
            raise BusinessRuleError("BR07", "Chỉ có thể gửi đề nghị OT trên bản nháp DRAFT.")
        snapshot, rv, current_fp = build_ver_fn(ver)
        sync_ot_fn(ver, snapshot, rv, actor_id=actor.id)
        validate_fn(ver, snapshot, current_fp)
        ops_repo.add_audit_log(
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
        db.commit()
        ot_reqs = ops_repo.list_overtime_requests(version_id=ver.id)
        return ver, ot_reqs

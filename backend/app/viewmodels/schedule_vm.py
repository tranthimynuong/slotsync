from datetime import date, datetime
from uuid import UUID

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.deps import RequestMeta
from app.models.enums import OptimizationMode
from app.models.identity import User
from app.models.operations import OvertimeRequest
from app.models.scheduling import (
    Assignment,
    OptimizationRun,
    PublicationBatch,
    RuleVersion,
    ScheduleVersion,
)
from app.repositories.hr_repo import HRRepository
from app.repositories.ops_repo import OperationsRepository
from app.repositories.request_repo import RequestRepository
from app.repositories.schedule_repo import ScheduleRepository
from app.repositories.shift_repo import ShiftRepository
from app.scheduling.domain import AssignmentSpec, SchedulingSnapshot
from app.scheduling.validator import RuleValidator
from app.schemas.scheduling import (
    AssignmentPatchRequest,
    OptimizationRunCreate,
    ScheduleDiffOut,
    SchedulePublishRequest,
    ScheduleValidationOut,
    ScheduleVersionDetailOut,
)
from app.viewmodels.schedule_editor_vm import ScheduleEditorViewModel
from app.viewmodels.schedule_optimization_vm import ScheduleOptimizationViewModel
from app.viewmodels.schedule_publish_vm import SchedulePublishViewModel
from app.viewmodels.schedule_snapshot_builder import ScheduleSnapshotBuilder


class ScheduleViewModel:
    """Thin facade delegating to SnapshotBuilder, EditorVM, OptimizationVM, and PublishVM."""

    def __init__(self, db: Session) -> None:
        self.db = db
        self.hr_repo = HRRepository(db)
        self.shift_repo = ShiftRepository(db)
        self.req_repo = RequestRepository(db)
        self.sched_repo = ScheduleRepository(db)
        self.ops_repo = OperationsRepository(db)
        self.validator = RuleValidator()
        self.settings = get_settings()
        self.snapshot_builder = ScheduleSnapshotBuilder(db, owner=self)
        self.editor_vm = ScheduleEditorViewModel(db, owner=self)
        self.optimization_vm = ScheduleOptimizationViewModel(db, owner=self)
        self.publish_vm = SchedulePublishViewModel(db, owner=self)

    def _sb(self) -> ScheduleSnapshotBuilder:
        return self.__dict__.get("snapshot_builder") or ScheduleSnapshotBuilder(self.db, owner=self)

    def _ed(self) -> ScheduleEditorViewModel:
        return self.__dict__.get("editor_vm") or ScheduleEditorViewModel(self.db, owner=self)

    def _opt(self) -> ScheduleOptimizationViewModel:
        return self.__dict__.get("optimization_vm") or ScheduleOptimizationViewModel(self.db, owner=self)

    def _pub(self) -> SchedulePublishViewModel:
        return self.__dict__.get("publish_vm") or SchedulePublishViewModel(self.db, owner=self)

    def assert_week_scope(self, actor: User, week_start: date) -> None:
        self._ed().assert_week_scope(actor, week_start)

    def assert_version_scope(self, actor: User, version_id: UUID) -> None:
        self._ed().assert_version_scope(actor, version_id)

    # ---- Snapshot & Validation ----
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
        return self._sb().build_snapshot(
            week_start,
            mode=mode,
            base_version_id=base_version_id,
            replan_at=replan_at,
            exclude_ot_version_id=exclude_ot_version_id,
            leave_request_id=leave_request_id,
        )

    def _build_version_snapshot(self, ver: ScheduleVersion) -> tuple[SchedulingSnapshot, RuleVersion, str]:
        return self._sb().build_version_snapshot(ver)

    def _sync_ot_for_version(
        self,
        ver: ScheduleVersion,
        snapshot: SchedulingSnapshot,
        rv: RuleVersion,
        *,
        actor_id: UUID | None,
    ) -> None:
        self._sb().sync_ot_for_version(ver, snapshot, rv, actor_id=actor_id)

    def _validate_version_internal(
        self,
        ver: ScheduleVersion,
        snapshot: SchedulingSnapshot,
        current_fp: str,
    ) -> ScheduleValidationOut:
        return self._sb().validate_version_internal(ver, snapshot, current_fp)

    def _compute_readiness(self, version_id: UUID, rules_and_coverage_ok: bool, *, is_stale: bool):
        return self._sb().compute_readiness(version_id, rules_and_coverage_ok, is_stale=is_stale)

    @staticmethod
    def _to_assignment_spec(a: Assignment) -> AssignmentSpec:
        return ScheduleSnapshotBuilder.to_assignment_spec(a)

    # ---- Optimization Runs ----
    def create_optimization_run(
        self,
        actor: User,
        payload: OptimizationRunCreate,
        meta: RequestMeta,
        *,
        emergency_leave_trigger: bool = False,
    ) -> OptimizationRun:
        return self._opt().create_optimization_run(
            actor, payload, meta, emergency_leave_trigger=emergency_leave_trigger
        )

    def execute_optimization_run(self, run_id: UUID, worker_id: str = "worker") -> OptimizationRun:
        return self._opt().execute_optimization_run(run_id, worker_id=worker_id)

    def list_optimization_runs(self, limit: int = 100) -> list[OptimizationRun]:
        return self._opt().list_optimization_runs(limit=limit)

    def list_runs_for_actor(self, actor: User, limit: int = 100) -> list[OptimizationRun]:
        return self._opt().list_runs_for_actor(actor, limit=limit)

    def request_overtime_consents(
        self,
        actor: User,
        version_id: UUID,
        meta: RequestMeta,
    ) -> tuple[ScheduleVersion, list[OvertimeRequest]]:
        return self._opt().request_overtime_consents(actor, version_id, meta)

    # ---- Queries & Editing ----
    def list_schedules(self, week_start: date | None = None) -> list[ScheduleVersion]:
        return self._ed().list_schedules(week_start=week_start)

    def list_schedules_for_actor(self, actor: User, week_start: date | None = None) -> list[ScheduleVersion]:
        return self._ed().list_schedules_for_actor(actor, week_start=week_start)

    def get_schedule(self, actor: User, version_id: UUID) -> ScheduleVersionDetailOut:
        return self._ed().get_schedule(actor, version_id)

    def get_my_published_schedule(self, actor: User, week_start: date) -> list[Assignment]:
        return self._ed().get_my_published_schedule(actor, week_start)

    def diff_schedules(self, version_id: UUID, compare_to_id: UUID) -> ScheduleDiffOut:
        return self._ed().diff_schedules(version_id, compare_to_id)

    def diff_for_actor(self, actor: User, version_id: UUID, compare_to: UUID) -> ScheduleDiffOut:
        return self._ed().diff_for_actor(actor, version_id, compare_to)

    def delete_draft(self, actor: User, version_id: UUID, meta: RequestMeta) -> None:
        self._ed().delete_draft(actor, version_id, meta)

    def list_candidates(
        self,
        version_id: UUID,
        shift_id: UUID,
        position_id: UUID,
        start_at: datetime,
        end_at: datetime,
        exclude_assignment_ids: set[UUID] | None = None,
    ) -> list[dict]:
        return self._ed().list_candidates(
            version_id, shift_id, position_id, start_at, end_at, exclude_assignment_ids
        )

    def patch_assignments(
        self,
        actor: User,
        version_id: UUID,
        payload: AssignmentPatchRequest,
        meta: RequestMeta,
    ) -> ScheduleValidationOut:
        return self._ed().patch_assignments(actor, version_id, payload, meta)

    def validate_schedule(self, version_id: UUID) -> ScheduleValidationOut:
        return self._ed().validate_schedule(version_id)

    # ---- Review & Publishing ----
    def submit_review(
        self,
        actor: User,
        version_id: UUID,
        payload: SchedulePublishRequest,
        meta: RequestMeta,
    ) -> ScheduleVersion:
        return self._pub().submit_review(actor, version_id, payload, meta)

    def publish_batch(
        self,
        actor: User,
        version_items: list[tuple[UUID, int]],
        leave_request_id: UUID | None,
        meta: RequestMeta,
        *,
        commit: bool = True,
    ) -> list[ScheduleVersion]:
        return self._pub().publish_batch(actor, version_items, leave_request_id, meta, commit=commit)

    def publish_schedule(
        self,
        actor: User,
        version_id: UUID,
        payload: SchedulePublishRequest,
        meta: RequestMeta,
    ) -> ScheduleVersion:
        return self._pub().publish_schedule(actor, version_id, payload, meta)

    def publish_multi_week_atomic(
        self,
        *,
        actor: User,
        version_ids: list[UUID],
        required_weeks: list[date],
        leave_request_id: UUID,
        meta: RequestMeta,
    ) -> list[ScheduleVersion]:
        return self._pub().publish_multi_week_atomic(
            actor=actor,
            version_ids=version_ids,
            required_weeks=required_weeks,
            leave_request_id=leave_request_id,
            meta=meta,
        )

    def _commit_single_publish(
        self,
        actor: User,
        ver: ScheduleVersion,
        batch: PublicationBatch,
        meta: RequestMeta,
        *,
        snapshot: SchedulingSnapshot | None = None,
    ) -> None:
        self._pub().commit_single_publish(actor, ver, batch, meta, snapshot=snapshot)

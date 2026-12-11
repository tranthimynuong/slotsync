from datetime import date, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status

from app.core.deps import DbDep, RequestMetaDep, require_roles
from app.core.errors import NotFoundError
from app.models.enums import UserRole
from app.models.identity import User
from app.schemas.operations import OvertimeRequestOut
from app.schemas.scheduling import (
    AssignmentPatchRequest,
    CandidateOut,
    OptimizationRunCreate,
    OptimizationRunOut,
    ScheduleDiffOut,
    SchedulePublishBatchRequest,
    SchedulePublishRequest,
    ScheduleValidationOut,
    ScheduleVersionDetailOut,
    ScheduleVersionSummaryOut,
)
from app.viewmodels.schedule_vm import ScheduleViewModel

router = APIRouter(tags=["Optimization & Schedules"])

ManagerDep = Annotated[User, Depends(require_roles(UserRole.MANAGER))]
PlannerDep = Annotated[User, Depends(require_roles(UserRole.MANAGER, UserRole.SHIFT_LEAD))]
ScheduleReadDep = Annotated[
    User,
    Depends(require_roles(UserRole.MANAGER, UserRole.SHIFT_LEAD, UserRole.HR, UserRole.TEAM_LEAD)),
]
DiffReadDep = Annotated[
    User,
    Depends(require_roles(UserRole.MANAGER, UserRole.SHIFT_LEAD, UserRole.TEAM_LEAD)),
]


@router.get("/optimization-runs")
def list_optimization_runs(
    actor: PlannerDep,
    db: DbDep,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
) -> list[OptimizationRunOut]:
    runs = ScheduleViewModel(db).list_runs_for_actor(actor, limit)
    return [OptimizationRunOut.model_validate(r) for r in runs]


@router.post("/optimization-runs", status_code=status.HTTP_202_ACCEPTED)
def create_optimization_run(
    payload: OptimizationRunCreate,
    planner: PlannerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> OptimizationRunOut:
    run = ScheduleViewModel(db).create_optimization_run(planner, payload, meta)
    return OptimizationRunOut.model_validate(run)


@router.get("/optimization-runs/{run_id}")
def get_optimization_run(run_id: UUID, planner: PlannerDep, db: DbDep) -> OptimizationRunOut:
    vm = ScheduleViewModel(db)
    run = vm.sched_repo.get_optimization_run(run_id)
    if run is None:
        raise NotFoundError("Không tìm thấy job tối ưu.")
    vm.assert_week_scope(planner, run.week_start)
    return OptimizationRunOut.model_validate(run)


@router.get("/schedules")
def list_schedules(
    actor: ScheduleReadDep,
    db: DbDep,
    week_start: Annotated[date | None, Query()] = None,
) -> list[ScheduleVersionSummaryOut]:
    rows = ScheduleViewModel(db).list_schedules_for_actor(actor, week_start)
    return [ScheduleVersionSummaryOut.model_validate(v) for v in rows]


@router.get("/schedules/{version_id}")
def get_schedule(
    version_id: UUID,
    actor: ScheduleReadDep,
    db: DbDep,
) -> ScheduleVersionDetailOut:
    ver = ScheduleViewModel(db).get_schedule(actor, version_id)
    return ScheduleVersionDetailOut.model_validate(ver)


@router.get("/schedules/{version_id}/diff")
def diff_schedules(
    version_id: UUID,
    compare_to: Annotated[UUID, Query()],
    actor: DiffReadDep,
    db: DbDep,
) -> ScheduleDiffOut:
    return ScheduleViewModel(db).diff_for_actor(actor, version_id, compare_to)


@router.patch("/schedules/{version_id}/assignments")
def patch_schedule_assignments(
    version_id: UUID,
    payload: AssignmentPatchRequest,
    planner: PlannerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> ScheduleValidationOut:
    return ScheduleViewModel(db).patch_assignments(planner, version_id, payload, meta)


@router.post("/schedules/{version_id}/validate")
def validate_schedule(
    version_id: UUID,
    planner: PlannerDep,
    db: DbDep,
) -> ScheduleValidationOut:
    vm = ScheduleViewModel(db)
    vm.assert_version_scope(planner, version_id)
    return vm.validate_schedule(version_id)


@router.post("/schedules/{version_id}/review")
def submit_schedule_review(
    version_id: UUID,
    payload: SchedulePublishRequest,
    planner: PlannerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> ScheduleVersionSummaryOut:
    ver = ScheduleViewModel(db).submit_review(planner, version_id, payload, meta)
    return ScheduleVersionSummaryOut.model_validate(ver)


@router.post("/schedules/{version_id}/publish")
def publish_schedule(
    version_id: UUID,
    payload: SchedulePublishRequest,
    manager: ManagerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> ScheduleVersionSummaryOut:
    ver = ScheduleViewModel(db).publish_schedule(manager, version_id, payload, meta)
    return ScheduleVersionSummaryOut.model_validate(ver)


@router.post("/schedules/publish-batch")
def publish_schedules_batch(
    payload: SchedulePublishBatchRequest,
    manager: ManagerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> list[ScheduleVersionSummaryOut]:
    items = [(v.version_id, v.revision) for v in payload.versions]
    versions = ScheduleViewModel(db).publish_batch(manager, items, payload.leave_request_id, meta)
    return [ScheduleVersionSummaryOut.model_validate(v) for v in versions]


@router.delete("/schedules/{version_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_draft_schedule(
    version_id: UUID,
    planner: PlannerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> None:
    ScheduleViewModel(db).delete_draft(planner, version_id, meta)


@router.get("/schedules/{version_id}/candidates")
def list_schedule_candidates(
    version_id: UUID,
    shift_id: Annotated[UUID, Query()],
    position_id: Annotated[UUID, Query()],
    start_at: Annotated[datetime, Query()],
    end_at: Annotated[datetime, Query()],
    planner: PlannerDep,
    db: DbDep,
    exclude: Annotated[str | None, Query()] = None,
) -> list[CandidateOut]:
    excl_ids: set[UUID] = set()
    if exclude:
        for token in exclude.split(","):
            token = token.strip()
            if token:
                try:
                    excl_ids.add(UUID(token))
                except ValueError:
                    pass
    vm = ScheduleViewModel(db)
    vm.assert_version_scope(planner, version_id)
    rows = vm.list_candidates(
        version_id,
        shift_id,
        position_id,
        start_at,
        end_at,
        excl_ids,
    )
    return [CandidateOut.model_validate(r) for r in rows]


@router.post("/schedules/{version_id}/overtime-requests")
def dispatch_schedule_overtime_requests(
    version_id: UUID,
    planner: PlannerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> list[OvertimeRequestOut]:
    ScheduleViewModel(db).assert_version_scope(planner, version_id)
    _ver, ot_reqs = ScheduleViewModel(db).request_overtime_consents(planner, version_id, meta)
    return [OvertimeRequestOut.model_validate(r) for r in ot_reqs]

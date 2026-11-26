import uuid
from collections import defaultdict
from datetime import date, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, Query, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.orm import joinedload

from app.core.database import DbSessionDep
from app.core.errors import AppError
from app.core.idempotency import check_idempotency, save_idempotency
from app.core.time import ensure_monday, now_vn
from app.deps.auth import ManagerUserDep, require_manager
from app.models import (
    AssignmentType,
    ConsentEventType,
    ConsentStatusEnum,
    DraftAssignment,
    DraftAssignmentOvertimeSegment,
    DraftRequirement,
    DraftRequirementSlot,
    DraftShortage,
    DraftStatus,
    DraftWeekScope,
    LeaveRequest,
    LeaveStatus,
    OvertimeConsentEvent,
    OvertimeConsentRequest,
    PublishedAssignment,
    PublishedRequirement,
    ScheduleDraft,
    ScheduleVersion,
    Shift,
)
from app.schemas.common import ItemsResponse
from app.schemas.scheduling import (
    DraftCreateRequest,
    DraftOut,
    DraftRef,
    DraftSummaryOut,
    ObjectiveMetricsOut,
    OptimizeDraftRequest,
    OptimizeMultiDraftsRequest,
    OptimizeResultOut,
    OvertimeConsentOut,
    PublishRequest,
    PublishResultOut,
    PutAssignmentsRequest,
    PutRequirementsRequest,
    RequestOvertimeConsentsIn,
    ValidateDraftRequest,
    ValidateResultOut,
)
from app.services.constraints import (
    AssignmentCandidate,
    ConstraintLimits,
    Interval,
    check_single_candidate_violations,
    compute_assignment_signature,
    compute_requirement_shortages,
    is_off_team_or_rotation,
)
from app.services.scheduler import (
    create_draft_for_week,
    load_scheduling_context,
    publish_drafts_atomic,
    run_optimizer_for_drafts,
    serialize_draft,
    serialize_draft_summary,
    validate_draft_for_publish,
)

router = APIRouter(tags=["scheduling"], dependencies=[Depends(require_manager)])


def _serialize_version(db: DbSessionDep, ver: ScheduleVersion) -> dict:
    reqs = db.execute(
        select(PublishedRequirement).where(PublishedRequirement.schedule_version_id == ver.id)
    ).scalars().all()
    asgs = db.execute(
        select(PublishedAssignment).where(PublishedAssignment.schedule_version_id == ver.id)
    ).scalars().all()
    return {
        "id": str(ver.id),
        "week_start": ver.week_start.isoformat(),
        "number": ver.version_number,
        "status": "current" if ver.is_current else "superseded",
        "published_at": ver.published_at.isoformat(),
        "published_by": str(ver.published_by),
        "leave_request_id": None,
        "requirements": [
            {
                "id": str(r.id),
                "shift_id": str(r.shift_id),
                "position_id": str(r.position_id),
                "team_id": str(r.team_id) if r.team_id else None,
                "required_count": r.required_count,
            }
            for r in reqs
        ],
        "assignments": [
            {
                "id": str(a.id),
                "requirement_id": str(a.published_requirement_id),
                "employee_id": str(a.employee_id),
                "starts_at": a.starts_at.isoformat(),
                "ends_at": a.ends_at.isoformat(),
                "overtime_minutes": a.overtime_minutes,
                "consent_status": "approved" if a.overtime_minutes > 0 else "not_required",
                "locked": a.starts_at <= now_vn(),
                "kind": "overtime" if a.overtime_minutes > 0 else ("transfer" if a.assignment_type == AssignmentType.TRANSFER else "regular"),
            }
            for a in asgs
        ],
        "shortages": [],
        "assignment_count": len(asgs),
    }


@router.get("/dashboard")
def get_dashboard(week_start: Annotated[date, Query()], db: DbSessionDep) -> dict:
    ensure_monday(week_start)
    ver = db.execute(
        select(ScheduleVersion).where(
            ScheduleVersion.week_start == week_start,
            ScheduleVersion.is_current.is_(True),
        )
    ).scalar_one_or_none()
    shifts = db.execute(select(Shift.id).where(Shift.week_start == week_start)).scalars().all()
    drafts = db.execute(
        select(ScheduleDraft)
        .join(DraftWeekScope, DraftWeekScope.draft_id == ScheduleDraft.id)
        .where(
            DraftWeekScope.week_start == week_start,
            ScheduleDraft.status != DraftStatus.ARCHIVED,
        )
        .order_by(ScheduleDraft.updated_at.desc())
    ).scalars().all()
    summaries = [serialize_draft_summary(db, d) for d in drafts]
    pending_leaves = db.execute(select(LeaveRequest).where(LeaveRequest.status == LeaveStatus.PENDING)).scalars().all()
    pending_consents = db.execute(
        select(OvertimeConsentRequest).where(OvertimeConsentRequest.status == ConsentStatusEnum.PENDING)
    ).scalars().all()

    return {
        "week_start": week_start.isoformat(),
        "published": (
            {"version_id": str(ver.id), "number": ver.version_number, "published_at": ver.published_at.isoformat()}
            if ver
            else None
        ),
        "has_shifts": len(shifts) > 0,
        "drafts": [s.model_dump(mode="json") for s in summaries],
        "shortage_count": sum(s.shortage_count for s in summaries),
        "pending_leaves": len(pending_leaves),
        "pending_consents": len(pending_consents),
        "tasks": [],
    }


@router.get("/schedule-weeks/{week_start}")
def get_schedule_week(week_start: date, db: DbSessionDep) -> dict:
    ensure_monday(week_start)
    ver = db.execute(
        select(ScheduleVersion).where(
            ScheduleVersion.week_start == week_start,
            ScheduleVersion.is_current.is_(True),
        )
    ).scalar_one_or_none()
    drafts = db.execute(
        select(ScheduleDraft)
        .join(DraftWeekScope, DraftWeekScope.draft_id == ScheduleDraft.id)
        .where(
            DraftWeekScope.week_start == week_start,
            ScheduleDraft.status != DraftStatus.ARCHIVED,
        )
        .order_by(ScheduleDraft.updated_at.desc())
    ).scalars().all()
    shifts = db.execute(select(Shift).where(Shift.week_start == week_start).order_by(Shift.starts_at)).scalars().all()

    return {
        "week_start": week_start.isoformat(),
        "input_revision": 1,
        "current_version": _serialize_version(db, ver) if ver else None,
        "drafts": [serialize_draft_summary(db, d).model_dump(mode="json") for d in drafts],
        "shifts": [
            {
                "id": str(s.id),
                "code": s.shift_label,
                "shift_type": s.shift_type.lower(),
                "starts_at": s.starts_at.isoformat(),
                "ends_at": s.ends_at.isoformat(),
                "template_id": str(s.template_id) if s.template_id else None,
            }
            for s in shifts
        ],
    }


@router.get("/schedule-versions")
def list_schedule_versions(
    db: DbSessionDep,
    week_start: Annotated[date | None, Query()] = None,
) -> dict:
    stmt = select(ScheduleVersion).order_by(ScheduleVersion.week_start.desc(), ScheduleVersion.version_number.desc())
    if week_start:
        ensure_monday(week_start)
        stmt = stmt.where(ScheduleVersion.week_start == week_start)
    versions = db.execute(stmt).scalars().all()
    return {"items": [_serialize_version(db, v) for v in versions]}


@router.post("/schedule-weeks/{week_start}/drafts", status_code=status.HTTP_201_CREATED)
def create_draft(
    week_start: date,
    payload: DraftCreateRequest,
    db: DbSessionDep,
    actor: ManagerUserDep,
) -> DraftOut:
    ensure_monday(week_start)
    draft = create_draft_for_week(
        db,
        week_start=week_start,
        actor=actor,
        leave_request_id=payload.leave_request_id,
        title=payload.title,
    )
    db.commit()
    return serialize_draft(db, draft)


@router.get("/schedule-drafts")
def list_drafts(
    db: DbSessionDep,
    week_start: Annotated[date | None, Query()] = None,
) -> ItemsResponse[DraftSummaryOut]:
    stmt = (
        select(ScheduleDraft)
        .join(DraftWeekScope, DraftWeekScope.draft_id == ScheduleDraft.id)
        .where(ScheduleDraft.status != DraftStatus.ARCHIVED)
        .order_by(ScheduleDraft.updated_at.desc())
    )
    if week_start:
        ensure_monday(week_start)
        stmt = stmt.where(DraftWeekScope.week_start == week_start)
    rows = db.execute(stmt).scalars().all()
    return ItemsResponse(items=[serialize_draft_summary(db, d) for d in rows])


@router.get("/schedule-drafts/{draft_id}")
def get_draft(draft_id: uuid.UUID, db: DbSessionDep) -> DraftOut:
    draft = db.get(ScheduleDraft, draft_id)
    if not draft:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy bản nháp.")
    return serialize_draft(db, draft)


@router.delete("/schedule-drafts/{draft_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_draft(draft_id: uuid.UUID, db: DbSessionDep) -> Response:
    draft = db.get(ScheduleDraft, draft_id)
    if not draft:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy bản nháp.")
    draft.status = DraftStatus.ARCHIVED
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/schedule-drafts/{draft_id}/requirements")
def put_draft_requirements(
    draft_id: uuid.UUID,
    payload: PutRequirementsRequest,
    db: DbSessionDep,
) -> DraftOut:
    draft = db.execute(
        select(ScheduleDraft).options(joinedload(ScheduleDraft.week_scope)).where(ScheduleDraft.id == draft_id)
    ).scalar_one_or_none()
    if not draft or not draft.week_scope:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy bản nháp.")
    if draft.revision != payload.expected_revision:
        raise AppError(
            status.HTTP_409_CONFLICT,
            "DRAFT_STALE",
            "Bản nháp đã thay đổi.",
            {"current_revision": draft.revision},
        )

    old_reqs = db.execute(select(DraftRequirement).where(DraftRequirement.draft_id == draft.id)).scalars().all()
    for r in old_reqs:
        db.delete(r)
    db.flush()

    for item in payload.items:
        shift = db.get(Shift, item.shift_id)
        if not shift or shift.week_start != draft.week_scope.week_start:
            raise AppError(status.HTTP_422_UNPROCESSABLE_ENTITY, "INVALID_INPUT", "Ca làm việc không thuộc tuần của bản nháp.")
        dr = DraftRequirement(
            draft_id=draft.id,
            week_start=draft.week_scope.week_start,
            shift_id=item.shift_id,
            position_id=item.position_id,
            team_id=item.team_id,
            starts_at=shift.starts_at,
            ends_at=shift.ends_at,
            required_count=item.required_count,
        )
        db.add(dr)
        db.flush()
        for slot_num in range(1, item.required_count + 1):
            db.add(DraftRequirementSlot(draft_requirement_id=dr.id, draft_id=draft.id, slot_number=slot_num))

    draft.revision += 1
    db.flush()
    _, _, snap_hash = load_scheduling_context(db, drafts=[draft], target_leave_request_id=draft.leave_request_id)
    draft.input_snapshot_hash = snap_hash
    db.commit()
    return serialize_draft(db, draft)


@router.put("/schedule-drafts/{draft_id}/assignments")
def put_draft_assignments(
    draft_id: uuid.UUID,
    payload: PutAssignmentsRequest,
    db: DbSessionDep,
) -> DraftOut:
    draft = db.execute(
        select(ScheduleDraft).options(joinedload(ScheduleDraft.week_scope)).where(ScheduleDraft.id == draft_id)
    ).scalar_one_or_none()
    if not draft or not draft.week_scope:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy bản nháp.")
    if draft.revision != payload.expected_revision:
        raise AppError(
            status.HTTP_409_CONFLICT,
            "DRAFT_STALE",
            "Bản nháp đã thay đổi.",
            {"current_revision": draft.revision},
        )

    existing_asgs = db.execute(select(DraftAssignment).where(DraftAssignment.draft_id == draft.id)).scalars().all()
    existing_by_id = {a.id: a for a in existing_asgs}
    locked_ids = {a.id for a in existing_asgs if a.is_locked}

    # Ensure all locked assignments remain untouched
    incoming_by_id = {item.id: item for item in payload.items if item.id}
    for lid in locked_ids:
        inc = incoming_by_id.get(lid)
        old = existing_by_id[lid]
        if not inc or inc.employee_id != old.employee_id or inc.starts_at != old.starts_at or inc.ends_at != old.ends_at:
            raise AppError(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "INVALID_ASSIGNMENT",
                "Không được thay đổi hoặc xóa phân công đã khóa.",
                {"assignment_id": str(lid)},
            )

    emps, reqs_by_draft, _ = load_scheduling_context(db, drafts=[draft], target_leave_request_id=draft.leave_request_id)
    emp_by_id = {e.id: e for e in emps}
    req_by_id = {r.id: r for r in reqs_by_draft.get(draft.id, [])}

    slots = db.execute(select(DraftRequirementSlot).where(DraftRequirementSlot.draft_id == draft.id)).scalars().all()
    slots_by_req: dict[uuid.UUID, list[DraftRequirementSlot]] = defaultdict(list)
    for sl in sorted(slots, key=lambda x: x.slot_number):
        slots_by_req[sl.draft_requirement_id].append(sl)

    # Validate incoming assignments against hard constraints
    lim = ConstraintLimits()
    emp_intervals: dict[uuid.UUID, list[Interval]] = defaultdict(list)
    validated_rows: list[tuple[DraftRequirementSlot, Any, int, list[tuple[datetime, datetime, int]], AssignmentType]] = []

    req_slot_usage: dict[uuid.UUID, list[list[tuple[datetime, datetime]]]] = {
        rid: [[] for _ in slist] for rid, slist in slots_by_req.items()
    }

    for item in payload.items:
        if item.ends_at <= item.starts_at:
            raise AppError(status.HTTP_422_UNPROCESSABLE_ENTITY, "INVALID_ASSIGNMENT", "ends_at phải sau starts_at.")
        req_ctx = req_by_id.get(item.requirement_id)
        emp = emp_by_id.get(item.employee_id)
        if not req_ctx or not emp:
            raise AppError(status.HTTP_422_UNPROCESSABLE_ENTITY, "INVALID_ASSIGNMENT", "Định biên hoặc nhân viên không hợp lệ.")

        violations, ot_mins, ot_segs = check_single_candidate_violations(
            emp, req_ctx, item.starts_at, item.ends_at, emp_intervals[emp.id], lim
        )
        if violations:
            raise AppError(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "INVALID_ASSIGNMENT",
                violations[0].message,
                {"violations": [{"code": v.code, "message": v.message} for v in violations]},
            )

        # Assign to first available non-overlapping slot of requirement
        chosen_slot = None
        for idx, sl in enumerate(slots_by_req.get(item.requirement_id, [])):
            used = req_slot_usage[item.requirement_id][idx]
            if all(item.ends_at <= s or item.starts_at >= e for s, e in used):
                used.append((item.starts_at, item.ends_at))
                chosen_slot = sl
                break
        if not chosen_slot:
            raise AppError(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "INVALID_ASSIGNMENT",
                "Vượt quá số định biên cho vị trí này.",
            )

        off_team = is_off_team_or_rotation(emp, req_ctx)
        if ot_mins > 0 and off_team:
            atype = AssignmentType.TRANSFER_OVERTIME
        elif ot_mins > 0:
            atype = AssignmentType.OVERTIME
        elif off_team:
            atype = AssignmentType.TRANSFER
        else:
            atype = AssignmentType.REGULAR

        emp_intervals[emp.id].append(Interval(item.starts_at, item.ends_at))
        validated_rows.append((chosen_slot, item, ot_mins, ot_segs, atype))

    # Invalidate existing consents if modified, then rewrite unlocked assignments
    keep_ids: set[uuid.UUID] = set()
    for chosen_slot, item, ot_mins, ot_segs, atype in validated_rows:
        emp = emp_by_id[item.employee_id]
        req_ctx = req_by_id[item.requirement_id]
        if item.id and item.id in existing_by_id:
            da = existing_by_id[item.id]
            keep_ids.add(da.id)
            if not da.is_locked:
                new_sig = compute_assignment_signature(emp.id, item.starts_at, item.ends_at, ot_segs)
                # Invalidate active consents if signature changed
                active_consents = db.execute(
                    select(OvertimeConsentRequest).where(
                        OvertimeConsentRequest.draft_assignment_id == da.id,
                        OvertimeConsentRequest.status.in_([ConsentStatusEnum.PENDING, ConsentStatusEnum.APPROVED]),
                    )
                ).scalars().all()
                for c in active_consents:
                    if c.assignment_signature_hash != new_sig:
                        c.status = ConsentStatusEnum.INVALIDATED
                        db.add(OvertimeConsentEvent(consent_request_id=c.id, event_type=ConsentEventType.INVALIDATED))

                da.requirement_slot_id = chosen_slot.id
                da.employee_id = emp.id
                da.starts_at = item.starts_at
                da.ends_at = item.ends_at
                da.assigned_team_id = req_ctx.team_id
                da.home_team_id_snapshot = emp.home_team_id
                da.assignment_type = atype
                da.overtime_minutes = ot_mins
                for old_seg in list(da.overtime_segments):
                    db.delete(old_seg)
                for seg_s, seg_e, seg_m in ot_segs:
                    db.add(DraftAssignmentOvertimeSegment(draft_assignment_id=da.id, starts_at=seg_s, ends_at=seg_e, minutes=seg_m))
        else:
            da = DraftAssignment(
                draft_id=draft.id,
                requirement_slot_id=chosen_slot.id,
                employee_id=emp.id,
                starts_at=item.starts_at,
                ends_at=item.ends_at,
                assigned_team_id=req_ctx.team_id,
                home_team_id_snapshot=emp.home_team_id,
                assignment_type=atype,
                is_locked=False,
                overtime_minutes=ot_mins,
            )
            db.add(da)
            db.flush()
            keep_ids.add(da.id)
            for seg_s, seg_e, seg_m in ot_segs:
                db.add(DraftAssignmentOvertimeSegment(draft_assignment_id=da.id, starts_at=seg_s, ends_at=seg_e, minutes=seg_m))

    for old_a in existing_asgs:
        if old_a.id not in keep_ids and not old_a.is_locked:
            db.delete(old_a)

    # Recompute shortages
    old_shortages = db.execute(select(DraftShortage).where(DraftShortage.draft_id == draft.id)).scalars().all()
    for sh in old_shortages:
        db.delete(sh)
    db.flush()

    cands_by_req: dict[uuid.UUID, list[AssignmentCandidate]] = defaultdict(list)
    for chosen_slot, item, _, _, _ in validated_rows:
        cands_by_req[item.requirement_id].append(
            AssignmentCandidate(item.requirement_id, chosen_slot.slot_number, item.employee_id, item.starts_at, item.ends_at)
        )
    for req_id, req_ctx in req_by_id.items():
        gaps = compute_requirement_shortages(req_ctx, cands_by_req.get(req_id, []))
        first_slot = slots_by_req[req_id][0] if slots_by_req.get(req_id) else None
        if first_slot:
            for gs, ge, missing in gaps:
                db.add(
                    DraftShortage(
                        draft_id=draft.id,
                        requirement_slot_id=first_slot.id,
                        starts_at=gs,
                        ends_at=ge,
                        missing_count=missing,
                        reason_code="UNCOVERED",
                    )
                )

    draft.revision += 1
    db.commit()
    return serialize_draft(db, draft)


@router.get("/schedule-drafts/{draft_id}/candidates")
def get_draft_candidates(
    draft_id: uuid.UUID,
    requirement_id: Annotated[uuid.UUID, Query()],
    starts_at: Annotated[datetime, Query()],
    ends_at: Annotated[datetime, Query()],
    db: DbSessionDep,
    exclude: Annotated[str | None, Query()] = None,
) -> dict:
    draft = db.execute(
        select(ScheduleDraft).options(joinedload(ScheduleDraft.week_scope)).where(ScheduleDraft.id == draft_id)
    ).scalar_one_or_none()
    if not draft:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy bản nháp.")

    emps, reqs_by_draft, _ = load_scheduling_context(db, drafts=[draft], target_leave_request_id=draft.leave_request_id)
    req_ctx = next((r for r in reqs_by_draft.get(draft.id, []) if r.id == requirement_id), None)
    if not req_ctx:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy dòng định biên.")

    exclude_ids = {uuid.UUID(x.strip()) for x in exclude.split(",") if x.strip()} if exclude else set()
    asgs = db.execute(select(DraftAssignment).where(DraftAssignment.draft_id == draft.id)).scalars().all()
    emp_intervals: dict[uuid.UUID, list[Interval]] = defaultdict(list)
    for a in asgs:
        if a.id not in exclude_ids:
            emp_intervals[a.employee_id].append(Interval(a.starts_at, a.ends_at))

    lim = ConstraintLimits()
    items = []
    for emp in emps:
        violations, ot_mins, _ = check_single_candidate_violations(
            emp, req_ctx, starts_at, ends_at, emp_intervals[emp.id], lim
        )
        items.append(
            {
                "employee_id": str(emp.id),
                "eligible": len(violations) == 0,
                "overtime_minutes": ot_mins,
                "same_team": (emp.home_team_id == req_ctx.team_id) if req_ctx.team_id else True,
                "preferred": req_ctx.shift_id in emp.preferred_shift_ids,
                "violations": [{"code": v.code, "message": v.message} for v in violations],
            }
        )
    items.sort(key=lambda x: (0 if x["eligible"] else 1, 0 if x["same_team"] else 1, 0 if x["preferred"] else 1))
    return {"items": items}


@router.post("/schedule-drafts/{draft_id}/optimize")
def optimize_single_draft(
    draft_id: uuid.UUID,
    payload: OptimizeDraftRequest,
    db: DbSessionDep,
) -> OptimizeResultOut:
    solver_out, drafts, updated = run_optimizer_for_drafts(
        db,
        draft_refs=[DraftRef(id=draft_id, expected_revision=payload.expected_revision)],
    )
    db.commit()
    metrics = (
        ObjectiveMetricsOut(
            shortage_person_minutes=solver_out.objective_metrics.shortage_person_minutes,
            preferences_satisfied=solver_out.objective_metrics.preferences_satisfied,
            off_team_or_rotation_assignments=solver_out.objective_metrics.off_team_or_rotation_assignments,
            changed_assignments=solver_out.objective_metrics.changed_assignments,
        )
        if solver_out.objective_metrics
        else None
    )
    return OptimizeResultOut(
        solver_status=solver_out.solver_status,
        elapsed_ms=solver_out.elapsed_ms,
        draft_updated=updated,
        draft=serialize_draft(db, drafts[0]),
        objective_metrics=metrics,
    )


@router.post("/schedule-drafts/optimize")
def optimize_multi_drafts(
    payload: OptimizeMultiDraftsRequest,
    db: DbSessionDep,
) -> OptimizeResultOut:
    solver_out, drafts, updated = run_optimizer_for_drafts(
        db,
        draft_refs=payload.drafts,
        leave_request_id=payload.leave_request_id,
    )
    db.commit()
    metrics = (
        ObjectiveMetricsOut(
            shortage_person_minutes=solver_out.objective_metrics.shortage_person_minutes,
            preferences_satisfied=solver_out.objective_metrics.preferences_satisfied,
            off_team_or_rotation_assignments=solver_out.objective_metrics.off_team_or_rotation_assignments,
            changed_assignments=solver_out.objective_metrics.changed_assignments,
        )
        if solver_out.objective_metrics
        else None
    )
    return OptimizeResultOut(
        solver_status=solver_out.solver_status,
        elapsed_ms=solver_out.elapsed_ms,
        draft_updated=updated,
        drafts=[serialize_draft(db, d) for d in drafts],
        objective_metrics=metrics,
    )


@router.post("/schedule-drafts/{draft_id}/validate")
def validate_draft_endpoint(
    draft_id: uuid.UUID,
    payload: ValidateDraftRequest,
    db: DbSessionDep,
) -> ValidateResultOut:
    draft = db.execute(
        select(ScheduleDraft).options(joinedload(ScheduleDraft.week_scope)).where(ScheduleDraft.id == draft_id)
    ).scalar_one_or_none()
    if not draft:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy bản nháp.")
    return validate_draft_for_publish(db, draft=draft, expected_revision=payload.expected_revision)


@router.post("/schedule-drafts/{draft_id}/overtime-consents", status_code=status.HTTP_201_CREATED)
def request_overtime_consents(
    draft_id: uuid.UUID,
    payload: RequestOvertimeConsentsIn,
    db: DbSessionDep,
    actor: ManagerUserDep,
) -> dict:
    draft = db.get(ScheduleDraft, draft_id)
    if not draft:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy bản nháp.")

    created: list[OvertimeConsentOut] = []
    for asg_id in payload.assignment_ids:
        da = db.execute(
            select(DraftAssignment)
            .options(joinedload(DraftAssignment.overtime_segments))
            .where(DraftAssignment.id == asg_id, DraftAssignment.draft_id == draft.id)
        ).unique().scalar_one_or_none()
        if not da:
            raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", f"Không tìm thấy phân công {asg_id}.")
        if da.overtime_minutes <= 0:
            continue

        segs = [(s.starts_at, s.ends_at, s.minutes) for s in da.overtime_segments]
        sig = compute_assignment_signature(da.employee_id, da.starts_at, da.ends_at, segs)

        active = db.execute(
            select(OvertimeConsentRequest).where(
                OvertimeConsentRequest.draft_assignment_id == da.id,
                OvertimeConsentRequest.status.in_([ConsentStatusEnum.PENDING, ConsentStatusEnum.APPROVED]),
            )
        ).scalars().all()
        reuse = None
        for c in active:
            if c.assignment_signature_hash == sig:
                reuse = c
            else:
                c.status = ConsentStatusEnum.INVALIDATED
                db.add(OvertimeConsentEvent(consent_request_id=c.id, event_type=ConsentEventType.INVALIDATED, actor_user_id=actor.id))
        db.flush()

        if reuse:
            req_obj = reuse
        else:
            req_obj = OvertimeConsentRequest(
                draft_assignment_id=da.id,
                employee_id=da.employee_id,
                status=ConsentStatusEnum.PENDING,
                requested_by=actor.id,
                assignment_signature_hash=sig,
            )
            db.add(req_obj)
            db.flush()
            db.add(
                OvertimeConsentEvent(
                    consent_request_id=req_obj.id,
                    event_type=ConsentEventType.REQUESTED,
                    actor_user_id=actor.id,
                )
            )

        slot = db.get(DraftRequirementSlot, da.requirement_slot_id)
        dreq = db.get(DraftRequirement, slot.draft_requirement_id) if slot else None
        if dreq:
            created.append(
                OvertimeConsentOut(
                    id=req_obj.id,
                    assignment_id=da.id,
                    employee_id=da.employee_id,
                    draft_id=draft.id,
                    shift_id=dreq.shift_id,
                    position_id=dreq.position_id,
                    starts_at=da.starts_at,
                    ends_at=da.ends_at,
                    overtime_minutes=da.overtime_minutes,
                    status=req_obj.status.value.lower(),
                    requested_at=req_obj.requested_at,
                    responded_at=req_obj.responded_at,
                )
            )

    db.commit()
    return {
        "items": [c.model_dump(mode="json") for c in created],
        "draft": serialize_draft(db, draft).model_dump(mode="json"),
    }


@router.post("/schedule-publications", status_code=status.HTTP_201_CREATED)
def publish_schedules(
    payload: PublishRequest,
    db: DbSessionDep,
    actor: ManagerUserDep,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
):
    route = "POST /api/v1/schedule-publications"
    req_hash, cached_status, cached_body = check_idempotency(
        db,
        user_id=actor.id,
        route=route,
        idempotency_key=idempotency_key,
        request_payload=payload.model_dump(mode="json"),
    )
    if cached_body is not None:
        return JSONResponse(status_code=cached_status or 201, content=cached_body)

    result: PublishResultOut = publish_drafts_atomic(
        db,
        draft_refs=payload.drafts,
        actor=actor,
        leave_request_id=payload.leave_request_id,
    )
    save_idempotency(
        db,
        user_id=actor.id,
        route=route,
        idempotency_key=idempotency_key,
        request_hash=req_hash,
        response_status=status.HTTP_201_CREATED,
        response_body=result.model_dump(mode="json"),
    )
    db.commit()
    return result

import uuid
from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Any

from fastapi import status
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session, joinedload

from app.core.errors import AppError
from app.core.security import stable_sha256
from app.core.time import (
    intervals_overlap,
    now_vn,
    split_by_local_day,
    to_vn,
)
from app.models import (
    AssignmentType,
    AuditLog,
    ConsentStatusEnum,
    DraftAssignment,
    DraftAssignmentOvertimeSegment,
    DraftChange,
    DraftRequirement,
    DraftRequirementSlot,
    DraftScopeMode,
    DraftShortage,
    DraftStatus,
    DraftWeekScope,
    Employee,
    EmployeeStatus,
    LeaveEventType,
    LeaveRequest,
    LeaveRequestEvent,
    LeaveStatus,
    OvertimeConsentRequest,
    OvertimeHistory,
    Position,
    PublicationStatus,
    PublicationValidation,
    PublishedAssignment,
    PublishedAssignmentOvertimeSegment,
    PublishedRequirement,
    RotationPattern,
    ScheduleDraft,
    SchedulePublication,
    SchedulePublicationItem,
    ScheduleVersion,
    ScheduleWeek,
    Shift,
    ShiftPreference,
    SolverRun,
    SolverStatusEnum,
    StaffingRequirement,
    Team,
    TeamRotation,
    User,
    WorkPlan,
)
from app.schemas.scheduling import (
    AffectedShiftOut,
    AffectedWeekOut,
    AssignmentOut,
    ChangeOut,
    DraftOut,
    DraftRef,
    DraftSummaryOut,
    LeaveRequestOut,
    ObjectiveMetricsOut,
    PublishedVersionItemOut,
    PublishResultOut,
    RequirementOut,
    ShortageOut,
    SolverInfoOut,
    ValidateResultOut,
    ValidationIssueOut,
)
from app.services.constraints import (
    AssignmentCandidate,
    ConstraintLimits,
    EmployeeContext,
    Interval,
    RequirementContext,
    check_single_candidate_violations,
    compute_assignment_signature,
    compute_overtime_segments,
    compute_requirement_shortages,
    is_off_team_or_rotation,
)
from app.services.optimizer import SolverOutput, solve_cp_sat


def ensure_schedule_week(db: Session, week_start: date) -> ScheduleWeek:
    sw = db.get(ScheduleWeek, week_start)
    if not sw:
        sw = ScheduleWeek(week_start=week_start)
        db.add(sw)
        db.flush()
    return sw


def _compute_rotation_by_date(
    rotations: list[TeamRotation],
    week_starts: set[date],
) -> dict[uuid.UUID, dict[date, str]]:
    """Map team_id -> {local_date -> 'DAY' | 'NIGHT' | 'OFF'} for given weeks."""
    result: dict[uuid.UUID, dict[date, str]] = defaultdict(dict)
    for rot in rotations:
        if not rot.is_active or not rot.pattern or not rot.pattern.weeks:
            continue
        cycle_len = rot.pattern.cycle_weeks
        weeks_map = {w.week_index: w for w in rot.pattern.weeks}
        for ws in week_starts:
            delta_weeks = (ws - rot.cycle_start_date).days // 7
            idx = delta_weeks % cycle_len
            pw = weeks_map.get(idx)
            if not pw:
                continue
            for offset in range(7):
                d = ws + timedelta(days=offset)
                # Bit 0 = Monday .. Bit 6 = Sunday
                if pw.days_mask & (1 << offset):
                    result[rot.team_id][d] = pw.shift_type
                else:
                    result[rot.team_id][d] = "OFF"
    return result


def load_scheduling_context(
    db: Session,
    *,
    drafts: list[ScheduleDraft],
    target_leave_request_id: uuid.UUID | None = None,
) -> tuple[list[EmployeeContext], dict[uuid.UUID, list[RequirementContext]], str]:
    """Load employees, requirements, work plans, leaves, external published assignments, and compute snapshot hash."""
    week_starts: set[date] = set()
    for d in drafts:
        if d.week_scope:
            week_starts.add(d.week_scope.week_start)

    if not week_starts:
        return [], {}, stable_sha256({})

    min_ws = min(week_starts)
    max_ws = max(week_starts)
    window_start = datetime.combine(min_ws - timedelta(days=2), datetime.min.time(), tzinfo=to_vn(now_vn()).tzinfo)
    window_end = datetime.combine(max_ws + timedelta(days=9), datetime.max.time(), tzinfo=to_vn(now_vn()).tzinfo)

    # Employees + memberships + qualifications
    emps = db.execute(
        select(Employee)
        .options(joinedload(Employee.memberships), joinedload(Employee.qualifications))
        .order_by(Employee.employee_code)
    ).unique().scalars().all()

    rotations = db.execute(
        select(TeamRotation)
        .options(joinedload(TeamRotation.pattern).joinedload(RotationPattern.weeks))
        .where(TeamRotation.is_active.is_(True))
    ).unique().scalars().all()
    rotation_by_team = _compute_rotation_by_date(list(rotations), week_starts)

    # Latest work plans per (employee_id, week_start)
    wp_rows = db.execute(
        select(WorkPlan)
        .options(joinedload(WorkPlan.intervals))
        .where(WorkPlan.week_start.in_(week_starts))
        .order_by(WorkPlan.revision.desc())
    ).unique().scalars().all()
    latest_wp: dict[tuple[uuid.UUID, date], WorkPlan] = {}
    for wp in wp_rows:
        key = (wp.employee_id, wp.week_start)
        if key not in latest_wp:
            latest_wp[key] = wp

    # Approved leaves + target pending leave
    leave_query = select(LeaveRequest).where(
        LeaveRequest.ends_at > window_start,
        LeaveRequest.starts_at < window_end,
    )
    leaves = db.execute(leave_query).scalars().all()
    leaves_by_emp: dict[uuid.UUID, list[Interval]] = defaultdict(list)
    for lv in leaves:
        if lv.status == LeaveStatus.APPROVED or (
            target_leave_request_id and lv.id == target_leave_request_id and lv.status == LeaveStatus.PENDING
        ):
            leaves_by_emp[lv.employee_id].append(Interval(lv.starts_at, lv.ends_at))

    # External current published assignments outside scope weeks
    ext_versions = db.execute(
        select(ScheduleVersion).where(
            ScheduleVersion.is_current.is_(True),
            ScheduleVersion.week_start.notin_(week_starts),
        )
    ).scalars().all()
    ext_version_ids = [v.id for v in ext_versions]
    ext_by_emp: dict[uuid.UUID, list[Interval]] = defaultdict(list)
    ext_ot_day: dict[uuid.UUID, dict[date, int]] = defaultdict(lambda: defaultdict(int))
    ext_ot_month: dict[uuid.UUID, dict[tuple[int, int], int]] = defaultdict(lambda: defaultdict(int))
    ext_ot_year: dict[uuid.UUID, dict[int, int]] = defaultdict(lambda: defaultdict(int))

    if ext_version_ids:
        ext_asgs = db.execute(
            select(PublishedAssignment)
            .options(joinedload(PublishedAssignment.overtime_segments))
            .where(PublishedAssignment.schedule_version_id.in_(ext_version_ids))
        ).unique().scalars().all()
        for pa in ext_asgs:
            if intervals_overlap(pa.starts_at, pa.ends_at, window_start, window_end):
                ext_by_emp[pa.employee_id].append(Interval(pa.starts_at, pa.ends_at))
            for seg in pa.overtime_segments:
                for d_day, _, _, mins in split_by_local_day(seg.starts_at, seg.ends_at):
                    ext_ot_day[pa.employee_id][d_day] += mins
                    ext_ot_month[pa.employee_id][(d_day.year, d_day.month)] += mins
                    ext_ot_year[pa.employee_id][d_day.year] += mins

    # Overtime history
    ot_hist_rows = db.execute(select(OvertimeHistory)).scalars().all()
    for oh in ot_hist_rows:
        ext_ot_day[oh.employee_id][oh.local_date] += oh.overtime_minutes
        ext_ot_month[oh.employee_id][(oh.local_date.year, oh.local_date.month)] += oh.overtime_minutes
        ext_ot_year[oh.employee_id][oh.local_date.year] += oh.overtime_minutes

    # Preferences
    prefs = db.execute(select(ShiftPreference)).scalars().all()
    prefs_by_emp: dict[uuid.UUID, set[uuid.UUID]] = defaultdict(set)
    for pr in prefs:
        prefs_by_emp[pr.employee_id].add(pr.shift_id)

    emp_contexts: list[EmployeeContext] = []
    for emp in emps:
        home_team_id = None
        for m in sorted(emp.memberships, key=lambda x: x.valid_from, reverse=True):
            if m.is_home_team and m.valid_from <= max_ws and (m.valid_to is None or m.valid_to > min_ws):
                home_team_id = m.team_id
                break
        qual_map: dict[uuid.UUID, list[tuple[date, date | None]]] = defaultdict(list)
        for eq in emp.qualifications:
            qual_map[eq.qualification_id].append((eq.valid_from, eq.valid_until))

        wp_intervals: list[Interval] = []
        for ws in week_starts:
            wp = latest_wp.get((emp.id, ws))
            if wp:
                for iv in wp.intervals:
                    wp_intervals.append(Interval(iv.starts_at, iv.ends_at))

        emp_contexts.append(
            EmployeeContext(
                id=emp.id,
                code=emp.employee_code,
                full_name=emp.full_name,
                is_active=(emp.status == EmployeeStatus.ACTIVE),
                home_team_id=home_team_id,
                qualifications=dict(qual_map),
                work_plan_intervals=wp_intervals,
                leave_intervals=leaves_by_emp.get(emp.id, []),
                ot_minutes_by_day=dict(ext_ot_day[emp.id]),
                ot_minutes_by_month=dict(ext_ot_month[emp.id]),
                ot_minutes_by_year=dict(ext_ot_year[emp.id]),
                external_assignments=ext_by_emp.get(emp.id, []),
                preferred_shift_ids=prefs_by_emp.get(emp.id, set()),
                rotation_by_date=rotation_by_team.get(home_team_id, {}) if home_team_id else {},
            )
        )

    # Load requirements per draft
    positions = {p.id: p for p in db.execute(select(Position).options(joinedload(Position.required_qualifications))).unique().scalars().all()}
    teams = {t.id: t for t in db.execute(select(Team)).scalars().all()}
    shifts_map = {s.id: s for s in db.execute(select(Shift).where(Shift.week_start.in_(week_starts))).scalars().all()}

    reqs_by_draft: dict[uuid.UUID, list[RequirementContext]] = {}
    snapshot_payload: dict[str, Any] = {
        "employees": [(str(e.id), e.is_active, str(e.home_team_id), len(e.leave_intervals)) for e in emp_contexts],
        "drafts": {},
    }
    for d in drafts:
        d_reqs = db.execute(
            select(DraftRequirement).where(DraftRequirement.draft_id == d.id).order_by(DraftRequirement.starts_at)
        ).scalars().all()
        ctx_list: list[RequirementContext] = []
        for r in d_reqs:
            pos = positions.get(r.position_id)
            tm = teams.get(r.team_id) if r.team_id else None
            sh = shifts_map.get(r.shift_id)
            req_qids = (
                {pq.qualification_id for pq in pos.required_qualifications if pq.is_required}
                if pos
                else set()
            )
            ctx_list.append(
                RequirementContext(
                    id=r.id,
                    shift_id=r.shift_id,
                    position_id=r.position_id,
                    position_code=pos.code if pos else "",
                    team_id=r.team_id,
                    team_code=tm.code if tm else "",
                    shift_type=sh.shift_type if sh else "DAY",
                    starts_at=r.starts_at,
                    ends_at=r.ends_at,
                    week_start=r.week_start,
                    required_count=r.required_count,
                    required_qualification_ids=req_qids,
                )
            )
        reqs_by_draft[d.id] = ctx_list
        snapshot_payload["drafts"][str(d.id)] = [
            (str(r.id), str(r.shift_id), str(r.position_id), r.required_count) for r in ctx_list
        ]

    return emp_contexts, reqs_by_draft, stable_sha256(snapshot_payload)


def _derive_consent_status(
    assignment: DraftAssignment,
    consent_req: OvertimeConsentRequest | None,
) -> str:
    if assignment.overtime_minutes <= 0:
        return "not_required"
    if not consent_req:
        return "not_requested"
    if consent_req.status == ConsentStatusEnum.INVALIDATED:
        return "not_requested"
    return consent_req.status.value.lower()


def _assignment_kind(assignment: DraftAssignment) -> str:
    if assignment.assignment_type in (AssignmentType.OVERTIME, AssignmentType.TRANSFER_OVERTIME):
        return "overtime"
    if assignment.assignment_type == AssignmentType.TRANSFER:
        return "transfer"
    return "regular"


def serialize_draft(db: Session, draft: ScheduleDraft) -> DraftOut:
    scope = db.execute(select(DraftWeekScope).where(DraftWeekScope.draft_id == draft.id)).scalar_one()
    reqs = db.execute(
        select(DraftRequirement).where(DraftRequirement.draft_id == draft.id).order_by(DraftRequirement.starts_at)
    ).scalars().all()
    slots = db.execute(
        select(DraftRequirementSlot).where(DraftRequirementSlot.draft_id == draft.id)
    ).scalars().all()
    slot_to_req = {s.id: s.draft_requirement_id for s in slots}
    req_by_id = {r.id: r for r in reqs}

    asgs = db.execute(
        select(DraftAssignment).where(DraftAssignment.draft_id == draft.id).order_by(DraftAssignment.starts_at)
    ).scalars().all()
    asg_ids = [a.id for a in asgs]
    consent_by_asg: dict[uuid.UUID, OvertimeConsentRequest] = {}
    if asg_ids:
        consents = db.execute(
            select(OvertimeConsentRequest)
            .where(OvertimeConsentRequest.draft_assignment_id.in_(asg_ids))
            .order_by(OvertimeConsentRequest.requested_at.desc())
        ).scalars().all()
        for c in consents:
            if c.draft_assignment_id not in consent_by_asg:
                consent_by_asg[c.draft_assignment_id] = c

    shortages = db.execute(
        select(DraftShortage).where(DraftShortage.draft_id == draft.id).order_by(DraftShortage.starts_at)
    ).scalars().all()
    changes = db.execute(
        select(DraftChange).where(DraftChange.draft_id == draft.id).order_by(DraftChange.created_at)
    ).scalars().all()
    last_run = db.execute(
        select(SolverRun).where(SolverRun.draft_id == draft.id).order_by(SolverRun.started_at.desc()).limit(1)
    ).scalar_one_or_none()

    # Check if base version changed
    current_ver = db.execute(
        select(ScheduleVersion).where(
            ScheduleVersion.week_start == scope.week_start,
            ScheduleVersion.is_current.is_(True),
        )
    ).scalar_one_or_none()
    stale = False
    stale_reason = None
    if current_ver and scope.base_schedule_version_id != current_ver.id:
        stale = True
        stale_reason = "Lịch đã công bố của tuần này đã thay đổi so với lúc tạo bản nháp."

    solver_info = None
    if last_run:
        m = last_run.metrics_json or {}
        metrics = (
            ObjectiveMetricsOut(
                shortage_person_minutes=int(m.get("shortage_person_minutes", 0)),
                preferences_satisfied=int(m.get("preferences_satisfied", 0)),
                off_team_or_rotation_assignments=int(m.get("off_team_or_rotation_assignments", 0)),
                changed_assignments=int(m.get("changed_assignments", 0)),
            )
            if m
            else None
        )
        solver_info = SolverInfoOut(
            solver_status=last_run.solver_status.value,
            elapsed_ms=last_run.elapsed_ms,
            ran_at=last_run.finished_at or last_run.started_at,
            objective_metrics=metrics,
        )

    shortage_outs: list[ShortageOut] = []
    for sh in shortages:
        rid = slot_to_req.get(sh.requirement_slot_id)
        req = req_by_id.get(rid) if rid else None
        if req:
            shortage_outs.append(
                ShortageOut(
                    requirement_id=req.id,
                    shift_id=req.shift_id,
                    position_id=req.position_id,
                    starts_at=sh.starts_at,
                    ends_at=sh.ends_at,
                    missing_count=sh.missing_count,
                )
            )

    return DraftOut(
        id=draft.id,
        week_start=scope.week_start,
        revision=draft.revision,
        base_version_id=scope.base_schedule_version_id,
        leave_request_id=draft.leave_request_id,
        requirements=[
            RequirementOut(
                id=r.id,
                shift_id=r.shift_id,
                position_id=r.position_id,
                team_id=r.team_id,
                starts_at=r.starts_at,
                ends_at=r.ends_at,
                required_count=r.required_count,
            )
            for r in reqs
        ],
        assignments=[
            AssignmentOut(
                id=a.id,
                requirement_id=slot_to_req[a.requirement_slot_id],
                employee_id=a.employee_id,
                starts_at=a.starts_at,
                ends_at=a.ends_at,
                overtime_minutes=a.overtime_minutes,
                consent_status=_derive_consent_status(a, consent_by_asg.get(a.id)),
                locked=a.is_locked,
                kind=_assignment_kind(a),
            )
            for a in asgs
            if a.requirement_slot_id in slot_to_req
        ],
        shortages=shortage_outs,
        changes=[
            ChangeOut(
                type=ch.change_type.value.lower(),
                before=AssignmentOut(**ch.before_assignment_json) if ch.before_assignment_json else None,
                after=AssignmentOut(**ch.after_assignment_json) if ch.after_assignment_json else None,
            )
            for ch in changes
        ],
        solver=solver_info,
        stale=stale,
        stale_reason=stale_reason,
        created_at=draft.created_at,
        updated_at=draft.updated_at,
    )


def serialize_draft_summaries(db: Session, drafts: list[ScheduleDraft]) -> list[DraftSummaryOut]:
    if not drafts:
        return []
    draft_ids = [d.id for d in drafts]
    scopes = db.execute(select(DraftWeekScope).where(DraftWeekScope.draft_id.in_(draft_ids))).scalars().all()
    scope_by_draft = {s.draft_id: s for s in scopes}
    week_starts = {s.week_start for s in scopes}

    cur_versions = db.execute(
        select(ScheduleVersion).where(
            ScheduleVersion.week_start.in_(week_starts),
            ScheduleVersion.is_current.is_(True),
        )
    ).scalars().all() if week_starts else []
    cur_ver_by_week = {v.week_start: v.id for v in cur_versions}

    shortage_rows = db.execute(
        select(DraftShortage.draft_id, func.coalesce(func.sum(DraftShortage.missing_count), 0))
        .where(DraftShortage.draft_id.in_(draft_ids))
        .group_by(DraftShortage.draft_id)
    ).all()
    shortage_by_draft = {did: int(cnt) for did, cnt in shortage_rows}

    ot_asgs = db.execute(
        select(DraftAssignment.id, DraftAssignment.draft_id).where(
            DraftAssignment.draft_id.in_(draft_ids),
            DraftAssignment.overtime_minutes > 0,
        )
    ).all()
    ot_asg_ids = [aid for aid, _ in ot_asgs]
    approved_asg_ids: set[uuid.UUID] = set()
    if ot_asg_ids:
        approved_asg_ids = set(
            db.execute(
                select(OvertimeConsentRequest.draft_assignment_id).where(
                    OvertimeConsentRequest.draft_assignment_id.in_(ot_asg_ids),
                    OvertimeConsentRequest.status == ConsentStatusEnum.APPROVED,
                )
            ).scalars().all()
        )
    pending_by_draft: dict[uuid.UUID, int] = defaultdict(int)
    for aid, did in ot_asgs:
        if aid not in approved_asg_ids:
            pending_by_draft[did] += 1

    runs = db.execute(
        select(SolverRun)
        .where(SolverRun.draft_id.in_(draft_ids))
        .order_by(SolverRun.started_at.desc())
    ).scalars().all()
    last_status_by_draft: dict[uuid.UUID, str] = {}
    for r in runs:
        if r.draft_id not in last_status_by_draft:
            last_status_by_draft[r.draft_id] = r.solver_status.value

    result: list[DraftSummaryOut] = []
    for d in drafts:
        sc = scope_by_draft.get(d.id)
        if not sc:
            continue
        cur_vid = cur_ver_by_week.get(sc.week_start)
        stale = bool(cur_vid and sc.base_schedule_version_id != cur_vid)
        result.append(
            DraftSummaryOut(
                id=d.id,
                week_start=sc.week_start,
                revision=d.revision,
                base_version_id=sc.base_schedule_version_id,
                leave_request_id=d.leave_request_id,
                shortage_count=shortage_by_draft.get(d.id, 0),
                pending_consents=pending_by_draft.get(d.id, 0),
                stale=stale,
                solver_status=last_status_by_draft.get(d.id),
                updated_at=d.updated_at,
            )
        )
    return result


def serialize_draft_summary(db: Session, draft: ScheduleDraft) -> DraftSummaryOut:
    return serialize_draft_summaries(db, [draft])[0]


def create_draft_for_week(
    db: Session,
    *,
    week_start: date,
    actor: User,
    leave_request_id: uuid.UUID | None = None,
    title: str | None = None,
) -> ScheduleDraft:
    ensure_schedule_week(db, week_start)
    current_ver = db.execute(
        select(ScheduleVersion).where(
            ScheduleVersion.week_start == week_start,
            ScheduleVersion.is_current.is_(True),
        )
    ).scalar_one_or_none()

    draft = ScheduleDraft(
        status=DraftStatus.OPEN,
        scope_mode=DraftScopeMode.RESCHEDULING if leave_request_id else DraftScopeMode.WEEKLY,
        revision=1,
        leave_request_id=leave_request_id,
        title=title or f"Lịch tuần {week_start.isoformat()}",
        created_by=actor.id,
    )
    db.add(draft)
    db.flush()

    scope = DraftWeekScope(
        draft_id=draft.id,
        week_start=week_start,
        base_schedule_version_id=current_ver.id if current_ver else None,
    )
    db.add(scope)
    db.flush()

    now = now_vn()
    if current_ver:
        pub_reqs = db.execute(
            select(PublishedRequirement).where(PublishedRequirement.schedule_version_id == current_ver.id)
        ).scalars().all()
        pub_asgs = db.execute(
            select(PublishedAssignment)
            .options(joinedload(PublishedAssignment.overtime_segments))
            .where(PublishedAssignment.schedule_version_id == current_ver.id)
        ).unique().scalars().all()

        slot_map: dict[tuple[uuid.UUID, int], DraftRequirementSlot] = {}
        new_reqs: list[DraftRequirement] = []
        new_slots: list[DraftRequirementSlot] = []
        for pr in pub_reqs:
            dr_id = uuid.uuid4()
            new_reqs.append(
                DraftRequirement(
                    id=dr_id,
                    draft_id=draft.id,
                    week_start=week_start,
                    shift_id=pr.shift_id,
                    position_id=pr.position_id,
                    team_id=pr.team_id,
                    starts_at=pr.starts_at,
                    ends_at=pr.ends_at,
                    required_count=pr.required_count,
                )
            )
            for slot_num in range(1, pr.required_count + 1):
                slot = DraftRequirementSlot(
                    id=uuid.uuid4(),
                    draft_requirement_id=dr_id,
                    draft_id=draft.id,
                    slot_number=slot_num,
                )
                new_slots.append(slot)
                slot_map[(pr.id, slot_num)] = slot
        db.add_all(new_reqs)
        db.flush()
        db.add_all(new_slots)
        db.flush()

        new_asgs: list[DraftAssignment] = []
        new_ot_segs: list[DraftAssignmentOvertimeSegment] = []
        for pa in pub_asgs:
            slot = slot_map.get((pa.published_requirement_id, pa.slot_number))
            if not slot:
                continue
            da_id = uuid.uuid4()
            new_asgs.append(
                DraftAssignment(
                    id=da_id,
                    draft_id=draft.id,
                    requirement_slot_id=slot.id,
                    employee_id=pa.employee_id,
                    starts_at=pa.starts_at,
                    ends_at=pa.ends_at,
                    assigned_team_id=pa.assigned_team_id,
                    home_team_id_snapshot=pa.home_team_id_snapshot,
                    assignment_type=pa.assignment_type,
                    is_locked=(pa.starts_at <= now),
                    source_assignment_id=pa.id,
                    overtime_minutes=pa.overtime_minutes,
                )
            )
            for seg in pa.overtime_segments:
                new_ot_segs.append(
                    DraftAssignmentOvertimeSegment(
                        draft_assignment_id=da_id,
                        starts_at=seg.starts_at,
                        ends_at=seg.ends_at,
                        minutes=seg.minutes,
                    )
                )
        db.add_all(new_asgs)
        db.flush()
        if new_ot_segs:
            db.add_all(new_ot_segs)
    else:
        # Copy from staffing_requirements for shifts in this week if any exist
        week_shifts = db.execute(select(Shift).where(Shift.week_start == week_start)).scalars().all()
        shift_ids = [s.id for s in week_shifts]
        if shift_ids:
            staffing = db.execute(
                select(StaffingRequirement).where(StaffingRequirement.shift_id.in_(shift_ids))
            ).scalars().all()
            new_reqs = []
            new_slots = []
            for sr in staffing:
                dr_id = uuid.uuid4()
                new_reqs.append(
                    DraftRequirement(
                        id=dr_id,
                        draft_id=draft.id,
                        week_start=week_start,
                        source_requirement_id=sr.id,
                        shift_id=sr.shift_id,
                        position_id=sr.position_id,
                        team_id=sr.team_id,
                        starts_at=sr.starts_at,
                        ends_at=sr.ends_at,
                        required_count=sr.required_count,
                    )
                )
                for slot_num in range(1, sr.required_count + 1):
                    new_slots.append(
                        DraftRequirementSlot(
                            id=uuid.uuid4(),
                            draft_requirement_id=dr_id,
                            draft_id=draft.id,
                            slot_number=slot_num,
                        )
                    )
            db.add_all(new_reqs)
            db.flush()
            db.add_all(new_slots)

    db.flush()
    _, _, snap_hash = load_scheduling_context(db, drafts=[draft], target_leave_request_id=leave_request_id)
    draft.input_snapshot_hash = snap_hash
    db.flush()
    return draft


def run_optimizer_for_drafts(
    db: Session,
    *,
    draft_refs: list[DraftRef],
    leave_request_id: uuid.UUID | None = None,
) -> tuple[SolverOutput, list[ScheduleDraft], bool]:
    drafts: list[ScheduleDraft] = []
    for ref in draft_refs:
        draft = db.execute(
            select(ScheduleDraft).options(joinedload(ScheduleDraft.week_scope)).where(ScheduleDraft.id == ref.id)
        ).scalar_one_or_none()
        if not draft or not draft.week_scope:
            raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy bản nháp.")
        if draft.revision != ref.expected_revision:
            raise AppError(
                status.HTTP_409_CONFLICT,
                "DRAFT_STALE",
                "Bản nháp đã thay đổi trước khi chạy tối ưu.",
                {"draft_id": str(draft.id), "current_revision": draft.revision},
            )
        drafts.append(draft)

    effective_leave_id = leave_request_id or next((d.leave_request_id for d in drafts if d.leave_request_id), None)
    emps, reqs_by_draft, snap_hash = load_scheduling_context(
        db, drafts=drafts, target_leave_request_id=effective_leave_id
    )
    emp_by_id = {e.id: e for e in emps}

    all_reqs: list[RequirementContext] = []
    req_to_draft: dict[uuid.UUID, ScheduleDraft] = {}
    locked_candidates: list[AssignmentCandidate] = []
    base_candidates: list[AssignmentCandidate] = []

    for d in drafts:
        d_reqs = reqs_by_draft.get(d.id, [])
        all_reqs.extend(d_reqs)
        for r in d_reqs:
            req_to_draft[r.id] = d

        slots = db.execute(
            select(DraftRequirementSlot).where(DraftRequirementSlot.draft_id == d.id)
        ).scalars().all()
        slot_by_id = {s.id: s for s in slots}
        cur_asgs = db.execute(
            select(DraftAssignment).where(DraftAssignment.draft_id == d.id)
        ).scalars().all()
        for a in cur_asgs:
            sl = slot_by_id.get(a.requirement_slot_id)
            if not sl:
                continue
            cand = AssignmentCandidate(
                requirement_id=sl.draft_requirement_id,
                slot_number=sl.slot_number,
                employee_id=a.employee_id,
                starts_at=a.starts_at,
                ends_at=a.ends_at,
                locked=a.is_locked,
                assignment_id=a.id,
                source_assignment_id=a.source_assignment_id,
            )
            if a.is_locked:
                locked_candidates.append(cand)
            if a.source_assignment_id:
                base_candidates.append(cand)

    is_resched = any(d.scope_mode == DraftScopeMode.RESCHEDULING for d in drafts) or effective_leave_id is not None
    solver_out = solve_cp_sat(
        requirements=all_reqs,
        employees=emps,
        locked_assignments=locked_candidates,
        base_assignments=base_candidates,
        rescheduling=is_resched,
    )

    draft_updated = solver_out.solver_status in ("OPTIMAL", "FEASIBLE")
    for d in drafts:
        db.add(
            SolverRun(
                draft_id=d.id,
                algorithm="ORTOOLS_CP_SAT",
                solver_status=SolverStatusEnum(solver_out.solver_status),
                elapsed_ms=solver_out.elapsed_ms,
                metrics_json={
                    "shortage_person_minutes": solver_out.objective_metrics.shortage_person_minutes,
                    "preferences_satisfied": solver_out.objective_metrics.preferences_satisfied,
                    "off_team_or_rotation_assignments": solver_out.objective_metrics.off_team_or_rotation_assignments,
                    "changed_assignments": solver_out.objective_metrics.changed_assignments,
                }
                if solver_out.objective_metrics
                else {},
                input_snapshot_hash=snap_hash,
                finished_at=now_vn(),
            )
        )

    if not draft_updated:
        db.flush()
        return solver_out, drafts, False

    # Re-check revision & snapshot before writing
    for ref, d in zip(draft_refs, drafts, strict=True):
        db.refresh(d)
        if d.revision != ref.expected_revision:
            raise AppError(
                status.HTTP_409_CONFLICT,
                "DRAFT_STALE",
                "Bản nháp đã thay đổi trong lúc tối ưu.",
                {"draft_id": str(d.id), "current_revision": d.revision},
            )

    # Persist unlocked assignments and shortages per draft
    asgs_by_draft: dict[uuid.UUID, list[AssignmentCandidate]] = defaultdict(list)
    for a in solver_out.assignments:
        if not a.locked and a.requirement_id in req_to_draft:
            asgs_by_draft[req_to_draft[a.requirement_id].id].append(a)

    shortages_by_draft: dict[uuid.UUID, list[tuple[RequirementContext, datetime, datetime, int]]] = defaultdict(list)
    for req_ctx, s, e, cnt in solver_out.shortages:
        if req_ctx.id in req_to_draft:
            shortages_by_draft[req_to_draft[req_ctx.id].id].append((req_ctx, s, e, cnt))

    for d in drafts:
        slots = db.execute(
            select(DraftRequirementSlot).where(DraftRequirementSlot.draft_id == d.id)
        ).scalars().all()
        slot_lookup = {(s.draft_requirement_id, s.slot_number): s for s in slots}
        req_ctx_by_id = {r.id: r for r in reqs_by_draft.get(d.id, [])}

        # Bulk delete unlocked assignments and old shortages
        db.execute(
            delete(DraftAssignment).where(
                DraftAssignment.draft_id == d.id,
                DraftAssignment.is_locked.is_(False),
            )
        )
        db.execute(delete(DraftShortage).where(DraftShortage.draft_id == d.id))

        new_asgs: list[DraftAssignment] = []
        new_ot_segs: list[DraftAssignmentOvertimeSegment] = []
        for cand in asgs_by_draft.get(d.id, []):
            slot = slot_lookup.get((cand.requirement_id, cand.slot_number))
            emp = emp_by_id.get(cand.employee_id)
            req_ctx = req_ctx_by_id.get(cand.requirement_id)
            if not slot or not emp or not req_ctx:
                continue
            ot_segs = compute_overtime_segments(emp, cand.starts_at, cand.ends_at)
            ot_mins = sum(m for _, _, m in ot_segs)
            off_team = is_off_team_or_rotation(emp, req_ctx)
            if ot_mins > 0 and off_team:
                atype = AssignmentType.TRANSFER_OVERTIME
            elif ot_mins > 0:
                atype = AssignmentType.OVERTIME
            elif off_team:
                atype = AssignmentType.TRANSFER
            else:
                atype = AssignmentType.REGULAR

            da_id = uuid.uuid4()
            new_asgs.append(
                DraftAssignment(
                    id=da_id,
                    draft_id=d.id,
                    requirement_slot_id=slot.id,
                    employee_id=emp.id,
                    starts_at=cand.starts_at,
                    ends_at=cand.ends_at,
                    assigned_team_id=req_ctx.team_id,
                    home_team_id_snapshot=emp.home_team_id,
                    assignment_type=atype,
                    is_locked=False,
                    overtime_minutes=ot_mins,
                )
            )
            for seg_s, seg_e, seg_m in ot_segs:
                new_ot_segs.append(
                    DraftAssignmentOvertimeSegment(
                        draft_assignment_id=da_id,
                        starts_at=seg_s,
                        ends_at=seg_e,
                        minutes=seg_m,
                    )
                )

        if new_asgs:
            db.add_all(new_asgs)
            db.flush()
        if new_ot_segs:
            db.add_all(new_ot_segs)

        new_shortages: list[DraftShortage] = []
        for req_ctx, s, e, cnt in shortages_by_draft.get(d.id, []):
            slot = slot_lookup.get((req_ctx.id, 1))
            if slot:
                new_shortages.append(
                    DraftShortage(
                        draft_id=d.id,
                        requirement_slot_id=slot.id,
                        starts_at=s,
                        ends_at=e,
                        missing_count=cnt,
                        reason_code="UNCOVERED",
                    )
                )
        if new_shortages:
            db.add_all(new_shortages)

        d.revision += 1
        d.input_snapshot_hash = snap_hash
        d.status = DraftStatus.READY if not shortages_by_draft.get(d.id) else DraftStatus.OPEN

    db.flush()
    return solver_out, drafts, True


def validate_draft_for_publish(
    db: Session,
    *,
    draft: ScheduleDraft,
    expected_revision: int,
    extra_drafts: list[ScheduleDraft] | None = None,
) -> ValidateResultOut:
    if draft.revision != expected_revision:
        raise AppError(
            status.HTTP_409_CONFLICT,
            "DRAFT_STALE",
            "Bản nháp đã thay đổi.",
            {"draft_id": str(draft.id), "current_revision": draft.revision},
        )

    scope = db.execute(select(DraftWeekScope).where(DraftWeekScope.draft_id == draft.id)).scalar_one()
    all_drafts = extra_drafts or [draft]
    emps, reqs_by_draft, snap_hash = load_scheduling_context(
        db, drafts=all_drafts, target_leave_request_id=draft.leave_request_id
    )
    emp_by_id = {e.id: e for e in emps}
    req_by_id = {r.id: r for r in reqs_by_draft.get(draft.id, [])}

    errors: list[ValidationIssueOut] = []
    warnings: list[ValidationIssueOut] = []

    # Base version check
    current_ver = db.execute(
        select(ScheduleVersion).where(
            ScheduleVersion.week_start == scope.week_start,
            ScheduleVersion.is_current.is_(True),
        )
    ).scalar_one_or_none()
    if current_ver and scope.base_schedule_version_id != current_ver.id:
        errors.append(
            ValidationIssueOut(
                code="DRAFT_STALE",
                message="Phiên bản lịch gốc đã thay đổi.",
                action="reload",
            )
        )

    # Snapshot check
    if draft.input_snapshot_hash and draft.input_snapshot_hash != snap_hash:
        errors.append(
            ValidationIssueOut(
                code="INPUT_STALE",
                message="Dữ liệu nguồn đã thay đổi. Cần chạy tối ưu lại trước khi công bố.",
                action="reoptimize",
            )
        )

    slots = db.execute(select(DraftRequirementSlot).where(DraftRequirementSlot.draft_id == draft.id)).scalars().all()
    slot_by_id = {s.id: s for s in slots}
    asgs = db.execute(
        select(DraftAssignment)
        .options(joinedload(DraftAssignment.overtime_segments))
        .where(DraftAssignment.draft_id == draft.id)
    ).unique().scalars().all()

    # Check coverage per requirement
    asgs_by_req: dict[uuid.UUID, list[AssignmentCandidate]] = defaultdict(list)
    intervals_by_emp: dict[uuid.UUID, list[tuple[uuid.UUID, Interval]]] = defaultdict(list)
    for a in asgs:
        sl = slot_by_id.get(a.requirement_slot_id)
        if not sl:
            continue
        asgs_by_req[sl.draft_requirement_id].append(
            AssignmentCandidate(sl.draft_requirement_id, sl.slot_number, a.employee_id, a.starts_at, a.ends_at, a.is_locked, a.id)
        )
        intervals_by_emp[a.employee_id].append((a.id, Interval(a.starts_at, a.ends_at)))

    shortages_out: list[ShortageOut] = []
    for req in req_by_id.values():
        gaps = compute_requirement_shortages(req, asgs_by_req.get(req.id, []))
        for s, e, missing in gaps:
            shortages_out.append(
                ShortageOut(
                    requirement_id=req.id,
                    shift_id=req.shift_id,
                    position_id=req.position_id,
                    starts_at=s,
                    ends_at=e,
                    missing_count=missing,
                )
            )
    if shortages_out:
        errors.append(
            ValidationIssueOut(
                code="INCOMPLETE_COVERAGE",
                message=f"Lịch còn thiếu {sum(s.missing_count for s in shortages_out)} vị trí/đoạn ca.",
                action="add_people",
                details={"shortages": [s.model_dump(mode="json") for s in shortages_out]},
            )
        )

    # Check hard constraints & overtime consents
    not_requested: list[str] = []
    pending: list[str] = []
    rejected: list[str] = []
    lim = ConstraintLimits()

    for a in asgs:
        sl = slot_by_id.get(a.requirement_slot_id)
        req = req_by_id.get(sl.draft_requirement_id) if sl else None
        emp = emp_by_id.get(a.employee_id)
        if not req or not emp:
            continue
        other_intervals = [iv for aid, iv in intervals_by_emp[emp.id] if aid != a.id]
        violations, _, ot_segs = check_single_candidate_violations(
            emp, req, a.starts_at, a.ends_at, other_intervals, lim
        )
        for v in violations:
            errors.append(
                ValidationIssueOut(
                    code="INVALID_ASSIGNMENT",
                    message=v.message,
                    action="fix_assignment",
                    details={"assignment_id": str(a.id), "violation": v.code},
                )
            )

        if a.overtime_minutes > 0:
            sig = compute_assignment_signature(a.employee_id, a.starts_at, a.ends_at, ot_segs)
            consent = db.execute(
                select(OvertimeConsentRequest)
                .where(
                    OvertimeConsentRequest.draft_assignment_id == a.id,
                    OvertimeConsentRequest.status != ConsentStatusEnum.INVALIDATED,
                )
                .order_by(OvertimeConsentRequest.requested_at.desc())
                .limit(1)
            ).scalar_one_or_none()
            if not consent or consent.assignment_signature_hash != sig:
                not_requested.append(str(a.id))
            elif consent.status == ConsentStatusEnum.PENDING:
                pending.append(str(a.id))
            elif consent.status == ConsentStatusEnum.REJECTED:
                rejected.append(str(a.id))

    blocked_consents = not_requested + pending + rejected
    if blocked_consents:
        errors.append(
            ValidationIssueOut(
                code="OVERTIME_CONSENT_REQUIRED",
                message="Còn phân công làm thêm chưa được nhân viên đồng ý.",
                action="send_consent",
                details={"assignment_ids": blocked_consents},
            )
        )

    return ValidateResultOut(
        valid=(len(errors) == 0),
        revision=draft.revision,
        coverage={"complete": len(shortages_out) == 0, "shortages": [s.model_dump(mode="json") for s in shortages_out]},
        consent={
            "complete": len(blocked_consents) == 0,
            "not_requested": not_requested,
            "pending": pending,
            "rejected": rejected,
        },
        errors=errors,
        warnings=warnings,
        checked_at=now_vn(),
    )


def get_leave_affected_shifts(db: Session, leave: LeaveRequest) -> list[AffectedShiftOut]:
    current_versions = db.execute(
        select(ScheduleVersion).where(ScheduleVersion.is_current.is_(True))
    ).scalars().all()
    if not current_versions:
        return []
    ver_by_id = {v.id: v for v in current_versions}
    asgs = db.execute(
        select(PublishedAssignment).where(
            PublishedAssignment.schedule_version_id.in_(list(ver_by_id.keys())),
            PublishedAssignment.employee_id == leave.employee_id,
            PublishedAssignment.ends_at > leave.starts_at,
            PublishedAssignment.starts_at < leave.ends_at,
        )
    ).scalars().all()
    return [
        AffectedShiftOut(
            shift_id=a.shift_id,
            assignment_id=a.id,
            week_start=ver_by_id[a.schedule_version_id].week_start,
            position_id=a.position_id,
            starts_at=a.starts_at,
            ends_at=a.ends_at,
        )
        for a in asgs
    ]


def serialize_leave_request(db: Session, leave: LeaveRequest) -> LeaveRequestOut:
    affected = get_leave_affected_shifts(db, leave)
    affected_weeks_set = sorted({a.week_start for a in affected})
    linked_drafts = db.execute(
        select(ScheduleDraft)
        .options(joinedload(ScheduleDraft.week_scope))
        .where(ScheduleDraft.leave_request_id == leave.id)
    ).scalars().all()
    draft_by_week = {d.week_scope.week_start: d for d in linked_drafts if d.week_scope}

    affected_weeks: list[AffectedWeekOut] = []
    for ws in affected_weeks_set:
        d = draft_by_week.get(ws)
        if not d:
            affected_weeks.append(AffectedWeekOut(week_start=ws, draft_id=None, draft_status="none"))
        else:
            summary = serialize_draft_summary(db, d)
            if summary.stale:
                st = "stale"
            elif summary.shortage_count > 0:
                st = "short"
            elif summary.pending_consents > 0:
                st = "pending_consent"
            else:
                st = "ready"
            affected_weeks.append(AffectedWeekOut(week_start=ws, draft_id=d.id, draft_status=st))

    return LeaveRequestOut(
        id=leave.id,
        employee_id=leave.employee_id,
        starts_at=leave.starts_at,
        ends_at=leave.ends_at,
        reason=leave.reason or "",
        status=leave.status.value.lower(),
        created_at=leave.submitted_at or leave.created_at,
        decided_at=leave.decided_at,
        affected=affected,
        affected_weeks=affected_weeks,
    )


def publish_drafts_atomic(
    db: Session,
    *,
    draft_refs: list[DraftRef],
    actor: User,
    leave_request_id: uuid.UUID | None = None,
) -> PublishResultOut:
    # Load drafts & scopes
    draft_pairs: list[tuple[ScheduleDraft, DraftWeekScope, DraftRef]] = []
    for ref in draft_refs:
        draft = db.execute(
            select(ScheduleDraft).options(joinedload(ScheduleDraft.week_scope)).where(ScheduleDraft.id == ref.id)
        ).scalar_one_or_none()
        if not draft or not draft.week_scope:
            raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy bản nháp cần công bố.")
        draft_pairs.append((draft, draft.week_scope, ref))

    # Lock schedule_weeks in ascending week_start order to avoid deadlocks (THIET_KE_DB_POSTGRESQL.md)
    sorted_weeks = sorted({scope.week_start for _, scope, _ in draft_pairs})
    for ws in sorted_weeks:
        ensure_schedule_week(db, ws)
    db.execute(
        select(ScheduleWeek).where(ScheduleWeek.week_start.in_(sorted_weeks)).order_by(ScheduleWeek.week_start).with_for_update()
    ).scalars().all()

    leave_req: LeaveRequest | None = None
    if leave_request_id:
        leave_req = db.get(LeaveRequest, leave_request_id)
        if not leave_req:
            raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy đơn nghỉ phép.")
        affected = get_leave_affected_shifts(db, leave_req)
        required_weeks = {a.week_start for a in affected}
        provided_weeks = set(sorted_weeks)
        missing_weeks = required_weeks - provided_weeks
        if missing_weeks:
            raise AppError(
                status.HTTP_409_CONFLICT,
                "INCOMPLETE_LEAVE_WEEKS",
                "Thiếu bản nháp cho một hoặc nhiều tuần bị ảnh hưởng bởi đơn nghỉ.",
                {"missing_weeks": [w.isoformat() for w in sorted(missing_weeks)]},
            )

    all_drafts = [d for d, _, _ in draft_pairs]
    for draft, _scope, ref in draft_pairs:
        vres = validate_draft_for_publish(db, draft=draft, expected_revision=ref.expected_revision, extra_drafts=all_drafts)
        db.add(
            PublicationValidation(
                draft_id=draft.id,
                revision=draft.revision,
                passed=vres.valid,
                result_json=vres.model_dump(mode="json"),
                validated_by=actor.id,
            )
        )
        if not vres.valid:
            first_err = vres.errors[0]
            code = first_err.code
            http_status = status.HTTP_422_UNPROCESSABLE_ENTITY if code == "INVALID_ASSIGNMENT" else status.HTTP_409_CONFLICT
            raise AppError(http_status, code, first_err.message, first_err.details)

    pub = SchedulePublication(
        published_by=actor.id,
        leave_request_id=leave_request_id,
        status=PublicationStatus.PUBLISHED,
        validation_summary_json={"draft_count": len(draft_pairs)},
    )
    db.add(pub)
    db.flush()

    published_items: list[PublishedVersionItemOut] = []
    for draft, scope, _ref in sorted(draft_pairs, key=lambda x: x[1].week_start):
        old_versions = db.execute(
            select(ScheduleVersion).where(
                ScheduleVersion.week_start == scope.week_start,
                ScheduleVersion.is_current.is_(True),
            )
        ).scalars().all()
        max_ver_num = db.execute(
            select(ScheduleVersion.version_number)
            .where(ScheduleVersion.week_start == scope.week_start)
            .order_by(ScheduleVersion.version_number.desc())
            .limit(1)
        ).scalar_one_or_none() or 0

        for ov in old_versions:
            ov.is_current = False
        db.flush()

        ver = ScheduleVersion(
            week_start=scope.week_start,
            version_number=max_ver_num + 1,
            publication_id=pub.id,
            draft_id=draft.id,
            published_by=actor.id,
            is_current=True,
            snapshot_hash=draft.input_snapshot_hash,
        )
        db.add(ver)
        db.flush()

        db.add(
            SchedulePublicationItem(
                publication_id=pub.id,
                schedule_version_id=ver.id,
                draft_id=draft.id,
                week_start=scope.week_start,
            )
        )

        # Copy requirements and assignments
        d_reqs = db.execute(select(DraftRequirement).where(DraftRequirement.draft_id == draft.id)).scalars().all()
        d_slots = db.execute(select(DraftRequirementSlot).where(DraftRequirementSlot.draft_id == draft.id)).scalars().all()
        slot_by_id = {s.id: s for s in d_slots}
        pub_req_by_draft_req: dict[uuid.UUID, PublishedRequirement] = {}
        for dr in d_reqs:
            pr = PublishedRequirement(
                schedule_version_id=ver.id,
                shift_id=dr.shift_id,
                position_id=dr.position_id,
                team_id=dr.team_id,
                starts_at=dr.starts_at,
                ends_at=dr.ends_at,
                required_count=dr.required_count,
            )
            db.add(pr)
            db.flush()
            pub_req_by_draft_req[dr.id] = pr

        d_asgs = db.execute(
            select(DraftAssignment)
            .options(joinedload(DraftAssignment.overtime_segments))
            .where(DraftAssignment.draft_id == draft.id)
        ).unique().scalars().all()
        for da in d_asgs:
            sl = slot_by_id[da.requirement_slot_id]
            pr = pub_req_by_draft_req[sl.draft_requirement_id]
            pa = PublishedAssignment(
                schedule_version_id=ver.id,
                published_requirement_id=pr.id,
                slot_number=sl.slot_number,
                employee_id=da.employee_id,
                position_id=pr.position_id,
                shift_id=pr.shift_id,
                starts_at=da.starts_at,
                ends_at=da.ends_at,
                assigned_team_id=da.assigned_team_id,
                home_team_id_snapshot=da.home_team_id_snapshot,
                assignment_type=da.assignment_type,
                overtime_minutes=da.overtime_minutes,
                source_draft_assignment_id=da.id,
            )
            db.add(pa)
            db.flush()
            for seg in da.overtime_segments:
                db.add(
                    PublishedAssignmentOvertimeSegment(
                        published_assignment_id=pa.id,
                        starts_at=seg.starts_at,
                        ends_at=seg.ends_at,
                        minutes=seg.minutes,
                    )
                )

        draft.status = DraftStatus.PUBLISHED
        published_items.append(
            PublishedVersionItemOut(week_start=scope.week_start, version_id=ver.id, number=ver.version_number)
        )

    leave_status_out = None
    if leave_req:
        leave_req.status = LeaveStatus.APPROVED
        leave_req.decided_by = actor.id
        leave_req.decided_at = now_vn()
        db.add(
            LeaveRequestEvent(
                leave_request_id=leave_req.id,
                actor_user_id=actor.id,
                event_type=LeaveEventType.APPROVED,
                note="Duyệt đồng thời cùng công bố lịch tái lập.",
            )
        )
        leave_status_out = "approved"

    db.add(
        AuditLog(
            actor_user_id=actor.id,
            action="PUBLISH_SCHEDULE",
            entity_type="schedule_publication",
            entity_id=pub.id,
            after_json={"versions": [p.model_dump(mode="json") for p in published_items]},
        )
    )
    db.flush()
    return PublishResultOut(published_versions=published_items, leave_status=leave_status_out)

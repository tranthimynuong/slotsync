from contextlib import contextmanager
from datetime import timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.core.config import get_settings
from app.core.database import worker_session_factory
from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import now_utc, segment_bounds, week_bounds_utc
from app.models.enums import (
    AuditScope,
    OptimizationMode,
    OTRequestStatus,
    ScheduleReadiness,
    ScheduleStatus,
    SwapMode,
    SwapStatus,
    UserRole,
)
from app.models.hr import Employee, Position, Team
from app.models.identity import User
from app.models.operations import AuditLog, Notification, OvertimeRequest
from app.models.requests import ShiftSwapRequest
from app.models.scheduling import Assignment, PublicationBatch, ScheduleVersion
from app.models.shifts import ShiftInstance
from app.repositories.hr_repo import HRRepository
from app.repositories.ops_repo import OperationsRepository
from app.repositories.schedule_repo import ScheduleRepository
from app.scheduling.domain import AssignmentSpec, SchedulingSnapshot, ShiftSpec
from app.scheduling.fingerprint import compute_assignment_signature, compute_data_fingerprint
from app.scheduling.recommender import evaluate_candidates
from app.scheduling.validator import RuleValidator, compute_ot_slices
from app.schemas.requests import (
    ShiftSwapCreate,
    ShiftSwapDecision,
    ShiftSwapOut,
    ShiftSwapPreviewOut,
    ShiftSwapRespond,
    SwapPeerCandidateOut,
)
from app.viewmodels.schedule_vm import ScheduleViewModel

MIN_SWAP_LEAD_HOURS = 2
ACTIVE_SWAP_STATUSES = (SwapStatus.OPEN, SwapStatus.PENDING_PEER, SwapStatus.PENDING_APPROVAL)


class SwapViewModel:
    """Peer-to-peer Shift Swap (DIRECT 1-1 & OPEN giveaway) with RuleValidator & ACID publish."""

    def __init__(self, db: Session) -> None:
        self.db = db
        self.hr_repo = HRRepository(db)
        self.sched_repo = ScheduleRepository(db)
        self.ops_repo = OperationsRepository(db)
        from app.repositories.swap_repo import SwapRepository

        self.swap_repo = SwapRepository(db)
        self.schedule_vm = ScheduleViewModel(db)
        self.validator = RuleValidator()

    @contextmanager
    def _eval_session(self, actor: User):
        """Read-only worker session for EMPLOYEE full-roster RuleValidator evaluation (Fix #2).

        Employee API sessions are RLS-restricted to their own rows; evaluating peer eligibility
        requires full snapshot visibility inside the backend while returning only NFR03-safe DTOs.
        """
        settings = get_settings()
        if actor.role == UserRole.EMPLOYEE and settings.worker_database_url:
            session = worker_session_factory()()
            try:
                yield session
            finally:
                session.close()
        else:
            yield self.db

    def _require_employee(self, actor: User) -> Employee:
        emp = self.hr_repo.get_employee_by_user(actor.id)
        if emp is None:
            raise ForbiddenError("Tài khoản chưa liên kết hồ sơ nhân viên.")
        return emp

    def _group_requester_assignments(
        self,
        ver: ScheduleVersion,
        anchor: Assignment,
    ) -> tuple[list[Assignment], int | None]:
        """Return all segments of the employee's shift slot (full shift if both segments owned, else split segment)."""
        same_slot = sorted(
            (
                a
                for a in ver.assignments
                if a.employee_id == anchor.employee_id
                and a.shift_id == anchor.shift_id
                and a.position_id == anchor.position_id
                and a.slot_no == anchor.slot_no
            ),
            key=lambda a: a.segment_no,
        )
        segment_no = None if len(same_slot) == 2 else anchor.segment_no
        return same_slot, segment_no

    def _assert_lead_time(self, shift: ShiftSpec | ShiftInstance) -> None:
        if shift.start_at - now_utc() < timedelta(hours=MIN_SWAP_LEAD_HOURS):
            raise BusinessRuleError(
                "BR09",
                f"Chỉ được đổi/nhượng ca trước giờ bắt đầu tối thiểu {MIN_SWAP_LEAD_HOURS} giờ.",
            )

    def _build_swap_out(
        self,
        rows: list[ShiftSwapRequest],
        *,
        read_db: Session | None = None,
    ) -> list[ShiftSwapOut]:
        if not rows:
            return []
        db = read_db or self.db
        emp_ids = {r.requester_employee_id for r in rows} | {r.target_employee_id for r in rows if r.target_employee_id}
        shift_ids = {r.shift_id for r in rows}
        pos_ids = {r.position_id for r in rows}

        emp_map = {e.id: e.full_name for e in db.scalars(select(Employee).where(Employee.id.in_(emp_ids)))}
        shift_map = {
            s.id: s
            for s in db.scalars(
                select(ShiftInstance).options(selectinload(ShiftInstance.template)).where(ShiftInstance.id.in_(shift_ids))
            )
        }
        pos_map = {p.id: p.name for p in db.scalars(select(Position).where(Position.id.in_(pos_ids)))}

        out: list[ShiftSwapOut] = []
        for r in rows:
            sh = shift_map.get(r.shift_id)
            item = ShiftSwapOut.model_validate(r)
            item.requester_employee_name = emp_map.get(r.requester_employee_id)
            item.target_employee_name = emp_map.get(r.target_employee_id) if r.target_employee_id else None
            item.position_name = pos_map.get(r.position_id)
            if sh is not None:
                if r.segment_no is None:
                    item.shift_start_at = sh.start_at
                    item.shift_end_at = sh.end_at
                else:
                    total_mins = int((sh.end_at - sh.start_at).total_seconds() // 60)
                    duration = sh.template.duration_minutes if sh.template else total_mins
                    split = sh.template.split_minutes if sh.template else (duration // 2)
                    s_at, e_at = segment_bounds(sh.start_at, split, duration, r.segment_no)
                    item.shift_start_at = s_at
                    item.shift_end_at = e_at
            out.append(item)
        return out

    def _notify_employee(self, employee_id: UUID, notif_type: str, title: str, body: str, payload: dict) -> None:
        emp = self.hr_repo.get_employee(employee_id)
        if emp and emp.user_id:
            self.ops_repo.add_notification(
                Notification(
                    user_id=emp.user_id,
                    type=notif_type,
                    title=title,
                    body=body,
                    payload=payload,
                )
            )

    def _evaluate_target_for_swap(
        self,
        ver: ScheduleVersion,
        snapshot: SchedulingSnapshot,
        grouped: list[Assignment],
        target_employee_id: UUID,
    ) -> tuple[list[AssignmentSpec], int]:
        """Validate replacing ``grouped`` with ``target_employee_id`` via RuleValidator. Returns (proposed_specs, target_ot_mins)."""
        emp_map = {e.id: e for e in snapshot.employees}
        shift_map = {s.id: s for s in snapshot.shifts}
        target_emp = emp_map.get(target_employee_id)
        if target_emp is None:
            raise BusinessRuleError("BR02", "Nhân viên nhận ca không tồn tại hoặc không còn hoạt động.")

        anchor = grouped[0]
        shift = shift_map.get(anchor.shift_id)
        if shift is None:
            raise NotFoundError("Không tìm thấy ca làm việc trong phiên bản lịch.")
        self._assert_lead_time(shift)

        grouped_ids = {a.id for a in grouped}
        kept_specs = [self.schedule_vm._to_assignment_spec(a) for a in ver.assignments if a.id not in grouped_ids]
        replacement_specs: list[AssignmentSpec] = []
        total_target_ot = 0
        for seg in grouped:
            seg_ot, _ = compute_ot_slices(target_emp, seg.start_at, seg.end_at)
            total_target_ot += seg_ot
            replacement_specs.append(
                AssignmentSpec(
                    employee_id=target_emp.id,
                    shift_id=seg.shift_id,
                    position_id=seg.position_id,
                    slot_no=seg.slot_no,
                    segment_no=seg.segment_no,
                    start_at=seg.start_at,
                    end_at=seg.end_at,
                    home_team_id=target_emp.team_id,
                    assigned_team_id=shift.expected_team_id or target_emp.team_id,
                    overtime_minutes=seg_ot,
                    is_split=seg.is_split,
                    is_locked=False,
                )
            )

        proposed = [*kept_specs, *replacement_specs]
        report = self.validator.validate(snapshot, proposed)
        if report.violations:
            first = report.violations[0]
            raise BusinessRuleError(first.code, first.message, details={"violations": [v.__dict__ for v in report.violations]})
        if report.shortages:
            raise BusinessRuleError(
                "BR08",
                "Phương án đổi ca không đảm bảo 100% độ phủ định biên của lịch công bố.",
                details={"shortage_count": len(report.shortages)},
            )
        return proposed, total_target_ot

    def list_swaps(
        self,
        actor: User,
        *,
        status_filter: SwapStatus | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> list[ShiftSwapOut]:
        if actor.role == UserRole.EMPLOYEE:
            emp = self._require_employee(actor)
            rows = self.swap_repo.list_swaps(
                status_filter=status_filter, employee_id=emp.id, limit=limit, offset=offset
            )
        elif actor.role == UserRole.TEAM_LEAD:
            team_ids = [t.id for t in self.hr_repo.get_teams_by_lead(actor.id)]
            team_emp_ids = {
                e.id for e in self.hr_repo.list_employees(team_ids=team_ids)
            } if team_ids else set()
            rows = self.swap_repo.list_swaps(
                status_filter=status_filter, team_emp_ids=team_emp_ids, limit=limit, offset=offset
            )
        elif actor.role in (UserRole.MANAGER, UserRole.HR):
            rows = self.swap_repo.list_swaps(
                status_filter=status_filter, limit=limit, offset=offset
            )
        else:
            raise ForbiddenError()

        with self._eval_session(actor) as read_db:
            return self._build_swap_out(rows, read_db=read_db)

    def list_eligible_peers(self, actor: User, assignment_id: UUID) -> list[SwapPeerCandidateOut]:
        """NFR03-compliant eligible peer recommender for an employee's published assignment."""
        emp = self._require_employee(actor)
        asgn = self.db.get(Assignment, assignment_id)
        if asgn is None or asgn.employee_id != emp.id:
            raise NotFoundError("Không tìm thấy phân công ca của bạn.")

        with self._eval_session(actor) as eval_db:
            eval_sched_vm = ScheduleViewModel(eval_db)
            eval_sched_repo = ScheduleRepository(eval_db)
            eval_hr_repo = HRRepository(eval_db)
            ver = eval_sched_repo.get_schedule_version(asgn.version_id)
            if ver is None or ver.status != ScheduleStatus.PUBLISHED:
                raise BusinessRuleError("BR08", "Chỉ được đổi ca trên lịch đã công bố (PUBLISHED).")

            grouped, _ = self._group_requester_assignments(ver, asgn)
            snapshot, _, _ = eval_sched_vm.build_snapshot(
                ver.week_start,
                mode=OptimizationMode.REPLAN,
                base_version_id=ver.id,
                replan_at=now_utc(),
                exclude_ot_version_id=ver.id,
            )
            shift = next((s for s in snapshot.shifts if s.id == asgn.shift_id), None)
            if shift is None:
                raise NotFoundError("Không tìm thấy ca làm việc.")
            self._assert_lead_time(shift)

            grouped_ids = {a.id for a in grouped}
            kept_specs = [eval_sched_vm._to_assignment_spec(a) for a in ver.assignments if a.id not in grouped_ids]
            requested_segments = [(a.segment_no, a.start_at, a.end_at) for a in grouped]

            raw_candidates = evaluate_candidates(
                snapshot,
                kept_specs,
                shift,
                asgn.position_id,
                requested_segments,
                self.validator,
                exclude_employee_ids={emp.id},
                include_ineligible=False,  # NFR03: hide ineligible peers & leave reasons
            )
            emp_orm_map = {e.id: e for e in eval_hr_repo.list_employees()}
            team_map = {t.id: t.name for t in eval_db.scalars(select(Team))}
            results: list[SwapPeerCandidateOut] = []
            for c in raw_candidates:
                peer = emp_orm_map.get(c["employee_id"])
                if peer is None:
                    continue
                results.append(
                    SwapPeerCandidateOut(
                        employee_id=peer.id,
                        employee_code=peer.emp_code,
                        employee_name=peer.full_name,
                        team_name=team_map.get(peer.team_id),
                        score=c["score"],
                        overtime_minutes=c["overtime_minutes"],
                        weekly_minutes=c["weekly_minutes"],
                        same_team=c["same_team"],
                        reasons=c["reasons"],
                    )
                )
            return results

    def preview_swap(self, actor: User, swap_id: UUID) -> ShiftSwapPreviewOut:
        """Compute exact OT & eligibility for the calling employee BEFORE consenting to an OPEN/DIRECT swap."""
        emp = self._require_employee(actor)
        swap = self.db.get(ShiftSwapRequest, swap_id)
        if swap is None:
            raise NotFoundError("Không tìm thấy yêu cầu đổi ca.")
        if swap.requester_employee_id == emp.id:
            return ShiftSwapPreviewOut(
                swap_id=swap.id,
                eligible=False,
                target_overtime_minutes=0,
                violations=[{"code": "SWAP_SELF", "message": "Bạn không thể tự nhận ca của chính mình."}],
            )
        if swap.status == SwapStatus.PENDING_PEER and swap.target_employee_id != emp.id:
            raise ForbiddenError("Yêu cầu đổi ca này được gửi cho đồng nghiệp khác.")
        if swap.status not in (SwapStatus.OPEN, SwapStatus.PENDING_PEER):
            return ShiftSwapPreviewOut(
                swap_id=swap.id,
                eligible=False,
                target_overtime_minutes=0,
                violations=[{"code": "SWAP_CLOSED", "message": "Yêu cầu đổi ca không còn mở nhận."}],
            )

        with self._eval_session(actor) as eval_db:
            eval_sched_vm = ScheduleViewModel(eval_db)
            eval_sched_repo = ScheduleRepository(eval_db)
            ver = eval_sched_repo.get_published_version(swap.week_start)
            if ver is None or ver.id != swap.version_id:
                return ShiftSwapPreviewOut(
                    swap_id=swap.id,
                    eligible=False,
                    target_overtime_minutes=0,
                    violations=[{"code": "BR08", "message": "Lịch công bố đã thay đổi phiên bản."}],
                )
            anchor = next((a for a in ver.assignments if a.id == swap.requester_assignment_id), None)
            if anchor is None:
                return ShiftSwapPreviewOut(
                    swap_id=swap.id,
                    eligible=False,
                    target_overtime_minutes=0,
                    violations=[{"code": "BR08", "message": "Phân công gốc không còn tồn tại."}],
                )
            grouped, _ = self._group_requester_assignments(ver, anchor)
            snapshot, _, _ = eval_sched_vm.build_snapshot(
                ver.week_start,
                mode=OptimizationMode.REPLAN,
                base_version_id=ver.id,
                replan_at=now_utc(),
                exclude_ot_version_id=ver.id,
            )
            try:
                _, target_ot = self._evaluate_target_for_swap(ver, snapshot, grouped, emp.id)
                return ShiftSwapPreviewOut(swap_id=swap.id, eligible=True, target_overtime_minutes=target_ot)
            except BusinessRuleError as exc:
                return ShiftSwapPreviewOut(
                    swap_id=swap.id,
                    eligible=False,
                    target_overtime_minutes=0,
                    violations=[{"code": exc.code, "message": exc.message}],
                )

    def create_swap(self, actor: User, payload: ShiftSwapCreate, meta: RequestMeta) -> ShiftSwapOut:
        emp = self._require_employee(actor)
        request_hash = compute_data_fingerprint(payload.model_dump(mode="json"))
        previous = self.ops_repo.find_idempotency(
            actor.id, "shift-swaps", meta.idempotency_key, request_hash
        )
        if previous is not None:
            swap_id = (previous.response_body or {}).get("swap_id")
            if swap_id:
                found = self.swap_repo.get_swap(UUID(str(swap_id)))
                if found is not None:
                    with self._eval_session(actor) as read_db:
                        return self._build_swap_out([found], read_db=read_db)[0]
            raise ConflictError("Yêu cầu đổi ca trước đó không còn tồn tại.")

        asgn = self.db.get(Assignment, payload.requester_assignment_id)
        if asgn is None or asgn.employee_id != emp.id:
            raise NotFoundError("Không tìm thấy phân công ca của bạn.")

        with self._eval_session(actor) as eval_db:
            eval_sched_vm = ScheduleViewModel(eval_db)
            eval_sched_repo = ScheduleRepository(eval_db)
            ver = eval_sched_repo.get_schedule_version(asgn.version_id)
            if ver is None or ver.status != ScheduleStatus.PUBLISHED:
                raise BusinessRuleError("BR08", "Chỉ được tạo yêu cầu đổi ca trên lịch đã công bố (PUBLISHED).")

            grouped, segment_no = self._group_requester_assignments(ver, asgn)
            anchor = grouped[0]

            existing = self.db.scalar(
                select(ShiftSwapRequest).where(
                    ShiftSwapRequest.requester_assignment_id.in_([a.id for a in grouped]),
                    ShiftSwapRequest.status.in_(ACTIVE_SWAP_STATUSES),
                )
            )
            if existing is not None:
                raise ConflictError("Ca này đã có yêu cầu đổi/nhượng ca đang chờ xử lý.")

            snapshot, _, _ = eval_sched_vm.build_snapshot(
                ver.week_start,
                mode=OptimizationMode.REPLAN,
                base_version_id=ver.id,
                replan_at=now_utc(),
                exclude_ot_version_id=ver.id,
            )
            shift = next((s for s in snapshot.shifts if s.id == anchor.shift_id), None)
            if shift is None:
                raise NotFoundError("Không tìm thấy ca làm việc.")
            self._assert_lead_time(shift)

            target_ot = 0
            if payload.mode == SwapMode.DIRECT:
                if payload.target_employee_id is None:
                    raise BusinessRuleError("SWAP_TARGET_REQUIRED", "Đổi ca trực tiếp 1-1 cần chọn đồng nghiệp nhận ca.")
                if payload.target_employee_id == emp.id:
                    raise BusinessRuleError("SWAP_SELF", "Không thể tự đổi ca với chính mình.")
                _, target_ot = self._evaluate_target_for_swap(ver, snapshot, grouped, payload.target_employee_id)
                initial_status = SwapStatus.PENDING_PEER
            else:
                if payload.target_employee_id is not None:
                    raise BusinessRuleError("SWAP_OPEN_NO_TARGET", "Nhượng ca mở (OPEN) không chỉ định sẵn người nhận.")
                initial_status = SwapStatus.OPEN

            swap = ShiftSwapRequest(
                version_id=ver.id,
                week_start=ver.week_start,
                requester_employee_id=emp.id,
                requester_assignment_id=anchor.id,
                shift_id=anchor.shift_id,
                position_id=anchor.position_id,
                segment_no=segment_no,
                mode=payload.mode,
                target_employee_id=payload.target_employee_id,
                target_overtime_minutes=target_ot,
                reason=payload.reason.strip() if payload.reason else None,
                status=initial_status,
            )
            self.db.add(swap)
            self.db.flush()

            if payload.mode == SwapMode.DIRECT and payload.target_employee_id is not None:
                ot_note = f" (phát sinh +{target_ot / 60:.1f}h OT)" if target_ot > 0 else ""
                target_emp_orm = HRRepository(eval_db).get_employee(payload.target_employee_id)
                if target_emp_orm and target_emp_orm.user_id:
                    self.ops_repo.add_notification(
                        Notification(
                            user_id=target_emp_orm.user_id,
                            type="SHIFT_SWAP_REQUESTED",
                            title="Bạn có lời mời đổi ca mới",
                            body=f"{emp.full_name} muốn nhượng/đổi ca cho bạn{ot_note}.",
                            payload={"swap_id": str(swap.id), "week_start": ver.week_start.isoformat()},
                        )
                    )

            self.ops_repo.add_audit_log(
                AuditLog(
                    actor_user_id=actor.id,
                    audit_scope=AuditScope.SCHEDULING,
                    action="SHIFT_SWAP_CREATED",
                    entity_type="shift_swap_request",
                    entity_id=swap.id,
                    after_state={"mode": swap.mode.value, "status": swap.status.value, "week_start": ver.week_start.isoformat()},
                    request_id=meta.request_id,
                    ip_address=meta.ip_address,
                    user_agent=meta.user_agent,
                )
            )
            self.ops_repo.save_idempotency(
                actor.id,
                "shift-swaps",
                meta.idempotency_key,
                request_hash,
                201,
                {"swap_id": str(swap.id)},
            )
            out = self._build_swap_out([swap], read_db=eval_db)[0]
            self.db.commit()
            return out

    def respond_swap(self, actor: User, swap_id: UUID, payload: ShiftSwapRespond, meta: RequestMeta) -> ShiftSwapOut:
        emp = self._require_employee(actor)
        swap = self.db.scalar(select(ShiftSwapRequest).where(ShiftSwapRequest.id == swap_id).with_for_update())
        if swap is None:
            raise NotFoundError("Không tìm thấy yêu cầu đổi ca.")
        if swap.requester_employee_id == emp.id:
            raise BusinessRuleError("SWAP_SELF", "Bạn không thể tự nhận ca của chính mình.")

        if swap.status == SwapStatus.PENDING_PEER:
            if swap.target_employee_id != emp.id:
                raise ForbiddenError("Yêu cầu đổi ca này được gửi cho đồng nghiệp khác.")
        elif swap.status == SwapStatus.OPEN:
            if not payload.accept:
                raise BusinessRuleError("SWAP_INVALID_STATE", "Không thể từ chối ca đang mở; chỉ có thể nhận ca.")
        else:
            raise ConflictError("Yêu cầu đổi ca không còn ở trạng thái chờ đồng nghiệp xác nhận.")

        now = now_utc()
        with self._eval_session(actor) as eval_db:
            if not payload.accept:
                swap.status = SwapStatus.REJECTED
                swap.peer_responded_at = now
                swap.review_note = payload.note.strip() if payload.note else "Đồng nghiệp từ chối đổi ca."
                req_emp = HRRepository(eval_db).get_employee(swap.requester_employee_id)
                if req_emp and req_emp.user_id:
                    self.ops_repo.add_notification(
                        Notification(
                            user_id=req_emp.user_id,
                            type="SHIFT_SWAP_REJECTED",
                            title="Lời mời đổi ca bị từ chối",
                            body=f"{emp.full_name} đã từ chối yêu cầu đổi ca của bạn.",
                            payload={"swap_id": str(swap.id)},
                        )
                    )
                out = self._build_swap_out([swap], read_db=eval_db)[0]
                self.db.commit()
                return out

            eval_sched_vm = ScheduleViewModel(eval_db)
            eval_sched_repo = ScheduleRepository(eval_db)
            ver = eval_sched_repo.get_published_version(swap.week_start)
            if ver is None or ver.id != swap.version_id:
                raise ConflictError("Lịch công bố đã thay đổi, yêu cầu đổi ca này không còn hiệu lực.")
            anchor = next((a for a in ver.assignments if a.id == swap.requester_assignment_id), None)
            if anchor is None:
                raise ConflictError("Phân công gốc không còn tồn tại trong lịch công bố.")
            grouped, _ = self._group_requester_assignments(ver, anchor)

            snapshot, _, _ = eval_sched_vm.build_snapshot(
                ver.week_start,
                mode=OptimizationMode.REPLAN,
                base_version_id=ver.id,
                replan_at=now,
                exclude_ot_version_id=ver.id,
            )
            _, target_ot = self._evaluate_target_for_swap(ver, snapshot, grouped, emp.id)

            # BR07/BR13: If OT is incurred on OPEN claim or changed since quote, require explicit matching acceptance
            if payload.accepted_overtime_minutes is not None and payload.accepted_overtime_minutes != target_ot:
                raise ConflictError(
                    f"Số phút OT dự kiến đã thay đổi ({target_ot} phút). Vui lòng xem lại và xác nhận lại OT tự nguyện."
                )
            if swap.mode == SwapMode.OPEN and target_ot > 0 and payload.accepted_overtime_minutes is None:
                raise ConflictError(
                    f"Nhận ca mở này phát sinh +{target_ot / 60:.1f}h OT. Vui lòng xem trước và xác nhận đồng ý OT tự nguyện."
                )

            swap.target_employee_id = emp.id
            swap.target_overtime_minutes = target_ot
            swap.peer_responded_at = now
            swap.status = SwapStatus.PENDING_APPROVAL

            req_emp = HRRepository(eval_db).get_employee(swap.requester_employee_id)
            if req_emp and req_emp.user_id:
                self.ops_repo.add_notification(
                    Notification(
                        user_id=req_emp.user_id,
                        type="SHIFT_SWAP_PEER_ACCEPTED",
                        title="Đồng nghiệp đã nhận ca — chờ Quản lý duyệt",
                        body=f"{emp.full_name} đã đồng ý nhận ca của bạn. Yêu cầu đang chờ Quản lý phê duyệt.",
                        payload={"swap_id": str(swap.id)},
                    )
                )
            self.ops_repo.add_audit_log(
                AuditLog(
                    actor_user_id=actor.id,
                    audit_scope=AuditScope.SCHEDULING,
                    action="SHIFT_SWAP_PEER_ACCEPTED",
                    entity_type="shift_swap_request",
                    entity_id=swap.id,
                    after_state={"target_employee_id": str(emp.id), "target_overtime_minutes": target_ot},
                    request_id=meta.request_id,
                    ip_address=meta.ip_address,
                    user_agent=meta.user_agent,
                )
            )
            out = self._build_swap_out([swap], read_db=eval_db)[0]
            self.db.commit()
            return out

    def cancel_swap(self, actor: User, swap_id: UUID, meta: RequestMeta) -> ShiftSwapOut:
        emp = self._require_employee(actor)
        swap = self.db.scalar(select(ShiftSwapRequest).where(ShiftSwapRequest.id == swap_id).with_for_update())
        if swap is None:
            raise NotFoundError("Không tìm thấy yêu cầu đổi ca.")
        if swap.requester_employee_id != emp.id:
            raise ForbiddenError("Chỉ người tạo mới có quyền hủy yêu cầu đổi ca.")
        if swap.status not in ACTIVE_SWAP_STATUSES:
            raise ConflictError("Yêu cầu đổi ca đã kết thúc, không thể hủy.")
        swap.status = SwapStatus.CANCELLED
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="SHIFT_SWAP_CANCELLED",
                entity_type="shift_swap_request",
                entity_id=swap.id,
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        with self._eval_session(actor) as read_db:
            out = self._build_swap_out([swap], read_db=read_db)[0]
        self.db.commit()
        return out

    def decide_swap(self, actor: User, swap_id: UUID, payload: ShiftSwapDecision, meta: RequestMeta) -> ShiftSwapOut:
        swap = self.db.scalar(select(ShiftSwapRequest).where(ShiftSwapRequest.id == swap_id).with_for_update())
        if swap is None:
            raise NotFoundError("Không tìm thấy yêu cầu đổi ca.")
        self.schedule_vm.assert_week_scope(actor, swap.week_start)
        if swap.status != SwapStatus.PENDING_APPROVAL or swap.target_employee_id is None:
            raise ConflictError("Yêu cầu đổi ca chưa ở trạng thái chờ Quản lý duyệt.")

        now = now_utc()
        if not payload.approved:
            swap.status = SwapStatus.REJECTED
            swap.reviewer_id = actor.id
            swap.reviewed_at = now
            swap.review_note = payload.review_note.strip() if payload.review_note else None
            for emp_id in (swap.requester_employee_id, swap.target_employee_id):
                self._notify_employee(
                    emp_id,
                    "SHIFT_SWAP_REJECTED",
                    "Yêu cầu đổi ca không được duyệt",
                    payload.review_note or "Quản lý đã từ chối yêu cầu đổi ca.",
                    {"swap_id": str(swap.id)},
                )
            self.ops_repo.add_audit_log(
                AuditLog(
                    actor_user_id=actor.id,
                    audit_scope=AuditScope.SCHEDULING,
                    action="SHIFT_SWAP_REJECTED",
                    entity_type="shift_swap_request",
                    entity_id=swap.id,
                    request_id=meta.request_id,
                    ip_address=meta.ip_address,
                    user_agent=meta.user_agent,
                )
            )
            out = self._build_swap_out([swap])[0]
            self.db.commit()
            return out

        # ACID approval: lock affected week(s) in chronological order, re-validate 100%, publish new version
        next_week = swap.week_start + timedelta(days=7)
        self.sched_repo.lock_week(swap.week_start)
        old_pub = self.sched_repo.get_published_version(swap.week_start)
        if old_pub is None or old_pub.id != swap.version_id:
            raise ConflictError("Lịch công bố đã thay đổi phiên bản; nhân viên cần tạo lại yêu cầu đổi ca.")
        anchor = next((a for a in old_pub.assignments if a.id == swap.requester_assignment_id), None)
        if anchor is None:
            raise ConflictError("Phân công gốc không còn tồn tại trong lịch công bố.")
        grouped, _ = self._group_requester_assignments(old_pub, anchor)

        snapshot, rv, current_fp = self.schedule_vm.build_snapshot(
            old_pub.week_start,
            mode=OptimizationMode.REPLAN,
            base_version_id=old_pub.id,
            replan_at=now,
            exclude_ot_version_id=old_pub.id,
        )
        shift_map = {s.id: s for s in snapshot.shifts}
        swapped_shift = shift_map.get(anchor.shift_id)
        if swapped_shift is None:
            raise NotFoundError("Không tìm thấy ca làm việc trong phiên bản lịch.")

        _, week_end_utc = week_bounds_utc(old_pub.week_start)
        spills_into_next_week = swapped_shift.end_at > week_end_utc
        if spills_into_next_week:
            self.sched_repo.lock_week(next_week)

        proposed_specs, target_ot = self._evaluate_target_for_swap(old_pub, snapshot, grouped, swap.target_employee_id)

        # Fix #4: Do not silently approve if OT increased after employee consented
        if target_ot > swap.target_overtime_minutes:
            raise ConflictError(
                f"Số phút OT của người nhận tăng từ {swap.target_overtime_minutes} lên {target_ot} phút do thay đổi work_plan; cần nhân viên xác nhận lại."
            )

        swapped_keys = {(seg.shift_id, seg.position_id, seg.slot_no, seg.segment_no) for seg in grouped}

        try:
            new_ver = ScheduleVersion(
                monthly_plan_id=old_pub.monthly_plan_id,
                week_start=old_pub.week_start,
                version_no=self.sched_repo.get_next_schedule_version_no(old_pub.week_start),
                parent_version_id=old_pub.id,
                rule_version_id=rv.id,
                status=ScheduleStatus.DRAFT,
                readiness=ScheduleReadiness.READY,
                data_fingerprint=current_fp,
                revision=1,
                created_by=actor.id,
            )
            self.sched_repo.add_schedule_version(new_ver)
            emp_spec_map = {e.id: e for e in snapshot.employees}
            for spec in proposed_specs:
                sh = shift_map.get(spec.shift_id)
                emp_spec = emp_spec_map.get(spec.employee_id)
                recomputed_ot = compute_ot_slices(emp_spec, spec.start_at, spec.end_at)[0] if emp_spec else spec.overtime_minutes
                new_ver.assignments.append(
                    Assignment(
                        version_id=new_ver.id,
                        module_id=sh.module_id if sh else None,
                        shift_id=spec.shift_id,
                        position_id=spec.position_id,
                        employee_id=spec.employee_id,
                        slot_no=spec.slot_no,
                        segment_no=spec.segment_no,
                        start_at=spec.start_at,
                        end_at=spec.end_at,
                        home_team_id=spec.home_team_id,
                        assigned_team_id=spec.assigned_team_id,
                        overtime_minutes=recomputed_ot,
                        is_split=spec.is_split,
                        is_locked=spec.is_locked,
                    )
                )
            self.db.flush()

            # Fix #5: Bind ACCEPTED OvertimeRequest records to the cloned version's new assignment IDs
            for a in new_ver.assignments:
                if a.overtime_minutes <= 0:
                    continue
                key = (a.shift_id, a.position_id, a.slot_no, a.segment_no)
                responded_at = swap.peer_responded_at or now if key in swapped_keys else (old_pub.published_at or now)
                sig = compute_assignment_signature(
                    assignment_id=a.id,
                    shift_id=a.shift_id,
                    start_at=a.start_at,
                    end_at=a.end_at,
                    position_id=a.position_id,
                )
                self.ops_repo.add_overtime_request(
                    OvertimeRequest(
                        version_id=new_ver.id,
                        assignment_id=a.id,
                        employee_id=a.employee_id,
                        ot_minutes=a.overtime_minutes,
                        assignment_signature_hash=sig,
                        status=OTRequestStatus.ACCEPTED,
                        expires_at=a.start_at,
                        responded_at=responded_at,
                    )
                )

            batch = PublicationBatch(published_by=actor.id)
            self.sched_repo.add_publication_batch(batch)
            self.schedule_vm._commit_single_publish(actor, new_ver, batch, meta, snapshot=snapshot)
            self.db.flush()

            # Fix #6: If Sunday-night swap spills into next week, validate next week's PUBLISHED schedule too
            if spills_into_next_week:
                next_pub = self.sched_repo.get_published_version(next_week)
                if next_pub is not None:
                    next_snap, _, _ = self.schedule_vm.build_snapshot(
                        next_week,
                        mode=OptimizationMode.REPLAN,
                        base_version_id=next_pub.id,
                        replan_at=now,
                        exclude_ot_version_id=next_pub.id,
                    )
                    next_report = self.validator.validate(
                        next_snap,
                        [self.schedule_vm._to_assignment_spec(a) for a in next_pub.assignments],
                    )
                    if next_report.violations:
                        first = next_report.violations[0]
                        raise BusinessRuleError(
                            first.code,
                            f"Đổi ca vắt qua tuần kế tiếp ({next_week}) gây vi phạm: {first.message}",
                        )

            self.sched_repo.mark_drafts_stale(old_pub.week_start)

            swap.status = SwapStatus.APPROVED
            swap.target_overtime_minutes = target_ot
            swap.reviewer_id = actor.id
            swap.reviewed_at = now
            swap.review_note = payload.review_note.strip() if payload.review_note else None
            swap.resulting_version_id = new_ver.id

            for emp_id in (swap.requester_employee_id, swap.target_employee_id):
                self._notify_employee(
                    emp_id,
                    "SHIFT_SWAP_APPROVED",
                    "Yêu cầu đổi ca đã được duyệt",
                    f"Lịch tuần {old_pub.week_start} đã được cập nhật sang phiên bản v{new_ver.version_no}.",
                    {"swap_id": str(swap.id), "version_id": str(new_ver.id)},
                )
            self.ops_repo.add_audit_log(
                AuditLog(
                    actor_user_id=actor.id,
                    audit_scope=AuditScope.SCHEDULING,
                    action="SHIFT_SWAP_APPROVED",
                    entity_type="shift_swap_request",
                    entity_id=swap.id,
                    after_state={
                        "resulting_version_id": str(new_ver.id),
                        "version_no": new_ver.version_no,
                        "target_overtime_minutes": target_ot,
                    },
                    request_id=meta.request_id,
                    ip_address=meta.ip_address,
                    user_agent=meta.user_agent,
                )
            )
            out = self._build_swap_out([swap])[0]
            self.db.commit()
            return out
        except Exception:
            self.db.rollback()
            raise

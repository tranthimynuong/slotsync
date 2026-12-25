import logging
from datetime import date, timedelta
from uuid import UUID

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import (
    now_utc,
    overlap_minutes,
    week_start_of,
    weekly_cutoff_schedule,
)
from app.models.enums import (
    AuditScope,
    IncidentStatus,
    LeaveStatus,
    LeaveType,
    OptimizationMode,
    ScheduleReadiness,
    ScheduleStatus,
    UserRole,
)
from app.models.identity import User
from app.models.operations import AuditLog, Incident, Notification
from app.models.requests import LeaveRequest, Preference
from app.repositories.hr_repo import HRRepository
from app.repositories.ops_repo import OperationsRepository
from app.repositories.request_repo import RequestRepository
from app.repositories.schedule_repo import ScheduleRepository
from app.repositories.shift_repo import ShiftRepository
from app.scheduling.fingerprint import compute_data_fingerprint
from app.schemas.requests import (
    AffectedShiftOut,
    AffectedWeekOut,
    LeaveDecisionRequest,
    LeaveRequestCreate,
    LeaveRequestOut,
    PreferencesUpsertRequest,
)
from app.schemas.scheduling import OptimizationRunCreate

logger = logging.getLogger(__name__)


class RequestViewModel:
    def __init__(self, db: Session) -> None:
        self.db = db
        self.req_repo = RequestRepository(db)
        self.hr_repo = HRRepository(db)
        self.sched_repo = ScheduleRepository(db)
        self.shift_repo = ShiftRepository(db)
        self.ops_repo = OperationsRepository(db)

    def _require_employee_for_user(self, user: User):
        emp = self.hr_repo.get_employee_by_user(user.id)
        if emp is None:
            raise BusinessRuleError("ERR_NO_EMPLOYEE_PROFILE", "Tài khoản chưa liên kết hồ sơ nhân viên.")
        return emp

    # ---- Preferences (FR03) ----
    def list_preferences(self, actor: User, week_start: date | None = None) -> list[Preference]:
        if actor.role == UserRole.EMPLOYEE:
            emp = self._require_employee_for_user(actor)
            return self.req_repo.list_preferences(week_start=week_start, employee_id=emp.id)
        if actor.role == UserRole.TEAM_LEAD:
            team_ids = [t.id for t in self.hr_repo.get_teams_by_lead(actor.id)]
            emp_ids = [e.id for e in self.hr_repo.list_employees(team_ids=team_ids)]
            return self.req_repo.list_preferences(week_start=week_start, employee_ids=emp_ids)
        return self.req_repo.list_preferences(week_start=week_start)

    def upsert_preferences(self, actor: User, payload: PreferencesUpsertRequest) -> list[Preference]:
        emp = self._require_employee_for_user(actor)
        results: list[Preference] = []
        changed_weeks = set()
        active_rule = self.sched_repo.get_active_rule_version()
        extra_cfg = active_rule.extra_config if active_rule else None
        for item in payload.items:
            shift = self.shift_repo.get_shift(item.shift_id)
            if shift is None:
                raise NotFoundError("Không tìm thấy ca đăng ký nguyện vọng.")
            cutoff_info = weekly_cutoff_schedule(shift.week_start, extra_cfg)
            cutoff_exclusive = cutoff_info["employee_cutoff_exclusive"]
            if now_utc() >= cutoff_exclusive:
                raise BusinessRuleError(
                    "BR12",
                    f"Đã qua hạn chốt đăng ký nguyện vọng ({cutoff_info['employee_cutoff_display']}).",
                )
            changed_weeks.add(shift.week_start)
            existing = self.req_repo.get_preference(emp.id, item.shift_id)
            if existing is not None:
                existing.preference_type = item.preference_type
                results.append(existing)
            else:
                pref = Preference(
                    employee_id=emp.id,
                    shift_id=item.shift_id,
                    preference_type=item.preference_type,
                )
                self.req_repo.add_preference(pref)
                results.append(pref)
        for week_start in changed_weeks:
            self.sched_repo.mark_drafts_stale(week_start)
        self.db.commit()
        return results

    # ---- Leave Requests (FR04, BR09, BR10, T05-T08) ----
    def list_leave_requests(
        self,
        actor: User,
        status: LeaveStatus | None = None,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[LeaveRequest]:
        if actor.role == UserRole.EMPLOYEE:
            emp = self._require_employee_for_user(actor)
            return self.req_repo.list_leave_requests(
                employee_id=emp.id, status=status, limit=limit, offset=offset
            )
        if actor.role == UserRole.TEAM_LEAD:
            team_ids = [t.id for t in self.hr_repo.get_teams_by_lead(actor.id)]
            emp_ids = [e.id for e in self.hr_repo.list_employees(team_ids=team_ids)]
            return self.req_repo.list_leave_requests(
                employee_ids=emp_ids, status=status, limit=limit, offset=offset
            )
        return self.req_repo.list_leave_requests(status=status, limit=limit, offset=offset)

    def list_leave_details(
        self,
        actor: User,
        status: LeaveStatus | None = None,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[LeaveRequestOut]:
        leaves = self.list_leave_requests(actor, status, limit=limit, offset=offset)
        if not leaves:
            return []
        published = self.sched_repo.list_published_assignments_in_window(
            window_start=min(lv.start_at for lv in leaves), window_end=max(lv.end_at for lv in leaves)
        )
        drafts = self.sched_repo.list_schedule_versions(status=ScheduleStatus.DRAFT, include_counts=False)
        readiness_labels = {
            ScheduleReadiness.STALE: "stale", ScheduleReadiness.INVALID: "short",
            ScheduleReadiness.WAITING_OT: "pending_consent", ScheduleReadiness.READY: "ready",
        }
        results = []
        for leave in leaves:
            out = LeaveRequestOut.model_validate(leave)
            out.affected = [
                AffectedShiftOut(shift_id=a.shift_id, assignment_id=a.id, week_start=a.version.week_start,
                                 position_id=a.position_id, starts_at=a.start_at, ends_at=a.end_at)
                for a in published if a.employee_id == leave.employee_id and overlap_minutes(a.start_at,a.end_at,leave.start_at,leave.end_at)>0
            ]
            for week in sorted({a.week_start for a in out.affected}):
                draft = next((d for d in drafts if d.week_start==week and d.leave_request_id==leave.id), None)
                out.affected_weeks.append(AffectedWeekOut(week_start=week, draft_id=draft.id if draft else None,
                                                          draft_status=readiness_labels[draft.readiness] if draft else "none"))
            results.append(out)
        return results

    def create_leave_request(
        self,
        actor: User,
        payload: LeaveRequestCreate,
        meta: RequestMeta,
    ) -> LeaveRequest:
        emp = self._require_employee_for_user(actor)
        request_hash = compute_data_fingerprint(payload.model_dump(mode="json"))
        previous = self.ops_repo.find_idempotency(
            actor.id, "leave-requests", meta.idempotency_key, request_hash
        )
        if previous is not None:
            leave_id = (previous.response_body or {}).get("leave_id")
            if leave_id:
                found = self.req_repo.get_leave_request(UUID(str(leave_id)))
                if found is not None:
                    return found
            raise ConflictError("Đơn nghỉ phép trước đó không còn tồn tại.")

        if payload.end_at <= payload.start_at:
            raise BusinessRuleError("BR01", "Thời điểm kết thúc nghỉ phải sau thời điểm bắt đầu.")

        now = now_utc()
        # BR10 & BR12: Emergency leave records immediate unavailability;
        # Planned leave submitted after Thursday 23:59 VN cutoff is flagged as late exception.
        is_late_exception = False
        if payload.leave_type == LeaveType.PLANNED:
            active_rule = self.sched_repo.get_active_rule_version()
            leave_week = week_start_of(payload.start_at)
            cutoff_info = weekly_cutoff_schedule(leave_week, active_rule.extra_config if active_rule else None)
            if now >= cutoff_info["employee_cutoff_exclusive"]:
                is_late_exception = True

        initial_status = (
            LeaveStatus.APPROVED if payload.leave_type == LeaveType.EMERGENCY else LeaveStatus.PENDING
        )
        leave = LeaveRequest(
            employee_id=emp.id,
            leave_type=payload.leave_type,
            start_at=payload.start_at,
            end_at=payload.end_at,
            reason=payload.reason,
            status=initial_status,
            reviewed_at=now if initial_status == LeaveStatus.APPROVED else None,
            is_late_exception=is_late_exception,
        )
        try:
            self.req_repo.add_leave_request(leave)
        except IntegrityError as exc:
            self.db.rollback()
            raise ConflictError("Đơn nghỉ phép bị trùng thời gian với một đơn nghỉ khác đang hiệu lực.") from exc

        replan_weeks = set()
        # BR09 & BR10: Emergency leave splits started shifts into Incidents & marks affected weeks stale
        if payload.leave_type == LeaveType.EMERGENCY:
            affected = self.sched_repo.list_published_assignments_in_window(window_start=payload.start_at,window_end=payload.end_at)
            incident_shifts = set()
            for asgn in affected:
                if asgn.employee_id != emp.id:
                    continue
                shift = self.shift_repo.get_shift(asgn.shift_id)
                if shift is None:
                    continue
                self.sched_repo.mark_drafts_stale(shift.week_start)
                if shift.start_at <= now:
                    if shift.id in incident_shifts:
                        continue
                    incident_shifts.add(shift.id)
                    self.ops_repo.add_incident(Incident(shift_id=shift.id, employee_id=emp.id,
                        leave_request_id=leave.id, reported_by=actor.id, unavailable_from=max(now,payload.start_at),
                        status=IncidentStatus.OPEN, resolution_note=payload.reason))
                else:
                    replan_weeks.add(shift.week_start)
            for wk in self._weeks_in_range(payload.start_at,payload.end_at):
                self.sched_repo.mark_drafts_stale(wk)
            self.ops_repo.notify_managers(notif_type="EMERGENCY_LEAVE", title="Có báo nghỉ khẩn cấp",
                body="Kiểm tra sự cố và bản nháp tái lập lịch.", payload={"leave_request_id": str(leave.id)})

        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="LEAVE_REQUEST_SUBMITTED",
                entity_type="leave_request",
                entity_id=leave.id,
                after_state={
                    "leave_type": leave.leave_type.value,
                    "status": leave.status.value,
                    "start_at": leave.start_at.isoformat(),
                    "end_at": leave.end_at.isoformat(),
                },
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.ops_repo.save_idempotency(
            actor.id,
            "leave-requests",
            meta.idempotency_key,
            request_hash,
            201,
            {"leave_id": str(leave.id)},
        )
        self.db.commit()
        if replan_weeks:
            from app.core.database import worker_session_factory
            from app.viewmodels.schedule_vm import ScheduleViewModel
            for wk in sorted(replan_weeks):
                try:
                    with worker_session_factory()() as worker_db:
                        ScheduleViewModel(worker_db).create_optimization_run(actor,
                            OptimizationRunCreate(week_start=wk,mode=OptimizationMode.REPLAN,leave_request_id=leave.id),
                            RequestMeta(meta.request_id,meta.ip_address,meta.user_agent,None),
                            emergency_leave_trigger=True)
                except Exception:
                    logger.exception("Failed to queue emergency replan for week %s",wk)
        return leave

    def cancel_leave_request(self, actor: User, leave_id: UUID, meta: RequestMeta) -> LeaveRequest:
        emp = self._require_employee_for_user(actor)
        leave = self.req_repo.get_leave_request(leave_id, for_update=True)
        if leave is None:
            raise NotFoundError("Không tìm thấy đơn nghỉ phép.")
        if leave.employee_id != emp.id:
            raise ForbiddenError("Bạn chỉ được hủy đơn nghỉ của chính mình.")
        if leave.status != LeaveStatus.PENDING:
            raise BusinessRuleError("BR10", "Chỉ có thể hủy đơn nghỉ đang ở trạng thái PENDING.")
        if leave.start_at <= now_utc():
            raise BusinessRuleError("BR10", "Không thể hủy đơn nghỉ đã qua thời điểm bắt đầu.")

        leave.status = LeaveStatus.CANCELLED
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="LEAVE_DECISION_RECORDED",
                entity_type="leave_request",
                entity_id=leave.id,
                after_state={"status": LeaveStatus.CANCELLED.value},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return leave

    def decide_leave_request(
        self,
        actor: User,
        leave_id: UUID,
        payload: LeaveDecisionRequest,
        meta: RequestMeta,
    ) -> LeaveRequest:
        if payload.decision not in (LeaveStatus.APPROVED, LeaveStatus.REJECTED):
            raise BusinessRuleError("BR10", "Quyết định chỉ chấp nhận APPROVED hoặc REJECTED.")

        leave = self.req_repo.get_leave_request(leave_id, for_update=True)
        if leave is None:
            raise NotFoundError("Không tìm thấy đơn nghỉ phép.")
        if leave.status != LeaveStatus.PENDING:
            raise BusinessRuleError("BR10", "Đơn nghỉ phép này đã được xử lý trước đó.")

        now = now_utc()
        if payload.decision == LeaveStatus.REJECTED:
            leave.status = LeaveStatus.REJECTED
            leave.reviewer_id = actor.id
            leave.reviewed_at = now
            leave.review_note = payload.review_note
            self._notify_employee_leave(leave)
            self.ops_repo.add_audit_log(
                AuditLog(
                    actor_user_id=actor.id,
                    audit_scope=AuditScope.SCHEDULING,
                    action="LEAVE_DECISION_RECORDED",
                    entity_type="leave_request",
                    entity_id=leave.id,
                    after_state={"status": LeaveStatus.REJECTED.value},
                    request_id=meta.request_id,
                    ip_address=meta.ip_address,
                    user_agent=meta.user_agent,
                )
            )
            self.db.commit()
            return leave

        # APPROVED path: BR10 & T05/T06 — check if leave overlaps any PUBLISHED assignment
        affected_weeks = self._weeks_in_range(leave.start_at, leave.end_at)
        conflicting_weeks: list[date] = []
        for wk in affected_weeks:
            pub = self.sched_repo.get_published_version(wk)
            if pub is None:
                continue
            has_conflict = any(
                a.employee_id == leave.employee_id
                and overlap_minutes(a.start_at, a.end_at, leave.start_at, leave.end_at) > 0
                for a in pub.assignments
            )
            if has_conflict:
                conflicting_weeks.append(wk)

        if conflicting_weeks:
            # Must provide valid replacement drafts for EVERY conflicting week (T05, T06)
            if not payload.replacement_version_ids:
                raise BusinessRuleError(
                    "BR10",
                    "Đơn nghỉ trùng lịch đã công bố. Bắt buộc phải chạy tái lập lịch và cung cấp bản nháp thay thế đủ 100% định biên trước khi duyệt.",
                    details={"conflicting_weeks": [w.isoformat() for w in conflicting_weeks]},
                )

            from app.viewmodels.schedule_vm import ScheduleViewModel

            sched_vm = ScheduleViewModel(self.db)
            # Temporarily mark leave as approved inside this transaction so validator checks against it;
            # any failure raises and rolls back atomically (T06)!
            leave.status = LeaveStatus.APPROVED
            leave.reviewer_id = actor.id
            leave.reviewed_at = now
            leave.review_note = payload.review_note
            self.db.flush()

            try:
                sched_vm.publish_multi_week_atomic(
                    actor=actor,
                    version_ids=payload.replacement_version_ids,
                    required_weeks=conflicting_weeks,
                    leave_request_id=leave.id,
                    meta=meta,
                )
            except Exception:
                self.db.rollback()
                raise
        else:
            leave.status = LeaveStatus.APPROVED
            leave.reviewer_id = actor.id
            leave.reviewed_at = now
            leave.review_note = payload.review_note
            for wk in affected_weeks:
                self.sched_repo.mark_drafts_stale(wk)

        self._notify_employee_leave(leave)
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="LEAVE_DECISION_RECORDED",
                entity_type="leave_request",
                entity_id=leave.id,
                after_state={"status": LeaveStatus.APPROVED.value},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return leave

    def _notify_employee_leave(self, leave: LeaveRequest) -> None:
        emp = self.hr_repo.get_employee(leave.employee_id)
        if emp and emp.user_id:
            self.ops_repo.add_notification(
                Notification(
                    user_id=emp.user_id,
                    type="LEAVE_DECISION",
                    title=f"Đơn nghỉ phép đã chuyển trạng thái {leave.status.value}",
                    body=leave.review_note or "",
                    payload={"leave_request_id": str(leave.id), "status": leave.status.value},
                )
            )

    @staticmethod
    def _weeks_in_range(start_at, end_at) -> list[date]:
        w_start = week_start_of(start_at)
        w_end = week_start_of(end_at - timedelta(seconds=1))
        weeks: list[date] = []
        cur = w_start
        while cur <= w_end:
            weeks.append(cur)
            cur += timedelta(days=7)
        return weeks

from uuid import UUID

from sqlalchemy.orm import Session

from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ForbiddenError, NotFoundError
from app.core.time import now_utc
from app.models.enums import (
    AuditScope,
    IncidentStatus,
    LeaveStatus,
    OTRequestStatus,
    ProposalStatus,
    ScheduleReadiness,
    UserRole,
)
from app.models.identity import User
from app.models.operations import (
    AuditLog,
    Incident,
    Notification,
    OvertimeRequest,
    TransferProposal,
)
from app.models.scheduling import RuleVersion
from app.repositories.hr_repo import HRRepository
from app.repositories.ops_repo import OperationsRepository
from app.repositories.request_repo import RequestRepository
from app.repositories.schedule_repo import ScheduleRepository
from app.schemas.operations import (
    DashboardOut,
    IncidentCreate,
    IncidentResolveRequest,
    OvertimeRespondRequest,
    TransferProposalCreate,
    TransferProposalReview,
)
from app.schemas.scheduling import RuleVersionCreate


class OperationsViewModel:
    def __init__(self, db: Session) -> None:
        self.db = db
        self.ops_repo = OperationsRepository(db)
        self.hr_repo = HRRepository(db)
        self.sched_repo = ScheduleRepository(db)
        self.req_repo = RequestRepository(db)

    # ---- Overtime Requests (FR09, BR07) ----
    def list_overtime_requests(
        self,
        actor: User,
        version_id: UUID | None = None,
    ) -> list[OvertimeRequest]:
        if actor.role == UserRole.EMPLOYEE:
            emp = self.hr_repo.get_employee_by_user(actor.id)
            if emp is None:
                return []
            return self.ops_repo.list_overtime_requests(version_id=version_id, employee_id=emp.id)
        return self.ops_repo.list_overtime_requests(version_id=version_id)

    def respond_overtime(
        self,
        actor: User,
        ot_id: UUID,
        payload: OvertimeRespondRequest,
        meta: RequestMeta,
    ) -> OvertimeRequest:
        if payload.decision not in (OTRequestStatus.ACCEPTED, OTRequestStatus.REJECTED):
            raise BusinessRuleError("BR07", "Phản hồi OT chỉ chấp nhận ACCEPTED hoặc REJECTED.")

        req = self.ops_repo.get_overtime_request(ot_id)
        if req is None:
            raise NotFoundError("Không tìm thấy đề nghị OT.")

        emp = self.hr_repo.get_employee_by_user(actor.id)
        if emp is None or req.employee_id != emp.id:
            raise ForbiddenError("Chỉ nhân viên được đề nghị mới có quyền phản hồi OT này.")

        now = now_utc()
        if req.status != OTRequestStatus.PENDING:
            raise BusinessRuleError("BR07", f"Đề nghị OT đang ở trạng thái {req.status.value}, không thể phản hồi.")
        if req.expires_at <= now:
            req.status = OTRequestStatus.EXPIRED
            self.db.commit()
            raise BusinessRuleError("BR07", "Đề nghị OT đã quá hạn phản hồi.")

        req.status = payload.decision
        req.responded_at = now
        req.response_note = payload.response_note

        # Update parent draft readiness immediately
        ver = self.sched_repo.get_schedule_version(req.version_id)
        if ver is not None and payload.decision == OTRequestStatus.REJECTED:
            ver.readiness = ScheduleReadiness.INVALID

        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="OVERTIME_CONSENT_RECORDED",
                entity_type="overtime_request",
                entity_id=req.id,
                after_state={"status": req.status.value},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return req

    # ---- Incidents (BR09, T08) ----
    def list_incidents(self, status: IncidentStatus | None = None) -> list[Incident]:
        return self.ops_repo.list_incidents(status=status)

    def create_incident(self, actor: User, payload: IncidentCreate, meta: RequestMeta) -> Incident:
        inc = Incident(
            shift_id=payload.shift_id,
            employee_id=payload.employee_id,
            leave_request_id=payload.leave_request_id,
            reported_by=actor.id,
            unavailable_from=payload.unavailable_from,
            status=IncidentStatus.OPEN,
            resolution_note=payload.resolution_note,
        )
        self.ops_repo.add_incident(inc)
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="INCIDENT_REPORTED",
                entity_type="incident",
                entity_id=inc.id,
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return inc

    def resolve_incident(
        self,
        actor: User,
        incident_id: UUID,
        payload: IncidentResolveRequest,
        meta: RequestMeta,
    ) -> Incident:
        inc = self.ops_repo.get_incident(incident_id)
        if inc is None:
            raise NotFoundError("Không tìm thấy sự cố.")
        inc.status = IncidentStatus.RESOLVED
        inc.resolution_note = payload.resolution_note
        inc.resolved_by = actor.id
        inc.resolved_at = now_utc()
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="INCIDENT_RESOLVED",
                entity_type="incident",
                entity_id=inc.id,
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return inc

    # ---- Transfer Proposals (FR08, FR12) ----
    def list_transfer_proposals(self, actor: User) -> list[TransferProposal]:
        if actor.role == UserRole.TEAM_LEAD:
            team_ids = [t.id for t in self.hr_repo.get_teams_by_lead(actor.id)]
            return self.ops_repo.list_transfer_proposals(team_ids=team_ids)
        return self.ops_repo.list_transfer_proposals()

    def create_transfer_proposal(
        self,
        actor: User,
        payload: TransferProposalCreate,
        meta: RequestMeta,
    ) -> TransferProposal:
        teams = self.hr_repo.get_teams_by_lead(actor.id)
        if not teams:
            raise ForbiddenError("Tài khoản tổ trưởng chưa được gán tổ phụ trách.")
        emp = self.hr_repo.get_employee(payload.employee_id)
        if emp is None:
            raise NotFoundError("Không tìm thấy nhân viên được đề xuất.")
        managed_team_ids = {t.id for t in teams}
        if emp.team_id not in managed_team_ids:
            raise ForbiddenError("Tổ trưởng chỉ được đề xuất nhân sự thuộc tổ mình phụ trách.")

        proposal = TransferProposal(
            team_id=emp.team_id,
            proposer_id=actor.id,
            target_shift_id=payload.target_shift_id,
            source_shift_id=payload.source_shift_id,
            position_id=payload.position_id,
            segment_no=payload.segment_no,
            employee_id=emp.id,
            reason=payload.reason,
            status=ProposalStatus.PENDING,
        )
        self.ops_repo.add_transfer_proposal(proposal)
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="TRANSFER_PROPOSAL_CREATED",
                entity_type="transfer_proposal",
                entity_id=proposal.id,
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return proposal

    def review_transfer_proposal(
        self,
        actor: User,
        proposal_id: UUID,
        payload: TransferProposalReview,
        meta: RequestMeta,
    ) -> TransferProposal:
        if payload.decision not in (ProposalStatus.APPROVED, ProposalStatus.REJECTED):
            raise BusinessRuleError("BR05", "Chỉ chấp nhận APPROVED hoặc REJECTED.")
        proposal = self.ops_repo.get_transfer_proposal(proposal_id)
        if proposal is None:
            raise NotFoundError("Không tìm thấy đề xuất điều chuyển.")
        proposal.status = payload.decision
        proposal.reviewed_by = actor.id
        proposal.reviewed_at = now_utc()
        proposal.review_note = payload.review_note
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="TRANSFER_PROPOSAL_REVIEWED",
                entity_type="transfer_proposal",
                entity_id=proposal.id,
                after_state={"status": proposal.status.value},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return proposal

    # ---- Rule Versions (FR22, T18) ----
    def list_rule_versions(self) -> list[RuleVersion]:
        return self.sched_repo.list_rule_versions()

    def create_rule_version(
        self,
        actor: User,
        payload: RuleVersionCreate,
        meta: RequestMeta,
    ) -> RuleVersion:
        self.sched_repo.deactivate_all_rule_versions()
        rv = RuleVersion(
            version_no=self.sched_repo.get_next_rule_version_no(),
            min_rest_hours=payload.min_rest_hours,
            max_shifts_week=payload.max_shifts_week,
            max_hours_week=payload.max_hours_week,
            ot_daily_limit_minutes=payload.ot_daily_limit_minutes,
            ot_monthly_limit_minutes=payload.ot_monthly_limit_minutes,
            ot_yearly_limit_minutes=payload.ot_yearly_limit_minutes,
            ot_response_ttl_hours=payload.ot_response_ttl_hours,
            ot_min_lead_hours=payload.ot_min_lead_hours,
            is_active=True,
            created_by=actor.id,
        )
        self.sched_repo.add_rule_version(rv)
        # T18 & BR11: Changing active rule version invalidates all existing DRAFT schedules
        stale_count = self.sched_repo.mark_drafts_stale()
        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="RULE_VERSION_CREATED",
                entity_type="rule_version",
                entity_id=rv.id,
                after_state={"version_no": rv.version_no, "marked_stale_drafts": stale_count},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return rv

    # ---- Notifications, Audit Logs & Dashboard ----
    def list_notifications(self, actor: User) -> list[Notification]:
        return self.ops_repo.list_notifications(actor.id)

    def mark_notification_read(self, actor: User, notif_id: UUID) -> Notification:
        notif = self.ops_repo.get_notification(notif_id)
        if notif is None:
            raise NotFoundError("Không tìm thấy thông báo.")
        if notif.user_id != actor.id:
            raise ForbiddenError("Bạn chỉ được đánh dấu đã đọc thông báo của mình.")
        notif.read_at = now_utc()
        self.db.commit()
        return notif

    def list_audit_logs(self, actor: User, limit: int = 100) -> list[AuditLog]:
        # RBAC Matrix (Section 2.6): ADMIN -> AUTH_ADMIN/SYSTEM, MANAGER -> SCHEDULING, HR -> HR_MASTER
        if actor.role == UserRole.ADMIN:
            scopes = [AuditScope.AUTH_ADMIN, AuditScope.SYSTEM]
        elif actor.role == UserRole.MANAGER:
            scopes = [AuditScope.SCHEDULING]
        elif actor.role == UserRole.HR:
            scopes = [AuditScope.HR_MASTER]
        else:
            raise ForbiddenError("Vai trò của bạn không có quyền xem nhật ký kiểm toán.")
        return self.ops_repo.list_audit_logs(scopes=scopes, limit=limit)

    # ---- RBAC Matrix Persistence ----
    def get_dashboard(self, actor: User) -> DashboardOut:
        if actor.role == UserRole.MANAGER:
            return DashboardOut(
                role=actor.role.value,
                metrics={
                    "pending_leaves": len(self.req_repo.list_leave_requests(status=LeaveStatus.PENDING)),
                    "pending_ot_requests": len(self.ops_repo.list_overtime_requests(status=OTRequestStatus.PENDING)),
                    "open_incidents": len(self.ops_repo.list_incidents(status=IncidentStatus.OPEN)),
                    "pending_proposals": len(self.ops_repo.list_transfer_proposals(status=ProposalStatus.PENDING)),
                },
            )
        if actor.role == UserRole.EMPLOYEE:
            emp = self.hr_repo.get_employee_by_user(actor.id)
            return DashboardOut(
                role=actor.role.value,
                metrics={
                    "pending_ot_requests": len(
                        self.ops_repo.list_overtime_requests(
                            employee_id=emp.id,
                            status=OTRequestStatus.PENDING,
                        )
                    )
                    if emp
                    else 0,
                    "unread_notifications": sum(
                        1 for n in self.ops_repo.list_notifications(actor.id) if n.read_at is None
                    ),
                },
            )
        if actor.role == UserRole.TEAM_LEAD:
            team_ids = [t.id for t in self.hr_repo.get_teams_by_lead(actor.id)]
            return DashboardOut(
                role=actor.role.value,
                metrics={
                    "managed_team_count": len(team_ids),
                    "team_employees": len(self.hr_repo.list_employees(team_ids=team_ids)),
                    "pending_proposals": len(
                        self.ops_repo.list_transfer_proposals(
                            team_ids=team_ids,
                            status=ProposalStatus.PENDING,
                        )
                    ),
                },
            )
        if actor.role == UserRole.HR:
            return DashboardOut(
                role=actor.role.value,
                metrics={
                    "total_employees": len(self.hr_repo.list_employees()),
                    "total_teams": len(self.hr_repo.list_teams()),
                },
            )
        return DashboardOut(
            role=actor.role.value,
            metrics={
                "recent_auth_events": len(self.ops_repo.list_audit_logs(scopes=[AuditScope.AUTH_ADMIN], limit=50)),
            },
        )

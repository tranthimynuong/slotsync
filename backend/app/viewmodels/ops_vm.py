from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import ROLE_PERMISSIONS, RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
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
from app.models.hr import Employee, Team
from app.models.identity import User
from app.models.operations import (
    AuditLog,
    Incident,
    Notification,
    OvertimeRequest,
    TransferProposal,
)
from app.models.requests import LeaveRequest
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
    RbacOverrideItem,
    TransferProposalCreate,
    TransferProposalOut,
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
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[OvertimeRequest]:
        if actor.role == UserRole.EMPLOYEE:
            emp = self.hr_repo.get_employee_by_user(actor.id)
            if emp is None:
                return []
            return self.ops_repo.list_overtime_requests(
                version_id=version_id, employee_id=emp.id, limit=limit, offset=offset
            )
        if actor.role == UserRole.TEAM_LEAD:
            team_ids = [t.id for t in self.hr_repo.get_teams_by_lead(actor.id)]
            allowed_emp_ids = [e.id for e in self.hr_repo.list_employees(team_ids=team_ids)]
            return self.ops_repo.list_overtime_requests(
                version_id=version_id, employee_ids=allowed_emp_ids, limit=limit, offset=offset
            )
        return self.ops_repo.list_overtime_requests(version_id=version_id, limit=limit, offset=offset)

    def respond_overtime(
        self,
        actor: User,
        ot_id: UUID,
        payload: OvertimeRespondRequest,
        meta: RequestMeta,
    ) -> OvertimeRequest:
        if payload.decision not in (OTRequestStatus.ACCEPTED, OTRequestStatus.REJECTED):
            raise BusinessRuleError("BR07", "Phản hồi OT chỉ chấp nhận ACCEPTED hoặc REJECTED.")

        req = self.ops_repo.get_overtime_request(ot_id, for_update=True)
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
    def list_incidents(
        self,
        status: IncidentStatus | None = None,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[Incident]:
        return self.ops_repo.list_incidents(status=status, limit=limit, offset=offset)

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
        inc = self.ops_repo.get_incident(incident_id, for_update=True)
        if inc is None:
            raise NotFoundError("Không tìm thấy sự cố.")
        if inc.status != IncidentStatus.OPEN:
            raise ConflictError("Sự cố này đã được xử lý trước đó.")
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
    def list_transfer_proposals(
        self,
        actor: User,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[TransferProposal]:
        if actor.role == UserRole.TEAM_LEAD:
            team_ids = [t.id for t in self.hr_repo.get_teams_by_lead(actor.id)]
            return self.ops_repo.list_transfer_proposals(team_ids=team_ids, limit=limit, offset=offset)
        return self.ops_repo.list_transfer_proposals(limit=limit, offset=offset)

    def list_transfer_proposals_out(
        self,
        actor: User,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[TransferProposalOut]:
        rows = self.list_transfer_proposals(actor, limit=limit, offset=offset)
        result: list[TransferProposalOut] = []
        for proposal in rows:
            item = TransferProposalOut.model_validate(proposal)
            shift = proposal.target_shift
            item.target_start_at = shift.start_at if shift else None
            result.append(item)
        return result

    @staticmethod
    def get_rbac_permissions() -> list[RbacOverrideItem]:
        keys = sorted({p for permissions in ROLE_PERMISSIONS.values() for p in permissions})
        return [
            RbacOverrideItem(role=role, permission_key=key, granted=key in permissions)
            for role, permissions in ROLE_PERMISSIONS.items()
            for key in keys
        ]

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
        proposal = self.ops_repo.get_transfer_proposal(proposal_id, for_update=True)
        if proposal is None:
            raise NotFoundError("Không tìm thấy đề xuất điều chuyển.")
        if proposal.status != ProposalStatus.PENDING:
            raise ConflictError("Đề xuất điều chuyển này đã được xử lý trước đó.")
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
            pending_leaves, pending_ot, open_incidents, pending_proposals = self.db.execute(
                select(
                    select(func.count(LeaveRequest.id))
                    .where(LeaveRequest.status == LeaveStatus.PENDING)
                    .scalar_subquery(),
                    select(func.count(OvertimeRequest.id))
                    .where(OvertimeRequest.status == OTRequestStatus.PENDING)
                    .scalar_subquery(),
                    select(func.count(Incident.id))
                    .where(Incident.status == IncidentStatus.OPEN)
                    .scalar_subquery(),
                    select(func.count(TransferProposal.id))
                    .where(TransferProposal.status == ProposalStatus.PENDING)
                    .scalar_subquery(),
                )
            ).one()
            return DashboardOut(
                role=actor.role.value,
                metrics={
                    "pending_leaves": int(pending_leaves or 0),
                    "pending_ot_requests": int(pending_ot or 0),
                    "open_incidents": int(open_incidents or 0),
                    "pending_proposals": int(pending_proposals or 0),
                },
            )
        if actor.role == UserRole.EMPLOYEE:
            emp_id_sq = select(Employee.id).where(Employee.user_id == actor.id).scalar_subquery()
            pending_ot, unread_notifications = self.db.execute(
                select(
                    select(func.count(OvertimeRequest.id))
                    .where(
                        OvertimeRequest.employee_id == emp_id_sq,
                        OvertimeRequest.status == OTRequestStatus.PENDING,
                    )
                    .scalar_subquery(),
                    select(func.count(Notification.id))
                    .where(
                        Notification.user_id == actor.id,
                        Notification.read_at.is_(None),
                    )
                    .scalar_subquery(),
                )
            ).one()
            return DashboardOut(
                role=actor.role.value,
                metrics={
                    "pending_ot_requests": int(pending_ot or 0),
                    "unread_notifications": int(unread_notifications or 0),
                },
            )
        if actor.role == UserRole.TEAM_LEAD:
            team_ids_sq = select(Team.id).where(Team.lead_user_id == actor.id)
            managed_teams, team_employees, pending_proposals = self.db.execute(
                select(
                    select(func.count(Team.id))
                    .where(Team.lead_user_id == actor.id)
                    .scalar_subquery(),
                    select(func.count(Employee.id))
                    .where(Employee.team_id.in_(team_ids_sq))
                    .scalar_subquery(),
                    select(func.count(TransferProposal.id))
                    .where(
                        TransferProposal.team_id.in_(team_ids_sq),
                        TransferProposal.status == ProposalStatus.PENDING,
                    )
                    .scalar_subquery(),
                )
            ).one()
            return DashboardOut(
                role=actor.role.value,
                metrics={
                    "managed_team_count": int(managed_teams or 0),
                    "team_employees": int(team_employees or 0),
                    "pending_proposals": int(pending_proposals or 0),
                },
            )
        if actor.role == UserRole.HR:
            total_employees, total_teams = self.db.execute(
                select(
                    select(func.count(Employee.id)).scalar_subquery(),
                    select(func.count(Team.id)).scalar_subquery(),
                )
            ).one()
            return DashboardOut(
                role=actor.role.value,
                metrics={
                    "total_employees": int(total_employees or 0),
                    "total_teams": int(total_teams or 0),
                },
            )
        recent_auth_events = self.db.scalar(
            select(func.count()).select_from(
                select(AuditLog.id)
                .where(AuditLog.audit_scope == AuditScope.AUTH_ADMIN)
                .limit(50)
                .subquery()
            )
        )
        return DashboardOut(
            role=actor.role.value,
            metrics={
                "recent_auth_events": int(recent_auth_events or 0),
            },
        )

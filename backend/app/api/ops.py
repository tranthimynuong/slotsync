from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel

from app.core.deps import ROLE_PERMISSIONS, CurrentUserDep, DbDep, RequestMetaDep, require_roles
from app.models.enums import IncidentStatus, UserRole
from app.models.identity import User
from app.schemas.operations import (
    AuditLogOut,
    DashboardOut,
    IncidentCreate,
    IncidentOut,
    IncidentResolveRequest,
    NotificationOut,
    OvertimeRequestOut,
    OvertimeRespondRequest,
    TransferProposalCreate,
    TransferProposalOut,
    TransferProposalReview,
)
from app.schemas.scheduling import RuleVersionCreate, RuleVersionOut
from app.viewmodels.ops_vm import OperationsViewModel

router = APIRouter(tags=["OT, Incidents, Rules & System"])

ManagerDep = Annotated[User, Depends(require_roles(UserRole.MANAGER))]
PlannerDep = Annotated[User, Depends(require_roles(UserRole.MANAGER, UserRole.SHIFT_LEAD))]
EmployeeDep = Annotated[User, Depends(require_roles(UserRole.EMPLOYEE))]
TeamLeadDep = Annotated[User, Depends(require_roles(UserRole.TEAM_LEAD))]
OTReadDep = Annotated[
    User,
    Depends(
        require_roles(
            UserRole.EMPLOYEE,
            UserRole.MANAGER,
            UserRole.SHIFT_LEAD,
            UserRole.TEAM_LEAD,
            UserRole.HR,
        )
    ),
]
IncidentReadDep = Annotated[
    User,
    Depends(require_roles(UserRole.MANAGER, UserRole.SHIFT_LEAD)),
]
ProposalReadDep = Annotated[
    User,
    Depends(require_roles(UserRole.TEAM_LEAD, UserRole.MANAGER)),
]
RuleReadDep = Annotated[
    User,
    Depends(require_roles(UserRole.MANAGER, UserRole.SHIFT_LEAD, UserRole.HR)),
]
AuditReadDep = Annotated[User, Depends(require_roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.HR))]
AdminDep = Annotated[User, Depends(require_roles(UserRole.ADMIN))]


class RbacOverrideItem(BaseModel):
    role: UserRole
    permission_key: str
    granted: bool


@router.get("/overtime-requests")
def list_overtime_requests(
    actor: OTReadDep,
    db: DbDep,
    version_id: Annotated[UUID | None, Query()] = None,
) -> list[OvertimeRequestOut]:
    rows = OperationsViewModel(db).list_overtime_requests(actor, version_id=version_id)
    return [OvertimeRequestOut.model_validate(r) for r in rows]


@router.post("/overtime-requests/{ot_id}/respond")
def respond_overtime_request(
    ot_id: UUID,
    payload: OvertimeRespondRequest,
    employee: EmployeeDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> OvertimeRequestOut:
    req = OperationsViewModel(db).respond_overtime(employee, ot_id, payload, meta)
    return OvertimeRequestOut.model_validate(req)


@router.get("/incidents")
def list_incidents(
    _actor: IncidentReadDep,
    db: DbDep,
    status_filter: Annotated[IncidentStatus | None, Query(alias="status")] = None,
) -> list[IncidentOut]:
    rows = OperationsViewModel(db).list_incidents(status=status_filter)
    return [IncidentOut.model_validate(i) for i in rows]


@router.post("/incidents", status_code=status.HTTP_201_CREATED)
def create_incident(
    payload: IncidentCreate,
    actor: PlannerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> IncidentOut:
    inc = OperationsViewModel(db).create_incident(actor, payload, meta)
    return IncidentOut.model_validate(inc)


@router.patch("/incidents/{incident_id}/resolve")
def resolve_incident(
    incident_id: UUID,
    payload: IncidentResolveRequest,
    actor: PlannerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> IncidentOut:
    inc = OperationsViewModel(db).resolve_incident(actor, incident_id, payload, meta)
    return IncidentOut.model_validate(inc)


@router.get("/transfer-proposals")
def list_transfer_proposals(actor: ProposalReadDep, db: DbDep) -> list[TransferProposalOut]:
    rows = OperationsViewModel(db).list_transfer_proposals(actor)
    result = []
    for proposal in rows:
        item = TransferProposalOut.model_validate(proposal)
        shift = proposal.target_shift
        item.target_start_at = shift.start_at if shift else None
        result.append(item)
    return result


@router.post("/transfer-proposals", status_code=status.HTTP_201_CREATED)
def create_transfer_proposal(
    payload: TransferProposalCreate,
    lead: TeamLeadDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> TransferProposalOut:
    prop = OperationsViewModel(db).create_transfer_proposal(lead, payload, meta)
    return TransferProposalOut.model_validate(prop)


@router.patch("/transfer-proposals/{proposal_id}")
def review_transfer_proposal(
    proposal_id: UUID,
    payload: TransferProposalReview,
    manager: ManagerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> TransferProposalOut:
    prop = OperationsViewModel(db).review_transfer_proposal(manager, proposal_id, payload, meta)
    return TransferProposalOut.model_validate(prop)


@router.get("/rule-versions")
def list_rule_versions(_actor: RuleReadDep, db: DbDep) -> list[RuleVersionOut]:
    rows = OperationsViewModel(db).list_rule_versions()
    return [RuleVersionOut.model_validate(r) for r in rows]


@router.post("/rule-versions", status_code=status.HTTP_201_CREATED)
def create_rule_version(
    payload: RuleVersionCreate,
    manager: ManagerDep,
    db: DbDep,
    meta: RequestMetaDep,
) -> RuleVersionOut:
    rv = OperationsViewModel(db).create_rule_version(manager, payload, meta)
    return RuleVersionOut.model_validate(rv)


@router.get("/notifications")
def list_notifications(current_user: CurrentUserDep, db: DbDep) -> list[NotificationOut]:
    rows = OperationsViewModel(db).list_notifications(current_user)
    return [NotificationOut.model_validate(n) for n in rows]


@router.patch("/notifications/{notif_id}/read")
def read_notification(
    notif_id: UUID,
    current_user: CurrentUserDep,
    db: DbDep,
) -> NotificationOut:
    notif = OperationsViewModel(db).mark_notification_read(current_user, notif_id)
    return NotificationOut.model_validate(notif)


@router.get("/dashboard")
def get_dashboard(current_user: CurrentUserDep, db: DbDep) -> DashboardOut:
    return OperationsViewModel(db).get_dashboard(current_user)


@router.get("/audit-logs")
def list_audit_logs(
    actor: AuditReadDep,
    db: DbDep,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> list[AuditLogOut]:
    rows = OperationsViewModel(db).list_audit_logs(actor, limit=limit)
    return [AuditLogOut.model_validate(log) for log in rows]


@router.get("/rbac/permissions")
def get_rbac_permissions(_admin: AdminDep) -> list[RbacOverrideItem]:
    keys = sorted({p for permissions in ROLE_PERMISSIONS.values() for p in permissions})
    return [
        RbacOverrideItem(role=role, permission_key=key, granted=key in permissions)
        for role, permissions in ROLE_PERMISSIONS.items()
        for key in keys
    ]

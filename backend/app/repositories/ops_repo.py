from collections import defaultdict
from datetime import date, timedelta
from hashlib import sha256
from uuid import UUID

from sqlalchemy import delete, func, select, text
from sqlalchemy.orm import Session, joinedload

from app.core.errors import ConflictError
from app.core.time import now_utc
from app.models.enums import (
    AuditScope,
    IncidentStatus,
    OTLedgerStatus,
    OTRequestStatus,
    ProposalStatus,
    ScheduleStatus,
)
from app.models.operations import (
    AuditLog,
    IdempotencyKey,
    Incident,
    Notification,
    OvertimeLedger,
    OvertimeRequest,
    TransferProposal,
)
from app.models.scheduling import ScheduleVersion


class OperationsRepository:
    def __init__(self, db: Session) -> None:
        self.db = db

    def find_idempotency(self, user_id: UUID, route: str, key: str | None, request_hash: str) -> IdempotencyKey | None:
        if not key:
            return None
        # Keep the lookup and mutation in one transaction, including concurrent requests.
        lock = int.from_bytes(sha256(f"{user_id}:{route}:{key}".encode()).digest()[:8], "big", signed=True)
        self.db.execute(select(func.pg_advisory_xact_lock(lock)))
        row = self.db.get(IdempotencyKey, (user_id, route, key))
        if row and row.expires_at <= now_utc():
            self.db.delete(row)
            self.db.flush()
            return None
        if row and row.request_hash != request_hash:
            raise ConflictError("Idempotency-Key đã được sử dụng với dữ liệu khác.")
        return row

    def save_idempotency(self, user_id: UUID, route: str, key: str | None, request_hash: str, response_status: int, response_body: dict) -> None:
        if key:
            self.db.add(IdempotencyKey(user_id=user_id, route=route, idempotency_key=key, request_hash=request_hash,
                                       response_status=response_status, response_body=response_body,
                                       expires_at=now_utc() + timedelta(hours=24)))
            self.db.flush()

    # ---- Overtime Requests ----
    def list_overtime_requests(
        self,
        *,
        version_id: UUID | None = None,
        employee_id: UUID | None = None,
        employee_ids: list[UUID] | None = None,
        status: OTRequestStatus | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[OvertimeRequest]:
        stmt = select(OvertimeRequest).order_by(OvertimeRequest.created_at.desc())
        if version_id is not None:
            stmt = stmt.where(OvertimeRequest.version_id == version_id)
        if employee_id is not None:
            stmt = stmt.where(OvertimeRequest.employee_id == employee_id)
        if employee_ids is not None:
            if not employee_ids:
                return []
            stmt = stmt.where(OvertimeRequest.employee_id.in_(employee_ids))
        if status is not None:
            stmt = stmt.where(OvertimeRequest.status == status)
        if limit is not None:
            stmt = stmt.limit(limit).offset(offset)
        elif offset:
            stmt = stmt.offset(offset)
        return list(self.db.scalars(stmt).all())

    def get_overtime_request(self, ot_id: UUID, *, for_update: bool = False) -> OvertimeRequest | None:
        if for_update:
            return self.db.scalar(
                select(OvertimeRequest).where(OvertimeRequest.id == ot_id).with_for_update()
            )
        return self.db.get(OvertimeRequest, ot_id)

    def add_overtime_request(self, req: OvertimeRequest) -> OvertimeRequest:
        self.db.add(req)
        self.db.flush()
        return req

    # ---- Overtime Ledger ----
    def get_committed_ot_by_employee_day(
        self,
        *,
        year: int,
        end_year: int | None = None,
        exclude_version_id: UUID | None = None,
    ) -> dict[UUID, dict[date, int]]:
        stmt = select(OvertimeLedger).outerjoin(
            ScheduleVersion, ScheduleVersion.id == OvertimeLedger.version_id
        ).where(
            OvertimeLedger.status == OTLedgerStatus.COMMITTED,
            (OvertimeLedger.version_id.is_(None)) | (ScheduleVersion.status == ScheduleStatus.PUBLISHED),
            OvertimeLedger.calendar_date >= date(year, 1, 1),
            OvertimeLedger.calendar_date <= date(end_year or year, 12, 31),
        )
        if exclude_version_id is not None:
            stmt = stmt.where(
                (OvertimeLedger.version_id.is_(None))
                | (OvertimeLedger.version_id != exclude_version_id)
            )
        result: dict[UUID, dict[date, int]] = defaultdict(dict)
        for row in self.db.scalars(stmt).all():
            emp_days = result[row.employee_id]
            emp_days[row.calendar_date] = emp_days.get(row.calendar_date, 0) + row.ot_minutes
        return result

    def replace_version_ot_ledger(
        self,
        version_id: UUID,
        entries: list[OvertimeLedger],
    ) -> None:
        self.db.execute(delete(OvertimeLedger).where(OvertimeLedger.version_id == version_id))
        for entry in entries:
            self.db.add(entry)
        self.db.flush()

    def add_ot_ledger(self, entry: OvertimeLedger) -> OvertimeLedger:
        self.db.add(entry)
        self.db.flush()
        return entry

    # ---- Incidents ----
    def list_incidents(
        self,
        *,
        status: IncidentStatus | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Incident]:
        stmt = select(Incident).order_by(Incident.created_at.desc())
        if status is not None:
            stmt = stmt.where(Incident.status == status)
        if limit is not None:
            stmt = stmt.limit(limit).offset(offset)
        elif offset:
            stmt = stmt.offset(offset)
        return list(self.db.scalars(stmt).all())

    def get_incident(self, incident_id: UUID, *, for_update: bool = False) -> Incident | None:
        if for_update:
            return self.db.scalar(select(Incident).where(Incident.id == incident_id).with_for_update())
        return self.db.get(Incident, incident_id)

    def add_incident(self, inc: Incident) -> Incident:
        self.db.add(inc)
        self.db.flush()
        return inc

    # ---- Transfer Proposals ----
    def list_transfer_proposals(
        self,
        *,
        team_ids: list[UUID] | None = None,
        status: ProposalStatus | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[TransferProposal]:
        stmt = (
            select(TransferProposal)
            .options(joinedload(TransferProposal.target_shift))
            .order_by(TransferProposal.created_at.desc())
        )
        if team_ids is not None:
            if not team_ids:
                return []
            stmt = stmt.where(TransferProposal.team_id.in_(team_ids))
        if status is not None:
            stmt = stmt.where(TransferProposal.status == status)
        if limit is not None:
            stmt = stmt.limit(limit).offset(offset)
        elif offset:
            stmt = stmt.offset(offset)
        return list(self.db.scalars(stmt).all())

    def get_transfer_proposal(self, proposal_id: UUID, *, for_update: bool = False) -> TransferProposal | None:
        if for_update:
            return self.db.scalar(
                select(TransferProposal).where(TransferProposal.id == proposal_id).with_for_update()
            )
        return self.db.get(TransferProposal, proposal_id)

    def add_transfer_proposal(self, proposal: TransferProposal) -> TransferProposal:
        self.db.add(proposal)
        self.db.flush()
        return proposal

    # ---- Notifications ----
    def list_notifications(self, user_id: UUID) -> list[Notification]:
        stmt = (
            select(Notification)
            .where(Notification.user_id == user_id)
            .order_by(Notification.created_at.desc())
            .limit(100)
        )
        return list(self.db.scalars(stmt).all())

    def get_notification(self, notif_id: UUID) -> Notification | None:
        return self.db.get(Notification, notif_id)

    def add_notification(self, notif: Notification) -> Notification:
        self.db.add(notif)
        self.db.flush()
        return notif

    def notify_admins(
        self,
        *,
        notif_type: str,
        title: str,
        body: str,
        payload: dict | None = None,
    ) -> list[Notification]:
        admin_ids = self.db.scalars(text("SELECT slotsync.active_admin_ids()")).all()
        created: list[Notification] = []
        for admin_id in admin_ids:
            notif = Notification(
                user_id=admin_id,
                type=notif_type,
                title=title,
                body=body,
                payload=payload or {},
            )
            self.db.add(notif)
            created.append(notif)
        self.db.flush()
        return created

    def notify_managers(self, *, notif_type: str, title: str, body: str, payload: dict | None = None) -> list[Notification]:
        # The helper returns IDs only; employees cannot read other users/password hashes.
        ids = self.db.scalars(text("SELECT slotsync.active_manager_ids()")).all()
        rows = [Notification(user_id=uid, type=notif_type, title=title, body=body, payload=payload or {}) for uid in ids]
        self.db.add_all(rows)
        self.db.flush()
        return rows

    # ---- Audit Logs (Append-Only) ----
    def add_audit_log(self, log: AuditLog) -> AuditLog:
        self.db.add(log)
        self.db.flush()
        return log

    def list_audit_logs(
        self,
        *,
        scopes: list[AuditScope] | None = None,
        limit: int = 100,
    ) -> list[AuditLog]:
        stmt = select(AuditLog).order_by(AuditLog.created_at.desc()).limit(limit)
        if scopes is not None:
            stmt = stmt.where(AuditLog.audit_scope.in_(scopes))
        return list(self.db.scalars(stmt).all())

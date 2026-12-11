from datetime import date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import CHAR, Date, DateTime, Enum, ForeignKey, Integer, SmallInteger, String, Text
from sqlalchemy.dialects.postgresql import INET, JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import SCHEMA_NAME, Base, CreatedAtMixin, TimestampMixin, UUIDMixin
from app.models.enums import (
    AuditScope,
    IncidentStatus,
    OTLedgerSource,
    OTLedgerStatus,
    OTRequestStatus,
    ProposalStatus,
)


class OvertimeRequest(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "overtime_requests"

    version_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.schedule_versions.id", ondelete="CASCADE"),
        nullable=False,
    )
    assignment_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.assignments.id", ondelete="CASCADE"),
        nullable=False,
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="RESTRICT"),
        nullable=False,
    )
    ot_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    assignment_signature_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    status: Mapped[OTRequestStatus] = mapped_column(
        Enum(OTRequestStatus, name="ot_request_status", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
        default=OTRequestStatus.PENDING,
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    response_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
    )


class OvertimeLedger(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "overtime_ledger"

    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="RESTRICT"),
        nullable=False,
    )
    source: Mapped[OTLedgerSource] = mapped_column(
        Enum(OTLedgerSource, name="ot_ledger_source", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
    )
    version_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.schedule_versions.id", ondelete="CASCADE"),
        nullable=True,
    )
    assignment_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.assignments.id", ondelete="CASCADE"),
        nullable=True,
    )
    calendar_date: Mapped[date] = mapped_column(Date, nullable=False)
    ot_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[OTLedgerStatus] = mapped_column(
        Enum(OTLedgerStatus, name="ot_ledger_status", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
    )


class Incident(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "incidents"

    shift_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.shift_instances.id", ondelete="RESTRICT"),
        nullable=False,
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="RESTRICT"),
        nullable=False,
    )
    leave_request_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.leave_requests.id", ondelete="SET NULL"),
        nullable=True,
    )
    reported_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    unavailable_from: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    status: Mapped[IncidentStatus] = mapped_column(
        Enum(IncidentStatus, name="incident_status", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
        default=IncidentStatus.OPEN,
    )
    resolution_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    resolved_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class TransferProposal(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "transfer_proposals"

    team_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.teams.id", ondelete="RESTRICT"),
        nullable=False,
    )
    proposer_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    target_shift_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.shift_instances.id", ondelete="RESTRICT"),
        nullable=False,
    )
    source_shift_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.shift_instances.id", ondelete="SET NULL"),
        nullable=True,
    )
    position_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.positions.id", ondelete="RESTRICT"),
        nullable=False,
    )
    segment_no: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="RESTRICT"),
        nullable=False,
    )
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[ProposalStatus] = mapped_column(
        Enum(ProposalStatus, name="proposal_status", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
        default=ProposalStatus.PENDING,
    )
    reviewed_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    review_note: Mapped[str | None] = mapped_column(Text, nullable=True)

    target_shift = relationship("ShiftInstance", foreign_keys=[target_shift_id])


class Notification(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "notifications"
    # Side effects may target another recipient. Do not require SELECT rights
    # merely to fetch server defaults during an otherwise authorized INSERT.
    __mapper_args__ = {"eager_defaults": False}

    user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="CASCADE"),
        nullable=False,
    )
    type: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False, default="")
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class AuditLog(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "audit_logs"
    # Employees can append their actions while audit reads remain role-restricted.
    __mapper_args__ = {"eager_defaults": False}

    actor_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
    )
    audit_scope: Mapped[AuditScope] = mapped_column(
        Enum(AuditScope, name="audit_scope", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
    )
    action: Mapped[str] = mapped_column(String(100), nullable=False)
    entity_type: Mapped[str] = mapped_column(String(100), nullable=False)
    entity_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    before_state: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    after_state: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        "metadata",
        JSONB,
        nullable=False,
        default=dict,
    )
    request_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    ip_address: Mapped[str | None] = mapped_column(INET, nullable=True)
    user_agent: Mapped[str | None] = mapped_column(Text, nullable=True)


class IdempotencyKey(Base, CreatedAtMixin):
    __tablename__ = "idempotency_keys"

    user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    route: Mapped[str] = mapped_column(Text, primary_key=True)
    idempotency_key: Mapped[str] = mapped_column(Text, primary_key=True)
    request_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    response_status: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    response_body: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

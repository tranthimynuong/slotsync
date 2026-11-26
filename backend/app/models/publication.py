import uuid
from datetime import date, datetime

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    Text,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import AssignmentType, Base, PublicationStatus, pg_enum


class SchedulePublication(Base):
    __tablename__ = "schedule_publications"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    published_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    leave_request_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("leave_requests.id", ondelete="RESTRICT")
    )
    status: Mapped[PublicationStatus] = mapped_column(
        pg_enum(PublicationStatus, "publication_status"),
        nullable=False,
        default=PublicationStatus.PUBLISHED,
    )
    validation_summary_json: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)


class ScheduleVersion(Base):
    __tablename__ = "schedule_versions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["draft_id", "week_start"],
            ["draft_week_scopes.draft_id", "draft_week_scopes.week_start"],
            ondelete="RESTRICT",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    week_start: Mapped[date] = mapped_column(Date, nullable=False)
    version_number: Mapped[int] = mapped_column(Integer, nullable=False)
    publication_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("schedule_publications.id", ondelete="RESTRICT"), nullable=False
    )
    draft_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("schedule_drafts.id", ondelete="RESTRICT"), nullable=False
    )
    published_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    is_current: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    snapshot_hash: Mapped[str | None] = mapped_column(Text)

    requirements: Mapped[list["PublishedRequirement"]] = relationship(back_populates="version")
    assignments: Mapped[list["PublishedAssignment"]] = relationship(back_populates="version")


class SchedulePublicationItem(Base):
    __tablename__ = "schedule_publication_items"
    __table_args__ = (
        ForeignKeyConstraint(
            ["schedule_version_id", "publication_id", "draft_id", "week_start"],
            [
                "schedule_versions.id",
                "schedule_versions.publication_id",
                "schedule_versions.draft_id",
                "schedule_versions.week_start",
            ],
            ondelete="RESTRICT",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    publication_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("schedule_publications.id", ondelete="CASCADE"), nullable=False
    )
    schedule_version_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, unique=True)
    draft_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, unique=True)
    week_start: Mapped[date] = mapped_column(Date, nullable=False)


class PublishedRequirement(Base):
    __tablename__ = "published_requirements"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    schedule_version_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("schedule_versions.id", ondelete="RESTRICT"), nullable=False
    )
    shift_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("shifts.id", ondelete="RESTRICT"), nullable=False
    )
    position_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("positions.id", ondelete="RESTRICT"), nullable=False
    )
    team_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("teams.id", ondelete="RESTRICT")
    )
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    required_count: Mapped[int] = mapped_column(Integer, nullable=False)

    version: Mapped[ScheduleVersion] = relationship(back_populates="requirements")


class PublishedAssignment(Base):
    __tablename__ = "published_assignments"
    __table_args__ = (
        ForeignKeyConstraint(
            ["published_requirement_id", "schedule_version_id", "shift_id", "position_id"],
            [
                "published_requirements.id",
                "published_requirements.schedule_version_id",
                "published_requirements.shift_id",
                "published_requirements.position_id",
            ],
            ondelete="RESTRICT",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    schedule_version_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("schedule_versions.id", ondelete="RESTRICT"), nullable=False
    )
    published_requirement_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    slot_number: Mapped[int] = mapped_column(Integer, nullable=False)
    employee_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("employees.id", ondelete="RESTRICT"), nullable=False
    )
    position_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("positions.id", ondelete="RESTRICT"), nullable=False
    )
    shift_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("shifts.id", ondelete="RESTRICT"), nullable=False
    )
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    assigned_team_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("teams.id", ondelete="RESTRICT")
    )
    home_team_id_snapshot: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("teams.id", ondelete="RESTRICT")
    )
    assignment_type: Mapped[AssignmentType] = mapped_column(
        pg_enum(AssignmentType, "assignment_type"), nullable=False
    )
    overtime_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    source_draft_assignment_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("draft_assignments.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    version: Mapped[ScheduleVersion] = relationship(back_populates="assignments")
    overtime_segments: Mapped[list["PublishedAssignmentOvertimeSegment"]] = relationship(
        back_populates="assignment", cascade="all, delete-orphan"
    )


class PublishedAssignmentOvertimeSegment(Base):
    __tablename__ = "published_assignment_overtime_segments"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    published_assignment_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("published_assignments.id", ondelete="CASCADE"), nullable=False
    )
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    minutes: Mapped[int] = mapped_column(Integer, nullable=False)

    assignment: Mapped[PublishedAssignment] = relationship(back_populates="overtime_segments")


class PublicationValidation(Base):
    __tablename__ = "publication_validations"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    publication_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("schedule_publications.id", ondelete="CASCADE")
    )
    draft_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("schedule_drafts.id", ondelete="CASCADE"), nullable=False
    )
    revision: Mapped[int] = mapped_column(Integer, nullable=False)
    passed: Mapped[bool] = mapped_column(Boolean, nullable=False)
    result_json: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    validated_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    validated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

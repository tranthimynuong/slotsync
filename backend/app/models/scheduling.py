import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    Numeric,
    Text,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import (
    AssignmentType,
    Base,
    ChangeType,
    DraftScopeMode,
    DraftStatus,
    SolverStatusEnum,
    pg_enum,
)


class ScheduleWeek(Base):
    __tablename__ = "schedule_weeks"

    week_start: Mapped[date] = mapped_column(Date, primary_key=True)


class ScheduleDraft(Base):
    __tablename__ = "schedule_drafts"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    status: Mapped[DraftStatus] = mapped_column(
        pg_enum(DraftStatus, "draft_status"), nullable=False, default=DraftStatus.OPEN
    )
    scope_mode: Mapped[DraftScopeMode] = mapped_column(
        pg_enum(DraftScopeMode, "draft_scope_mode"), nullable=False, default=DraftScopeMode.WEEKLY
    )
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    leave_request_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("leave_requests.id", ondelete="SET NULL")
    )
    input_snapshot_hash: Mapped[str | None] = mapped_column(Text)
    title: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    week_scope: Mapped["DraftWeekScope | None"] = relationship(
        back_populates="draft", uselist=False, cascade="all, delete-orphan"
    )
    requirements: Mapped[list["DraftRequirement"]] = relationship(
        back_populates="draft", cascade="all, delete-orphan"
    )
    assignments: Mapped[list["DraftAssignment"]] = relationship(
        back_populates="draft", cascade="all, delete-orphan"
    )
    shortages: Mapped[list["DraftShortage"]] = relationship(
        back_populates="draft", cascade="all, delete-orphan"
    )
    changes: Mapped[list["DraftChange"]] = relationship(
        back_populates="draft", cascade="all, delete-orphan"
    )
    solver_runs: Mapped[list["SolverRun"]] = relationship(
        back_populates="draft", cascade="all, delete-orphan"
    )


class DraftWeekScope(Base):
    __tablename__ = "draft_week_scopes"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    draft_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("schedule_drafts.id", ondelete="CASCADE"), nullable=False, unique=True
    )
    week_start: Mapped[date] = mapped_column(
        Date, ForeignKey("schedule_weeks.week_start", ondelete="RESTRICT"), nullable=False
    )
    base_schedule_version_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))

    draft: Mapped[ScheduleDraft] = relationship(back_populates="week_scope")


class DraftRequirement(Base):
    __tablename__ = "draft_requirements"
    __table_args__ = (
        ForeignKeyConstraint(
            ["draft_id", "week_start"],
            ["draft_week_scopes.draft_id", "draft_week_scopes.week_start"],
            ondelete="CASCADE",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    draft_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("schedule_drafts.id", ondelete="CASCADE"), nullable=False
    )
    week_start: Mapped[date] = mapped_column(Date, nullable=False)
    source_requirement_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("staffing_requirements.id", ondelete="SET NULL")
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

    draft: Mapped[ScheduleDraft] = relationship(back_populates="requirements")
    slots: Mapped[list["DraftRequirementSlot"]] = relationship(
        back_populates="requirement",
        cascade="all, delete-orphan",
        primaryjoin="and_(DraftRequirement.id == DraftRequirementSlot.draft_requirement_id, DraftRequirement.draft_id == DraftRequirementSlot.draft_id)",
        foreign_keys="[DraftRequirementSlot.draft_requirement_id, DraftRequirementSlot.draft_id]",
    )


class DraftRequirementSlot(Base):
    __tablename__ = "draft_requirement_slots"
    __table_args__ = (
        ForeignKeyConstraint(
            ["draft_requirement_id", "draft_id"],
            ["draft_requirements.id", "draft_requirements.draft_id"],
            ondelete="CASCADE",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    draft_requirement_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    draft_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    slot_number: Mapped[int] = mapped_column(Integer, nullable=False)

    requirement: Mapped[DraftRequirement] = relationship(
        back_populates="slots",
        primaryjoin="and_(DraftRequirement.id == DraftRequirementSlot.draft_requirement_id, DraftRequirement.draft_id == DraftRequirementSlot.draft_id)",
        foreign_keys=[draft_requirement_id, draft_id],
    )


class DraftAssignment(Base):
    __tablename__ = "draft_assignments"
    __table_args__ = (
        ForeignKeyConstraint(
            ["requirement_slot_id", "draft_id"],
            ["draft_requirement_slots.id", "draft_requirement_slots.draft_id"],
            ondelete="CASCADE",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    draft_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("schedule_drafts.id", ondelete="CASCADE"), nullable=False
    )
    requirement_slot_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    employee_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("employees.id", ondelete="RESTRICT"), nullable=False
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
        pg_enum(AssignmentType, "assignment_type"), nullable=False, default=AssignmentType.REGULAR
    )
    is_locked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    source_assignment_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    overtime_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    draft: Mapped[ScheduleDraft] = relationship(back_populates="assignments")
    overtime_segments: Mapped[list["DraftAssignmentOvertimeSegment"]] = relationship(
        back_populates="assignment", cascade="all, delete-orphan"
    )


class DraftAssignmentOvertimeSegment(Base):
    __tablename__ = "draft_assignment_overtime_segments"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    draft_assignment_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("draft_assignments.id", ondelete="CASCADE"), nullable=False
    )
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    minutes: Mapped[int] = mapped_column(Integer, nullable=False)

    assignment: Mapped[DraftAssignment] = relationship(back_populates="overtime_segments")


class DraftShortage(Base):
    __tablename__ = "draft_shortages"
    __table_args__ = (
        ForeignKeyConstraint(
            ["requirement_slot_id", "draft_id"],
            ["draft_requirement_slots.id", "draft_requirement_slots.draft_id"],
            ondelete="CASCADE",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    draft_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("schedule_drafts.id", ondelete="CASCADE"), nullable=False
    )
    requirement_slot_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    missing_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    reason_code: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    draft: Mapped[ScheduleDraft] = relationship(back_populates="shortages")


class DraftChange(Base):
    __tablename__ = "draft_changes"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    draft_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("schedule_drafts.id", ondelete="CASCADE"), nullable=False
    )
    change_type: Mapped[ChangeType] = mapped_column(
        pg_enum(ChangeType, "change_type"), nullable=False
    )
    before_assignment_json: Mapped[dict | None] = mapped_column(JSONB)
    after_assignment_json: Mapped[dict | None] = mapped_column(JSONB)
    source_assignment_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    draft: Mapped[ScheduleDraft] = relationship(back_populates="changes")


class SolverRun(Base):
    __tablename__ = "solver_runs"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    draft_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("schedule_drafts.id", ondelete="CASCADE"), nullable=False
    )
    algorithm: Mapped[str] = mapped_column(Text, nullable=False)
    solver_status: Mapped[SolverStatusEnum] = mapped_column(
        pg_enum(SolverStatusEnum, "solver_status"), nullable=False
    )
    elapsed_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    objective_value: Mapped[Decimal | None] = mapped_column(Numeric)
    metrics_json: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    input_snapshot_hash: Mapped[str | None] = mapped_column(Text)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    error_message: Mapped[str | None] = mapped_column(Text)

    draft: Mapped[ScheduleDraft] = relationship(back_populates="solver_runs")


class SolverRunAssignment(Base):
    __tablename__ = "solver_run_assignments"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    solver_run_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("solver_runs.id", ondelete="CASCADE"), nullable=False
    )
    employee_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("employees.id", ondelete="RESTRICT"), nullable=False
    )
    requirement_snapshot: Mapped[dict] = mapped_column(JSONB, nullable=False)
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

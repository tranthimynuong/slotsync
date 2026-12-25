from datetime import date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    CHAR,
    Boolean,
    Date,
    DateTime,
    Enum,
    ForeignKey,
    Integer,
    SmallInteger,
    Text,
    func,
)
from sqlalchemy import (
    inspect as sa_inspect,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import SCHEMA_NAME, Base, CreatedAtMixin, TimestampMixin, UUIDMixin
from app.models.enums import (
    OptimizationMode,
    OptimizationStatus,
    ScheduleReadiness,
    ScheduleStatus,
    SolverAlgorithm,
    SolverOutcome,
)


class RuleVersion(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "rule_versions"

    version_no: Mapped[int] = mapped_column(Integer, nullable=False, unique=True)
    min_rest_hours: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=12)
    max_shifts_week: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=6)
    max_hours_week: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=48)
    ot_daily_limit_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=240)
    ot_monthly_limit_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=2400)
    ot_yearly_limit_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=12000)
    ot_response_ttl_hours: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=24)
    ot_min_lead_hours: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=2)
    extra_config: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    effective_from: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
    )


class PublicationBatch(Base, UUIDMixin):
    __tablename__ = "publication_batches"

    leave_request_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.leave_requests.id", ondelete="RESTRICT"),
        nullable=True,
    )
    published_by: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    published_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    validation_summary: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)


class ScheduleVersion(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "schedule_versions"

    monthly_plan_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.monthly_workforce_plans.id", ondelete="RESTRICT"), nullable=True,
    )

    week_start: Mapped[date] = mapped_column(Date, nullable=False)
    version_no: Mapped[int] = mapped_column(Integer, nullable=False)
    parent_version_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.schedule_versions.id", ondelete="SET NULL"),
        nullable=True,
    )
    rule_version_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.rule_versions.id", ondelete="RESTRICT"),
        nullable=False,
    )
    publication_batch_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.publication_batches.id", ondelete="SET NULL"),
        nullable=True,
    )
    leave_request_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.leave_requests.id", ondelete="SET NULL"),
        nullable=True,
    )
    status: Mapped[ScheduleStatus] = mapped_column(
        Enum(ScheduleStatus, name="schedule_status", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
        default=ScheduleStatus.DRAFT,
    )
    readiness: Mapped[ScheduleReadiness] = mapped_column(
        Enum(ScheduleReadiness, name="schedule_readiness", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
        default=ScheduleReadiness.INVALID,
    )
    data_fingerprint: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    published_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
    )
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
    )

    assignments = relationship("Assignment", back_populates="version", cascade="all, delete-orphan")
    shortages = relationship(
        "ScheduleShortage",
        back_populates="version",
        cascade="all, delete-orphan",
    )

    @property
    def assignment_count(self) -> int:
        if "assignments" in sa_inspect(self).dict:
            return len(self.assignments)
        cached = getattr(self, "_assignment_count", None)
        return cached if cached is not None else len(self.assignments)

    @property
    def shortage_count(self) -> int:
        if "shortages" in sa_inspect(self).dict:
            return len(self.shortages)
        cached = getattr(self, "_shortage_count", None)
        return cached if cached is not None else len(self.shortages)


class Assignment(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "assignments"

    module_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.modules.id", ondelete="RESTRICT"), nullable=True,
    )

    version_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.schedule_versions.id", ondelete="CASCADE"),
        nullable=False,
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="RESTRICT"),
        nullable=False,
    )
    shift_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.shift_instances.id", ondelete="RESTRICT"),
        nullable=False,
    )
    position_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.positions.id", ondelete="RESTRICT"),
        nullable=False,
    )
    slot_no: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    segment_no: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    is_split: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    home_team_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.teams.id", ondelete="RESTRICT"),
        nullable=False,
    )
    assigned_team_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.teams.id", ondelete="RESTRICT"),
        nullable=True,
    )
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    overtime_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_locked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    version = relationship("ScheduleVersion", back_populates="assignments")


class ScheduleShortage(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "schedule_shortages"

    version_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.schedule_versions.id", ondelete="CASCADE"),
        nullable=False,
    )
    shift_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.shift_instances.id", ondelete="RESTRICT"),
        nullable=False,
    )
    position_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.positions.id", ondelete="RESTRICT"),
        nullable=False,
    )
    segment_no: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    missing_count: Mapped[int] = mapped_column(Integer, nullable=False)
    missing_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    reason_code: Mapped[str] = mapped_column(Text, nullable=False)

    version = relationship("ScheduleVersion", back_populates="shortages")


class OptimizationRun(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "optimization_runs"

    monthly_plan_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.monthly_workforce_plans.id", ondelete="RESTRICT"), nullable=True,
    )

    week_start: Mapped[date] = mapped_column(Date, nullable=False)
    target_version_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.schedule_versions.id", ondelete="SET NULL"),
        nullable=True,
    )
    base_version_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.schedule_versions.id", ondelete="SET NULL"),
        nullable=True,
    )
    rule_version_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.rule_versions.id", ondelete="RESTRICT"),
        nullable=False,
    )
    algorithm: Mapped[SolverAlgorithm] = mapped_column(
        Enum(SolverAlgorithm, name="solver_algorithm", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
    )
    mode: Mapped[OptimizationMode] = mapped_column(
        Enum(OptimizationMode, name="optimization_mode", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
    )
    status: Mapped[OptimizationStatus] = mapped_column(
        Enum(OptimizationStatus, name="optimization_status", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
        default=OptimizationStatus.QUEUED,
    )
    solver_outcome: Mapped[SolverOutcome | None] = mapped_column(
        Enum(SolverOutcome, name="solver_outcome", schema=SCHEMA_NAME, create_type=False),
        nullable=True,
    )
    seed: Mapped[int] = mapped_column(Integer, nullable=False, default=42)
    snapshot_hash: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    input_snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    metrics: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    runtime_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    locked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    locked_by: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    requested_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
    )

from datetime import date, datetime, time
from typing import Any
from uuid import UUID

from sqlalchemy import Boolean, Date, DateTime, Enum, ForeignKey, Integer, SmallInteger, Text, Time
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import SCHEMA_NAME, Base, CreatedAtMixin, TimestampMixin, UUIDMixin
from app.models.enums import ShiftType, WorkPlanSource


class ShiftTemplate(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "shift_templates"

    code: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    shift_type: Mapped[ShiftType] = mapped_column(
        Enum(ShiftType, name="shift_type", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
    )
    start_time: Mapped[time] = mapped_column(Time, nullable=False)
    duration_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=480)
    split_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=240)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


class RotationConfig(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "rotation_configs"

    code: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    cycle_days: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=42)
    anchor_date: Mapped[date] = mapped_column(Date, nullable=False)
    phase_rules: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


class ShiftInstance(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "shift_instances"

    monthly_plan_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.monthly_workforce_plans.id", ondelete="RESTRICT"), nullable=True,
    )

    module_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.modules.id", ondelete="RESTRICT"), nullable=True,
    )

    template_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.shift_templates.id", ondelete="RESTRICT"),
        nullable=False,
    )
    week_start: Mapped[date] = mapped_column(Date, nullable=False)
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)

    template = relationship("ShiftTemplate")
    demands = relationship("StaffingDemand", back_populates="shift", cascade="all, delete-orphan")


class StaffingDemand(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "staffing_demands"

    module_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey(f"{SCHEMA_NAME}.modules.id", ondelete="RESTRICT"), nullable=True,
    )

    shift_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.shift_instances.id", ondelete="CASCADE"),
        nullable=False,
    )
    position_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.positions.id", ondelete="RESTRICT"),
        nullable=False,
    )
    required_count: Mapped[int] = mapped_column(Integer, nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)

    shift = relationship("ShiftInstance", back_populates="demands")
    position = relationship("Position")


class WorkPlan(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "work_plans"

    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    shift_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.shift_instances.id", ondelete="SET NULL"),
        nullable=True,
    )
    week_start: Mapped[date] = mapped_column(Date, nullable=False)
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    source: Mapped[WorkPlanSource] = mapped_column(
        Enum(WorkPlanSource, name="work_plan_source", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
        default=WorkPlanSource.CYCLE_42D,
    )
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
    )

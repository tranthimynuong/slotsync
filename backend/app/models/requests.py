from datetime import date, datetime
from uuid import UUID

from sqlalchemy import Boolean, Date, DateTime, Enum, ForeignKey, Integer, SmallInteger, Text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import SCHEMA_NAME, Base, TimestampMixin, UUIDMixin
from app.models.enums import LeaveStatus, LeaveType, PreferenceType, SwapMode, SwapStatus


class Preference(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "preferences"

    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    shift_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.shift_instances.id", ondelete="CASCADE"),
        nullable=False,
    )
    preference_type: Mapped[PreferenceType] = mapped_column(
        Enum(PreferenceType, name="preference_type", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
    )


class LeaveRequest(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "leave_requests"

    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    leave_type: Mapped[LeaveType] = mapped_column(
        Enum(LeaveType, name="leave_type", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
    )
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[LeaveStatus] = mapped_column(
        Enum(LeaveStatus, name="leave_status", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
        default=LeaveStatus.PENDING,
    )
    reviewer_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    review_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_late_exception: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class ShiftSwapRequest(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "shift_swap_requests"

    version_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.schedule_versions.id", ondelete="CASCADE"),
        nullable=False,
    )
    week_start: Mapped[date] = mapped_column(Date, nullable=False)
    requester_employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    requester_assignment_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.assignments.id", ondelete="CASCADE"),
        nullable=False,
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
    segment_no: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    mode: Mapped[SwapMode] = mapped_column(
        Enum(SwapMode, name="swap_mode", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
    )
    target_employee_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="SET NULL"),
        nullable=True,
    )
    target_assignment_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.assignments.id", ondelete="SET NULL"),
        nullable=True,
    )
    target_overtime_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    requester_overtime_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[SwapStatus] = mapped_column(
        Enum(SwapStatus, name="swap_status", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
        default=SwapStatus.OPEN,
    )
    peer_responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reviewer_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
    )
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    review_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    resulting_version_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.schedule_versions.id", ondelete="SET NULL"),
        nullable=True,
    )

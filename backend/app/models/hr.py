from datetime import date, datetime
from uuid import UUID

from sqlalchemy import Boolean, Date, DateTime, Enum, ForeignKey, Text, func
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import SCHEMA_NAME, Base, CreatedAtMixin, TimestampMixin, UUIDMixin
from app.models.enums import CapabilityType, EmployeeStatus


class Team(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "teams"

    code: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    lead_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    employees = relationship("Employee", back_populates="team")


class Employee(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "employees"

    user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
        unique=True,
    )
    emp_code: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    full_name: Mapped[str] = mapped_column(Text, nullable=False)
    team_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.teams.id", ondelete="RESTRICT"),
        nullable=False,
    )
    status: Mapped[EmployeeStatus] = mapped_column(
        Enum(EmployeeStatus, name="employee_status", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
        default=EmployeeStatus.ACTIVE,
    )
    effective_from: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    effective_to: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    user = relationship("User", back_populates="employee")
    team = relationship("Team", back_populates="employees")
    capabilities = relationship(
        "EmployeeCapability",
        back_populates="employee",
        cascade="all, delete-orphan",
    )


class EmployeeTeamHistory(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "employee_team_history"

    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    team_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.teams.id", ondelete="RESTRICT"),
        nullable=False,
    )
    valid_from: Mapped[date] = mapped_column(Date, nullable=False)
    valid_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.users.id", ondelete="SET NULL"),
        nullable=True,
    )


class Capability(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "capabilities"

    code: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    type: Mapped[CapabilityType] = mapped_column(
        Enum(CapabilityType, name="capability_type", schema=SCHEMA_NAME, create_type=False),
        nullable=False,
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


class EmployeeCapability(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "employee_capabilities"

    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    capability_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.capabilities.id", ondelete="RESTRICT"),
        nullable=False,
    )
    valid_from: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    valid_to: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)

    employee = relationship("Employee", back_populates="capabilities")
    capability = relationship("Capability")


class Position(Base, UUIDMixin, CreatedAtMixin):
    __tablename__ = "positions"

    code: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    required_capabilities = relationship(
        "PositionCapability",
        back_populates="position",
        cascade="all, delete-orphan",
    )


class PositionCapability(Base):
    __tablename__ = "position_capabilities"

    position_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.positions.id", ondelete="CASCADE"),
        primary_key=True,
    )
    capability_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey(f"{SCHEMA_NAME}.capabilities.id", ondelete="RESTRICT"),
        primary_key=True,
    )
    is_required: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    position = relationship("Position", back_populates="required_capabilities")
    capability = relationship("Capability")

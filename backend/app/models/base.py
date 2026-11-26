import enum

from sqlalchemy import MetaData
from sqlalchemy.dialects.postgresql import ENUM as PGEnum
from sqlalchemy.orm import DeclarativeBase

SCHEMA_NAME = "slotsync"


class Base(DeclarativeBase):
    metadata = MetaData(schema=SCHEMA_NAME)


class UserRole(str, enum.Enum):
    ADMIN = "ADMIN"
    MANAGER = "MANAGER"
    TEAM_LEAD = "TEAM_LEAD"
    HR = "HR"
    EMPLOYEE = "EMPLOYEE"


class EmployeeStatus(str, enum.Enum):
    ACTIVE = "ACTIVE"
    INACTIVE = "INACTIVE"


class LeaveStatus(str, enum.Enum):
    PENDING = "PENDING"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    CANCELLED = "CANCELLED"


class ShiftStatus(str, enum.Enum):
    ACTIVE = "ACTIVE"
    CANCELLED = "CANCELLED"


class DraftStatus(str, enum.Enum):
    OPEN = "OPEN"
    OPTIMIZING = "OPTIMIZING"
    READY = "READY"
    INVALID = "INVALID"
    PUBLISHED = "PUBLISHED"
    ARCHIVED = "ARCHIVED"


class DraftScopeMode(str, enum.Enum):
    WEEKLY = "WEEKLY"
    RESCHEDULING = "RESCHEDULING"


class AssignmentType(str, enum.Enum):
    REGULAR = "REGULAR"
    TRANSFER = "TRANSFER"
    OVERTIME = "OVERTIME"
    TRANSFER_OVERTIME = "TRANSFER_OVERTIME"


class SolverStatusEnum(str, enum.Enum):
    OPTIMAL = "OPTIMAL"
    FEASIBLE = "FEASIBLE"
    INFEASIBLE = "INFEASIBLE"
    UNKNOWN = "UNKNOWN"
    MODEL_INVALID = "MODEL_INVALID"
    ERROR = "ERROR"


class PublicationStatus(str, enum.Enum):
    PUBLISHED = "PUBLISHED"
    FAILED = "FAILED"


class ConsentStatusEnum(str, enum.Enum):
    NOT_REQUIRED = "NOT_REQUIRED"
    NOT_REQUESTED = "NOT_REQUESTED"
    PENDING = "PENDING"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    INVALIDATED = "INVALIDATED"


class ChangeType(str, enum.Enum):
    ADDED = "ADDED"
    REMOVED = "REMOVED"
    MODIFIED = "MODIFIED"


class QualificationType(str, enum.Enum):
    SKILL = "SKILL"
    CERTIFICATE = "CERTIFICATE"


class LeaveEventType(str, enum.Enum):
    SUBMITTED = "SUBMITTED"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    CANCELLED = "CANCELLED"
    UPDATED = "UPDATED"


class ConsentEventType(str, enum.Enum):
    REQUESTED = "REQUESTED"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    INVALIDATED = "INVALIDATED"


def pg_enum(enum_cls: type[enum.Enum], name: str) -> PGEnum:
    return PGEnum(
        enum_cls,
        name=name,
        schema=SCHEMA_NAME,
        create_type=False,
        values_callable=lambda obj: [e.value for e in obj],
    )

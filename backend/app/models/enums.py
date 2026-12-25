from enum import StrEnum


class UserRole(StrEnum):
    ADMIN = "ADMIN"
    MANAGER = "MANAGER"
    SHIFT_LEAD = "SHIFT_LEAD"
    TEAM_LEAD = "TEAM_LEAD"
    HR = "HR"
    EMPLOYEE = "EMPLOYEE"


class EmployeeStatus(StrEnum):
    ACTIVE = "ACTIVE"
    INACTIVE = "INACTIVE"


class CapabilityType(StrEnum):
    SKILL = "SKILL"
    CERT = "CERT"


class ShiftType(StrEnum):
    DAY = "DAY"
    NIGHT = "NIGHT"


class WorkPlanSource(StrEnum):
    CYCLE_42D = "CYCLE_42D"
    HR_MANUAL = "HR_MANUAL"


class PreferenceType(StrEnum):
    PREFER = "PREFER"
    AVOID = "AVOID"


class LeaveType(StrEnum):
    PLANNED = "PLANNED"
    EMERGENCY = "EMERGENCY"


class LeaveStatus(StrEnum):
    PENDING = "PENDING"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    CANCELLED = "CANCELLED"


class ScheduleStatus(StrEnum):
    DRAFT = "DRAFT"
    OPTIMIZING = "OPTIMIZING"
    REVIEW = "REVIEW"
    PUBLISHED = "PUBLISHED"
    SUPERSEDED = "SUPERSEDED"
    ARCHIVED = "ARCHIVED"


class ScheduleReadiness(StrEnum):
    INVALID = "INVALID"
    STALE = "STALE"
    WAITING_OT = "WAITING_OT"
    READY = "READY"


class OTRequestStatus(StrEnum):
    PENDING = "PENDING"
    ACCEPTED = "ACCEPTED"
    REJECTED = "REJECTED"
    EXPIRED = "EXPIRED"
    CANCELLED = "CANCELLED"


class OTLedgerSource(StrEnum):
    INITIAL_BALANCE = "INITIAL_BALANCE"
    SCHEDULE_ASSIGNMENT = "SCHEDULE_ASSIGNMENT"


class OTLedgerStatus(StrEnum):
    PROJECTED = "PROJECTED"
    COMMITTED = "COMMITTED"


class IncidentStatus(StrEnum):
    OPEN = "OPEN"
    RESOLVED = "RESOLVED"


class ProposalStatus(StrEnum):
    PENDING = "PENDING"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    CANCELLED = "CANCELLED"


class SwapMode(StrEnum):
    DIRECT = "DIRECT"
    OPEN = "OPEN"


class SwapStatus(StrEnum):
    OPEN = "OPEN"
    PENDING_PEER = "PENDING_PEER"
    PENDING_APPROVAL = "PENDING_APPROVAL"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    CANCELLED = "CANCELLED"
    EXPIRED = "EXPIRED"


class SolverAlgorithm(StrEnum):
    CP_SAT = "CP_SAT"
    GREEDY = "GREEDY"


class OptimizationMode(StrEnum):
    INITIAL = "INITIAL"
    REPLAN = "REPLAN"


class OptimizationStatus(StrEnum):
    QUEUED = "QUEUED"
    RUNNING = "RUNNING"
    SUCCEEDED = "SUCCEEDED"
    FAILED = "FAILED"
    STALE = "STALE"


class SolverOutcome(StrEnum):
    OPTIMAL = "OPTIMAL"
    FEASIBLE = "FEASIBLE"
    INFEASIBLE = "INFEASIBLE"
    TIMEOUT = "TIMEOUT"
    ERROR = "ERROR"


class AuditScope(StrEnum):
    AUTH_ADMIN = "AUTH_ADMIN"
    SCHEDULING = "SCHEDULING"
    HR_MASTER = "HR_MASTER"
    ATTENDANCE = "ATTENDANCE"
    PAYROLL = "PAYROLL"
    SYSTEM = "SYSTEM"

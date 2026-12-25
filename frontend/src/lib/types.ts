// Kiểu dữ liệu theo hợp đồng API (kehoach.md). Frontend chỉ đọc/hiển thị,
// mọi phán quyết ràng buộc (độ phủ, kỹ năng, nghỉ 12 giờ, làm thêm...) đến từ backend.

export type CoreRole = "admin" | "manager" | "team_lead" | "hr" | "employee";
export const CORE_ROLES: readonly CoreRole[] = ["admin", "manager", "team_lead", "hr", "employee"];

/**
 * @deprecated Temporary compile-time bridge for M4.1 gate;
 * remove "shift_lead" in M4.5 after M4.2/M4.3 update AppShell.tsx and admin/page.tsx.
 */
export type Role = CoreRole | "shift_lead";

export type ShiftType = "day" | "night";
export type ShiftCode = "M" | "A" | "N";
export type ShiftKind = "morning" | "afternoon" | "night";
export type LeaveStatus = "pending" | "approved" | "rejected" | "cancelled";
export type ConsentStatus = "not_required" | "not_requested" | "pending" | "approved" | "rejected";
export type SolverStatus = "OPTIMAL" | "FEASIBLE" | "INFEASIBLE" | "UNKNOWN" | "RUNNING";

export interface LoginResponse {
  access_token: string;
  refresh_token?: string;
  token_type: "bearer";
  expires_in: number;
  role: Role;
  user_id: string;
  employee_id: string | null;
  email?: string;
  name: string;
  permissions?: string[];
  user?: Me;
}

export interface Me {
  user_id: string;
  role: Role;
  employee_id: string | null;
  email: string;
  name: string;
  permissions?: string[];
}

export interface Team {
  id: string;
  code: string;
  name: string;
  cycle_start: string; // thứ Hai bắt đầu chu kỳ YYYY-MM-DD
  first_phase: ShiftType;
  work_days: number[]; // 1 = thứ Hai ... 7 = Chủ nhật
  member_count?: number;
}

export interface Position {
  id: string;
  code: string;
  name: string;
  required_certs: string[];
  description?: string;
}

export interface Qualification {
  position_id: string;
  cert_name: string;
  valid_from: string;
  valid_to: string | null;
}

export interface WorkPlanInterval {
  starts_at: string;
  ends_at: string;
}

export interface Employee {
  id: string;
  code: string;
  name: string;
  email: string;
  team_id: string;
  active: boolean;
  qualifications: Qualification[];
  work_plan_note?: string;
  overtime_month_minutes: number;
  overtime_year_minutes: number;
}

export interface ShiftTemplate {
  id: string;
  code?: ShiftCode | string;
  shift_code?: ShiftCode;
  name: string;
  shift_type: ShiftType;
  start_time: string; // HH:mm giờ địa phương
  end_time: string;
}

export interface Shift {
  id: string;
  module_id?: string | null;
  code: string;
  shift_type: ShiftType;
  shift_code?: ShiftCode;
  starts_at: string;
  ends_at: string;
  template_id?: string | null;
}

export interface Requirement {
  id: string;
  shift_id: string;
  position_id: string;
  team_id: string;
  required_count: number;
}

export interface Assignment {
  id: string;
  requirement_id: string;
  employee_id: string;
  home_team_id?: string;
  assigned_team_id?: string | null;
  starts_at: string;
  ends_at: string;
  overtime_minutes: number;
  consent_status: ConsentStatus;
  locked: boolean;
  is_split?: boolean;
  kind?: "regular" | "transfer" | "overtime";
}

export interface Shortage {
  requirement_id: string;
  shift_id: string;
  position_id: string;
  starts_at: string;
  ends_at: string;
  missing_count: number;
}

export interface Change {
  type: "added" | "removed" | "modified";
  before: Assignment | null;
  after: Assignment | null;
  note?: string;
}

export interface ObjectiveMetrics {
  shortage_person_minutes: number;
  preferences_satisfied: number;
  off_team_or_rotation_assignments: number;
  changed_assignments: number;
}

export interface SolverInfo {
  solver_status: SolverStatus;
  elapsed_ms: number;
  ran_at: string;
  objective_metrics: ObjectiveMetrics | null;
}

export interface ScheduleVersion {
  id: string;
  week_start: string;
  number: number;
  status: "current" | "superseded";
  published_at: string;
  published_by: string;
  leave_request_id: string | null;
  requirements: Requirement[];
  assignments: Assignment[];
  shortages: Shortage[];
}

export interface DraftSummary {
  id: string;
  week_start: string;
  status?: "DRAFT" | "OPTIMIZING" | "REVIEW" | "PUBLISHED" | "SUPERSEDED" | "ARCHIVED";
  revision: number;
  base_version_id: string | null;
  leave_request_id: string | null;
  shortage_count: number;
  pending_consents: number;
  stale: boolean;
  solver_status: SolverStatus | null;
  updated_at: string;
}

export interface Draft {
  id: string;
  week_start: string;
  status?: "DRAFT" | "OPTIMIZING" | "REVIEW" | "PUBLISHED" | "SUPERSEDED" | "ARCHIVED";
  revision: number;
  base_version_id: string | null;
  leave_request_id: string | null;
  requirements: Requirement[];
  assignments: Assignment[];
  shortages: Shortage[];
  changes: Change[];
  solver: SolverInfo | null;
  stale: boolean;
  stale_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface ScheduleWeek {
  week_start: string;
  input_revision: number;
  current_version: ScheduleVersion | null;
  drafts: DraftSummary[];
  shifts: Shift[];
}

export interface AffectedShift {
  shift_id: string;
  assignment_id: string;
  week_start: string;
  position_id: string;
  starts_at: string;
  ends_at: string;
}

export interface AffectedWeek {
  week_start: string;
  draft_id: string | null;
  draft_status: "none" | "draft" | "short" | "pending_consent" | "ready" | "stale";
}

export interface LeaveRequest {
  id: string;
  employee_id: string;
  starts_at: string;
  ends_at: string;
  reason: string;
  status: LeaveStatus;
  created_at: string;
  decided_at: string | null;
  affected: AffectedShift[];
  affected_weeks: AffectedWeek[];
}

export interface OvertimeConsent {
  id: string;
  assignment_id: string;
  employee_id: string;
  draft_id: string;
  shift_id: string;
  position_id: string;
  starts_at: string;
  ends_at: string;
  overtime_minutes: number;
  status: "pending" | "approved" | "rejected" | "superseded";
  requested_at: string;
  responded_at: string | null;
  replaced_by: string | null;
  published: boolean;
}

export interface Violation {
  code:
    | "SKILL_MISSING"
    | "OVERLAP"
    | "REST_LT_12H"
    | "LEAVE_CONFLICT"
    | "OVERTIME_LIMIT"
    | "SOURCE_SHORTAGE"
    | "INACTIVE"
    | "LOCKED";
  message: string;
}

export interface Candidate {
  employee_id: string;
  eligible: boolean;
  score?: number;
  overtime_minutes: number;
  weekly_minutes?: number;
  same_team: boolean;
  preferred: boolean;
  avoid?: boolean;
  reasons?: string[];
  violations: Violation[];
}

export type SwapMode = "DIRECT" | "OPEN";
export type SwapStatus =
  | "OPEN"
  | "PENDING_PEER"
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "REJECTED"
  | "CANCELLED"
  | "EXPIRED";

export interface SwapPeerCandidate {
  employee_id: string;
  employee_code: string;
  employee_name: string;
  team_name?: string | null;
  score: number;
  overtime_minutes: number;
  weekly_minutes: number;
  same_team: boolean;
  reasons: string[];
}

export interface ShiftSwap {
  id: string;
  version_id: string;
  week_start: string;
  requester_employee_id: string;
  requester_employee_name?: string | null;
  requester_assignment_id: string;
  shift_id: string;
  shift_start_at?: string | null;
  shift_end_at?: string | null;
  position_id: string;
  position_name?: string | null;
  segment_no?: number | null;
  mode: SwapMode;
  target_employee_id?: string | null;
  target_employee_name?: string | null;
  target_assignment_id?: string | null;
  target_overtime_minutes: number;
  requester_overtime_minutes: number;
  reason?: string | null;
  status: SwapStatus;
  peer_responded_at?: string | null;
  reviewer_id?: string | null;
  reviewed_at?: string | null;
  review_note?: string | null;
  resulting_version_id?: string | null;
  created_at: string;
  updated_at: string;
}

export type ValidationAction = "add_people" | "send_consent" | "reload" | "reoptimize" | "fix_assignment";

export interface ValidationIssue {
  code: string;
  message: string;
  action: ValidationAction;
  details?: Record<string, unknown>;
}

export interface ValidateResult {
  valid: boolean;
  revision: number;
  coverage: { complete: boolean; shortages: Shortage[] };
  consent: {
    complete: boolean;
    not_requested: string[];
    pending: string[];
    rejected: string[];
  };
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  checked_at: string;
}

export interface OptimizeResult {
  solver_status: SolverStatus;
  elapsed_ms: number;
  draft_updated: boolean;
  draft?: Draft;
  drafts?: Draft[];
  objective_metrics: ObjectiveMetrics | null;
  rejected_candidates?: { employee_id: string; reasons: string[] }[];
}

export interface PublishResult {
  published_versions: { week_start: string; version_id: string; number: number }[];
  leave_status: LeaveStatus | null;
}

export interface MyShift {
  shift: Shift;
  preferred: boolean;
  preference_type?: "PREFER" | "AVOID" | null;
}

export interface MyAssignment {
  assignment: Assignment;
  shift: Shift;
  position: Position;
  module_name?: string | null;
}

export interface MySchedule {
  week_start: string;
  version_id: string | null;
  assignments: MyAssignment[];
}

export interface AppNotification {
  id: string;
  title: string;
  body: string;
  created_at: string;
  read: boolean;
  link: string | null;
}

export interface SolverRun {
  id: string;
  draft_id: string;
  week_start: string;
  input_revision: number;
  solver_status: SolverStatus;
  elapsed_ms: number;
  ran_at: string;
  objective_metrics: ObjectiveMetrics | null;
}

export interface AuditLog {
  id: string;
  actor: string;
  action: string;
  target: string;
  created_at: string;
  detail: string;
}

export interface ApiErrorBody {
  error?: { code?: string; message?: string; details?: Record<string, unknown> | unknown[] };
  detail?: string | { loc?: (string | number)[]; msg?: string; type?: string }[];
}

export interface AdminUser {
  id: string;
  email: string;
  role: Role;
  is_active: boolean;
  employee_id: string | null;
  employee_code: string | null;
  employee_name: string | null;
  created_at: string;
}

export interface AdminSummary {
  total_users: number;
  active_users: number;
  inactive_users: number;
  admins: number;
  managers: number;
  /**
   * @deprecated Always 0 at runtime; remove in M4.5 after M4.3 updates admin/page.tsx.
   */
  shift_leads: number;
  team_leads: number;
  hrs: number;
  employees: number;
}

export interface RoleDefinition {
  key: Role;
  label: string;
  description: string;
  default_route: string;
}

export interface PermissionDefinition {
  key: string;
  module: string;
  module_label: string;
  label: string;
  description: string;
  endpoints: string[];
}

export interface PermissionMatrix {
  roles: RoleDefinition[];
  permissions: PermissionDefinition[];
  matrix: Partial<Record<Role, string[]>> & Record<CoreRole, string[]>;
}

import { vnParts, ymdOf } from "../time";
import type {
  Assignment,
  CoreRole,
  Draft,
  Employee,
  LeaveRequest,
  Me,
  Qualification,
  Requirement,
  Role,
  Shift,
  ShiftCode,
  ShiftType,
} from "../types";

export const CYCLE_ANCHOR = "2026-01-05";

export function toFrontendRole(role: string): CoreRole {
  const normalized = role.trim().toLowerCase();
  if (normalized === "shift_lead") return "manager";
  if (
    normalized === "admin" ||
    normalized === "manager" ||
    normalized === "team_lead" ||
    normalized === "hr" ||
    normalized === "employee"
  ) {
    return normalized;
  }
  return "employee";
}

export function toBackendRole(role: Role): string {
  return role === "shift_lead" ? "MANAGER" : role.toUpperCase();
}

export interface V5Me {
  id: string;
  email: string;
  username: string | null;
  role: string;
  is_active: boolean;
  employee_id: string | null;
  emp_code: string | null;
  full_name: string | null;
  team_id: string | null;
  managed_team_ids: string[];
  permissions: string[];
}

export interface V5TokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: "bearer";
  user: V5Me;
}

export interface V5Team {
  id: string;
  code: string;
  name: string;
  lead_user_id: string | null;
  is_active: boolean;
}

export interface V5Capability {
  id: string;
  code: string;
  name: string;
  type: "SKILL" | "CERT";
}

export interface V5Position {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
  required_capability_ids: string[];
}

export interface V5EmployeeCap {
  id: string;
  employee_id: string;
  capability_id: string;
  valid_from: string;
  valid_to: string | null;
}

export interface V5Employee {
  id: string;
  user_id: string | null;
  emp_code: string;
  full_name: string;
  email?: string | null;
  team_id: string;
  status: "ACTIVE" | "INACTIVE";
  capabilities: V5EmployeeCap[];
}

export interface V5ShiftTemplate {
  id: string;
  code: string;
  name: string;
  shift_type: "DAY" | "NIGHT";
  start_time: string;
  duration_minutes: number;
  split_minutes: number;
}

export interface V5Demand {
  id: string;
  shift_id: string;
  position_id: string;
  required_count: number;
  revision: number;
}

export interface V5Shift {
  id: string;
  template_id: string;
  module_id: string | null;
  monthly_plan_id: string | null;
  week_start: string;
  start_at: string;
  end_at: string;
  revision: number;
  demands: V5Demand[];
}

export interface V5Assignment {
  id: string;
  version_id: string;
  employee_id: string;
  shift_id: string;
  position_id: string;
  slot_no: number;
  segment_no: number;
  is_split: boolean;
  home_team_id: string;
  assigned_team_id: string | null;
  start_at: string;
  end_at: string;
  overtime_minutes: number;
  is_locked: boolean;
  module_name?: string | null;
}

export interface V5Shortage {
  id: string;
  shift_id: string;
  position_id: string;
  segment_no: number;
  missing_count: number;
  missing_minutes: number;
  reason_code: string;
}

export interface V5ScheduleSummary {
  id: string;
  week_start: string;
  version_no: number;
  parent_version_id: string | null;
  leave_request_id?: string | null;
  rule_version_id: string;
  status: "DRAFT" | "OPTIMIZING" | "REVIEW" | "PUBLISHED" | "SUPERSEDED" | "ARCHIVED";
  readiness: "INVALID" | "STALE" | "WAITING_OT" | "READY";
  data_fingerprint: string;
  revision: number;
  assignment_count: number;
  shortage_count: number;
  published_at: string | null;
  created_at: string;
}

export interface V5ScheduleDetail extends V5ScheduleSummary {
  assignments: V5Assignment[];
  shortages: V5Shortage[];
}

export interface V5Leave {
  id: string;
  employee_id: string;
  leave_type: "PLANNED" | "EMERGENCY";
  start_at: string;
  end_at: string;
  reason: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  reviewed_at: string | null;
  created_at: string;
  affected?: LeaveRequest["affected"];
  affected_weeks?: LeaveRequest["affected_weeks"];
}

export interface V5OTRequest {
  id: string;
  version_id: string;
  assignment_id: string;
  employee_id: string;
  ot_minutes: number;
  status: "PENDING" | "ACCEPTED" | "REJECTED" | "EXPIRED" | "CANCELLED";
  expires_at: string;
  responded_at: string | null;
  created_at: string;
}

export interface V5RuleVersion {
  id: string;
  version_no: number;
  min_rest_hours: number;
  max_shifts_week: number;
  max_hours_week: number;
  ot_daily_limit_minutes: number;
  ot_monthly_limit_minutes: number;
  ot_yearly_limit_minutes: number;
  ot_response_ttl_hours: number;
  ot_min_lead_hours: number;
  effective_from: string;
  is_active: boolean;
  created_at: string;
}

export interface V5DiffItem {
  change_type: "ADDED" | "REMOVED";
  employee_id: string;
  shift_id: string;
  position_id: string;
  slot_no: number;
  segment_no: number;
  start_at: string;
  end_at: string;
}

export interface V5Diff {
  version_id: string;
  compare_to_id: string;
  changed_count: number;
  items: V5DiffItem[];
}

export interface V5User {
  id: string;
  email: string;
  username: string | null;
  role: string;
  is_active: boolean;
  created_at: string;
}

export interface V5Notification {
  id: string;
  type: string;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
}

export interface V5AuditLog {
  id: string;
  actor_user_id: string | null;
  audit_scope: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  description: string | null;
  created_at: string;
}

export function mapMe(u: V5Me): Me {
  const role = toFrontendRole(u.role);
  return {
    user_id: u.id,
    role,
    employee_id: u.employee_id,
    email: u.email,
    name: u.full_name || u.username || u.email,
    permissions: u.permissions ?? [],
  };
}

export function mapEmployee(e: V5Employee, qualifications: Qualification[] = []): Employee {
  return {
    id: e.id,
    code: e.emp_code,
    name: e.full_name,
    email: e.email ?? "",
    team_id: e.team_id,
    active: e.status === "ACTIVE",
    qualifications,
    overtime_month_minutes: 0,
    overtime_year_minutes: 0,
  };
}

export function addMinutesToTime(hhmmss: string, mins: number): string {
  const [h, m] = hhmmss.split(":").map(Number);
  const total = ((h || 0) * 60 + (m || 0) + mins) % (24 * 60);
  const nh = Math.floor(total / 60);
  const nm = total % 60;
  return `${String(nh).padStart(2, "0")}:${String(nm).padStart(2, "0")}`;
}

export function inferShiftCode(
  startIso: string,
  templateMap?: Map<string, V5ShiftTemplate>,
  tplId?: string,
): ShiftCode {
  if (templateMap && tplId) {
    const tpl = templateMap.get(tplId);
    const code = tpl?.code?.trim().toUpperCase();
    if (code === "M" || code === "A" || code === "N") return code;
  }
  const hh = Number.isFinite(Date.parse(startIso)) ? vnParts(startIso).hh : 6;
  if (hh >= 4 && hh <= 11) return "M";
  if (hh >= 12 && hh <= 19) return "A";
  return "N";
}

export function inferShiftType(
  startIso: string,
  templateMap?: Map<string, V5ShiftTemplate>,
  tplId?: string,
): ShiftType {
  if (templateMap && tplId) {
    const tpl = templateMap.get(tplId);
    if (tpl) return tpl.shift_type.toLowerCase() as ShiftType;
  }
  const hh = Number.isFinite(Date.parse(startIso)) ? vnParts(startIso).hh : 6;
  return hh >= 20 || hh < 4 ? "night" : "day";
}

export function shiftLabel(codeOrStartIso: ShiftCode | string, shiftType?: ShiftType): string {
  const upper = typeof codeOrStartIso === "string" ? codeOrStartIso.trim().toUpperCase() : "";
  let code: ShiftCode;
  if (upper === "M" || upper === "A" || upper === "N") {
    code = upper;
  } else if (shiftType === "night") {
    code = "N";
  } else if (typeof codeOrStartIso === "string" && Number.isFinite(Date.parse(codeOrStartIso))) {
    code = inferShiftCode(codeOrStartIso);
  } else {
    code = "M";
  }
  if (code === "M") return "Ca sáng (M)";
  if (code === "A") return "Ca chiều (A)";
  return "Ca đêm (N)";
}

export function mapShift(s: V5Shift, tplMap?: Map<string, V5ShiftTemplate>): Shift {
  const st = inferShiftType(s.start_at, tplMap, s.template_id);
  const shiftCode = inferShiftCode(s.start_at, tplMap, s.template_id);
  const d = ymdOf(s.start_at) || s.start_at.slice(0, 10);
  return {
    id: s.id,
    module_id: s.module_id,
    code: `${shiftCode}-${d}`,
    shift_type: st,
    shift_code: shiftCode,
    starts_at: s.start_at,
    ends_at: s.end_at,
    template_id: s.template_id,
  };
}

export function mapAssignment(a: V5Assignment, otStatusByAssign?: Map<string, V5OTRequest>): Assignment {
  const ot = otStatusByAssign?.get(a.id);
  const consent_status =
    a.overtime_minutes <= 0
      ? "not_required"
      : !ot
        ? "not_requested"
        : ot.status === "ACCEPTED"
          ? "approved"
          : ot.status === "PENDING"
            ? "pending"
            : "rejected";
  return {
    id: a.id,
    requirement_id: `${a.shift_id}:${a.position_id}`,
    employee_id: a.employee_id,
    home_team_id: a.home_team_id,
    assigned_team_id: a.assigned_team_id,
    starts_at: a.start_at,
    ends_at: a.end_at,
    overtime_minutes: a.overtime_minutes,
    consent_status,
    locked: a.is_locked,
    is_split: a.is_split,
    kind:
      a.overtime_minutes > 0
        ? "overtime"
        : a.assigned_team_id && a.assigned_team_id !== a.home_team_id
          ? "transfer"
          : "regular",
  };
}

export interface ShiftTimeSource {
  start_at?: string;
  end_at?: string;
  starts_at?: string;
  ends_at?: string;
}

export function resolveShortageRange(
  sh: V5Shortage,
  shiftMap?: Map<string, ShiftTimeSource>,
  fallbackDate = "",
): { starts_at: string; ends_at: string } {
  const shift = shiftMap?.get(sh.shift_id);
  const rawStart = shift?.starts_at ?? shift?.start_at;
  const rawEnd = shift?.ends_at ?? shift?.end_at;
  if (!rawStart || !rawEnd) {
    return { starts_at: fallbackDate, ends_at: fallbackDate };
  }
  const startMs = Date.parse(rawStart);
  const endMs = Date.parse(rawEnd);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { starts_at: rawStart, ends_at: rawEnd };
  }
  if (sh.segment_no === 1 || sh.segment_no === 2) {
    const midMs = Math.round((startMs + endMs) / 2);
    const midIso = new Date(midMs).toISOString();
    return sh.segment_no === 1
      ? { starts_at: rawStart, ends_at: midIso }
      : { starts_at: midIso, ends_at: rawEnd };
  }
  return { starts_at: rawStart, ends_at: rawEnd };
}

export function mapScheduleToDraft(
  ver: V5ScheduleDetail,
  demands: V5Demand[],
  otReqs: V5OTRequest[],
  diff?: V5Diff | null,
  shiftMap?: Map<string, ShiftTimeSource>,
): Draft {
  const otMap = new Map(otReqs.map((r) => [r.assignment_id, r]));
  const requirements: Requirement[] = demands.map((d) => ({
    id: `${d.shift_id}:${d.position_id}`,
    shift_id: d.shift_id,
    position_id: d.position_id,
    team_id: "",
    required_count: d.required_count,
  }));
  const changes = (diff?.items ?? []).map((item, idx) => {
    const asg: Assignment = {
      id: `diff-${idx}-${item.shift_id}-${item.employee_id}-${item.segment_no}`,
      requirement_id: `${item.shift_id}:${item.position_id}`,
      employee_id: item.employee_id,
      starts_at: item.start_at,
      ends_at: item.end_at,
      overtime_minutes: 0,
      consent_status: "not_required",
      locked: false,
    };
    return item.change_type === "ADDED"
      ? { type: "added" as const, before: null, after: asg }
      : { type: "removed" as const, before: asg, after: null };
  });
  return {
    id: ver.id,
    week_start: ver.week_start,
    status: ver.status,
    revision: ver.revision,
    base_version_id: ver.parent_version_id,
    leave_request_id: ver.leave_request_id ?? null,
    requirements,
    assignments: ver.assignments.map((a) => mapAssignment(a, otMap)),
    shortages: ver.shortages.map((sh) => {
      const range = resolveShortageRange(sh, shiftMap, ver.week_start);
      return {
        requirement_id: `${sh.shift_id}:${sh.position_id}`,
        shift_id: sh.shift_id,
        position_id: sh.position_id,
        starts_at: range.starts_at,
        ends_at: range.ends_at,
        missing_count: sh.missing_count,
      };
    }),
    changes,
    solver: {
      solver_status: ver.readiness === "READY" ? "OPTIMAL" : "FEASIBLE",
      elapsed_ms: 0,
      ran_at: ver.created_at,
      objective_metrics: null,
    },
    stale: ver.readiness === "STALE",
    stale_reason: ver.readiness === "STALE" ? "Dữ liệu nguồn đã thay đổi sau khi tạo bản nháp." : null,
    created_at: ver.created_at,
    updated_at: ver.created_at,
  };
}

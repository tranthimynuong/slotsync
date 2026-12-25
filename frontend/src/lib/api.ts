"use client";

import type {
  AdminSummary,
  AdminUser,
  ApiErrorBody,
  AppNotification,
  Assignment,
  AuditLog,
  Candidate,
  Draft,
  DraftSummary,
  Employee,
  LeaveRequest,
  LoginResponse,
  Me,
  MySchedule,
  MyShift,
  OptimizeResult,
  OvertimeConsent,
  PermissionMatrix,
  Position,
  PublishResult,
  Qualification,
  Requirement,
  Role,
  ScheduleVersion,
  ScheduleWeek,
  Shift,
  ShiftTemplate,
  ShiftType,
  SolverRun,
  Team,
  ValidateResult,
  WorkPlanInterval,
} from "./types";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "http://127.0.0.1:8000";
const TOKEN_KEY = "slotsync-token";
const REFRESH_TOKEN_KEY = "slotsync-refresh-token";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (typeof window === "undefined") return;
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function getRefreshToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function setRefreshToken(token: string | null) {
  if (typeof window === "undefined") return;
  if (token) localStorage.setItem(REFRESH_TOKEN_KEY, token);
  else localStorage.removeItem(REFRESH_TOKEN_KEY);
}

export function clearTokens() {
  setToken(null);
  setRefreshToken(null);
}

export function isTokenExpired(token: string, skewSeconds = 30): boolean {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return true;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { exp?: number };
    if (typeof payload.exp !== "number") return true;
    return payload.exp * 1000 <= Date.now() + skewSeconds * 1000;
  } catch {
    return true;
  }
}

let refreshInFlight: Promise<string | null> | null = null;

async function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;
  const rt = getRefreshToken();
  if (!rt) return null;

  refreshInFlight = (async () => {
    try {
      const res = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: rt }),
      });
      if (!res.ok) {
        clearTokens();
        return null;
      }
      const data = (await res.json()) as V5TokenResponse;
      if (!data?.access_token) {
        clearTokens();
        return null;
      }
      setToken(data.access_token);
      if (data.refresh_token) setRefreshToken(data.refresh_token);
      return data.access_token;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

type UnauthListener = (message: string) => void;
const unauthListeners = new Set<UnauthListener>();
export function onUnauthenticated(fn: UnauthListener) {
  unauthListeners.add(fn);
  return () => {
    unauthListeners.delete(fn);
  };
}

export function makeIdempotencyKey(prefix = "idem"): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function rawRequest<T>(
  method: string,
  path: string,
  opts: { body?: unknown; idempotencyKey?: string; skipAuthEvent?: boolean; _retried?: boolean } = {},
): Promise<T> {
  const isAuthEndpoint = path === "/auth/login" || path === "/auth/refresh";
  let token = getToken();
  if (!isAuthEndpoint && (!token || isTokenExpired(token)) && getRefreshToken()) {
    token = await refreshAccessToken();
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;

    const res = await fetch(`${API_BASE}/api/v1${path}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const status = res.status;
    const data: unknown = status === 204 ? null : await res.json().catch(() => {
      if (res.ok) throw new ApiError(status, "INVALID_RESPONSE", "Máy chủ trả về dữ liệu không hợp lệ. Vui lòng thử lại.");
      return null;
    });

  if (status >= 400) {
    const errBody = data as ApiErrorBody | null;
    const code = errBody?.error?.code ?? "UNKNOWN_ERROR";
    const message = errBody?.error?.message ?? `Yêu cầu thất bại (HTTP ${status})`;
    const details = errBody?.error?.details ?? {};
    if (status === 401 && !opts.skipAuthEvent && !isAuthEndpoint) {
      clearTokens();
      unauthListeners.forEach((fn) => fn(message));
    }
    throw new ApiError(status, code, message, details);
  }
  return data as T;
}

// ============================================================================
// FastAPI v5.1 DTO Mappers
// ============================================================================

function toFrontendRole(role: string): Role {
  return role.toLowerCase() as Role;
}

function toBackendRole(role: Role): string {
  return role.toUpperCase();
}

interface V5Me {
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

interface V5TokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: "bearer";
  user: V5Me;
}

interface V5Team {
  id: string;
  code: string;
  name: string;
  lead_user_id: string | null;
  is_active: boolean;
}

interface V5Capability {
  id: string;
  code: string;
  name: string;
  type: "SKILL" | "CERT";
}

interface V5Position {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
  required_capability_ids: string[];
}

interface V5EmployeeCap {
  id: string;
  employee_id: string;
  capability_id: string;
  valid_from: string;
  valid_to: string | null;
}

interface V5Employee {
  id: string;
  user_id: string | null;
  emp_code: string;
  full_name: string;
  team_id: string;
  status: "ACTIVE" | "INACTIVE";
  capabilities: V5EmployeeCap[];
}

interface V5ShiftTemplate {
  id: string;
  code: string;
  name: string;
  shift_type: "DAY" | "NIGHT";
  start_time: string;
  duration_minutes: number;
  split_minutes: number;
}

interface V5Demand {
  id: string;
  shift_id: string;
  position_id: string;
  required_count: number;
  revision: number;
}

interface V5Shift {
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

interface V5Assignment {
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

interface V5Shortage {
  id: string;
  shift_id: string;
  position_id: string;
  segment_no: number;
  missing_count: number;
  missing_minutes: number;
  reason_code: string;
}

interface V5ScheduleSummary {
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

interface V5ScheduleDetail extends V5ScheduleSummary {
  assignments: V5Assignment[];
  shortages: V5Shortage[];
}

interface V5Leave {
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

interface V5OTRequest {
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

interface V5RuleVersion {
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

interface V5DiffItem {
  change_type: "ADDED" | "REMOVED";
  employee_id: string;
  shift_id: string;
  position_id: string;
  slot_no: number;
  segment_no: number;
  start_at: string;
  end_at: string;
}

interface V5Diff {
  version_id: string;
  compare_to_id: string;
  changed_count: number;
  items: V5DiffItem[];
}

interface V5User {
  id: string;
  email: string;
  username: string | null;
  role: string;
  is_active: boolean;
  created_at: string;
}

interface V5Notification {
  id: string;
  type: string;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
}

interface V5AuditLog {
  id: string;
  actor_user_id: string | null;
  audit_scope: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  description: string | null;
  created_at: string;
}

function mapMe(u: V5Me): Me {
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

function addMinutesToTime(hhmmss: string, mins: number): string {
  const [h, m] = hhmmss.split(":").map(Number);
  const total = ((h || 0) * 60 + (m || 0) + mins) % (24 * 60);
  const nh = Math.floor(total / 60);
  const nm = total % 60;
  return `${String(nh).padStart(2, "0")}:${String(nm).padStart(2, "0")}`;
}

function inferShiftType(startIso: string, templateMap?: Map<string, V5ShiftTemplate>, tplId?: string): ShiftType {
  if (templateMap && tplId) {
    const tpl = templateMap.get(tplId);
    if (tpl) return tpl.shift_type.toLowerCase() as ShiftType;
  }
  const hour = new Date(startIso).getHours();
  return hour >= 6 && hour < 18 ? "day" : "night";
}

function mapShift(s: V5Shift, tplMap?: Map<string, V5ShiftTemplate>): Shift {
  const st = inferShiftType(s.start_at, tplMap, s.template_id);
  const d = s.start_at.slice(0, 10);
  return {
    id: s.id,
    module_id: s.module_id,
    code: `${st === "day" ? "DAY" : "NIGHT"}-${d}`,
    shift_type: st,
    starts_at: s.start_at,
    ends_at: s.end_at,
    template_id: s.template_id,
  };
}

function mapAssignment(a: V5Assignment, otStatusByAssign?: Map<string, V5OTRequest>): Assignment {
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
    kind:
      a.overtime_minutes > 0
        ? "overtime"
        : a.assigned_team_id && a.assigned_team_id !== a.home_team_id
          ? "transfer"
          : "regular",
  };
}

function mapScheduleToDraft(
  ver: V5ScheduleDetail,
  demands: V5Demand[],
  otReqs: V5OTRequest[],
  diff?: V5Diff | null,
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
    shortages: ver.shortages.map((sh) => ({
      requirement_id: `${sh.shift_id}:${sh.position_id}`,
      shift_id: sh.shift_id,
      position_id: sh.position_id,
      starts_at: ver.week_start,
      ends_at: ver.week_start,
      missing_count: sh.missing_count,
    })),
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

export interface ActiveRules {
  rule_mode: string;
  mode_label: string;
  min_rest_hours: number;
  max_shifts_per_week: number;
  max_consecutive_work_days: number | null;
  sunday_off: boolean;
  alternating_saturday_off: boolean;
  split_shift_enabled: boolean;
  ot_daily_limit_hours: number;
  ot_monthly_limit_hours: number;
  ot_yearly_limit_hours: number;
}

export interface DashboardData {
  week_start: string;
  published: { version_id: string; number: number; published_at: string } | null;
  has_shifts: boolean;
  drafts: DraftSummary[];
  shortage_count: number;
  pending_leaves: number;
  pending_consents: number;
  active_rules?: ActiveRules;
  tasks: {
    kind: string;
    severity: "high" | "medium" | "low";
    title: string;
    shift_id: string | null;
    starts_at: string | null;
    ends_at: string | null;
    position_id: string | null;
    reason: string;
    action_label: string;
    link: string;
  }[];
}

export interface AnnualPlan {
  id: string;
  plan_year: number;
  module_id: string | null;
  team_id: string | null;
  working_weekdays: number[];
  status: string;
  revision: number;
}

export interface OperatingDay {
  work_date: string;
  is_working: boolean;
  source_rule_id: string | null;
  rule_kind?: string | null;
  note?: string | null;
}

export interface AnnualStaffingRule {
  id: string;
  plan_id: string;
  start_date: string;
  end_date: string;
  shift_template_id: string;
  position_id: string;
  required_count: number;
}

export interface MonthlyPlan {
  id: string;
  annual_plan_id: string;
  month_start: string;
  source_annual_revision: number;
  status: string;
  revision: number;
}

export interface MonthlyDay extends OperatingDay {
  id: string;
  plan_id: string;
  note: string | null;
}

export interface MonthlyRequirement {
  id: string;
  plan_id: string;
  work_date: string;
  shift_template_id: string;
  position_id: string;
  required_count: number;
}

export interface OvertimeRegistration {
  id: string;
  employee_id: string;
  shift_id: string;
  position_id: string;
  segment_no: number;
  week_start: string;
  start_at: string;
  end_at: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | "EXCEPTION";
  review_note: string | null;
}

export interface TransferProposal {
  id: string;
  employee_id: string;
  team_id: string;
  target_shift_id: string;
  target_start_at: string | null;
  source_shift_id: string | null;
  position_id: string;
  reason: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  created_at: string;
}

export const api = {
  annualPlans: () => rawRequest<AnnualPlan[]>("GET", "/planning/annual"),
  createAnnualPlan: (body: { plan_year: number; module_id?: string | null; team_id?: string | null; working_weekdays: number[] }) =>
    rawRequest<AnnualPlan>("POST", "/planning/annual", { body }),
  annualDays: (id: string, start: string, end: string) =>
    rawRequest<OperatingDay[]>("GET", `/planning/annual/${id}/days?start=${start}&end=${end}`),
  annualStaffingRules: (id: string) =>
    rawRequest<AnnualStaffingRule[]>("GET", `/planning/annual/${id}/staffing-rules`),
  addAnnualRule: (id: string, body: { start_date: string; end_date: string; kind: string; is_working?: boolean; rotation_config_id?: string; shift_template_id?: string | null; note?: string }) =>
    rawRequest<unknown>("POST", `/planning/annual/${id}/rules`, { body }),
  rotations: () => rawRequest<{ id: string; code: string; name: string; cycle_days: number; anchor_date: string }[]>("GET", "/planning/rotations"),
  addAnnualStaffingRule: (id: string, body: { start_date: string; end_date: string; shift_template_id: string; position_id: string; required_count: number }) =>
    rawRequest<unknown>("POST", `/planning/annual/${id}/staffing-rules`, { body }),
  monthlyPlans: (monthStart?: string) =>
    rawRequest<MonthlyPlan[]>("GET", `/planning/monthly${monthStart ? `?month_start=${monthStart}` : ""}`),
  createMonthlyPlan: (annual_plan_id: string, month_start: string) =>
    rawRequest<MonthlyPlan>("POST", "/planning/monthly", { body: { annual_plan_id, month_start } }),
  rebaseMonthlyPlan: (id: string, revision: number) =>
    rawRequest<MonthlyPlan>("POST", `/planning/monthly/${id}/rebase`, { body: { revision } }),
  monthlyDays: (id: string) => rawRequest<MonthlyDay[]>("GET", `/planning/monthly/${id}/days`),
  patchMonthlyDay: (id: string, dayId: string, revision: number, is_working: boolean, note?: string) =>
    rawRequest<MonthlyDay>("PATCH", `/planning/monthly/${id}/days/${dayId}`, { body: { revision, is_working, note } }),
  monthlyRequirements: (id: string) => rawRequest<MonthlyRequirement[]>("GET", `/planning/monthly/${id}/requirements`),
  addMonthlyRequirement: (id: string, body: { revision: number; work_date: string; shift_template_id: string; position_id: string; required_count: number }) =>
    rawRequest<MonthlyRequirement>("POST", `/planning/monthly/${id}/requirements`, { body }),
  patchMonthlyRequirement: (id: string, itemId: string, revision: number, required_count: number) =>
    rawRequest<MonthlyRequirement>("PATCH", `/planning/monthly/${id}/requirements/${itemId}`, { body: { revision, required_count } }),
  generateWeekFromMonthly: (annual_plan_id: string, week_start: string) =>
    rawRequest<{ week_start: string; shift_count: number; requirement_count: number }>("POST", "/planning/weekly/generate", { body: { annual_plan_id, week_start } }),
  modules: () => rawRequest<{ id: string; code: string; name: string }[]>("GET", "/planning/modules"),
  createModule: (code: string, name: string) => rawRequest<{ id: string; code: string; name: string }>("POST", "/planning/modules", { body: { code, name } }),
  overtimeRegistrationOptions: (weekStart: string) => rawRequest<V5Shift[]>("GET", `/shifts?week_start=${weekStart}`),
  overtimeRegistrations: (weekStart?: string) => rawRequest<OvertimeRegistration[]>("GET", `/planning/overtime-registrations${weekStart ? `?week_start=${weekStart}` : ""}`),
  createOvertimeRegistration: (shiftId: string, positionId: string, segmentNo: number) =>
    rawRequest<OvertimeRegistration>("POST", "/planning/overtime-registrations", { body: { shift_id: shiftId, position_id: positionId, segment_no: segmentNo } }),
  decideOvertimeRegistration: (id: string, approved: boolean, note?: string) =>
    rawRequest<OvertimeRegistration>("POST", `/planning/overtime-registrations/${id}/decision`, { body: { approved, note } }),
  transferProposals: () => rawRequest<TransferProposal[]>("GET", "/transfer-proposals"),
  createTransferProposal: (body: { employee_id: string; target_shift_id: string; source_shift_id?: string | null; position_id: string; segment_no?: number | null; reason?: string }) =>
    rawRequest<TransferProposal>("POST", "/transfer-proposals", { body }),
  decideTransferProposal: (id: string, approved: boolean, note?: string) =>
    rawRequest<TransferProposal>("PATCH", `/transfer-proposals/${id}`, { body: { decision: approved ? "APPROVED" : "REJECTED", review_note: note } }),
  // ---- Shift Swaps ----
  shiftSwaps: (statusFilter?: string) =>
    rawRequest<import("./types").ShiftSwap[]>(
      "GET",
      statusFilter ? `/shift-swaps?status=${encodeURIComponent(statusFilter)}` : "/shift-swaps",
    ),
  swapEligiblePeers: (assignmentId: string) =>
    rawRequest<import("./types").SwapPeerCandidate[]>(
      "GET",
      `/shift-swaps/eligible-peers?assignment_id=${encodeURIComponent(assignmentId)}`,
    ),
  createShiftSwap: (body: {
    requester_assignment_id: string;
    mode: "DIRECT" | "OPEN";
    target_employee_id?: string | null;
    reason?: string;
  }) => rawRequest<import("./types").ShiftSwap>("POST", "/shift-swaps", { body }),
  previewShiftSwap: (id: string) =>
    rawRequest<{
      swap_id: string;
      eligible: boolean;
      target_overtime_minutes: number;
      violations: { code: string; message: string }[];
    }>("GET", `/shift-swaps/${id}/preview`),
  respondShiftSwap: (id: string, accept: boolean, accepted_overtime_minutes?: number, note?: string) =>
    rawRequest<import("./types").ShiftSwap>("POST", `/shift-swaps/${id}/respond`, {
      body: { accept, accepted_overtime_minutes, note },
    }),
  cancelShiftSwap: (id: string) =>
    rawRequest<import("./types").ShiftSwap>("POST", `/shift-swaps/${id}/cancel`),
  decideShiftSwap: (id: string, approved: boolean, review_note?: string) =>
    rawRequest<import("./types").ShiftSwap>("POST", `/shift-swaps/${id}/decision`, {
      body: { approved, review_note },
    }),
  // ---- Auth ----
  login: async (email: string, password: string): Promise<LoginResponse> => {
    const res = await rawRequest<V5TokenResponse>("POST", "/auth/login", {
      body: { email, password },
      skipAuthEvent: true,
    });
    const me = mapMe(res.user);
    return {
      access_token: res.access_token,
      refresh_token: res.refresh_token,
      token_type: "bearer",
      expires_in: 3600,
      role: me.role,
      user_id: me.user_id,
      employee_id: me.employee_id,
      email: me.email,
      name: me.name,
      permissions: me.permissions,
      user: me,
    };
  },

  me: async (opts?: { skipAuthEvent?: boolean }): Promise<Me> => {
    const u = await rawRequest<V5Me>("GET", "/me", { skipAuthEvent: opts?.skipAuthEvent });
    return mapMe(u);
  },

  logout: async (): Promise<{ ok: boolean }> => {
    await rawRequest("POST", "/auth/logout", { skipAuthEvent: true });
    return { ok: true };
  },

  changePassword: (current_password: string, new_password: string) =>
    rawRequest<{ message: string }>("POST", "/me/password", {
      body: { current_password, new_password },
    }),

  // ---- Dashboard ----
  dashboardCounts: async (): Promise<{ role: string; pending_leaves: number; pending_consents: number; open_incidents: number; pending_proposals: number; metrics: Record<string, number> }> => {
    const dash = await rawRequest<{ role: string; metrics: Record<string, number> }>("GET", "/dashboard");
    return {
      role: dash.role,
      pending_leaves: dash.metrics.pending_leaves ?? 0,
      pending_consents: dash.metrics.pending_ot_requests ?? 0,
      open_incidents: dash.metrics.open_incidents ?? 0,
      pending_proposals: dash.metrics.pending_proposals ?? 0,
      metrics: dash.metrics,
    };
  },

  dashboard: async (weekStart: string): Promise<DashboardData> => {
    const [dash, schedules, shifts, rulesList] = await Promise.all([
      rawRequest<{ role: string; metrics: Record<string, number> }>("GET", "/dashboard"),
      rawRequest<V5ScheduleSummary[]>("GET", `/schedules?week_start=${encodeURIComponent(weekStart)}`).catch(() => []),
      rawRequest<V5Shift[]>("GET", `/shifts?week_start=${encodeURIComponent(weekStart)}`).catch(() => []),
      rawRequest<V5RuleVersion[]>("GET", "/rule-versions").catch(() => []),
    ]);
    const pub = schedules.find((s) => s.status === "PUBLISHED") ?? null;
    const drafts: DraftSummary[] = schedules
      .filter((s) => s.status === "DRAFT" || s.status === "REVIEW")
      .map((d) => ({
        id: d.id,
        week_start: d.week_start,
        revision: d.revision,
        base_version_id: d.parent_version_id,
        leave_request_id: null,
        shortage_count: d.shortage_count,
        pending_consents: d.readiness === "WAITING_OT" ? 1 : 0,
        stale: d.readiness === "STALE",
        solver_status: d.readiness === "READY" ? "OPTIMAL" : "FEASIBLE",
        updated_at: d.created_at,
      }));
    const activeRv = rulesList.find((r) => r.is_active) ?? rulesList[0];
    return {
      week_start: weekStart,
      published: pub
        ? { version_id: pub.id, number: pub.version_no, published_at: pub.published_at || pub.created_at }
        : null,
      has_shifts: shifts.length > 0,
      drafts,
      shortage_count: drafts.reduce((acc, d) => acc + d.shortage_count, 0),
      pending_leaves: dash.metrics.pending_leaves ?? 0,
      pending_consents: dash.metrics.pending_ot_requests ?? 0,
      active_rules: activeRv
        ? {
            rule_mode: "SHIFT_12H_42D",
            mode_label: `Chu kỳ 42 ngày · v${activeRv.version_no}`,
            min_rest_hours: activeRv.min_rest_hours,
            max_shifts_per_week: activeRv.max_shifts_week,
            max_consecutive_work_days: null,
            sunday_off: false,
            alternating_saturday_off: false,
            split_shift_enabled: true,
            ot_daily_limit_hours: activeRv.ot_daily_limit_minutes / 60,
            ot_monthly_limit_hours: activeRv.ot_monthly_limit_minutes / 60,
            ot_yearly_limit_hours: activeRv.ot_yearly_limit_minutes / 60,
          }
        : undefined,
      tasks: [],
    };
  },

  // ---- Teams / Positions / Employees ----
  teams: async (): Promise<{ items: Team[] }> => {
    const rows = await rawRequest<V5Team[]>("GET", "/teams");
    return {
      items: rows.map((t) => ({
        id: t.id,
        code: t.code,
        name: t.name,
        cycle_start: "2027-01-04",
        first_phase: t.code === "TEAM_A" || t.code === "TEAM_B" ? "day" : "night",
        work_days: t.code === "TEAM_A" || t.code === "TEAM_C" ? [1, 3, 5, 7] : [2, 4, 6],
      })),
    };
  },

  positionDirectory: async (): Promise<{ items: Position[] }> => {
    const rows = await rawRequest<V5Position[]>("GET", "/positions");
    return {
      items: rows.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        required_certs: p.required_capability_ids,
      })),
    };
  },

  positions: async (): Promise<{ items: Position[] }> => {
    const [rows, caps] = await Promise.all([
      rawRequest<V5Position[]>("GET", "/positions"),
      rawRequest<V5Capability[]>("GET", "/capabilities").catch(() => []),
    ]);
    const capName = new Map(caps.map((c) => [c.id, c.name]));
    return {
      items: rows.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        required_certs: p.required_capability_ids.map((cid) => capName.get(cid) || cid),
      })),
    };
  },

  employeeDirectory: async (): Promise<{ items: Employee[] }> => {
    const rows = await rawRequest<V5Employee[]>("GET", "/employees");
    return {
      items: rows.map((e) => ({
        id: e.id,
        code: e.emp_code,
        name: e.full_name,
        email: `${e.emp_code.toLowerCase()}@slotsync.vn`,
        team_id: e.team_id,
        active: e.status === "ACTIVE",
        qualifications: [],
        overtime_month_minutes: 0,
        overtime_year_minutes: 0,
      })),
    };
  },

  employees: async (
    params: { q?: string; team_id?: string; position_id?: string; active?: string } = {},
  ): Promise<{ items: Employee[] }> => {
    const [rows, caps, positions] = await Promise.all([
      rawRequest<V5Employee[]>("GET", "/employees"),
      rawRequest<V5Capability[]>("GET", "/capabilities").catch(() => []),
      rawRequest<V5Position[]>("GET", "/positions").catch(() => []),
    ]);
    const capMap = new Map(caps.map((c) => [c.id, c]));
    const opPos = positions.find((p) => p.code === "OPERATOR")?.id ?? "";
    const maintPos = positions.find((p) => p.code === "MAINTENANCE")?.id ?? "";

    let items: Employee[] = rows.map((e) => ({
      id: e.id,
      code: e.emp_code,
      name: e.full_name,
      email: `${e.emp_code.toLowerCase()}@slotsync.vn`,
      team_id: e.team_id,
      active: e.status === "ACTIVE",
      qualifications: e.capabilities.map((c) => {
        const cap = capMap.get(c.capability_id);
        return {
          position_id: cap?.code === "MAINT_TECH" ? maintPos : opPos,
          cert_name: cap?.name ?? c.capability_id,
          valid_from: c.valid_from,
          valid_to: c.valid_to,
        };
      }),
      overtime_month_minutes: 0,
      overtime_year_minutes: 0,
    }));

    if (params.q) {
      const q = params.q.toLowerCase();
      items = items.filter((e) => e.name.toLowerCase().includes(q) || e.code.toLowerCase().includes(q));
    }
    if (params.team_id) items = items.filter((e) => e.team_id === params.team_id);
    if (params.active === "true") items = items.filter((e) => e.active);
    if (params.active === "false") items = items.filter((e) => !e.active);
    return { items };
  },

  employee: async (id: string): Promise<Employee> => {
    const { items } = await api.employees();
    const found = items.find((e) => e.id === id);
    if (!found) throw new ApiError(404, "ERR_NOT_FOUND", "Không tìm thấy nhân viên.");
    return found;
  },

  createEmployee: async (body: Partial<Employee>): Promise<Employee> => {
    const created = await rawRequest<V5Employee>("POST", "/employees", {
      body: {
        emp_code: body.code,
        full_name: body.name,
        team_id: body.team_id,
        status: body.active === false ? "INACTIVE" : "ACTIVE",
      },
    });
    return {
      id: created.id,
      code: created.emp_code,
      name: created.full_name,
      email: `${created.emp_code.toLowerCase()}@slotsync.vn`,
      team_id: created.team_id,
      active: created.status === "ACTIVE",
      qualifications: [],
      overtime_month_minutes: 0,
      overtime_year_minutes: 0,
    };
  },

  updateEmployee: async (id: string, body: Partial<Employee>): Promise<Employee> => {
    const updated = await rawRequest<V5Employee>("PATCH", `/employees/${id}`, {
      body: {
        full_name: body.name,
        team_id: body.team_id,
        status: body.active === undefined ? undefined : body.active ? "ACTIVE" : "INACTIVE",
      },
    });
    return {
      id: updated.id,
      code: updated.emp_code,
      name: updated.full_name,
      email: `${updated.emp_code.toLowerCase()}@slotsync.vn`,
      team_id: updated.team_id,
      active: updated.status === "ACTIVE",
      qualifications: [],
      overtime_month_minutes: 0,
      overtime_year_minutes: 0,
    };
  },

  putQualifications: async (id: string, items: Qualification[]): Promise<{ items: Qualification[] }> => {
    const positions = await rawRequest<V5Position[]>("GET", "/positions");
    const posMap = new Map(positions.map((p) => [p.id, p]));
    const capPayload: { capability_id: string; valid_from: string; valid_to: string | null; note: string }[] = [];
    const seen = new Set<string>();
    for (const q of items) {
      const pos = posMap.get(q.position_id);
      const capIds = pos?.required_capability_ids ?? [];
      for (const cid of capIds) {
        if (seen.has(cid)) continue;
        seen.add(cid);
        capPayload.push({
          capability_id: cid,
          valid_from: q.valid_from.includes("T") ? q.valid_from : `${q.valid_from}T00:00:00+07:00`,
          valid_to: q.valid_to ? (q.valid_to.includes("T") ? q.valid_to : `${q.valid_to}T23:59:59+07:00`) : null,
          note: q.cert_name,
        });
      }
    }
    await rawRequest("PUT", `/employees/${id}/capabilities`, { body: capPayload });
    return { items };
  },

  workPlan: async (id: string, weekStart: string): Promise<{ week_start: string; items: WorkPlanInterval[] }> => {
    const rows = await rawRequest<{ employee_id: string; start_at: string; end_at: string }[]>(
      "GET",
      `/work-plans?week_start=${encodeURIComponent(weekStart)}`,
    );
    return {
      week_start: weekStart,
      items: rows
        .filter((r) => r.employee_id === id)
        .map((r) => ({ starts_at: r.start_at, ends_at: r.end_at })),
    };
  },

  putWorkPlan: async (_id: string, weekStart: string, items: WorkPlanInterval[]) => {
    await rawRequest("POST", "/work-plans/generate", {
      body: { week_start: weekStart, overwrite: true },
    });
    return { week_start: weekStart, items };
  },

  // ---- Shift Templates & Shifts ----
  shiftTemplates: async (): Promise<{ items: ShiftTemplate[] }> => {
    const rows = await rawRequest<V5ShiftTemplate[]>("GET", "/shift-templates");
    return {
      items: rows.map((t) => ({
        id: t.id,
        name: t.name,
        shift_type: t.shift_type.toLowerCase() as ShiftType,
        start_time: t.start_time.slice(0, 5),
        end_time: addMinutesToTime(t.start_time, t.duration_minutes),
      })),
    };
  },

  shifts: async (weekStart: string): Promise<{ items: Shift[] }> => {
    const [rows, templates] = await Promise.all([
      rawRequest<V5Shift[]>("GET", `/shifts?week_start=${encodeURIComponent(weekStart)}`),
      rawRequest<V5ShiftTemplate[]>("GET", "/shift-templates").catch(() => []),
    ]);
    const tplMap = new Map(templates.map((t) => [t.id, t]));
    return { items: rows.map((s) => mapShift(s, tplMap)) };
  },

  generateShifts: async (weekStart: string, _templateIds: string[], idempotencyKey = makeIdempotencyKey("gen")) => {
    const rows = await rawRequest<V5Shift[]>("POST", "/shifts/generate-week", {
      body: { week_start: weekStart },
      idempotencyKey,
    });
    const items = rows.map((s) => mapShift(s));
    return { week_start: weekStart, created: items.map((s) => s.id), reused: [], items };
  },

  // ---- Schedule Weeks & Drafts ----
  scheduleWeek: async (weekStart: string): Promise<ScheduleWeek> => {
    const [schedules, shiftsRes, demands] = await Promise.all([
      rawRequest<V5ScheduleSummary[]>("GET", `/schedules?week_start=${encodeURIComponent(weekStart)}`),
      api.shifts(weekStart),
      rawRequest<V5Demand[]>("GET", `/demands?week_start=${encodeURIComponent(weekStart)}`).catch(() => []),
    ]);
    const pubSummary = schedules.find((s) => s.status === "PUBLISHED") ?? null;
    let current_version: ScheduleVersion | null = null;
    if (pubSummary) {
      const detail = await rawRequest<V5ScheduleDetail>("GET", `/schedules/${pubSummary.id}`);
      current_version = {
        id: detail.id,
        week_start: detail.week_start,
        number: detail.version_no,
        status: "current",
        published_at: detail.published_at || detail.created_at,
        published_by: "Quản lý ca",
        leave_request_id: null,
        requirements: demands.map((d) => ({
          id: `${d.shift_id}:${d.position_id}`,
          shift_id: d.shift_id,
          position_id: d.position_id,
          team_id: "",
          required_count: d.required_count,
        })),
        assignments: detail.assignments.map((a) => mapAssignment(a)),
        shortages: [],
      };
    }
    const drafts: DraftSummary[] = schedules
      .filter((s) => s.status === "DRAFT" || s.status === "REVIEW")
      .map((d) => ({
        id: d.id,
        week_start: d.week_start,
        revision: d.revision,
        base_version_id: d.parent_version_id,
        leave_request_id: null,
        shortage_count: d.shortage_count,
        pending_consents: d.readiness === "WAITING_OT" ? 1 : 0,
        stale: d.readiness === "STALE",
        solver_status: d.readiness === "READY" ? "OPTIMAL" : "FEASIBLE",
        updated_at: d.created_at,
      }));
    return {
      week_start: weekStart,
      input_revision: 1,
      current_version,
      drafts,
      shifts: shiftsRes.items,
    };
  },

  scheduleVersions: async (
    weekStart?: string,
  ): Promise<{ items: (ScheduleVersion & { assignment_count: number })[] }> => {
    const rows = await rawRequest<V5ScheduleSummary[]>(
      "GET",
      `/schedules${weekStart ? `?week_start=${encodeURIComponent(weekStart)}` : ""}`,
    );
    const published = rows.filter((r) => r.status === "PUBLISHED" || r.status === "SUPERSEDED");
    return {
      items: published.map((v) => ({
        id: v.id,
        week_start: v.week_start,
        number: v.version_no,
        status: (v.status === "PUBLISHED" ? "current" : "superseded") as "current" | "superseded",
        published_at: v.published_at || v.created_at,
        published_by: "Quản lý ca",
        leave_request_id: null,
        requirements: [],
        assignments: [],
        shortages: [],
        assignment_count: v.assignment_count,
      })),
    };
  },

  createDraft: async (
    weekStart: string,
    leaveRequestId?: string | null,
    algorithm: "CP_SAT" | "GREEDY" = "CP_SAT",
  ): Promise<Draft> => {
    const versions = await rawRequest<V5ScheduleSummary[]>("GET", `/schedules?week_start=${encodeURIComponent(weekStart)}`);
    const published = versions.find(v=>v.status==="PUBLISHED");
    const run = await rawRequest<{ target_version_id: string | null; error_message?: string; status: string }>("POST", "/optimization-runs", {
      body: {
        week_start: weekStart,
        algorithm,
        mode: published ? "REPLAN" : "INITIAL",
        base_version_id: published?.id ?? null,
        leave_request_id: leaveRequestId ?? null,
        execute_sync: true,
      },
    });
    if (!run.target_version_id || run.status !== "SUCCEEDED") throw new ApiError(422, "ERR_OPTIMIZATION", run.error_message || "Không thể tạo bản nháp tối ưu.");
    return api.draft(run.target_version_id);
  },

  drafts: async (weekStart?: string): Promise<{ items: DraftSummary[] }> => {
    const rows = await rawRequest<V5ScheduleSummary[]>(
      "GET",
      `/schedules${weekStart ? `?week_start=${encodeURIComponent(weekStart)}` : ""}`,
    );
    return {
      items: rows
        .filter((r) => r.status === "DRAFT" || r.status === "REVIEW")
        .map((d) => ({
          id: d.id,
          week_start: d.week_start,
          status: d.status,
          revision: d.revision,
          base_version_id: d.parent_version_id,
          leave_request_id: d.leave_request_id ?? null,
          shortage_count: d.shortage_count,
          pending_consents: d.readiness === "WAITING_OT" ? 1 : 0,
          stale: d.readiness === "STALE",
          solver_status: d.readiness === "READY" ? "OPTIMAL" : "FEASIBLE",
          updated_at: d.created_at,
        })),
    };
  },

  draft: async (id: string): Promise<Draft> => {
    const detail = await rawRequest<V5ScheduleDetail>("GET", `/schedules/${id}`);
    const [demands, otReqs, diff] = await Promise.all([
      rawRequest<V5Demand[]>("GET", `/demands?week_start=${encodeURIComponent(detail.week_start)}`).catch(() => []),
      rawRequest<V5OTRequest[]>("GET", `/overtime-requests?version_id=${encodeURIComponent(id)}`).catch(() => []),
      detail.parent_version_id
        ? rawRequest<V5Diff>(
            "GET",
            `/schedules/${id}/diff?compare_to=${encodeURIComponent(detail.parent_version_id)}`,
          ).catch(() => null)
        : Promise.resolve(null),
    ]);
    return mapScheduleToDraft(detail, demands, otReqs, diff);
  },

  submitDraftReview: async (id: string, revision: number): Promise<Draft> => {
    await rawRequest<V5ScheduleSummary>("POST", `/schedules/${id}/review`, { body: { revision } });
    return api.draft(id);
  },

  deleteDraft: (id: string) => rawRequest<void>("DELETE", `/schedules/${id}`),

  putRequirements: async (id: string, _expectedRevision: number, items: Requirement[]): Promise<Draft> => {
    const detail = await rawRequest<V5ScheduleDetail>("GET", `/schedules/${id}`);
    const demands = await rawRequest<V5Demand[]>(
      "GET",
      `/demands?week_start=${encodeURIComponent(detail.week_start)}`,
    );
    const byKey = new Map(demands.map((d) => [`${d.shift_id}:${d.position_id}`, d]));
    for (const req of items) {
      const match = byKey.get(`${req.shift_id}:${req.position_id}`);
      if (match && match.required_count !== req.required_count) {
        await rawRequest("PATCH", `/demands/${match.id}`, {
          body: { required_count: req.required_count, revision: match.revision },
        });
      }
    }
    return api.draft(id);
  },

  candidates: async (
    id: string,
    reqId: string,
    startsAt: string,
    endsAt: string,
    exclude: string[] = [],
  ): Promise<{ items: Candidate[] }> => {
    const [shiftId, positionId] = reqId.split(":");
    const qs = new URLSearchParams({
      shift_id: shiftId,
      position_id: positionId,
      start_at: startsAt,
      end_at: endsAt,
    });
    if (exclude.length) qs.set("exclude", exclude.join(","));
    const rows = await rawRequest<Candidate[]>("GET", `/schedules/${id}/candidates?${qs.toString()}`);
    return { items: rows };
  },

  putAssignments: async (id: string, expectedRevision: number, items: Assignment[]): Promise<Draft> => {
    const current = await rawRequest<V5ScheduleDetail>("GET", `/schedules/${id}`);
    const shifts = await rawRequest<V5Shift[]>(
      "GET",
      `/shifts?week_start=${encodeURIComponent(current.week_start)}`,
    );
    const shiftMap = new Map(shifts.map((s) => [s.id, s]));

    const curById = new Map(current.assignments.map((a) => [a.id, a]));
    const nextIds = new Set(items.map((i) => i.id));
    const deleteIds: string[] = [];
    const upserts: {
      employee_id: string;
      shift_id: string;
      position_id: string;
      slot_no: number;
      segment_no: number;
      is_split: boolean;
    }[] = [];

    for (const oldA of current.assignments) {
      if (!nextIds.has(oldA.id)) {
        deleteIds.push(oldA.id);
      } else {
        const nextItem = items.find((i) => i.id === oldA.id)!;
        if (nextItem.employee_id !== oldA.employee_id) {
          deleteIds.push(oldA.id);
          upserts.push({
            employee_id: nextItem.employee_id,
            shift_id: oldA.shift_id,
            position_id: oldA.position_id,
            slot_no: oldA.slot_no,
            segment_no: oldA.segment_no,
            is_split: oldA.is_split,
          });
        }
      }
    }

    for (const item of items) {
      if (!curById.has(item.id)) {
        const [shiftId, positionId] = item.requirement_id.split(":");
        const shift = shiftMap.get(shiftId);
        const fullShift = !!shift && Date.parse(item.starts_at) === Date.parse(shift.start_at) && Date.parse(item.ends_at) === Date.parse(shift.end_at);
        const segmentNumbers = fullShift ? [1, 2] : [shift && Date.parse(item.starts_at) > Date.parse(shift.start_at) ? 2 : 1];
        const usedSlots = [
          ...current.assignments.filter(a=>!deleteIds.includes(a.id)),
          ...upserts,
        ].filter(a=>a.shift_id===shiftId&&a.position_id===positionId&&segmentNumbers.includes(a.segment_no)).map(a=>a.slot_no);
        let slotNo = 1;
        while (usedSlots.includes(slotNo)) slotNo++;
        for (const segNo of segmentNumbers) upserts.push({
          employee_id: item.employee_id,
          shift_id: shiftId,
          position_id: positionId,
          slot_no: slotNo,
          segment_no: segNo,
          is_split: !fullShift,
        });
      }
    }

    await rawRequest("PATCH", `/schedules/${id}/assignments`, {
      body: {
        revision: expectedRevision,
        delete_assignment_ids: deleteIds,
        upserts,
      },
    });
    return api.draft(id);
  },

  optimizeDraft: async (
    id: string,
    _expectedRevision: number,
    algorithm: "CP_SAT" | "GREEDY" = "CP_SAT",
  ): Promise<OptimizeResult> => {
    const existing = await rawRequest<V5ScheduleDetail>("GET", `/schedules/${id}`);
    const run = await rawRequest<{
      target_version_id: string | null;
      status: string;
      error_message?: string;
      solver_outcome: string | null;
      runtime_ms: number | null;
      metrics: Record<string, number>;
    }>("POST", "/optimization-runs", {
      body: {
        week_start: existing.week_start,
        algorithm,
        mode: existing.parent_version_id ? "REPLAN" : "INITIAL",
        base_version_id: existing.parent_version_id,
        leave_request_id: existing.leave_request_id ?? null,
        execute_sync: true,
      },
    });
    if (!run.target_version_id || run.status !== "SUCCEEDED") throw new ApiError(422, "ERR_OPTIMIZATION", run.error_message || "Không thể tối ưu bản nháp.");
    const draft = await api.draft(run.target_version_id);
    return {
      solver_status: (run.solver_outcome as OptimizeResult["solver_status"]) || "OPTIMAL",
      elapsed_ms: run.runtime_ms ?? 0,
      draft_updated: true,
      draft,
      objective_metrics: {
        shortage_person_minutes: run.metrics?.total_missing_minutes ?? 0,
        preferences_satisfied: 0,
        off_team_or_rotation_assignments: 0,
        changed_assignments: 0,
      },
    };
  },

  validateDraft: async (id: string, expectedRevision: number) => {
    const res = await rawRequest<{
      version_id: string;
      readiness: string;
      is_valid: boolean;
      stale: boolean;
      pending_ot_count: number;
      rejected_or_expired_ot_count: number;
      total_missing_minutes: number;
      violations: { code: string; message: string; details: Record<string, unknown> }[];
      shortages: V5Shortage[];
    }>("POST", `/schedules/${id}/validate`);
    return {
      valid: res.readiness === "READY",
      revision: expectedRevision,
      coverage: {
        complete: res.total_missing_minutes === 0,
        shortages: res.shortages.map((sh) => ({
          requirement_id: `${sh.shift_id}:${sh.position_id}`,
          shift_id: sh.shift_id,
          position_id: sh.position_id,
          starts_at: "",
          ends_at: "",
          missing_count: sh.missing_count,
        })),
      },
      consent: {
        complete: res.pending_ot_count === 0 && res.rejected_or_expired_ot_count === 0,
        not_requested: [],
        pending: Array(res.pending_ot_count).fill("pending"),
        rejected: Array(res.rejected_or_expired_ot_count).fill("rejected"),
      },
      errors: res.violations.map((v) => ({
        code: v.code,
        message: v.message,
        action: "fix_assignment" as const,
        details: v.details,
      })),
      warnings: [],
      checked_at: new Date().toISOString(),
    } as ValidateResult & { related?: { draft_id: string; week_start: string; valid: boolean }[] };
  },

  requestOvertimeConsents: async (
    id: string,
    _assignmentIds: string[],
  ): Promise<{ items: OvertimeConsent[]; draft: Draft }> => {
    const rows = await rawRequest<V5OTRequest[]>("POST", `/schedules/${id}/overtime-requests`);
    const draft = await api.draft(id);
    return {
      items: rows.map((r) => ({
        id: r.id,
        assignment_id: r.assignment_id,
        employee_id: r.employee_id,
        draft_id: r.version_id,
        shift_id: "",
        position_id: "",
        starts_at: r.created_at,
        ends_at: r.expires_at,
        overtime_minutes: r.ot_minutes,
        status:
          r.status === "ACCEPTED"
            ? "approved"
            : r.status === "PENDING"
              ? "pending"
              : r.status === "REJECTED"
                ? "rejected"
                : "superseded",
        requested_at: r.created_at,
        responded_at: r.responded_at,
        replaced_by: null,
        published: false,
      })),
      draft,
    };
  },

  // ---- Leave Requests ----
  leaveRequests: async (status?: string): Promise<{ items: LeaveRequest[] }> => {
    const st = status ? status.toUpperCase() : "";
    const rows = await rawRequest<V5Leave[]>("GET", `/leave-requests${st ? `?status=${encodeURIComponent(st)}` : ""}`);
    return {
      items: rows.map((lv) => ({
        id: lv.id,
        employee_id: lv.employee_id,
        starts_at: lv.start_at,
        ends_at: lv.end_at,
        reason: lv.reason || "",
        status: lv.status.toLowerCase() as LeaveRequest["status"],
        created_at: lv.created_at,
        decided_at: lv.reviewed_at,
        affected: lv.affected ?? [],
        affected_weeks: lv.affected_weeks ?? [],
      })),
    };
  },

  leaveRequest: async (id: string): Promise<LeaveRequest> => {
    const { items } = await api.leaveRequests();
    const found = items.find((lv) => lv.id === id);
    if (!found) throw new ApiError(404, "ERR_NOT_FOUND", "Không tìm thấy đơn nghỉ.");
    return found;
  },

  decideLeave: async (id: string, decision: "approve" | "reject"): Promise<LeaveRequest> => {
    const lv = await rawRequest<V5Leave>("POST", `/leave-requests/${id}/decision`, {
      body: { decision: decision === "approve" ? "APPROVED" : "REJECTED" },
    });
    return {
      id: lv.id,
      employee_id: lv.employee_id,
      starts_at: lv.start_at,
      ends_at: lv.end_at,
      reason: lv.reason || "",
      status: lv.status.toLowerCase() as LeaveRequest["status"],
      created_at: lv.created_at,
      decided_at: lv.reviewed_at,
      affected: [],
      affected_weeks: [],
    };
  },

  // ---- Publish (Atomic single or multi-week + leave approval) ----
  publish: async (
    drafts: { id: string; expected_revision: number }[],
    leaveRequestId?: string | null,
    idempotencyKey = makeIdempotencyKey("pub"),
  ): Promise<PublishResult> => {
    const reviewed = await Promise.all(drafts.map(async (draft) => {
      const current = await rawRequest<V5ScheduleSummary>("GET", `/schedules/${draft.id}`);
      if (current.revision !== draft.expected_revision) {
        throw new ApiError(409, "ERR_CONFLICT", "Bản nháp đã thay đổi. Hãy tải lại lịch.");
      }
      return current.status === "REVIEW"
        ? current
        : rawRequest<V5ScheduleSummary>("POST", `/schedules/${draft.id}/review`, {
          body: { revision: draft.expected_revision },
        });
    }));
    const published = await rawRequest<V5ScheduleSummary[]>("POST", "/schedules/publish-batch", {
      body: {
        versions: reviewed.map((d) => ({ version_id: d.id, revision: d.revision })),
        leave_request_id: leaveRequestId ?? null,
      },
      idempotencyKey,
    });
    return {
      published_versions: published.map((res) => ({
        week_start: res.week_start,
        version_id: res.id,
        number: res.version_no,
      })),
      leave_status: leaveRequestId ? "approved" : null,
    };
  },

  // ---- Employee Self-Service ----
  mySchedule: async (weekStart: string): Promise<MySchedule & { version_number?: number; published_at?: string }> => {
    const [asgns, shiftsRes, posRes] = await Promise.all([
      rawRequest<V5Assignment[]>("GET", `/me/schedule?week_start=${encodeURIComponent(weekStart)}`),
      api.shifts(weekStart).catch(() => ({ items: [] as Shift[] })),
      api.positions().catch(() => ({ items: [] as Position[] })),
    ]);
    const shiftMap = new Map(shiftsRes.items.map((s) => [s.id, s]));
    const posMap = new Map(posRes.items.map((p) => [p.id, p]));
    return {
      week_start: weekStart,
      version_id: asgns[0]?.version_id ?? null,
      assignments: asgns.map((a) => ({
        assignment: mapAssignment(a),
        module_name: a.module_name,
        shift: shiftMap.get(a.shift_id) ?? {
          id: a.shift_id,
          code: "SHIFT",
          shift_type: inferShiftType(a.start_at),
          starts_at: a.start_at,
          ends_at: a.end_at,
        },
        position: posMap.get(a.position_id) ?? {
          id: a.position_id,
          code: "POSITION",
          name: "Vị trí",
          required_certs: [],
        },
      })),
    };
  },

  myUpcoming: async () => {
    const today = new Date();
    const monday = new Date(today);
    monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
    const weeks = [0, 7, 14].map((offset) => {
      const day = new Date(monday);
      day.setDate(monday.getDate() + offset);
      return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    });
    const results = await Promise.all(weeks.map((week) => api.mySchedule(week)));
    return { items: results.flatMap((r) => r.assignments)
      .filter((item) => Date.parse(item.assignment.ends_at) > Date.now())
      .sort((a, b) => Date.parse(a.assignment.starts_at) - Date.parse(b.assignment.starts_at)).slice(0, 8) };
  },

  myShifts: async (weekStart: string): Promise<{ week_start: string; items: (MyShift & { open: boolean })[] }> => {
    const [shiftsRes, prefs, cutoff] = await Promise.all([
      api.shifts(weekStart),
      rawRequest<{ shift_id: string; preference_type: "PREFER" | "AVOID" }[]>(
        "GET",
        `/preferences?week_start=${encodeURIComponent(weekStart)}`,
      ).catch(() => []),
      rawRequest<WeeklyCutoff>("GET", `/planning/weekly-cutoff?week_start=${encodeURIComponent(weekStart)}`).catch(
        () => null,
      ),
    ]);
    const prefMap = new Map(prefs.map((p) => [p.shift_id, p.preference_type]));
    const now = Date.now();
    const cutoffMs = cutoff ? Date.parse(cutoff.employee_cutoff_exclusive) : Number.POSITIVE_INFINITY;
    return {
      week_start: weekStart,
      items: shiftsRes.items.map((shift) => {
        const prefType = prefMap.get(shift.id) ?? null;
        return {
          shift,
          preferred: prefType === "PREFER",
          preference_type: prefType,
          open: now < cutoffMs && Date.parse(shift.starts_at) > now,
        };
      }),
    };
  },

  setPreference: async (shiftId: string, preferenceType: "PREFER" | "AVOID") => {
    await rawRequest("PUT", "/preferences", {
      body: { items: [{ shift_id: shiftId, preference_type: preferenceType }] },
    });
    return { shift_id: shiftId, preference_type: preferenceType };
  },

  addPreference: async (shiftId: string) => {
    await rawRequest("PUT", "/preferences", {
      body: { items: [{ shift_id: shiftId, preference_type: "PREFER" }] },
    });
    return { shift_id: shiftId, preferred: true };
  },

  removePreference: async (shiftId: string) => {
    await rawRequest("PUT", "/preferences", {
      body: { items: [{ shift_id: shiftId, preference_type: "AVOID" }] },
    });
  },

  cancelLeave: async (id: string): Promise<LeaveRequest> => {
    const lv = await rawRequest<V5Leave>("POST", `/leave-requests/${id}/cancel`);
    return {
      id: lv.id,
      employee_id: lv.employee_id,
      starts_at: lv.start_at,
      ends_at: lv.end_at,
      reason: lv.reason || "",
      status: lv.status.toLowerCase() as LeaveRequest["status"],
      created_at: lv.created_at,
      decided_at: lv.reviewed_at,
      affected: [],
      affected_weeks: [],
    };
  },

  myLeaves: async () => api.leaveRequests(),

  createMyLeave: async (body: {
    starts_at: string;
    ends_at: string;
    reason: string;
    leave_type?: "PLANNED" | "EMERGENCY";
  }): Promise<LeaveRequest> => {
    const lv = await rawRequest<V5Leave>("POST", "/leave-requests", {
      body: {
        leave_type: body.leave_type ?? "PLANNED",
        start_at: body.starts_at,
        end_at: body.ends_at,
        reason: body.reason,
      },
    });
    return {
      id: lv.id,
      employee_id: lv.employee_id,
      starts_at: lv.start_at,
      ends_at: lv.end_at,
      reason: lv.reason || "",
      status: lv.status.toLowerCase() as LeaveRequest["status"],
      created_at: lv.created_at,
      decided_at: lv.reviewed_at,
      affected: [],
      affected_weeks: [],
    };
  },

  myOvertimeConsents: async (_status?: string): Promise<{ items: OvertimeConsent[] }> => {
    const rows = await rawRequest<V5OTRequest[]>("GET", "/overtime-requests");
    return {
      items: rows.map((r) => ({
        id: r.id,
        assignment_id: r.assignment_id,
        employee_id: r.employee_id,
        draft_id: r.version_id,
        shift_id: "",
        position_id: "",
        starts_at: r.created_at,
        ends_at: r.expires_at,
        overtime_minutes: r.ot_minutes,
        status:
          r.status === "ACCEPTED"
            ? "approved"
            : r.status === "PENDING"
              ? "pending"
              : r.status === "REJECTED"
                ? "rejected"
                : "superseded",
        requested_at: r.created_at,
        responded_at: r.responded_at,
        replaced_by: null,
        published: false,
      })),
    };
  },

  respondOvertimeConsent: async (id: string, decision: "approve" | "reject"): Promise<OvertimeConsent> => {
    const r = await rawRequest<V5OTRequest>("POST", `/overtime-requests/${id}/respond`, {
      body: { decision: decision === "approve" ? "ACCEPTED" : "REJECTED" },
    });
    return {
      id: r.id,
      assignment_id: r.assignment_id,
      employee_id: r.employee_id,
      draft_id: r.version_id,
      shift_id: "",
      position_id: "",
      starts_at: r.created_at,
      ends_at: r.expires_at,
      overtime_minutes: r.ot_minutes,
      status: r.status === "ACCEPTED" ? "approved" : "rejected",
      requested_at: r.created_at,
      responded_at: r.responded_at,
      replaced_by: null,
      published: false,
    };
  },

  // ---- Notifications & Audit Logs ----
  notifications: async (): Promise<{ items: AppNotification[] }> => {
    const rows = await rawRequest<V5Notification[]>("GET", "/notifications");
    return {
      items: rows.map((n) => ({
        id: n.id,
        title: n.title,
        body: n.body,
        created_at: n.created_at,
        read: n.read_at !== null,
        link: null,
      })),
    };
  },

  markAllNotificationsRead: async () => {
    const rows = await rawRequest<V5Notification[]>("GET", "/notifications");
    await Promise.all(
      rows.filter((n) => n.read_at === null).map((n) => rawRequest("PATCH", `/notifications/${n.id}/read`)),
    );
    return { ok: true };
  },

  solverRuns: async (): Promise<{ items: SolverRun[] }> => {
    const rows = await rawRequest<
      {
        id: string;
        week_start: string;
        target_version_id: string | null;
        algorithm: string;
        status: string;
        solver_outcome: string | null;
        runtime_ms: number | null;
        metrics: Record<string, number>;
        created_at: string;
      }[]
    >("GET", "/optimization-runs");
    return {
      items: rows.map((r) => ({
        id: r.id,
        draft_id: r.target_version_id || r.id,
        week_start: r.week_start,
        input_revision: 1,
        solver_status: (r.solver_outcome || (r.status === "RUNNING" ? "RUNNING" : "UNKNOWN")) as SolverRun["solver_status"],
        elapsed_ms: r.runtime_ms ?? 0,
        ran_at: r.created_at,
        objective_metrics: {
          shortage_person_minutes: r.metrics?.total_missing_minutes ?? 0,
          preferences_satisfied: r.metrics?.preferences_satisfied ?? 0,
          off_team_or_rotation_assignments: r.metrics?.off_team_assignments ?? 0,
          changed_assignments: r.metrics?.changed_assignments ?? 0,
        },
      })),
    };
  },

  // ---- Incidents (BR09) ----
  incidents: async (status?: "OPEN" | "RESOLVED") =>
    rawRequest<
      {
        id: string;
        shift_id: string;
        employee_id: string;
        leave_request_id: string | null;
        reported_by: string;
        unavailable_from: string;
        status: "OPEN" | "RESOLVED";
        resolution_note: string | null;
        resolved_at: string | null;
        created_at: string;
      }[]
    >("GET", `/incidents${status ? `?status=${status}` : ""}`),

  createIncident: (body: {
    shift_id: string;
    employee_id: string;
    unavailable_from: string;
    resolution_note?: string;
  }) => rawRequest("POST", "/incidents", { body }),

  resolveIncident: (id: string, resolution_note: string) =>
    rawRequest("PATCH", `/incidents/${id}/resolve`, { body: { resolution_note } }),

  auditLogs: async (): Promise<{ items: AuditLog[] }> => {
    const rows = await rawRequest<V5AuditLog[]>("GET", "/audit-logs");
    return {
      items: rows.map((a) => ({
        id: a.id,
        actor: a.actor_user_id || "system",
        action: a.action,
        target: `${a.entity_type}${a.entity_id ? `:${a.entity_id.slice(0, 8)}` : ""}`,
        created_at: a.created_at,
        detail: a.description || a.audit_scope,
      })),
    };
  },

  // ---- Admin User Management ----
  adminSummary: async (): Promise<AdminSummary> => {
    const users = await rawRequest<V5User[]>("GET", "/users");
    return {
      total_users: users.length,
      active_users: users.filter((u) => u.is_active).length,
      inactive_users: users.filter((u) => !u.is_active).length,
      admins: users.filter((u) => u.role === "ADMIN").length,
      managers: users.filter((u) => u.role === "MANAGER").length,
      shift_leads: users.filter((u) => u.role === "SHIFT_LEAD").length,
      team_leads: users.filter((u) => u.role === "TEAM_LEAD").length,
      hrs: users.filter((u) => u.role === "HR").length,
      employees: users.filter((u) => u.role === "EMPLOYEE").length,
    };
  },

  adminUsers: async (params: { q?: string; role?: string; active?: string } = {}): Promise<{ items: AdminUser[] }> => {
    const qs = new URLSearchParams();
    if (params.role) qs.set("role", params.role.toUpperCase());
    if (params.active === "true" || params.active === "false") qs.set("is_active", params.active);
    const s = qs.toString();
    const rows = await rawRequest<V5User[]>("GET", `/users${s ? `?${s}` : ""}`);
    let items: AdminUser[] = rows.map((u) => ({
      id: u.id,
      email: u.email,
      role: toFrontendRole(u.role),
      is_active: u.is_active,
      employee_id: null,
      employee_code: u.username,
      employee_name: u.username || u.email,
      created_at: u.created_at,
    }));
    if (params.q) {
      const q = params.q.toLowerCase();
      items = items.filter((u) => u.email.toLowerCase().includes(q));
    }
    return { items };
  },

  createAdminUser: async (body: {
    email: string;
    password: string;
    role: Role;
    is_active?: boolean;
  }): Promise<AdminUser> => {
    const u = await rawRequest<V5User>("POST", "/users", {
      body: { email: body.email, password: body.password, role: toBackendRole(body.role) },
    });
    return {
      id: u.id,
      email: u.email,
      role: toFrontendRole(u.role),
      is_active: u.is_active,
      employee_id: null,
      employee_code: u.username,
      employee_name: u.username || u.email,
      created_at: u.created_at,
    };
  },

  updateAdminUser: async (
    id: string,
    body: { role?: Role; is_active?: boolean; password?: string },
  ): Promise<AdminUser> => {
    const payload: Record<string, unknown> = {};
    if (body.role) payload.role = toBackendRole(body.role);
    if (body.is_active !== undefined) {
      payload.lock = !body.is_active;
      payload.is_active = body.is_active;
    }
    if (body.password) payload.reset_password = body.password;
    const u = await rawRequest<V5User>("PATCH", `/users/${id}`, { body: payload });
    return {
      id: u.id,
      email: u.email,
      role: toFrontendRole(u.role),
      is_active: u.is_active,
      employee_id: null,
      employee_code: u.username,
      employee_name: u.username || u.email,
      created_at: u.created_at,
    };
  },

  adminPermissions: async (): Promise<PermissionMatrix> => {
    const overrides = await rawRequest<{ role: string; permission_key: string; granted: boolean }[]>(
      "GET",
      "/rbac/permissions",
    );
    const merged: Record<Role, Set<string>> = {
      admin: new Set(),
      manager: new Set(),
      shift_lead: new Set(),
      team_lead: new Set(),
      hr: new Set(),
      employee: new Set(),
    };
    for (const ov of overrides) {
      const r = toFrontendRole(ov.role);
      if (!merged[r]) continue;
      if (ov.granted) merged[r].add(ov.permission_key);
      else merged[r].delete(ov.permission_key);
    }
    return {
      roles: [
        { key: "admin", label: "Quản trị viên", description: "Quản lý tài khoản, khóa/mở khóa, đặt lại mật khẩu và xem audit kỹ thuật", default_route: "/admin" },
        { key: "manager", label: "Quản lý bộ phận", description: "Phê duyệt & công bố lịch Năm/Tháng/Tuần, duyệt nghỉ và quản trị quy tắc", default_route: "/manager" },
        { key: "shift_lead", label: "Trưởng ca (Module)", description: "Sở hữu nhóm module, lập kế hoạch tháng, chạy tối ưu, duyệt đăng ký OT và gửi duyệt lịch tuần", default_route: "/manager" },
        { key: "team_lead", label: "Tổ trưởng", description: "Theo dõi quân số & lịch tổ được giao, xác nhận hiện diện và gửi đề xuất điều chuyển", default_route: "/manager" },
        { key: "hr", label: "Nhân sự (HR)", description: "Quản lý hồ sơ nhân sự, chứng nhận, điều khoản lương, đối soát bảng công và chốt lương tháng", default_route: "/manager/people" },
        { key: "employee", label: "Nhân viên", description: "Tra cứu lịch cá nhân, gửi nguyện vọng/OT/nghỉ, xem chấm công và phiếu lương cá nhân", default_route: "/employee" },
      ],
      permissions: [
        {
          key: "admin.users",
          module: "admin",
          module_label: "Quản trị & Bảo mật",
          label: "Quản lý tài khoản & gán vai trò",
          description: "Tạo tài khoản, đổi vai trò, khóa/mở khóa và đặt lại mật khẩu (bảo vệ Admin cuối cùng).",
          endpoints: ["GET/POST /api/v1/users", "PATCH /api/v1/users/{id}"],
        },
        {
          key: "admin.rbac",
          module: "admin",
          module_label: "Quản trị & Bảo mật",
          label: "Xem ma trận phân quyền RBAC 6 vai trò",
          description: "Xem cấu hình phân quyền cố định của 6 vai trò và quy tắc an toàn lõi của hệ thống.",
          endpoints: ["GET /api/v1/rbac/permissions"],
        },
        {
          key: "audit.read",
          module: "admin",
          module_label: "Quản trị & Bảo mật",
          label: "Xem nhật ký kiểm toán (Audit Log)",
          description: "Truy vấn lịch sử bất biến (Append-only) phân tách phạm vi theo từng vai trò.",
          endpoints: ["GET /api/v1/audit-logs"],
        },
        {
          key: "hr.read",
          module: "hr",
          module_label: "Nhân sự & Năng lực",
          label: "Xem hồ sơ nhân sự, tổ & chứng nhận",
          description: "Tra cứu danh sách nhân viên, tổ gốc, kỹ năng và thời hạn chứng nhận còn hiệu lực.",
          endpoints: ["GET /api/v1/employees", "GET /api/v1/teams"],
        },
        {
          key: "hr.manage",
          module: "hr",
          module_label: "Nhân sự & Năng lực",
          label: "Cập nhật nhân sự, chứng nhận & Work Plan",
          description: "Thêm/sửa hồ sơ nhân viên, cấp chứng nhận, sinh Work Plan 42 ngày và nạp quỹ OT đầu kỳ.",
          endpoints: ["POST/PATCH /api/v1/employees", "PUT /api/v1/employees/{id}/capabilities", "POST /api/v1/overtime-balances"],
        },
        {
          key: "planning.annual.read",
          module: "planning",
          module_label: "Kế hoạch Năm / Tháng",
          label: "Xem lịch vận hành năm theo module",
          description: "Tra cứu quy tắc ngày chạy, ngày nghỉ và định biên năm trong phạm vi quyền.",
          endpoints: ["GET /api/v1/planning/annual", "GET /api/v1/planning/annual/{id}/days"],
        },
        {
          key: "planning.annual",
          module: "planning",
          module_label: "Kế hoạch Năm / Tháng",
          label: "Tạo & cấu hình lịch vận hành năm",
          description: "Khởi tạo lịch năm, quy tắc ngày vận hành và định biên chuẩn theo module.",
          endpoints: ["POST /api/v1/planning/annual", "POST /api/v1/planning/annual/{id}/rules"],
        },
        {
          key: "planning.monthly.read",
          module: "planning",
          module_label: "Kế hoạch Năm / Tháng",
          label: "Xem kế hoạch tháng theo module",
          description: "Tra cứu ngày làm việc và định biên theo ca của kế hoạch tháng.",
          endpoints: ["GET /api/v1/planning/monthly", "GET /api/v1/planning/monthly/{id}/requirements"],
        },
        {
          key: "planning.monthly",
          module: "planning",
          module_label: "Kế hoạch Năm / Tháng",
          label: "Lập, sửa kế hoạch tháng & sinh ca tuần",
          description: "Tạo/đồng bộ kế hoạch tháng, cập nhật ngày nghỉ/định biên và gửi duyệt REVIEW.",
          endpoints: ["POST /api/v1/planning/monthly", "POST /api/v1/planning/weekly/generate"],
        },
        {
          key: "planning.publish",
          module: "planning",
          module_label: "Kế hoạch Năm / Tháng",
          label: "Công bố lịch Năm / Tháng (ACTIVE)",
          description: "Phê duyệt và công bố lịch năm và kế hoạch tháng chính thức.",
          endpoints: ["POST /api/v1/planning/annual/{id}/publish", "POST /api/v1/planning/monthly/{id}/publish"],
        },
        {
          key: "shifts.read",
          module: "shifts",
          module_label: "Ca làm việc & Quy tắc",
          label: "Xem mẫu ca, lịch ca tuần & định biên",
          description: "Tra cứu danh sách ca ngày/đêm 12h và số lượng định biên yêu cầu theo vị trí.",
          endpoints: ["GET /api/v1/shifts", "GET /api/v1/demands"],
        },
        {
          key: "shifts.manage",
          module: "shifts",
          module_label: "Ca làm việc & Quy tắc",
          label: "Khởi tạo ca tuần, định biên & quy tắc nghiệp vụ",
          description: "Sinh ca theo múi giờ Asia/Ho_Chi_Minh, sửa định biên và ban hành rule_versions (FR22).",
          endpoints: ["POST /api/v1/shifts/generate-week", "PATCH /api/v1/demands/{id}", "POST /api/v1/rule-versions"],
        },
        {
          key: "schedule.read",
          module: "scheduling",
          module_label: "Lập lịch & Công bố",
          label: "Xem phiên bản lịch & so sánh chênh lệch",
          description: "Xem lịch công bố, bản nháp và bảng Diff giữa các phiên bản lịch.",
          endpoints: ["GET /api/v1/schedules", "GET /api/v1/schedules/{id}/diff"],
        },
        {
          key: "schedule.draft",
          module: "scheduling",
          module_label: "Lập lịch & Công bố",
          label: "Chạy tối ưu CP-SAT/Greedy & chỉnh sửa nháp",
          description: "Tạo job tối ưu lập/tái lập lịch, chia ca 6h+6h, chỉnh tay có Optimistic Locking.",
          endpoints: ["POST /api/v1/optimization-runs", "PATCH /api/v1/schedules/{id}/assignments"],
        },
        {
          key: "schedule.review",
          module: "scheduling",
          module_label: "Lập lịch & Công bố",
          label: "Gửi duyệt bản nháp lịch tuần (DRAFT → REVIEW)",
          description: "Chuyển bản nháp tuần sang trạng thái chờ Quản lý rà soát và công bố.",
          endpoints: ["POST /api/v1/schedules/{id}/review"],
        },
        {
          key: "schedule.publish",
          module: "scheduling",
          module_label: "Lập lịch & Công bố",
          label: "Kiểm tra độc lập & Công bố lịch chính thức",
          description: "Chạy RuleValidator độc lập, xác nhận 100% OT ACCEPTED và công bố giao dịch nguyên tử.",
          endpoints: ["POST /api/v1/schedules/{id}/validate", "POST /api/v1/schedules/publish-batch"],
        },
        {
          key: "leave.read",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Xem đơn nghỉ phép trong phạm vi",
          description: "Theo dõi danh sách đơn nghỉ kế hoạch và nghỉ khẩn cấp.",
          endpoints: ["GET /api/v1/leave-requests"],
        },
        {
          key: "leave.decide",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Phê duyệt đơn nghỉ phép",
          description: "Duyệt/từ chối đơn nghỉ (kèm tái lập nếu trùng lịch công bố).",
          endpoints: ["POST /api/v1/leave-requests/{id}/decision"],
        },
        {
          key: "overtime.decide",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Xét duyệt đăng ký tăng ca tuần sau",
          description: "Duyệt/từ chối đăng ký OT (kể cả đơn ngoại lệ sau hạn 23:59 Thứ Năm).",
          endpoints: ["GET /api/v1/planning/overtime-registrations", "POST /api/v1/planning/overtime-registrations/{id}/decision"],
        },
        {
          key: "transfer.read",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Xem đề xuất điều chuyển hỗ trợ",
          description: "Theo dõi đề xuất điều chuyển chéo tổ/ca trong phạm vi tổ hoặc bộ phận.",
          endpoints: ["GET /api/v1/transfer-proposals"],
        },
        {
          key: "transfer.propose",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Tạo đề xuất điều chuyển nhân sự hỗ trợ",
          description: "Tổ trưởng đề xuất điều chuyển nhân sự tổ mình sang hỗ trợ ca thiếu (BR05).",
          endpoints: ["POST /api/v1/transfer-proposals"],
        },
        {
          key: "transfer.decide",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Phê duyệt đề xuất điều chuyển",
          description: "Quản lý phê duyệt hoặc từ chối đề xuất điều chuyển từ Tổ trưởng.",
          endpoints: ["PATCH /api/v1/transfer-proposals/{id}"],
        },
        {
          key: "incidents.manage",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Ghi nhận & xử lý sự cố trong ca (BR09)",
          description: "Ghi nhận sự cố mất khả dụng khi ca đã chạy và cập nhật kết quả xử lý.",
          endpoints: ["GET/POST /api/v1/incidents", "PATCH /api/v1/incidents/{id}/resolve"],
        },
        {
          key: "attendance.read",
          module: "attendance",
          module_label: "Chấm công & Bảng công",
          label: "Xem sự kiện chấm công & bảng công theo phạm vi",
          description: "Xem dữ liệu chấm công, ngoại lệ công và giải trình theo quyền tổ/module/toàn bộ.",
          endpoints: ["GET /api/v1/attendance/periods", "GET /api/v1/attendance/periods/{id}/entries"],
        },
        {
          key: "attendance.confirm",
          module: "attendance",
          module_label: "Chấm công & Bảng công",
          label: "Xác nhận hiện diện & công/OT vận hành",
          description: "Tổ trưởng xác nhận hiện diện tổ; Trưởng ca/Quản lý xác nhận công và OT.",
          endpoints: ["POST /api/v1/attendance/entries/{id}/confirm"],
        },
        {
          key: "attendance.manage",
          module: "attendance",
          module_label: "Chấm công & Bảng công",
          label: "Quản trị khuôn viên, đối soát & khóa kỳ công",
          description: "Cấu hình geofence/QR cổng, quản lý hợp đồng, đối soát và khóa kỳ công (LOCKED).",
          endpoints: ["PUT /api/v1/attendance/geofence", "POST /api/v1/attendance/periods/{id}/lock"],
        },
        {
          key: "payroll.read",
          module: "payroll",
          module_label: "Bảng lương & Phiếu lương",
          label: "Xem chính sách lương, kỳ lương & phiếu lương (Chỉ HR)",
          description: "Cô lập nghiêm ngặt dữ liệu lương; Admin/Manager/Shift Lead/Team Lead bị chặn hoàn toàn.",
          endpoints: ["GET /api/v1/payroll/periods", "GET /api/v1/payroll/payslips"],
        },
        {
          key: "payroll.manage",
          module: "payroll",
          module_label: "Bảng lương & Phiếu lương",
          label: "Quản lý điều khoản lương, tính & chốt lương tháng",
          description: "Thiết lập điều khoản lương, chạy tính nháp, chốt kỳ lương (FINALIZED) và xác nhận trả lương (PAID).",
          endpoints: ["POST /api/v1/payroll/compensation-terms", "POST /api/v1/payroll/runs/{id}/finalize"],
        },
        {
          key: "employee.self_service",
          module: "employee",
          module_label: "Cổng tự phục vụ Nhân viên",
          label: "Lịch cá nhân, nguyện vọng, nghỉ phép & phản hồi OT",
          description: "Chỉ thao tác trên dữ liệu của chính mình: xem lịch công bố, gửi/hủy đơn nghỉ, đồng ý/từ chối OT.",
          endpoints: ["GET /api/v1/me/schedule", "POST /api/v1/overtime-requests/{id}/respond"],
        },
        {
          key: "attendance.self",
          module: "employee",
          module_label: "Cổng tự phục vụ Nhân viên",
          label: "Chấm công GPS/QR & gửi giải trình cá nhân",
          description: "Quản lý đồng ý GPS (NĐ 356/2025), tự check-in/out tại xưởng và gửi đơn giải trình công.",
          endpoints: ["POST /api/v1/attendance/me/punch", "POST /api/v1/attendance/adjustments"],
        },
        {
          key: "payroll.self",
          module: "employee",
          module_label: "Cổng tự phục vụ Nhân viên",
          label: "Xem ước tính công cơ bản & phiếu lương cá nhân",
          description: "Chỉ xem phiếu lương đã chốt/đã trả và ước tính công cơ bản của chính mình.",
          endpoints: ["GET /api/v1/payroll/me/accrual", "GET /api/v1/payroll/payslips"],
        },
      ],
      matrix: {
        admin: Array.from(merged.admin),
        manager: Array.from(merged.manager),
        shift_lead: Array.from(merged.shift_lead),
        team_lead: Array.from(merged.team_lead),
        hr: Array.from(merged.hr),
        employee: Array.from(merged.employee),
      },
    };
  },

  // ---- Weekly Cutoff & Plan Publishing (v6.0) ----
  weeklyCutoff: (weekStart: string) =>
    rawRequest<WeeklyCutoff>("GET", `/planning/weekly-cutoff?week_start=${encodeURIComponent(weekStart)}`),

  submitAnnualReview: (planId: string, revision: number, note?: string) =>
    rawRequest<AnnualPlan>("POST", `/planning/annual/${planId}/submit-review`, { body: { revision, note } }),

  publishAnnualPlan: (planId: string, revision: number, note?: string) =>
    rawRequest<AnnualPlan>("POST", `/planning/annual/${planId}/publish`, { body: { revision, note } }),

  submitMonthlyReview: (planId: string, revision: number, note?: string) =>
    rawRequest<MonthlyPlan>("POST", `/planning/monthly/${planId}/submit-review`, { body: { revision, note } }),

  publishMonthlyPlan: (planId: string, revision: number, note?: string) =>
    rawRequest<MonthlyPlan>("POST", `/planning/monthly/${planId}/publish`, { body: { revision, note } }),

  // ---- Attendance & Timesheets (v6.0 Live API) ----
  listTimesheetPeriods: () => rawRequest<TimesheetPeriod[]>("GET", "/attendance/periods"),

  createTimesheetPeriod: (period_month: string, note?: string) =>
    rawRequest<TimesheetPeriod>("POST", "/attendance/periods", { body: { period_month, note } }),

  reconcileTimesheetPeriod: (periodId: string) =>
    rawRequest<TimesheetLine[]>("POST", `/attendance/periods/${periodId}/reconcile`),

  listAttendanceEntries: (periodId: string) =>
    rawRequest<AttendanceEntry[]>("GET", `/attendance/periods/${periodId}/entries`),

  listTimesheetLines: (periodId: string) =>
    rawRequest<TimesheetLine[]>("GET", `/attendance/periods/${periodId}/lines`),

  createAttendanceEvent: (body: {
    employee_id: string;
    event_type: "CHECK_IN" | "CHECK_OUT";
    occurred_at: string;
    source?: string;
    note?: string;
  }) => rawRequest<{ id: string }>("POST", "/attendance/events", { body }),

  attendanceGeofence: () => rawRequest<AttendanceGeofence | null>("GET", "/attendance/geofence"),
  configureAttendanceGeofence: (body: AttendanceGeofenceConfigInput) =>
    rawRequest<AttendanceGeofence>("PUT", "/attendance/geofence", { body }),
  listAttendanceGates: () => rawRequest<AttendanceGate[]>("GET", "/attendance/gates"),
  createAttendanceGate: (body: { gate_code: string; name: string }) =>
    rawRequest<AttendanceGate>("POST", "/attendance/gates", { body }),
  deactivateAttendanceGate: (gateId: string) =>
    rawRequest<AttendanceGate>("DELETE", `/attendance/gates/${gateId}`),
  getAttendanceGateQr: (gateId: string) =>
    rawRequest<GateQrToken>("GET", `/attendance/gates/${gateId}/qr`),
  getGpsConsent: () => rawRequest<GpsConsentStatus>("GET", "/attendance/me/gps-consent"),
  recordGpsConsent: (body: { granted: boolean; policy_version: string; consent_text_snapshot: string }) =>
    rawRequest<GpsConsentStatus>("POST", "/attendance/me/gps-consent", { body }),
  myAttendanceEvents: () => rawRequest<AttendancePunchEvent[]>("GET", "/attendance/events"),
  checkAttendanceLocation: (body: {
    latitude: number;
    longitude: number;
    accuracy_m: number;
    gps_timestamp_ms?: number;
  }) => rawRequest<LocationCheckResult>("POST", "/attendance/me/location-check", { body }),
  attendancePunch: (body: {
    event_type: "CHECK_IN" | "CHECK_OUT";
    latitude: number;
    longitude: number;
    accuracy_m: number;
    idempotency_key?: string;
    qr_token?: string;
    device_id?: string;
    gps_timestamp_ms?: number;
    samples?: GpsSamplePayload[];
  }) => rawRequest<AttendancePunchEvent>("POST", "/attendance/me/punch", { body }),

  confirmAttendanceEntry: (entryId: string, body?: { note?: string; approve_ot?: boolean }) =>
    rawRequest<AttendanceEntry>("POST", `/attendance/entries/${entryId}/confirm`, body ? { body } : undefined),

  listAttendanceAdjustments: (periodId?: string) =>
    rawRequest<AttendanceAdjustment[]>(
      "GET",
      periodId ? `/attendance/adjustments?period_id=${encodeURIComponent(periodId)}` : "/attendance/adjustments",
    ),

  createAttendanceAdjustment: (body: {
    work_date: string;
    requested_check_in?: string;
    requested_check_out?: string;
    explanation_only?: boolean;
    reason: string;
    entry_id?: string;
  }) => rawRequest<AttendanceAdjustment>("POST", "/attendance/adjustments", { body }),

  decideAttendanceAdjustment: (id: string, approved: boolean, note?: string) =>
    rawRequest<AttendanceAdjustment>("POST", `/attendance/adjustments/${id}/decision`, { body: { approved, note } }),

  listTimesheetPeriodHistory: (periodId: string) =>
    rawRequest<TimesheetPeriodHistory[]>("GET", `/attendance/periods/${periodId}/history`),

  getTimesheetPeriodReadiness: (periodId: string) =>
    rawRequest<TimesheetPeriodReadiness>("GET", `/attendance/periods/${periodId}/readiness`),

  submitTimesheetReview: (periodId: string, revision: number, note?: string) =>
    rawRequest<TimesheetPeriod>("POST", `/attendance/periods/${periodId}/review`, { body: { revision, note } }),

  returnTimesheetPeriod: (periodId: string, revision: number, reason: string) =>
    rawRequest<TimesheetPeriod>("POST", `/attendance/periods/${periodId}/return`, { body: { revision, reason } }),

  approveTimesheetPeriod: (periodId: string, revision: number, note?: string) =>
    rawRequest<TimesheetPeriod>("POST", `/attendance/periods/${periodId}/approve`, { body: { revision, note } }),

  lockTimesheetPeriod: (periodId: string, revision: number, note?: string) =>
    rawRequest<TimesheetPeriod>("POST", `/attendance/periods/${periodId}/lock`, { body: { revision, note } }),

  // ---- Payroll & Payslips (v6.0 Live API) ----
  listPayrollPolicies: () => rawRequest<PayrollPolicy[]>("GET", "/payroll/policies"),

  listPayrollPeriods: () => rawRequest<PayrollPeriod[]>("GET", "/payroll/periods"),

  createPayrollPeriod: (body: { period_month: string; timesheet_period_id: string; note?: string }) =>
    rawRequest<PayrollPeriod>("POST", "/payroll/periods", { body }),

  calculatePayrollDraft: (periodId: string, runKind: "REGULAR" | "ADJUSTMENT" = "REGULAR") =>
    rawRequest<PayrollRun>("POST", `/payroll/periods/${periodId}/calculate?run_kind=${runKind}`),

  listPayrollRuns: (periodId: string) =>
    rawRequest<PayrollRun[]>("GET", `/payroll/periods/${periodId}/runs`),

  finalizePayrollRun: (runId: string, revision: number, note?: string) =>
    rawRequest<PayrollRun>("POST", `/payroll/runs/${runId}/finalize`, { body: { revision, note } }),

  markPayrollPaid: (periodId: string, revision: number, payment_reference: string) =>
    rawRequest<PayrollPeriod>("POST", `/payroll/periods/${periodId}/mark-paid`, {
      body: { revision, payment_reference },
    }),

  listPayslips: (runId?: string) =>
    rawRequest<Payslip[]>("GET", runId ? `/payroll/payslips?run_id=${encodeURIComponent(runId)}` : "/payroll/payslips"),
  myAccrual: () => rawRequest<EmployeeAccrual>("GET", "/payroll/me/accrual"),

  // ---- Rule Versions (FR22) ----
  ruleVersions: () => rawRequest<RuleVersion[]>("GET", "/rule-versions"),
  createRuleVersion: (body: RuleVersionInput) => rawRequest<RuleVersion>("POST", "/rule-versions", { body }),

  // ---- HR Employment Terms, Compensation Terms & Initial OT Balance ----
  listEmploymentTerms: (employeeId?: string) =>
    rawRequest<EmploymentTerm[]>(
      "GET",
      employeeId ? `/attendance/employment-terms?employee_id=${encodeURIComponent(employeeId)}` : "/attendance/employment-terms",
    ),
  createEmploymentTerm: (body: EmploymentTermInput) =>
    rawRequest<EmploymentTerm>("POST", "/attendance/employment-terms", { body }),
  listCompensationTerms: (employeeId?: string) =>
    rawRequest<CompensationTerm[]>(
      "GET",
      employeeId ? `/payroll/compensation-terms?employee_id=${encodeURIComponent(employeeId)}` : "/payroll/compensation-terms",
    ),
  createCompensationTerm: (body: CompensationTermInput) =>
    rawRequest<CompensationTerm>("POST", "/payroll/compensation-terms", { body }),
  recordInitialOtBalance: (body: { employee_id: string; calendar_date: string; ot_minutes: number }) =>
    rawRequest<{ message: string }>("POST", "/overtime-balances", { body }),
};

export interface RuleVersionInput {
  min_rest_hours: number;
  max_shifts_week: number;
  max_hours_week: number;
  ot_daily_limit_minutes: number;
  ot_monthly_limit_minutes: number;
  ot_yearly_limit_minutes: number;
  ot_response_ttl_hours: number;
  ot_min_lead_hours: number;
}

export interface RuleVersion extends RuleVersionInput {
  id: string;
  version_no: number;
  effective_from: string;
  is_active: boolean;
  created_at: string;
}

export interface EmploymentTermInput {
  employee_id: string;
  contract_type: "PROBATION" | "FIXED_TERM" | "INDEFINITE" | "PART_TIME";
  effective_from: string;
  effective_to?: string | null;
  standard_daily_minutes: number;
  shift_break_minutes: number;
  max_regular_shift_minutes: number;
  weekly_rest_weekday: number;
  is_paid_break: boolean;
  dependents_count: number;
  tax_residency: "RESIDENT" | "NON_RESIDENT";
  social_insurance_eligible: boolean;
  health_insurance_eligible: boolean;
  unemployment_insurance_eligible: boolean;
  note?: string | null;
}

export interface EmploymentTerm extends EmploymentTermInput {
  id: string;
  created_at: string;
}

export interface CompensationTermInput {
  employee_id: string;
  effective_from: string;
  effective_to?: string | null;
  base_monthly_salary: number | string;
  insurance_salary_base: number | string;
  shift_allowance: number | string;
  meal_allowance: number | string;
  transport_allowance: number | string;
  other_taxable_allowance: number | string;
  other_nontaxable_allowance: number | string;
  currency?: string;
  bank_account_masked?: string | null;
  tax_code_masked?: string | null;
  note?: string | null;
}

export interface CompensationTerm extends CompensationTermInput {
  id: string;
  created_at: string;
}

export interface EmployeeAccrual {
  month: string;
  timesheet_status: string | null;
  standard_minutes: number | null;
  recorded_minutes: number | null;
  paid_leave_minutes: number | null;
  night_minutes: number | null;
  overtime_minutes: number | null;
  unresolved_anomalies: number | null;
  base_accrued_vnd: string | null;
  estimate_note: string;
}

export interface WeeklyCutoff {
  week_start: string;
  employee_cutoff_exclusive: string;
  employee_cutoff_display: string;
  leader_window_start: string;
  leader_window_end: string;
  manager_review_start: string;
  manager_review_end: string;
  publish_target_at: string;
}

export interface TimesheetPeriod {
  id: string;
  period_month: string;
  status: "OPEN" | "REVIEW" | "APPROVED" | "LOCKED";
  revision: number;
  submitted_by: string | null;
  submitted_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  return_reason: string | null;
  locked_by: string | null;
  locked_at: string | null;
  note: string | null;
}

export interface TimesheetPeriodHistory {
  id: string;
  period_id: string;
  action: string;
  from_status: string | null;
  to_status: string;
  actor_user_id: string | null;
  note: string | null;
  created_at: string;
}

export interface TimesheetPeriodBlocker {
  code: string;
  message: string;
  count: number;
}

export interface TimesheetPeriodReadiness {
  period_id: string;
  status: "OPEN" | "REVIEW" | "APPROVED" | "LOCKED";
  reconciled: boolean;
  is_stale: boolean;
  unresolved_anomalies_count: number;
  pending_ot_entries_count: number;
  pending_ot_minutes: number;
  pending_adjustments_count: number;
  unconfirmed_high_risk_count?: number;
  can_approve: boolean;
  can_lock: boolean;
  blockers: TimesheetPeriodBlocker[];
}

export type GeofenceNetworkMode = "OFF" | "SIGNAL" | "STRICT";

export interface AttendanceGeofenceConfigInput {
  name: string;
  latitude: number;
  longitude: number;
  radius_m: number;
  max_accuracy_m: number;
  edge_tolerance_m?: number;
  allowed_cidrs?: string[];
  network_mode?: GeofenceNetworkMode;
  require_gate_qr?: boolean;
  qr_window_seconds?: number;
  boundary?: [number, number][] | null;
}

export interface AttendanceGeofence {
  id: string;
  name: string;
  latitude?: number;
  longitude?: number;
  radius_m?: number;
  max_accuracy_m: number;
  edge_tolerance_m: number;
  allowed_cidrs?: string[];
  network_mode: GeofenceNetworkMode;
  require_gate_qr: boolean;
  qr_window_seconds?: number;
  boundary?: [number, number][] | null;
  is_active: boolean;
}

export interface AttendanceGate {
  id: string;
  geofence_id: string;
  gate_code: string;
  name: string;
  is_active: boolean;
  created_at: string;
}

export interface GateQrToken {
  gate_id: string;
  gate_code: string;
  gate_name: string;
  qr_token: string;
  window_seconds: number;
  expires_at: string;
}

export interface GpsConsentStatus {
  purpose: string;
  is_sensitive_data: boolean;
  granted: boolean;
  status: "NONE" | "GRANTED" | "WITHDRAWN";
  policy_version: string | null;
  recorded_at: string | null;
}

export interface GpsSamplePayload {
  latitude: number;
  longitude: number;
  accuracy_m: number;
  timestamp_ms: number;
  altitude_m?: number | null;
  speed_mps?: number | null;
}

export interface LocationCheckResult {
  status: "INSIDE" | "INSIDE_NEAR_EDGE" | "EDGE_TOLERANCE" | "OUTSIDE" | "LOW_ACCURACY" | "INVALID_ACCURACY";
  allowed: boolean;
  near_boundary: boolean;
  accuracy_m: number;
  max_accuracy_m: number;
  on_factory_network: boolean | null;
  network_mode: GeofenceNetworkMode;
  require_gate_qr: boolean;
  message: string;
}

export interface AttendancePunchEvent {
  id: string;
  event_type: "CHECK_IN" | "CHECK_OUT";
  occurred_at: string;
  source: string;
  risk_score?: number;
  risk_level?: "LOW" | "MEDIUM" | "HIGH";
  fraud_flags?: string[];
  gate_id?: string | null;
}

export interface AttendanceEntry {
  id: string;
  period_id: string;
  employee_id: string;
  work_date: string;
  shift_id: string | null;
  assignment_id: string | null;
  check_in_at: string | null;
  check_out_at: string | null;
  scheduled_start_at: string | null;
  scheduled_end_at: string | null;
  scheduled_minutes: number;
  break_minutes: number;
  actual_worked_minutes: number;
  regular_minutes: number;
  night_minutes: number;
  ot_weekday_minutes: number;
  ot_weekend_minutes: number;
  ot_holiday_minutes: number;
  ot_night_weekday_minutes: number;
  ot_night_weekend_minutes: number;
  ot_night_holiday_minutes: number;
  pending_ot_minutes: number;
  ot_approved: boolean;
  ot_confirmed_by_id: string | null;
  paid_leave_minutes: number;
  unpaid_leave_minutes: number;
  late_minutes: number;
  early_leave_minutes: number;
  anomaly_code: string | null;
  anomaly_resolved: boolean;
  resolution_note: string | null;
  confirmed_by_lead_id: string | null;
  confirmed_by_lead_role?: "TEAM_LEAD" | "SHIFT_LEAD" | null;
  confirmed_by_manager_id: string | null;
  risk_score?: number;
  risk_level?: "LOW" | "MEDIUM" | "HIGH";
  fraud_flags?: string[];
}

export interface TimesheetLine {
  id: string;
  period_id: string;
  employee_id: string;
  standard_minutes: number;
  actual_worked_minutes: number;
  regular_minutes: number;
  paid_leave_minutes: number;
  unpaid_leave_minutes: number;
  night_minutes: number;
  ot_weekday_minutes: number;
  ot_weekend_minutes: number;
  ot_holiday_minutes: number;
  ot_night_weekday_minutes: number;
  ot_night_weekend_minutes: number;
  ot_night_holiday_minutes: number;
  pending_ot_minutes: number;
  late_minutes: number;
  early_leave_minutes: number;
  unresolved_anomalies: number;
}

export interface AttendanceAdjustment {
  id: string;
  entry_id: string | null;
  period_id: string | null;
  employee_id: string;
  work_date: string;
  requested_check_in: string | null;
  requested_check_out: string | null;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  is_post_lock: boolean;
  delta_regular_minutes: number;
  delta_ot_minutes: number;
  applied_period_id: string | null;
  review_note: string | null;
  created_at: string;
}

export interface PayrollPolicy {
  id: string;
  code: string;
  name: string;
  effective_from: string;
  ot_weekday_rate: string;
  ot_weekend_rate: string;
  ot_holiday_rate: string;
  night_premium_rate: string;
  personal_tax_deduction: string;
  dependent_tax_deduction: string;
  insurance_salary_cap: string;
  is_active: boolean;
}

export interface PayrollPeriod {
  id: string;
  period_month: string;
  timesheet_period_id: string;
  policy_id: string;
  status: "DRAFT" | "REVIEW" | "FINALIZED" | "PAID";
  revision: number;
  finalized_at: string | null;
  paid_at: string | null;
  payment_reference: string | null;
}

export interface PayrollRun {
  id: string;
  payroll_period_id: string;
  run_no: number;
  run_kind: "REGULAR" | "ADJUSTMENT";
  status: string;
  total_gross: string;
  total_net: string;
  total_employer_insurance: string;
  created_at: string;
}

export interface PayslipLine {
  id: string;
  line_order: number;
  category: string;
  code: string;
  label: string;
  quantity: string;
  unit: string;
  rate: string;
  amount: string;
  is_taxable: boolean;
  formula_note: string | null;
}

export interface Payslip {
  id: string;
  payroll_run_id: string;
  payroll_period_id: string;
  employee_id: string;
  status: string;
  base_salary_amount: string;
  ot_amount: string;
  night_premium_amount: string;
  allowance_amount: string;
  gross_income: string;
  employee_insurance_total: string;
  employer_insurance_total: string;
  taxable_income: string;
  pit_amount: string;
  net_pay: string;
  lines: PayslipLine[];
}

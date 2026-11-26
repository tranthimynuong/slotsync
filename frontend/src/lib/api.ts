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
  PayrollRow,
  Position,
  PublishResult,
  Qualification,
  Requirement,
  ScheduleVersion,
  ScheduleWeek,
  Shift,
  ShiftTemplate,
  SolverRun,
  Team,
  TimesheetRow,
  ValidateResult,
  WorkPlanInterval,
} from "./types";
import { expireSessions, mockBranch, mockFetch, resetMock } from "./mock/server";
import type { Branch } from "./mock/seed";

export const API_MODE = (process.env.NEXT_PUBLIC_API_MODE ?? "mock") as "mock" | "live";
const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "http://localhost:8000";

const TOKEN_KEY = "slotsync-token";
const FAIL_NEXT_KEY = "slotsync-demo-fail-next";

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

type UnauthListener = (message: string) => void;
const unauthListeners = new Set<UnauthListener>();
export function onUnauthenticated(fn: UnauthListener) {
  unauthListeners.add(fn);
  return () => {
    unauthListeners.delete(fn);
  };
}

export function setSimulateNextError(enabled: boolean) {
  if (typeof window === "undefined") return;
  if (enabled) sessionStorage.setItem(FAIL_NEXT_KEY, "1");
  else sessionStorage.removeItem(FAIL_NEXT_KEY);
}
export function isSimulateNextError(): boolean {
  if (typeof window === "undefined") return false;
  return sessionStorage.getItem(FAIL_NEXT_KEY) === "1";
}

export function makeIdempotencyKey(prefix = "idem"): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function request<T>(
  method: string,
  path: string,
  opts: { body?: unknown; idempotencyKey?: string; skipAuthEvent?: boolean } = {},
): Promise<T> {
  if (typeof window !== "undefined" && sessionStorage.getItem(FAIL_NEXT_KEY) === "1") {
    sessionStorage.removeItem(FAIL_NEXT_KEY);
    await new Promise((r) => setTimeout(r, 350));
    throw new ApiError(503, "SIMULATED_ERROR", "Không thể kết nối máy chủ (lỗi mô phỏng để kiểm thử trạng thái lỗi). Thử lại thao tác.");
  }

  const token = getToken();
  let status: number;
  let data: unknown;

  if (API_MODE === "live") {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
    const res = await fetch(`${API_BASE}/api/v1${path}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    status = res.status;
    data = status === 204 ? null : await res.json().catch(() => null);
  } else {
    const res = await mockFetch(method, path, opts.body, token, opts.idempotencyKey ?? null);
    status = res.status;
    data = res.body;
  }

  if (status >= 400) {
    const errBody = data as ApiErrorBody | null;
    const code = errBody?.error?.code ?? "UNKNOWN_ERROR";
    const message = errBody?.error?.message ?? `Yêu cầu thất bại (HTTP ${status})`;
    const details = errBody?.error?.details ?? {};
    if (status === 401 && !opts.skipAuthEvent && path !== "/auth/login") {
      setToken(null);
      unauthListeners.forEach((fn) => fn(message));
    }
    throw new ApiError(status, code, message, details);
  }
  return data as T;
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

export const api = {
  // Auth
  login: (email: string, password: string) =>
    request<LoginResponse>("POST", "/auth/login", { body: { email, password }, skipAuthEvent: true }),
  me: () => request<Me>("GET", "/auth/me"),
  logout: () => request<{ ok: boolean }>("POST", "/auth/logout", { skipAuthEvent: true }),

  // Dashboard
  dashboard: (weekStart: string) => request<DashboardData>("GET", `/dashboard?week_start=${encodeURIComponent(weekStart)}`),

  // Teams / Positions / Employees
  teams: () => request<{ items: Team[] }>("GET", "/teams"),
  createTeam: (body: Partial<Team>) => request<Team>("POST", "/teams", { body }),
  updateTeam: (id: string, body: Partial<Team>) => request<Team>("PATCH", `/teams/${id}`, { body }),

  positions: () => request<{ items: Position[] }>("GET", "/positions"),
  createPosition: (body: Partial<Position>) => request<Position>("POST", "/positions", { body }),
  updatePosition: (id: string, body: Partial<Position>) => request<Position>("PATCH", `/positions/${id}`, { body }),

  employees: (params: { q?: string; team_id?: string; position_id?: string; active?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.team_id) qs.set("team_id", params.team_id);
    if (params.position_id) qs.set("position_id", params.position_id);
    if (params.active !== undefined && params.active !== "") qs.set("active", params.active);
    const s = qs.toString();
    return request<{ items: Employee[] }>("GET", `/employees${s ? `?${s}` : ""}`);
  },
  employee: (id: string) => request<Employee>("GET", `/employees/${id}`),
  createEmployee: (body: Partial<Employee>) => request<Employee>("POST", "/employees", { body }),
  updateEmployee: (id: string, body: Partial<Employee>) => request<Employee>("PATCH", `/employees/${id}`, { body }),
  putQualifications: (id: string, items: Qualification[]) =>
    request<{ items: Qualification[] }>("PUT", `/employees/${id}/qualifications`, { body: { items } }),
  workPlan: (id: string, weekStart: string) =>
    request<{ week_start: string; items: WorkPlanInterval[] }>("GET", `/employees/${id}/work-plan?week_start=${encodeURIComponent(weekStart)}`),
  putWorkPlan: (id: string, weekStart: string, items: WorkPlanInterval[]) =>
    request<{ week_start: string; items: WorkPlanInterval[] }>("PUT", `/employees/${id}/work-plan`, {
      body: { week_start: weekStart, items },
    }),

  // Shift templates & Shifts
  shiftTemplates: () => request<{ items: ShiftTemplate[] }>("GET", "/shift-templates"),
  createShiftTemplate: (body: Omit<ShiftTemplate, "id">) => request<ShiftTemplate>("POST", "/shift-templates", { body }),
  updateShiftTemplate: (id: string, body: Partial<ShiftTemplate>) => request<ShiftTemplate>("PATCH", `/shift-templates/${id}`, { body }),
  deleteShiftTemplate: (id: string) => request<void>("DELETE", `/shift-templates/${id}`),

  shifts: (weekStart: string) => request<{ items: Shift[] }>("GET", `/shifts?week_start=${encodeURIComponent(weekStart)}`),
  generateShifts: (weekStart: string, templateIds: string[], idempotencyKey = makeIdempotencyKey("gen")) =>
    request<{ week_start: string; created: string[]; reused: string[]; items: Shift[] }>("POST", "/shifts/generate", {
      body: { week_start: weekStart, template_ids: templateIds },
      idempotencyKey,
    }),

  // Schedule weeks & Drafts
  scheduleWeek: (weekStart: string) => request<ScheduleWeek>("GET", `/schedule-weeks/${encodeURIComponent(weekStart)}`),
  scheduleVersions: (weekStart?: string) =>
    request<{ items: (ScheduleVersion & { assignment_count: number })[] }>(
      "GET",
      `/schedule-versions${weekStart ? `?week_start=${encodeURIComponent(weekStart)}` : ""}`,
    ),
  createDraft: (weekStart: string, leaveRequestId?: string | null) =>
    request<Draft>("POST", `/schedule-weeks/${encodeURIComponent(weekStart)}/drafts`, {
      body: leaveRequestId ? { leave_request_id: leaveRequestId } : {},
    }),
  drafts: (weekStart?: string) =>
    request<{ items: DraftSummary[] }>("GET", `/schedule-drafts${weekStart ? `?week_start=${encodeURIComponent(weekStart)}` : ""}`),
  draft: (id: string) => request<Draft>("GET", `/schedule-drafts/${id}`),
  deleteDraft: (id: string) => request<void>("DELETE", `/schedule-drafts/${id}`),
  putRequirements: (id: string, expectedRevision: number, items: Requirement[]) =>
    request<Draft>("PUT", `/schedule-drafts/${id}/requirements`, { body: { expected_revision: expectedRevision, items } }),
  candidates: (id: string, reqId: string, startsAt: string, endsAt: string, exclude: string[] = []) => {
    const qs = new URLSearchParams({ requirement_id: reqId, starts_at: startsAt, ends_at: endsAt });
    if (exclude.length) qs.set("exclude", exclude.join(","));
    return request<{ items: Candidate[] }>("GET", `/schedule-drafts/${id}/candidates?${qs.toString()}`);
  },
  putAssignments: (id: string, expectedRevision: number, items: Assignment[]) =>
    request<Draft>("PUT", `/schedule-drafts/${id}/assignments`, { body: { expected_revision: expectedRevision, items } }),
  optimizeDraft: (id: string, expectedRevision: number) =>
    request<OptimizeResult>("POST", `/schedule-drafts/${id}/optimize`, { body: { expected_revision: expectedRevision } }),
  optimizeMultiDrafts: (leaveRequestId: string | null, drafts: { id: string; expected_revision: number }[]) =>
    request<OptimizeResult>("POST", "/schedule-drafts/optimize", { body: { leave_request_id: leaveRequestId, drafts } }),
  validateDraft: (id: string, expectedRevision: number) =>
    request<ValidateResult & { related?: { draft_id: string; week_start: string; valid: boolean }[] }>(
      "POST",
      `/schedule-drafts/${id}/validate`,
      { body: { expected_revision: expectedRevision } },
    ),
  requestOvertimeConsents: (id: string, assignmentIds: string[]) =>
    request<{ items: OvertimeConsent[]; draft: Draft }>("POST", `/schedule-drafts/${id}/overtime-consents`, {
      body: { assignment_ids: assignmentIds },
    }),

  // Leave requests (Manager)
  leaveRequests: (status?: string) =>
    request<{ items: LeaveRequest[] }>("GET", `/leave-requests${status ? `?status=${encodeURIComponent(status)}` : ""}`),
  leaveRequest: (id: string) => request<LeaveRequest>("GET", `/leave-requests/${id}`),
  decideLeave: (id: string, decision: "approve" | "reject") =>
    request<LeaveRequest>("POST", `/leave-requests/${id}/decision`, { body: { decision } }),

  // Publish
  publish: (
    drafts: { id: string; expected_revision: number }[],
    leaveRequestId?: string | null,
    idempotencyKey = makeIdempotencyKey("pub"),
  ) =>
    request<PublishResult>("POST", "/schedule-publications", {
      body: { drafts, ...(leaveRequestId ? { leave_request_id: leaveRequestId } : {}) },
      idempotencyKey,
    }),

  // Employee self-service
  mySchedule: (weekStart: string) =>
    request<MySchedule & { version_number?: number; published_at?: string }>(
      "GET",
      `/me/schedule?week_start=${encodeURIComponent(weekStart)}`,
    ),
  myUpcoming: () => request<{ items: MySchedule["assignments"] }>("GET", "/me/upcoming"),
  myShifts: (weekStart: string) =>
    request<{ week_start: string; items: (MyShift & { open: boolean })[] }>(
      "GET",
      `/me/shifts?week_start=${encodeURIComponent(weekStart)}`,
    ),
  addPreference: (shiftId: string) => request<{ shift_id: string; preferred: boolean }>("PUT", `/me/shift-preferences/${shiftId}`),
  removePreference: (shiftId: string) => request<void>("DELETE", `/me/shift-preferences/${shiftId}`),
  myLeaves: () => request<{ items: LeaveRequest[] }>("GET", "/me/leave-requests"),
  createMyLeave: (body: { starts_at: string; ends_at: string; reason: string }) =>
    request<LeaveRequest>("POST", "/me/leave-requests", { body }),
  myOvertimeConsents: (status?: string) =>
    request<{ items: OvertimeConsent[] }>(
      "GET",
      `/me/overtime-consents${status ? `?status=${encodeURIComponent(status)}` : ""}`,
    ),
  respondOvertimeConsent: (id: string, decision: "approve" | "reject") =>
    request<OvertimeConsent>("PUT", `/me/overtime-consents/${id}`, { body: { decision } }),

  // Notifications & History
  notifications: () => request<{ items: AppNotification[] }>("GET", "/notifications"),
  markAllNotificationsRead: () => request<{ ok: boolean }>("POST", "/notifications/read-all"),
  solverRuns: () => request<{ items: SolverRun[] }>("GET", "/solver-runs"),
  auditLogs: () => request<{ items: AuditLog[] }>("GET", "/audit-logs"),

  // Admin User Management
  adminSummary: () => request<AdminSummary>("GET", "/admin/summary"),
  adminUsers: (params: { q?: string; role?: string; active?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.role) qs.set("role", params.role);
    if (params.active !== undefined && params.active !== "") qs.set("active", params.active);
    const s = qs.toString();
    return request<{ items: AdminUser[] }>("GET", `/admin/users${s ? `?${s}` : ""}`);
  },
  createAdminUser: (body: { email: string; password: string; role: "admin" | "manager" | "team_lead" | "hr" | "employee"; is_active?: boolean }) =>
    request<AdminUser>("POST", "/admin/users", { body }),
  updateAdminUser: (id: string, body: { role?: "admin" | "manager" | "team_lead" | "hr" | "employee"; is_active?: boolean; password?: string }) =>
    request<AdminUser>("PATCH", `/admin/users/${id}`, { body }),

  // Post-MVP
  timesheets: (weekStart: string) =>
    request<{ items: TimesheetRow[] }>("GET", `/timesheets?week_start=${encodeURIComponent(weekStart)}`),
  payroll: (period: string) =>
    request<{ period: string; items: PayrollRow[] }>("GET", `/payroll?period=${encodeURIComponent(period)}`),
};

export const demo = {
  getBranch: (): Branch => mockBranch(),
  switchBranch: (branch: Branch) => resetMock(branch),
  expireSessions,
  setSimulateNextError,
  isSimulateNextError,
};

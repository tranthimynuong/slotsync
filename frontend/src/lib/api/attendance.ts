"use client";

import { makeIdempotencyKey, rawRequest } from "./http";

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
  /**
   * @deprecated Legacy optional field kept for M4.1 compile bridge in manager/attendance/page.tsx; remove in M4.5.
   */
  unconfirmed_high_risk_count?: number;
  can_approve: boolean;
  can_lock: boolean;
  blockers: TimesheetPeriodBlocker[];
}

export interface AttendanceEvent {
  id: string;
  employee_id: string;
  event_type: "CHECK_IN" | "CHECK_OUT";
  occurred_at: string;
  source: string;
  external_event_id?: string | null;
  device_code?: string | null;
  shift_id?: string | null;
  module_id?: string | null;
  note?: string | null;
  created_at: string;
}

export interface AttendanceEventImportItem {
  emp_code?: string | null;
  employee_id?: string | null;
  event_type: "CHECK_IN" | "CHECK_OUT";
  occurred_at: string;
  device_code?: string | null;
  external_event_id?: string | null;
  note?: string | null;
}

export interface AttendanceEventImportRequest {
  source?: "DEVICE" | "IMPORT_CSV";
  events: AttendanceEventImportItem[];
}

export interface AttendanceEventImportError {
  row_index?: number;
  external_event_id?: string | null;
  emp_code?: string | null;
  message: string;
}

export interface AttendanceEventImportResult {
  imported_count: number;
  skipped_duplicates: number;
  errors: AttendanceEventImportError[];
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
  /**
   * @deprecated Temporary M4.1 bridge for manager/attendance/page.tsx:756; narrow to "TEAM_LEAD" | null in M4.5.
   */
  confirmed_by_lead_role?: "TEAM_LEAD" | "SHIFT_LEAD" | null;
  confirmed_by_manager_id: string | null;
  /**
   * @deprecated Legacy optional fields kept for M4.1 compile bridge in manager/attendance/page.tsx; remove in M4.5.
   */
  risk_score?: number;
  /** @deprecated Legacy optional field for M4.1 compile bridge; remove in M4.5. */
  risk_level?: "LOW" | "MEDIUM" | "HIGH";
  /** @deprecated Legacy optional field for M4.1 compile bridge; remove in M4.5. */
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

export const attendanceApi = {
  listTimesheetPeriods: () => rawRequest<TimesheetPeriod[]>("GET", "/attendance/periods"),

  createTimesheetPeriod: (period_month: string, note?: string) =>
    rawRequest<TimesheetPeriod>("POST", "/attendance/periods", { body: { period_month, note } }),

  reconcileTimesheetPeriod: (periodId: string) =>
    rawRequest<TimesheetLine[]>("POST", `/attendance/periods/${periodId}/reconcile`),

  listAttendanceEntries: (periodId: string) =>
    rawRequest<AttendanceEntry[]>("GET", `/attendance/periods/${periodId}/entries`),

  listTimesheetLines: (periodId: string) =>
    rawRequest<TimesheetLine[]>("GET", `/attendance/periods/${periodId}/lines`),

  listAttendanceEvents: (params?: {
    employee_id?: string;
    month?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.employee_id) qs.set("employee_id", params.employee_id);
    if (params?.month) qs.set("month", params.month);
    if (params?.limit !== undefined) qs.set("limit", String(params.limit));
    if (params?.offset !== undefined) qs.set("offset", String(params.offset));
    const q = qs.toString();
    return rawRequest<AttendanceEvent[]>("GET", `/attendance/events${q ? `?${q}` : ""}`);
  },

  createAttendanceEvent: (body: {
    employee_id: string;
    event_type: "CHECK_IN" | "CHECK_OUT";
    occurred_at: string;
    source?: string;
    external_event_id?: string | null;
    device_code?: string | null;
    note?: string;
  }) => rawRequest<{ id: string }>("POST", "/attendance/events", { body }),

  importAttendanceEvents: (
    payload: AttendanceEventImportRequest | AttendanceEventImportItem[],
    idempotencyKey = makeIdempotencyKey("att-import"),
  ) =>
    rawRequest<AttendanceEventImportResult>("POST", "/attendance/events/import", {
      body: Array.isArray(payload) ? { events: payload } : payload,
      idempotencyKey,
    }),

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

  listEmploymentTerms: (employeeId?: string) =>
    rawRequest<EmploymentTerm[]>(
      "GET",
      employeeId ? `/attendance/employment-terms?employee_id=${encodeURIComponent(employeeId)}` : "/attendance/employment-terms",
    ),

  createEmploymentTerm: (body: EmploymentTermInput) =>
    rawRequest<EmploymentTerm>("POST", "/attendance/employment-terms", { body }),
};

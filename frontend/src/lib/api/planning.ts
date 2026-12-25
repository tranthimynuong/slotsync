"use client";

import { rawRequest } from "./http";
import type { V5Shift } from "./mappers";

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

export const planningApi = {
  annualPlans: () => rawRequest<AnnualPlan[]>("GET", "/planning/annual"),
  createAnnualPlan: (body: {
    plan_year: number;
    module_id?: string | null;
    team_id?: string | null;
    working_weekdays: number[];
  }) => rawRequest<AnnualPlan>("POST", "/planning/annual", { body }),
  annualDays: (id: string, start: string, end: string) =>
    rawRequest<OperatingDay[]>("GET", `/planning/annual/${id}/days?start=${start}&end=${end}`),
  annualStaffingRules: (id: string) =>
    rawRequest<AnnualStaffingRule[]>("GET", `/planning/annual/${id}/staffing-rules`),
  addAnnualRule: (
    id: string,
    body: {
      start_date: string;
      end_date: string;
      kind: string;
      is_working?: boolean;
      rotation_config_id?: string;
      shift_template_id?: string | null;
      note?: string;
    },
  ) => rawRequest<unknown>("POST", `/planning/annual/${id}/rules`, { body }),
  rotations: () =>
    rawRequest<{ id: string; code: string; name: string; cycle_days: number; anchor_date: string }[]>(
      "GET",
      "/planning/rotations",
    ),
  addAnnualStaffingRule: (
    id: string,
    body: {
      start_date: string;
      end_date: string;
      shift_template_id: string;
      position_id: string;
      required_count: number;
    },
  ) => rawRequest<unknown>("POST", `/planning/annual/${id}/staffing-rules`, { body }),
  monthlyPlans: (monthStart?: string) =>
    rawRequest<MonthlyPlan[]>("GET", `/planning/monthly${monthStart ? `?month_start=${monthStart}` : ""}`),
  createMonthlyPlan: (annual_plan_id: string, month_start: string) =>
    rawRequest<MonthlyPlan>("POST", "/planning/monthly", { body: { annual_plan_id, month_start } }),
  rebaseMonthlyPlan: (id: string, revision: number) =>
    rawRequest<MonthlyPlan>("POST", `/planning/monthly/${id}/rebase`, { body: { revision } }),
  monthlyDays: (id: string) => rawRequest<MonthlyDay[]>("GET", `/planning/monthly/${id}/days`),
  patchMonthlyDay: (id: string, dayId: string, revision: number, is_working: boolean, note?: string) =>
    rawRequest<MonthlyDay>("PATCH", `/planning/monthly/${id}/days/${dayId}`, {
      body: { revision, is_working, note },
    }),
  monthlyRequirements: (id: string) =>
    rawRequest<MonthlyRequirement[]>("GET", `/planning/monthly/${id}/requirements`),
  addMonthlyRequirement: (
    id: string,
    body: {
      revision: number;
      work_date: string;
      shift_template_id: string;
      position_id: string;
      required_count: number;
    },
  ) => rawRequest<MonthlyRequirement>("POST", `/planning/monthly/${id}/requirements`, { body }),
  patchMonthlyRequirement: (id: string, itemId: string, revision: number, required_count: number) =>
    rawRequest<MonthlyRequirement>("PATCH", `/planning/monthly/${id}/requirements/${itemId}`, {
      body: { revision, required_count },
    }),
  generateWeekFromMonthly: (annual_plan_id: string, week_start: string) =>
    rawRequest<{ week_start: string; shift_count: number; requirement_count: number }>(
      "POST",
      "/planning/weekly/generate",
      { body: { annual_plan_id, week_start } },
    ),
  modules: () => rawRequest<{ id: string; code: string; name: string }[]>("GET", "/planning/modules"),
  createModule: (code: string, name: string) =>
    rawRequest<{ id: string; code: string; name: string }>("POST", "/planning/modules", { body: { code, name } }),
  overtimeRegistrationOptions: (weekStart: string) => rawRequest<V5Shift[]>("GET", `/shifts?week_start=${weekStart}`),
  overtimeRegistrations: (weekStart?: string) =>
    rawRequest<OvertimeRegistration[]>(
      "GET",
      `/planning/overtime-registrations${weekStart ? `?week_start=${weekStart}` : ""}`,
    ),
  createOvertimeRegistration: (shiftId: string, positionId: string, segmentNo: number) =>
    rawRequest<OvertimeRegistration>("POST", "/planning/overtime-registrations", {
      body: { shift_id: shiftId, position_id: positionId, segment_no: segmentNo },
    }),
  decideOvertimeRegistration: (id: string, approved: boolean, note?: string) =>
    rawRequest<OvertimeRegistration>("POST", `/planning/overtime-registrations/${id}/decision`, {
      body: { approved, note },
    }),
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
};

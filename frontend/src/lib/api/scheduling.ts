"use client";

import type {
  Assignment,
  Candidate,
  Draft,
  DraftSummary,
  OptimizeResult,
  OvertimeConsent,
  PublishResult,
  Requirement,
  ScheduleVersion,
  ScheduleWeek,
  Shift,
  ShiftCode,
  ShiftTemplate,
  ShiftType,
  SolverRun,
  ValidateResult,
} from "../types";
import { ApiError, makeIdempotencyKey, rawRequest } from "./http";
import {
  addMinutesToTime,
  mapAssignment,
  mapScheduleToDraft,
  mapShift,
  resolveShortageRange,
  type ShiftTimeSource,
  type V5Demand,
  type V5Diff,
  type V5OTRequest,
  type V5RuleVersion,
  type V5ScheduleDetail,
  type V5ScheduleSummary,
  type V5Shift,
  type V5ShiftTemplate,
  type V5Shortage,
} from "./mappers";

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

export const schedulingApi = {
  dashboardCounts: async (): Promise<{
    role: string;
    pending_leaves: number;
    pending_consents: number;
    open_incidents: number;
    pending_proposals: number;
    metrics: Record<string, number>;
  }> => {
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
            rule_mode: "SHIFT_8H_3S_8D",
            mode_label: `Chu kỳ 8 ngày (2M-2A-2N-2O) · 3 ca 8h · v${activeRv.version_no}`,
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

  shiftTemplates: async (): Promise<{ items: ShiftTemplate[] }> => {
    const rows = await rawRequest<V5ShiftTemplate[]>("GET", "/shift-templates");
    return {
      items: rows.map((t) => {
        const upper = t.code?.trim().toUpperCase();
        const shiftCode: ShiftCode | undefined =
          upper === "M" || upper === "A" || upper === "N" ? upper : undefined;
        return {
          id: t.id,
          code: t.code,
          shift_code: shiftCode,
          name: t.name,
          shift_type: t.shift_type.toLowerCase() as ShiftType,
          start_time: t.start_time.slice(0, 5),
          end_time: addMinutesToTime(t.start_time, t.duration_minutes),
        };
      }),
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

  generateShifts: async (
    weekStart: string,
    _templateIds: string[],
    idempotencyKey = makeIdempotencyKey("gen"),
  ) => {
    const [rows, templates] = await Promise.all([
      rawRequest<V5Shift[]>("POST", "/shifts/generate-week", {
        body: { week_start: weekStart },
        idempotencyKey,
      }),
      rawRequest<V5ShiftTemplate[]>("GET", "/shift-templates").catch(() => []),
    ]);
    const tplMap = new Map(templates.map((t) => [t.id, t]));
    const items = rows.map((s) => mapShift(s, tplMap));
    return { week_start: weekStart, created: items.map((s) => s.id), reused: [], items };
  },

  scheduleWeek: async (weekStart: string): Promise<ScheduleWeek> => {
    const [schedules, shiftsRes, demands] = await Promise.all([
      rawRequest<V5ScheduleSummary[]>("GET", `/schedules?week_start=${encodeURIComponent(weekStart)}`),
      schedulingApi.shifts(weekStart),
      rawRequest<V5Demand[]>("GET", `/demands?week_start=${encodeURIComponent(weekStart)}`).catch(() => []),
    ]);
    const shiftMap = new Map<string, ShiftTimeSource>(shiftsRes.items.map((s) => [s.id, s]));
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
        published_by: "Quản lý bộ phận",
        leave_request_id: null,
        requirements: demands.map((d) => ({
          id: `${d.shift_id}:${d.position_id}`,
          shift_id: d.shift_id,
          position_id: d.position_id,
          team_id: "",
          required_count: d.required_count,
        })),
        assignments: detail.assignments.map((a) => mapAssignment(a)),
        shortages: (detail.shortages ?? []).map((sh) => {
          const range = resolveShortageRange(sh, shiftMap, detail.week_start);
          return {
            requirement_id: `${sh.shift_id}:${sh.position_id}`,
            shift_id: sh.shift_id,
            position_id: sh.position_id,
            starts_at: range.starts_at,
            ends_at: range.ends_at,
            missing_count: sh.missing_count,
          };
        }),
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
        published_by: "Quản lý bộ phận",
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
    const versions = await rawRequest<V5ScheduleSummary[]>(
      "GET",
      `/schedules?week_start=${encodeURIComponent(weekStart)}`,
    );
    const published = versions.find((v) => v.status === "PUBLISHED");
    const run = await rawRequest<{ target_version_id: string | null; error_message?: string; status: string }>(
      "POST",
      "/optimization-runs",
      {
        body: {
          week_start: weekStart,
          algorithm,
          mode: published ? "REPLAN" : "INITIAL",
          base_version_id: published?.id ?? null,
          leave_request_id: leaveRequestId ?? null,
          execute_sync: true,
        },
      },
    );
    if (!run.target_version_id || run.status !== "SUCCEEDED") {
      throw new ApiError(422, "ERR_OPTIMIZATION", run.error_message || "Không thể tạo bản nháp tối ưu.");
    }
    return schedulingApi.draft(run.target_version_id);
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
    const [demands, otReqs, shifts, diff] = await Promise.all([
      rawRequest<V5Demand[]>("GET", `/demands?week_start=${encodeURIComponent(detail.week_start)}`).catch(() => []),
      rawRequest<V5OTRequest[]>("GET", `/overtime-requests?version_id=${encodeURIComponent(id)}`).catch(() => []),
      rawRequest<V5Shift[]>("GET", `/shifts?week_start=${encodeURIComponent(detail.week_start)}`).catch(() => []),
      detail.parent_version_id
        ? rawRequest<V5Diff>(
            "GET",
            `/schedules/${id}/diff?compare_to=${encodeURIComponent(detail.parent_version_id)}`,
          ).catch(() => null)
        : Promise.resolve(null),
    ]);
    const shiftMap = new Map<string, ShiftTimeSource>(shifts.map((s) => [s.id, s]));
    return mapScheduleToDraft(detail, demands, otReqs, diff, shiftMap);
  },

  submitDraftReview: async (id: string, revision: number): Promise<Draft> => {
    await rawRequest<V5ScheduleSummary>("POST", `/schedules/${id}/review`, { body: { revision } });
    return schedulingApi.draft(id);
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
    return schedulingApi.draft(id);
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
        const fullShift =
          !!shift &&
          Date.parse(item.starts_at) === Date.parse(shift.start_at) &&
          Date.parse(item.ends_at) === Date.parse(shift.end_at);
        const segmentNumbers = fullShift
          ? [1, 2]
          : [shift && Date.parse(item.starts_at) > Date.parse(shift.start_at) ? 2 : 1];
        const usedSlots = [
          ...current.assignments.filter((a) => !deleteIds.includes(a.id)),
          ...upserts,
        ]
          .filter((a) => a.shift_id === shiftId && a.position_id === positionId && segmentNumbers.includes(a.segment_no))
          .map((a) => a.slot_no);
        let slotNo = 1;
        while (usedSlots.includes(slotNo)) slotNo++;
        for (const segNo of segmentNumbers) {
          upserts.push({
            employee_id: item.employee_id,
            shift_id: shiftId,
            position_id: positionId,
            slot_no: slotNo,
            segment_no: segNo,
            is_split: !fullShift,
          });
        }
      }
    }

    await rawRequest("PATCH", `/schedules/${id}/assignments`, {
      body: {
        revision: expectedRevision,
        delete_assignment_ids: deleteIds,
        upserts,
      },
    });
    return schedulingApi.draft(id);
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
    if (!run.target_version_id || run.status !== "SUCCEEDED") {
      throw new ApiError(422, "ERR_OPTIMIZATION", run.error_message || "Không thể tối ưu bản nháp.");
    }
    const draft = await schedulingApi.draft(run.target_version_id);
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
    const [res, schedule] = await Promise.all([
      rawRequest<{
        version_id: string;
        readiness: string;
        is_valid: boolean;
        stale: boolean;
        pending_ot_count: number;
        rejected_or_expired_ot_count: number;
        total_missing_minutes: number;
        violations: { code: string; message: string; details: Record<string, unknown> }[];
        shortages: V5Shortage[];
      }>("POST", `/schedules/${id}/validate`),
      rawRequest<V5ScheduleSummary>("GET", `/schedules/${id}`).catch(() => null),
    ]);
    let shiftMap: Map<string, ShiftTimeSource> | undefined;
    if (res.shortages.length > 0 && schedule?.week_start) {
      const shifts = await rawRequest<V5Shift[]>(
        "GET",
        `/shifts?week_start=${encodeURIComponent(schedule.week_start)}`,
      ).catch(() => []);
      shiftMap = new Map<string, ShiftTimeSource>(shifts.map((s) => [s.id, s]));
    }
    const fallbackDate = schedule?.week_start ?? "";
    return {
      valid: res.readiness === "READY",
      revision: expectedRevision,
      coverage: {
        complete: res.total_missing_minutes === 0,
        shortages: res.shortages.map((sh) => {
          const range = resolveShortageRange(sh, shiftMap, fallbackDate);
          return {
            requirement_id: `${sh.shift_id}:${sh.position_id}`,
            shift_id: sh.shift_id,
            position_id: sh.position_id,
            starts_at: range.starts_at,
            ends_at: range.ends_at,
            missing_count: sh.missing_count,
          };
        }),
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
    const draft = await schedulingApi.draft(id);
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

  publish: async (
    drafts: { id: string; expected_revision: number }[],
    leaveRequestId?: string | null,
    idempotencyKey = makeIdempotencyKey("pub"),
  ): Promise<PublishResult> => {
    const reviewed = await Promise.all(
      drafts.map(async (draft) => {
        const current = await rawRequest<V5ScheduleSummary>("GET", `/schedules/${draft.id}`);
        if (current.revision !== draft.expected_revision) {
          throw new ApiError(409, "ERR_CONFLICT", "Bản nháp đã thay đổi. Hãy tải lại lịch.");
        }
        return current.status === "REVIEW"
          ? current
          : rawRequest<V5ScheduleSummary>("POST", `/schedules/${draft.id}/review`, {
              body: { revision: draft.expected_revision },
            });
      }),
    );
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

  ruleVersions: () => rawRequest<RuleVersion[]>("GET", "/rule-versions"),
  createRuleVersion: (body: RuleVersionInput) => rawRequest<RuleVersion>("POST", "/rule-versions", { body }),
};

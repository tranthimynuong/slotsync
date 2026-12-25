"use client";

import { addDays, weekStartOf, ymdOf } from "../time";
import type {
  AppNotification,
  LeaveRequest,
  MySchedule,
  MyShift,
  OvertimeConsent,
  Position,
  Shift,
  ShiftSwap,
  SwapPeerCandidate,
} from "../types";
import { hrApi } from "./hr";
import { ApiError, rawRequest } from "./http";
import {
  inferShiftCode,
  inferShiftType,
  mapAssignment,
  type V5Assignment,
  type V5Leave,
  type V5Notification,
  type V5OTRequest,
} from "./mappers";
import type { WeeklyCutoff } from "./planning";
import { schedulingApi } from "./scheduling";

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

export const requestsApi = {
  transferProposals: () => rawRequest<TransferProposal[]>("GET", "/transfer-proposals"),
  createTransferProposal: (body: {
    employee_id: string;
    target_shift_id: string;
    source_shift_id?: string | null;
    position_id: string;
    segment_no?: number | null;
    reason?: string;
  }) => rawRequest<TransferProposal>("POST", "/transfer-proposals", { body }),
  decideTransferProposal: (id: string, approved: boolean, note?: string) =>
    rawRequest<TransferProposal>("PATCH", `/transfer-proposals/${id}`, {
      body: { decision: approved ? "APPROVED" : "REJECTED", review_note: note },
    }),

  shiftSwaps: (statusFilter?: string) =>
    rawRequest<ShiftSwap[]>(
      "GET",
      statusFilter ? `/shift-swaps?status=${encodeURIComponent(statusFilter)}` : "/shift-swaps",
    ),
  swapEligiblePeers: (assignmentId: string) =>
    rawRequest<SwapPeerCandidate[]>(
      "GET",
      `/shift-swaps/eligible-peers?assignment_id=${encodeURIComponent(assignmentId)}`,
    ),
  createShiftSwap: (body: {
    requester_assignment_id: string;
    mode: "DIRECT" | "OPEN";
    target_employee_id?: string | null;
    reason?: string;
  }) => rawRequest<ShiftSwap>("POST", "/shift-swaps", { body }),
  previewShiftSwap: (id: string) =>
    rawRequest<{
      swap_id: string;
      eligible: boolean;
      target_overtime_minutes: number;
      violations: { code: string; message: string }[];
    }>("GET", `/shift-swaps/${id}/preview`),
  respondShiftSwap: (id: string, accept: boolean, accepted_overtime_minutes?: number, note?: string) =>
    rawRequest<ShiftSwap>("POST", `/shift-swaps/${id}/respond`, {
      body: { accept, accepted_overtime_minutes, note },
    }),
  cancelShiftSwap: (id: string) => rawRequest<ShiftSwap>("POST", `/shift-swaps/${id}/cancel`),
  decideShiftSwap: (id: string, approved: boolean, review_note?: string) =>
    rawRequest<ShiftSwap>("POST", `/shift-swaps/${id}/decision`, {
      body: { approved, review_note },
    }),

  leaveRequests: async (status?: string): Promise<{ items: LeaveRequest[] }> => {
    const st = status ? status.toUpperCase() : "";
    const rows = await rawRequest<V5Leave[]>(
      "GET",
      `/leave-requests${st ? `?status=${encodeURIComponent(st)}` : ""}`,
    );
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
    const { items } = await requestsApi.leaveRequests();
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

  myLeaves: async () => requestsApi.leaveRequests(),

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

  mySchedule: async (weekStart: string): Promise<MySchedule & { version_number?: number; published_at?: string }> => {
    const [asgns, shiftsRes, posRes] = await Promise.all([
      rawRequest<V5Assignment[]>("GET", `/me/schedule?week_start=${encodeURIComponent(weekStart)}`),
      schedulingApi.shifts(weekStart).catch(() => ({ items: [] as Shift[] })),
      hrApi.positions().catch(() => ({ items: [] as Position[] })),
    ]);
    const shiftMap = new Map(shiftsRes.items.map((s) => [s.id, s]));
    const posMap = new Map(posRes.items.map((p) => [p.id, p]));
    return {
      week_start: weekStart,
      version_id: asgns[0]?.version_id ?? null,
      assignments: asgns.map((a) => {
        const shiftCode = inferShiftCode(a.start_at);
        const dayKey = ymdOf(a.start_at) || a.start_at.slice(0, 10);
        return {
          assignment: mapAssignment(a),
          module_name: a.module_name,
          shift: shiftMap.get(a.shift_id) ?? {
            id: a.shift_id,
            code: `${shiftCode}-${dayKey}`,
            shift_type: inferShiftType(a.start_at),
            shift_code: shiftCode,
            starts_at: a.start_at,
            ends_at: a.end_at,
          },
          position: posMap.get(a.position_id) ?? {
            id: a.position_id,
            code: "POSITION",
            name: "Vị trí",
            required_certs: [],
          },
        };
      }),
    };
  },

  myUpcoming: async () => {
    const baseWeek = weekStartOf(new Date());
    const weeks = [0, 7, 14].map((offset) => addDays(baseWeek, offset));
    const results = await Promise.all(weeks.map((week) => requestsApi.mySchedule(week)));
    return {
      items: results
        .flatMap((r) => r.assignments)
        .filter((item) => Date.parse(item.assignment.ends_at) > Date.now())
        .sort((a, b) => Date.parse(a.assignment.starts_at) - Date.parse(b.assignment.starts_at))
        .slice(0, 8),
    };
  },

  myShifts: async (weekStart: string): Promise<{ week_start: string; items: (MyShift & { open: boolean })[] }> => {
    const [shiftsRes, prefs, cutoff] = await Promise.all([
      schedulingApi.shifts(weekStart),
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
};

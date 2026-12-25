"use client";

import type { Employee, Position, Qualification, Team, WorkPlanInterval } from "../types";
import { ApiError, rawRequest } from "./http";
import {
  CYCLE_ANCHOR,
  mapEmployee,
  type V5Capability,
  type V5Employee,
  type V5Position,
  type V5Team,
} from "./mappers";

export const hrApi = {
  teams: async (): Promise<{ items: Team[] }> => {
    const rows = await rawRequest<V5Team[]>("GET", "/teams");
    return {
      items: rows.map((t) => ({
        id: t.id,
        code: t.code,
        name: t.name,
        cycle_start: CYCLE_ANCHOR,
        first_phase: t.code === "TEAM_A" || t.code === "TEAM_B" ? "day" : "night",
        work_days: [1, 2, 3, 4, 5, 6, 7],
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
      items: rows.map((e) => mapEmployee(e)),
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

    let items: Employee[] = rows.map((e) =>
      mapEmployee(
        e,
        e.capabilities.map((c) => {
          const cap = capMap.get(c.capability_id);
          return {
            position_id: cap?.code === "MAINT_TECH" ? maintPos : opPos,
            cert_name: cap?.name ?? c.capability_id,
            valid_from: c.valid_from,
            valid_to: c.valid_to,
          };
        }),
      ),
    );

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
    const { items } = await hrApi.employees();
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
    return mapEmployee(created);
  },

  updateEmployee: async (id: string, body: Partial<Employee>): Promise<Employee> => {
    const updated = await rawRequest<V5Employee>("PATCH", `/employees/${id}`, {
      body: {
        full_name: body.name,
        team_id: body.team_id,
        status: body.active === undefined ? undefined : body.active ? "ACTIVE" : "INACTIVE",
      },
    });
    return mapEmployee(updated);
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

  recordInitialOtBalance: (body: { employee_id: string; calendar_date: string; ot_minutes: number }) =>
    rawRequest<{ message: string }>("POST", "/overtime-balances", { body }),
};

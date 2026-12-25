"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, type AnnualPlan } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import type { Draft, Employee, LeaveRequest, Position, ScheduleWeek, Shift, Team } from "@/lib/types";
import { addDays, type ShiftKindCode, weekDays, weekStartOf, ymdOf } from "@/lib/time";
import { requirementHasTeam, resolveShiftKind } from "../_components/shiftHelpers";

export type ScheduleSourceMode = "published" | "draft";
export type ScheduleViewMode = "people" | "positions" | "grid";

export interface UseWeeklyScheduleOptions {
  weekFromUrl?: string | null;
  shiftFromUrl?: string | null;
  draftFromUrl?: string | null;
  onWeekUrlChange?: (weekStart: string) => void;
}

export function useWeeklySchedule(options: UseWeeklyScheduleOptions = {}) {
  const { weekFromUrl, shiftFromUrl, draftFromUrl, onWeekUrlChange } = options;
  const router = useRouter();
  const { user, toast } = useAuth();
  const canReadAnnual = hasPermission(user, "planning.annual.read");

  const [weekStart, setWeekStartState] = useState(
    () => weekFromUrl || addDays(weekStartOf(new Date()), 7),
  );
  const [annualPlans, setAnnualPlans] = useState<AnnualPlan[]>([]);
  const [moduleNames, setModuleNames] = useState<Map<string, string>>(new Map());
  const [annualId, setAnnualId] = useState("");
  const [mode, setMode] = useState<ScheduleSourceMode>(() => (draftFromUrl ? "draft" : "published"));
  const [selectedDraftId, setSelectedDraftId] = useState<string>(() => draftFromUrl || "");

  const [weekData, setWeekData] = useState<ScheduleWeek | null>(null);
  const [activeDraft, setActiveDraft] = useState<Draft | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);

  const [teamFilter, setTeamFilter] = useState("");
  const [moduleFilter] = useState("");
  const [posFilter, setPosFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState<"" | ShiftKindCode>("");
  const [viewMode, setViewModeState] = useState<ScheduleViewMode>(() =>
    user?.role === "manager" ? "grid" : "people",
  );
  const [searchQuery, setSearchQuery] = useState("");

  const [openShiftId, setOpenShiftId] = useState<string | null>(() => shiftFromUrl ?? null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const mountedRef = useRef(true);
  const selectedDraftIdRef = useRef(selectedDraftId);
  selectedDraftIdRef.current = selectedDraftId;
  const userPickedViewModeRef = useRef(false);
  const lastWeekFromUrlRef = useRef(weekFromUrl);
  const lastShiftFromUrlRef = useRef(shiftFromUrl);
  const lastDraftFromUrlRef = useRef(draftFromUrl);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const setViewMode = useCallback((next: ScheduleViewMode) => {
    userPickedViewModeRef.current = true;
    setViewModeState(next);
  }, []);

  useEffect(() => {
    if (!userPickedViewModeRef.current && user?.role === "manager") {
      setViewModeState("grid");
    }
  }, [user?.role]);

  useEffect(() => {
    if (weekFromUrl !== lastWeekFromUrlRef.current) {
      lastWeekFromUrlRef.current = weekFromUrl;
      if (weekFromUrl) {
        setWeekStartState(weekFromUrl);
      }
    }
  }, [weekFromUrl]);

  useEffect(() => {
    if (shiftFromUrl !== lastShiftFromUrlRef.current) {
      lastShiftFromUrlRef.current = shiftFromUrl;
      if (shiftFromUrl) {
        setOpenShiftId(shiftFromUrl);
      }
    }
  }, [shiftFromUrl]);

  useEffect(() => {
    if (draftFromUrl !== lastDraftFromUrlRef.current) {
      lastDraftFromUrlRef.current = draftFromUrl;
      if (draftFromUrl) {
        setMode("draft");
        selectedDraftIdRef.current = draftFromUrl;
        setSelectedDraftId(draftFromUrl);
      }
    }
  }, [draftFromUrl]);

  const setWeekStart = useCallback(
    (nextWeek: string) => {
      setWeekStartState(nextWeek);
      onWeekUrlChange?.(nextWeek);
    },
    [onWeekUrlChange],
  );

  const reload = useCallback(() => {
    setReloadTick((t) => t + 1);
  }, []);

  // Effect A1: Core catalogs (mount + reload)
  useEffect(() => {
    let alive = true;
    const loadCoreCatalogs = async () => {
      try {
        const [tm, ps, em] = await Promise.all([
          api.teams(),
          api.positions(),
          api.employees(),
        ]);
        if (!alive) return;
        setTeams(tm.items);
        setPositions(ps.items);
        setEmployees(em.items);
      } catch (e) {
        if (!alive) return;
        setError((e as Error).message);
      }
    };
    void loadCoreCatalogs();
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  // Effect A2: Annual plans & modules (only when user has planning.annual.read)
  useEffect(() => {
    if (!canReadAnnual) {
      setAnnualPlans([]);
      setModuleNames(new Map());
      return;
    }
    let alive = true;
    const loadAnnualCatalogs = async () => {
      try {
        const [plans, modules] = await Promise.all([
          api.annualPlans(),
          api.modules(),
        ]);
        if (!alive) return;
        setAnnualPlans(plans);
        setModuleNames(new Map(modules.map((item) => [item.id, item.name])));
      } catch (e) {
        if (!alive) return;
        setError((e as Error).message);
      }
    };
    void loadAnnualCatalogs();
    return () => {
      alive = false;
    };
  }, [canReadAnnual, reloadTick]);

  // Keep annualId aligned with selected week's year without re-fetching catalogs
  useEffect(() => {
    const year = Number(weekStart.slice(0, 4));
    const yearPlans = annualPlans.filter((plan) => plan.plan_year === year);
    if (yearPlans.length === 0) {
      setAnnualId("");
      return;
    }
    setAnnualId((prev) => (yearPlans.some((p) => p.id === prev) ? prev : yearPlans[0].id));
  }, [annualPlans, weekStart]);

  // Effect B: Week data ([weekStart, reloadTick]) — never depends on selectedDraftId
  useEffect(() => {
    let alive = true;
    const loadWeek = async () => {
      setLoading(true);
      setError(null);
      try {
        const [wk, lv] = await Promise.all([
          api.scheduleWeek(weekStart),
          api.leaveRequests(),
        ]);
        if (!alive) return;
        setWeekData(wk);
        setLeaves(lv.items);
        if (wk.drafts.length > 0) {
          const cur = selectedDraftIdRef.current;
          const nextDraftId = wk.drafts.some((d) => d.id === cur) ? cur : wk.drafts[0].id;
          selectedDraftIdRef.current = nextDraftId;
          setSelectedDraftId(nextDraftId);
        } else {
          selectedDraftIdRef.current = "";
          setSelectedDraftId("");
          setActiveDraft(null);
        }
      } catch (e) {
        if (!alive) return;
        setError((e as Error).message);
      } finally {
        if (alive) setLoading(false);
      }
    };
    void loadWeek();
    return () => {
      alive = false;
    };
  }, [weekStart, reloadTick]);

  // Effect C: Draft detail ([selectedDraftId, reloadTick])
  useEffect(() => {
    if (!selectedDraftId) {
      setActiveDraft(null);
      return;
    }
    let alive = true;
    const loadDraftDetail = async () => {
      try {
        const detail = await api.draft(selectedDraftId);
        if (!alive) return;
        setActiveDraft(detail);
      } catch (e) {
        if (!alive) return;
        const msg = e instanceof ApiError ? e.message : (e as Error).message;
        setActiveDraft(null);
        toast(msg, "error");
      }
    };
    void loadDraftDetail();
    return () => {
      alive = false;
    };
  }, [selectedDraftId, reloadTick, toast]);

  const selectDraft = useCallback((id: string) => {
    selectedDraftIdRef.current = id;
    setSelectedDraftId(id);
  }, []);

  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const posMap = useMemo(() => new Map(positions.map((p) => [p.id, p])), [positions]);
  const teamMap = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);

  const source = mode === "published" ? weekData?.current_version : activeDraft;
  const days = useMemo(() => weekDays(weekStart), [weekStart]);

  const shiftMap = useMemo(() => new Map((weekData?.shifts ?? []).map((s) => [s.id, s])), [weekData]);
  const reqMap = useMemo(() => new Map((source?.requirements ?? []).map((r) => [r.id, r])), [source]);

  const shiftsByDay = useMemo(() => {
    const map = new Map<string, Shift[]>();
    days.forEach((d) => map.set(d, []));
    const allAsgs = source?.assignments ?? [];
    for (const s of weekData?.shifts ?? []) {
      if (moduleFilter && s.module_id !== moduleFilter) continue;
      if (typeFilter && resolveShiftKind(s).code !== typeFilter) continue;
      const reqs = (source?.requirements ?? []).filter((r) => r.shift_id === s.id);
      if (teamFilter && !reqs.some((r) => requirementHasTeam(r, allAsgs, empMap, teamFilter))) continue;
      if (posFilter && !reqs.some((r) => r.position_id === posFilter)) continue;
      const d = ymdOf(s.starts_at);
      if (map.has(d)) map.get(d)!.push(s);
    }
    return map;
  }, [days, weekData, source, typeFilter, teamFilter, moduleFilter, posFilter, empMap]);

  const openShift = useMemo(
    () => weekData?.shifts.find((s) => s.id === openShiftId) ?? null,
    [weekData, openShiftId],
  );

  const dailyCoverage = useMemo(() => {
    const allAsgs = source?.assignments ?? [];
    return days.map((day) => {
      const dayShifts = (weekData?.shifts ?? []).filter((s) => {
        if (ymdOf(s.starts_at) !== day) return false;
        if (moduleFilter && s.module_id !== moduleFilter) return false;
        if (typeFilter && resolveShiftKind(s).code !== typeFilter) return false;
        return true;
      });
      const shiftIds = new Set(dayShifts.map((s) => s.id));
      const reqs = (source?.requirements ?? []).filter(
        (r) =>
          shiftIds.has(r.shift_id) &&
          (!teamFilter || requirementHasTeam(r, allAsgs, empMap, teamFilter)) &&
          (!posFilter || r.position_id === posFilter),
      );
      const reqIds = new Set(reqs.map((r) => r.id));
      const required = reqs.reduce((sum, r) => sum + r.required_count, 0);
      const assigned = allAsgs.filter((a) => reqIds.has(a.requirement_id)).length;
      const missing = (source?.shortages ?? [])
        .filter((s) => shiftIds.has(s.shift_id) && (!posFilter || s.position_id === posFilter))
        .reduce((sum, s) => sum + s.missing_count, 0);
      return { day, required, assigned, missing };
    });
  }, [days, weekData, source, moduleFilter, typeFilter, teamFilter, posFilter, empMap]);

  const totalWeekRequired = dailyCoverage.reduce((s, d) => s + d.required, 0);
  const totalWeekMissing = dailyCoverage.reduce((s, d) => s + d.missing, 0);
  const weekCoveragePct = totalWeekRequired
    ? Math.round((100 * (totalWeekRequired - totalWeekMissing)) / totalWeekRequired)
    : 100;

  const peopleRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = employees.filter((e) => {
      if (!e.active) return false;
      if (teamFilter && e.team_id !== teamFilter) return false;
      if (q && !e.name.toLowerCase().includes(q) && !e.code.toLowerCase().includes(q)) return false;
      return true;
    });

    return list.map((emp) => {
      const empAssignments = (source?.assignments ?? []).filter((a) => {
        if (a.employee_id !== emp.id) return false;
        const req = reqMap.get(a.requirement_id);
        const sh = req ? shiftMap.get(req.shift_id) : undefined;
        if (!sh) return false;
        if (moduleFilter && sh.module_id !== moduleFilter) return false;
        if (typeFilter && resolveShiftKind(sh).code !== typeFilter) return false;
        if (posFilter && req?.position_id !== posFilter) return false;
        return true;
      });

      const totalMinutes = empAssignments.reduce((sum, a) => {
        return sum + Math.max(0, (Date.parse(a.ends_at) - Date.parse(a.starts_at)) / 60000);
      }, 0);

      const byDay = new Map<
        string,
        Array<{ id: string; shift: Shift; positionName: string; start: string; end: string; overtime: number }>
      >();
      days.forEach((d) => byDay.set(d, []));

      for (const a of empAssignments) {
        const req = reqMap.get(a.requirement_id);
        const sh = req ? shiftMap.get(req.shift_id) : undefined;
        if (!sh) continue;
        const d = ymdOf(sh.starts_at);
        if (!byDay.has(d)) continue;
        const posName = req ? posMap.get(req.position_id)?.name ?? "Vị trí" : "Vị trí";
        byDay.get(d)!.push({
          id: a.id,
          shift: sh,
          positionName: posName,
          start: a.starts_at,
          end: a.ends_at,
          overtime: a.overtime_minutes ?? 0,
        });
      }

      return {
        employee: emp,
        teamName: teamMap.get(emp.team_id)?.name ?? "Tổ",
        totalHours: Math.round((totalMinutes / 60) * 10) / 10,
        assignmentCount: empAssignments.length,
        byDay,
      };
    });
  }, [employees, teamFilter, searchQuery, source, reqMap, shiftMap, moduleFilter, typeFilter, posFilter, days, posMap, teamMap]);

  const positionRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const allAsgs = source?.assignments ?? [];
    return positions
      .filter((p) => (!posFilter || p.id === posFilter) && (!q || p.name.toLowerCase().includes(q)))
      .map((pos) => {
        const byDay = new Map<
          string,
          Array<{ shift: Shift; assigned: number; required: number; missing: number }>
        >();
        days.forEach((d) => byDay.set(d, []));
        let totalReq = 0;
        let totalAsg = 0;

        for (const day of days) {
          const dayShifts = shiftsByDay.get(day) ?? [];
          for (const sh of dayShifts) {
            const reqs = (source?.requirements ?? []).filter(
              (r) =>
                r.shift_id === sh.id &&
                r.position_id === pos.id &&
                (!teamFilter || requirementHasTeam(r, allAsgs, empMap, teamFilter)),
            );
            const required = reqs.reduce((s, r) => s + r.required_count, 0);
            if (required === 0) continue;
            const reqIds = new Set(reqs.map((r) => r.id));
            const assigned = allAsgs.filter((a) => reqIds.has(a.requirement_id)).length;
            const missing = (source?.shortages ?? [])
              .filter((s) => s.shift_id === sh.id && s.position_id === pos.id)
              .reduce((s, x) => s + x.missing_count, 0);
            totalReq += required;
            totalAsg += assigned;
            byDay.get(day)!.push({ shift: sh, assigned, required, missing });
          }
        }
        return { position: pos, totalReq, totalAsg, byDay };
      })
      .filter((row) => row.totalReq > 0);
  }, [positions, posFilter, searchQuery, days, shiftsByDay, source, teamFilter, empMap]);

  const yearAnnualPlans = useMemo(() => {
    const year = Number(weekStart.slice(0, 4));
    return annualPlans.filter((plan) => plan.plan_year === year);
  }, [annualPlans, weekStart]);

  const shiftLeaves = useCallback(
    (shift: Shift) =>
      leaves.filter((l) => {
        if (l.status === "rejected") return false;
        const overlapsShift =
          Date.parse(l.starts_at) < Date.parse(shift.ends_at) &&
          Date.parse(shift.starts_at) < Date.parse(l.ends_at);
        if (!overlapsShift) return false;
        const assignedIds = new Set(
          (source?.assignments ?? [])
            .filter((a) =>
              (source?.requirements ?? []).some((r) => r.id === a.requirement_id && r.shift_id === shift.id),
            )
            .map((a) => a.employee_id),
        );
        return assignedIds.has(l.employee_id) || l.affected.some((af) => af.shift_id === shift.id);
      }),
    [leaves, source],
  );

  const handleGenerateDefault = useCallback(async () => {
    if (!annualId || busy) return;
    setBusy(true);
    try {
      const res = await api.generateWeekFromMonthly(annualId, weekStart);
      if (!mountedRef.current) return;
      toast(`Đã tạo ${res.shift_count} ca và ${res.requirement_count} nhu cầu từ kế hoạch tháng.`, "success");
      reload();
    } catch (e) {
      if (!mountedRef.current) return;
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [annualId, busy, weekStart, toast, reload]);

  const handleCreateDraft = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const d = await api.createDraft(weekStart);
      if (!mountedRef.current) return;
      toast(`Đã tạo bản nháp ${d.id}`, "success");
      router.push(`/manager/drafts/${d.id}`);
    } catch (e) {
      if (!mountedRef.current) return;
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [busy, weekStart, toast, router]);

  return {
    user,
    weekStart,
    setWeekStart,
    yearAnnualPlans,
    moduleNames,
    annualId,
    setAnnualId,
    mode,
    setMode,
    selectedDraftId,
    selectDraft,
    weekData,
    activeDraft,
    teams,
    positions,
    loading,
    error,
    busy,
    openShiftId,
    setOpenShiftId,
    teamFilter,
    setTeamFilter,
    posFilter,
    setPosFilter,
    typeFilter,
    setTypeFilter,
    viewMode,
    setViewMode,
    searchQuery,
    setSearchQuery,
    empMap,
    posMap,
    teamMap,
    source,
    days,
    shiftsByDay,
    dailyCoverage,
    totalWeekRequired,
    totalWeekMissing,
    weekCoveragePct,
    peopleRows,
    positionRows,
    openShift,
    reload,
    shiftLeaves,
    handleGenerateDefault,
    handleCreateDraft,
  };
}

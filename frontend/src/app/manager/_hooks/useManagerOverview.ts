"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { addDays, weekDays, weekStartOf, ymdOf } from "@/lib/time";
import type { Employee, Position, ScheduleWeek, Shift, Team } from "@/lib/types";
import type { Zone } from "../FactoryMap";
import {
  formatActiveShiftLabel,
  isEmployeeQualifiedForPosition,
  isoWeek1Monday,
  isoWeekInfo,
  isoWeeksInYear,
  shiftSlotKind,
  type HeatmapCell,
  type IndexedTeam,
  type OverviewCounts,
  type YearWeekOption,
} from "../_components/overviewUtils";

interface AliveToken {
  alive: boolean;
}

export function useManagerOverview() {
  const [weekStart, setWeekStart] = useState(() => weekStartOf(new Date()));
  const [counts, setCounts] = useState<OverviewCounts | null>(null);
  const [week, setWeek] = useState<ScheduleWeek | null>(null);
  const [positions, setPositions] = useState<Position[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [shiftId, setShiftId] = useState("");
  const [selected, setSelected] = useState("");
  const [segment, setSegment] = useState(0);
  const [countsLoading, setCountsLoading] = useState(true);
  const [scheduleLoading, setScheduleLoading] = useState(true);
  const [countsError, setCountsError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const countsSeqRef = useRef(0);
  const catalogSeqRef = useRef(0);
  const scheduleSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadCounts = useCallback(async (token?: AliveToken) => {
    const seq = ++countsSeqRef.current;
    setCountsLoading(true);
    setCountsError(null);
    try {
      const dash = await api.dashboardCounts();
      if (!mountedRef.current || (token && !token.alive) || seq !== countsSeqRef.current) return;
      setCounts({
        pending_leaves: dash.pending_leaves,
        pending_consents: dash.pending_consents,
        open_incidents: dash.open_incidents,
        pending_proposals: dash.pending_proposals,
      });
    } catch (e) {
      if (!mountedRef.current || (token && !token.alive) || seq !== countsSeqRef.current) return;
      setCountsError((e as Error).message);
    } finally {
      if (!mountedRef.current || (token && !token.alive) || seq !== countsSeqRef.current) return;
      setCountsLoading(false);
    }
  }, []);

  const loadCatalog = useCallback(async (token?: AliveToken) => {
    const seq = ++catalogSeqRef.current;
    setCatalogError(null);
    try {
      const [p, e, t] = await Promise.all([api.positions(), api.employees(), api.teams()]);
      if (!mountedRef.current || (token && !token.alive) || seq !== catalogSeqRef.current) return;
      setPositions(p.items);
      setEmployees(e.items);
      const sortedTeams = [...t.items].sort((a, b) => a.code.localeCompare(b.code));
      setTeams(sortedTeams);
      setSelected((old) => (p.items.some((v) => v.id === old) ? old : p.items[0]?.id ?? ""));
    } catch (e) {
      if (!mountedRef.current || (token && !token.alive) || seq !== catalogSeqRef.current) return;
      setCatalogError((e as Error).message);
    }
  }, []);

  const loadSchedule = useCallback(async (targetWeek: string, token?: AliveToken) => {
    const seq = ++scheduleSeqRef.current;
    setScheduleLoading(true);
    setScheduleError(null);
    try {
      const w = await api.scheduleWeek(targetWeek);
      if (!mountedRef.current || (token && !token.alive) || seq !== scheduleSeqRef.current) return;
      setWeek(w);
      setShiftId((prev) => {
        if (prev && w.shifts.some((s) => s.id === prev)) return prev;
        return (
          w.shifts.find((s) => Date.parse(s.starts_at) <= Date.now() && Date.parse(s.ends_at) > Date.now())?.id ??
          w.shifts[0]?.id ??
          ""
        );
      });
    } catch (e) {
      if (!mountedRef.current || (token && !token.alive) || seq !== scheduleSeqRef.current) return;
      setScheduleError((e as Error).message);
    } finally {
      if (!mountedRef.current || (token && !token.alive) || seq !== scheduleSeqRef.current) return;
      setScheduleLoading(false);
    }
  }, []);

  useEffect(() => {
    const token: AliveToken = { alive: true };
    void loadCounts(token);
    void loadCatalog(token);
    return () => {
      token.alive = false;
      countsSeqRef.current += 1;
      catalogSeqRef.current += 1;
    };
  }, [loadCounts, loadCatalog]);

  useEffect(() => {
    const token: AliveToken = { alive: true };
    void loadSchedule(weekStart, token);
    return () => {
      token.alive = false;
      scheduleSeqRef.current += 1;
    };
  }, [loadSchedule, weekStart]);

  const refreshAll = useCallback(() => {
    void loadCounts();
    void loadSchedule(weekStart);
    if (catalogError || positions.length === 0 || teams.length === 0) {
      void loadCatalog();
    }
  }, [catalogError, loadCatalog, loadCounts, loadSchedule, positions.length, teams.length, weekStart]);

  const error = countsError ?? catalogError ?? scheduleError;

  const { fy: fyYear, ww: currentWw } = useMemo(() => isoWeekInfo(weekStart), [weekStart]);
  const wwLabel = `WW${String(currentWw).padStart(2, "0")}`;
  const yearWeeks = useMemo<YearWeekOption[]>(() => {
    const ww1 = isoWeek1Monday(fyYear);
    const totalWeeks = isoWeeksInYear(fyYear);
    return Array.from({ length: totalWeeks }, (_, i) => ({
      ww: i + 1,
      label: String(i + 1).padStart(2, "0"),
      start: addDays(ww1, i * 7),
    }));
  }, [fyYear]);

  const selectYearWeek = useCallback((targetYear: number, ww: number) => {
    const ww1 = isoWeek1Monday(targetYear);
    const clampedWw = Math.min(Math.max(1, ww), isoWeeksInYear(targetYear));
    setWeekStart(addDays(ww1, (clampedWw - 1) * 7));
  }, []);

  const hasPublishedWeek = Boolean(week?.current_version);
  const shift: Shift | undefined = week?.shifts.find((s) => s.id === shiftId);
  const activeShiftLabel = formatActiveShiftLabel(shift);

  const weeklyStats = useMemo(() => {
    const ver = week?.current_version;
    if (!ver) return { required: 0, covered: 0, shortage: 0, pct: null as number | null };
    const reqTotal = ver.requirements.reduce((sum, r) => sum + r.required_count, 0);
    const missingTotal = (ver.shortages ?? []).reduce((sum, s) => sum + s.missing_count, 0);
    const covered = Math.max(0, reqTotal - missingTotal);
    const pct = reqTotal > 0 ? Math.round((covered / reqTotal) * 100) : null;
    return { required: reqTotal, covered, shortage: missingTotal, pct };
  }, [week]);

  const zones = useMemo<Zone[]>(
    () =>
      positions.map((position) => {
        const req = week?.current_version?.requirements.find(
          (r) => r.shift_id === shiftId && r.position_id === position.id,
        );
        const start = shift ? Date.parse(shift.starts_at) : 0;
        const end = shift ? Date.parse(shift.ends_at) : 0;
        const at = start + (end - start) * (segment === 0 ? 0.25 : 0.75);
        const assignments =
          week?.current_version?.assignments.filter(
            (a) => a.requirement_id === req?.id && Date.parse(a.starts_at) <= at && Date.parse(a.ends_at) > at,
          ) ?? [];
        const ids = new Set(assignments.map((a) => a.employee_id));
        const teamByEmployee = new Map<string, string>();
        for (const a of assignments) {
          const home = a.home_team_id ?? employees.find((e) => e.id === a.employee_id)?.team_id;
          if (home) teamByEmployee.set(a.employee_id, home);
        }
        const teamCounts = new Map<string, number>();
        for (const home of teamByEmployee.values()) teamCounts.set(home, (teamCounts.get(home) ?? 0) + 1);
        const required = req?.required_count ?? 0;
        const status: Zone["status"] = required ? (ids.size >= required ? "ok" : "danger") : "neutral";
        const statusLabel = !hasPublishedWeek
          ? "Chưa công bố lịch"
          : required === 0
            ? "Không định biên ca này"
            : ids.size >= required
              ? "Đủ định biên"
              : `Thiếu ${required - ids.size} người`;
        return {
          position,
          required,
          assigned: ids.size,
          people: employees.filter((e) => ids.has(e.id)),
          teamByEmployee,
          teamCounts,
          status,
          statusLabel,
        };
      }),
    [positions, week, shiftId, shift, segment, employees, hasPublishedWeek],
  );

  const zone = zones.find((z) => z.position.id === selected);
  const segmentRequired = zones.reduce((sum, z) => sum + z.required, 0);
  const segmentShortage = zones.reduce((sum, z) => sum + Math.max(0, z.required - z.assigned), 0);
  const unscheduledZonesInShift = useMemo(() => zones.filter((z) => z.required === 0), [zones]);

  const heatmapDays = useMemo(() => weekDays(weekStart), [weekStart]);
  const heatmapCells = useMemo(() => {
    const map = new Map<string, HeatmapCell>();
    for (const s of week?.shifts ?? []) {
      const key = `${ymdOf(s.starts_at)}:${shiftSlotKind(s)}`;
      const reqs = week?.current_version?.requirements.filter((r) => r.shift_id === s.id) ?? [];
      const reqIds = new Set(reqs.map((r) => r.id));
      const reqCount = reqs.reduce((sum, r) => sum + r.required_count, 0);
      const assignedIds = new Set(
        (week?.current_version?.assignments ?? [])
          .filter((a) => reqIds.has(a.requirement_id))
          .map((a) => a.employee_id),
      );
      const missingCount = (week?.current_version?.shortages ?? [])
        .filter((sh) => sh.shift_id === s.id)
        .reduce((sum, sh) => sum + sh.missing_count, 0);
      map.set(key, {
        shift: s,
        required: reqCount,
        assigned: assignedIds.size,
        shortage: missingCount,
      });
    }
    return map;
  }, [week]);

  const activeDayYmd = shift ? ymdOf(shift.starts_at) : heatmapDays[0];
  const selectedPosition = useMemo(
    () => positions.find((p) => p.id === selected),
    [positions, selected],
  );
  const totalQualifiedForSelected = useMemo(
    () => employees.filter((e) => isEmployeeQualifiedForPosition(e, selectedPosition)).length,
    [employees, selectedPosition],
  );

  const indexedTeams = useMemo<IndexedTeam[]>(() => teams.map((team, idx) => ({ team, idx })), [teams]);

  return {
    weekStart,
    setWeekStart,
    fyYear,
    currentWw,
    wwLabel,
    yearWeeks,
    selectYearWeek,
    counts,
    week,
    positions,
    employees,
    teams,
    indexedTeams,
    shiftId,
    setShiftId,
    selected,
    setSelected,
    segment,
    setSegment,
    countsLoading,
    scheduleLoading,
    error,
    hasPublishedWeek,
    shift,
    activeShiftLabel,
    weeklyStats,
    zones,
    zone,
    segmentRequired,
    segmentShortage,
    unscheduledZonesInShift,
    heatmapDays,
    heatmapCells,
    activeDayYmd,
    totalQualifiedForSelected,
    refreshAll,
  };
}

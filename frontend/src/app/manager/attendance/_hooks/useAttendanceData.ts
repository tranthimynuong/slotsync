"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type AttendanceAdjustment,
  type AttendanceEntry,
  type TimesheetLine,
  type TimesheetPeriod,
  type TimesheetPeriodHistory,
  type TimesheetPeriodReadiness,
} from "@/lib/api";
import type { Employee, Team } from "@/lib/types";

export function useAttendanceData({ canReadTotals }: { canReadTotals: boolean }) {
  const [periods, setPeriods] = useState<TimesheetPeriod[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [entries, setEntries] = useState<AttendanceEntry[]>([]);
  const [lines, setLines] = useState<TimesheetLine[]>([]);
  const [history, setHistory] = useState<TimesheetPeriodHistory[]>([]);
  const [readiness, setReadiness] = useState<TimesheetPeriodReadiness | null>(null);
  const [adjustments, setAdjustments] = useState<AttendanceAdjustment[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);

  const [catalogLoading, setCatalogLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [loadedPeriodId, setLoadedPeriodId] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const catalogSeqRef = useRef(0);
  const detailSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadCatalog = useCallback(async () => {
    const seq = ++catalogSeqRef.current;
    setCatalogLoading(true);
    setError(null);
    try {
      const [ps, emps, ts] = await Promise.all([
        api.listTimesheetPeriods(),
        api.employeeDirectory(),
        api.teams(),
      ]);
      if (!mountedRef.current || seq !== catalogSeqRef.current) return;
      setPeriods(ps);
      setEmployees(emps.items);
      setTeams(ts.items);
      setSelectedId((prev) => (prev && ps.some((p) => p.id === prev) ? prev : ps[0]?.id ?? ""));
    } catch (e) {
      if (!mountedRef.current || seq !== catalogSeqRef.current) return;
      setError((e as Error).message);
    } finally {
      if (mountedRef.current && seq === catalogSeqRef.current) {
        setCatalogLoading(false);
      }
    }
  }, []);

  const loadPeriodDetail = useCallback(
    async (pid: string) => {
      const seq = ++detailSeqRef.current;
      if (!pid) {
        setEntries([]);
        setLines([]);
        setHistory([]);
        setReadiness(null);
        setAdjustments([]);
        setLoadedPeriodId("");
        setDetailLoading(false);
        return;
      }
      setDetailLoading(true);
      setError(null);
      try {
        const [es, ls, hist, adjs, rdy] = await Promise.all([
          api.listAttendanceEntries(pid),
          canReadTotals ? api.listTimesheetLines(pid) : Promise.resolve([]),
          api.listTimesheetPeriodHistory(pid),
          api.listAttendanceAdjustments(pid),
          canReadTotals ? api.getTimesheetPeriodReadiness(pid) : Promise.resolve(null),
        ]);
        if (!mountedRef.current || seq !== detailSeqRef.current) return;
        setEntries(es);
        setLines(ls);
        setHistory(hist);
        setAdjustments(adjs);
        setReadiness(rdy);
        setLoadedPeriodId(pid);
      } catch (e) {
        if (!mountedRef.current || seq !== detailSeqRef.current) return;
        setError((e as Error).message);
      } finally {
        if (mountedRef.current && seq === detailSeqRef.current) {
          setDetailLoading(false);
        }
      }
    },
    [canReadTotals],
  );

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    void loadPeriodDetail(selectedId);
  }, [selectedId, loadPeriodDetail]);

  const updatePeriodInState = useCallback((updated: TimesheetPeriod) => {
    setPeriods((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  }, []);

  const prependPeriod = useCallback((created: TimesheetPeriod) => {
    setPeriods((prev) => [created, ...prev]);
    setSelectedId(created.id);
  }, []);

  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const empName = useCallback(
    (id: string) => {
      const emp = empMap.get(id);
      return emp ? `${emp.code} · ${emp.name}` : id.slice(0, 8);
    },
    [empMap],
  );

  const selectedPeriod = useMemo(
    () => periods.find((p) => p.id === selectedId) ?? null,
    [periods, selectedId],
  );

  // Show full loading skeleton on initial catalog load or when switching to a different period.
  // Same-period refreshes keep the existing table mounted so scroll & notes aren't lost.
  const loading = catalogLoading || (Boolean(selectedId) && detailLoading && loadedPeriodId !== selectedId);
  const refreshing = detailLoading && loadedPeriodId === selectedId;

  return {
    periods,
    setPeriods,
    selectedId,
    setSelectedId,
    entries,
    lines,
    history,
    readiness,
    adjustments,
    employees,
    teams,
    empMap,
    empName,
    selectedPeriod,
    catalogLoading,
    detailLoading,
    loading,
    refreshing,
    error,
    loadCatalog,
    loadPeriodDetail,
    updatePeriodInState,
    prependPeriod,
  };
}

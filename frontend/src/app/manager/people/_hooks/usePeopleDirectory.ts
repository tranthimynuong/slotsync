"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { addDays, fmtMinutes, ymdOf } from "@/lib/time";
import type { Employee, Position, Team } from "@/lib/types";
import {
  qualMatchesPosition,
  resolveQualPositionId,
  type AttentionItem,
  type EmployeeGroup,
  type GroupedQual,
  type OverviewSummary,
  type PeopleTab,
} from "../_types";

interface AliveToken {
  alive: boolean;
}

export function usePeopleDirectory(onSelectTab: (tab: PeopleTab) => void) {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [q, setQ] = useState("");
  const [teamFilter, setTeamFilter] = useState("");
  const [posFilter, setPosFilter] = useState("");
  const [activeFilter, setActiveFilter] = useState("");
  const [groupByTeam, setGroupByTeam] = useState(true);
  const [expandedTeams, setExpandedTeams] = useState<Record<string, boolean>>({});

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async (token?: AliveToken) => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [em, tm, ps] = await Promise.all([api.employees(), api.teams(), api.positions()]);
      if (!mountedRef.current || (token && !token.alive) || seq !== loadSeqRef.current) return;
      const sortedTeams = [...tm.items].sort((a, b) => a.code.localeCompare(b.code));
      setEmployees(em.items);
      setTeams(sortedTeams);
      setPositions(ps.items);
      setExpandedTeams((prev) => {
        if (Object.keys(prev).length > 0) return prev;
        return sortedTeams[0] ? { [sortedTeams[0].id]: true } : {};
      });
    } catch (e) {
      if (!mountedRef.current || (token && !token.alive) || seq !== loadSeqRef.current) return;
      setError((e as Error).message);
    } finally {
      if (!mountedRef.current || (token && !token.alive) || seq !== loadSeqRef.current) return;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const token: AliveToken = { alive: true };
    void load(token);
    return () => {
      token.alive = false;
      loadSeqRef.current += 1;
    };
  }, [load]);

  const today = useMemo(() => ymdOf(new Date()), []);
  const soonCutoff = useMemo(() => addDays(today, 30), [today]);

  const teamName = useCallback(
    (id: string) => teams.find((t) => t.id === id)?.name ?? id,
    [teams],
  );
  const posName = useCallback(
    (id: string) => positions.find((p) => p.id === id)?.name ?? id,
    [positions],
  );

  const groupQuals = useCallback(
    (emp: Employee): GroupedQual[] => {
      const map = new Map<string, GroupedQual>();
      for (const item of emp.qualifications) {
        const resolvedId = resolveQualPositionId(item, positions);
        const key = resolvedId || item.cert_name;
        const existing = map.get(key) ?? {
          positionId: key,
          positionName: resolvedId ? posName(resolvedId) : item.cert_name,
          certs: [],
          expiredCount: 0,
          expiringCount: 0,
        };
        existing.certs.push(item);
        const validToYmd = item.valid_to ? ymdOf(item.valid_to) : "";
        if (validToYmd && validToYmd < today) {
          existing.expiredCount += 1;
        } else if (validToYmd && validToYmd <= soonCutoff) {
          existing.expiringCount += 1;
        }
        map.set(key, existing);
      }
      return Array.from(map.values());
    },
    [posName, positions, soonCutoff, today],
  );

  const overview = useMemo<OverviewSummary>(() => {
    const activeEmployees = employees.filter((e) => e.active);
    const inactiveCount = employees.length - activeEmployees.length;

    let validCerts = 0;
    let expiredCerts = 0;
    let expiringCerts = 0;
    const attentionList: AttentionItem[] = [];

    for (const emp of employees) {
      let empExpired = 0;
      let empExpiring = 0;
      for (const qual of emp.qualifications) {
        const validToYmd = qual.valid_to ? ymdOf(qual.valid_to) : "";
        if (validToYmd && validToYmd < today) {
          expiredCerts += 1;
          empExpired += 1;
        } else {
          validCerts += 1;
          if (validToYmd && validToYmd <= soonCutoff) {
            expiringCerts += 1;
            empExpiring += 1;
          }
        }
      }
      const tags: AttentionItem["tags"] = [];
      if (empExpired > 0) tags.push({ label: `${empExpired} chứng nhận hết hạn`, tone: "danger" });
      if (empExpiring > 0) tags.push({ label: `${empExpiring} sắp hết hạn`, tone: "warn" });
      if (emp.overtime_month_minutes >= 1800) {
        tags.push({ label: `OT tháng ${fmtMinutes(emp.overtime_month_minutes)}`, tone: "warn" });
      } else if (emp.overtime_month_minutes > 0) {
        tags.push({ label: `OT tháng ${fmtMinutes(emp.overtime_month_minutes)}`, tone: "accent" });
      }
      if (tags.length > 0) {
        attentionList.push({ employee: emp, tags });
      }
    }

    const teamSummaries = teams.map((team) => {
      const members = employees.filter((e) => e.team_id === team.id);
      const active = members.filter((e) => e.active);
      const posBreakdown = positions
        .map((pos) => ({
          id: pos.id,
          name: pos.name,
          count: active.filter((e) => e.qualifications.some((qItem) => qualMatchesPosition(qItem, pos))).length,
        }))
        .filter((x) => x.count > 0);
      const otMonth = members.reduce((sum, e) => sum + e.overtime_month_minutes, 0);
      return {
        team,
        total: members.length,
        active: active.length,
        posBreakdown,
        otMonth,
      };
    });

    const positionSummaries = positions.map((pos) => {
      const qualifiedActive = activeEmployees.filter((e) =>
        e.qualifications.some((qItem) => {
          if (!qualMatchesPosition(qItem, pos)) return false;
          const validToYmd = qItem.valid_to ? ymdOf(qItem.valid_to) : "";
          return !validToYmd || validToYmd >= today;
        }),
      );
      const expiredForPos = activeEmployees.filter((e) =>
        e.qualifications.some((qItem) => {
          if (!qualMatchesPosition(qItem, pos)) return false;
          const validToYmd = qItem.valid_to ? ymdOf(qItem.valid_to) : "";
          return Boolean(validToYmd && validToYmd < today);
        }),
      ).length;
      const pct = activeEmployees.length
        ? Math.round((qualifiedActive.length / activeEmployees.length) * 100)
        : 0;
      return {
        position: pos,
        qualifiedCount: qualifiedActive.length,
        expiredCount: expiredForPos,
        pct,
      };
    });

    const highOtCount = activeEmployees.filter((e) => e.overtime_month_minutes >= 1800).length;
    const alertCount = expiredCerts + expiringCerts + highOtCount;

    return {
      activeCount: activeEmployees.length,
      inactiveCount,
      validCerts,
      expiredCerts,
      expiringCerts,
      highOtCount,
      alertCount,
      teamSummaries,
      positionSummaries,
      attentionList: attentionList.slice(0, 6),
    };
  }, [employees, positions, soonCutoff, teams, today]);

  const hasFilters = Boolean(q.trim() || teamFilter || posFilter || activeFilter);

  const selectedFilterPos = useMemo(
    () => positions.find((p) => p.id === posFilter),
    [positions, posFilter],
  );

  const filteredEmployees = useMemo(() => {
    const query = q.trim().toLowerCase();
    return employees.filter((e) => {
      if (teamFilter && e.team_id !== teamFilter) return false;
      if (selectedFilterPos && !e.qualifications.some((item) => qualMatchesPosition(item, selectedFilterPos))) {
        return false;
      }
      if (activeFilter === "true" && !e.active) return false;
      if (activeFilter === "false" && e.active) return false;
      if (query) {
        const match =
          e.name.toLowerCase().includes(query) ||
          e.code.toLowerCase().includes(query) ||
          e.email.toLowerCase().includes(query);
        if (!match) return false;
      }
      return true;
    });
  }, [activeFilter, employees, q, selectedFilterPos, teamFilter]);

  const groupedEmployees = useMemo<EmployeeGroup[]>(() => {
    const byTeam = new Map<string, Employee[]>();
    for (const emp of filteredEmployees) {
      const list = byTeam.get(emp.team_id) ?? [];
      list.push(emp);
      byTeam.set(emp.team_id, list);
    }
    const result: EmployeeGroup[] = [];
    for (const team of teams) {
      const items = byTeam.get(team.id);
      if (items && items.length > 0) {
        result.push({ teamId: team.id, name: team.name, team, items });
        byTeam.delete(team.id);
      }
    }
    for (const [teamId, items] of byTeam.entries()) {
      result.push({ teamId, name: teamName(teamId), team: null, items });
    }
    return result;
  }, [filteredEmployees, teamName, teams]);

  const drillToTeam = useCallback(
    (teamId: string) => {
      setQ("");
      setPosFilter("");
      setActiveFilter("");
      setTeamFilter(teamId);
      setExpandedTeams((prev) => ({ ...prev, [teamId]: true }));
      onSelectTab("employees");
    },
    [onSelectTab],
  );

  const drillToPosition = useCallback(
    (positionId: string) => {
      setQ("");
      setTeamFilter("");
      setActiveFilter("");
      setPosFilter(positionId);
      onSelectTab("employees");
    },
    [onSelectTab],
  );

  const clearFilters = useCallback(() => {
    setQ("");
    setTeamFilter("");
    setPosFilter("");
    setActiveFilter("");
  }, []);

  const toggleTeamExpand = useCallback((teamId: string) => {
    setExpandedTeams((prev) => ({ ...prev, [teamId]: !prev[teamId] }));
  }, []);

  return {
    employees,
    teams,
    positions,
    loading,
    error,
    load,
    today,
    soonCutoff,
    teamName,
    posName,
    groupQuals,
    overview,
    q,
    setQ,
    teamFilter,
    setTeamFilter,
    posFilter,
    setPosFilter,
    activeFilter,
    setActiveFilter,
    groupByTeam,
    setGroupByTeam,
    expandedTeams,
    hasFilters,
    filteredEmployees,
    groupedEmployees,
    drillToTeam,
    drillToPosition,
    clearFilters,
    toggleTeamExpand,
  };
}

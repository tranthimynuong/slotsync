"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Layers,
  List,
  Plus,
  Save,
  Search,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import type { Employee, Position, Qualification, Team, WorkPlanInterval } from "@/lib/types";
import { addDays, dowShort, fmtMinutes, fmtRange, fmtYmd, weekStartOf } from "@/lib/time";
import { Badge, Drawer, ErrorPanel, LoadingPanel, Segmented, WeekNavigator } from "@/components/ui";
import styles from "./people.module.css";

type PeopleTab = "overview" | "employees" | "positions" | "teams";

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(iso: string, days: number): string {
  const dt = new Date(`${iso}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

interface GroupedQual {
  positionId: string;
  positionName: string;
  certs: Qualification[];
  expiredCount: number;
  expiringCount: number;
}

export default function ManagerPeoplePage() {
  const { user, toast } = useAuth();
  const canManageHr = hasPermission(user, "hr.manage");
  const [tab, setTab] = useState<PeopleTab>("overview");

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters & view mode for Employees tab
  const [q, setQ] = useState("");
  const [teamFilter, setTeamFilter] = useState("");
  const [posFilter, setPosFilter] = useState("");
  const [activeFilter, setActiveFilter] = useState("");
  const [groupByTeam, setGroupByTeam] = useState(true);
  const [expandedTeams, setExpandedTeams] = useState<Record<string, boolean>>({});

  // Employee drawer
  const [selectedEmp, setSelectedEmp] = useState<Employee | null>(null);
  const [empQuals, setEmpQuals] = useState<Qualification[]>([]);
  const [planWeek, setPlanWeek] = useState(() => addDays(weekStartOf(new Date()), 7));
  const [workPlan, setWorkPlan] = useState<WorkPlanInterval[]>([]);
  const [busy, setBusy] = useState(false);

  // New position form
  const [newPosCode, setNewPosCode] = useState("");
  const [newPosName, setNewPosName] = useState("");
  const [newPosCert, setNewPosCert] = useState("");

  // Edit team drawer
  const [editTeam, setEditTeam] = useState<Team | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [em, tm, ps] = await Promise.all([api.employees(), api.teams(), api.positions()]);
      const sortedTeams = [...tm.items].sort((a, b) => a.code.localeCompare(b.code));
      setEmployees(em.items);
      setTeams(sortedTeams);
      setPositions(ps.items);
      setExpandedTeams((prev) => {
        if (Object.keys(prev).length > 0) return prev;
        return sortedTeams[0] ? { [sortedTeams[0].id]: true } : {};
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openEmployee = async (e: Employee) => {
    setSelectedEmp(e);
    setEmpQuals(e.qualifications);
    try {
      const wp = await api.workPlan(e.id, planWeek);
      setWorkPlan(wp.items);
    } catch {
      setWorkPlan([]);
    }
  };

  useEffect(() => {
    if (!selectedEmp) return;
    api
      .workPlan(selectedEmp.id, planWeek)
      .then((wp) => setWorkPlan(wp.items))
      .catch(() => setWorkPlan([]));
  }, [selectedEmp, planWeek]);

  const saveEmployeeProfile = async () => {
    if (!selectedEmp) return;
    setBusy(true);
    try {
      await api.updateEmployee(selectedEmp.id, {
        name: selectedEmp.name,
        team_id: selectedEmp.team_id,
        active: selectedEmp.active,
      });
      await api.putQualifications(selectedEmp.id, empQuals);
      toast("Đã cập nhật hồ sơ nhân viên", "success");
      setSelectedEmp(null);
      await load();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePos = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.createPosition({
        code: newPosCode.trim().toUpperCase(),
        name: newPosName.trim(),
        required_certs: newPosCert
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setNewPosCode("");
      setNewPosName("");
      setNewPosCert("");
      toast("Đã thêm vị trí mới", "success");
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTeam = async () => {
    if (!editTeam) return;
    setBusy(true);
    try {
      await api.updateTeam(editTeam.id, {
        name: editTeam.name,
        cycle_start: editTeam.cycle_start,
        first_phase: editTeam.first_phase,
        work_days: editTeam.work_days,
      });
      toast(`Đã cập nhật ${editTeam.name}`, "success");
      setEditTeam(null);
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const today = useMemo(() => todayIso(), []);
  const soonCutoff = useMemo(() => addDaysIso(today, 30), [today]);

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
        const existing = map.get(item.position_id) ?? {
          positionId: item.position_id,
          positionName: posName(item.position_id),
          certs: [],
          expiredCount: 0,
          expiringCount: 0,
        };
        existing.certs.push(item);
        if (item.valid_to && item.valid_to < today) {
          existing.expiredCount += 1;
        } else if (item.valid_to && item.valid_to <= soonCutoff) {
          existing.expiringCount += 1;
        }
        map.set(item.position_id, existing);
      }
      return Array.from(map.values());
    },
    [posName, soonCutoff, today],
  );

  // Overview aggregates
  const overview = useMemo(() => {
    const activeEmployees = employees.filter((e) => e.active);
    const inactiveCount = employees.length - activeEmployees.length;
    const dayTeams = teams.filter((t) => t.first_phase === "day").length;
    const nightTeams = teams.length - dayTeams;

    let validCerts = 0;
    let expiredCerts = 0;
    let expiringCerts = 0;
    const attentionList: Array<{
      employee: Employee;
      tags: Array<{ label: string; tone: "danger" | "warn" | "accent" }>;
    }> = [];

    for (const emp of employees) {
      let empExpired = 0;
      let empExpiring = 0;
      for (const qual of emp.qualifications) {
        if (qual.valid_to && qual.valid_to < today) {
          expiredCerts += 1;
          empExpired += 1;
        } else {
          validCerts += 1;
          if (qual.valid_to && qual.valid_to <= soonCutoff) {
            expiringCerts += 1;
            empExpiring += 1;
          }
        }
      }
      const tags: Array<{ label: string; tone: "danger" | "warn" | "accent" }> = [];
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
          count: active.filter((e) => e.qualifications.some((qItem) => qItem.position_id === pos.id)).length,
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
        e.qualifications.some(
          (qItem) => qItem.position_id === pos.id && (!qItem.valid_to || qItem.valid_to >= today),
        ),
      );
      const expiredForPos = activeEmployees.filter((e) =>
        e.qualifications.some(
          (qItem) => qItem.position_id === pos.id && qItem.valid_to && qItem.valid_to < today,
        ),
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
      dayTeams,
      nightTeams,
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

  // Client-side instant filtering for Employees tab
  const hasFilters = Boolean(q.trim() || teamFilter || posFilter || activeFilter);

  const filteredEmployees = useMemo(() => {
    const query = q.trim().toLowerCase();
    return employees.filter((e) => {
      if (teamFilter && e.team_id !== teamFilter) return false;
      if (posFilter && !e.qualifications.some((item) => item.position_id === posFilter)) return false;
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
  }, [activeFilter, employees, posFilter, q, teamFilter]);

  const groupedEmployees = useMemo(() => {
    const byTeam = new Map<string, Employee[]>();
    for (const emp of filteredEmployees) {
      const list = byTeam.get(emp.team_id) ?? [];
      list.push(emp);
      byTeam.set(emp.team_id, list);
    }
    const result: Array<{ teamId: string; name: string; team: Team | null; items: Employee[] }> = [];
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

  const drillToTeam = (teamId: string) => {
    setQ("");
    setPosFilter("");
    setActiveFilter("");
    setTeamFilter(teamId);
    setExpandedTeams((prev) => ({ ...prev, [teamId]: true }));
    setTab("employees");
  };

  const drillToPosition = (positionId: string) => {
    setQ("");
    setTeamFilter("");
    setActiveFilter("");
    setPosFilter(positionId);
    setTab("employees");
  };

  const clearFilters = () => {
    setQ("");
    setTeamFilter("");
    setPosFilter("");
    setActiveFilter("");
  };

  const toggleTeamExpand = (teamId: string) => {
    setExpandedTeams((prev) => ({ ...prev, [teamId]: !prev[teamId] }));
  };

  const renderEmployeeRow = (e: Employee, showTeamCol: boolean) => {
    const grouped = groupQuals(e);
    return (
      <tr key={e.id} style={{ cursor: "pointer" }} onClick={() => openEmployee(e)}>
        <td className="mono" style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
          {e.code}
        </td>
        <td>
          <div style={{ fontWeight: 600 }}>{e.name}</div>
          <div style={{ fontSize: 12, color: "var(--text-3)" }}>{e.email}</div>
        </td>
        {showTeamCol && (
          <td>
            <Badge tone="neutral">{teamName(e.team_id)}</Badge>
          </td>
        )}
        <td>
          <div className={styles.qualList}>
            {grouped.length === 0 ? (
              <span style={{ fontSize: 12.5, color: "var(--text-3)" }}>Chưa có chứng nhận</span>
            ) : (
              grouped.map((g) => {
                const tooltip = g.certs
                  .map(
                    (c) =>
                      `${c.cert_name}${c.valid_to ? ` (hạn ${fmtYmd(c.valid_to)})` : ""}`,
                  )
                  .join(" · ");
                return (
                  <span
                    key={g.positionId}
                    title={tooltip}
                    className={`${styles.qualChip} ${g.expiredCount > 0 ? styles.qualChipDanger : ""}`}
                  >
                    <span>{g.positionName}</span>
                    <span className={styles.qualChipCount}>
                      {g.expiredCount > 0 ? `${g.expiredCount} hết hạn` : `${g.certs.length} CN`}
                    </span>
                  </span>
                );
              })
            )}
          </div>
        </td>
        <td>
          <div className={styles.otCell}>
            <div className={styles.otPrimary}>{fmtMinutes(e.overtime_month_minutes)} / tháng</div>
            <div className={styles.otSecondary}>Năm: {fmtMinutes(e.overtime_year_minutes)}</div>
          </div>
        </td>
        <td>
          <Badge tone={e.active ? "ok" : "neutral"}>{e.active ? "Hoạt động" : "Ngừng"}</Badge>
        </td>
      </tr>
    );
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Danh mục nguồn lực</div>
          <h1 className="page-title">Nhân sự, tổ và vị trí</h1>
        </div>
        <div className="page-actions">
          <Segmented
            value={tab}
            onChange={setTab}
            dark
            options={[
              { value: "overview", label: "Tổng quan" },
              { value: "employees", label: "Nhân viên", count: employees.length },
              { value: "positions", label: "Vị trí", count: positions.length },
              { value: "teams", label: "Tổ & Chu kỳ", count: teams.length },
            ]}
          />
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {tab === "overview" && (
        <div className={styles.stack}>
          {loading ? (
            <section className="panel">
              <div className="panel-body">
                <LoadingPanel rows={5} />
              </div>
            </section>
          ) : (
            <>
              <div className="kpi-grid">
                <div className="kpi-card">
                  <div className="kpi-label">
                    <span>Nhân sự hoạt động</span>
                    <Users size={15} />
                  </div>
                  <div className="kpi-bottom">
                    <span className="kpi-value">
                      {overview.activeCount}
                      <span style={{ fontSize: 15, fontWeight: 500, color: "var(--text-3)" }}>
                        /{employees.length}
                      </span>
                    </span>
                    <span className="kpi-meta">
                      {overview.inactiveCount === 0
                        ? "100% sẵn sàng"
                        : `${overview.inactiveCount} tạm ngừng`}
                    </span>
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-label">
                    <span>Tổ sản xuất</span>
                    <Layers size={15} />
                  </div>
                  <div className="kpi-bottom">
                    <span className="kpi-value">{teams.length}</span>
                    <span className="kpi-meta">
                      {overview.dayTeams} ca ngày · {overview.nightTeams} ca đêm
                    </span>
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-label">
                    <span>Vị trí chuyên môn</span>
                    <ShieldCheck size={15} />
                  </div>
                  <div className="kpi-bottom">
                    <span className="kpi-value">{positions.length}</span>
                    <span className="kpi-meta">{overview.validCerts} chứng nhận hiệu lực</span>
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-label">
                    <span>Cảnh báo nguồn lực</span>
                    {overview.alertCount > 0 ? (
                      <AlertTriangle size={15} style={{ color: "var(--heat)" }} />
                    ) : (
                      <CheckCircle2 size={15} style={{ color: "var(--ok)" }} />
                    )}
                  </div>
                  <div className="kpi-bottom">
                    <span className="kpi-value">{overview.alertCount}</span>
                    <span className="kpi-meta">
                      {overview.alertCount === 0
                        ? "Chứng nhận & OT ổn định"
                        : `${overview.expiredCerts} hết hạn · ${overview.highOtCount} OT cao`}
                    </span>
                  </div>
                </div>
              </div>

              <div className="grid-split">
                <section className="panel">
                  <div className="panel-head">
                    <div>
                      <h2 className="panel-title">Phân bổ theo tổ sản xuất</h2>
                      <p className="field__hint" style={{ marginTop: 2 }}>
                        Chọn một tổ để xem danh sách nhân sự thuộc tổ đó
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => setTab("teams")}
                    >
                      Chu kỳ xoay ca
                    </button>
                  </div>
                  <div>
                    {overview.teamSummaries.map(({ team, total, active, posBreakdown }) => {
                      const pct = total ? Math.round((active / total) * 100) : 0;
                      return (
                        <div
                          key={team.id}
                          className={styles.orgRow}
                          onClick={() => drillToTeam(team.id)}
                        >
                          <div className={styles.orgMain}>
                            <div className={styles.orgTitleRow}>
                              <span className={styles.orgTitle}>{team.name}</span>
                              <Badge tone={team.first_phase === "day" ? "ok" : "accent"}>
                                {team.first_phase === "day" ? "Pha đầu: Ca ngày" : "Pha đầu: Ca đêm"}
                              </Badge>
                            </div>
                            <div className={styles.orgMeta}>
                              <span>Ngày làm: {team.work_days.map(dowShort).join(", ")}</span>
                              {posBreakdown.length > 0 && (
                                <>
                                  <span>·</span>
                                  <span>
                                    {posBreakdown.map((p) => `${p.name}: ${p.count}`).join(" · ")}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                          <div className={styles.orgStat}>
                            <div className={styles.orgCount}>
                              <span>{active}</span>
                              <span className={styles.orgCountSub}>/ {total} NV</span>
                            </div>
                            <div className={styles.barTrack}>
                              <div
                                className={`${styles.barFill} ${pct === 100 ? styles.barFillOk : ""}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                          <ChevronRight size={16} className={styles.arrowIcon} />
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section className="panel">
                  <div className="panel-head">
                    <div>
                      <h2 className="panel-title">Năng lực theo vị trí</h2>
                      <p className="field__hint" style={{ marginTop: 2 }}>
                        Số nhân sự đang hoạt động có chứng nhận hợp lệ
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => setTab("positions")}
                    >
                      Danh mục vị trí
                    </button>
                  </div>
                  <div>
                    {overview.positionSummaries.map(
                      ({ position, qualifiedCount, expiredCount, pct }) => (
                        <div
                          key={position.id}
                          className={styles.orgRow}
                          onClick={() => drillToPosition(position.id)}
                        >
                          <div className={styles.orgMain}>
                            <div className={styles.orgTitleRow}>
                              <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: "var(--text-3)" }}>
                                {position.code}
                              </span>
                              <span className={styles.orgTitle}>{position.name}</span>
                              {expiredCount > 0 && (
                                <Badge tone="danger">{expiredCount} hết hạn</Badge>
                              )}
                            </div>
                            <div className={styles.orgMeta}>
                              <span>
                                Yêu cầu:{" "}
                                {position.required_certs.length > 0
                                  ? position.required_certs.join(", ")
                                  : "Không yêu cầu chứng chỉ riêng"}
                              </span>
                            </div>
                          </div>
                          <div className={styles.orgStat}>
                            <div className={styles.orgCount}>
                              <span>{qualifiedCount} NV</span>
                              <span className={styles.orgCountSub}>({pct}%)</span>
                            </div>
                            <div className={styles.barTrack}>
                              <div
                                className={`${styles.barFill} ${pct < 25 ? styles.barFillWarn : ""}`}
                                style={{ width: `${Math.min(100, pct)}%` }}
                              />
                            </div>
                          </div>
                          <ChevronRight size={16} className={styles.arrowIcon} />
                        </div>
                      ),
                    )}
                  </div>
                </section>
              </div>

              {overview.attentionList.length > 0 ? (
                <section className="panel">
                  <div className="panel-head">
                    <div>
                      <h2 className="panel-title">Nhân sự cần lưu ý</h2>
                      <p className="field__hint" style={{ marginTop: 2 }}>
                        Chứng nhận hết hạn, sắp hết hạn hoặc có giờ làm thêm tích lũy trong tháng
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={() => {
                        clearFilters();
                        setTab("employees");
                      }}
                    >
                      Xem toàn bộ {employees.length} nhân viên <ArrowRight size={14} />
                    </button>
                  </div>
                  {overview.attentionList.map(({ employee, tags }) => (
                    <div
                      key={employee.id}
                      className="panel-row panel-row--interactive"
                      onClick={() => openEmployee(employee)}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                        <span className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>
                          {employee.code}
                        </span>
                        <strong>{employee.name}</strong>
                        <Badge tone="neutral">{teamName(employee.team_id)}</Badge>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        {tags.map((t, idx) => (
                          <Badge key={idx} tone={t.tone}>
                            {t.label}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  ))}
                </section>
              ) : (
                <section className="panel">
                  <div className={styles.statusStrip}>
                    <div className={styles.statusInfo}>
                      <CheckCircle2 size={17} style={{ color: "var(--ok)", flexShrink: 0 }} />
                      <span>
                        Toàn bộ <strong>{overview.activeCount} nhân sự</strong> đang có chứng nhận hợp lệ và chưa phát sinh làm thêm giờ trong tháng.
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={() => {
                        clearFilters();
                        setTab("employees");
                      }}
                    >
                      Mở danh sách nhân viên <ArrowRight size={14} />
                    </button>
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      )}

      {tab === "employees" && (
        <section className="panel">
          <div className="panel-head">
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", flex: 1 }}>
              <div style={{ position: "relative", minWidth: 210, flex: "1 1 210px", maxWidth: 300 }}>
                <Search
                  size={15}
                  style={{
                    position: "absolute",
                    left: 12,
                    top: "50%",
                    transform: "translateY(-50%)",
                    color: "var(--text-3)",
                  }}
                />
                <input
                  className="input"
                  style={{ paddingLeft: 34, minHeight: 36 }}
                  placeholder="Tìm theo tên hoặc mã NV..."
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
              </div>
              <select
                className="select"
                style={{ width: 130, minHeight: 36 }}
                value={teamFilter}
                onChange={(e) => setTeamFilter(e.target.value)}
              >
                <option value="">Tất cả tổ</option>
                {teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              <select
                className="select"
                style={{ width: 165, minHeight: 36 }}
                value={posFilter}
                onChange={(e) => setPosFilter(e.target.value)}
              >
                <option value="">Tất cả vị trí</option>
                {positions.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select
                className="select"
                style={{ width: 145, minHeight: 36 }}
                value={activeFilter}
                onChange={(e) => setActiveFilter(e.target.value)}
              >
                <option value="">Mọi trạng thái</option>
                <option value="true">Đang hoạt động</option>
                <option value="false">Ngừng hoạt động</option>
              </select>
              {hasFilters && (
                <button type="button" className="btn btn--ghost btn--sm" onClick={clearFilters}>
                  <X size={14} /> Xóa lọc
                </button>
              )}
            </div>

            <div className={styles.filterActions}>
              <button
                type="button"
                className={`btn btn--sm ${groupByTeam ? "btn--primary-soft" : "btn--secondary"}`}
                onClick={() => setGroupByTeam((v) => !v)}
                title={groupByTeam ? "Đang nhóm theo tổ" : "Đang hiển thị danh sách phẳng"}
              >
                {groupByTeam ? <Layers size={14} /> : <List size={14} />}
                {groupByTeam ? "Nhóm theo tổ" : "Danh sách phẳng"}
              </button>
            </div>
          </div>

          {loading ? (
            <div className="panel-body">
              <LoadingPanel rows={5} />
            </div>
          ) : filteredEmployees.length === 0 ? (
            <div className="panel-body" style={{ padding: "32px 22px", textAlign: "center", color: "var(--text-2)" }}>
              Không có nhân viên nào khớp bộ lọc hiện tại.
            </div>
          ) : groupByTeam && !teamFilter ? (
            <div>
              {groupedEmployees.map((group) => {
                const isOpen = hasFilters ? true : Boolean(expandedTeams[group.teamId]);
                const activeInGroup = group.items.filter((x) => x.active).length;
                return (
                  <div key={group.teamId} className={styles.groupSection}>
                    <button
                      type="button"
                      className={styles.groupHead}
                      onClick={() => toggleTeamExpand(group.teamId)}
                      aria-expanded={isOpen}
                    >
                      <div className={styles.groupHeadLeft}>
                        <ChevronRight
                          size={15}
                          className={`${styles.groupChevron} ${isOpen ? styles.groupChevronOpen : ""}`}
                        />
                        <span className={styles.groupTitle}>{group.name}</span>
                        <Badge tone="neutral">{group.items.length} nhân sự</Badge>
                        {group.team && (
                          <span className={styles.groupSub}>
                            {group.team.first_phase === "day" ? "Pha đầu: Ca ngày" : "Pha đầu: Ca đêm"} ·{" "}
                            {activeInGroup}/{group.items.length} hoạt động
                          </span>
                        )}
                      </div>
                      <span className={styles.groupSub}>{isOpen ? "Thu gọn" : "Mở rộng"}</span>
                    </button>

                    {isOpen && (
                      <div className="table-wrap">
                        <table className="table">
                          <thead>
                            <tr>
                              <th>Mã</th>
                              <th>Nhân viên</th>
                              <th>Vị trí & Chứng nhận</th>
                              <th>Làm thêm tích lũy</th>
                              <th>Trạng thái</th>
                            </tr>
                          </thead>
                          <tbody>{group.items.map((e) => renderEmployeeRow(e, false))}</tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Mã</th>
                    <th>Nhân viên</th>
                    <th>Tổ gốc</th>
                    <th>Vị trí & Chứng nhận</th>
                    <th>Làm thêm tích lũy</th>
                    <th>Trạng thái</th>
                  </tr>
                </thead>
                <tbody>{filteredEmployees.map((e) => renderEmployeeRow(e, true))}</tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {tab === "positions" && (
        <div className="grid-split">
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Danh mục vị trí</h2>
              </div>
            </div>
            {positions.map((p) => (
              <div key={p.id} className="panel-row">
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className="mono" style={{ fontWeight: 700, fontSize: 12.5 }}>
                      {p.code}
                    </span>
                    <strong>{p.name}</strong>
                  </div>
                  <p style={{ fontSize: 13, color: "var(--text-2)", marginTop: 2 }}>
                    {p.description || "Vị trí sản xuất"}
                  </p>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {p.required_certs.map((c) => (
                    <Badge key={c} tone="accent">
                      <ShieldCheck size={12} /> {c}
                    </Badge>
                  ))}
                </div>
              </div>
            ))}
          </section>

          {canManageHr && (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">Thêm vị trí mới</h2>
              </div>
              <form
                onSubmit={handleCreatePos}
                className="panel-body"
                style={{ display: "flex", flexDirection: "column", gap: 14 }}
              >
                <label className="field">
                  <span className="field__label">Mã vị trí</span>
                  <input
                    className="input"
                    value={newPosCode}
                    onChange={(e) => setNewPosCode(e.target.value)}
                    placeholder="VD: QC"
                    required
                  />
                </label>
                <label className="field">
                  <span className="field__label">Tên vị trí</span>
                  <input
                    className="input"
                    value={newPosName}
                    onChange={(e) => setNewPosName(e.target.value)}
                    placeholder="VD: Kiểm soát chất lượng"
                    required
                  />
                </label>
                <label className="field">
                  <span className="field__label">Chứng nhận yêu cầu (phân tách bằng dấu phẩy)</span>
                  <input
                    className="input"
                    value={newPosCert}
                    onChange={(e) => setNewPosCert(e.target.value)}
                    placeholder="VD: QC-ISO"
                  />
                </label>
                <button type="submit" className="btn btn--primary" disabled={busy}>
                  <Plus size={15} /> Thêm vị trí
                </button>
              </form>
            </section>
          )}
        </div>
      )}

      {tab === "teams" && (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Danh sách tổ và chu kỳ luân phiên</h2>
            </div>
          </div>
          {teams.map((t) => (
            <div
              key={t.id}
              className="panel-row panel-row--interactive"
              onClick={() => setEditTeam({ ...t })}
            >
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong>{t.name}</strong>
                  <Badge tone="neutral">
                    <Users size={12} /> {t.member_count ?? 0} nhân sự
                  </Badge>
                  <Badge tone={t.first_phase === "day" ? "ok" : "accent"}>
                    3 tuần đầu: {t.first_phase === "day" ? "Ca ngày" : "Ca đêm"}
                  </Badge>
                </div>
                <div style={{ fontSize: 13, color: "var(--text-2)", marginTop: 4 }}>
                  Bắt đầu chu kỳ (thứ Hai): <span className="tabular">{fmtYmd(t.cycle_start)}</span> · Ngày
                  làm mặc định: <strong>{t.work_days.map(dowShort).join(", ")}</strong>
                </div>
              </div>
              <button type="button" className="btn btn--secondary btn--sm">
                Cấu hình
              </button>
            </div>
          ))}
        </section>
      )}

      {/* Drawer hồ sơ nhân viên */}
      <Drawer
        open={!!selectedEmp}
        onClose={() => setSelectedEmp(null)}
        title={selectedEmp ? `${selectedEmp.name} (${selectedEmp.code})` : ""}
        footer={
          selectedEmp && (
            <>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => setSelectedEmp(null)}
              >
                Đóng
              </button>
              {canManageHr && (
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={busy}
                  onClick={saveEmployeeProfile}
                >
                  <Save size={14} /> Lưu hồ sơ
                </button>
              )}
            </>
          )
        }
      >
        {selectedEmp && (
          <>
            <div className="grid-2">
              <label className="field">
                <span className="field__label">Họ tên</span>
                <input
                  className="input"
                  value={selectedEmp.name}
                  onChange={(e) => setSelectedEmp({ ...selectedEmp, name: e.target.value })}
                />
              </label>
              <label className="field">
                <span className="field__label">Tổ gốc</span>
                <select
                  className="select"
                  value={selectedEmp.team_id}
                  onChange={(e) => setSelectedEmp({ ...selectedEmp, team_id: e.target.value })}
                >
                  {teams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13.5, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={selectedEmp.active}
                onChange={(e) => setSelectedEmp({ ...selectedEmp, active: e.target.checked })}
              />
              <span>Nhân viên đang hoạt động (cho phép phân công ca)</span>
            </label>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span className="field__label">Kỹ năng & Chứng nhận</span>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    setEmpQuals((prev) => [
                      ...prev,
                      {
                        position_id: positions[0]?.id ?? "",
                        cert_name: "CHỨNG-CHỈ",
                        valid_from: "2026-01-01",
                        valid_to: "2027-12-31",
                      },
                    ])
                  }
                >
                  <Plus size={14} /> Thêm chứng nhận
                </button>
              </div>
              {empQuals.map((qItem, idx) => (
                <div
                  key={idx}
                  className="panel"
                  style={{
                    boxShadow: "none",
                    border: "1px solid var(--hairline-strong)",
                    padding: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div className="grid-2">
                    <select
                      className="select"
                      value={qItem.position_id}
                      onChange={(e) =>
                        setEmpQuals((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, position_id: e.target.value } : x)),
                        )
                      }
                    >
                      {positions.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <input
                      className="input"
                      value={qItem.cert_name}
                      onChange={(e) =>
                        setEmpQuals((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, cert_name: e.target.value } : x)),
                        )
                      }
                    />
                  </div>
                  <div className="grid-2">
                    <input
                      type="date"
                      className="input tabular"
                      value={qItem.valid_from}
                      onChange={(e) =>
                        setEmpQuals((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, valid_from: e.target.value } : x)),
                        )
                      }
                    />
                    <input
                      type="date"
                      className="input tabular"
                      value={qItem.valid_to ?? ""}
                      onChange={(e) =>
                        setEmpQuals((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, valid_to: e.target.value || null } : x)),
                        )
                      }
                    />
                  </div>
                </div>
              ))}
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <span className="field__label">Khoảng làm việc bình thường theo tuần</span>
                <WeekNavigator weekStart={planWeek} onChange={setPlanWeek} />
              </div>
              {selectedEmp.work_plan_note && (
                <div className="banner banner--info">{selectedEmp.work_plan_note}</div>
              )}
              <div className="panel" style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}>
                {workPlan.length === 0 ? (
                  <div className="panel-body" style={{ fontSize: 13, color: "var(--text-2)" }}>
                    Không có khoảng làm việc bình thường trong tuần này (mọi ca phân công sẽ tính làm thêm).
                  </div>
                ) : (
                  workPlan.map((iv, i) => (
                    <div key={i} className="panel-row" style={{ padding: "10px 14px" }}>
                      <span className="tabular" style={{ fontSize: 13 }}>
                        {fmtRange(iv.starts_at, iv.ends_at)}
                      </span>
                      <Badge tone="neutral">Trong kế hoạch</Badge>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}
      </Drawer>

      {/* Drawer sửa tổ */}
      <Drawer
        open={!!editTeam}
        onClose={() => setEditTeam(null)}
        title={editTeam ? `Cấu hình ${editTeam.name}` : ""}
        footer={
          editTeam && (
            <>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => setEditTeam(null)}
              >
                Hủy
              </button>
              {canManageHr && (
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={busy}
                  onClick={handleSaveTeam}
                >
                  <Save size={14} /> Lưu cấu hình tổ
                </button>
              )}
            </>
          )
        }
      >
        {editTeam && (
          <>
            <label className="field">
              <span className="field__label">Tên tổ</span>
              <input
                className="input"
                value={editTeam.name}
                onChange={(e) => setEditTeam({ ...editTeam, name: e.target.value })}
              />
            </label>
            <label className="field">
              <span className="field__label">Ngày bắt đầu chu kỳ (phải là thứ Hai)</span>
              <input
                type="date"
                className="input tabular"
                value={editTeam.cycle_start}
                onChange={(e) => setEditTeam({ ...editTeam, cycle_start: e.target.value })}
              />
            </label>
            <label className="field">
              <span className="field__label">Loại ca của ba tuần đầu</span>
              <select
                className="select"
                value={editTeam.first_phase}
                onChange={(e) =>
                  setEditTeam({ ...editTeam, first_phase: e.target.value as "day" | "night" })
                }
              >
                <option value="day">3 tuần đầu ca ngày → 3 tuần sau ca đêm</option>
                <option value="night">3 tuần đầu ca đêm → 3 tuần sau ca ngày</option>
              </select>
            </label>
            <div className="field">
              <span className="field__label">Ngày làm mặc định trong tuần</span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {[1, 2, 3, 4, 5, 6, 7].map((d) => {
                  const on = editTeam.work_days.includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      className={`btn btn--sm ${on ? "btn--dark" : "btn--secondary"}`}
                      onClick={() =>
                        setEditTeam({
                          ...editTeam,
                          work_days: on
                            ? editTeam.work_days.filter((x) => x !== d)
                            : [...editTeam.work_days, d].sort((a, b) => a - b),
                        })
                      }
                    >
                      {dowShort(d)}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </Drawer>
    </>
  );
}

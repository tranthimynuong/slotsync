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
import {
  api,
  ApiError,
  type CompensationTerm,
  type CompensationTermInput,
  type EmploymentTerm,
  type EmploymentTermInput,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import type { Employee, Position, Qualification, Team, WorkPlanInterval } from "@/lib/types";
import { addDays, dowShort, fmtMinutes, fmtRange, fmtYmd, weekStartOf } from "@/lib/time";
import { Badge, Drawer, ErrorPanel, LoadingPanel, Segmented, WeekNavigator } from "@/components/ui";
import styles from "./people.module.css";

type PeopleTab = "overview" | "employees" | "positions" | "teams" | "contracts";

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
  const canManagePayroll = hasPermission(user, "payroll.manage");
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

  // Create employee drawer (HR)
  const [showCreateEmp, setShowCreateEmp] = useState(false);
  const [newEmpCode, setNewEmpCode] = useState("");
  const [newEmpName, setNewEmpName] = useState("");
  const [newEmpTeamId, setNewEmpTeamId] = useState("");

  // HR Contracts & Compensation tab
  const [contractEmpId, setContractEmpId] = useState("");
  const [empTerms, setEmpTerms] = useState<EmploymentTerm[]>([]);
  const [compTerms, setCompTerms] = useState<CompensationTerm[]>([]);
  const [contractsLoading, setContractsLoading] = useState(false);
  const [empTermForm, setEmpTermForm] = useState<Omit<EmploymentTermInput, "employee_id">>({
    contract_type: "INDEFINITE",
    effective_from: todayIso(),
    effective_to: null,
    standard_daily_minutes: 480,
    shift_break_minutes: 60,
    max_regular_shift_minutes: 660,
    weekly_rest_weekday: 7,
    is_paid_break: false,
    dependents_count: 0,
    tax_residency: "RESIDENT",
    social_insurance_eligible: true,
    health_insurance_eligible: true,
    unemployment_insurance_eligible: true,
    note: "",
  });
  const [compTermForm, setCompTermForm] = useState<Omit<CompensationTermInput, "employee_id">>({
    effective_from: todayIso(),
    effective_to: null,
    base_monthly_salary: 12000000,
    insurance_salary_base: 12000000,
    shift_allowance: 500000,
    meal_allowance: 730000,
    transport_allowance: 300000,
    other_taxable_allowance: 0,
    other_nontaxable_allowance: 0,
    note: "",
  });
  const [otBalDate, setOtBalDate] = useState(() => todayIso());
  const [otBalMinutes, setOtBalMinutes] = useState(60);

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

  const loadContracts = useCallback(async (employeeId: string) => {
    if (!canManagePayroll || !employeeId) return;
    setContractsLoading(true);
    try {
      const [et, ct] = await Promise.all([
        api.listEmploymentTerms(employeeId),
        api.listCompensationTerms(employeeId),
      ]);
      setEmpTerms(et);
      setCompTerms(ct);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setContractsLoading(false);
    }
  }, [canManagePayroll, toast]);

  useEffect(() => {
    if (tab !== "contracts" || !canManagePayroll) return;
    const targetId = contractEmpId || employees[0]?.id || "";
    if (!contractEmpId && targetId) setContractEmpId(targetId);
    if (targetId) void loadContracts(targetId);
  }, [tab, canManagePayroll, contractEmpId, employees, loadContracts]);

  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    const teamId = newEmpTeamId || teams[0]?.id;
    if (!teamId) return;
    setBusy(true);
    try {
      await api.createEmployee({
        code: newEmpCode.trim().toUpperCase(),
        name: newEmpName.trim(),
        team_id: teamId,
        active: true,
      });
      setNewEmpCode("");
      setNewEmpName("");
      setShowCreateEmp(false);
      toast("Đã tạo hồ sơ nhân viên mới.", "success");
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateEmpTerm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contractEmpId) return;
    setBusy(true);
    try {
      await api.createEmploymentTerm({
        employee_id: contractEmpId,
        ...empTermForm,
        effective_to: empTermForm.effective_to || null,
        note: empTermForm.note?.trim() || null,
      });
      toast("Đã lưu điều khoản hợp đồng & chế độ ca.", "success");
      await loadContracts(contractEmpId);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCompTerm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contractEmpId) return;
    setBusy(true);
    try {
      await api.createCompensationTerm({
        employee_id: contractEmpId,
        ...compTermForm,
        effective_to: compTermForm.effective_to || null,
        note: compTermForm.note?.trim() || null,
      });
      toast("Đã lưu điều khoản lương & phụ cấp.", "success");
      await loadContracts(contractEmpId);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleRecordOtBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contractEmpId) return;
    setBusy(true);
    try {
      await api.recordInitialOtBalance({
        employee_id: contractEmpId,
        calendar_date: otBalDate,
        ot_minutes: otBalMinutes,
      });
      toast("Đã ghi nhận quỹ OT đầu kỳ cho nhân viên.", "success");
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
              ...(canManagePayroll ? [{ value: "contracts" as const, label: "Hợp đồng & lương" }] : []),
            ]}
          />
          {canManageHr && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => {
                setNewEmpTeamId((prev) => prev || teams[0]?.id || "");
                setShowCreateEmp(true);
              }}
            >
              <Plus size={15} /> Thêm nhân viên
            </button>
          )}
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
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Danh mục vị trí chuyên môn</h2>
              <p className="panel-sub">Hai vị trí chuẩn của dây chuyền 24/7: Vận hành máy và Kỹ thuật bảo trì.</p>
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
      )}

      {tab === "teams" && (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Danh sách tổ và chu kỳ luân phiên 42 ngày</h2>
            </div>
          </div>
          {teams.map((t) => (
            <div key={t.id} className="panel-row">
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
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => drillToTeam(t.id)}>
                Xem nhân sự <ArrowRight size={13} />
              </button>
            </div>
          ))}
        </section>
      )}

      {tab === "contracts" && canManagePayroll && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Hợp đồng, chế độ ca 12h & Điều khoản lương (Chỉ HR)</h2>
                <p className="panel-sub">
                  Thiết lập giờ chuẩn, giờ nghỉ giữa ca, ngày nghỉ hàng tuần, lương hợp đồng và quỹ OT đầu kỳ theo §3.7.
                </p>
              </div>
              <select
                className="select"
                style={{ width: "auto", minWidth: 240 }}
                value={contractEmpId}
                onChange={(e) => setContractEmpId(e.target.value)}
              >
                {employees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.code} · {e.name}
                  </option>
                ))}
              </select>
            </div>
          </section>

          {contractsLoading ? (
            <LoadingPanel rows={4} />
          ) : (
            <div className="grid-split">
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">Điều khoản hợp đồng ({empTerms.length})</h2>
                </div>
                {empTerms.length === 0 ? (
                  <div className="panel-body" style={{ color: "var(--text-2)", fontSize: 13 }}>
                    Chưa có điều khoản hợp đồng cho nhân viên này.
                  </div>
                ) : (
                  empTerms.map((et) => (
                    <div key={et.id} className="panel-row">
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong>{et.contract_type}</strong>
                          <Badge tone="neutral">{et.tax_residency}</Badge>
                          <Badge tone="accent">Người phụ thuộc: {et.dependents_count}</Badge>
                        </div>
                        <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 3 }}>
                          Hiệu lực: {et.effective_from} → {et.effective_to ?? "Không thời hạn"} · Giờ chuẩn{" "}
                          {et.standard_daily_minutes}p · Nghỉ ca {et.shift_break_minutes}p (
                          {et.is_paid_break ? "hưởng lương" : "không lương"}) · Trần ca thường {et.max_regular_shift_minutes}p
                        </div>
                      </div>
                    </div>
                  ))
                )}
                <form
                  onSubmit={handleCreateEmpTerm}
                  className="panel-body"
                  style={{ display: "flex", flexDirection: "column", gap: 10, borderTop: "1px solid var(--hairline)" }}
                >
                  <strong style={{ fontSize: 13.5 }}>Thêm phiên bản hợp đồng mới</strong>
                  <div className="grid-2">
                    <label className="field">
                      <span className="field__label">Loại hợp đồng</span>
                      <select
                        className="select"
                        value={empTermForm.contract_type}
                        onChange={(e) =>
                          setEmpTermForm((p) => ({
                            ...p,
                            contract_type: e.target.value as EmploymentTermInput["contract_type"],
                          }))
                        }
                      >
                        <option value="INDEFINITE">Không xác định thời hạn</option>
                        <option value="FIXED_TERM">Xác định thời hạn</option>
                        <option value="PROBATION">Thử việc</option>
                        <option value="PART_TIME">Bán thời gian</option>
                      </select>
                    </label>
                    <label className="field">
                      <span className="field__label">Hiệu lực từ</span>
                      <input
                        type="date"
                        className="input tabular"
                        value={empTermForm.effective_from}
                        onChange={(e) => setEmpTermForm((p) => ({ ...p, effective_from: e.target.value }))}
                        required
                      />
                    </label>
                  </div>
                  <div className="grid-2">
                    <label className="field">
                      <span className="field__label">Giờ chuẩn/ngày (phút)</span>
                      <input
                        type="number"
                        min={240}
                        max={720}
                        className="input tabular"
                        value={empTermForm.standard_daily_minutes}
                        onChange={(e) => setEmpTermForm((p) => ({ ...p, standard_daily_minutes: Number(e.target.value) }))}
                      />
                    </label>
                    <label className="field">
                      <span className="field__label">Nghỉ giữa ca (phút)</span>
                      <input
                        type="number"
                        min={0}
                        max={180}
                        className="input tabular"
                        value={empTermForm.shift_break_minutes}
                        onChange={(e) => setEmpTermForm((p) => ({ ...p, shift_break_minutes: Number(e.target.value) }))}
                      />
                    </label>
                  </div>
                  <div className="grid-2">
                    <label className="field">
                      <span className="field__label">Trần giờ thường/ca (phút)</span>
                      <input
                        type="number"
                        min={240}
                        max={720}
                        className="input tabular"
                        value={empTermForm.max_regular_shift_minutes}
                        onChange={(e) =>
                          setEmpTermForm((p) => ({ ...p, max_regular_shift_minutes: Number(e.target.value) }))
                        }
                      />
                    </label>
                    <label className="field">
                      <span className="field__label">Người phụ thuộc</span>
                      <input
                        type="number"
                        min={0}
                        max={20}
                        className="input tabular"
                        value={empTermForm.dependents_count}
                        onChange={(e) => setEmpTermForm((p) => ({ ...p, dependents_count: Number(e.target.value) }))}
                      />
                    </label>
                  </div>
                  <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={empTermForm.is_paid_break}
                      onChange={(e) => setEmpTermForm((p) => ({ ...p, is_paid_break: e.target.checked }))}
                    />
                    Nghỉ giữa ca được tính vào thời giờ làm việc có hưởng lương
                  </label>
                  <button type="submit" className="btn btn--primary btn--sm" disabled={busy || !contractEmpId}>
                    <Save size={14} /> Lưu điều khoản hợp đồng
                  </button>
                </form>
              </section>

              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <section className="panel">
                  <div className="panel-head">
                    <h2 className="panel-title">Điều khoản lương & phụ cấp ({compTerms.length})</h2>
                  </div>
                  {compTerms.length === 0 ? (
                    <div className="panel-body" style={{ color: "var(--text-2)", fontSize: 13 }}>
                      Chưa có điều khoản lương cho nhân viên này.
                    </div>
                  ) : (
                    compTerms.map((ct) => (
                      <div key={ct.id} className="panel-row">
                        <div>
                          <strong className="tabular">
                            Lương cơ bản: {Number(ct.base_monthly_salary).toLocaleString("vi-VN")} ₫
                          </strong>
                          <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 3 }}>
                            Hiệu lực: {ct.effective_from} → {ct.effective_to ?? "Không thời hạn"} · Đóng BH:{" "}
                            {Number(ct.insurance_salary_base).toLocaleString("vi-VN")} ₫ · Phụ cấp ca/ăn/đi lại:{" "}
                            {(
                              Number(ct.shift_allowance) +
                              Number(ct.meal_allowance) +
                              Number(ct.transport_allowance)
                            ).toLocaleString("vi-VN")}{" "}
                            ₫
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                  <form
                    onSubmit={handleCreateCompTerm}
                    className="panel-body"
                    style={{ display: "flex", flexDirection: "column", gap: 10, borderTop: "1px solid var(--hairline)" }}
                  >
                    <strong style={{ fontSize: 13.5 }}>Thêm phiên bản lương mới</strong>
                    <div className="grid-2">
                      <label className="field">
                        <span className="field__label">Hiệu lực từ</span>
                        <input
                          type="date"
                          className="input tabular"
                          value={compTermForm.effective_from}
                          onChange={(e) => setCompTermForm((p) => ({ ...p, effective_from: e.target.value }))}
                          required
                        />
                      </label>
                      <label className="field">
                        <span className="field__label">Lương cơ bản tháng (VND)</span>
                        <input
                          type="number"
                          min={0}
                          step={100000}
                          className="input tabular"
                          value={compTermForm.base_monthly_salary}
                          onChange={(e) => setCompTermForm((p) => ({ ...p, base_monthly_salary: Number(e.target.value) }))}
                          required
                        />
                      </label>
                    </div>
                    <div className="grid-2">
                      <label className="field">
                        <span className="field__label">Mức lương đóng BH (VND)</span>
                        <input
                          type="number"
                          min={0}
                          step={100000}
                          className="input tabular"
                          value={compTermForm.insurance_salary_base}
                          onChange={(e) =>
                            setCompTermForm((p) => ({ ...p, insurance_salary_base: Number(e.target.value) }))
                          }
                          required
                        />
                      </label>
                      <label className="field">
                        <span className="field__label">Phụ cấp ca (VND)</span>
                        <input
                          type="number"
                          min={0}
                          step={50000}
                          className="input tabular"
                          value={compTermForm.shift_allowance}
                          onChange={(e) => setCompTermForm((p) => ({ ...p, shift_allowance: Number(e.target.value) }))}
                        />
                      </label>
                    </div>
                    <div className="grid-2">
                      <label className="field">
                        <span className="field__label">Phụ cấp ăn (VND)</span>
                        <input
                          type="number"
                          min={0}
                          step={50000}
                          className="input tabular"
                          value={compTermForm.meal_allowance}
                          onChange={(e) => setCompTermForm((p) => ({ ...p, meal_allowance: Number(e.target.value) }))}
                        />
                      </label>
                      <label className="field">
                        <span className="field__label">Phụ cấp đi lại (VND)</span>
                        <input
                          type="number"
                          min={0}
                          step={50000}
                          className="input tabular"
                          value={compTermForm.transport_allowance}
                          onChange={(e) => setCompTermForm((p) => ({ ...p, transport_allowance: Number(e.target.value) }))}
                        />
                      </label>
                    </div>
                    <button type="submit" className="btn btn--primary btn--sm" disabled={busy || !contractEmpId}>
                      <Save size={14} /> Lưu điều khoản lương
                    </button>
                  </form>
                </section>

                <section className="panel">
                  <div className="panel-head">
                    <h2 className="panel-title">Nạp quỹ OT đầu kỳ (BR04/DS05)</h2>
                  </div>
                  <form
                    onSubmit={handleRecordOtBalance}
                    className="panel-body"
                    style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}
                  >
                    <label className="field" style={{ flex: 1, minWidth: 140 }}>
                      <span className="field__label">Ngày ghi nhận</span>
                      <input
                        type="date"
                        className="input tabular"
                        value={otBalDate}
                        onChange={(e) => setOtBalDate(e.target.value)}
                        required
                      />
                    </label>
                    <label className="field" style={{ flex: 1, minWidth: 120 }}>
                      <span className="field__label">Số phút OT</span>
                      <input
                        type="number"
                        min={1}
                        max={7200}
                        className="input tabular"
                        value={otBalMinutes}
                        onChange={(e) => setOtBalMinutes(Number(e.target.value))}
                        required
                      />
                    </label>
                    <button type="submit" className="btn btn--secondary btn--sm" disabled={busy || !contractEmpId}>
                      <Plus size={14} /> Ghi nhận quỹ OT
                    </button>
                  </form>
                </section>
              </div>
            </div>
          )}
        </div>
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

      {/* Drawer thêm nhân viên mới (HR) */}
      <Drawer
        open={showCreateEmp}
        onClose={() => setShowCreateEmp(false)}
        title="Thêm hồ sơ nhân viên mới"
      >
        <form onSubmit={handleCreateEmployee} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <label className="field">
            <span className="field__label">Mã nhân viên</span>
            <input
              className="input mono"
              value={newEmpCode}
              onChange={(e) => setNewEmpCode(e.target.value)}
              placeholder="VD: EMP031"
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Họ tên đầy đủ</span>
            <input
              className="input"
              value={newEmpName}
              onChange={(e) => setNewEmpName(e.target.value)}
              placeholder="VD: Nguyễn Văn An"
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Tổ sản xuất gốc</span>
            <select
              className="select"
              value={newEmpTeamId}
              onChange={(e) => setNewEmpTeamId(e.target.value)}
              required
            >
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 6 }}>
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setShowCreateEmp(false)}>
              Hủy
            </button>
            <button type="submit" className="btn btn--primary btn--sm" disabled={busy}>
              <Plus size={14} /> Tạo nhân viên
            </button>
          </div>
        </form>
      </Drawer>
    </>
  );
}

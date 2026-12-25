"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Clock,
  Info,
  Moon,
  PanelRightOpen,
  Pause,
  Play,
  RefreshCw,
  Search,
  Sun,
  Wrench,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import type { Employee, Position, ScheduleWeek, Shift, Team } from "@/lib/types";
import { addDays, dowShort, fmtDateTime, weekDays, weekLabel, weekStartOf, ymdOf } from "@/lib/time";
import { Badge, ErrorPanel, LoadingPanel, WeekNavigator } from "@/components/ui";
import styles from "./overview.module.css";
import { FactoryMap, type Zone } from "./FactoryMap";

interface OverviewCounts {
  pending_leaves: number;
  pending_consents: number;
  open_incidents: number;
  pending_proposals: number;
}

type ShiftCode3 = "M" | "A" | "N" | "O";
const ROTATION_8D: readonly ShiftCode3[] = ["M", "M", "A", "A", "N", "N", "O", "O"];
const SHIFT3_META: Record<ShiftCode3, { label: string; time: string }> = {
  M: { label: "Ca sáng", time: "06:00–14:00" },
  A: { label: "Ca chiều", time: "14:00–22:00" },
  N: { label: "Ca đêm", time: "22:00–06:00" },
  O: { label: "Nghỉ", time: "Nghỉ" },
};

const COMPACT_MATRIX_LIMIT = 6;

function isoWeek1Monday(year: number): string {
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const dow = jan4.getUTCDay() || 7;
  const mon = new Date(jan4.getTime() - (dow - 1) * 86_400_000);
  return mon.toISOString().slice(0, 10);
}

function isoWeekInfo(ymd: string): { fy: number; ww: number } {
  const d = new Date(`${ymd}T00:00:00Z`);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const fy = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(fy, 0, 1));
  const ww = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return { fy, ww: Math.min(52, Math.max(1, ww)) };
}

function shiftCodeForTeamDay(team: Team, teamIndex: number, ymd: string): ShiftCode3 {
  const anchor = new Date(`${team.cycle_start || "2026-01-05"}T00:00:00Z`).getTime();
  const target = new Date(`${ymd}T00:00:00Z`).getTime();
  const diffDays = Math.floor((target - anchor) / 86_400_000);
  const offset = (teamIndex % 4) * 2;
  const idx = (((diffDays + offset) % 8) + 8) % 8;
  return ROTATION_8D[idx];
}

export default function ManagerOverviewPage() {
  const { user } = useAuth();
  const canDraft = hasPermission(user, "schedule.draft");
  const [weekStart, setWeekStart] = useState(() => weekStartOf(new Date()));
  const [counts, setCounts] = useState<OverviewCounts | null>(null);
  const [week, setWeek] = useState<ScheduleWeek | null>(null);
  const [positions, setPositions] = useState<Position[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamFilter, setTeamFilter] = useState("");
  const [teamSearch, setTeamSearch] = useState("");
  const [matrixSearch, setMatrixSearch] = useState("");
  const [matrixExpanded, setMatrixExpanded] = useState(false);
  const [motion, setMotion] = useState(false);
  const [shiftId, setShiftId] = useState("");
  const [selected, setSelected] = useState("");
  const [detailOpen, setDetailOpen] = useState(false);
  const [segment, setSegment] = useState(0);
  const [countsLoading, setCountsLoading] = useState(true);
  const [scheduleLoading, setScheduleLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadCounts = useCallback(async () => {
    setCountsLoading(true);
    try {
      const dash = await api.dashboardCounts();
      setCounts({
        pending_leaves: dash.pending_leaves,
        pending_consents: dash.pending_consents,
        open_incidents: dash.open_incidents,
        pending_proposals: dash.pending_proposals,
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCountsLoading(false);
    }
  }, []);

  const loadCatalog = useCallback(async () => {
    try {
      const [p, e, t] = await Promise.all([api.positionDirectory(), api.employeeDirectory(), api.teams()]);
      setPositions(p.items);
      setEmployees(e.items);
      const sortedTeams = [...t.items].sort((a, b) => a.code.localeCompare(b.code));
      setTeams(sortedTeams);
      setTeamFilter((old) => (t.items.some((team) => team.id === old) ? old : ""));
      setSelected((old) => (p.items.some((v) => v.id === old) ? old : p.items[0]?.id ?? ""));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const loadSchedule = useCallback(async (targetWeek: string) => {
    setScheduleLoading(true);
    setError(null);
    try {
      const w = await api.scheduleWeek(targetWeek);
      setWeek(w);
      setShiftId(
        w.shifts.find((s) => Date.parse(s.starts_at) <= Date.now() && Date.parse(s.ends_at) > Date.now())?.id ??
          w.shifts[0]?.id ??
          "",
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setScheduleLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCounts();
    void loadCatalog();
  }, [loadCounts, loadCatalog]);

  useEffect(() => {
    void loadSchedule(weekStart);
  }, [loadSchedule, weekStart]);

  const refreshAll = useCallback(() => {
    void loadCounts();
    void loadSchedule(weekStart);
  }, [loadCounts, loadSchedule, weekStart]);

  const { fy: fyYear, ww: currentWw } = useMemo(() => isoWeekInfo(weekStart), [weekStart]);
  const wwLabel = `WW${String(currentWw).padStart(2, "0")}`;
  const yearWeeks = useMemo(() => {
    const ww1 = isoWeek1Monday(fyYear);
    return Array.from({ length: 52 }, (_, i) => ({
      ww: i + 1,
      label: String(i + 1).padStart(2, "0"),
      start: addDays(ww1, i * 7),
    }));
  }, [fyYear]);

  const selectYearWeek = (targetYear: number, ww: number) => {
    const ww1 = isoWeek1Monday(targetYear);
    setWeekStart(addDays(ww1, (ww - 1) * 7));
  };

  const hasPublishedWeek = Boolean(week?.current_version);
  const shift = week?.shifts.find((s) => s.id === shiftId);

  // Weekly coverage KPI (aligned across entire week)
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
        const req = week?.current_version?.requirements.find((r) => r.shift_id === shiftId && r.position_id === position.id);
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
  const visiblePeople = zone?.people.filter((e) => !teamFilter || zone.teamByEmployee.get(e.id) === teamFilter) ?? [];
  const teamName = (id: string) => teams.find((t) => t.id === id)?.name ?? "Chưa rõ tổ";
  const segmentRequired = zones.reduce((sum, z) => sum + z.required, 0);
  const segmentShortage = zones.reduce((sum, z) => sum + Math.max(0, z.required - z.assigned), 0);
  const unscheduledZonesInShift = useMemo(
    () => zones.filter((z) => z.required === 0),
    [zones],
  );

  const heatmapDays = useMemo(() => weekDays(weekStart), [weekStart]);
  const shiftSlotKind = (s: Shift): "M" | "A" | "N" => {
    if (s.shift_type === "night") return "N";
    const h = new Date(s.starts_at).getHours();
    return h >= 12 && h < 20 ? "A" : "M";
  };
  const heatmapCells = useMemo(() => {
    const map = new Map<string, { shift: Shift; required: number; assigned: number; shortage: number }>();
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
  const totalQualifiedForSelected = useMemo(
    () =>
      employees.filter(
        (e) => e.active && (!selected || e.qualifications.some((q) => q.position_id === selected)),
      ).length,
    [employees, selected],
  );

  const indexedTeams = useMemo(() => teams.map((team, idx) => ({ team, idx })), [teams]);

  const filteredTableTeams = useMemo(() => {
    const q = teamSearch.trim().toLowerCase();
    if (!q) return indexedTeams;
    return indexedTeams.filter(
      ({ team }) => team.name.toLowerCase().includes(q) || team.code.toLowerCase().includes(q),
    );
  }, [indexedTeams, teamSearch]);

  const filteredMatrixTeams = useMemo(() => {
    const q = matrixSearch.trim().toLowerCase();
    if (!q) return indexedTeams;
    return indexedTeams.filter(
      ({ team }) => team.name.toLowerCase().includes(q) || team.code.toLowerCase().includes(q),
    );
  }, [indexedTeams, matrixSearch]);

  const visibleMatrixTeams = useMemo(() => {
    if (matrixExpanded || matrixSearch.trim().length > 0) return filteredMatrixTeams;
    return filteredMatrixTeams.slice(0, COMPACT_MATRIX_LIMIT);
  }, [filteredMatrixTeams, matrixExpanded, matrixSearch]);

  // Action items for "Việc cần xử lý"
  const actionItems = useMemo(() => {
    const list: Array<{
      id: string;
      tone: "warn" | "danger" | "neutral";
      title: string;
      detail: string;
      href?: string;
      cta?: string;
      onClick?: () => void;
    }> = [];

    if ((counts?.pending_leaves ?? 0) > 0) {
      list.push({
        id: "leaves",
        tone: "warn",
        title: `${counts!.pending_leaves} đơn nghỉ chờ duyệt`,
        detail: "Cần phê duyệt hoặc từ chối để giữ ổn định định biên.",
        href: "/manager/requests",
        cta: "Xử lý ngay",
      });
    }

    if ((counts?.open_incidents ?? 0) > 0) {
      list.push({
        id: "incidents",
        tone: "danger",
        title: `${counts!.open_incidents} sự cố trong ca đang mở`,
        detail: "Kiểm tra sự cố đột xuất và phương án thay thế nhân sự.",
        href: "/manager/incidents",
        cta: "Xem sự cố",
      });
    }

    if ((counts?.pending_consents ?? 0) > 0) {
      list.push({
        id: "ot",
        tone: "warn",
        title: `${counts!.pending_consents} yêu cầu OT chờ phản hồi`,
        detail: "Theo dõi xác nhận đồng thuận tăng ca từ nhân viên.",
        href: "/manager/requests",
        cta: "Xem OT",
      });
    }

    if (!scheduleLoading && week && !hasPublishedWeek) {
      list.push({
        id: "unpublished",
        tone: "danger",
        title: `Tuần ${wwLabel} chưa công bố lịch`,
        detail: "Chưa có phiên bản lịch chính thức cho tuần đang chọn.",
        href: canDraft ? "/manager/drafts" : `/manager/schedule?week=${weekStart}`,
        cta: canDraft ? "Công bố lịch" : "Xem lịch",
      });
    } else if (weeklyStats.shortage > 0) {
      list.push({
        id: "shortage",
        tone: "danger",
        title: `Thiếu ${weeklyStats.shortage} suất định biên trong ${wwLabel}`,
        detail: `Hiện mới phủ ${weeklyStats.covered}/${weeklyStats.required} suất toàn tuần.`,
        href: `/manager/schedule?week=${weekStart}`,
        cta: "Bổ sung ca",
      });
    }

    if (hasPublishedWeek && unscheduledZonesInShift.length > 0) {
      const names = unscheduledZonesInShift.map((z) => z.position.name).join(", ");
      list.push({
        id: "unscheduled-zones",
        tone: "neutral",
        title: `${unscheduledZonesInShift.length} khu vực không có định biên ở ca đang chọn`,
        detail: `${names} không yêu cầu nhân sự ở ca này (không ảnh hưởng độ phủ tuần).`,
        onClick: () => {
          setSelected(unscheduledZonesInShift[0].position.id);
          setDetailOpen(true);
        },
        cta: "Xem sơ đồ",
      });
    }

    return list;
  }, [counts, scheduleLoading, week, hasPublishedWeek, wwLabel, canDraft, weekStart, weeklyStats, unscheduledZonesInShift]);

  const activeShiftLabel = shift
    ? `${shift.shift_type === "day" ? "Ca ngày" : "Ca đêm"} · ${fmtDateTime(shift.starts_at)}`
    : "Chưa chọn ca";

  return (
    <>
      {/* Compact Enterprise Page Header */}
      <header className={styles.compactHeader}>
        <div className={styles.headerTitleGroup}>
          <h1 className="page-title" style={{ margin: 0 }}>Tổng quan vận hành</h1>
          <div className={styles.headerMetaRow}>
            <span className="tabular" style={{ fontWeight: 600, color: "var(--text)" }}>
              {wwLabel} · {weekLabel(weekStart)}
            </span>
            <Badge tone={hasPublishedWeek ? "ok" : "neutral"}>
              {hasPublishedWeek ? `Lịch v${week!.current_version!.number}` : "Chưa công bố"}
            </Badge>
          </div>
        </div>
        <div className="page-actions">
          <select
            className="select tabular"
            style={{ width: "auto", minHeight: 36, padding: "4px 28px 4px 10px", fontSize: 13 }}
            aria-label="Chọn năm tài chính"
            value={fyYear}
            onChange={(e) => selectYearWeek(Number(e.target.value), currentWw)}
          >
            {[fyYear - 1, fyYear, fyYear + 1].map((y) => (
              <option key={y} value={y}>FY{y}</option>
            ))}
          </select>
          <select
            className="select tabular"
            style={{ width: "auto", minHeight: 36, padding: "4px 28px 4px 10px", fontSize: 13 }}
            aria-label="Chọn tuần ISO"
            value={currentWw}
            onChange={(e) => selectYearWeek(fyYear, Number(e.target.value))}
          >
            {yearWeeks.map((w) => (
              <option key={w.ww} value={w.ww}>WW{w.label}</option>
            ))}
          </select>
          <WeekNavigator weekStart={weekStart} onChange={setWeekStart} />
          <button type="button" className="btn btn--secondary btn--sm" onClick={refreshAll} aria-label="Làm mới dữ liệu" title="Làm mới dữ liệu">
            <RefreshCw size={15} />
          </button>
        </div>
      </header>

      {error && <ErrorPanel message={error} onRetry={refreshAll} />}

      {countsLoading && !counts ? (
        <LoadingPanel rows={2} />
      ) : (
        !error && (
          <>
            {/* 1. 4-Column Operational KPI Strip */}
            <section className="kpi-grid" aria-label="Chỉ số vận hành chính">
              {/* KPI 1: Weekly Coverage */}
              <div className="kpi-card">
                <div className="kpi-label">
                  <span>Độ phủ tuần ({wwLabel})</span>
                  <Activity size={15} style={{ color: "var(--text-3)" }} />
                </div>
                <div className="kpi-bottom">
                  <span
                    className="kpi-value"
                    style={{
                      color:
                        weeklyStats.pct === null
                          ? undefined
                          : weeklyStats.pct === 100
                            ? "var(--ok)"
                            : "var(--danger)",
                    }}
                  >
                    {scheduleLoading && !week ? "…" : weeklyStats.pct === null ? "—" : `${weeklyStats.pct}%`}
                  </span>
                  <Link href={`/manager/schedule?week=${weekStart}`} className="ov-kpi-link tabular">
                    {hasPublishedWeek
                      ? `${weeklyStats.covered}/${weeklyStats.required} suất`
                      : scheduleLoading
                        ? "Đang tải…"
                        : "Xem lịch"}{" "}
                    <ArrowRight size={13} />
                  </Link>
                </div>
              </div>

              {/* KPI 2: Selected Shift Segment Shortage */}
              <div className="kpi-card">
                <div className="kpi-label">
                  <span>Thiếu nhân sự · đoạn ca chọn</span>
                  <Wrench size={15} style={{ color: "var(--text-3)" }} />
                </div>
                <div className="kpi-bottom">
                  <span
                    className="kpi-value"
                    style={{
                      color:
                        !hasPublishedWeek
                          ? undefined
                          : segmentShortage > 0
                            ? "var(--danger)"
                            : "var(--ok)",
                    }}
                  >
                    {scheduleLoading && !week ? "…" : hasPublishedWeek ? segmentShortage : "—"}
                  </span>
                  <span className="kpi-meta">
                    {segmentRequired > 0 ? "Theo vị trí công việc" : "Không yêu cầu ca này"}
                  </span>
                </div>
              </div>

              {/* KPI 3: Pending Leaves with Direct CTA */}
              <div
                className="kpi-card"
                style={
                  (counts?.pending_leaves ?? 0) > 0
                    ? { borderColor: "rgba(217, 119, 6, 0.35)", background: "#fffbeb" }
                    : undefined
                }
              >
                <div className="kpi-label">
                  <span>Đơn nghỉ chờ duyệt</span>
                  <ClipboardList
                    size={15}
                    style={{ color: (counts?.pending_leaves ?? 0) > 0 ? "var(--heat)" : "var(--text-3)" }}
                  />
                </div>
                <div className="kpi-bottom">
                  <span
                    className="kpi-value"
                    style={(counts?.pending_leaves ?? 0) > 0 ? { color: "var(--heat)" } : undefined}
                  >
                    {counts?.pending_leaves ?? "—"}
                  </span>
                  <Link href="/manager/requests" className="ov-kpi-link">
                    Xem yêu cầu <ArrowRight size={13} />
                  </Link>
                </div>
              </div>

              {/* KPI 4: Pending OT Consents */}
              <div className="kpi-card">
                <div className="kpi-label">
                  <span>OT chờ phản hồi</span>
                  <Clock size={15} style={{ color: "var(--text-3)" }} />
                </div>
                <div className="kpi-bottom">
                  <span
                    className="kpi-value"
                    style={(counts?.pending_consents ?? 0) > 0 ? { color: "var(--heat)" } : undefined}
                  >
                    {counts?.pending_consents ?? "—"}
                  </span>
                  <Link
                    href={(counts?.open_incidents ?? 0) > 0 ? "/manager/incidents" : "/manager/requests"}
                    className="ov-kpi-link"
                  >
                    {(counts?.open_incidents ?? 0) > 0
                      ? `${counts!.open_incidents} sự cố mở`
                      : "Xem tăng ca"}{" "}
                    <ArrowRight size={13} />
                  </Link>
                </div>
              </div>
            </section>

            {/* 2. Action Queue + 7-Day Staffing Coverage */}
            <div className="ov-top-grid">
              {/* Left: Action Queue */}
              <section className="panel" aria-label="Việc cần xử lý">
                <div className="panel-head">
                  <div>
                    <h2 className="panel-title">Việc cần xử lý</h2>
                    <p className="panel-sub">Các đầu việc ưu tiên trong tuần {wwLabel}</p>
                  </div>
                  <Badge tone={actionItems.some((i) => i.tone === "danger") ? "danger" : actionItems.some((i) => i.tone === "warn") ? "warn" : "ok"}>
                    {actionItems.filter((i) => i.tone !== "neutral").length} mục cần duyệt
                  </Badge>
                </div>
                <div className="ov-action-list">
                  {actionItems.length === 0 ? (
                    <div className="ov-action-empty">
                      <CheckCircle2 size={20} style={{ color: "var(--ok)" }} />
                      <div>
                        <strong>Mọi chỉ số đều ổn định</strong>
                        <p>Không có đơn nghỉ, sự cố hay thiếu hụt nhân sự cần xử lý ngay.</p>
                      </div>
                    </div>
                  ) : (
                    actionItems.map((item) => (
                      <div key={item.id} className="ov-action-row">
                        <span className={`ov-action-icon ov-action-icon--${item.tone}`}>
                          {item.tone === "neutral" ? <Info size={15} /> : <AlertTriangle size={15} />}
                        </span>
                        <div className="ov-action-body">
                          <strong>{item.title}</strong>
                          <p>{item.detail}</p>
                        </div>
                        {item.href ? (
                          <Link href={item.href} className="btn btn--secondary btn--sm">
                            {item.cta} <ArrowRight size={13} />
                          </Link>
                        ) : (
                          <button type="button" className="btn btn--secondary btn--sm" onClick={item.onClick}>
                            {item.cta}
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* Right: 7-Day Coverage (Ca ngày / Ca đêm 12h) */}
              <section className="panel" aria-label="Độ phủ nhân sự trong tuần">
                <div className="panel-head">
                  <div>
                    <h2 className="panel-title">Độ phủ nhân sự trong tuần</h2>
                    <p className="panel-sub">Ca sáng, chiều, đêm (8h) · Nhấn vào ô để xem sơ đồ tương ứng.</p>
                  </div>
                  <Link href={`/manager/schedule?week=${weekStart}`} className="btn btn--secondary btn--sm">
                    Mở lịch phân công <ArrowRight size={14} />
                  </Link>
                </div>
                <div className="panel-body" style={{ paddingTop: 12 }}>
                  <div className="ov-table-scroll">
                    <table className="ov-matrix ov-matrix--cov tabular">
                      <thead>
                        <tr>
                          <th style={{ textAlign: "left", minWidth: 112 }}>Ca vận hành</th>
                          {heatmapDays.map((d, idx) => (
                            <th key={d}>
                              <div>{dowShort(idx + 1)}</div>
                              <div className="ov-th-date">{d.slice(8, 10)}/{d.slice(5, 7)}</div>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {(
                          [
                            { key: "M" as const, label: "Ca sáng (06:00–14:00)", icon: <Sun size={14} style={{ color: "var(--ok)" }} /> },
                            { key: "A" as const, label: "Ca chiều (14:00–22:00)", icon: <Sun size={14} style={{ color: "var(--primary)" }} /> },
                            { key: "N" as const, label: "Ca đêm (22:00–06:00)", icon: <Moon size={14} style={{ color: "var(--text)" }} /> },
                          ]
                        ).map(({ key: slotKey, label, icon }) => (
                          <tr key={slotKey}>
                            <th scope="row" className="ov-matrix-team">
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                                {icon}
                                <span>{label}</span>
                              </span>
                            </th>
                            {heatmapDays.map((d) => {
                              const cell = heatmapCells.get(`${d}:${slotKey}`);
                              if (!cell) {
                                return (
                                  <td key={`${d}:${slotKey}`} className="ov-matrix-td">
                                    <span className="ov-cov ov-cov--empty">—</span>
                                  </td>
                                );
                              }
                              const isSelected = cell.shift.id === shiftId;
                              const hasData = cell.required > 0;
                              const isShort = hasData && cell.shortage > 0;
                              const tone = !hasData ? "empty" : isShort ? "danger" : "ok";
                              return (
                                <td key={cell.shift.id} className="ov-matrix-td">
                                  <button
                                    type="button"
                                    className={`ov-cov ov-cov--${tone} ${isSelected ? "is-selected" : ""}`}
                                    aria-pressed={isSelected}
                                    onClick={() => setShiftId(cell.shift.id)}
                                    title={`${label} · ${d.slice(8, 10)}/${d.slice(5, 7)} · ${hasData ? `${cell.assigned}/${cell.required} suất` : "Chưa có định biên"}`}
                                  >
                                    <strong>{hasData ? `${cell.assigned}/${cell.required}` : "—"}</strong>
                                  </button>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </section>
            </div>

            {/* 3. Full-Width Factory Map + Dedicated Detail Side Panel */}
            <section className="panel" aria-label="Sơ đồ khu vực sản xuất">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Sơ đồ khu vực sản xuất</h2>
                  <p className="panel-sub">
                    Đang xem: <strong>{activeShiftLabel}</strong> · Chọn khu vực trên sơ đồ để mở bảng chi tiết.
                  </p>
                </div>
                <div className={styles.mapControls}>
                  <div className={styles.legendInline}>
                    <span><i className={styles.green} />Đủ định biên</span>
                    <span><i className={styles.red} />Thiếu nhân sự</span>
                    <span><i className={styles.grey} />{hasPublishedWeek ? "Không định biên ca này" : "Chưa công bố"}</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    aria-pressed={motion}
                    onClick={() => setMotion((v) => !v)}
                    aria-label={motion ? "Tạm dừng chuyển động" : "Bật chuyển động"}
                  >
                    {motion ? <Pause size={13} /> : <Play size={13} />}
                    <span>{motion ? "Tạm dừng" : "Chuyển động"}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    aria-expanded={detailOpen}
                    onClick={() => setDetailOpen((v) => !v)}
                  >
                    <PanelRightOpen size={14} />
                    <span>{detailOpen ? "Ẩn chi tiết" : "Xem chi tiết"}</span>
                  </button>
                </div>
              </div>

              <div className={`${styles.boardLayout} ${detailOpen ? styles.boardLayoutWithDetail : ""}`}>
                <div className={styles.scene}>
                  {scheduleLoading && !week ? (
                    <div style={{ padding: 24 }}><LoadingPanel rows={4} /></div>
                  ) : (
                    <FactoryMap
                      zones={zones}
                      teams={teams}
                      selected={detailOpen ? selected : ""}
                      onSelect={(id) => {
                        setSelected(id);
                        setDetailOpen(true);
                      }}
                      motion={motion}
                    />
                  )}
                </div>

                {detailOpen && (
                  <aside className={styles.detail} aria-label="Chi tiết khu vực">
                    <div className={styles.detailHead}>
                      <div className={styles.sceneTag}>CHI TIẾT KHU VỰC</div>
                      <button
                        type="button"
                        className={styles.closeDetail}
                        aria-label="Đóng chi tiết khu vực"
                        title="Đóng bảng chi tiết"
                        onClick={() => setDetailOpen(false)}
                      >
                        <X size={16} />
                      </button>
                    </div>
                    {zones.length > 1 && (
                      <div className={styles.zoneTabs} role="tablist" aria-label="Chọn khu vực">
                        {zones.map((z) => (
                          <button
                            key={z.position.id}
                            type="button"
                            role="tab"
                            aria-selected={z.position.id === selected}
                            className={z.position.id === selected ? styles.zoneTabActive : styles.zoneTab}
                            onClick={() => setSelected(z.position.id)}
                          >
                            {z.position.name}
                          </button>
                        ))}
                      </div>
                    )}
                    <h2>{zone?.position.name ?? "Chọn vị trí"}</h2>
                    <p className={styles.subtitle}>
                      {shift ? fmtDateTime(shift.starts_at) : scheduleLoading ? "Đang tải chi tiết lịch…" : "Chưa sinh ca"}
                    </p>
                    <div className={styles.segment} role="tablist" aria-label="Chọn đoạn ca">
                      {[0, 1].map((i) => (
                        <button
                          key={i}
                          type="button"
                          role="tab"
                          aria-selected={segment === i}
                          className={segment === i ? styles.active : ""}
                          onClick={() => setSegment(i)}
                        >
                          Đoạn {i + 1}
                        </button>
                      ))}
                    </div>
                    <div className={styles.coverage}>
                      <span>Định biên</span>
                      <strong>{zone?.required ? `${zone.assigned} / ${zone.required}` : "—"}</strong>
                      <div>
                        <i
                          style={{
                            width: zone?.required ? `${Math.min(100, (zone.assigned / zone.required) * 100)}%` : "0%",
                            background: zone?.status === "danger" ? "var(--danger)" : zone?.status === "ok" ? "var(--ok)" : "var(--text-4)",
                          }}
                        />
                      </div>
                    </div>
                    {zone && (
                      <Badge tone={zone.status === "ok" ? "ok" : zone.status === "danger" ? "danger" : "neutral"}>
                        {zone.statusLabel}
                      </Badge>
                    )}
                    <h3>Nhân viên được phân công{teamFilter ? ` · ${teamName(teamFilter)}` : ""}</h3>
                    <div className={styles.people}>
                      {visiblePeople.length ? (
                        visiblePeople.map((e) => (
                          <div key={e.id} className={styles.person}>
                            <span>{e.name.slice(0, 1)}</span>
                            <div>
                              <b>{e.name}</b>
                              <small>{e.code} · {teamName(zone?.teamByEmployee.get(e.id) ?? e.team_id)}</small>
                            </div>
                          </div>
                        ))
                      ) : (
                        <p className={styles.subtitle}>
                          {!hasPublishedWeek
                            ? "Tuần này chưa công bố lịch phân công."
                            : zone?.required === 0
                              ? "Vị trí này không có định biên ở ca đang chọn."
                              : `Chưa có phân công ${teamFilter ? `của ${teamName(teamFilter)} ` : ""}trong đoạn ca này.`}
                        </p>
                      )}
                    </div>
                    <Link className="btn btn--primary" href={`/manager/schedule?week=${weekStart}`}>
                      Mở lịch phân công <ArrowRight size={16} />
                    </Link>
                    {canDraft && (
                      <Link className="btn btn--secondary" href="/manager/drafts">
                        Công bố lịch
                      </Link>
                    )}
                  </aside>
                )}
              </div>
            </section>

            {/* 4. Full-Width Teams Table (No Crushed Columns!) */}
            <section className="panel" aria-label="Bảng tổ trực theo vị trí">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Tổ trực theo vị trí ({filteredTableTeams.length}/{teams.length} tổ)</h2>
                  <p className="panel-sub">
                    Vị trí: <strong>{zone?.position.name ?? "Tất cả"}</strong> · Nhấn vào một tổ để lọc danh sách nhân sự trên sơ đồ.
                  </p>
                </div>
                <div className="ov-filter-bar">
                  <div className="ov-search-wrap">
                    <Search size={14} className="ov-search-icon" />
                    <input
                      type="search"
                      className="input ov-search-input"
                      placeholder="Tìm tổ trực..."
                      aria-label="Tìm tổ trực theo tên hoặc mã"
                      value={teamSearch}
                      onChange={(e) => setTeamSearch(e.target.value)}
                    />
                  </div>
                  {zones.length > 1 && (
                    <select
                      className="select"
                      style={{ width: "auto", minHeight: 36, fontSize: 13, padding: "4px 30px 4px 10px" }}
                      aria-label="Chọn vị trí sản xuất"
                      value={selected}
                      onChange={(e) => {
                        setSelected(e.target.value);
                        setDetailOpen(true);
                      }}
                    >
                      {zones.map((z) => (
                        <option key={z.position.id} value={z.position.id}>{z.position.name}</option>
                      ))}
                    </select>
                  )}
                  {teamFilter && (
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => setTeamFilter("")}>
                      Bỏ lọc tổ
                    </button>
                  )}
                </div>
              </div>
              <div className="table-wrap">
                <table className="table ov-teams-table tabular">
                  <thead>
                    <tr>
                      <th style={{ minWidth: 180 }}>Tổ sản xuất</th>
                      <th style={{ minWidth: 120 }}>Mã tổ</th>
                      <th style={{ minWidth: 150 }}>Nhân sự đủ năng lực</th>
                      <th style={{ minWidth: 150 }}>Nhịp ca ({activeDayYmd.slice(8, 10)}/{activeDayYmd.slice(5, 7)})</th>
                      <th style={{ minWidth: 160 }}>Đang trực vị trí này</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredTableTeams.map(({ team, idx }) => {
                      const qualified = employees.filter(
                        (e) =>
                          e.active &&
                          e.team_id === team.id &&
                          (!selected || e.qualifications.some((q) => q.position_id === selected)),
                      ).length;
                      const scheduledInPos = zone?.teamCounts.get(team.id) ?? 0;
                      const code = shiftCodeForTeamDay(team, idx, activeDayYmd);
                      const meta = SHIFT3_META[code];
                      const isPicked = teamFilter === team.id;
                      return (
                        <tr
                          key={team.id}
                          onClick={() => {
                            setTeamFilter((old) => (old === team.id ? "" : team.id));
                            setDetailOpen(true);
                          }}
                          style={{
                            cursor: "pointer",
                            background: isPicked ? "var(--primary-tint)" : undefined,
                          }}
                        >
                          <td className="ov-nowrap">
                            <strong style={{ color: isPicked ? "var(--primary)" : "var(--text)" }}>{team.name}</strong>
                          </td>
                          <td className="ov-nowrap">
                            <span className="mono" style={{ fontSize: 12.5, color: "var(--text-3)" }}>{team.code}</span>
                          </td>
                          <td className="ov-nowrap">{qualified} người</td>
                          <td className="ov-nowrap">
                            <span
                              className={`ov-shift-badge ov-shift-badge--${code.toLowerCase()}`}
                              title={`${meta.label} (${meta.time})`}
                            >
                              <strong>{code}</strong>
                              <span>{meta.label}</span>
                            </span>
                          </td>
                          <td className="ov-nowrap">
                            <Badge tone={scheduledInPos > 0 ? "ok" : "neutral"}>
                              {hasPublishedWeek ? `${scheduledInPos} người` : "Chưa công bố"}
                            </Badge>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr style={{ background: "var(--surface-muted)", fontWeight: 600 }}>
                      <td className="ov-nowrap">Tổng ({zone?.position.name ?? "Toàn xưởng"})</td>
                      <td className="ov-nowrap" style={{ color: "var(--text-3)" }}>{teams.length} tổ</td>
                      <td className="ov-nowrap">{totalQualifiedForSelected} người</td>
                      <td className="ov-nowrap" style={{ color: "var(--text-3)" }}>{wwLabel}</td>
                      <td className="ov-nowrap">
                        <Badge tone={zone?.status === "ok" ? "ok" : zone?.status === "danger" ? "danger" : "neutral"}>
                          {zone?.required ? `${zone.assigned}/${zone.required} suất` : zone?.statusLabel ?? "—"}
                        </Badge>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </section>

            {/* 5. Compact Team Shift Matrix (3x8h Reference + Filter + Collapse + Link to Full Annual Schedule) */}
            <section className="panel" aria-label={`Ma trận lịch ca ${wwLabel}`}>
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Ma trận lịch ca — {wwLabel}</h2>
                  <p className="panel-sub">
                    Lịch xoay vòng 3 ca 8 tiếng cho <strong>{teams.length} tổ</strong> sản xuất. Khung giờ hiển thị ở chú thích bên dưới và khi di chuột vào ô ca.
                  </p>
                </div>
                <div className="ov-filter-bar">
                  <div className="ov-search-wrap">
                    <Search size={14} className="ov-search-icon" />
                    <input
                      type="search"
                      className="input ov-search-input"
                      placeholder="Lọc theo tên tổ..."
                      aria-label="Lọc tổ trong ma trận ca"
                      value={matrixSearch}
                      onChange={(e) => setMatrixSearch(e.target.value)}
                    />
                  </div>
                  <Link href="/manager/scheduling" className="btn btn--secondary btn--sm">
                    Xem lịch đầy đủ <ArrowRight size={14} />
                  </Link>
                </div>
              </div>

              <div className="panel-body" style={{ paddingTop: 12 }}>
                <div className="ov-matrix-meta">
                  <div className="ov-legend">
                    <span><i className="ov-chip ov-chip--m">M</i> Ca sáng (06:00–14:00)</span>
                    <span><i className="ov-chip ov-chip--a">A</i> Ca chiều (14:00–22:00)</span>
                    <span><i className="ov-chip ov-chip--n">N</i> Ca đêm (22:00–06:00)</span>
                    <span><i className="ov-chip ov-chip--o">O</i> Nghỉ (Off)</span>
                  </div>
                  <div className="ov-shift-explain">
                    <Info size={13} style={{ flexShrink: 0, color: "var(--text-3)" }} />
                    <span>Ma trận M/A/N/O là chu kỳ xoay ca 8h của tổ; định biên vận hành trên xưởng được gom về Ca ngày / Ca đêm (12h).</span>
                  </div>
                </div>

                <div className="ov-table-scroll">
                  <table className="ov-matrix tabular">
                    <thead>
                      <tr>
                        <th style={{ textAlign: "left", minWidth: 160 }}>Tổ ({filteredMatrixTeams.length})</th>
                        {heatmapDays.map((d, idx) => (
                          <th key={d}>
                            <div>{dowShort(idx + 1)}</div>
                            <div className="ov-th-date">{d.slice(8, 10)}/{d.slice(5, 7)}</div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {visibleMatrixTeams.map(({ team, idx }) => (
                        <tr key={team.id}>
                          <th scope="row" className="ov-matrix-team">{team.name}</th>
                          {heatmapDays.map((d) => {
                            const code = shiftCodeForTeamDay(team, idx, d);
                            const meta = SHIFT3_META[code];
                            return (
                              <td key={`${team.id}-${d}`} className="ov-matrix-td">
                                <span
                                  className={`ov-slot ov-slot--${code.toLowerCase()}`}
                                  title={`${team.name} · ${d.slice(8, 10)}/${d.slice(5, 7)} · ${meta.label} (${meta.time})`}
                                >
                                  {code}
                                </span>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {!matrixSearch.trim() && filteredMatrixTeams.length > COMPACT_MATRIX_LIMIT && (
                  <div className="ov-matrix-footer">
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      aria-expanded={matrixExpanded}
                      onClick={() => setMatrixExpanded((v) => !v)}
                    >
                      {matrixExpanded ? (
                        <>
                          <ChevronUp size={15} /> Thu gọn danh sách tổ
                        </>
                      ) : (
                        <>
                          <ChevronDown size={15} /> Xem thêm {filteredMatrixTeams.length - COMPACT_MATRIX_LIMIT} tổ ({filteredMatrixTeams.length} tổ)
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            </section>
          </>
        )
      )}

      <style jsx>{`
        .ov-kpi-link {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          font-size: 12.5px;
          font-weight: 600;
          color: var(--primary);
          padding: 4px 10px;
          border-radius: 8px;
          background: var(--primary-tint);
          transition: background-color 0.15s ease;
        }
        .ov-kpi-link:hover {
          background: var(--primary-soft);
        }

        .ov-top-grid {
          display: grid;
          grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr);
          gap: 16px;
          align-items: stretch;
        }
        @media (max-width: 1120px) {
          .ov-top-grid {
            grid-template-columns: minmax(0, 1fr);
          }
        }

        .ov-action-list {
          display: flex;
          flex-direction: column;
        }
        .ov-action-row {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 14px 20px;
          border-bottom: 1px solid var(--hairline);
        }
        .ov-action-row:last-child {
          border-bottom: none;
        }
        .ov-action-icon {
          width: 32px;
          height: 32px;
          border-radius: 8px;
          display: grid;
          place-items: center;
          flex-shrink: 0;
        }
        .ov-action-icon--warn {
          background: var(--heat-bg);
          color: var(--heat);
        }
        .ov-action-icon--danger {
          background: var(--danger-bg);
          color: var(--danger);
        }
        .ov-action-icon--neutral {
          background: var(--subtle);
          color: var(--text-3);
        }
        .ov-action-body {
          min-width: 0;
          flex: 1;
        }
        .ov-action-body strong {
          display: block;
          font-size: 13.5px;
          font-weight: 600;
          color: var(--text);
        }
        .ov-action-body p {
          margin-top: 2px;
          font-size: 12.5px;
          color: var(--text-2);
          line-height: 1.4;
        }
        .ov-action-empty {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 24px 20px;
        }
        .ov-action-empty strong {
          display: block;
          font-size: 14px;
          color: var(--text);
        }
        .ov-action-empty p {
          font-size: 12.5px;
          color: var(--text-2);
          margin-top: 2px;
        }

        .ov-filter-bar {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }
        .ov-search-wrap {
          position: relative;
          display: inline-flex;
          align-items: center;
        }
        .ov-search-wrap :global(.ov-search-icon) {
          position: absolute;
          left: 10px;
          color: var(--text-3);
          pointer-events: none;
        }
        .ov-search-wrap :global(.ov-search-input) {
          min-height: 36px;
          height: 36px;
          width: 190px;
          padding: 4px 10px 4px 30px;
          font-size: 13px;
        }

        .ov-nowrap {
          white-space: nowrap;
        }
        .ov-teams-table td {
          height: 46px;
        }

        .ov-matrix-meta {
          display: flex;
          flex-direction: column;
          gap: 8px;
          margin-bottom: 12px;
        }
        .ov-legend {
          display: flex;
          flex-wrap: wrap;
          gap: 14px;
          font-size: 12.5px;
          color: var(--text-2);
        }
        .ov-legend span {
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .ov-shift-explain {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 12px;
          color: var(--text-3);
        }

        /* Shift rotation palette — deliberately distinct from semantic green/amber/red */
        .ov-chip {
          display: inline-grid;
          place-items: center;
          width: 22px;
          height: 22px;
          border-radius: 6px;
          font-style: normal;
          font-size: 11px;
          font-weight: 700;
        }
        .ov-chip--m { background: #e0f2fe; color: #0369a1; }
        .ov-chip--a { background: #ede9fe; color: #6d28d9; }
        .ov-chip--n { background: #1e293b; color: #ffffff; }
        .ov-chip--o { background: #f1f5f9; color: #64748b; border: 1px solid var(--hairline-strong); }

        .ov-shift-badge {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 3px 10px;
          border-radius: 8px;
          font-size: 12px;
          font-weight: 500;
        }
        .ov-shift-badge strong { font-weight: 700; }
        .ov-shift-badge--m { background: #e0f2fe; color: #0369a1; }
        .ov-shift-badge--a { background: #ede9fe; color: #6d28d9; }
        .ov-shift-badge--n { background: #1e293b; color: #ffffff; }
        .ov-shift-badge--o { background: #f1f5f9; color: #64748b; }

        .ov-table-scroll {
          overflow-x: auto;
        }
        .ov-matrix {
          width: 100%;
          min-width: 600px;
          border-collapse: collapse;
          font-size: 13px;
        }
        .ov-matrix--cov {
          min-width: 520px;
        }
        .ov-matrix th {
          background: var(--surface-muted);
          color: var(--text-2);
          font-weight: 600;
          padding: 8px 10px;
          text-align: center;
          border: 1px solid var(--hairline);
        }
        .ov-th-date {
          font-size: 11px;
          font-weight: 500;
          color: var(--text-3);
          margin-top: 1px;
        }
        .ov-matrix-team {
          text-align: left !important;
          background: var(--surface) !important;
          color: var(--text) !important;
          white-space: nowrap;
          height: 42px;
        }
        .ov-matrix-td {
          padding: 5px;
          border: 1px solid var(--hairline);
          text-align: center;
        }
        .ov-slot {
          display: inline-grid;
          place-items: center;
          width: 100%;
          min-width: 34px;
          height: 30px;
          border-radius: 8px;
          font-size: 12px;
          font-weight: 700;
        }
        .ov-slot--m { background: #e0f2fe; color: #0369a1; }
        .ov-slot--a { background: #ede9fe; color: #6d28d9; }
        .ov-slot--n { background: #1e293b; color: #ffffff; }
        .ov-slot--o { background: #f1f5f9; color: #64748b; }

        .ov-cov {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 100%;
          min-height: 36px;
          padding: 6px;
          border-radius: 8px;
          border: 1px solid transparent;
          font: inherit;
          font-size: 12.5px;
          cursor: pointer;
          transition: border-color 0.12s ease, background-color 0.12s ease;
        }
        .ov-cov--ok { background: var(--ok-bg); color: var(--ok); }
        .ov-cov--danger { background: var(--danger-bg); color: var(--danger); }
        .ov-cov--empty { background: var(--surface-muted); color: var(--text-3); cursor: default; }
        .ov-cov.is-selected {
          border: 2px solid var(--primary);
          box-shadow: 0 0 0 2px rgba(21, 89, 218, 0.12);
        }

        .ov-matrix-footer {
          display: flex;
          justify-content: center;
          padding-top: 12px;
        }
      `}</style>
    </>
  );
}

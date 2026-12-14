"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Activity, ArrowRight, Calendar, ClipboardList, Moon, PanelRightOpen, Pause, Play, RefreshCw, Sun, Users, Wrench, X } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import type { Employee, Position, ScheduleWeek, Shift, Team } from "@/lib/types";
import { fmtDateTime, fmtHourRange, weekStartOf } from "@/lib/time";
import { Badge, ErrorPanel, LoadingPanel, WeekNavigator } from "@/components/ui";
import styles from "./overview.module.css";
import { FactoryMap, type Zone } from "./FactoryMap";

interface OverviewCounts {
  pending_leaves: number;
  pending_consents: number;
  open_incidents: number;
  pending_proposals: number;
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
  const [motion, setMotion] = useState(true);
  const [shiftId, setShiftId] = useState("");
  const [selected, setSelected] = useState("");
  const [detailOpen, setDetailOpen] = useState(true);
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
      setShiftId(w.shifts.find((s) => Date.parse(s.starts_at) <= Date.now() && Date.parse(s.ends_at) > Date.now())?.id ?? w.shifts[0]?.id ?? "");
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

  const shift = week?.shifts.find(s => s.id === shiftId);
  const zones = useMemo<Zone[]>(() => positions.map(position => {
    const req = week?.current_version?.requirements.find(r => r.shift_id === shiftId && r.position_id === position.id);
    const start = shift ? Date.parse(shift.starts_at) : 0;
    const end = shift ? Date.parse(shift.ends_at) : 0;
    const at = start + (end - start) * (segment === 0 ? .25 : .75);
    const assignments = week?.current_version?.assignments.filter(a => a.requirement_id === req?.id && Date.parse(a.starts_at) <= at && Date.parse(a.ends_at) > at) ?? [];
    const ids = new Set(assignments.map(a => a.employee_id));
    const teamByEmployee = new Map<string, string>();
    for (const a of assignments) {
      const home = a.home_team_id ?? employees.find(e => e.id === a.employee_id)?.team_id;
      if (home) teamByEmployee.set(a.employee_id, home);
    }
    const teamCounts = new Map<string, number>();
    for (const home of teamByEmployee.values()) teamCounts.set(home, (teamCounts.get(home) ?? 0) + 1);
    const required = req?.required_count ?? 0;
    return { position, required, assigned: ids.size, people: employees.filter(e => ids.has(e.id)), teamByEmployee, teamCounts, status: required ? (ids.size >= required ? "ok" : "danger") : "neutral" };
  }), [positions, week, shiftId, shift, segment, employees]);
  const zone = zones.find(z => z.position.id === selected);
  const visiblePeople = zone?.people.filter(e => !teamFilter || zone.teamByEmployee.get(e.id) === teamFilter) ?? [];
  const teamName = (id: string) => teams.find(t => t.id === id)?.name ?? "Chưa rõ tổ";
  const required = zones.reduce((sum, z) => sum + z.required, 0);
  const assigned = zones.reduce((sum, z) => sum + z.assigned, 0);
  const shortage = zones.reduce((sum, z) => sum + Math.max(0, z.required - z.assigned), 0);
  const coverage = required ? Math.round(100 * (required - shortage) / required) : null;
  return <>
    <div className="page-head" style={{ alignItems: "center" }}><h1 className="page-title" style={{ margin: 0 }}>Trung tâm vận hành</h1><div className="page-actions"><WeekNavigator weekStart={weekStart} onChange={setWeekStart} /><button className="btn btn--secondary" onClick={refreshAll} aria-label="Làm mới dữ liệu"><RefreshCw size={15} /></button></div></div>
    {error && <ErrorPanel message={error} onRetry={refreshAll} />}
    {countsLoading && !counts ? <LoadingPanel rows={2} /> : !error && <>
      <section className={styles.control}>
        <div className={`${styles.scene} ${detailOpen ? styles.sceneWithDetail : ""}`}>
          <div className={`${styles.metrics} ${detailOpen ? styles.metricsWithDetail : ""}`}>
            {[
              { label: "Nhân sự phân công", value: scheduleLoading && !week ? "…" : (required ? assigned : "—"), sub: "Đoạn ca đang chọn", icon: Users },
              { label: "Độ phủ định biên", value: scheduleLoading && !week ? "…" : (coverage === null ? "—" : coverage + "%"), sub: required ? `${required} suất yêu cầu` : (scheduleLoading ? "Đang tải lịch tuần…" : "Chưa có lịch công bố"), icon: Activity },
              { label: "Thiếu nhân sự", value: scheduleLoading && !week ? "…" : (required ? shortage : "—"), sub: "Theo vị trí công việc", icon: Wrench },
              { label: "Đơn nghỉ chờ duyệt", value: counts?.pending_leaves ?? "—", sub: `${counts?.pending_consents ?? 0} OT chờ phản hồi`, icon: ClipboardList },
            ].map(({ label, value, sub, icon: Icon }) => <div className={styles.metric} key={label}><div className={styles.metricIcon}><Icon size={20} /></div><div><div className={styles.metricLabel}>{label}</div><strong>{value}</strong><small>{sub}</small></div></div>)}
          </div>
          {scheduleLoading && !week ? <LoadingPanel rows={4} /> : <>
            <FactoryMap zones={zones} teams={teams} selected={detailOpen ? selected : ""} onSelect={id => { setSelected(id); setDetailOpen(true); }} motion={motion} />
            <div className={styles.legend}><span><i className={styles.green} />Đủ định biên</span><span><i className={styles.red} />Thiếu nhân sự</span><span><i className={styles.grey} />Chưa có lịch</span><button type="button" className={styles.motionToggle} aria-pressed={motion} onClick={() => setMotion(v => !v)} aria-label={motion ? "Tạm dừng chuyển động" : "Bật chuyển động"}>{motion ? <Pause size={13} /> : <Play size={13} />}<span>{motion ? "Tạm dừng" : "Chuyển động"}</span></button><Badge tone={week?.current_version ? "ok" : "neutral"}>{week?.current_version ? `Lịch v${week.current_version.number}` : "Chưa công bố"}</Badge></div>
          </>}
        </div>
        {detailOpen ? <aside className={styles.detail} aria-label="Chi tiết khu vực"><div className={styles.detailHead}><div className={styles.sceneTag}>CHI TIẾT KHU VỰC</div><button type="button" className={styles.closeDetail} aria-label="Đóng chi tiết khu vực" title="Thu gọn bảng chi tiết" onClick={() => setDetailOpen(false)}><X size={16} /></button></div>
          {zones.length > 1 && <div className={styles.zoneTabs} role="tablist" aria-label="Chọn khu vực">{zones.map(z => <button key={z.position.id} type="button" role="tab" aria-selected={z.position.id === selected} className={z.position.id === selected ? styles.zoneTabActive : styles.zoneTab} onClick={() => setSelected(z.position.id)}>{z.position.name}</button>)}</div>}
          <h2>{zone?.position.name ?? "Chọn vị trí"}</h2><p className={styles.subtitle}>{shift ? fmtDateTime(shift.starts_at) : (scheduleLoading ? "Đang tải chi tiết lịch…" : "Chưa sinh ca")}</p>
          <div className={styles.segment}>{[0, 1].map(i => <button key={i} className={segment === i ? styles.active : ""} onClick={() => setSegment(i)}>Đoạn {i + 1} · 6h</button>)}</div>
          <div className={styles.coverage}><span>Định biên</span><strong>{zone?.required ? `${zone.assigned} / ${zone.required}` : "—"}</strong><div><i style={{ width: zone?.required ? `${Math.min(100, zone.assigned / zone.required * 100)}%` : "0%" }} /></div></div>
          {zone && <Badge tone={zone.status === "ok" ? "ok" : zone.status === "danger" ? "danger" : "neutral"}>{zone.required ? (zone.status === "ok" ? "Đủ định biên" : `Thiếu ${zone.required - zone.assigned} người`) : "Chưa có lịch"}</Badge>}
          {teams.length > 0 && <div className={styles.detailTeams} aria-label="Lọc theo tổ sản xuất">{teams.map(team => <button key={team.id} type="button" aria-pressed={teamFilter === team.id} onClick={() => setTeamFilter(old => old === team.id ? "" : team.id)}>{team.code.replace(/^TEAM_/, "")}{week?.current_version && <strong>{zone?.teamCounts.get(team.id) ?? 0}</strong>}</button>)}</div>}
          <h3>Nhân viên được phân công{teamFilter ? ` · ${teamName(teamFilter)}` : ""}</h3>
          <div className={styles.people}>{visiblePeople.length ? visiblePeople.map(e => <div key={e.id} className={styles.person}><span>{e.name.slice(0, 1)}</span><div><b>{e.name}</b><small>{e.code} · {teamName(zone?.teamByEmployee.get(e.id) ?? e.team_id)}</small></div></div>) : <p className={styles.subtitle}>Chưa có phân công {teamFilter ? `của ${teamName(teamFilter)} ` : ""}trong đoạn ca này.</p>}</div>
          <Link className="btn btn--primary" href={`/manager/schedule?week=${weekStart}`}>Mở lịch phân công <ArrowRight size={16} /></Link>
          {canDraft && <Link className="btn btn--secondary" href="/manager/drafts">Quản lý bản nháp</Link>}
        </aside> : <button type="button" className={styles.reopenDetail} onClick={() => setDetailOpen(true)} aria-label="Mở bảng chi tiết khu vực"><PanelRightOpen size={15} /><span>Chi tiết khu vực</span>{zone && <em className={styles.reopenZone}>{zone.position.name}</em>}</button>}
      </section>
      <section className="panel"><div className="panel-head"><div><h2 className="panel-title">Các tổ sản xuất</h2><p className={styles.subtitle}>Tổ gốc của nhân viên · luân phiên giữa các ca và vị trí. Chọn tổ để lọc danh sách trên sơ đồ.</p></div>{teamFilter && <button type="button" className="btn btn--secondary btn--sm" onClick={() => setTeamFilter("")}>Tất cả tổ</button>}</div><div className={styles.teamGrid}>{teams.map(team => { const total = employees.filter(e => e.active && e.team_id === team.id).length; const scheduled = zones.reduce((n, z) => n + (z.teamCounts.get(team.id) ?? 0), 0); return <button key={team.id} type="button" aria-pressed={teamFilter === team.id} className={`${styles.teamCard} ${teamFilter === team.id ? styles.teamSelected : ""}`} onClick={() => { setTeamFilter(old => old === team.id ? "" : team.id); setDetailOpen(true); }}><span className={styles.teamIcon}><Users size={18} /></span><span><b>{team.name}</b><small>{total} thành viên</small></span><strong>{week?.current_version ? scheduled : "–"}<small>phân công</small></strong></button>; })}</div></section>
      <section className="panel"><div className="panel-head"><div><h2 className="panel-title">Lịch vận hành theo ca</h2><p className={styles.subtitle}>Chọn ca để xem sơ đồ bố trí nhân sự.</p></div><Calendar size={20} /></div><div className={styles.timeline}>{week?.shifts.length ? week.shifts.map((s: Shift) => <button key={s.id} className={s.id === shiftId ? styles.shiftActive : styles.shift} onClick={() => setShiftId(s.id)}>{s.shift_type === "day" ? <Sun size={18} /> : <Moon size={18} />}<b>{s.shift_type === "day" ? "Ca ngày" : "Ca đêm"}</b><small>{new Date(s.starts_at).toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", day: "2-digit", month: "2-digit" })}</small><span>{fmtHourRange(s.starts_at, s.ends_at)}</span></button>) : <p className={styles.subtitle}>{scheduleLoading ? "Đang tải danh sách ca…" : "Chưa có ca cho tuần này. Hãy khởi tạo ca trong mục thiết lập."}</p>}</div></section>
    </>}
  </>;
}

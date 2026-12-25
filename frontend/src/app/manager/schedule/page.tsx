"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, CheckCircle2, Layers, Lock, Moon, Plus, Search, Sun, AlertTriangle } from "lucide-react";
import { api, ApiError, type AnnualPlan } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Draft, Employee, LeaveRequest, Position, ScheduleWeek, Shift, Team } from "@/lib/types";
import { addDays, dowShort, fmtDay, fmtHourRange, fmtMinutes, fmtRange, shiftKindOf, type ShiftKindCode, weekDays, weekStartOf, ymdOf } from "@/lib/time";
import { Badge, Drawer, EmptyPanel, ErrorPanel, LoadingPanel, Segmented, WeekNavigator } from "@/components/ui";

function ScheduleContent() {
  const router = useRouter();
  const params = useSearchParams();
  const { user, toast } = useAuth();

  const initialWeek = params.get("week") || addDays(weekStartOf(new Date()), 7);
  const [weekStart, setWeekStart] = useState(initialWeek);
  const [annualPlans, setAnnualPlans] = useState<AnnualPlan[]>([]);
  const [moduleNames, setModuleNames] = useState<Map<string, string>>(new Map());
  const [annualId, setAnnualId] = useState("");
  const [mode, setMode] = useState<"published" | "draft">("published");
  const [selectedDraftId, setSelectedDraftId] = useState<string>("");

  const [weekData, setWeekData] = useState<ScheduleWeek | null>(null);
  const [activeDraft, setActiveDraft] = useState<Draft | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);

  const [teamFilter, setTeamFilter] = useState("");
  const [moduleFilter, setModuleFilter] = useState("");
  const [posFilter, setPosFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState<"" | ShiftKindCode>("");
  const [viewMode, setViewMode] = useState<"people" | "positions" | "grid">(() =>
    user?.role === "manager" ? "grid" : "people",
  );
  const [searchQuery, setSearchQuery] = useState("");

  const [openShiftId, setOpenShiftId] = useState<string | null>(params.get("shift"));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [wk, tm, ps, em, lv] = await Promise.all([
        api.scheduleWeek(weekStart),
        api.teams(),
        api.positions(),
        api.employees(),
        api.leaveRequests(),
      ]);
      setWeekData(wk);
      setTeams(tm.items);
      setPositions(ps.items);
      setEmployees(em.items);
      setLeaves(lv.items);
      if (wk.drafts.length > 0) {
        const nextDraftId = wk.drafts.some((d) => d.id === selectedDraftId) ? selectedDraftId : wk.drafts[0].id;
        setSelectedDraftId(nextDraftId);
        const detail = await api.draft(nextDraftId);
        setActiveDraft(detail);
      } else {
        setSelectedDraftId("");
        setActiveDraft(null);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [weekStart, selectedDraftId]);

  useEffect(() => {
    if (user?.role === "manager") {
      setViewMode((prev) => (prev === "people" ? "grid" : prev));
    }
  }, [user?.role]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    Promise.all([api.annualPlans(), api.modules()]).then(([plans, modules]) => {
      setAnnualPlans(plans);
      setModuleNames(new Map(modules.map((item) => [item.id, item.name])));
      setAnnualId(plans.find((plan) => plan.plan_year === Number(weekStart.slice(0, 4)))?.id ?? "");
    }).catch((e) => setError((e as Error).message));
  }, [weekStart]);

  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const posMap = useMemo(() => new Map(positions.map((p) => [p.id, p])), [positions]);
  const teamMap = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);

  const source = mode === "published" ? weekData?.current_version : activeDraft;
  const days = useMemo(() => weekDays(weekStart), [weekStart]);

  const shiftsByDay = useMemo(() => {
    const map = new Map<string, Shift[]>();
    days.forEach((d) => map.set(d, []));
    for (const s of weekData?.shifts ?? []) {
      if (moduleFilter && s.module_id !== moduleFilter) continue;
      if (typeFilter && shiftKindOf(s.starts_at, s.shift_type).code !== typeFilter) continue;
      const reqs = (source?.requirements ?? []).filter((r) => r.shift_id === s.id);
      if (teamFilter && !reqs.some((r) => r.team_id === teamFilter)) continue;
      if (posFilter && !reqs.some((r) => r.position_id === posFilter)) continue;
      const d = ymdOf(s.starts_at);
      if (map.has(d)) map.get(d)!.push(s);
    }
    return map;
  }, [days, weekData, source, typeFilter, teamFilter, moduleFilter, posFilter]);

  const openShift = weekData?.shifts.find((s) => s.id === openShiftId) ?? null;

  const shiftMap = useMemo(() => new Map((weekData?.shifts ?? []).map((s) => [s.id, s])), [weekData]);
  const reqMap = useMemo(() => new Map((source?.requirements ?? []).map((r) => [r.id, r])), [source]);

  const dailyCoverage = useMemo(() => {
    return days.map((day) => {
      const dayShifts = (weekData?.shifts ?? []).filter((s) => {
        if (ymdOf(s.starts_at) !== day) return false;
        if (moduleFilter && s.module_id !== moduleFilter) return false;
        if (typeFilter && shiftKindOf(s.starts_at, s.shift_type).code !== typeFilter) return false;
        return true;
      });
      const shiftIds = new Set(dayShifts.map((s) => s.id));
      const reqs = (source?.requirements ?? []).filter(
        (r) => shiftIds.has(r.shift_id) && (!teamFilter || r.team_id === teamFilter) && (!posFilter || r.position_id === posFilter),
      );
      const reqIds = new Set(reqs.map((r) => r.id));
      const required = reqs.reduce((sum, r) => sum + r.required_count, 0);
      const assigned = (source?.assignments ?? []).filter((a) => reqIds.has(a.requirement_id)).length;
      const missing = (source?.shortages ?? [])
        .filter((s) => shiftIds.has(s.shift_id) && (!posFilter || s.position_id === posFilter))
        .reduce((sum, s) => sum + s.missing_count, 0);
      return { day, required, assigned, missing };
    });
  }, [days, weekData, source, moduleFilter, typeFilter, teamFilter, posFilter]);

  const totalWeekRequired = dailyCoverage.reduce((s, d) => s + d.required, 0);
  const totalWeekMissing = dailyCoverage.reduce((s, d) => s + d.missing, 0);
  const weekCoveragePct = totalWeekRequired ? Math.round((100 * (totalWeekRequired - totalWeekMissing)) / totalWeekRequired) : 100;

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
        if (typeFilter && shiftKindOf(sh.starts_at, sh.shift_type).code !== typeFilter) return false;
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
              (r) => r.shift_id === sh.id && r.position_id === pos.id && (!teamFilter || r.team_id === teamFilter),
            );
            const required = reqs.reduce((s, r) => s + r.required_count, 0);
            if (required === 0) continue;
            const reqIds = new Set(reqs.map((r) => r.id));
            const assigned = (source?.assignments ?? []).filter((a) => reqIds.has(a.requirement_id)).length;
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
  }, [positions, posFilter, searchQuery, days, shiftsByDay, source, teamFilter]);

  const avatarTone = (name: string) => {
    const tones = [
      { bg: "#e8f1ff", fg: "#1d4ed8" },
      { bg: "#ecfdf5", fg: "#047857" },
      { bg: "#fef3c7", fg: "#b45309" },
      { bg: "#f3e8ff", fg: "#7e22ce" },
      { bg: "#ffe4e6", fg: "#be123c" },
    ];
    let h = 0;
    for (let i = 0; i < name.length; i += 1) h = (h * 31 + name.charCodeAt(i)) % tones.length;
    return tones[Math.abs(h) % tones.length];
  };

  const handleGenerateDefault = async () => {
    if (!annualId) return;
    if (busy) return;
    setBusy(true);
    try {
      const res = await api.generateWeekFromMonthly(annualId, weekStart);
      toast(`Đã tạo ${res.shift_count} ca và ${res.requirement_count} nhu cầu từ kế hoạch tháng.`, "success");
      await load();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateDraft = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const d = await api.createDraft(weekStart);
      toast(`Đã tạo bản nháp ${d.id}`, "success");
      router.push(`/manager/drafts/${d.id}`);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const shiftLeaves = (shift: Shift) =>
    leaves.filter((l) => {
      if (l.status === "rejected") return false;
      const overlapsShift = Date.parse(l.starts_at) < Date.parse(shift.ends_at) && Date.parse(shift.starts_at) < Date.parse(l.ends_at);
      if (!overlapsShift) return false;
      const assignedIds = new Set(
        (source?.assignments ?? [])
          .filter((a) => (source?.requirements ?? []).some((r) => r.id === a.requirement_id && r.shift_id === shift.id))
          .map((a) => a.employee_id),
      );
      return assignedIds.has(l.employee_id) || l.affected.some((af) => af.shift_id === shift.id);
    });

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Lịch phân công 7 ngày</div>
          <h1 className="page-title">Lịch tuần</h1>
        </div>
        <div className="page-actions">
          <WeekNavigator weekStart={weekStart} onChange={setWeekStart} />
          <select
            className="select"
            style={{ width: "auto", minWidth: 164, minHeight: 32, padding: "4px 32px 4px 12px", fontSize: 12.5 }}
            aria-label="Module lập lịch"
            value={annualId}
            onChange={(e) => setAnnualId(e.target.value)}
          >
            <option value="">Chọn module</option>
            {annualPlans.filter((plan) => plan.plan_year === Number(weekStart.slice(0, 4))).map((plan) => (
              <option key={plan.id} value={plan.id}>{moduleNames.get(plan.module_id ?? "") ?? "Module"}</option>
            ))}
          </select>
          <button type="button" className="btn btn--secondary btn--sm" disabled={busy || !annualId} onClick={handleGenerateDefault}>Sinh lịch từ tháng</button>
          {activeDraft ? (
            <Link href={`/manager/drafts/${activeDraft.id}`} className="btn btn--primary btn--sm">
              Mở bản nháp <ArrowRight size={14} />
            </Link>
          ) : (
            <button type="button" className="btn btn--primary btn--sm" disabled={busy || !weekData?.shifts.length} onClick={handleCreateDraft}>
              <Layers size={14} /> Tạo bản nháp
            </button>
          )}
        </div>
      </div>

      {/* Controls Strip */}
      <section className="panel">
        <div className="panel-body" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <Segmented
              value={mode}
              onChange={setMode}
              dark
              options={[
                { value: "published", label: weekData?.current_version ? `Đang công bố (v${weekData.current_version.number})` : "Đang công bố" },
                { value: "draft", label: "Bản nháp", count: weekData?.drafts.length ?? 0 },
              ]}
            />
            {mode === "draft" && (weekData?.drafts.length ?? 0) > 1 && (
              <select
                className="select"
                style={{ width: "auto", minHeight: 36 }}
                value={selectedDraftId}
                onChange={async (e) => {
                  const id = e.target.value;
                  setSelectedDraftId(id);
                  const d = await api.draft(id);
                  setActiveDraft(d);
                }}
              >
                {weekData?.drafts.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.id} · rev {d.revision} {d.stale ? "(cũ)" : ""}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Segmented
              value={viewMode}
              onChange={setViewMode}
              options={[
                { value: "people", label: "Theo nhân sự" },
                { value: "positions", label: "Theo vị trí" },
                { value: "grid", label: "Lưới ca" },
              ]}
            />
            <div style={{ position: "relative", width: 170 }}>
              <Search size={14} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--text-4)", pointerEvents: "none" }} />
              <input
                type="text"
                className="input"
                style={{ minHeight: 36, height: 36, paddingLeft: 30, fontSize: 12.5 }}
                placeholder="Tìm nhân sự / vị trí…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Tìm nhân sự hoặc vị trí"
              />
            </div>
            <select className="select" style={{ width: 126, minHeight: 36 }} value={teamFilter} onChange={(e) => setTeamFilter(e.target.value)} aria-label="Lọc theo tổ">
              <option value="">Tất cả tổ</option>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
            <select className="select" style={{ width: 150, minHeight: 36 }} value={posFilter} onChange={(e) => setPosFilter(e.target.value)} aria-label="Lọc theo vị trí">
              <option value="">Tất cả vị trí</option>
              {positions.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <select className="select" style={{ width: 150, minHeight: 36 }} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as "" | ShiftKindCode)} aria-label="Lọc theo loại ca">
              <option value="">Tất cả ca</option>
              <option value="M">Ca sáng (M)</option>
              <option value="A">Ca chiều (A)</option>
              <option value="N">Ca đêm (N)</option>
            </select>
          </div>
        </div>

        {error ? (
          <div className="panel-body">
            <ErrorPanel message={error} onRetry={load} />
          </div>
        ) : loading ? (
          <div className="panel-body">
            <LoadingPanel rows={4} />
          </div>
        ) : !weekData?.shifts.length ? (
          <div className="panel-body" style={{ padding: "36px 22px", textAlign: "center" }}>
            <div style={{ fontWeight: 650, fontSize: 15.5 }}>Tuần này chưa có ca làm việc</div>
            <p style={{ color: "var(--text-2)", fontSize: 13.5, marginTop: 4 }}>
              Chọn module và sinh ca từ kế hoạch tháng để bắt đầu lập lịch tuần.
            </p>
            <div style={{ marginTop: 14, display: "inline-flex", gap: 8 }}>
              <button type="button" className="btn btn--primary btn--sm" disabled={busy || !annualId} onClick={handleGenerateDefault}>
                <Plus size={14} /> Sinh lịch tuần
              </button>
            </div>
          </div>
        ) : mode === "published" && !weekData.current_version ? (
          <div className="panel-body" style={{ padding: "36px 22px", textAlign: "center" }}>
            <div style={{ fontWeight: 650, fontSize: 15.5 }}>Tuần này chưa có lịch công bố</div>
            <p style={{ color: "var(--text-2)", fontSize: 13.5, marginTop: 4 }}>
              Tuần đã có {weekData.shifts.length} ca. Chuyển sang Bản nháp hoặc tạo bản nháp mới để chạy tối ưu và công bố.
            </p>
            <div style={{ marginTop: 14 }}>
              <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={handleCreateDraft}>
                <Layers size={14} /> Tạo bản nháp mới
              </button>
            </div>
          </div>
        ) : mode === "draft" && !activeDraft ? (
          <div className="panel-body" style={{ padding: "36px 22px", textAlign: "center" }}>
            <div style={{ fontWeight: 650, fontSize: 15.5 }}>Tuần này chưa có bản nháp nào đang mở</div>
            <p style={{ color: "var(--text-2)", fontSize: 13.5, marginTop: 4 }}>
              Tạo bản nháp từ lịch hiện hành để chỉnh định biên, tái lập lịch hoặc chạy tối ưu.
            </p>
            <div style={{ marginTop: 14 }}>
              <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={handleCreateDraft}>
                <Layers size={14} /> Tạo bản nháp
              </button>
            </div>
          </div>
        ) : viewMode === "grid" ? (
          <div className="week-grid">
            {days.map((day, idx) => {
              const dayShifts = shiftsByDay.get(day) ?? [];
              const [, m, d] = day.split("-");
              return (
                <div key={day} className="week-col">
                  <div className="week-col__head">
                    <span style={{ fontWeight: 650, fontSize: 13 }}>{dowShort(idx + 1)}</span>
                    <span className="tabular" style={{ fontSize: 12, color: "var(--text-3)" }}>
                      {d}/{m}
                    </span>
                  </div>
                  <div className="week-col__body">
                    {dayShifts.length === 0 ? (
                      <div style={{ fontSize: 12, color: "var(--text-4)", padding: "8px 4px" }}>Không có ca phù hợp bộ lọc</div>
                    ) : (
                      dayShifts.map((shift) => {
                        const reqs = (source?.requirements ?? []).filter(
                          (r) => r.shift_id === shift.id && (!teamFilter || r.team_id === teamFilter) && (!posFilter || r.position_id === posFilter),
                        );
                        const reqIds = new Set(reqs.map((r) => r.id));
                        const asgs = (source?.assignments ?? []).filter((a) => reqIds.has(a.requirement_id));
                        const shs = (source?.shortages ?? []).filter((s) => s.shift_id === shift.id && (!posFilter || s.position_id === posFilter));
                        const need = reqs.reduce((n, r) => n + r.required_count, 0);
                        const teamLabel = [...new Set(reqs.map((r) => teamMap.get(r.team_id)?.code))].filter(Boolean).join("+");
                        const hasPendingLeave = shiftLeaves(shift).some((l) => l.status === "pending");
                        const locked = Date.parse(shift.starts_at) <= Date.now();
                        return (
                          <button
                            key={shift.id}
                            type="button"
                            className={`shift-tile ${shiftKindOf(shift.starts_at, shift.shift_type).code === "N" ? "shift-tile--night" : ""} ${shs.length > 0 ? "shift-tile--short" : ""}`}
                            onClick={() => setOpenShiftId(shift.id)}
                          >
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, fontWeight: 650 }}>
                                {shiftKindOf(shift.starts_at, shift.shift_type).code === "N" ? <Moon size={13} /> : <Sun size={13} />}
                                {shiftKindOf(shift.starts_at, shift.shift_type).label} ({shiftKindOf(shift.starts_at, shift.shift_type).code})
                              </span>
                              <span className="mono" style={{ fontSize: 11, color: "var(--text-3)" }}>
                                {shift.module_id ? moduleNames.get(shift.module_id) ?? "Module" : "Chưa gán module"} · Tổ {teamLabel || "–"}
                              </span>
                            </div>

                            <div className="tabular" style={{ fontSize: 11.5, color: "var(--text-2)" }}>
                              {fmtRange(shift.starts_at, shift.ends_at)}
                            </div>

                            <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap", marginTop: 2 }}>
                              <Badge tone={shs.length > 0 ? "danger" : "ok"}>
                                {asgs.length}/{need} lượt
                              </Badge>
                              {hasPendingLeave && <Badge tone="warn">Có đơn nghỉ</Badge>}
                              {locked && (
                                <Badge tone="neutral">
                                  <Lock size={10} /> Khóa
                                </Badge>
                              )}
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="tl-wrap">
            <div className="tl-meta-bar">
              <span className="tl-meta-title">
                {viewMode === "people" ? `NHÂN SỰ (${peopleRows.length})` : `VỊ TRÍ CÔNG VIỆC (${positionRows.length})`}
              </span>
              <div className="tl-legend">
                <span><i className="tl-swatch tl-swatch--day" />Ca sáng (M)</span>
                <span><i className="tl-swatch tl-swatch--day" />Ca chiều (A)</span>
                <span><i className="tl-swatch tl-swatch--night" />Ca đêm (N)</span>
                <span><i className="tl-swatch tl-swatch--short" />Thiếu định biên</span>
              </div>
            </div>

            <div className="tl-scroll">
              <div className="tl-grid">
                {/* Header */}
                <div className="tl-head-corner">
                  {viewMode === "people" ? "Nhân sự · Giờ tuần" : "Vị trí · Định biên"}
                </div>
                {days.map((day, idx) => {
                  const [, m, d] = day.split("-");
                  const isToday = day === ymdOf(new Date());
                  return (
                    <div key={day} className={`tl-head-day ${isToday ? "tl-head-day--today" : ""}`}>
                      <span>{dowShort(idx + 1)}</span>
                      <strong className="tabular">{d}/{m}</strong>
                    </div>
                  );
                })}

                {/* Coverage Summary Row */}
                <div className="tl-cov-label">
                  <span className={`tl-cov-icon ${totalWeekMissing > 0 ? "tl-cov-icon--warn" : ""}`}>
                    <CheckCircle2 size={14} />
                  </span>
                  <div>
                    <div style={{ fontWeight: 650, fontSize: 12.5, color: "var(--text)" }}>
                      {totalWeekMissing === 0 ? "Đủ định biên" : `Thiếu ${totalWeekMissing} lượt`}
                    </div>
                    <div className="tabular" style={{ fontSize: 11, color: "var(--text-3)" }}>
                      Độ phủ {weekCoveragePct}% · {totalWeekRequired} suất
                    </div>
                  </div>
                </div>
                {dailyCoverage.map((cov) => (
                  <div key={cov.day} className={`tl-cov-cell ${cov.missing > 0 ? "tl-cov-cell--short" : ""}`}>
                    {cov.required === 0 ? (
                      <span style={{ color: "var(--text-4)", fontSize: 11 }}>—</span>
                    ) : cov.missing > 0 ? (
                      <span className="tl-cov-pill tl-cov-pill--short">Thiếu {cov.missing}</span>
                    ) : (
                      <span className="tl-cov-pill tl-cov-pill--ok">Đủ {cov.assigned}/{cov.required}</span>
                    )}
                  </div>
                ))}

                {/* Rows: People or Positions */}
                {viewMode === "people" ? (
                  peopleRows.length === 0 ? (
                    <div className="tl-empty-row">Không có nhân sự phù hợp bộ lọc.</div>
                  ) : (
                    peopleRows.map(({ employee, teamName, totalHours, byDay }) => {
                      const tone = avatarTone(employee.name);
                      const initials = employee.name.split(" ").slice(-2).map((w) => w[0]).join("").toUpperCase();
                      return (
                        <React.Fragment key={employee.id}>
                          <div className="tl-row-label">
                            <span className="tl-avatar" style={{ background: tone.bg, color: tone.fg }}>
                              {initials}
                            </span>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div className="tl-row-name">{employee.name}</div>
                              <div className="tl-row-sub tabular">{teamName} · {totalHours}h / 48h</div>
                              <div
                                style={{
                                  height: 4,
                                  borderRadius: 999,
                                  background: "var(--track)",
                                  marginTop: 4,
                                  overflow: "hidden",
                                }}
                                aria-hidden="true"
                              >
                                <div
                                  style={{
                                    height: "100%",
                                    width: `${Math.min(100, (totalHours / 48) * 100)}%`,
                                    borderRadius: 999,
                                    background: totalHours > 48 ? "var(--heat)" : totalHours >= 36 ? "var(--ok)" : "var(--primary)",
                                  }}
                                />
                              </div>
                            </div>
                          </div>
                          {days.map((day) => {
                            const dayAsgs = byDay.get(day) ?? [];
                            return (
                              <div key={day} className="tl-cell">
                                {dayAsgs.map((a) => {
                                  const shiftKind = shiftKindOf(a.shift.starts_at, a.shift.shift_type);
                                  const isNight = shiftKind.code === "N";
                                  return (
                                    <button
                                      key={a.id}
                                      type="button"
                                      className={`tl-pill ${isNight ? "tl-pill--night" : "tl-pill--day"}`}
                                      onClick={() => setOpenShiftId(a.shift.id)}
                                      title={`${shiftKind.label} (${shiftKind.code}) · ${a.positionName} · ${fmtHourRange(a.start, a.end)}`}
                                    >
                                      <span className="tl-pill__title">{shiftKind.label} ({shiftKind.code}) · {a.positionName}</span>
                                      <span className="tl-pill__time tabular">{fmtHourRange(a.start, a.end)}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            );
                          })}
                        </React.Fragment>
                      );
                    })
                  )
                ) : positionRows.length === 0 ? (
                  <div className="tl-empty-row">Không có vị trí phù hợp bộ lọc.</div>
                ) : (
                  positionRows.map(({ position, totalReq, totalAsg, byDay }) => (
                    <React.Fragment key={position.id}>
                      <div className="tl-row-label">
                        <div style={{ minWidth: 0 }}>
                          <div className="tl-row-name">{position.name}</div>
                          <div className="tl-row-sub tabular">{totalAsg}/{totalReq} lượt tuần</div>
                        </div>
                      </div>
                      {days.map((day) => {
                        const cells = byDay.get(day) ?? [];
                        return (
                          <div key={day} className="tl-cell">
                            {cells.map((c) => {
                              const shiftKind = shiftKindOf(c.shift.starts_at, c.shift.shift_type);
                              const isNight = shiftKind.code === "N";
                              const isShort = c.missing > 0;
                              return (
                                <button
                                  key={c.shift.id}
                                  type="button"
                                  className={`tl-pill ${isShort ? "tl-pill--short" : isNight ? "tl-pill--night" : "tl-pill--day"}`}
                                  onClick={() => setOpenShiftId(c.shift.id)}
                                >
                                  <span className="tl-pill__title">
                                    {shiftKind.label} ({shiftKind.code}) · {c.assigned}/{c.required}
                                  </span>
                                  <span className="tl-pill__time tabular">
                                    {isShort ? `Thiếu ${c.missing}` : fmtHourRange(c.shift.starts_at, c.shift.ends_at)}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        );
                      })}
                    </React.Fragment>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      <style jsx>{`
        .tl-wrap {
          border-top: 1px solid var(--hairline);
        }
        .tl-meta-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          flex-wrap: wrap;
          padding: 10px 18px;
          background: var(--surface-muted);
          border-bottom: 1px solid var(--hairline);
        }
        .tl-meta-title {
          font-size: 11px;
          font-weight: 700;
          letter-spacing: 0.05em;
          color: var(--text-3);
        }
        .tl-legend {
          display: flex;
          align-items: center;
          gap: 14px;
          font-size: 11.5px;
          color: var(--text-2);
        }
        .tl-legend span {
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .tl-swatch {
          width: 11px;
          height: 11px;
          border-radius: 3px;
          display: inline-block;
        }
        .tl-swatch--day {
          background: #ffffff;
          border: 1px solid var(--hairline-strong);
        }
        .tl-swatch--night {
          background: #1e293b;
        }
        .tl-swatch--short {
          background: #fef2f2;
          border: 1px dashed #dc2626;
        }
        .tl-scroll {
          overflow-x: auto;
        }
        .tl-grid {
          display: grid;
          grid-template-columns: 210px repeat(7, minmax(126px, 1fr));
          min-width: 1090px;
        }
        .tl-head-corner {
          position: sticky;
          left: 0;
          z-index: 3;
          background: var(--surface);
          border-bottom: 1px solid var(--hairline);
          border-right: 1px solid var(--hairline);
          padding: 10px 16px;
          font-size: 11.5px;
          font-weight: 600;
          color: var(--text-3);
          display: flex;
          align-items: center;
        }
        .tl-head-day {
          padding: 9px 10px;
          border-bottom: 1px solid var(--hairline);
          border-right: 1px solid var(--hairline);
          background: var(--surface);
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          font-size: 12px;
          color: var(--text-2);
        }
        .tl-head-day:last-of-type {
          border-right: 0;
        }
        .tl-head-day strong {
          font-size: 12px;
          color: var(--text);
        }
        .tl-head-day--today {
          background: var(--primary-tint);
          color: var(--primary);
        }
        .tl-head-day--today strong {
          color: var(--primary);
        }
        .tl-cov-label {
          position: sticky;
          left: 0;
          z-index: 2;
          background: #f8fafc;
          border-bottom: 1px solid var(--hairline);
          border-right: 1px solid var(--hairline);
          padding: 10px 16px;
          display: flex;
          align-items: center;
          gap: 9px;
        }
        .tl-cov-icon {
          width: 24px;
          height: 24px;
          border-radius: 999px;
          background: var(--ok-bg);
          color: var(--ok);
          display: grid;
          place-items: center;
          flex-shrink: 0;
        }
        .tl-cov-icon--warn {
          background: var(--danger-bg);
          color: var(--danger);
        }
        .tl-cov-cell {
          padding: 8px;
          border-bottom: 1px solid var(--hairline);
          border-right: 1px solid var(--hairline);
          background: #f8fafc;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .tl-cov-pill {
          font-size: 11px;
          font-weight: 600;
          padding: 3px 8px;
          border-radius: 6px;
          font-variant-numeric: tabular-nums;
        }
        .tl-cov-pill--ok {
          background: var(--ok-bg);
          color: var(--ok);
        }
        .tl-cov-pill--short {
          background: #fef2f2;
          color: var(--danger);
          border: 1px dashed rgba(220, 38, 38, 0.4);
        }
        .tl-row-label {
          position: sticky;
          left: 0;
          z-index: 2;
          background: var(--surface);
          border-bottom: 1px solid var(--hairline);
          border-right: 1px solid var(--hairline);
          padding: 10px 14px;
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
        }
        .tl-avatar {
          width: 28px;
          height: 28px;
          border-radius: 999px;
          display: grid;
          place-items: center;
          font-size: 11px;
          font-weight: 700;
          flex-shrink: 0;
        }
        .tl-row-name {
          font-size: 13px;
          font-weight: 600;
          color: var(--text);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .tl-row-sub {
          font-size: 11px;
          color: var(--text-3);
          margin-top: 1px;
        }
        .tl-cell {
          padding: 6px;
          border-bottom: 1px solid var(--hairline);
          border-right: 1px solid var(--hairline);
          display: flex;
          flex-direction: column;
          gap: 5px;
          min-height: 54px;
          background: var(--surface);
        }
        .tl-pill {
          width: 100%;
          text-align: left;
          border-radius: 8px;
          padding: 6px 8px;
          cursor: pointer;
          display: flex;
          flex-direction: column;
          gap: 2px;
          transition: transform 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
        }
        .tl-pill:hover {
          transform: translateY(-1px);
          box-shadow: var(--sh-panel);
        }
        .tl-pill--day {
          background: var(--surface-muted);
          border: 1px solid var(--hairline-strong);
          color: var(--text);
        }
        .tl-pill--day:hover {
          border-color: var(--primary);
          background: var(--hover);
        }
        .tl-pill--night {
          background: #1e293b;
          border: 1px solid #0f172a;
          color: #f8fafc;
        }
        .tl-pill--night .tl-pill__time {
          color: #cbd5e1;
        }
        .tl-pill--short {
          background: #fef2f2;
          border: 1px dashed rgba(220, 38, 38, 0.55);
          color: #991b1b;
        }
        .tl-pill--short .tl-pill__time {
          color: #dc2626;
        }
        .tl-pill__title {
          font-size: 11.5px;
          font-weight: 600;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .tl-pill__time {
          font-size: 10.5px;
          color: var(--text-3);
        }
        .tl-empty-row {
          grid-column: 1 / -1;
          padding: 28px;
          text-align: center;
          color: var(--text-3);
          font-size: 13px;
        }
      `}</style>

      {/* Drawer chi tiết ca */}
      <Drawer
        open={!!openShift}
        onClose={() => setOpenShiftId(null)}
        title={openShift ? `${shiftKindOf(openShift.starts_at, openShift.shift_type).label} (${shiftKindOf(openShift.starts_at, openShift.shift_type).code}) · ${openShift.code}` : ""}
        subtitle={openShift ? fmtRange(openShift.starts_at, openShift.ends_at) : ""}
        footer={
          openShift && (
            <>
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => setOpenShiftId(null)}>
                Đóng
              </button>
              {activeDraft ? (
                <Link href={`/manager/drafts/${activeDraft.id}`} className="btn btn--primary btn--sm">
                  Mở trong bản nháp <ArrowRight size={14} />
                </Link>
              ) : (
                <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={handleCreateDraft}>
                  Tạo bản nháp chỉnh sửa
                </button>
              )}
            </>
          )
        }
      >
        {openShift && source && (
          <>
            {Date.parse(openShift.starts_at) <= Date.now() && (
              <div className="banner banner--info">
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <Lock size={15} />
                  <span>Ca này đã bắt đầu và đang ở trạng thái khóa khi tái lập lịch.</span>
                </div>
              </div>
            )}

            {/* Khoảng thiếu người */}
            {source.shortages.filter((s) => s.shift_id === openShift.id).length > 0 && (
              <div className="banner banner--danger">
                <div style={{ display: "flex", gap: 8 }}>
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <div style={{ fontWeight: 650 }}>Khoảng thiếu nhân sự</div>
                    {source.shortages
                      .filter((s) => s.shift_id === openShift.id)
                      .map((s, i) => (
                        <div key={i} style={{ marginTop: 2 }}>
                          Thiếu <strong>{s.missing_count}</strong> {posMap.get(s.position_id)?.name.toLowerCase()} từ{" "}
                          <span className="tabular">{fmtHourRange(s.starts_at, s.ends_at).replace("–", " đến ")}</span>
                        </div>
                      ))}
                  </div>
                </div>
              </div>
            )}

            {/* Định biên và người được phân công */}
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {source.requirements
                .filter((r) => r.shift_id === openShift.id)
                .map((req) => {
                  const pos = posMap.get(req.position_id);
                  const tm = teamMap.get(req.team_id);
                  const asgs = source.assignments.filter((a) => a.requirement_id === req.id);
                  return (
                    <div key={req.id} className="panel" style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}>
                      <div className="panel-head" style={{ padding: "12px 16px" }}>
                        <div>
                          <div style={{ fontWeight: 650, fontSize: 14 }}>{pos?.name}</div>
                          <div style={{ fontSize: 12, color: "var(--text-3)" }}>
                            Phụ trách: {tm?.name} · Định biên: {req.required_count} người
                          </div>
                        </div>
                        <Badge tone="neutral">{asgs.length} phân công</Badge>
                      </div>
                      {asgs.length === 0 ? (
                        <div className="panel-body" style={{ padding: "12px 16px", fontSize: 13, color: "var(--danger)" }}>
                          Chưa có người được phân công.
                        </div>
                      ) : (
                        asgs.map((a) => {
                          const emp = empMap.get(a.employee_id);
                          const isSplit = a.starts_at !== openShift.starts_at || a.ends_at !== openShift.ends_at;
                          return (
                            <div key={a.id} className="panel-row" style={{ padding: "11px 16px" }}>
                              <div>
                                <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                                  {emp?.name ?? a.employee_id}{" "}
                                  <span className="mono" style={{ fontSize: 12, color: "var(--text-3)" }}>
                                    {emp?.code}
                                  </span>
                                </div>
                                <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)" }}>
                                  {fmtRange(a.starts_at, a.ends_at)}
                                </div>
                              </div>
                              <div style={{ display: "flex", gap: 5, flexWrap: "wrap", justifyContent: "flex-end" }}>
                                {isSplit && <Badge tone="accent">Chia ca</Badge>}
                                {a.overtime_minutes > 0 && (
                                  <Badge tone={a.consent_status === "approved" ? "ok" : "warn"}>
                                    OT {fmtMinutes(a.overtime_minutes)}
                                  </Badge>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  );
                })}
            </div>

            {/* Đơn nghỉ liên quan */}
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 650, color: "var(--text-3)", textTransform: "uppercase" }}>
                Đơn nghỉ liên quan
              </div>
              {shiftLeaves(openShift).length === 0 ? (
                <div style={{ fontSize: 13, color: "var(--text-3)" }}>Không có đơn nghỉ trùng ca này.</div>
              ) : (
                shiftLeaves(openShift).map((l) => (
                  <div key={l.id} className="panel" style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}>
                    <div className="panel-row" style={{ padding: "12px 16px" }}>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                          {empMap.get(l.employee_id)?.name} ·{" "}
                          <Badge tone={l.status === "pending" ? "warn" : "ok"}>
                            {l.status === "pending" ? "Chờ duyệt" : "Đã duyệt"}
                          </Badge>
                        </div>
                        <div style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 2 }}>
                          {fmtRange(l.starts_at, l.ends_at)} · {l.reason}
                        </div>
                      </div>
                      <Link href={`/manager/leave?id=${l.id}`} className="btn btn--secondary btn--sm">
                        Mở đơn
                      </Link>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </Drawer>
    </>
  );
}

export default function ManagerSchedulePage() {
  return (
    <Suspense fallback={<LoadingPanel rows={4} />}>
      <ScheduleContent />
    </Suspense>
  );
}

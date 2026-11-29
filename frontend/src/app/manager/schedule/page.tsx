"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Layers, Moon, Plus, Sun, Lock, AlertTriangle } from "lucide-react";
import { api, ApiError, type AnnualPlan } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Draft, Employee, LeaveRequest, Position, ScheduleWeek, Shift, Team } from "@/lib/types";
import { addDays, dowShort, fmtDay, fmtHourRange, fmtMinutes, fmtRange, weekDays, weekStartOf, ymdOf } from "@/lib/time";
import { Badge, Drawer, EmptyPanel, ErrorPanel, LoadingPanel, Segmented, WeekNavigator } from "@/components/ui";

function ScheduleContent() {
  const router = useRouter();
  const params = useSearchParams();
  const { toast } = useAuth();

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
  const [typeFilter, setTypeFilter] = useState<"" | "day" | "night">("");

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
      if (typeFilter && s.shift_type !== typeFilter) continue;
      const reqs = (source?.requirements ?? []).filter((r) => r.shift_id === s.id);
      if (teamFilter && !reqs.some((r) => r.team_id === teamFilter)) continue;
      if (posFilter && !reqs.some((r) => r.position_id === posFilter)) continue;
      const d = ymdOf(s.starts_at);
      if (map.has(d)) map.get(d)!.push(s);
    }
    return map;
  }, [days, weekData, source, typeFilter, teamFilter, moduleFilter, posFilter]);

  const openShift = weekData?.shifts.find((s) => s.id === openShiftId) ?? null;

  const handleGenerateDefault = async () => {
    if (!annualId) return;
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
            <select className="select" style={{ width: 160, minHeight: 36 }} value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)} aria-label="Lọc theo module"><option value="">Tất cả module</option>{Array.from(moduleNames.entries()).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
            <select className="select" style={{ width: 132, minHeight: 36 }} value={teamFilter} onChange={(e) => setTeamFilter(e.target.value)} aria-label="Lọc theo tổ">
              <option value="">Tất cả tổ</option>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
            <select className="select" style={{ width: 168, minHeight: 36 }} value={posFilter} onChange={(e) => setPosFilter(e.target.value)} aria-label="Lọc theo vị trí">
              <option value="">Tất cả vị trí</option>
              {positions.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <select className="select" style={{ width: 128, minHeight: 36 }} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as "" | "day" | "night")} aria-label="Lọc theo loại ca">
              <option value="">Ngày & Đêm</option>
              <option value="day">Ca ngày</option>
              <option value="night">Ca đêm</option>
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
                <Plus size={14} /> Sinh lịch từ tháng
              </button>
              <Link href={`/manager/setup?week=${weekStart}`} className="btn btn--secondary btn--sm">
                Tùy chỉnh mẫu ca
              </Link>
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
        ) : (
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
                            className={`shift-tile ${shift.shift_type === "night" ? "shift-tile--night" : ""} ${shs.length > 0 ? "shift-tile--short" : ""}`}
                            onClick={() => setOpenShiftId(shift.id)}
                          >
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, fontWeight: 650 }}>
                                {shift.shift_type === "night" ? <Moon size={13} /> : <Sun size={13} />}
                                {shift.shift_type === "night" ? "Ca đêm" : "Ca ngày"}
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
        )}
      </section>

      {/* Drawer chi tiết ca */}
      <Drawer
        open={!!openShift}
        onClose={() => setOpenShiftId(null)}
        title={openShift ? `${openShift.shift_type === "night" ? "Ca đêm" : "Ca ngày"} · ${openShift.code}` : ""}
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

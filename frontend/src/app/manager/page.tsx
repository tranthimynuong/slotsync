"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowRight, Calendar, FileText, Layers, Moon, Plus, Sun } from "lucide-react";
import { api, type DashboardData } from "@/lib/api";
import type { ScheduleWeek } from "@/lib/types";
import { addDays, dowShort, fmtDateTime, fmtDay, fmtHourRange, fmtRange, vnParts, weekDays, weekStartOf, ymdOf } from "@/lib/time";
import { Badge, ErrorPanel, LoadingPanel, RadialGauge, WeekNavigator, WeeklyBarChart } from "@/components/ui";

export default function ManagerOverviewPage() {
  // Mặc định mở tuần tình huống (tuần tới) để thấy ngay luồng ca bảo trì đêm thứ Tư
  const [weekStart, setWeekStart] = useState(() => addDays(weekStartOf(new Date()), 7));
  const [data, setData] = useState<DashboardData | null>(null);
  const [weekData, setWeekData] = useState<ScheduleWeek | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dash, wk] = await Promise.all([api.dashboard(weekStart), api.scheduleWeek(weekStart)]);
      setData(dash);
      setWeekData(wk);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [weekStart]);

  useEffect(() => {
    load();
  }, [load]);

  const metrics = useMemo(() => {
    const days = weekDays(weekStart);
    const shifts = weekData?.shifts ?? [];
    const reqs = weekData?.current_version?.requirements ?? [];
    const assigns = weekData?.current_version?.assignments ?? [];

    const totalShifts = shifts.length;
    const totalReqSlots = reqs.reduce((sum, r) => sum + r.required_count, 0);
    const totalAssigned = assigns.length;

    const shortageCount = data?.shortage_count ?? 0;
    const effectiveTotal = Math.max(totalReqSlots, totalAssigned + shortageCount, 1);
    const coveredSlots = Math.max(0, effectiveTotal - shortageCount);
    const coveragePct = totalShifts === 0 ? 0 : Math.min(100, Math.round((coveredSlots / effectiveTotal) * 100));

    // Per-day breakdown for 7-day bar chart
    const dailyChart = days.map((ymd) => {
      const dayShifts = shifts.filter((s) => ymdOf(s.starts_at) === ymd);
      const dayShiftIds = new Set(dayShifts.map((s) => s.id));
      const dayReqs = reqs.filter((r) => dayShiftIds.has(r.shift_id));
      const dayReqIds = new Set(dayReqs.map((r) => r.id));
      const dayAssigns = assigns.filter((a) => dayReqIds.has(a.requirement_id));

      const required = dayReqs.reduce((acc, r) => acc + r.required_count, 0) || dayShifts.length;
      const assigned = dayAssigns.length;
      const hasShortage =
        (data?.tasks ?? []).some((t) => (t.kind === "shortage" || t.kind === "published_shortage") && t.starts_at && ymdOf(t.starts_at) === ymd) ||
        (required > 0 && assigned < required);

      const parts = vnParts(`${ymd}T12:00:00+07:00`);
      return {
        key: ymd,
        label: dowShort(parts.dow),
        subLabel: `${String(parts.d).padStart(2, "0")}/${String(parts.m).padStart(2, "0")}`,
        assigned,
        required,
        hasShortage,
      };
    });

    const fullShifts = Math.max(0, totalShifts - shortageCount);
    const featuredShifts = shifts.slice(0, 5);
    const shortageTasks = (data?.tasks ?? []).filter(
      (t) => t.kind === "shortage" || t.kind === "published_shortage" || t.kind === "leave_conflict",
    );

    return {
      totalShifts,
      totalReqSlots,
      totalAssigned,
      coveredSlots,
      coveragePct,
      dailyChart,
      fullShifts,
      featuredShifts,
      shortageTasks,
    };
  }, [weekStart, weekData, data]);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Điều hành ca sản xuất 24/7</div>
          <h1 className="page-title">Tổng quan tuần làm việc</h1>
          <p className="page-sub">
            Theo dõi độ phủ định biên, ca thiếu người, đơn nghỉ chờ duyệt và trạng thái bản nháp cho tuần đang xem.
          </p>
        </div>
        <div className="page-actions">
          <WeekNavigator weekStart={weekStart} onChange={setWeekStart} />
          <Link href={`/manager/schedule?week=${weekStart}`} className="btn btn--primary">
            <Calendar size={15} /> Mở lịch tuần
          </Link>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading || !data ? (
        <LoadingPanel rows={6} />
      ) : (
        <>
          {/* 1. Floating Bento KPI Row (LeaseFlow style — 3 crisp white + 1 Lime highlight) */}
          <section className="kpi-grid" aria-label="Chỉ số tuần đang xem">
            <div className="kpi-card">
              <div className="kpi-label">
                <span>Lịch công bố</span>
                <Badge tone={data.published ? "ok" : "neutral"}>
                  {data.published ? "Đang áp dụng" : "Chưa công bố"}
                </Badge>
              </div>
              <div className="kpi-bottom">
                <span className="kpi-value">{data.published ? `v${data.published.number}` : "—"}</span>
                <span className="kpi-meta">
                  {data.published ? fmtDateTime(data.published.published_at) : data.has_shifts ? "Đã có ca" : "Chưa sinh ca"}
                </span>
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>Ca thiếu người</span>
                {data.shortage_count > 0 && <Badge tone="danger">Cần bù</Badge>}
              </div>
              <div className="kpi-bottom">
                <span className="kpi-value" style={{ color: data.shortage_count > 0 ? "var(--danger)" : "var(--text)" }}>
                  {data.shortage_count}
                </span>
                <span className="kpi-meta">{data.shortage_count > 0 ? "Đoạn cần xử lý" : "Đủ định biên"}</span>
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>Đơn nghỉ chờ duyệt</span>
                <Link href="/manager/leave" style={{ fontSize: 12, fontWeight: 600, color: "var(--text)" }}>
                  Xem đơn →
                </Link>
              </div>
              <div className="kpi-bottom">
                <span className="kpi-value">{data.pending_leaves}</span>
                <span className="kpi-meta">{data.pending_consents} OT chờ phản hồi</span>
              </div>
            </div>

            <div className="kpi-card kpi-card--highlight">
              <div className="kpi-label">
                <span>Độ phủ định biên</span>
                <span className="mono" style={{ fontSize: 11.5, fontWeight: 600 }}>
                  {metrics.totalShifts} ca
                </span>
              </div>
              <div className="kpi-bottom">
                <span className="kpi-value">{metrics.coveragePct}%</span>
                <span className="kpi-meta">
                  {data.drafts.length > 0 ? `${data.drafts.length} bản nháp mở` : "Lịch ổn định"}
                </span>
              </div>
            </div>
          </section>

          {/* 2. Shift Coordination Pipeline (LeaseFlow Diagonal Hatch Bars) */}
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Tiến độ điều phối ca tuần</h2>
                <p className="panel-sub">Tổng hợp nhanh từ sinh ca, phân công đến công bố và xử lý ngoại lệ.</p>
              </div>
              <Link href={`/manager/drafts?week=${weekStart}`} className="btn btn--secondary btn--sm">
                Quản lý bản nháp <ArrowRight size={14} />
              </Link>
            </div>
            <div className="panel-body">
              <div className="pipeline-grid">
                {[
                  {
                    label: "Tổng ca tuần",
                    badge: "100%",
                    value: metrics.totalShifts,
                    unit: "ca",
                    ratio: 1,
                    tone: "default",
                  },
                  {
                    label: "Đủ định biên",
                    badge: `${metrics.coveragePct}%`,
                    value: metrics.fullShifts,
                    unit: "ca ổn định",
                    ratio: metrics.totalShifts ? metrics.fullShifts / metrics.totalShifts : 0.15,
                    tone: "ok",
                  },
                  {
                    label: "Đơn nghỉ chờ",
                    badge: data.pending_leaves > 0 ? "Cần duyệt" : "Xong",
                    value: data.pending_leaves,
                    unit: "đơn",
                    ratio: Math.min(1, Math.max(0.18, data.pending_leaves / 5)),
                    tone: "default",
                  },
                  {
                    label: "Chờ đồng ý OT",
                    badge: data.pending_consents > 0 ? "Đang chờ" : "0 chờ",
                    value: data.pending_consents,
                    unit: "nhân sự",
                    ratio: Math.min(1, Math.max(0.18, data.pending_consents / 5)),
                    tone: data.pending_consents > 0 ? "lime" : "default",
                  },
                  {
                    label: "Thiếu người",
                    badge: data.shortage_count > 0 ? "Ưu tiên" : "An toàn",
                    value: data.shortage_count,
                    unit: "đoạn thiếu",
                    ratio: data.shortage_count > 0 ? Math.min(1, Math.max(0.28, data.shortage_count / 4)) : 0.14,
                    tone: data.shortage_count > 0 ? "danger" : "default",
                  },
                ].map((stage) => (
                  <div key={stage.label} className="pipeline-stage">
                    <div className="pipeline-stage__head">
                      <span>{stage.label}</span>
                      <span className="tabular" style={{ fontSize: 11.5, color: "var(--text-3)" }}>
                        {stage.badge}
                      </span>
                    </div>
                    <div className="pipeline-stage__bar-wrap">
                      <div
                        className={`pipeline-stage__bar hatch-bg ${
                          stage.tone === "lime"
                            ? "pipeline-stage__bar--lime"
                            : stage.tone === "ok"
                              ? "pipeline-stage__bar--ok"
                              : stage.tone === "danger"
                                ? "pipeline-stage__bar--danger"
                                : ""
                        }`}
                        style={{ height: `${Math.max(20, Math.round(stage.ratio * 100))}%` }}
                      />
                    </div>
                    <div className="pipeline-stage__num">
                      <span className="pipeline-stage__val">{stage.value}</span>
                      <span className="pipeline-stage__unit">{stage.unit}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* 3. Visual Analytics Bento: 7-Day Pill Bar Chart + Segmented Radial Gauge */}
          <section className="grid-bento-main">
            <div className="panel">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Phân bổ nhân sự 7 ngày</h2>
                  <p className="panel-sub">So sánh số vị trí đã phân công với định biên từng ngày trong tuần.</p>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 12, fontSize: 12, color: "var(--text-2)" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <span className="status-dot" style={{ background: "var(--ink)" }} /> Đủ người
                  </span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <span className="status-dot" style={{ background: "var(--lime)", border: "1px solid rgba(0,0,0,0.2)" }} /> Cần bổ sung
                  </span>
                </div>
              </div>
              <div className="panel-body">
                <WeeklyBarChart items={metrics.dailyChart} />
              </div>
            </div>

            <div className="panel" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Tỷ lệ phủ ca</h2>
                  <p className="panel-sub">Tổng quan mức độ hoàn thiện định biên.</p>
                </div>
              </div>
              <div className="panel-body" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 14 }}>
                <RadialGauge
                  percent={metrics.coveragePct}
                  valueLabel={`${metrics.coveragePct}%`}
                  subLabel={`${metrics.coveredSlots} vị trí đã phủ`}
                  dangerRatio={data.shortage_count > 0 ? Math.min(0.35, data.shortage_count / Math.max(1, metrics.totalShifts)) : 0}
                />
                <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8, width: "100%" }}>
                  <Badge tone="ok">Đủ người · {metrics.fullShifts}</Badge>
                  <Badge tone="accent">Chờ OT · {data.pending_consents}</Badge>
                  <Badge tone="danger">Thiếu · {data.shortage_count}</Badge>
                </div>
              </div>
            </div>
          </section>

          {/* 4. Bottom 3-Column Operational Bento (LeaseFlow Style) */}
          <section className="grid-bento-bottom">
            {/* Col 1: Upcoming / Featured Shifts + Open Shortage Slots */}
            <div className="panel" style={{ display: "flex", flexDirection: "column" }}>
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Lịch ca trong tuần</h2>
                  <p className="panel-sub">Các ca tiêu biểu và khoảng trống cần bù.</p>
                </div>
                <Link href={`/manager/schedule?week=${weekStart}`} style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-2)" }}>
                  Tất cả →
                </Link>
              </div>
              {metrics.featuredShifts.length === 0 ? (
                <div className="panel-body" style={{ color: "var(--text-2)", fontSize: 13.5 }}>
                  Chưa có ca nào được sinh cho tuần này.
                </div>
              ) : (
                <div>
                  {metrics.featuredShifts.map((sh) => {
                    const isNight = sh.shift_type === "night";
                    return (
                      <Link
                        key={sh.id}
                        href={`/manager/schedule?week=${weekStart}&shift=${sh.id}`}
                        className="panel-row panel-row--interactive"
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                          <span
                            className="mono"
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              color: "var(--text)",
                              width: 44,
                              flexShrink: 0,
                            }}
                          >
                            {isNight ? "19:00" : "07:00"}
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 13.5, fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}>
                              {isNight ? <Moon size={13} /> : <Sun size={13} />}
                              <span>{isNight ? "Ca đêm" : "Ca ngày"} · {dowShort(vnParts(sh.starts_at).dow)}</span>
                            </div>
                            <div className="tabular" style={{ fontSize: 12, color: "var(--text-3)" }}>
                              {fmtDay(sh.starts_at)} · {fmtHourRange(sh.starts_at, sh.ends_at)}
                            </div>
                          </div>
                        </div>
                        <Badge tone={isNight ? "neutral" : "ok"}>{isNight ? "Đêm" : "Ngày"}</Badge>
                      </Link>
                    );
                  })}
                </div>
              )}

              {/* LeaseFlow-style dashed open/shortage slots footer */}
              <div
                style={{
                  marginTop: "auto",
                  padding: "14px 18px",
                  borderTop: "1px solid var(--hairline)",
                  background: "var(--surface-muted)",
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text-2)", marginBottom: 8 }}>
                  {metrics.shortageTasks.length > 0 ? "Khoảng ca cần xử lý ngay" : "Trạng thái khung giờ"}
                </div>
                {metrics.shortageTasks.length > 0 ? (
                  <div className="slot-pill-list">
                    {metrics.shortageTasks.slice(0, 3).map((t, idx) => (
                      <Link key={idx} href={t.link} className="slot-pill slot-pill--danger">
                        <Plus size={12} />
                        <span className="tabular">
                          {t.starts_at && t.ends_at ? fmtHourRange(t.starts_at, t.ends_at) : t.title}
                        </span>
                      </Link>
                    ))}
                  </div>
                ) : (
                  <div className="slot-pill-list">
                    <span className="slot-pill">07:00 – 19:00 · Đủ</span>
                    <span className="slot-pill">19:00 – 07:00 · Đủ</span>
                  </div>
                )}
              </div>
            </div>

            {/* Col 2: Actionable Task Queue (LeaseFlow middle column style) */}
            <div className="panel">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Việc cần xử lý</h2>
                  <p className="panel-sub">Ưu tiên các ca thiếu người, đơn nghỉ và xác nhận OT.</p>
                </div>
                <Badge tone={data.tasks.length > 0 ? "accent" : "ok"}>
                  {data.tasks.length} chờ xử lý
                </Badge>
              </div>

              {data.tasks.length === 0 ? (
                <div className="panel-body" style={{ padding: "36px 20px", textAlign: "center", color: "var(--text-2)" }}>
                  Không có việc tồn đọng trong tuần này. Lịch đã ổn định.
                </div>
              ) : (
                <div style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 10 }}>
                  {data.tasks.map((task, idx) => (
                    <div
                      key={`${task.kind}-${idx}`}
                      style={{
                        background: "var(--surface-muted)",
                        border: "1px solid var(--hairline)",
                        borderRadius: 16,
                        padding: "12px 14px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--text)" }}>{task.title}</div>
                          <p style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 2 }}>{task.reason}</p>
                        </div>
                        <Link href={task.link} className="btn btn--secondary btn--sm" style={{ flexShrink: 0 }}>
                          {task.action_label}
                        </Link>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                        <Badge
                          tone={
                            task.severity === "high"
                              ? "danger"
                              : task.severity === "medium"
                                ? "accent"
                                : "neutral"
                          }
                        >
                          {task.kind === "leave_conflict"
                            ? "Xung đột đơn nghỉ"
                            : task.kind === "draft_stale"
                              ? "Bản nháp cũ"
                              : task.kind === "shortage" || task.kind === "published_shortage"
                                ? "Thiếu người"
                                : task.kind === "consent"
                                  ? "Chờ xác nhận OT"
                                  : "Đơn nghỉ"}
                        </Badge>
                        {task.starts_at && task.ends_at && (
                          <span className="tabular" style={{ fontSize: 11.5, color: "var(--text-3)" }}>
                            {fmtRange(task.starts_at, task.ends_at)}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Col 3: Open Drafts & Quick Actions Stack */}
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div className="panel">
                <div className="panel-head">
                  <div>
                    <h2 className="panel-title">Bản nháp đang mở</h2>
                    <p className="panel-sub">Tiếp tục kiểm tra hoặc công bố.</p>
                  </div>
                  <Link href={`/manager/drafts?week=${weekStart}`} style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-2)" }}>
                    Tất cả →
                  </Link>
                </div>
                {data.drafts.length === 0 ? (
                  <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <span style={{ color: "var(--text-2)", fontSize: 13 }}>
                      Tuần này chưa có bản nháp nào đang mở.
                    </span>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      <Link href={`/manager/schedule?week=${weekStart}`} className="btn btn--secondary btn--sm">
                        <Layers size={14} /> Tạo từ lịch tuần
                      </Link>
                      <Link href="/manager/leave" className="btn btn--primary btn--sm">
                        <FileText size={14} /> Xử lý đơn nghỉ
                      </Link>
                    </div>
                  </div>
                ) : (
                  <div>
                    {data.drafts.map((d) => (
                      <Link key={d.id} href={`/manager/drafts/${d.id}`} className="panel-row panel-row--interactive">
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>
                              {d.id}
                            </span>
                            <Badge tone="neutral">Rev {d.revision}</Badge>
                            {d.stale && <Badge tone="danger">Cũ</Badge>}
                            {!d.stale && d.shortage_count > 0 && <Badge tone="danger">Thiếu {d.shortage_count}</Badge>}
                            {!d.stale && d.shortage_count === 0 && d.pending_consents > 0 && (
                              <Badge tone="accent">{d.pending_consents} chờ OT</Badge>
                            )}
                            {!d.stale && d.shortage_count === 0 && d.pending_consents === 0 && d.solver_status && (
                              <Badge tone="ok">Sẵn sàng</Badge>
                            )}
                          </div>
                          <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 3 }}>
                            {fmtDateTime(d.updated_at)}
                          </div>
                        </div>
                        <ArrowRight size={15} style={{ color: "var(--text-3)", flexShrink: 0 }} />
                      </Link>
                    ))}
                  </div>
                )}
              </div>

              <div className="panel">
                <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ fontSize: 13.5, fontWeight: 600 }}>Quy tắc xếp lịch (CP-SAT)</span>
                    <Badge tone="ok">{data.active_rules?.rule_mode ?? "default"}</Badge>
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--text-2)", lineHeight: 1.5 }}>
                    {data.active_rules?.mode_label ?? "Ca 12h tiêu chuẩn (tối đa 4 ca/tuần, nghỉ ≥12h)"}
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    <Badge tone="neutral">Nghỉ ≥ {data.active_rules?.min_rest_hours ?? 12}h</Badge>
                    <Badge tone="neutral">Tối đa {data.active_rules?.max_shifts_per_week ?? 4} ca/tuần</Badge>
                    {data.active_rules?.max_consecutive_work_days && (
                      <Badge tone="accent">≤ {data.active_rules.max_consecutive_work_days} ngày liên tiếp</Badge>
                    )}
                    {data.active_rules?.sunday_off && <Badge tone="accent">Nghỉ CN</Badge>}
                    {data.active_rules?.alternating_saturday_off && <Badge tone="accent">T7 cách tuần</Badge>}
                    <Badge tone="neutral">
                      OT ≤ {data.active_rules?.ot_daily_limit_hours ?? 4}h/ngày · {data.active_rules?.ot_monthly_limit_hours ?? 40}h/tháng
                    </Badge>
                  </div>
                </div>
              </div>

              <div className="panel">
                <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>Thao tác nhanh</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <Link href={`/manager/setup?week=${weekStart}`} className="btn btn--secondary btn--sm" style={{ justifyContent: "space-between" }}>
                      <span>Sinh ca & chỉnh định biên</span>
                      <ArrowRight size={14} />
                    </Link>
                    <Link href="/manager/people" className="btn btn--secondary btn--sm" style={{ justifyContent: "space-between" }}>
                      <span>Nhân sự, tổ & chứng chỉ</span>
                      <ArrowRight size={14} />
                    </Link>
                    <Link href="/manager/versions" className="btn btn--secondary btn--sm" style={{ justifyContent: "space-between" }}>
                      <span>Lịch sử phiên bản đã công bố</span>
                      <ArrowRight size={14} />
                    </Link>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </>
      )}
    </>
  );
}

"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Calendar, FileText, Sparkles } from "lucide-react";
import { api, type DashboardData } from "@/lib/api";
import { addDays, fmtDateTime, fmtRange, weekStartOf } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel, WeekNavigator } from "@/components/ui";

export default function ManagerOverviewPage() {
  // Mặc định mở tuần tình huống (tuần tới) để thấy ngay luồng ca bảo trì đêm thứ Tư
  const [weekStart, setWeekStart] = useState(() => addDays(weekStartOf(new Date()), 7));
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.dashboard(weekStart);
      setData(res);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [weekStart]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">
            <span className="live-dot" /> Tổng quan điều hành
          </div>
          <h1 className="page-title">Tổng quan tuần làm việc</h1>
          <p className="page-sub">
            Theo dõi tình trạng công bố, ca thiếu người, đơn nghỉ chờ duyệt và xác nhận làm thêm cho tuần đang xem.
          </p>
        </div>
        <div className="page-actions">
          <WeekNavigator weekStart={weekStart} onChange={setWeekStart} />
          <Link href={`/manager/schedule?week=${weekStart}`} className="btn btn--secondary">
            <Calendar size={15} /> Mở lịch tuần
          </Link>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading || !data ? (
        <LoadingPanel rows={5} />
      ) : (
        <>
          {/* Unified 4-cell Metric Strip (F-pattern primary scan) */}
          <section className="metric-strip" aria-label="Chỉ số tuần đang xem">
            <div className="metric-cell">
              <span className="metric-label">Tình trạng lịch công bố</span>
              <span className="metric-value">
                {data.published ? `Phiên bản ${data.published.number}` : "Chưa công bố"}
              </span>
              <span className="metric-meta">
                {data.published
                  ? `Công bố lúc ${fmtDateTime(data.published.published_at)}`
                  : data.has_shifts
                    ? "Đã có ca, chưa công bố lịch"
                    : "Chưa sinh ca cho tuần này"}
              </span>
            </div>

            <div className="metric-cell">
              <span className="metric-label">Số ca thiếu người</span>
              <span className="metric-value" style={{ color: data.shortage_count > 0 ? "var(--danger)" : "var(--text)" }}>
                {data.shortage_count}
              </span>
              <span className="metric-meta">
                {data.shortage_count > 0 ? "Cần bổ sung hoặc tái lập lịch" : "Đủ định biên hiện tại"}
              </span>
            </div>

            <div className="metric-cell">
              <span className="metric-label">Đơn nghỉ chờ duyệt</span>
              <span className="metric-value" style={{ color: data.pending_leaves > 0 ? "var(--heat)" : "var(--text)" }}>
                {data.pending_leaves}
              </span>
              <span className="metric-meta">
                <Link href="/manager/leave" style={{ color: "var(--accent-link)", fontWeight: 550 }}>
                  Xem danh sách đơn →
                </Link>
              </span>
            </div>

            <div className="metric-cell">
              <span className="metric-label">Làm thêm chờ phản hồi</span>
              <span className="metric-value" style={{ color: data.pending_consents > 0 ? "var(--accent)" : "var(--text)" }}>
                {data.pending_consents}
              </span>
              <span className="metric-meta">
                {data.drafts.length > 0 ? `${data.drafts.length} bản nháp đang mở` : "Chưa có bản nháp đang mở"}
              </span>
            </div>
          </section>

          {/* Việc cần xử lý */}
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Việc cần xử lý</h2>
                <p className="panel-sub">
                  Mỗi mục ghi rõ ca, khoảng giờ, vị trí bị ảnh hưởng, lý do và dẫn trực tiếp tới màn hình xử lý.
                </p>
              </div>
              <Badge tone={data.tasks.length > 0 ? "warn" : "ok"}>
                {data.tasks.length} việc
              </Badge>
            </div>

            {data.tasks.length === 0 ? (
              <div className="panel-body" style={{ padding: "32px 22px", textAlign: "center", color: "var(--text-2)" }}>
                Không có việc tồn đọng trong tuần này. Lịch đã ổn định.
              </div>
            ) : (
              <div>
                {data.tasks.map((task, idx) => (
                  <div key={`${task.kind}-${idx}`} className="panel-row">
                    <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <Badge
                          tone={
                            task.severity === "high"
                              ? "danger"
                              : task.severity === "medium"
                                ? "warn"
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
                        <strong style={{ fontSize: 14.5, letterSpacing: "-0.01em" }}>{task.title}</strong>
                        {task.starts_at && task.ends_at && (
                          <span className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)" }}>
                            {fmtRange(task.starts_at, task.ends_at)}
                          </span>
                        )}
                      </div>
                      <p style={{ fontSize: 13.5, color: "var(--text-body)" }}>{task.reason}</p>
                    </div>
                    <Link href={task.link} className="btn btn--secondary btn--sm" style={{ flexShrink: 0 }}>
                      {task.action_label} <ArrowRight size={14} />
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Bản nháp đang mở trong tuần */}
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Bản nháp đang mở trong tuần</h2>
                <p className="panel-sub">Tiếp tục chỉnh sửa, kiểm tra hoặc công bố bản nháp của tuần đang xem.</p>
              </div>
              <Link href={`/manager/drafts?week=${weekStart}`} className="btn btn--ghost btn--sm">
                Tất cả bản nháp <ArrowRight size={14} />
              </Link>
            </div>
            {data.drafts.length === 0 ? (
              <div className="panel-body" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                <span style={{ color: "var(--text-2)", fontSize: 13.5 }}>
                  Tuần này chưa có bản nháp nào đang mở.
                </span>
                <div style={{ display: "flex", gap: 8 }}>
                  <Link href={`/manager/schedule?week=${weekStart}`} className="btn btn--secondary btn--sm">
                    <Sparkles size={14} /> Tạo bản nháp từ lịch tuần
                  </Link>
                  <Link href="/manager/leave" className="btn btn--primary btn--sm">
                    <FileText size={14} /> Xử lý đơn nghỉ
                  </Link>
                </div>
              </div>
            ) : (
              <div>
                {data.drafts.map((d) => (
                  <div key={d.id} className="panel-row">
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span className="mono" style={{ fontSize: 13, fontWeight: 650 }}>
                          {d.id}
                        </span>
                        <Badge tone="neutral">Revision {d.revision}</Badge>
                        {d.stale && <Badge tone="danger">Dữ liệu cũ</Badge>}
                        {!d.stale && d.shortage_count > 0 && <Badge tone="danger">Thiếu {d.shortage_count} đoạn</Badge>}
                        {!d.stale && d.shortage_count === 0 && d.pending_consents > 0 && (
                          <Badge tone="warn">Chờ {d.pending_consents} đồng ý làm thêm</Badge>
                        )}
                        {!d.stale && d.shortage_count === 0 && d.pending_consents === 0 && d.solver_status && (
                          <Badge tone="ok">Sẵn sàng kiểm tra</Badge>
                        )}
                      </div>
                      <div style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 4 }}>
                        {d.leave_request_id ? `Gắn đơn nghỉ ${d.leave_request_id}` : "Bản nháp lập lịch tuần"} · Cập nhật{" "}
                        {fmtDateTime(d.updated_at)}
                      </div>
                    </div>
                    <Link href={`/manager/drafts/${d.id}`} className="btn btn--primary btn--sm">
                      Mở bản nháp <ArrowRight size={14} />
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}

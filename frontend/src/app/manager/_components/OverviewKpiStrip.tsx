"use client";

import Link from "next/link";
import { Activity, ArrowRight, ClipboardList, Clock, Wrench } from "lucide-react";
import type { OverviewCounts } from "./overviewUtils";

interface OverviewKpiStripProps {
  wwLabel: string;
  weekStart: string;
  scheduleLoading: boolean;
  hasWeek: boolean;
  hasPublishedWeek: boolean;
  weeklyStats: { required: number; covered: number; shortage: number; pct: number | null };
  segmentRequired: number;
  segmentShortage: number;
  counts: OverviewCounts | null;
}

export function OverviewKpiStrip({
  wwLabel,
  weekStart,
  scheduleLoading,
  hasWeek,
  hasPublishedWeek,
  weeklyStats,
  segmentRequired,
  segmentShortage,
  counts,
}: OverviewKpiStripProps) {
  return (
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
            {scheduleLoading && !hasWeek ? "…" : weeklyStats.pct === null ? "—" : `${weeklyStats.pct}%`}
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
              color: !hasPublishedWeek ? undefined : segmentShortage > 0 ? "var(--danger)" : "var(--ok)",
            }}
          >
            {scheduleLoading && !hasWeek ? "…" : hasPublishedWeek ? segmentShortage : "—"}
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
            {(counts?.open_incidents ?? 0) > 0 ? `${counts!.open_incidents} sự cố mở` : "Xem tăng ca"}{" "}
            <ArrowRight size={13} />
          </Link>
        </div>
      </div>

      <style jsx>{`
        :global(.ov-kpi-link) {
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
        :global(.ov-kpi-link:hover) {
          background: var(--primary-soft);
        }
      `}</style>
    </section>
  );
}

"use client";

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import type { OverviewCounts } from "./overviewUtils";

interface OverviewKpiStripProps {
  wwLabel: string;
  weekStart: string;
  scheduleLoading: boolean;
  hasWeek: boolean;
  hasPublishedWeek: boolean;
  weeklyStats: { required: number; covered: number; shortage: number; pct: number | null };
  counts: OverviewCounts | null;
}

export function OverviewKpiStrip({ wwLabel, weekStart, scheduleLoading, hasWeek, hasPublishedWeek, weeklyStats, counts }: OverviewKpiStripProps) {
  const pending = scheduleLoading && !hasWeek;
  const items = [
    {
      label: `Độ phủ tuần ${wwLabel}`,
      value: pending ? "…" : weeklyStats.pct === null ? "—" : `${weeklyStats.pct}%`,
      detail: hasPublishedWeek ? `${weeklyStats.covered}/${weeklyStats.required} suất` : "Chưa công bố",
      href: `/manager/scheduling?view=week&week=${weekStart}`,
      danger: false,
    },
    {
      label: "Suất còn thiếu trong tuần",
      value: pending ? "…" : hasPublishedWeek ? weeklyStats.shortage : "—",
      detail: "Xem phân công",
      href: `/manager/scheduling?view=week&week=${weekStart}`,
      danger: hasPublishedWeek && weeklyStats.shortage > 0,
    },
    {
      label: "Đơn nghỉ chờ duyệt",
      value: counts?.pending_leaves ?? "—",
      detail: "Xem đơn nghỉ",
      href: "/manager/requests?tab=leave",
      danger: false,
    },
    {
      label: "Tăng ca chờ phản hồi",
      value: counts?.pending_consents ?? "—",
      detail: "Xem yêu cầu",
      href: "/manager/requests?tab=overtime",
      danger: false,
    },
  ];

  return (
    <section className="kpi-grid" aria-label="Chỉ số vận hành chính">
      {items.map((item) => (
        <div className="kpi-card" key={item.label}>
          <span className="kpi-label">{item.label}</span>
          <span className="kpi-value" style={item.danger ? { color: "var(--danger)" } : undefined}>{item.value}</span>
          <Link href={item.href} className="kpi-detail">{item.detail}<ArrowUpRight size={14} /></Link>
        </div>
      ))}
    </section>
  );
}

"use client";

import { RefreshCw } from "lucide-react";
import { Badge, WeekNavigator } from "@/components/ui";
import { weekLabel } from "@/lib/time";
import styles from "../overview.module.css";
import type { YearWeekOption } from "./overviewUtils";

interface OverviewHeaderProps {
  wwLabel: string;
  weekStart: string;
  fyYear: number;
  currentWw: number;
  yearWeeks: YearWeekOption[];
  publishedVersionNumber: number | null;
  onSelectYearWeek: (year: number, ww: number) => void;
  onWeekChange: (ws: string) => void;
  onRefresh: () => void;
}

export function OverviewHeader({
  wwLabel,
  weekStart,
  fyYear,
  currentWw,
  yearWeeks,
  publishedVersionNumber,
  onSelectYearWeek,
  onWeekChange,
  onRefresh,
}: OverviewHeaderProps) {
  return (
    <header className={styles.compactHeader}>
      <div className={styles.headerTitleGroup}>
        <h1 className="page-title" style={{ margin: 0 }}>
          Tổng quan vận hành
        </h1>
        <div className={styles.headerMetaRow}>
          <span className="tabular" style={{ fontWeight: 600, color: "var(--text)" }}>
            {wwLabel} · {weekLabel(weekStart)}
          </span>
          <Badge tone={publishedVersionNumber !== null ? "ok" : "neutral"}>
            {publishedVersionNumber !== null ? `Lịch v${publishedVersionNumber}` : "Chưa công bố"}
          </Badge>
        </div>
      </div>
      <div className="page-actions">
        <WeekNavigator weekStart={weekStart} onChange={onWeekChange} />
        <details className="schedule-generation">
          <summary className="btn btn--secondary btn--sm">Chọn tuần</summary>
          <div className="schedule-generation__body">
        <select
          className="select tabular"
          style={{ width: "auto", minHeight: 36, padding: "4px 28px 4px 10px", fontSize: 13 }}
          aria-label="Chọn năm tài chính"
          value={fyYear}
          onChange={(e) => onSelectYearWeek(Number(e.target.value), currentWw)}
        >
          {[fyYear - 1, fyYear, fyYear + 1].map((y) => (
            <option key={y} value={y}>
              FY{y}
            </option>
          ))}
        </select>
        <select
          className="select tabular"
          style={{ width: "auto", minHeight: 36, padding: "4px 28px 4px 10px", fontSize: 13 }}
          aria-label="Chọn tuần ISO"
          value={currentWw}
          onChange={(e) => onSelectYearWeek(fyYear, Number(e.target.value))}
        >
          {yearWeeks.map((w) => (
            <option key={w.ww} value={w.ww}>
              WW{w.label}
            </option>
          ))}
        </select>
          </div>
        </details>
        <button
          type="button"
          className="btn btn--secondary btn--sm"
          onClick={onRefresh}
          aria-label="Làm mới dữ liệu"
          title="Làm mới dữ liệu"
        >
          <RefreshCw size={15} />
        </button>
      </div>
    </header>
  );
}

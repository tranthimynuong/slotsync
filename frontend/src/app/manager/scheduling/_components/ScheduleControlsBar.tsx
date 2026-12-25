"use client";

import { Search, SlidersHorizontal } from "lucide-react";
import type { Position, ScheduleWeek, Team } from "@/lib/types";
import type { ShiftKindCode } from "@/lib/time";
import { Segmented } from "@/components/ui";
import type { ScheduleSourceMode, ScheduleViewMode } from "../_hooks/useWeeklySchedule";

export interface ScheduleControlsBarProps {
  mode: ScheduleSourceMode;
  onModeChange: (mode: ScheduleSourceMode) => void;
  weekData: ScheduleWeek | null;
  selectedDraftId: string;
  onSelectDraft: (draftId: string) => void;
  viewMode: ScheduleViewMode;
  onViewModeChange: (viewMode: ScheduleViewMode) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  teamFilter: string;
  onTeamFilterChange: (teamId: string) => void;
  posFilter: string;
  onPosFilterChange: (posId: string) => void;
  typeFilter: "" | ShiftKindCode;
  onTypeFilterChange: (kind: "" | ShiftKindCode) => void;
  teams: Team[];
  positions: Position[];
}

export function ScheduleControlsBar({
  mode,
  onModeChange,
  weekData,
  selectedDraftId,
  onSelectDraft,
  viewMode,
  onViewModeChange,
  searchQuery,
  onSearchChange,
  teamFilter,
  onTeamFilterChange,
  posFilter,
  onPosFilterChange,
  typeFilter,
  onTypeFilterChange,
  teams,
  positions,
}: ScheduleControlsBarProps) {
  return (
    <div className="schedule-controls">
      <div className="schedule-controls__row">
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <Segmented
          value={mode}
          onChange={onModeChange}
          options={[
            {
              value: "published",
              label: weekData?.current_version
                ? `Đang công bố (v${weekData.current_version.number})`
                : "Đang công bố",
            },
            { value: "draft", label: "Bản nháp", count: weekData?.drafts.length ?? 0 },
          ]}
        />
        {mode === "draft" && (weekData?.drafts.length ?? 0) > 1 && (
          <select
            className="select"
            aria-label="Chọn bản nháp"
            style={{ width: "auto", minHeight: 36 }}
            value={selectedDraftId}
            onChange={(e) => onSelectDraft(e.target.value)}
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
          onChange={onViewModeChange}
          options={[
            { value: "people", label: "Theo nhân sự" },
            { value: "positions", label: "Theo vị trí" },
            { value: "grid", label: "Lưới ca" },
          ]}
        />
        <div className="schedule-search">
          <Search
            size={14}
            style={{
              position: "absolute",
              left: 10,
              top: "50%",
              transform: "translateY(-50%)",
              color: "var(--text-4)",
              pointerEvents: "none",
            }}
          />
          <input
            type="text"
            className="input"
            style={{ minHeight: 36, height: 36, paddingLeft: 30, fontSize: 12.5 }}
            placeholder="Tìm nhân sự / vị trí…"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            aria-label="Tìm nhân sự hoặc vị trí"
          />
        </div>
      </div>
      </div>
      <details className="schedule-filters">
        <summary><SlidersHorizontal size={16} /> Bộ lọc{[teamFilter, posFilter, typeFilter].filter(Boolean).length > 0 && ` (${[teamFilter, posFilter, typeFilter].filter(Boolean).length})`}</summary>
        <div className="schedule-filters__body">
        <select
          className="select"
          style={{ width: 126, minHeight: 36 }}
          value={teamFilter}
          onChange={(e) => onTeamFilterChange(e.target.value)}
          aria-label="Lọc theo tổ"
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
          style={{ width: 150, minHeight: 36 }}
          value={posFilter}
          onChange={(e) => onPosFilterChange(e.target.value)}
          aria-label="Lọc theo vị trí"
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
          style={{ width: 150, minHeight: 36 }}
          value={typeFilter}
          onChange={(e) => onTypeFilterChange(e.target.value as "" | ShiftKindCode)}
          aria-label="Lọc theo loại ca"
        >
          <option value="">Tất cả ca</option>
          <option value="M">Ca sáng (M)</option>
          <option value="A">Ca chiều (A)</option>
          <option value="N">Ca đêm (N)</option>
        </select>
        {[teamFilter, posFilter, typeFilter].some(Boolean) && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => { onTeamFilterChange(""); onPosFilterChange(""); onTypeFilterChange(""); }}>Xóa bộ lọc</button>
        )}
        </div>
      </details>
    </div>
  );
}

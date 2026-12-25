"use client";

import { Search } from "lucide-react";
import { Badge } from "@/components/ui";
import type { Employee } from "@/lib/types";
import type { Zone } from "../FactoryMap";
import {
  isEmployeeQualifiedForPosition,
  shiftCodeForTeamDay,
  SHIFT3_META,
  type IndexedTeam,
} from "./overviewUtils";

interface TeamsPositionTableProps {
  teams: IndexedTeam[];
  totalTeamsCount: number;
  zones: Zone[];
  selectedZone: Zone | undefined;
  selectedZoneId: string;
  onSelectZoneAndOpenDetail: (id: string) => void;
  employees: Employee[];
  teamSearch: string;
  onTeamSearchChange: (q: string) => void;
  teamFilter: string;
  onToggleTeamFilter: (teamId: string) => void;
  onClearTeamFilter: () => void;
  activeDayYmd: string;
  wwLabel: string;
  hasPublishedWeek: boolean;
  totalQualifiedForSelected: number;
}

export function TeamsPositionTable({
  teams,
  totalTeamsCount,
  zones,
  selectedZone,
  selectedZoneId,
  onSelectZoneAndOpenDetail,
  employees,
  teamSearch,
  onTeamSearchChange,
  teamFilter,
  onToggleTeamFilter,
  onClearTeamFilter,
  activeDayYmd,
  wwLabel,
  hasPublishedWeek,
  totalQualifiedForSelected,
}: TeamsPositionTableProps) {
  return (
    <section className="panel" aria-label="Bảng tổ trực theo vị trí">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">
            Tổ trực theo vị trí ({teams.length}/{totalTeamsCount} tổ)
          </h2>
          <p className="panel-sub">
            Vị trí: <strong>{selectedZone?.position.name ?? "Tất cả"}</strong> · Nhấn vào một tổ để lọc danh sách nhân sự trên sơ đồ.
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
              onChange={(e) => onTeamSearchChange(e.target.value)}
            />
          </div>
          {zones.length > 1 && (
            <select
              className="select"
              style={{ width: "auto", minHeight: 36, fontSize: 13, padding: "4px 30px 4px 10px" }}
              aria-label="Chọn vị trí sản xuất"
              value={selectedZoneId}
              onChange={(e) => onSelectZoneAndOpenDetail(e.target.value)}
            >
              {zones.map((z) => (
                <option key={z.position.id} value={z.position.id}>
                  {z.position.name}
                </option>
              ))}
            </select>
          )}
          {teamFilter && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={onClearTeamFilter}>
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
              <th style={{ minWidth: 150 }}>
                Nhịp ca ({activeDayYmd.slice(8, 10)}/{activeDayYmd.slice(5, 7)})
              </th>
              <th style={{ minWidth: 160 }}>Đang trực vị trí này</th>
            </tr>
          </thead>
          <tbody>
            {teams.map(({ team, idx }) => {
              const qualified = employees.filter(
                (e) =>
                  e.team_id === team.id &&
                  isEmployeeQualifiedForPosition(e, selectedZone?.position),
              ).length;
              const scheduledInPos = selectedZone?.teamCounts.get(team.id) ?? 0;
              const code = shiftCodeForTeamDay(team, idx, activeDayYmd);
              const meta = SHIFT3_META[code];
              const isPicked = teamFilter === team.id;
              return (
                <tr
                  key={team.id}
                  onClick={() => onToggleTeamFilter(team.id)}
                  style={{
                    cursor: "pointer",
                    background: isPicked ? "var(--primary-tint)" : undefined,
                  }}
                >
                  <td className="ov-nowrap">
                    <strong style={{ color: isPicked ? "var(--primary)" : "var(--text)" }}>{team.name}</strong>
                  </td>
                  <td className="ov-nowrap">
                    <span className="mono" style={{ fontSize: 12.5, color: "var(--text-3)" }}>
                      {team.code}
                    </span>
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
              <td className="ov-nowrap">Tổng ({selectedZone?.position.name ?? "Toàn xưởng"})</td>
              <td className="ov-nowrap" style={{ color: "var(--text-3)" }}>
                {totalTeamsCount} tổ
              </td>
              <td className="ov-nowrap">{totalQualifiedForSelected} người</td>
              <td className="ov-nowrap" style={{ color: "var(--text-3)" }}>
                {wwLabel}
              </td>
              <td className="ov-nowrap">
                <Badge
                  tone={
                    selectedZone?.status === "ok"
                      ? "ok"
                      : selectedZone?.status === "danger"
                        ? "danger"
                        : "neutral"
                  }
                >
                  {selectedZone?.required
                    ? `${selectedZone.assigned}/${selectedZone.required} suất`
                    : selectedZone?.statusLabel ?? "—"}
                </Badge>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <style jsx>{`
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
        .ov-shift-badge {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 3px 10px;
          border-radius: 8px;
          font-size: 12px;
          font-weight: 500;
        }
        .ov-shift-badge strong {
          font-weight: 700;
        }
        .ov-shift-badge--m {
          background: #e0f2fe;
          color: #0369a1;
        }
        .ov-shift-badge--a {
          background: #ede9fe;
          color: #6d28d9;
        }
        .ov-shift-badge--n {
          background: #1e293b;
          color: #ffffff;
        }
        .ov-shift-badge--o {
          background: #f1f5f9;
          color: #64748b;
        }
      `}</style>
    </section>
  );
}

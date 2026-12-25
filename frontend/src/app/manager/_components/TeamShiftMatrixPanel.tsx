"use client";

import Link from "next/link";
import { ArrowRight, ChevronDown, ChevronUp, Info, Search } from "lucide-react";
import { dowShort } from "@/lib/time";
import {
  COMPACT_MATRIX_LIMIT,
  shiftCodeForTeamDay,
  SHIFT3_META,
  type IndexedTeam,
} from "./overviewUtils";

interface TeamShiftMatrixPanelProps {
  wwLabel: string;
  totalTeamsCount: number;
  filteredTeams: IndexedTeam[];
  visibleTeams: IndexedTeam[];
  heatmapDays: string[];
  matrixSearch: string;
  onMatrixSearchChange: (q: string) => void;
  matrixExpanded: boolean;
  onToggleMatrixExpanded: () => void;
}

export function TeamShiftMatrixPanel({
  wwLabel,
  totalTeamsCount,
  filteredTeams,
  visibleTeams,
  heatmapDays,
  matrixSearch,
  onMatrixSearchChange,
  matrixExpanded,
  onToggleMatrixExpanded,
}: TeamShiftMatrixPanelProps) {
  return (
    <section className="panel" aria-label={`Ma trận lịch ca ${wwLabel}`}>
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Ma trận lịch ca — {wwLabel}</h2>
          <p className="panel-sub">
            Lịch xoay vòng 3 ca 8 tiếng cho <strong>{totalTeamsCount} tổ</strong> sản xuất. Khung giờ hiển thị ở chú thích bên dưới và khi di chuột vào ô ca.
          </p>
        </div>
        <div className="ov-filter-bar">
          <div className="ov-search-wrap">
            <Search size={14} className="ov-search-icon" />
            <input
              type="search"
              className="input ov-search-input"
              placeholder="Lọc theo tên tổ..."
              aria-label="Lọc tổ trong ma trận ca"
              value={matrixSearch}
              onChange={(e) => onMatrixSearchChange(e.target.value)}
            />
          </div>
          <Link href="/manager/scheduling" className="btn btn--secondary btn--sm">
            Xem lịch đầy đủ <ArrowRight size={14} />
          </Link>
        </div>
      </div>

      <div className="panel-body" style={{ paddingTop: 12 }}>
        <div className="ov-matrix-meta">
          <div className="ov-legend">
            <span>
              <i className="ov-chip ov-chip--m">M</i> Ca sáng (06:00–14:00)
            </span>
            <span>
              <i className="ov-chip ov-chip--a">A</i> Ca chiều (14:00–22:00)
            </span>
            <span>
              <i className="ov-chip ov-chip--n">N</i> Ca đêm (22:00–06:00)
            </span>
            <span>
              <i className="ov-chip ov-chip--o">O</i> Nghỉ (Off)
            </span>
          </div>
          <div className="ov-shift-explain">
            <Info size={13} style={{ flexShrink: 0, color: "var(--text-3)" }} />
            <span>
              Ma trận M/A/N/O là chu kỳ xoay ca 8h (2M–2A–2N–2O) của 4 tổ; mỗi ngày luôn có 1 tổ trực mỗi ca Sáng/Chiều/Đêm và 1 tổ nghỉ.
            </span>
          </div>
        </div>

        <div className="ov-table-scroll">
          <table className="ov-matrix tabular">
            <thead>
              <tr>
                <th style={{ textAlign: "left", minWidth: 160 }}>Tổ ({filteredTeams.length})</th>
                {heatmapDays.map((d, idx) => (
                  <th key={d}>
                    <div>{dowShort(idx + 1)}</div>
                    <div className="ov-th-date">
                      {d.slice(8, 10)}/{d.slice(5, 7)}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleTeams.map(({ team, idx }) => (
                <tr key={team.id}>
                  <th scope="row" className="ov-matrix-team">
                    {team.name}
                  </th>
                  {heatmapDays.map((d) => {
                    const code = shiftCodeForTeamDay(team, idx, d);
                    const meta = SHIFT3_META[code];
                    return (
                      <td key={`${team.id}-${d}`} className="ov-matrix-td">
                        <span
                          className={`ov-slot ov-slot--${code.toLowerCase()}`}
                          title={`${team.name} · ${d.slice(8, 10)}/${d.slice(5, 7)} · ${meta.label} (${meta.time})`}
                        >
                          {code}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!matrixSearch.trim() && filteredTeams.length > COMPACT_MATRIX_LIMIT && (
          <div className="ov-matrix-footer">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              aria-expanded={matrixExpanded}
              onClick={onToggleMatrixExpanded}
            >
              {matrixExpanded ? (
                <>
                  <ChevronUp size={15} /> Thu gọn danh sách tổ
                </>
              ) : (
                <>
                  <ChevronDown size={15} /> Xem thêm {filteredTeams.length - COMPACT_MATRIX_LIMIT} tổ ({filteredTeams.length} tổ)
                </>
              )}
            </button>
          </div>
        )}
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
        .ov-matrix-meta {
          display: flex;
          flex-direction: column;
          gap: 8px;
          margin-bottom: 12px;
        }
        .ov-legend {
          display: flex;
          flex-wrap: wrap;
          gap: 14px;
          font-size: 12.5px;
          color: var(--text-2);
        }
        .ov-legend span {
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .ov-shift-explain {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 12px;
          color: var(--text-3);
        }
        .ov-chip {
          display: inline-grid;
          place-items: center;
          width: 22px;
          height: 22px;
          border-radius: 6px;
          font-style: normal;
          font-size: 11px;
          font-weight: 700;
        }
        .ov-chip--m {
          background: #e0f2fe;
          color: #0369a1;
        }
        .ov-chip--a {
          background: #ede9fe;
          color: #6d28d9;
        }
        .ov-chip--n {
          background: #1e293b;
          color: #ffffff;
        }
        .ov-chip--o {
          background: #f1f5f9;
          color: #64748b;
          border: 1px solid var(--hairline-strong);
        }
        .ov-table-scroll {
          overflow-x: auto;
        }
        .ov-matrix {
          width: 100%;
          min-width: 600px;
          border-collapse: collapse;
          font-size: 13px;
        }
        .ov-matrix th {
          background: var(--surface-muted);
          color: var(--text-2);
          font-weight: 600;
          padding: 8px 10px;
          text-align: center;
          border: 1px solid var(--hairline);
        }
        .ov-th-date {
          font-size: 11px;
          font-weight: 500;
          color: var(--text-3);
          margin-top: 1px;
        }
        .ov-matrix-team {
          text-align: left !important;
          background: var(--surface) !important;
          color: var(--text) !important;
          white-space: nowrap;
          height: 42px;
        }
        .ov-matrix-td {
          padding: 5px;
          border: 1px solid var(--hairline);
          text-align: center;
        }
        .ov-slot {
          display: inline-grid;
          place-items: center;
          width: 100%;
          min-width: 34px;
          height: 30px;
          border-radius: 8px;
          font-size: 12px;
          font-weight: 700;
        }
        .ov-slot--m {
          background: #e0f2fe;
          color: #0369a1;
        }
        .ov-slot--a {
          background: #ede9fe;
          color: #6d28d9;
        }
        .ov-slot--n {
          background: #1e293b;
          color: #ffffff;
        }
        .ov-slot--o {
          background: #f1f5f9;
          color: #64748b;
        }
        .ov-matrix-footer {
          display: flex;
          justify-content: center;
          padding-top: 12px;
        }
      `}</style>
    </section>
  );
}

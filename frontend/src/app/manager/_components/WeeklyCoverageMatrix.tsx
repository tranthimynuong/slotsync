"use client";

import Link from "next/link";
import { ArrowRight, Moon, Sun } from "lucide-react";
import { dowShort } from "@/lib/time";
import type { HeatmapCell } from "./overviewUtils";

interface WeeklyCoverageMatrixProps {
  weekStart: string;
  heatmapDays: string[];
  heatmapCells: Map<string, HeatmapCell>;
  selectedShiftId: string;
  onSelectShift: (shiftId: string) => void;
}

export function WeeklyCoverageMatrix({
  weekStart,
  heatmapDays,
  heatmapCells,
  selectedShiftId,
  onSelectShift,
}: WeeklyCoverageMatrixProps) {
  return (
    /* Right: 7-Day Coverage (3 ca 8h: Sáng / Chiều / Đêm) */
    <section className="panel" aria-label="Độ phủ nhân sự trong tuần">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Độ phủ nhân sự trong tuần</h2>
          <p className="panel-sub">Ca sáng, chiều, đêm (8h) · Nhấn vào ô để xem sơ đồ tương ứng.</p>
        </div>
        <Link href={`/manager/schedule?week=${weekStart}`} className="btn btn--secondary btn--sm">
          Mở lịch phân công <ArrowRight size={14} />
        </Link>
      </div>
      <div className="panel-body" style={{ paddingTop: 12 }}>
        <div className="ov-table-scroll">
          <table className="ov-matrix ov-matrix--cov tabular">
            <thead>
              <tr>
                <th style={{ textAlign: "left", minWidth: 112 }}>Ca vận hành</th>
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
              {(
                [
                  {
                    key: "M" as const,
                    label: "Ca sáng (06:00–14:00)",
                    icon: <Sun size={14} style={{ color: "var(--ok)" }} />,
                  },
                  {
                    key: "A" as const,
                    label: "Ca chiều (14:00–22:00)",
                    icon: <Sun size={14} style={{ color: "var(--primary)" }} />,
                  },
                  {
                    key: "N" as const,
                    label: "Ca đêm (22:00–06:00)",
                    icon: <Moon size={14} style={{ color: "var(--text)" }} />,
                  },
                ]
              ).map(({ key: slotKey, label, icon }) => (
                <tr key={slotKey}>
                  <th scope="row" className="ov-matrix-team">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      {icon}
                      <span>{label}</span>
                    </span>
                  </th>
                  {heatmapDays.map((d) => {
                    const cell = heatmapCells.get(`${d}:${slotKey}`);
                    if (!cell) {
                      return (
                        <td key={`${d}:${slotKey}`} className="ov-matrix-td">
                          <span className="ov-cov ov-cov--empty">—</span>
                        </td>
                      );
                    }
                    const isSelected = cell.shift.id === selectedShiftId;
                    const hasData = cell.required > 0;
                    const isShort = hasData && cell.shortage > 0;
                    const tone = !hasData ? "empty" : isShort ? "danger" : "ok";
                    return (
                      <td key={cell.shift.id} className="ov-matrix-td">
                        <button
                          type="button"
                          className={`ov-cov ov-cov--${tone} ${isSelected ? "is-selected" : ""}`}
                          aria-pressed={isSelected}
                          onClick={() => onSelectShift(cell.shift.id)}
                          title={`${label} · ${d.slice(8, 10)}/${d.slice(5, 7)} · ${hasData ? `${cell.assigned}/${cell.required} suất` : "Chưa có định biên"}`}
                        >
                          <strong>{hasData ? `${cell.assigned}/${cell.required}` : "—"}</strong>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <style jsx>{`
        .ov-table-scroll {
          overflow-x: auto;
        }
        .ov-matrix {
          width: 100%;
          min-width: 600px;
          border-collapse: collapse;
          font-size: 13px;
        }
        .ov-matrix--cov {
          min-width: 520px;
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
        .ov-cov {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 100%;
          min-height: 36px;
          padding: 6px;
          border-radius: 8px;
          border: 1px solid transparent;
          font: inherit;
          font-size: 12.5px;
          cursor: pointer;
          transition: border-color 0.12s ease, background-color 0.12s ease;
        }
        .ov-cov--ok {
          background: var(--ok-bg);
          color: var(--ok);
        }
        .ov-cov--danger {
          background: var(--danger-bg);
          color: var(--danger);
        }
        .ov-cov--empty {
          background: var(--surface-muted);
          color: var(--text-3);
          cursor: default;
        }
        .ov-cov.is-selected {
          border: 2px solid var(--primary);
          box-shadow: 0 0 0 2px rgba(21, 89, 218, 0.12);
        }
      `}</style>
    </section>
  );
}

"use client";

import React from "react";
import { CheckCircle2 } from "lucide-react";
import type { Employee, Position, Shift } from "@/lib/types";
import { dowShort, fmtHourRange, ymdOf } from "@/lib/time";
import { avatarTone, resolveShiftKind } from "./shiftHelpers";

export interface PeopleScheduleRow {
  employee: Employee;
  teamName: string;
  totalHours: number;
  assignmentCount: number;
  byDay: Map<
    string,
    Array<{ id: string; shift: Shift; positionName: string; start: string; end: string; overtime: number }>
  >;
}

export interface PositionScheduleRow {
  position: Position;
  totalReq: number;
  totalAsg: number;
  byDay: Map<string, Array<{ shift: Shift; assigned: number; required: number; missing: number }>>;
}

export interface DailyCoverageItem {
  day: string;
  required: number;
  assigned: number;
  missing: number;
}

export interface ScheduleTimelineViewProps {
  viewMode: "people" | "positions";
  days: string[];
  peopleRows: PeopleScheduleRow[];
  positionRows: PositionScheduleRow[];
  dailyCoverage: DailyCoverageItem[];
  totalWeekRequired: number;
  totalWeekMissing: number;
  weekCoveragePct: number;
  onOpenShift: (shiftId: string) => void;
}

export function ScheduleTimelineView({
  viewMode,
  days,
  peopleRows,
  positionRows,
  dailyCoverage,
  totalWeekRequired,
  totalWeekMissing,
  weekCoveragePct,
  onOpenShift,
}: ScheduleTimelineViewProps) {
  const pillClassForCode = (code: "M" | "A" | "N", isShort = false) => {
    if (isShort) return "tl-pill tl-pill--short";
    if (code === "M") return "tl-pill tl-pill--m";
    if (code === "A") return "tl-pill tl-pill--a";
    return "tl-pill tl-pill--n";
  };

  return (
    <>
      <div className="tl-wrap">
        <div className="tl-meta-bar">
          <span className="tl-meta-title">
            {viewMode === "people" ? `NHÂN SỰ (${peopleRows.length})` : `VỊ TRÍ CÔNG VIỆC (${positionRows.length})`}
          </span>
          <div className="tl-legend">
            <span>
              <i className="tl-swatch tl-swatch--m" />
              Ca sáng (M)
            </span>
            <span>
              <i className="tl-swatch tl-swatch--a" />
              Ca chiều (A)
            </span>
            <span>
              <i className="tl-swatch tl-swatch--n" />
              Ca đêm (N)
            </span>
            <span>
              <i className="tl-swatch tl-swatch--short" />
              Thiếu định biên
            </span>
          </div>
        </div>

        <div className="tl-scroll">
          <div className="tl-grid">
            <div className="tl-head-corner">
              {viewMode === "people" ? "Nhân sự · Giờ tuần" : "Vị trí · Định biên"}
            </div>
            {days.map((day, idx) => {
              const [, m, d] = day.split("-");
              const isToday = day === ymdOf(new Date());
              return (
                <div key={day} className={`tl-head-day ${isToday ? "tl-head-day--today" : ""}`}>
                  <span>{dowShort(idx + 1)}</span>
                  <strong className="tabular">{d}/{m}</strong>
                </div>
              );
            })}

            <div className="tl-cov-label">
              <span className={`tl-cov-icon ${totalWeekMissing > 0 ? "tl-cov-icon--warn" : ""}`}>
                <CheckCircle2 size={14} />
              </span>
              <div>
                <div style={{ fontWeight: 650, fontSize: 12.5, color: "var(--text)" }}>
                  {totalWeekMissing === 0 ? "Đủ định biên" : `Thiếu ${totalWeekMissing} lượt`}
                </div>
                <div className="tabular" style={{ fontSize: 11, color: "var(--text-3)" }}>
                  Độ phủ {weekCoveragePct}% · {totalWeekRequired} suất
                </div>
              </div>
            </div>
            {dailyCoverage.map((cov) => (
              <div key={cov.day} className={`tl-cov-cell ${cov.missing > 0 ? "tl-cov-cell--short" : ""}`}>
                {cov.required === 0 ? (
                  <span style={{ color: "var(--text-4)", fontSize: 11 }}>—</span>
                ) : cov.missing > 0 ? (
                  <span className="tl-cov-pill tl-cov-pill--short">Thiếu {cov.missing}</span>
                ) : (
                  <span className="tl-cov-pill tl-cov-pill--ok">
                    Đủ {cov.assigned}/{cov.required}
                  </span>
                )}
              </div>
            ))}

            {viewMode === "people" ? (
              peopleRows.length === 0 ? (
                <div className="tl-empty-row">Không có nhân sự phù hợp bộ lọc.</div>
              ) : (
                peopleRows.map(({ employee, teamName, totalHours, byDay }) => {
                  const tone = avatarTone(employee.name);
                  const initials = employee.name
                    .split(" ")
                    .slice(-2)
                    .map((w) => w[0])
                    .join("")
                    .toUpperCase();
                  return (
                    <React.Fragment key={employee.id}>
                      <div className="tl-row-label">
                        <span className="tl-avatar" style={{ background: tone.bg, color: tone.fg }}>
                          {initials}
                        </span>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="tl-row-name">{employee.name}</div>
                          <div className="tl-row-sub tabular">
                            {teamName} · {totalHours}h / 48h
                          </div>
                          <div
                            style={{
                              height: 4,
                              borderRadius: 999,
                              background: "var(--track)",
                              marginTop: 4,
                              overflow: "hidden",
                            }}
                            aria-hidden="true"
                          >
                            <div
                              style={{
                                height: "100%",
                                width: `${Math.min(100, (totalHours / 48) * 100)}%`,
                                borderRadius: 999,
                                background:
                                  totalHours > 48 ? "var(--heat)" : totalHours >= 36 ? "var(--ok)" : "var(--primary)",
                              }}
                            />
                          </div>
                        </div>
                      </div>
                      {days.map((day) => {
                        const dayAsgs = byDay.get(day) ?? [];
                        return (
                          <div key={day} className="tl-cell">
                            {dayAsgs.map((a) => {
                              const shiftKind = resolveShiftKind(a.shift);
                              return (
                                <button
                                  key={a.id}
                                  type="button"
                                  className={pillClassForCode(shiftKind.code)}
                                  onClick={() => onOpenShift(a.shift.id)}
                                  title={`${shiftKind.label} (${shiftKind.code}) · ${a.positionName} · ${fmtHourRange(
                                    a.start,
                                    a.end,
                                  )}`}
                                >
                                  <span className="tl-pill__title">
                                    {shiftKind.label} ({shiftKind.code}) · {a.positionName}
                                  </span>
                                  <span className="tl-pill__time tabular">{fmtHourRange(a.start, a.end)}</span>
                                </button>
                              );
                            })}
                          </div>
                        );
                      })}
                    </React.Fragment>
                  );
                })
              )
            ) : positionRows.length === 0 ? (
              <div className="tl-empty-row">Không có vị trí phù hợp bộ lọc.</div>
            ) : (
              positionRows.map(({ position, totalReq, totalAsg, byDay }) => (
                <React.Fragment key={position.id}>
                  <div className="tl-row-label">
                    <div style={{ minWidth: 0 }}>
                      <div className="tl-row-name">{position.name}</div>
                      <div className="tl-row-sub tabular">
                        {totalAsg}/{totalReq} lượt tuần
                      </div>
                    </div>
                  </div>
                  {days.map((day) => {
                    const cells = byDay.get(day) ?? [];
                    return (
                      <div key={day} className="tl-cell">
                        {cells.map((c) => {
                          const shiftKind = resolveShiftKind(c.shift);
                          const isShort = c.missing > 0;
                          return (
                            <button
                              key={c.shift.id}
                              type="button"
                              className={pillClassForCode(shiftKind.code, isShort)}
                              onClick={() => onOpenShift(c.shift.id)}
                            >
                              <span className="tl-pill__title">
                                {shiftKind.label} ({shiftKind.code}) · {c.assigned}/{c.required}
                              </span>
                              <span className="tl-pill__time tabular">
                                {isShort ? `Thiếu ${c.missing}` : fmtHourRange(c.shift.starts_at, c.shift.ends_at)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </React.Fragment>
              ))
            )}
          </div>
        </div>
      </div>

      <style jsx>{`
        .tl-wrap {
          border-top: 1px solid var(--hairline);
        }
        .tl-meta-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          flex-wrap: wrap;
          padding: 10px 18px;
          background: var(--surface-muted);
          border-bottom: 1px solid var(--hairline);
        }
        .tl-meta-title {
          font-size: 11px;
          font-weight: 700;
          letter-spacing: 0.05em;
          color: var(--text-3);
        }
        .tl-legend {
          display: flex;
          align-items: center;
          gap: 14px;
          flex-wrap: wrap;
          font-size: 11.5px;
          color: var(--text-2);
        }
        .tl-legend span {
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .tl-swatch {
          width: 11px;
          height: 11px;
          border-radius: 3px;
          display: inline-block;
        }
        .tl-swatch--m {
          background: var(--ok-bg);
          border: 1px solid rgba(21, 128, 61, 0.35);
        }
        .tl-swatch--a {
          background: var(--primary-soft);
          border: 1px solid rgba(7, 89, 232, 0.35);
        }
        .tl-swatch--n {
          background: #1e293b;
        }
        .tl-swatch--short {
          background: var(--danger-bg);
          border: 1px dashed var(--danger);
        }
        .tl-scroll {
          overflow-x: auto;
        }
        .tl-grid {
          display: grid;
          grid-template-columns: 210px repeat(7, minmax(126px, 1fr));
          min-width: 1090px;
        }
        .tl-head-corner {
          position: sticky;
          left: 0;
          z-index: 3;
          background: var(--surface);
          border-bottom: 1px solid var(--hairline);
          border-right: 1px solid var(--hairline);
          padding: 10px 16px;
          font-size: 11.5px;
          font-weight: 600;
          color: var(--text-3);
          display: flex;
          align-items: center;
        }
        .tl-head-day {
          padding: 9px 10px;
          border-bottom: 1px solid var(--hairline);
          border-right: 1px solid var(--hairline);
          background: var(--surface);
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          font-size: 12px;
          color: var(--text-2);
        }
        .tl-head-day:last-of-type {
          border-right: 0;
        }
        .tl-head-day strong {
          font-size: 12px;
          color: var(--text);
        }
        .tl-head-day--today {
          background: var(--primary-tint);
          color: var(--primary);
        }
        .tl-head-day--today strong {
          color: var(--primary);
        }
        .tl-cov-label {
          position: sticky;
          left: 0;
          z-index: 2;
          background: #f8fafc;
          border-bottom: 1px solid var(--hairline);
          border-right: 1px solid var(--hairline);
          padding: 10px 16px;
          display: flex;
          align-items: center;
          gap: 9px;
        }
        .tl-cov-icon {
          width: 24px;
          height: 24px;
          border-radius: 999px;
          background: var(--ok-bg);
          color: var(--ok);
          display: grid;
          place-items: center;
          flex-shrink: 0;
        }
        .tl-cov-icon--warn {
          background: var(--danger-bg);
          color: var(--danger);
        }
        .tl-cov-cell {
          padding: 8px;
          border-bottom: 1px solid var(--hairline);
          border-right: 1px solid var(--hairline);
          background: #f8fafc;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .tl-cov-pill {
          font-size: 11px;
          font-weight: 600;
          padding: 3px 8px;
          border-radius: 6px;
          font-variant-numeric: tabular-nums;
        }
        .tl-cov-pill--ok {
          background: var(--ok-bg);
          color: var(--ok);
        }
        .tl-cov-pill--short {
          background: var(--danger-bg);
          color: var(--danger);
          border: 1px dashed rgba(220, 38, 38, 0.4);
        }
        .tl-row-label {
          position: sticky;
          left: 0;
          z-index: 2;
          background: var(--surface);
          border-bottom: 1px solid var(--hairline);
          border-right: 1px solid var(--hairline);
          padding: 10px 14px;
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
        }
        .tl-avatar {
          width: 28px;
          height: 28px;
          border-radius: 999px;
          display: grid;
          place-items: center;
          font-size: 11px;
          font-weight: 700;
          flex-shrink: 0;
        }
        .tl-row-name {
          font-size: 13px;
          font-weight: 600;
          color: var(--text);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .tl-row-sub {
          font-size: 11px;
          color: var(--text-3);
          margin-top: 1px;
        }
        .tl-cell {
          padding: 6px;
          border-bottom: 1px solid var(--hairline);
          border-right: 1px solid var(--hairline);
          display: flex;
          flex-direction: column;
          gap: 5px;
          min-height: 54px;
          background: var(--surface);
        }
        .tl-pill {
          width: 100%;
          text-align: left;
          border-radius: 8px;
          padding: 6px 8px;
          cursor: pointer;
          display: flex;
          flex-direction: column;
          gap: 2px;
          transition: transform 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
        }
        .tl-pill:hover {
          transform: translateY(-1px);
          box-shadow: var(--sh-panel);
        }
        .tl-pill--m {
          background: var(--ok-bg);
          border: 1px solid rgba(21, 128, 61, 0.25);
          color: var(--ok);
        }
        .tl-pill--m .tl-pill__time {
          color: var(--ok);
          opacity: 0.85;
        }
        .tl-pill--a {
          background: var(--primary-soft);
          border: 1px solid rgba(7, 89, 232, 0.25);
          color: var(--primary-soft-text);
        }
        .tl-pill--a .tl-pill__time {
          color: var(--primary-soft-text);
          opacity: 0.85;
        }
        .tl-pill--n {
          background: #1e293b;
          border: 1px solid #0f172a;
          color: #f8fafc;
        }
        .tl-pill--n .tl-pill__time {
          color: #cbd5e1;
        }
        .tl-pill--short {
          background: var(--danger-bg);
          border: 1px dashed rgba(220, 38, 38, 0.55);
          color: #991b1b;
        }
        .tl-pill--short .tl-pill__time {
          color: var(--danger);
        }
        .tl-pill__title {
          font-size: 11.5px;
          font-weight: 600;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .tl-pill__time {
          font-size: 10.5px;
          color: var(--text-3);
        }
        .tl-empty-row {
          grid-column: 1 / -1;
          padding: 28px;
          text-align: center;
          color: var(--text-3);
          font-size: 13px;
        }
      `}</style>
    </>
  );
}

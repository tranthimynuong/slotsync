"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Printer } from "lucide-react";
import { api, type AnnualPlan } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import type { Team } from "@/lib/types";
import { addDays } from "@/lib/time";
import { Badge, ErrorPanel, LoadingPanel, Segmented } from "@/components/ui";

type QuarterFilter = "ALL" | "Q1" | "Q2" | "Q3" | "Q4";
type ShiftCode = "M" | "A" | "N" | "O";

// Standard 4-team / 3-shift (8h) continuous 24/7 rotation: 2 Morning - 2 Afternoon - 2 Night - 2 Off
const ROTATION_8D: readonly ShiftCode[] = ["M", "M", "A", "A", "N", "N", "O", "O"];

const SHIFT_META: Record<ShiftCode, { label: string; time: string }> = {
  M: { label: "Ca sáng", time: "06:00–14:00" },
  A: { label: "Ca chiều", time: "14:00–22:00" },
  N: { label: "Ca đêm", time: "22:00–06:00" },
  O: { label: "Nghỉ / Off", time: "Nghỉ theo chu kỳ" },
};

function isoWeek1Monday(year: number): string {
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const dow = jan4.getUTCDay() || 7;
  const mon = new Date(jan4.getTime() - (dow - 1) * 86_400_000);
  return mon.toISOString().slice(0, 10);
}

function shiftCodeForTeamDay(team: Team, teamIndex: number, ymd: string): ShiftCode {
  const anchor = new Date(`${team.cycle_start || "2026-01-05"}T00:00:00Z`).getTime();
  const target = new Date(`${ymd}T00:00:00Z`).getTime();
  const diffDays = Math.floor((target - anchor) / 86_400_000);
  // Stagger each team by 2 days across the 8-day cycle so every day covers M, A, N, and O
  const offset = (teamIndex % 4) * 2;
  const idx = (((diffDays + offset) % 8) + 8) % 8;
  return ROTATION_8D[idx];
}

function fmtShortDm(ymd: string): string {
  return `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;
}

function getFixedHolidays(year: number): Map<string, string> {
  return new Map<string, string>([
    [`${year}-01-01`, "Tết Dương lịch (1/1)"],
    [`${year}-04-30`, "Ngày Giải phóng miền Nam (30/4)"],
    [`${year}-05-01`, "Quốc tế Lao động (1/5)"],
    [`${year}-09-02`, "Ngày Quốc khánh (2/9)"],
    [`${year}-09-03`, "Nghỉ lễ Quốc khánh"],
  ]);
}

const DAY_HEADERS = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"] as const;

export function AnnualTeamShiftMatrix({
  initialYear,
  onSelectWeek,
}: {
  initialYear?: number;
  onSelectWeek?: (weekStart: string) => void;
} = {}) {
  const { user, toast } = useAuth();
  const canPublish = hasPermission(user, "planning.publish");
  const [year, setYear] = useState(() => initialYear ?? new Date().getFullYear());
  const [teams, setTeams] = useState<Team[]>([]);
  const [plans, setPlans] = useState<AnnualPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quarter, setQuarter] = useState<QuarterFilter>("ALL");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [teamRes, planRes] = await Promise.all([api.teams(), api.annualPlans()]);
      setTeams([...teamRes.items].sort((a, b) => a.code.localeCompare(b.code)));
      setPlans(planRes);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const yearPlans = useMemo(() => plans.filter((p) => p.plan_year === year), [plans, year]);
  const draftPlans = useMemo(() => yearPlans.filter((p) => p.status === "DRAFT"), [yearPlans]);
  const activePlans = useMemo(() => yearPlans.filter((p) => p.status === "ACTIVE"), [yearPlans]);
  const holidays = useMemo(() => getFixedHolidays(year), [year]);

  const handlePublishYear = async () => {
    if (publishing || draftPlans.length === 0) return;
    setPublishing(true);
    setError(null);
    try {
      for (const p of draftPlans) {
        await api.publishAnnualPlan(p.id, p.revision);
      }
      toast(`Đã ban hành ${draftPlans.length} kế hoạch năm ${year}.`, "success");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPublishing(false);
    }
  };

  const quarters = useMemo(() => {
    const ww1 = isoWeek1Monday(year);
    const allWeeks = Array.from({ length: 52 }, (_, i) => {
      const start = addDays(ww1, i * 7);
      const end = addDays(start, 6);
      const days = Array.from({ length: 7 }, (_, d) => addDays(start, d));
      return {
        ww: `WW${String(i + 1).padStart(2, "0")}`,
        start,
        end,
        days,
      };
    });
    return [
      { id: "Q1" as const, title: "Q1 | WW01–WW13", weeks: allWeeks.slice(0, 13) },
      { id: "Q2" as const, title: "Q2 | WW14–WW26", weeks: allWeeks.slice(13, 26) },
      { id: "Q3" as const, title: "Q3 | WW27–WW39", weeks: allWeeks.slice(26, 39) },
      { id: "Q4" as const, title: "Q4 | WW40–WW52", weeks: allWeeks.slice(39, 52) },
    ];
  }, [year]);

  const visibleQuarters = quarter === "ALL" ? quarters : quarters.filter((q) => q.id === quarter);
  const firstWeek = quarters[0].weeks[0];
  const lastWeek = quarters[3].weeks[12];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">FY{year} ANNUAL SHIFT SCHEDULE · 年間シフト表 · ISO WW01–WW52</div>
          <h1 className="page-title">Lịch phân ca năm {year}</h1>
          <p className="page-sub tabular">
            Mô hình 4 Tổ / 3 Ca 8 tiếng / 24 giờ ({fmtShortDm(firstWeek.start)}/{year} – {fmtShortDm(lastWeek.end)}/{lastWeek.end.slice(0, 4)})
          </p>
        </div>

        <div className="page-actions no-print">
          <div className="fy-stepper" role="group" aria-label="Chọn năm">
            <button type="button" onClick={() => setYear((y) => Math.max(2020, y - 1))} aria-label="Năm trước">
              ‹
            </button>
            <strong className="tabular">{year}</strong>
            <button type="button" onClick={() => setYear((y) => Math.min(2035, y + 1))} aria-label="Năm sau">
              ›
            </button>
          </div>

          {yearPlans.length > 0 && (
            <Badge tone={draftPlans.length > 0 ? "warn" : "ok"}>
              {draftPlans.length > 0
                ? `${draftPlans.length} bản nháp chờ ban hành`
                : `Đã ban hành (${activePlans.length}/${yearPlans.length})`}
            </Badge>
          )}

          {canPublish && draftPlans.length > 0 && (
            <button type="button" className="btn btn--primary btn--sm" disabled={publishing} onClick={handlePublishYear}>
              <CheckCircle2 size={14} /> {publishing ? "Đang ban hành…" : `Ban hành lịch năm ${year}`}
            </button>
          )}

          <button type="button" className="btn btn--secondary btn--sm" onClick={() => window.print()}>
            <Printer size={14} /> In / PDF
          </button>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={5} />
      ) : (
        <section className="panel" aria-label={`Lịch phân ca năm ${year} theo 4 tổ và 3 ca 8 tiếng`}>
          <div className="panel-head" style={{ flexWrap: "wrap", gap: 12 }}>
            <div className="shift-legend">
              <span>
                <i className="shift-chip shift-chip--m">M</i> Ca sáng (06:00–14:00)
              </span>
              <span>
                <i className="shift-chip shift-chip--a">A</i> Ca chiều (14:00–22:00)
              </span>
              <span>
                <i className="shift-chip shift-chip--n">N</i> Ca đêm (22:00–06:00)
              </span>
              <span>
                <i className="shift-chip shift-chip--o">O</i> Nghỉ / Off
              </span>
              <span>
                <i className="shift-chip shift-chip--holiday">L</i> Ngày lễ VN
              </span>
            </div>

            <div className="no-print">
              <Segmented
                value={quarter}
                onChange={setQuarter}
                options={[
                  { value: "ALL", label: "Cả 4 quý" },
                  { value: "Q1", label: "Q1" },
                  { value: "Q2", label: "Q2" },
                  { value: "Q3", label: "Q3" },
                  { value: "Q4", label: "Q4" },
                ]}
              />
            </div>
          </div>

          <div className="panel-body">
            <div className="quarters-stack">
              {visibleQuarters.map((q) => (
                <div key={q.id} className="quarter-block">
                  <div className="quarter-bar">{q.title}</div>
                  <div className="quarter-scroll">
                    <table className="fy-table tabular">
                      <thead>
                        <tr>
                          <th rowSpan={2} className="fy-team-col">
                            TỔ / TEAM
                          </th>
                          {q.weeks.map((w) => (
                            <th key={w.ww} colSpan={7} className="fy-ww-head">
                              {onSelectWeek ? (
                                <button
                                  type="button"
                                  className="fy-ww-btn"
                                  onClick={() => onSelectWeek(w.start)}
                                  title={`Mở lịch tuần ${w.ww} (${fmtShortDm(w.start)} – ${fmtShortDm(w.end)})`}
                                >
                                  <strong>{w.ww}</strong>
                                  <span>
                                    {fmtShortDm(w.start)} – {fmtShortDm(w.end)}
                                  </span>
                                </button>
                              ) : (
                                <div className="fy-ww-static">
                                  <strong>{w.ww}</strong>
                                  <span>
                                    {fmtShortDm(w.start)} – {fmtShortDm(w.end)}
                                  </span>
                                </div>
                              )}
                            </th>
                          ))}
                        </tr>
                        <tr>
                          {q.weeks.map((w) =>
                            DAY_HEADERS.map((dh, idx) => (
                              <th key={`${w.ww}-${dh}`} className={`fy-dow-head ${idx === 6 ? "fy-week-end" : ""}`}>
                                {dh}
                              </th>
                            )),
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {teams.map((team, teamIdx) => (
                          <tr key={team.id}>
                            <th scope="row" className="fy-team-cell">
                              {team.name}
                            </th>
                            {q.weeks.map((w) =>
                              w.days.map((ymd, idx) => {
                                const code = shiftCodeForTeamDay(team, teamIdx, ymd);
                                const holidayName = holidays.get(ymd);
                                const meta = SHIFT_META[code];
                                return (
                                  <td
                                    key={`${team.id}-${ymd}`}
                                    className={`fy-cell fy-cell--${code.toLowerCase()} ${holidayName ? "fy-cell--holiday" : ""} ${idx === 6 ? "fy-week-end" : ""}`}
                                    title={`${team.name} · ${ymd} (${DAY_HEADERS[idx]}): ${meta.label} (${meta.time})${
                                      holidayName ? ` · ${holidayName}` : ""
                                    }`}
                                  >
                                    {code}
                                  </td>
                                );
                              }),
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
            <p className="fy-footnote">
              Chu kỳ mỗi tổ: <strong>2 sáng – 2 chiều – 2 đêm – 2 nghỉ</strong> (3 ca × 8 giờ, mỗi ngày luôn có 1 tổ cho từng ca và 1 tổ nghỉ để dễ bố trí tăng ca / bù người).
            </p>
          </div>
        </section>
      )}

      <style jsx>{`
        .fy-stepper {
          display: inline-flex;
          align-items: center;
          gap: 2px;
          background: var(--surface);
          border: 1px solid var(--hairline-strong);
          border-radius: var(--r-pill);
          padding: 2px;
        }
        .fy-stepper button {
          width: 28px;
          height: 28px;
          border: 0;
          border-radius: 50%;
          background: transparent;
          color: var(--text);
          font-size: 16px;
          cursor: pointer;
        }
        .fy-stepper button:hover {
          background: var(--hover);
        }
        .fy-stepper strong {
          padding: 0 10px;
          font-size: 13.5px;
        }
        .shift-legend {
          display: flex;
          flex-wrap: wrap;
          gap: 14px;
          align-items: center;
          font-size: 12px;
          color: var(--text-2);
        }
        .shift-legend span {
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .shift-chip {
          display: inline-grid;
          place-items: center;
          width: 20px;
          height: 20px;
          border-radius: 5px;
          font-style: normal;
          font-size: 11px;
          font-weight: 700;
        }
        .shift-chip--m {
          background: var(--ok-bg);
          color: var(--ok);
          border: 1px solid rgba(21, 128, 61, 0.22);
        }
        .shift-chip--a {
          background: var(--primary-soft);
          color: var(--primary-soft-text);
          border: 1px solid rgba(7, 89, 232, 0.22);
        }
        .shift-chip--n {
          background: var(--text);
          color: #ffffff;
        }
        .shift-chip--o {
          background: var(--surface-muted);
          color: var(--text-3);
          border: 1px solid var(--hairline-strong);
        }
        .shift-chip--holiday {
          background: var(--heat-bg);
          color: var(--heat);
          border: 1px solid rgba(180, 83, 9, 0.25);
        }
        .quarters-stack {
          display: flex;
          flex-direction: column;
          gap: 18px;
        }
        .quarter-block {
          border: 1px solid var(--hairline-strong);
          border-radius: var(--r-card);
          overflow: hidden;
          background: var(--surface);
        }
        .quarter-bar {
          background: var(--primary-tint);
          color: var(--primary-soft-text);
          border-bottom: 1px solid var(--hairline-strong);
          font-size: 12px;
          font-weight: 700;
          letter-spacing: 0.03em;
          padding: 8px 14px;
        }
        .quarter-scroll {
          overflow-x: auto;
        }
        .fy-table {
          border-collapse: collapse;
          width: max-content;
          min-width: 100%;
          font-size: 11px;
        }
        .fy-team-col {
          position: sticky;
          left: 0;
          z-index: 3;
          background: var(--surface-muted);
          color: var(--text);
          padding: 6px 12px;
          text-align: left;
          min-width: 116px;
          border-right: 2px solid var(--faint);
          border-bottom: 1px solid var(--hairline-strong);
          font-size: 11px;
        }
        .fy-ww-head {
          background: var(--primary-tint);
          color: var(--text);
          border-right: 2px solid var(--faint);
          border-bottom: 1px solid var(--hairline-strong);
          padding: 0;
        }
        .fy-ww-btn,
        .fy-ww-static {
          display: flex;
          flex-direction: column;
          align-items: center;
          width: 100%;
          padding: 5px 3px;
          border: 0;
          background: transparent;
          color: inherit;
          font: inherit;
          line-height: 1.25;
        }
        .fy-ww-btn {
          cursor: pointer;
          transition: background-color 0.15s ease;
        }
        .fy-ww-btn:hover {
          background: var(--primary-soft);
          color: var(--primary);
        }
        .fy-ww-btn strong,
        .fy-ww-static strong {
          font-size: 11px;
          font-weight: 700;
        }
        .fy-ww-btn span,
        .fy-ww-static span {
          font-size: 9px;
          color: var(--text-3);
          white-space: nowrap;
        }
        .fy-dow-head {
          background: var(--surface-muted);
          color: var(--text-2);
          font-size: 9.5px;
          font-weight: 700;
          text-align: center;
          padding: 4px 2px;
          min-width: 22px;
          border-right: 1px solid var(--hairline);
          border-bottom: 1px solid var(--hairline-strong);
        }
        .fy-team-cell {
          position: sticky;
          left: 0;
          z-index: 2;
          background: var(--surface);
          color: var(--text);
          font-weight: 700;
          font-size: 12px;
          padding: 7px 12px;
          text-align: left;
          white-space: nowrap;
          border-right: 2px solid var(--faint);
          border-bottom: 1px solid var(--hairline);
        }
        .fy-cell {
          text-align: center;
          font-weight: 700;
          font-size: 10.5px;
          padding: 6px 2px;
          min-width: 22px;
          border-right: 1px solid rgba(33, 66, 119, 0.08);
          border-bottom: 1px solid var(--hairline);
        }
        .fy-cell--m {
          background: var(--ok-bg);
          color: var(--ok);
        }
        .fy-cell--a {
          background: var(--primary-soft);
          color: var(--primary-soft-text);
        }
        .fy-cell--n {
          background: var(--text);
          color: #ffffff;
        }
        .fy-cell--o {
          background: var(--surface-muted);
          color: var(--text-3);
        }
        .fy-cell--holiday {
          box-shadow: inset 0 -2px 0 var(--heat);
        }
        .fy-week-end {
          border-right: 2px solid var(--faint) !important;
        }
        .fy-footnote {
          margin-top: 12px;
          font-size: 12px;
          color: var(--text-3);
        }
      `}</style>
    </>
  );
}

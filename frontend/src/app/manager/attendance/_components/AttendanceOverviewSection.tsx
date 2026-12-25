"use client";

import { useMemo } from "react";
import type { AttendanceAdjustment, AttendanceEntry, TimesheetPeriod } from "@/lib/api";
import { Badge } from "@/components/ui";
import { PERIOD_STATUS_LABEL } from "./attendanceConstants";

interface AttendanceOverviewSectionProps {
  selectedPeriod: TimesheetPeriod;
  entries: AttendanceEntry[];
  adjustments: AttendanceAdjustment[];
  calendarSelection: string;
  onSelectDate: (date: string) => void;
}

export function AttendanceOverviewSection({
  selectedPeriod,
  entries,
  adjustments,
  calendarSelection,
  onSelectDate,
}: AttendanceOverviewSectionProps) {
  const attendanceOverview = useMemo(() => {
    const monthKey = selectedPeriod.period_month.slice(0, 7);
    const [year, month] = monthKey.split("-").map(Number);
    if (!year || !month || month > 12) return null;

    const periodEntries = entries.filter(
      (entry) => entry.period_id === selectedPeriod.id && entry.work_date.startsWith(monthKey),
    );
    const periodAdjustments = adjustments.filter((adjustment) => adjustment.period_id === selectedPeriod.id);
    const rejectedIds = new Set(
      periodAdjustments
        .filter((adjustment) => adjustment.status === "REJECTED" && adjustment.entry_id)
        .map((adjustment) => adjustment.entry_id),
    );
    const approvedIds = new Set(
      periodAdjustments
        .filter((adjustment) => adjustment.status === "APPROVED" && adjustment.entry_id)
        .map((adjustment) => adjustment.entry_id),
    );

    const days = Array.from({ length: new Date(year, month, 0).getDate() }, (_, index) => {
      const date = `${monthKey}-${String(index + 1).padStart(2, "0")}`;
      const dailyEntries = periodEntries.filter((entry) => entry.work_date.slice(0, 10) === date);
      let ok = 0;
      let exception = 0;
      let failed = 0;
      for (const entry of dailyEntries) {
        if (rejectedIds.has(entry.id) || entry.anomaly_code?.includes("MISSING_CHECK") || entry.anomaly_code?.includes("ERROR")) {
          failed++;
        } else if (entry.anomaly_code || entry.late_minutes > 0 || entry.early_leave_minutes > 0) {
          exception++;
        } else if (entry.check_in_at && entry.check_out_at) {
          ok++;
        } else {
          failed++;
        }
      }
      return { date, day: index + 1, total: dailyEntries.length, ok, exception, failed };
    });

    const distribution = [
      {
        label: "Đi muộn / Về sớm",
        count: periodEntries.filter((entry) => entry.late_minutes > 0 || entry.early_leave_minutes > 0).length,
        color: "var(--heat)",
      },
      {
        label: "Thiếu check-out",
        count: periodEntries.filter(
          (entry) => entry.anomaly_code?.includes("MISSING_CHECK_OUT") || Boolean(entry.check_in_at && !entry.check_out_at),
        ).length,
        color: "var(--danger)",
      },
      {
        label: "Làm ngoài lịch / OT chờ duyệt",
        count: periodEntries.filter(
          (entry) => entry.anomaly_code === "UNSCHEDULED_WORK" || (entry.pending_ot_minutes > 0 && !entry.ot_approved),
        ).length,
        color: "var(--heat)",
      },
      {
        label: "Đã xác nhận",
        count: periodEntries.filter(
          (entry) =>
            entry.confirmed_by_lead_id ||
            entry.confirmed_by_manager_id ||
            entry.anomaly_resolved ||
            approvedIds.has(entry.id),
        ).length,
        color: "var(--primary)",
      },
    ];

    return {
      monthKey,
      days,
      offset: (new Date(year, month - 1, 1).getDay() + 6) % 7,
      total: periodEntries.length,
      distribution,
    };
  }, [selectedPeriod, entries, adjustments]);

  if (!attendanceOverview) return null;

  const selectedCalendarDay = attendanceOverview.days.find((day) => day.date === calendarSelection);

  return (
    <section aria-labelledby="attendance-overview-title" style={{ marginBottom: 16 }}>
      <h2 id="attendance-overview-title" className="panel-title" style={{ marginBottom: 12 }}>
        Lịch chấm công tháng & Phân bố ngoại lệ
      </h2>
      <div className="attendance-overview-grid">
        <div className="panel">
          <div className="panel-head" style={{ flexWrap: "wrap", gap: 8 }}>
            <div>
              <h3 className="panel-title">
                Tháng {attendanceOverview.monthKey.slice(5)} / {attendanceOverview.monthKey.slice(0, 4)}
              </h3>
              <p className="panel-sub">
                {attendanceOverview.total.toLocaleString("vi-VN")} dòng công trong kỳ · Chọn ngày để xem trạng thái
              </p>
            </div>
            <Badge tone="accent">{PERIOD_STATUS_LABEL[selectedPeriod.status]}</Badge>
          </div>
          <div className="panel-body">
            <div className="attendance-legend">
              {[
                { label: "Đúng giờ", color: "var(--ok)" },
                { label: "Ngoại lệ", color: "var(--heat)" },
                { label: "Bị từ chối / Lỗi", color: "var(--danger)" },
              ].map((item) => (
                <span key={item.label}>
                  <i style={{ background: item.color }} aria-hidden="true" />
                  {item.label}
                </span>
              ))}
            </div>
            <div className="attendance-month" aria-label={`Lịch chấm công ${attendanceOverview.monthKey}`}>
              {["T2", "T3", "T4", "T5", "T6", "T7", "CN"].map((day) => (
                <span key={day} className="attendance-weekday">
                  {day}
                </span>
              ))}
              {Array.from({ length: attendanceOverview.offset }, (_, index) => (
                <span key={`blank-${index}`} aria-hidden="true" />
              ))}
              {attendanceOverview.days.map((day) => (
                <button
                  type="button"
                  key={day.date}
                  className={`attendance-day${selectedCalendarDay?.date === day.date ? " attendance-day--selected" : ""}`}
                  aria-pressed={selectedCalendarDay?.date === day.date}
                  aria-label={`Ngày ${day.day}: ${day.total} dòng công, ${day.ok} đúng giờ, ${day.exception} ngoại lệ, ${day.failed} bị từ chối hoặc lỗi`}
                  onClick={() => onSelectDate(calendarSelection === day.date ? "" : day.date)}
                >
                  <strong className="tabular-nums">{day.day}</strong>
                  <span className="attendance-day-count tabular-nums">
                    {day.total > 0 ? `${day.total} lượt` : "—"}
                  </span>
                  <span className="attendance-day-dots" aria-hidden="true">
                    {day.ok > 0 && <i style={{ background: "var(--ok)" }} />}
                    {day.exception > 0 && <i style={{ background: "var(--heat)" }} />}
                    {day.failed > 0 && <i style={{ background: "var(--danger)" }} />}
                  </span>
                </button>
              ))}
            </div>
            <div className="attendance-day-summary" aria-live="polite">
              {selectedCalendarDay ? (
                <>
                  <strong>Ngày {selectedCalendarDay.day}</strong>
                  <span>
                    {selectedCalendarDay.ok} đúng giờ · {selectedCalendarDay.exception} ngoại lệ ·{" "}
                    {selectedCalendarDay.failed} bị từ chối / lỗi
                  </span>
                  <button type="button" className="btn btn--secondary btn--sm" onClick={() => onSelectDate("")}>
                    Bỏ chọn
                  </button>
                </>
              ) : (
                <span>
                  {attendanceOverview.total > 0
                    ? "Mỗi lượt tương ứng một dòng công theo ca."
                    : "Chưa có dữ liệu chấm công trong tháng này."}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <div>
              <h3 className="panel-title">Phân bố ngoại lệ trong kỳ</h3>
              <p className="panel-sub">Toàn bộ dữ liệu của kỳ đang chọn</p>
            </div>
          </div>
          <div className="panel-body" style={{ display: "grid", gap: 24 }}>
            {attendanceOverview.distribution.map((item) => {
              const percentage = attendanceOverview.total > 0 ? (item.count / attendanceOverview.total) * 100 : 0;
              return (
                <div key={item.label}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 9, fontSize: 13 }}>
                    <span>{item.label}</span>
                    <strong className="tabular-nums">
                      {item.count.toLocaleString("vi-VN")}{" "}
                      <span style={{ color: "var(--text-3)", fontWeight: 400 }}>
                        · {percentage.toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%
                      </span>
                    </strong>
                  </div>
                  <div
                    role="progressbar"
                    aria-label={item.label}
                    aria-valuemin={0}
                    aria-valuemax={attendanceOverview.total || 1}
                    aria-valuenow={item.count}
                    style={{ height: 8, borderRadius: 99, background: "var(--track)", overflow: "hidden" }}
                  >
                    <div
                      style={{
                        width: `${percentage}%`,
                        height: "100%",
                        borderRadius: 99,
                        background: item.color,
                      }}
                    />
                  </div>
                </div>
              );
            })}
            <p className="panel-sub">
              Tỷ lệ trên {attendanceOverview.total.toLocaleString("vi-VN")} dòng công. Một dòng có thể thuộc nhiều nhóm;
              xác nhận không xóa dấu hiệu ngoại lệ.
            </p>
          </div>
        </div>
      </div>

      <style jsx>{`
        .tabular-nums { font-variant-numeric: tabular-nums; }
        .attendance-overview-grid { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 16px; align-items: start; }
        .attendance-legend { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 16px; color: var(--text-2); font-size: 11px; }
        .attendance-legend span { display: inline-flex; align-items: center; gap: 5px; }
        .attendance-legend i, .attendance-day-dots i { width: 6px; height: 6px; border-radius: 50%; display: inline-block; flex: none; }
        .attendance-month { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 5px; }
        .attendance-weekday { text-align: center; font-size: 11px; color: var(--text-3); padding-bottom: 7px; }
        .attendance-day { display: flex; flex-direction: column; align-items: flex-start; gap: 5px; min-width: 0; min-height: 76px; padding: 8px; border: 1px solid var(--hairline); border-radius: 8px; background: var(--surface-muted); color: var(--text); cursor: pointer; text-align: left; font-size: 12px; }
        .attendance-day:hover { background: var(--primary-tint); border-color: var(--primary); }
        .attendance-day--selected { background: var(--primary-soft); border-color: var(--primary); box-shadow: inset 0 0 0 1px var(--primary); }
        .attendance-day-count { color: var(--text-3); font-size: 10px; overflow-wrap: anywhere; }
        .attendance-day-dots { display: flex; gap: 4px; min-height: 6px; margin-top: auto; }
        .attendance-day-summary { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-height: 46px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--hairline); color: var(--text-2); font-size: 12px; }
        @media (max-width: 1000px) { .attendance-overview-grid { grid-template-columns: minmax(0, 1fr); } }
        @media (max-width: 480px) { .attendance-month { gap: 3px; } .attendance-day { min-height: 70px; padding: 5px 3px; } .attendance-day-dots { gap: 3px; } .attendance-day-dots i { width: 5px; height: 5px; } }
      `}</style>
    </section>
  );
}

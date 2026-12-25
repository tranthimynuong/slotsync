"use client";

import { Check } from "lucide-react";
import type { AttendanceEntry, TimesheetPeriod } from "@/lib/api";
import { fmtDateTime, fmtMinutes } from "@/lib/time";
import { Badge } from "@/components/ui";

interface AttendanceEntriesPanelProps {
  entries: AttendanceEntry[];
  selectedPeriod: TimesheetPeriod | null;
  drillEmpId: string;
  canConfirm: boolean;
  isManager: boolean;
  busy: boolean;
  entryNotes: Record<string, string>;
  empName: (id: string) => string;
  onEntryNoteChange: (entryId: string, note: string) => void;
  onConfirmEntry: (entryId: string, approveOt: boolean) => void;
  onBulkConfirmFiltered: (approveOt: boolean) => void;
}

export function AttendanceEntriesPanel({
  entries,
  selectedPeriod,
  drillEmpId,
  canConfirm,
  isManager,
  busy,
  entryNotes,
  empName,
  onEntryNoteChange,
  onConfirmEntry,
  onBulkConfirmFiltered,
}: AttendanceEntriesPanelProps) {
  const hasBulkTargets =
    canConfirm &&
    selectedPeriod?.status !== "LOCKED" &&
    entries.some((e) => !e.anomaly_resolved || (e.pending_ot_minutes > 0 && !e.ot_approved));

  return (
    <section className="panel" style={{ marginBottom: 16 }}>
      <div
        className="panel-head"
        style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}
      >
        <h2 className="panel-title">
          Chi tiết công theo ca ({entries.length})
          {drillEmpId ? ` · ${empName(drillEmpId)}` : ""}
        </h2>
        {hasBulkTargets && (
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={busy}
            onClick={() => onBulkConfirmFiltered(isManager)}
          >
            <Check size={14} aria-hidden="true" /> Xác nhận tất cả theo bộ lọc
          </button>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="panel-body" style={{ color: "var(--text-3)", fontSize: 13 }}>
          Không có dòng ca phù hợp bộ lọc.
        </div>
      ) : (
        entries.map((e) => {
          const approvedOt =
            e.ot_weekday_minutes +
            e.ot_weekend_minutes +
            e.ot_holiday_minutes +
            e.ot_night_weekday_minutes +
            e.ot_night_weekend_minutes +
            e.ot_night_holiday_minutes;
          const needsConfirm =
            canConfirm &&
            selectedPeriod?.status !== "LOCKED" &&
            (!e.anomaly_resolved || (e.pending_ot_minutes > 0 && !e.ot_approved));

          return (
            <div key={e.id} className="panel-row" style={{ flexWrap: "wrap", gap: 10 }}>
              <div>
                <strong>{empName(e.employee_id)}</strong> · <span className="tabular">{e.work_date}</span>{" "}
                {e.anomaly_code ? (
                  <Badge tone={e.anomaly_resolved ? "ok" : "warn"}>{e.anomaly_code}</Badge>
                ) : (
                  <Badge tone="ok">Hợp lệ</Badge>
                )}
                <div className="tabular" style={{ fontSize: 12, color: "var(--text-2)" }}>
                  Lịch:{" "}
                  {e.scheduled_start_at && e.scheduled_end_at
                    ? `${fmtDateTime(e.scheduled_start_at)} → ${fmtDateTime(e.scheduled_end_at)}`
                    : "Ngoài lịch"}{" "}
                  · Thực tế: {e.check_in_at ? fmtDateTime(e.check_in_at) : "Thiếu"} →{" "}
                  {e.check_out_at ? fmtDateTime(e.check_out_at) : "Thiếu"}
                </div>
                <div className="tabular" style={{ fontSize: 12, color: "var(--text-3)" }}>
                  Công: {fmtMinutes(e.actual_worked_minutes)} · Nghỉ: {e.break_minutes}p
                  {e.pending_ot_minutes > 0 && !e.ot_approved
                    ? ` · OT chờ duyệt: ${fmtMinutes(e.pending_ot_minutes)}`
                    : ""}
                  {approvedOt > 0 ? ` · OT đã duyệt: ${fmtMinutes(approvedOt)}` : ""}
                  {e.confirmed_by_lead_role === "TEAM_LEAD" && " · Tổ trưởng đã xác nhận"}
                  {e.confirmed_by_lead_id && !e.confirmed_by_lead_role && " · Đã xác nhận công"}
                  {e.confirmed_by_manager_id ? " · Quản lý đã xác nhận" : ""}
                  {e.resolution_note ? ` · Ghi chú: ${e.resolution_note}` : ""}
                </div>
              </div>

              {needsConfirm && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <input
                    className="input"
                    style={{ width: 170 }}
                    aria-label={`Ghi chú xác nhận cho ${empName(e.employee_id)} ngày ${e.work_date}`}
                    placeholder="Ghi chú xác nhận"
                    value={entryNotes[e.id] ?? ""}
                    onChange={(ev) => onEntryNoteChange(e.id, ev.target.value)}
                  />
                  {(!e.anomaly_resolved || !e.confirmed_by_lead_id) && (
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      disabled={busy}
                      onClick={() => onConfirmEntry(e.id, false)}
                    >
                      <Check size={14} aria-hidden="true" /> Xác nhận công
                    </button>
                  )}
                  {isManager && e.pending_ot_minutes > 0 && !e.ot_approved && (
                    <button
                      type="button"
                      className="btn btn--primary btn--sm"
                      disabled={busy}
                      onClick={() => onConfirmEntry(e.id, true)}
                    >
                      <Check size={14} aria-hidden="true" /> Duyệt OT thực tế
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })
      )}
    </section>
  );
}

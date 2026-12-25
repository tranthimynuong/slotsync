"use client";

import { Check, X } from "lucide-react";
import type { AttendanceAdjustment, TimesheetPeriodHistory } from "@/lib/api";
import { fmtDateTime } from "@/lib/time";
import { Badge } from "@/components/ui";

interface AdjustmentsAndHistorySectionProps {
  adjustments: AttendanceAdjustment[];
  history: TimesheetPeriodHistory[];
  canDecideAdjustments: boolean;
  busy: boolean;
  adjNotes: Record<string, string>;
  empName: (id: string) => string;
  onAdjNoteChange: (adjId: string, note: string) => void;
  onDecideAdj: (adjId: string, approved: boolean) => void;
}

export function AdjustmentsAndHistorySection({
  adjustments,
  history,
  canDecideAdjustments,
  busy,
  adjNotes,
  empName,
  onAdjNoteChange,
  onDecideAdj,
}: AdjustmentsAndHistorySectionProps) {
  return (
    <>
      <section className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-head">
          <h2 className="panel-title">Yêu cầu giải trình chấm công ({adjustments.length})</h2>
        </div>
        {adjustments.length === 0 ? (
          <div className="panel-body" style={{ color: "var(--text-3)", fontSize: 13 }}>
            Chưa có yêu cầu giải trình nào.
          </div>
        ) : (
          adjustments.map((a) => (
            <div key={a.id} className="panel-row" style={{ flexWrap: "wrap", gap: 10 }}>
              <div>
                <strong>{empName(a.employee_id)}</strong> · {a.work_date} — {a.reason}{" "}
                {a.is_post_lock && <Badge tone="accent">Điều chỉnh sau khóa</Badge>}
                {(a.requested_check_in || a.requested_check_out) && (
                  <div className="tabular" style={{ fontSize: 12, color: "var(--text-2)" }}>
                    Đề nghị: Vào {a.requested_check_in ? fmtDateTime(a.requested_check_in) : "—"} · Ra{" "}
                    {a.requested_check_out ? fmtDateTime(a.requested_check_out) : "—"}
                  </div>
                )}
                {a.is_post_lock && a.status === "APPROVED" && (
                  <div style={{ fontSize: 12, color: "var(--text-3)" }}>
                    Chênh lệch đã ghi nhận: {a.delta_regular_minutes}p thường / {a.delta_ot_minutes}p OT
                  </div>
                )}
                {a.review_note && <div style={{ fontSize: 12, color: "var(--text-3)" }}>Ghi chú duyệt: {a.review_note}</div>}
              </div>

              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <Badge tone={a.status === "APPROVED" ? "ok" : a.status === "REJECTED" ? "danger" : "warn"}>
                  {a.status}
                </Badge>
                {a.status === "PENDING" && canDecideAdjustments && (
                  <>
                    <input
                      className="input"
                      style={{ width: 170 }}
                      aria-label={`Ghi chú duyệt giải trình của ${empName(a.employee_id)}`}
                      placeholder="Ghi chú / lý do từ chối"
                      value={adjNotes[a.id] ?? ""}
                      onChange={(ev) => onAdjNoteChange(a.id, ev.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn--primary btn--sm"
                      disabled={busy}
                      onClick={() => onDecideAdj(a.id, true)}
                    >
                      <Check size={14} aria-hidden="true" /> Duyệt
                    </button>
                    <button
                      type="button"
                      className="btn btn--danger btn--sm"
                      disabled={busy}
                      onClick={() => onDecideAdj(a.id, false)}
                    >
                      <X size={14} aria-hidden="true" /> Từ chối
                    </button>
                  </>
                )}
              </div>
            </div>
          ))
        )}
      </section>

      {history.length > 0 && (
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Lịch sử trạng thái kỳ công ({history.length})</h2>
          </div>
          {history.map((h) => (
            <div key={h.id} className="panel-row">
              <div>
                <Badge tone="neutral">{h.action}</Badge>{" "}
                <span>
                  {h.from_status ?? "—"} → <strong>{h.to_status}</strong>
                </span>
                {h.note && <span style={{ color: "var(--text-2)", fontSize: 12.5 }}> · {h.note}</span>}
              </div>
              <span className="tabular" style={{ fontSize: 12, color: "var(--text-3)" }}>
                {fmtDateTime(h.created_at)}
              </span>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

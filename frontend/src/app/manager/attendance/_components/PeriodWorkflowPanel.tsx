"use client";

import { AlertTriangle, Check, CheckCircle2, Clock, Lock, RotateCcw, Send } from "lucide-react";
import type { TimesheetPeriod, TimesheetPeriodReadiness } from "@/lib/api";
import { fmtMinutes } from "@/lib/time";
import { Badge } from "@/components/ui";
import { type AnomalyFilter, PERIOD_STATUS_LABEL } from "./attendanceConstants";

interface PeriodWorkflowPanelProps {
  selectedPeriod: TimesheetPeriod;
  readiness: TimesheetPeriodReadiness | null;
  isHR: boolean;
  canSubmitReview: boolean;
  canReadTotals: boolean;
  busy: boolean;
  returnReasonInput: string;
  onReturnReasonChange: (value: string) => void;
  onReconcile: () => void;
  onSubmitReview: () => void;
  onApprovePeriod: () => void;
  onReturnPeriod: () => void;
  onLockPeriod: () => void;
  onSetAnomalyFilter: (filter: AnomalyFilter) => void;
}

export function PeriodWorkflowPanel({
  selectedPeriod,
  readiness,
  isHR,
  canSubmitReview,
  canReadTotals,
  busy,
  returnReasonInput,
  onReturnReasonChange,
  onReconcile,
  onSubmitReview,
  onApprovePeriod,
  onReturnPeriod,
  onLockPeriod,
  onSetAnomalyFilter,
}: PeriodWorkflowPanelProps) {
  return (
    <section className="panel" style={{ marginBottom: 14 }}>
      <div className="panel-body" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <Badge tone={selectedPeriod.status === "LOCKED" ? "ok" : selectedPeriod.status === "APPROVED" ? "accent" : "warn"}>
          {PERIOD_STATUS_LABEL[selectedPeriod.status] ?? selectedPeriod.status}
        </Badge>
        {selectedPeriod.return_reason && (
          <Badge tone="danger">Lý do trả lại: {selectedPeriod.return_reason}</Badge>
        )}
        {isHR && selectedPeriod.status !== "LOCKED" && (
          <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={onReconcile}>
            Chạy đối soát bảng công
          </button>
        )}
        {canSubmitReview && selectedPeriod.status === "OPEN" && (
          <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={onSubmitReview}>
            <Send size={14} aria-hidden="true" /> Gửi HR duyệt
          </button>
        )}
        {isHR && selectedPeriod.status === "REVIEW" && (
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={busy || (readiness ? !readiness.can_approve : false)}
            title={readiness && !readiness.can_approve ? readiness.blockers.map((b) => b.message).join(" ") : undefined}
            onClick={onApprovePeriod}
          >
            <Check size={14} aria-hidden="true" /> HR Duyệt bảng công
          </button>
        )}
        {isHR && (selectedPeriod.status === "REVIEW" || selectedPeriod.status === "APPROVED") && (
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input
              className="input"
              style={{ width: 220 }}
              aria-label="Lý do trả lại kỳ công"
              placeholder="Lý do trả lại (nếu chưa đạt)"
              value={returnReasonInput}
              onChange={(e) => onReturnReasonChange(e.target.value)}
            />
            <button type="button" className="btn btn--danger btn--sm" disabled={busy} onClick={onReturnPeriod}>
              <RotateCcw size={14} aria-hidden="true" /> Trả lại
            </button>
          </div>
        )}
        {isHR && selectedPeriod.status === "APPROVED" && (
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={busy || (readiness ? !readiness.can_lock : false)}
            title={readiness && !readiness.can_lock ? readiness.blockers.map((b) => b.message).join(" ") : undefined}
            onClick={onLockPeriod}
          >
            <Lock size={14} aria-hidden="true" /> Khóa bảng công (LOCKED)
          </button>
        )}
      </div>

      {canReadTotals && readiness && selectedPeriod.status !== "LOCKED" && (
        <div
          className="panel-body"
          style={{
            borderTop: "1px solid var(--hairline)",
            display: "grid",
            gap: 10,
            background: readiness.blockers.length > 0 ? "var(--heat-bg)" : "var(--ok-bg)",
          }}
        >
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => onSetAnomalyFilter(readiness.unresolved_anomalies_count > 0 ? "UNRESOLVED" : "ALL")}
            >
              <AlertTriangle size={14} aria-hidden="true" /> Ngoại lệ chưa xử lý:{" "}
              <strong>{readiness.unresolved_anomalies_count}</strong>
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => onSetAnomalyFilter(readiness.pending_ot_entries_count > 0 ? "PENDING_OT" : "ALL")}
            >
              <Clock size={14} aria-hidden="true" /> OT chờ xác nhận:{" "}
              <strong>
                {readiness.pending_ot_entries_count} ca ({fmtMinutes(readiness.pending_ot_minutes)})
              </strong>
            </button>
            <Badge tone={readiness.pending_adjustments_count > 0 ? "warn" : "neutral"}>
              Giải trình chờ duyệt: {readiness.pending_adjustments_count}
            </Badge>
            {readiness.is_stale && <Badge tone="danger">Cần chạy đối soát lại</Badge>}
          </div>

          {readiness.blockers.length > 0 ? (
            <div style={{ display: "grid", gap: 4, fontSize: 13 }}>
              <strong style={{ color: "var(--text)" }}>Điều kiện chưa đạt để HR duyệt / khóa kỳ:</strong>
              <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text-2)", display: "grid", gap: 2 }}>
                {readiness.blockers.map((b) => (
                  <li key={b.code}>{b.message}</li>
                ))}
              </ul>
            </div>
          ) : (
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: "var(--ok)" }}>
              <CheckCircle2 size={15} aria-hidden="true" />
              <span>Kỳ công đã sạch ngoại lệ và OT — sẵn sàng để HR duyệt và khóa.</span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

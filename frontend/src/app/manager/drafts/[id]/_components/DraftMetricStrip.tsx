"use client";

import { AlertTriangle, Send } from "lucide-react";
import { fmtDateTime } from "@/lib/time";
import type { Draft, ValidateResult } from "@/lib/types";
import { Badge } from "@/components/ui";
import { SOLVER_BADGE } from "./draftBadges";

export interface DraftMetricStripProps {
  draft: Draft;
  validation: ValidateResult | null;
  coverageOk: boolean;
  canPublish: boolean;
  optimizing: boolean;
  notRequestedIds: string[];
  pendingConsentIds: string[];
  rejectedConsentIds: string[];
  busy: boolean;
  publishBlock: { code: string; message: string } | null;
  onRecreateFromCurrent: () => void;
  onSendConsents: (assignmentIds: string[]) => void;
  onReload: () => void;
}

export function DraftMetricStrip({
  draft,
  validation,
  coverageOk,
  canPublish,
  optimizing,
  notRequestedIds,
  pendingConsentIds,
  rejectedConsentIds,
  busy,
  publishBlock,
  onRecreateFromCurrent,
  onSendConsents,
  onReload,
}: DraftMetricStripProps) {
  const affectedPeople = new Set(draft.changes.flatMap((change) => [change.before?.employee_id, change.after?.employee_id]).filter(Boolean)).size;
  const affectedShifts = new Set(draft.changes.flatMap((change) => [change.before?.requirement_id.split(":")[0], change.after?.requirement_id.split(":")[0]]).filter(Boolean)).size;
  return (
    <>
      {draft.stale && (
        <div className="banner banner--danger" role="alert">
          <div style={{ display: "flex", gap: 10 }}>
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <div style={{ fontWeight: 700 }}>Bản nháp dựa trên dữ liệu đã cũ — chặn công bố</div>
              <div style={{ marginTop: 2 }}>{draft.stale_reason}</div>
            </div>
          </div>
          <button type="button" className="btn btn--dark btn--sm" disabled={busy} onClick={onRecreateFromCurrent}>
            Tạo lại từ lịch hiện hành
          </button>
        </div>
      )}

      {publishBlock && !draft.stale && (
        <div className="banner banner--danger" role="alert">
          <div style={{ display: "flex", gap: 10 }}>
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <div style={{ fontWeight: 700 }}>Công bố bị chặn ({publishBlock.code})</div>
              <div style={{ marginTop: 2 }}>
                {publishBlock.message}. Lịch hiện hành và trạng thái đơn nghỉ vẫn được giữ nguyên.
              </div>
            </div>
          </div>
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            {publishBlock.code === "OVERTIME_CONSENT_REQUIRED" && notRequestedIds.length > 0 && (
              <button
                type="button"
                className="btn btn--dark btn--sm"
                disabled={busy}
                onClick={() => onSendConsents(notRequestedIds)}
              >
                <Send size={13} /> Gửi xác nhận
              </button>
            )}
            <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={onReload}>
              Tải lại
            </button>
          </div>
        </div>
      )}

      <section className="metric-strip">
        <div className="metric-cell">
          <span className="metric-label">Độ phủ nhân sự</span>
          <span className="metric-value" style={{ fontSize: 20, color: coverageOk ? "var(--ok)" : "var(--danger)" }}>
            {coverageOk ? "Đủ người" : `Thiếu ${draft.shortages.length} đoạn`}
          </span>
          <span className="metric-meta">
            {coverageOk ? "Mọi ca đều phủ kín định biên" : "Cần bổ sung người cho đoạn thiếu"}
          </span>
        </div>

        <div className="metric-cell">
          <span className="metric-label">Điều kiện công bố</span>
          <span
            className="metric-value"
            style={{
              fontSize: 20,
              color: canPublish ? "var(--ok)" : "var(--heat)",
            }}
          >
            {draft.stale
              ? "Cần cập nhật bản nháp"
              : canPublish
                ? "Sẵn sàng công bố"
                : !coverageOk
                  ? "Thiếu người"
                  : notRequestedIds.length > 0
                    ? "Chưa gửi xác nhận OT"
                    : pendingConsentIds.length > 0
                      ? "Chờ đồng ý làm thêm"
                      : rejectedConsentIds.length > 0
                        ? "Có từ chối làm thêm"
                        : "Còn vi phạm"}
          </span>
          <span className="metric-meta">
            {coverageOk && !canPublish && (notRequestedIds.length > 0 || pendingConsentIds.length > 0)
              ? "Đủ người nhưng cần nhân viên xác nhận làm thêm"
              : `Kiểm tra lúc ${validation ? fmtDateTime(validation.checked_at) : "–"}`}
          </span>
        </div>

        <div className="metric-cell">
          <span className="metric-label">Phương án xếp lịch</span>
          <div style={{ marginTop: 2 }}>
            {optimizing ? (
              <Badge tone="accent">Đang xếp lịch…</Badge>
            ) : draft.solver ? (
              <Badge tone={SOLVER_BADGE[draft.solver.solver_status]?.tone ?? "neutral"}>
                {SOLVER_BADGE[draft.solver.solver_status]?.label ?? "Cần kiểm tra phương án"}
              </Badge>
            ) : (
              <Badge tone="neutral">Chưa có phương án</Badge>
            )}
          </div>
          <span className="metric-meta tabular">
            {draft.solver
              ? "Rà soát phân công trước khi áp dụng"
              : "Chọn Tự động xếp lịch để bắt đầu"}
          </span>
        </div>

        <div className="metric-cell">
          <span className="metric-label">Nhân viên đổi lịch</span>
          <span className="metric-value">{affectedPeople}</span>
          <span className="metric-meta">
            {affectedShifts} ca bị ảnh hưởng · Xem tab Đối chiếu
          </span>
        </div>
      </section>
    </>
  );
}

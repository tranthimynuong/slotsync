"use client";

import type { Draft, ValidateResult } from "@/lib/types";
import { Badge } from "@/components/ui";

export interface DraftValidatePanelProps {
  draft: Draft;
  validation: ValidateResult;
  notRequestedIds: string[];
  busy: boolean;
  onSendConsents: (assignmentIds: string[]) => void;
  onShowAssignments: () => void;
  onOptimize: () => void;
  onReload: () => void;
  onRecreateFromCurrent: () => void;
}

export function DraftValidatePanel({
  draft,
  validation,
  notRequestedIds,
  busy,
  onSendConsents,
  onShowAssignments,
  onOptimize,
  onReload,
  onRecreateFromCurrent,
}: DraftValidatePanelProps) {
  const readyToPublish = validation.valid && !draft.stale;

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Kết quả kiểm tra</h2>
        </div>
        <Badge tone={readyToPublish ? "ok" : "danger"}>
          {readyToPublish
            ? "Đủ điều kiện công bố"
            : validation.errors.length > 0
              ? `${validation.errors.length} lỗi chặn`
              : "Chưa đủ điều kiện công bố"}
        </Badge>
      </div>

      {validation.errors.length === 0 ? (
        <div className="panel-body">
          {readyToPublish ? (
            <div className="banner banner--ok">
              Tất cả điều kiện về độ phủ, kỹ năng, thời gian nghỉ 12 giờ, đơn nghỉ và xác nhận làm thêm đều hợp lệ.
            </div>
          ) : draft.stale ? (
            <div className="banner banner--danger">
              <span>Bản nháp đã cũ so với lịch hoặc kế hoạch hiện hành. Vui lòng tạo lại bản nháp trước khi công bố.</span>
              <button type="button" className="btn btn--dark btn--sm" disabled={busy} onClick={onRecreateFromCurrent}>
                Tạo lại bản nháp
              </button>
            </div>
          ) : !validation.coverage.complete ? (
            <div className="banner banner--warn">
              <span>Độ phủ nhân sự chưa đủ định biên. Hãy bổ sung phân công hoặc chạy tối ưu lại.</span>
              <button type="button" className="btn btn--secondary btn--sm" onClick={onShowAssignments}>
                Xem thiếu người
              </button>
            </div>
          ) : !validation.consent.complete ? (
            <div className="banner banner--warn">
              <span>Cần hoàn tất xác nhận làm thêm (OT) của nhân viên trước khi công bố.</span>
              {notRequestedIds.length > 0 && (
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={busy}
                  onClick={() => onSendConsents(notRequestedIds)}
                >
                  Gửi xác nhận
                </button>
              )}
            </div>
          ) : (
            <div className="banner banner--warn">
              <span>Bản nháp chưa sẵn sàng công bố. Vui lòng tải lại hoặc kiểm tra lại phân công.</span>
            </div>
          )}
        </div>
      ) : (
        validation.errors.map((errItem, idx) => (
          <div key={idx} className="panel-row">
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Badge tone="danger">{errItem.code}</Badge>
                <span style={{ fontWeight: 600 }}>{errItem.message}</span>
              </div>
            </div>
            <div>
              {errItem.action === "send_consent" && notRequestedIds.length > 0 && (
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={busy}
                  onClick={() => onSendConsents(notRequestedIds)}
                >
                  Gửi xác nhận
                </button>
              )}
              {errItem.action === "add_people" && (
                <button type="button" className="btn btn--secondary btn--sm" onClick={onShowAssignments}>
                  Thêm người
                </button>
              )}
              {errItem.action === "fix_assignment" && (
                <button type="button" className="btn btn--secondary btn--sm" onClick={onShowAssignments}>
                  Xem &amp; sửa phân công
                </button>
              )}
              {errItem.action === "reoptimize" && (
                <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={onOptimize}>
                  Chạy tối ưu lại
                </button>
              )}
              {errItem.action === "reload" && (
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={busy}
                  onClick={draft.stale ? onRecreateFromCurrent : onReload}
                >
                  {draft.stale ? "Tạo lại bản nháp" : "Tải lại"}
                </button>
              )}
            </div>
          </div>
        ))
      )}
    </section>
  );
}

"use client";

import Link from "next/link";
import { ArrowLeft, CheckCircle2, RefreshCw, Send, ShieldCheck, Sparkles } from "lucide-react";
import type { Draft } from "@/lib/types";
import { weekLabel } from "@/lib/time";
import { Badge } from "@/components/ui";
import { DRAFT_STATUS_BADGE } from "./draftBadges";

export interface DraftHeaderBarProps {
  draft: Draft;
  algorithm: "CP_SAT" | "GREEDY";
  onAlgorithmChange: (algo: "CP_SAT" | "GREEDY") => void;
  busy: boolean;
  optimizing: boolean;
  canReview: boolean;
  canPublishAction: boolean;
  onReload: () => void;
  onOptimize: () => void;
  onValidate: () => void;
  onSubmitReview: () => void;
  onPublish: () => void;
}

export function DraftHeaderBar({
  draft,
  algorithm,
  onAlgorithmChange,
  busy,
  optimizing,
  canReview,
  canPublishAction,
  onReload,
  onOptimize,
  onValidate,
  onSubmitReview,
  onPublish,
}: DraftHeaderBarProps) {
  const statusMeta = draft.status ? DRAFT_STATUS_BADGE[draft.status] : null;

  return (
    <div className="page-head">
      <div>
        <div className="page-eyebrow">
          <Link href="/manager/drafts" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <ArrowLeft size={13} /> Bản nháp
          </Link>
          <span>·</span>
          <span className="mono">{draft.id}</span>
          <span>·</span>
          <span>Revision {draft.revision}</span>
          {statusMeta && (
            <>
              <span>·</span>
              <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
            </>
          )}
        </div>
        <h1 className="page-title">
          {draft.leave_request_id ? "Tái lập lịch thay thế" : "Lập lịch tuần"} · {weekLabel(draft.week_start)}
        </h1>
        {draft.leave_request_id && (
          <p className="page-sub">Gắn đơn nghỉ {draft.leave_request_id}</p>
        )}
      </div>

      <div className="page-actions">
        <button type="button" className="btn btn--secondary btn--sm" disabled={busy || optimizing} onClick={onReload}>
          <RefreshCw size={14} /> Tải lại
        </button>
        <select
          className="select"
          aria-label="Thuật toán tối ưu"
          style={{ width: "auto", minWidth: 105, minHeight: 34, padding: "0 10px", fontSize: 13 }}
          value={algorithm}
          disabled={busy || optimizing}
          onChange={(e) => onAlgorithmChange(e.target.value as "CP_SAT" | "GREEDY")}
        >
          <option value="CP_SAT">CP-SAT</option>
          <option value="GREEDY">Greedy</option>
        </select>
        <button
          type="button"
          className="btn btn--secondary btn--sm"
          disabled={busy || optimizing || draft.stale}
          onClick={onOptimize}
        >
          <Sparkles size={14} /> {optimizing ? "Đang tính toán..." : draft.solver ? "Chạy tối ưu lại" : "Chạy tối ưu"}
        </button>
        <button type="button" className="btn btn--secondary btn--sm" disabled={busy || optimizing} onClick={onValidate}>
          <ShieldCheck size={14} /> Kiểm tra bản nháp
        </button>
        {canReview && draft.status === "DRAFT" && (
          <button
            type="button"
            className="btn btn--dark btn--sm"
            disabled={busy || optimizing || draft.stale}
            onClick={onSubmitReview}
          >
            <Send size={14} /> Gửi duyệt
          </button>
        )}
        {canPublishAction && (
          <button type="button" className="btn btn--primary btn--sm" disabled={busy || optimizing} onClick={onPublish}>
            <CheckCircle2 size={15} />
            {draft.leave_request_id ? "Duyệt nghỉ và công bố" : "Công bố lịch"}
          </button>
        )}
      </div>
    </div>
  );
}

"use client";

import Link from "next/link";
import { ArrowLeft, CheckCircle2, RefreshCw, ShieldCheck, WandSparkles } from "lucide-react";
import type { Draft } from "@/lib/types";
import { weekLabel } from "@/lib/time";
import { Badge } from "@/components/ui";
import { DRAFT_STATUS_BADGE } from "./draftBadges";

export interface DraftHeaderBarProps {
  draft: Draft;
  busy: boolean;
  optimizing: boolean;
  canPublishAction: boolean;
  readyToPublish: boolean;
  onReload: () => void;
  onOptimize: () => void;
  onValidate: () => void;
  onPublish: () => void;
}

export function DraftHeaderBar({
  draft,
  busy,
  optimizing,
  canPublishAction,
  readyToPublish,
  onReload,
  onOptimize,
  onValidate,
  onPublish,
}: DraftHeaderBarProps) {
  const statusMeta = draft.status ? DRAFT_STATUS_BADGE[draft.status] : null;

  return (
    <div className="page-head">
      <div>
        <div className="page-eyebrow">
          <Link href={`/manager/drafts?week=${draft.week_start}`} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <ArrowLeft size={13} /> Bản nháp
          </Link>
          <span>·</span>
          <span title={draft.id}>Phương án tuần</span>
          <span>·</span>
          <span>Lần cập nhật {draft.revision}</span>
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
        <button
          type="button"
          className="btn btn--secondary btn--sm"
          disabled={busy || optimizing || draft.stale}
          onClick={onOptimize}
        >
          <WandSparkles size={14} /> {optimizing ? "Đang xếp lịch…" : draft.solver ? "Xếp lịch lại" : "Tự động xếp lịch"}
        </button>
        <button type="button" className="btn btn--secondary btn--sm" disabled={busy || optimizing} onClick={onValidate}>
          <ShieldCheck size={14} /> Kiểm tra bản nháp
        </button>
        {canPublishAction && (
          <button type="button" className="btn btn--primary btn--sm" disabled={busy || optimizing || !readyToPublish} onClick={onPublish} title={readyToPublish ? "Công bố lịch cho nhân viên" : "Cần xử lý các điều kiện công bố bên dưới"}>
            <CheckCircle2 size={15} />
            {draft.leave_request_id ? "Duyệt nghỉ và công bố" : "Công bố lịch"}
          </button>
        )}
      </div>
    </div>
  );
}

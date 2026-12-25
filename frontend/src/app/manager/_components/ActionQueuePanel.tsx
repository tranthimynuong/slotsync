"use client";

import Link from "next/link";
import { AlertTriangle, ArrowRight, CheckCircle2, Info } from "lucide-react";
import { Badge } from "@/components/ui";
import type { OverviewActionItem } from "./overviewUtils";

interface ActionQueuePanelProps {
  wwLabel: string;
  items: OverviewActionItem[];
}

export function ActionQueuePanel({ wwLabel, items }: ActionQueuePanelProps) {
  return (
    <section className="panel" aria-label="Việc cần xử lý">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Việc cần xử lý</h2>
          <p className="panel-sub">Các đầu việc ưu tiên trong tuần {wwLabel}</p>
        </div>
        <Badge
          tone={
            items.some((i) => i.tone === "danger")
              ? "danger"
              : items.some((i) => i.tone === "warn")
                ? "warn"
                : "ok"
          }
        >
          {items.filter((i) => i.tone !== "neutral").length} mục cần duyệt
        </Badge>
      </div>
      <div className="ov-action-list">
        {items.length === 0 ? (
          <div className="ov-action-empty">
            <CheckCircle2 size={20} style={{ color: "var(--ok)" }} />
            <div>
              <strong>Mọi chỉ số đều ổn định</strong>
              <p>Không có đơn nghỉ, sự cố hay thiếu hụt nhân sự cần xử lý ngay.</p>
            </div>
          </div>
        ) : (
          items.map((item) => (
            <div key={item.id} className="ov-action-row">
              <span className={`ov-action-icon ov-action-icon--${item.tone}`}>
                {item.tone === "neutral" ? <Info size={15} /> : <AlertTriangle size={15} />}
              </span>
              <div className="ov-action-body">
                <strong>{item.title}</strong>
                <p>{item.detail}</p>
              </div>
              {item.href ? (
                <Link href={item.href} className="btn btn--secondary btn--sm">
                  {item.cta} <ArrowRight size={13} />
                </Link>
              ) : (
                <button type="button" className="btn btn--secondary btn--sm" onClick={item.onClick}>
                  {item.cta}
                </button>
              )}
            </div>
          ))
        )}
      </div>

      <style jsx>{`
        .ov-action-list {
          display: flex;
          flex-direction: column;
        }
        .ov-action-row {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 14px 20px;
          border-bottom: 1px solid var(--hairline);
        }
        .ov-action-row:last-child {
          border-bottom: none;
        }
        .ov-action-icon {
          width: 32px;
          height: 32px;
          border-radius: 8px;
          display: grid;
          place-items: center;
          flex-shrink: 0;
        }
        .ov-action-icon--warn {
          background: var(--heat-bg);
          color: var(--heat);
        }
        .ov-action-icon--danger {
          background: var(--danger-bg);
          color: var(--danger);
        }
        .ov-action-icon--neutral {
          background: var(--subtle);
          color: var(--text-3);
        }
        .ov-action-body {
          min-width: 0;
          flex: 1;
        }
        .ov-action-body strong {
          display: block;
          font-size: 13.5px;
          font-weight: 600;
          color: var(--text);
        }
        .ov-action-body p {
          margin-top: 2px;
          font-size: 12.5px;
          color: var(--text-2);
          line-height: 1.4;
        }
        .ov-action-empty {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 24px 20px;
        }
        .ov-action-empty strong {
          display: block;
          font-size: 14px;
          color: var(--text);
        }
        .ov-action-empty p {
          font-size: 12.5px;
          color: var(--text-2);
          margin-top: 2px;
        }
      `}</style>
    </section>
  );
}

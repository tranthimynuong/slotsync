"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCheck } from "lucide-react";
import { api } from "@/lib/api";
import type { AppNotification } from "@/lib/types";
import { timeAgo } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel } from "./ui";

export function NotificationsView() {
  const [items, setItems] = useState<AppNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.notifications();
      setItems(res.items);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const unread = items.filter((n) => !n.read).length;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Bổ sung sau luồng chính</div>
          <h1 className="page-title">Thông báo</h1>
          <p className="page-sub">Cập nhật theo thời gian thực về đơn nghỉ, đề xuất làm thêm và lịch vừa công bố.</p>
        </div>
        {unread > 0 && (
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={async () => {
              await api.markAllNotificationsRead();
              await load();
            }}
          >
            <CheckCheck size={14} /> Đánh dấu tất cả đã đọc ({unread})
          </button>
        )}
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={4} />
      ) : items.length === 0 ? (
        <EmptyPanel title="Chưa có thông báo nào" description="Các cập nhật mới về lịch ca và phê duyệt sẽ xuất hiện tại đây." />
      ) : (
        <section className="panel">
          {items.map((n) => (
            <div key={n.id} className="panel-row" style={{ background: !n.read ? "var(--accent-bg)" : undefined }}>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <strong>{n.title}</strong>
                  {!n.read && <Badge tone="accent">Mới</Badge>}
                  <span style={{ fontSize: 12, color: "var(--text-3)" }}>{timeAgo(n.created_at)}</span>
                </div>
                <p style={{ fontSize: 13.5, color: "var(--text-body)", marginTop: 2 }}>{n.body}</p>
              </div>
              {n.link && (
                <Link href={n.link} className="btn btn--secondary btn--sm">
                  Mở <ArrowRight size={14} />
                </Link>
              )}
            </div>
          ))}
        </section>
      )}
    </>
  );
}

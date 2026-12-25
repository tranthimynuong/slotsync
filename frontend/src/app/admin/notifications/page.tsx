"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Bell, CheckCheck, RefreshCw, ShieldAlert } from "lucide-react";
import { api } from "@/lib/api";
import type { AppNotification, AuditLog } from "@/lib/types";
import { fmtDateTime } from "@/lib/time";
import { Badge, ErrorPanel, LoadingPanel } from "@/components/ui";
import { useAuth } from "@/lib/auth";

export default function AdminNotificationsPage() {
  const { toast } = useAuth();
  const [notifs, setNotifs] = useState<AppNotification[]>([]);
  const [audits, setAudits] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [nRes, aRes] = await Promise.all([api.notifications(), api.auditLogs()]);
      setNotifs(nRes.items);
      setAudits(aRes.items);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const markAllRead = async () => {
    try {
      await api.markAllNotificationsRead();
      toast("Đã đánh dấu tất cả thông báo là đã đọc.", "success");
      load();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  const unreadCount = notifs.filter((n) => !n.read).length;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Quản trị hệ thống · Giám sát</div>
          <h1 className="page-title">Thông báo & Nhật ký bảo mật</h1>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn--secondary" onClick={load} disabled={loading}>
            <RefreshCw size={14} /> Làm mới
          </button>
          {unreadCount > 0 && (
            <button type="button" className="btn btn--primary" onClick={markAllRead}>
              <CheckCheck size={14} /> Đánh dấu đã đọc ({unreadCount})
            </button>
          )}
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={5} />
      ) : (
        <div style={{ display: "grid", gap: 16 }}>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Bell size={16} /> Thông báo quản trị ({notifs.length})
                </h2>
              </div>
              <Badge tone={unreadCount > 0 ? "accent" : "ok"}>
                {unreadCount > 0 ? `${unreadCount} chưa đọc` : "Đã đọc hết"}
              </Badge>
            </div>
            {notifs.length === 0 ? (
              <div className="panel-body" style={{ textAlign: "center", padding: "32px 20px", color: "var(--text-2)" }}>
                <Bell size={22} style={{ marginBottom: 8, opacity: 0.45 }} />
                <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--text)" }}>Chưa có thông báo mới</div>
                <div style={{ fontSize: 12.5, marginTop: 4 }}>
                  Các cảnh báo bảo mật hoặc thông báo hệ thống gửi đến Admin sẽ xuất hiện tại đây.
                </div>
              </div>
            ) : (
              <div>
                {notifs.map((n) => (
                  <div key={n.id} className="panel-row" style={{ alignItems: "flex-start" }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontWeight: 600, fontSize: 13.5 }}>{n.title}</span>
                        {!n.read && <Badge tone="accent">Mới</Badge>}
                      </div>
                      {n.body && <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--text-2)" }}>{n.body}</p>}
                    </div>
                    <span className="tabular" style={{ fontSize: 12, color: "var(--text-3)", whiteSpace: "nowrap" }}>
                      {fmtDateTime(n.created_at)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <ShieldAlert size={16} /> Nhật ký kiểm toán kỹ thuật & tài khoản ({audits.length})
                </h2>
              </div>
            </div>
            {audits.length === 0 ? (
              <div className="panel-body" style={{ textAlign: "center", padding: "32px 20px", color: "var(--text-2)" }}>
                <ShieldAlert size={22} style={{ marginBottom: 8, opacity: 0.45 }} />
                <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--text)" }}>Chưa có bản ghi kiểm toán</div>
                <div style={{ fontSize: 12.5, marginTop: 4 }}>
                  Mọi thao tác quản trị tài khoản sẽ tự động được ghi nhận bất biến tại bảng audit_logs.
                </div>
              </div>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Thời điểm</th>
                      <th>Hành động</th>
                      <th>Đối tượng</th>
                      <th>Mô tả / Phạm vi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audits.map((log) => (
                      <tr key={log.id}>
                        <td className="tabular" style={{ fontSize: 12.5, color: "var(--text-3)", whiteSpace: "nowrap" }}>
                          {fmtDateTime(log.created_at)}
                        </td>
                        <td>
                          <Badge tone="dark">{log.action}</Badge>
                        </td>
                        <td className="mono" style={{ fontSize: 12 }}>
                          {log.target}
                        </td>
                        <td style={{ fontSize: 12.5, color: "var(--text-2)" }}>{log.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}

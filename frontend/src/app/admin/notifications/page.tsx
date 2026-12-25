"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
  const [marking, setMarking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [nRes, aRes] = await Promise.all([api.notifications(), api.auditLogs()]);
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setNotifs(nRes.items);
      setAudits(aRes.items);
    } catch (e) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setError((e as Error).message);
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const markAllRead = async () => {
    if (marking) return;
    setMarking(true);
    try {
      await api.markAllNotificationsRead();
      if (!mountedRef.current) return;
      toast("Đã đánh dấu tất cả thông báo là đã đọc.", "success");
      await load();
    } catch (e) {
      if (mountedRef.current) {
        toast((e as Error).message, "error");
      }
    } finally {
      if (mountedRef.current) setMarking(false);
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
          <button type="button" className="btn btn--secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={14} aria-hidden="true" /> Làm mới
          </button>
          {unreadCount > 0 && (
            <button type="button" className="btn btn--primary" onClick={() => void markAllRead()} disabled={marking}>
              <CheckCheck size={14} aria-hidden="true" /> Đánh dấu đã đọc ({unreadCount})
            </button>
          )}
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={() => void load()} />}

      {loading ? (
        <LoadingPanel rows={5} />
      ) : (
        <div style={{ display: "grid", gap: 16 }}>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Bell size={16} aria-hidden="true" /> Thông báo quản trị ({notifs.length})
                </h2>
              </div>
              <Badge tone={unreadCount > 0 ? "accent" : "ok"}>
                {unreadCount > 0 ? `${unreadCount} chưa đọc` : "Đã đọc hết"}
              </Badge>
            </div>
            {notifs.length === 0 ? (
              <div className="panel-body" style={{ textAlign: "center", padding: "32px 20px", color: "var(--text-2)" }}>
                <Bell size={22} aria-hidden="true" style={{ marginBottom: 8, opacity: 0.45 }} />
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
                  <ShieldAlert size={16} aria-hidden="true" /> Nhật ký kiểm toán kỹ thuật & tài khoản ({audits.length})
                </h2>
              </div>
            </div>
            {audits.length === 0 ? (
              <div className="panel-body" style={{ textAlign: "center", padding: "32px 20px", color: "var(--text-2)" }}>
                <ShieldAlert size={22} aria-hidden="true" style={{ marginBottom: 8, opacity: 0.45 }} />
                <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--text)" }}>Chưa có bản ghi kiểm toán</div>
                <div style={{ fontSize: 12.5, marginTop: 4 }}>
                  Mọi thao tác quản trị tài khoản sẽ tự động được ghi nhận bất biến tại bảng audit_logs.
                </div>
              </div>
            ) : (
              <div className="table-wrap">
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

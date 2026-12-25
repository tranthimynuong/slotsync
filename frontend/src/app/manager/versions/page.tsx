"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import type { AuditLog, ScheduleVersion } from "@/lib/types";
import { fmtDateTime, weekLabel } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

export default function VersionsHistoryPage() {
  const { user } = useAuth();
  const canReadAudit = hasPermission(user, "audit.read");
  const [versions, setVersions] = useState<(ScheduleVersion & { assignment_count: number })[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [v, a] = await Promise.all([
        api.scheduleVersions(),
        canReadAudit ? api.auditLogs() : Promise.resolve({ items: [] as AuditLog[] }),
      ]);
      if (seq !== reqSeqRef.current) return;
      setVersions(v.items);
      setLogs(a.items);
    } catch (e) {
      if (seq !== reqSeqRef.current) return;
      setError((e as Error).message);
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [canReadAudit]);

  useEffect(() => {
    let alive = true;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    Promise.all([
      api.scheduleVersions(),
      canReadAudit ? api.auditLogs() : Promise.resolve({ items: [] as AuditLog[] }),
    ])
      .then(([v, a]) => {
        if (!alive || seq !== reqSeqRef.current) return;
        setVersions(v.items);
        setLogs(a.items);
      })
      .catch((e) => {
        if (!alive || seq !== reqSeqRef.current) return;
        setError((e as Error).message);
      })
      .finally(() => {
        if (alive && seq === reqSeqRef.current) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [canReadAudit]);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Theo dõi &amp; lịch sử</div>
          <h1 className="page-title">Lịch sử phiên bản &amp; Nhật ký công bố</h1>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}
      {loading ? (
        <LoadingPanel rows={5} />
      ) : (
        <div className="grid-split">
          {versions.length === 0 ? (
            <EmptyPanel
              title="Chưa có phiên bản lịch nào"
              description="Các phiên bản lịch tuần sau khi công bố sẽ được lưu trữ tại đây để đối chiếu."
            />
          ) : (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">Các phiên bản lịch ({versions.length})</h2>
              </div>
              {versions.map((v) => (
                <div key={v.id} className="panel-row">
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong className="tabular">Tuần {weekLabel(v.week_start)}</strong>
                      <Badge tone="neutral">Phiên bản {v.number}</Badge>
                      <Badge tone={v.status === "current" ? "ok" : "neutral"}>
                        {v.status === "current" ? "Đang hiện hành" : "Đã thay thế"}
                      </Badge>
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 3 }}>
                      {v.published_by} · {fmtDateTime(v.published_at)} · {v.assignment_count} phân công
                      {v.leave_request_id ? ` · Kèm đơn nghỉ ${v.leave_request_id}` : ""}
                    </div>
                  </div>
                </div>
              ))}
            </section>
          )}

          {!canReadAudit ? (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">Nhật ký thao tác</h2>
              </div>
              <div className="panel-body" style={{ fontSize: 13.5, color: "var(--text-2)", lineHeight: 1.6 }}>
                Vai trò hiện tại không có quyền tra cứu nhật ký kiểm toán (<code className="mono">audit.read</code>).
                Chỉ Quản trị viên, Quản lý bộ phận và Nhân sự (HR) mới được phép xem chi tiết nhật ký thao tác hệ thống.
              </div>
            </section>
          ) : logs.length === 0 ? (
            <EmptyPanel
              title="Chưa có nhật ký thao tác"
              description="Các sự kiện công bố lịch, phê duyệt và điều chỉnh dữ liệu sẽ hiển thị tại đây."
            />
          ) : (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">Nhật ký thao tác ({logs.length})</h2>
              </div>
              {logs.map((l) => (
                <div key={l.id} className="panel-row">
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <Badge tone="neutral">{l.action}</Badge>
                      <strong>{l.target}</strong>
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 3 }}>
                      {l.detail} · {l.actor} · {fmtDateTime(l.created_at)}
                    </div>
                  </div>
                </div>
              ))}
            </section>
          )}
        </div>
      )}
    </>
  );
}

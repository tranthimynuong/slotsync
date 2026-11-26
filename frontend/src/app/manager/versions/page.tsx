"use client";

import React, { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { AuditLog, ScheduleVersion } from "@/lib/types";
import { fmtDateTime, weekLabel } from "@/lib/time";
import { Badge, ErrorPanel, LoadingPanel } from "@/components/ui";

export default function VersionsHistoryPage() {
  const [versions, setVersions] = useState<(ScheduleVersion & { assignment_count: number })[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.scheduleVersions(), api.auditLogs()])
      .then(([v, a]) => {
        setVersions(v.items);
        setLogs(a.items);
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, []);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Bổ sung sau luồng chính</div>
          <h1 className="page-title">Lịch sử phiên bản & Nhật ký công bố</h1>
          <p className="page-sub">Mỗi tuần chỉ có một phiên bản đang hiện hành; các phiên bản trước được lưu để đối chiếu.</p>
        </div>
      </div>

      {error && <ErrorPanel message={error} />}
      {loading ? (
        <LoadingPanel rows={5} />
      ) : (
        <div className="grid-split">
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

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Nhật ký thao tác</h2>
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
        </div>
      )}
    </>
  );
}

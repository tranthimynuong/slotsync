"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowRight, Check, RefreshCw, X } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { OvertimeConsent, Position } from "@/lib/types";
import { fmtDateTime, fmtMinutes, fmtRange, weekStartOf, ymdOf } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

const STATUS_META: Record<string, { label: string; tone: "neutral" | "accent" | "ok" | "warn" | "danger" }> = {
  pending: { label: "Đang chờ phản hồi", tone: "warn" },
  approved: { label: "Đã đồng ý", tone: "ok" },
  rejected: { label: "Đã từ chối", tone: "danger" },
  superseded: { label: "Đề xuất đã thay đổi", tone: "neutral" },
};

function OvertimeContent() {
  const params = useSearchParams();
  const focusId = params.get("id");
  const { toast } = useAuth();

  const [items, setItems] = useState<OvertimeConsent[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ot, ps] = await Promise.all([api.myOvertimeConsents(), api.positions()]);
      setItems(ot.items);
      setPositions(ps.items);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const posName = (id: string) => positions.find((p) => p.id === id)?.name ?? id;

  const respond = async (c: OvertimeConsent, decision: "approve" | "reject") => {
    setBusyId(c.id);
    try {
      const updated = await api.respondOvertimeConsent(c.id, decision);
      setItems((prev) => prev.map((x) => (x.id === c.id ? updated : x)));
      toast(
        decision === "approve"
          ? "Bạn đã đồng ý nhận làm thêm. Phân công sẽ xuất hiện trong Lịch của tôi sau khi quản lý công bố."
          : "Bạn đã từ chối đề xuất làm thêm.",
        decision === "approve" ? "success" : "info",
      );
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
      await load();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Phê duyệt cá nhân</div>
          <h1 className="page-title">Xác nhận làm thêm</h1>
          <p className="page-sub">
            Sự đồng ý của bạn xác nhận phân công làm thêm cho đúng khoảng giờ được đề xuất. Khi lịch thay thế được công bố, phân công sẽ xuất hiện trong Lịch của tôi.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn--secondary btn--sm" onClick={load}>
            <RefreshCw size={14} /> Làm mới
          </button>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={4} />
      ) : items.length === 0 ? (
        <EmptyPanel
          title="Chưa có đề xuất làm thêm nào"
          description="Khi quản lý gửi yêu cầu xác nhận làm thêm trong quá trình lập hoặc tái lập lịch, đề xuất sẽ hiển thị tại đây."
        />
      ) : (
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Đề xuất của tôi ({items.length})</h2>
          </div>
          {items.map((c) => {
            const meta = STATUS_META[c.status] ?? STATUS_META.pending;
            const highlighted = focusId === c.id;
            const busy = busyId === c.id;
            const ws = weekStartOf(ymdOf(c.starts_at));
            return (
              <div
                key={c.id}
                className="panel-row"
                style={{ background: highlighted ? "var(--accent-bg)" : undefined, flexWrap: "wrap" }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong>{posName(c.position_id)}</strong>
                    <Badge tone="warn">Làm thêm {fmtMinutes(c.overtime_minutes)}</Badge>
                    <Badge tone={meta.tone}>{meta.label}</Badge>
                    {c.published && <Badge tone="ok">Lịch đã công bố</Badge>}
                  </div>
                  <div className="tabular" style={{ fontSize: 13.5, color: "var(--text-body)" }}>
                    Khoảng phân công: <strong>{fmtRange(c.starts_at, c.ends_at)}</strong>
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-3)" }}>
                    Gửi lúc {fmtDateTime(c.requested_at)}
                    {c.responded_at ? ` · Phản hồi lúc ${fmtDateTime(c.responded_at)}` : ""}
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {c.status === "pending" && (
                    <>
                      <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        disabled={busy}
                        onClick={() => respond(c, "approve")}
                      >
                        <Check size={14} /> Đồng ý
                      </button>
                      <button
                        type="button"
                        className="btn btn--danger btn--sm"
                        disabled={busy}
                        onClick={() => respond(c, "reject")}
                      >
                        <X size={14} /> Từ chối
                      </button>
                    </>
                  )}
                  {c.status === "superseded" && c.replaced_by && (
                    <Link href={`/employee/overtime?id=${c.replaced_by}`} className="btn btn--secondary btn--sm">
                      Mở đề xuất mới <ArrowRight size={14} />
                    </Link>
                  )}
                  {c.published && (
                    <Link href={`/employee?week=${ws}`} className="btn btn--secondary btn--sm">
                      Xem trong Lịch của tôi <ArrowRight size={14} />
                    </Link>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}

export default function EmployeeOvertimePage() {
  return (
    <Suspense fallback={<LoadingPanel rows={4} />}>
      <OvertimeContent />
    </Suspense>
  );
}

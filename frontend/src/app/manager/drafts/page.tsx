"use client";

import React, { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Plus, Sparkles } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { DraftSummary } from "@/lib/types";
import { addDays, fmtDateTime, weekLabel, weekStartOf } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel, WeekNavigator } from "@/components/ui";

function DraftsListContent() {
  const router = useRouter();
  const params = useSearchParams();
  const { toast } = useAuth();
  const [weekStart, setWeekStart] = useState(() => params.get("week") || addDays(weekStartOf(new Date()), 7));
  const [algorithm, setAlgorithm] = useState<"CP_SAT" | "GREEDY">("CP_SAT");
  const [items, setItems] = useState<DraftSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await api.drafts();
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setItems(res.items);
    } catch (e) {
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setError((e as Error).message);
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    api
      .drafts()
      .then((res) => {
        if (!alive || !mountedRef.current || seq !== loadSeqRef.current) return;
        setItems(res.items);
      })
      .catch((e) => {
        if (!alive || !mountedRef.current || seq !== loadSeqRef.current) return;
        setError((e as Error).message);
      })
      .finally(() => {
        if (alive && mountedRef.current && seq === loadSeqRef.current) {
          setLoading(false);
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  const handleCreate = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const d = await api.createDraft(weekStart, null, algorithm);
      if (!mountedRef.current) return;
      toast(
        `Đã tạo bản nháp (${algorithm === "GREEDY" ? "Greedy" : "CP-SAT"}) cho tuần ${weekLabel(weekStart)}`,
        "success",
      );
      router.push(`/manager/drafts/${d.id}`);
    } catch (e) {
      if (!mountedRef.current) return;
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Lập lịch & Tái lập lịch</div>
          <h1 className="page-title">Danh sách bản nháp</h1>
        </div>
        <div className="page-actions">
          <WeekNavigator weekStart={weekStart} onChange={setWeekStart} />
          <select
            className="select"
            aria-label="Thuật toán tối ưu"
            style={{ width: "auto", minWidth: 115 }}
            value={algorithm}
            onChange={(e) => setAlgorithm(e.target.value as "CP_SAT" | "GREEDY")}
          >
            <option value="CP_SAT">CP-SAT</option>
            <option value="GREEDY">Greedy</option>
          </select>
          <button type="button" className="btn btn--primary" disabled={busy} onClick={handleCreate}>
            <Plus size={15} /> Tạo bản nháp mới
          </button>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={4} />
      ) : items.length === 0 ? (
        <EmptyPanel
          title="Chưa có bản nháp nào đang mở"
          description="Tạo bản nháp cho tuần đã chọn hoặc mở một đơn nghỉ trùng lịch để tạo phương án thay thế."
          action={
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={handleCreate}>
                <Sparkles size={14} /> Tạo bản nháp tuần {weekLabel(weekStart)}
              </button>
              <Link href="/manager/leave" className="btn btn--secondary btn--sm">
                Mở đơn nghỉ
              </Link>
            </div>
          }
        />
      ) : (
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Bản nháp đang mở ({items.length})</h2>
          </div>
          {items.map((d) => (
            <div key={d.id} className="panel-row">
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong className="tabular">Tuần {weekLabel(d.week_start)}</strong>
                  <span className="mono" style={{ fontSize: 12.5, color: "var(--text-3)" }}>
                    {d.id} · rev {d.revision}
                  </span>
                  {d.status === "REVIEW" && <Badge tone="accent">Chờ duyệt</Badge>}
                  {d.stale && <Badge tone="danger">Dữ liệu cũ</Badge>}
                  {!d.stale && d.shortage_count > 0 && <Badge tone="danger">Thiếu {d.shortage_count} đoạn</Badge>}
                  {!d.stale && d.shortage_count === 0 && d.pending_consents > 0 && (
                    <Badge tone="warn">Chờ {d.pending_consents} xác nhận OT</Badge>
                  )}
                  {!d.stale && d.shortage_count === 0 && d.pending_consents === 0 && d.solver_status && (
                    <Badge tone="ok">{d.solver_status}</Badge>
                  )}
                </div>
                <div style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 3 }}>
                  {d.leave_request_id ? `Tái lập lịch cho đơn nghỉ ${d.leave_request_id}` : "Lập lịch tuần"} · Cập nhật{" "}
                  {fmtDateTime(d.updated_at)}
                </div>
              </div>
              <Link href={`/manager/drafts/${d.id}`} className="btn btn--primary btn--sm">
                Mở bản nháp <ArrowRight size={14} />
              </Link>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

export default function ManagerDraftsPage() {
  return (
    <Suspense fallback={<LoadingPanel rows={4} />}>
      <DraftsListContent />
    </Suspense>
  );
}

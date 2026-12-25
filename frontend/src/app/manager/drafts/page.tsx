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
  const [items, setItems] = useState<DraftSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const visibleItems = items.filter((item) => item.week_start === weekStart);

  useEffect(() => {
    const nextWeek = params.get("week");
    if (nextWeek) setWeekStart(nextWeek);
  }, [params]);

  const changeWeek = (nextWeek: string) => {
    setWeekStart(nextWeek);
    const next = new URLSearchParams(params.toString());
    next.set("week", nextWeek);
    router.replace(`/manager/drafts?${next.toString()}`, { scroll: false });
  };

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
      const d = await api.createDraft(weekStart, null);
      if (!mountedRef.current) return;
      toast(
        `Đã xếp lịch nháp cho tuần ${weekLabel(weekStart)}`,
        "success",
      );
      router.push(`/manager/drafts/${d.id}?week=${weekStart}`);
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
          <h1 className="page-title">Bản nháp & công bố</h1>
          <p className="page-sub">Kiểm tra phương án, xác nhận tăng ca và công bố lịch</p>
        </div>
        <div className="page-actions">
          <WeekNavigator weekStart={weekStart} onChange={changeWeek} />
          <button type="button" className="btn btn--primary" disabled={busy} onClick={handleCreate}>
            <Plus size={15} /> Tạo bản nháp mới
          </button>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={4} />
      ) : visibleItems.length === 0 ? (
        <EmptyPanel
          title="Tuần này chưa có bản nháp đang mở"
          description="Tạo bản nháp cho tuần đã chọn hoặc mở một đơn nghỉ trùng lịch để tạo phương án thay thế."
          action={
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={handleCreate}>
                <Sparkles size={14} /> Tạo bản nháp tuần {weekLabel(weekStart)}
              </button>
              <Link href="/manager/requests?tab=leave" className="btn btn--secondary btn--sm">
                Mở đơn nghỉ
              </Link>
            </div>
          }
        />
      ) : (
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Bản nháp tuần {weekLabel(weekStart)} ({visibleItems.length})</h2>
          </div>
          {visibleItems.map((d) => (
            <div key={d.id} className="panel-row">
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong className="tabular">Tuần {weekLabel(d.week_start)}</strong>
                  <span className="mono" style={{ fontSize: 12.5, color: "var(--text-3)" }}>
                    {d.id} · rev {d.revision}
                  </span>
                  {d.status === "REVIEW" && <Badge tone="warn">Cần Quản lý quyết định</Badge>}
                  {d.stale && <Badge tone="danger">Dữ liệu cũ</Badge>}
                  {!d.stale && d.shortage_count > 0 && <Badge tone="danger">Thiếu {d.shortage_count} đoạn</Badge>}
                  {!d.stale && d.shortage_count === 0 && d.pending_consents > 0 && (
                    <Badge tone="warn">Chờ {d.pending_consents} xác nhận OT</Badge>
                  )}
                  {!d.stale && d.shortage_count === 0 && d.pending_consents === 0 && d.solver_status && (
                    <Badge tone="ok">Đã có phương án</Badge>
                  )}
                </div>
                <div style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 3 }}>
                  {d.leave_request_id ? `Tái lập lịch cho đơn nghỉ ${d.leave_request_id}` : "Lập lịch tuần"} · Cập nhật{" "}
                  {fmtDateTime(d.updated_at)}
                </div>
              </div>
              <Link href={`/manager/drafts/${d.id}?week=${d.week_start}`} className="btn btn--secondary btn--sm">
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

"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Check, Moon, Sun } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { MyShift } from "@/lib/types";
import { addDays, fmtRange, weekStartOf } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel, WeekNavigator } from "@/components/ui";

function PreferencesContent() {
  const params = useSearchParams();
  const { toast } = useAuth();
  const [weekStart, setWeekStart] = useState(() => params.get("week") || addDays(weekStartOf(new Date()), 7));
  const [items, setItems] = useState<(MyShift & { open: boolean })[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.myShifts(weekStart);
      setItems(res.items);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [weekStart]);

  useEffect(() => {
    load();
  }, [load]);

  const toggle = async (item: MyShift & { open: boolean }) => {
    setSavingId(item.shift.id);
    try {
      if (item.preferred) {
        await api.removePreference(item.shift.id);
        setItems((prev) => prev.map((x) => (x.shift.id === item.shift.id ? { ...x, preferred: false } : x)));
        toast("Đã bỏ nguyện vọng ca.", "info");
      } else {
        await api.addPreference(item.shift.id);
        setItems((prev) => prev.map((x) => (x.shift.id === item.shift.id ? { ...x, preferred: true } : x)));
        toast("Đã lưu nguyện vọng ca.", "success");
      }
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setSavingId(null);
    }
  };

  const selectedCount = items.filter((i) => i.preferred).length;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Đăng ký mong muốn</div>
          <h1 className="page-title">Nguyện vọng ca</h1>
          <p className="page-sub">
            Nguyện vọng thể hiện ca bạn mong muốn làm để bộ tối ưu ưu tiên. Ca được giao chính thức luôn hiển thị trong{" "}
            <Link href="/employee" style={{ color: "var(--accent-link)", fontWeight: 600 }}>
              Lịch của tôi
            </Link>
            .
          </p>
        </div>
        <div className="page-actions">
          <WeekNavigator weekStart={weekStart} onChange={setWeekStart} />
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={5} />
      ) : items.length === 0 ? (
        <EmptyPanel
          title="Tuần này chưa mở ca để đăng ký nguyện vọng"
          description="Quản lý chưa sinh ca cho tuần đang chọn. Hãy thử chuyển sang tuần khác."
        />
      ) : (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Danh sách ca trong tuần ({items.length})</h2>
              <p className="panel-sub">Mỗi thao tác chọn hoặc bỏ chọn được lưu trực tiếp lên hệ thống.</p>
            </div>
            <Badge tone="accent">Đã chọn {selectedCount} ca</Badge>
          </div>
          {items.map((item) => {
            const busy = savingId === item.shift.id;
            return (
              <div key={item.shift.id} className="panel-row">
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    {item.shift.shift_type === "night" ? <Moon size={15} /> : <Sun size={15} />}
                    <strong>{item.shift.shift_type === "night" ? "Ca đêm" : "Ca ngày"}</strong>
                    <span className="mono" style={{ fontSize: 12, color: "var(--text-3)" }}>
                      {item.shift.code}
                    </span>
                    {item.preferred && (
                      <Badge tone="ok">
                        <Check size={11} /> Đã lưu nguyện vọng
                      </Badge>
                    )}
                    {!item.open && <Badge tone="neutral">Đã qua giờ bắt đầu</Badge>}
                  </div>
                  <div className="tabular" style={{ fontSize: 13, color: "var(--text-2)", marginTop: 3 }}>
                    {fmtRange(item.shift.starts_at, item.shift.ends_at)}
                  </div>
                </div>
                <button
                  type="button"
                  className={`btn btn--sm ${item.preferred ? "btn--secondary" : "btn--primary"}`}
                  disabled={!item.open || busy}
                  onClick={() => toggle(item)}
                >
                  {busy ? "Đang lưu..." : item.preferred ? "Bỏ chọn" : "Chọn nguyện vọng"}
                </button>
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}

export default function EmployeePreferencesPage() {
  return (
    <Suspense fallback={<LoadingPanel rows={4} />}>
      <PreferencesContent />
    </Suspense>
  );
}

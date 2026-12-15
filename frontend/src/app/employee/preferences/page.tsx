"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Check, Moon, Sun } from "lucide-react";
import { api, ApiError, type WeeklyCutoff } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { MyShift } from "@/lib/types";
import { addDays, fmtRange, weekStartOf } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel, WeekNavigator } from "@/components/ui";

function PreferencesContent() {
  const params = useSearchParams();
  const { toast } = useAuth();
  const [weekStart, setWeekStart] = useState(() => params.get("week") || addDays(weekStartOf(new Date()), 7));
  const [items, setItems] = useState<(MyShift & { open: boolean })[]>([]);
  const [cutoff, setCutoff] = useState<WeeklyCutoff | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, cut] = await Promise.all([
        api.myShifts(weekStart),
        api.weeklyCutoff(weekStart).catch(() => null),
      ]);
      setItems(res.items);
      setCutoff(cut);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [weekStart]);

  useEffect(() => {
    load();
  }, [load]);

  const choose = async (item: MyShift & { open: boolean }, prefType: "PREFER" | "AVOID") => {
    setSavingId(item.shift.id);
    try {
      await api.setPreference(item.shift.id, prefType);
      setItems((prev) =>
        prev.map((x) =>
          x.shift.id === item.shift.id ? { ...x, preferred: prefType === "PREFER", preference_type: prefType } : x,
        ),
      );
      toast(prefType === "PREFER" ? "Đã lưu nguyện vọng ưu tiên ca." : "Đã lưu nguyện vọng tránh ca.", "success");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setSavingId(null);
    }
  };

  const preferCount = items.filter((i) => i.preference_type === "PREFER").length;
  const avoidCount = items.filter((i) => i.preference_type === "AVOID").length;
  const isPastCutoff = cutoff ? Date.now() >= Date.parse(cutoff.employee_cutoff_exclusive) : false;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Đăng ký mong muốn</div>
          <h1 className="page-title">Nguyện vọng ca</h1>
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
              <p className="panel-sub">
                Hạn chốt sửa nguyện vọng: <strong>{cutoff?.employee_cutoff_display ?? "23:59 Thứ Năm (giờ VN)"}</strong> (đồng bộ với hạn đăng ký OT & nghỉ phép; lịch công bố chiều Thứ Sáu).
              </p>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <Badge tone="ok">Ưu tiên {preferCount}</Badge>
              <Badge tone="warn">Tránh {avoidCount}</Badge>
              {isPastCutoff && <Badge tone="danger">Đã quá hạn chốt tuần</Badge>}
            </div>
          </div>
          {items.map((item) => {
            const busy = savingId === item.shift.id;
            const pref = item.preference_type;
            return (
              <div key={item.shift.id} className="panel-row">
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    {item.shift.shift_type === "night" ? <Moon size={15} /> : <Sun size={15} />}
                    <strong>{item.shift.shift_type === "night" ? "Ca đêm" : "Ca ngày"}</strong>
                    <span className="mono" style={{ fontSize: 12, color: "var(--text-3)" }}>
                      {item.shift.code}
                    </span>
                    {pref === "PREFER" && (
                      <Badge tone="ok">
                        <Check size={11} /> Ưu tiên ca
                      </Badge>
                    )}
                    {pref === "AVOID" && <Badge tone="warn">Tránh ca</Badge>}
                    {!item.open && (
                      <Badge tone="neutral">{isPastCutoff ? "Đã khóa sau hạn chốt" : "Đã qua giờ bắt đầu"}</Badge>
                    )}
                  </div>
                  <div className="tabular" style={{ fontSize: 13, color: "var(--text-2)", marginTop: 3 }}>
                    {fmtRange(item.shift.starts_at, item.shift.ends_at)}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    className={`btn btn--sm ${pref === "PREFER" ? "btn--primary" : "btn--secondary"}`}
                    disabled={!item.open || busy || pref === "PREFER"}
                    onClick={() => choose(item, "PREFER")}
                  >
                    {busy ? "…" : "Ưu tiên"}
                  </button>
                  <button
                    type="button"
                    className={`btn btn--sm ${pref === "AVOID" ? "btn--dark" : "btn--secondary"}`}
                    disabled={!item.open || busy || pref === "AVOID"}
                    onClick={() => choose(item, "AVOID")}
                  >
                    {busy ? "…" : "Tránh ca"}
                  </button>
                </div>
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

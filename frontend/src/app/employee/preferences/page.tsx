"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Check, Lock, Moon, Sparkles, Sun, Ban } from "lucide-react";
import { api, ApiError, type WeeklyCutoff } from "@/lib/api";
import { aiApi, type AIParsePreferenceResponse } from "@/lib/api/ai";
import { useAuth } from "@/lib/auth";
import type { MyShift } from "@/lib/types";
import { addDays, fmtDay, fmtHourRange, shiftKindOf, vnIso, weekDays, weekStartOf, ymdOf } from "@/lib/time";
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
  const [aiText, setAiText] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiApplying, setAiApplying] = useState(false);
  const [aiPreview, setAiPreview] = useState<AIParsePreferenceResponse | null>(null);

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
    if (savingId) return;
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
  const today = ymdOf(new Date());

  const days = useMemo(() => {
    return weekDays(weekStart).map((date) => {
      const dayItems = items
        .filter((item) => ymdOf(item.shift.starts_at) === date)
        .sort((a, b) => Date.parse(a.shift.starts_at) - Date.parse(b.shift.starts_at));
      return { date, shifts: dayItems };
    });
  }, [items, weekStart]);

  const parseWithGemini = async () => {
    const text = aiText.trim();
    if (!text || aiBusy) return;
    setAiBusy(true);
    try {
      const parsed = await aiApi.parsePreference(text, weekStart);
      setAiPreview(parsed);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setAiBusy(false);
    }
  };

  const applyAiPreview = async () => {
    if (!aiPreview || aiApplying || savingId) return;
    setAiApplying(true);
    try {
    const preferDates = new Set(aiPreview.preferred_dates);
    const avoidDates = new Set(aiPreview.avoid_dates);
    let applied = 0;

    for (const item of items) {
      if (!item.open) continue;
      const dayStr = item.shift.starts_at.slice(0, 10);
      const isNight = item.shift.shift_type === "night";
      const matchPrefer =
        preferDates.has(dayStr) &&
        (aiPreview.preferred_shift_kind === "ANY" ||
          (aiPreview.preferred_shift_kind === "NIGHT" && isNight) ||
          (aiPreview.preferred_shift_kind === "DAY" && !isNight));
      const matchAvoid =
        avoidDates.has(dayStr) &&
        (aiPreview.avoid_shift_kind === "NONE" ||
          (aiPreview.avoid_shift_kind === "NIGHT" && isNight) ||
          (aiPreview.avoid_shift_kind === "DAY" && !isNight));

      if (matchPrefer) {
        await choose(item, "PREFER");
        applied += 1;
      } else if (matchAvoid) {
        await choose(item, "AVOID");
        applied += 1;
      }
    }
    toast(
      applied > 0
        ? `Đã áp dụng gợi ý Gemini cho ${applied} ca đang mở.`
        : "Không tìm thấy ca đang mở khớp với ngày được phân tích.",
      applied > 0 ? "success" : "info",
    );
    setAiPreview(null);
    } finally {
      setAiApplying(false);
    }
  };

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

      <section className="panel">
        <div className="panel-head" style={{ borderBottom: "none", paddingBottom: 10 }}>
          <div>
            <h2 className="panel-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Sparkles size={15} style={{ color: "var(--primary)" }} /> Nhập nhanh bằng Gemini
            </h2>
            <p className="panel-sub">
              Ví dụ: &ldquo;Tuần này ưu tiên ca ngày thứ Hai và tránh ca đêm thứ Bảy&rdquo;.
            </p>
          </div>
        </div>
        <div style={{ padding: "0 20px 16px", display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            type="text"
            className="input"
            placeholder="Nhập mong muốn ca làm việc bằng tiếng Việt..."
            value={aiText}
            onChange={(e) => setAiText(e.target.value)}
            disabled={aiBusy}
            style={{ flex: 1, minWidth: 240 }}
          />
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={parseWithGemini}
            disabled={aiBusy || !aiText.trim()}
          >
            {aiBusy ? "Đang phân tích..." : "Phân tích"}
          </button>
        </div>
        {aiPreview && (
          <div style={{ padding: "0 20px 16px", fontSize: 13 }}>
            <div style={{ padding: 12, borderRadius: 10, background: "var(--surface-muted)", border: "1px solid var(--hairline-strong)" }}>
              <div><strong>Kết quả phân tích:</strong> {aiPreview.reason || "Đã nhận diện ngày/ca."}</div>
              <div className="mono" style={{ fontSize: 12, color: "var(--text-2)", marginTop: 4 }}>
                Ưu tiên: {aiPreview.preferred_dates.join(", ") || "Không"} ({aiPreview.preferred_shift_kind}) · Tránh:{" "}
                {aiPreview.avoid_dates.join(", ") || "Không"} ({aiPreview.avoid_shift_kind})
              </div>
              {aiPreview.warnings.map((w) => (
                <div key={w} style={{ color: "var(--heat)", marginTop: 6 }}>{w}</div>
              ))}
              <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                <button type="button" className="btn btn--primary btn--sm" disabled={aiApplying || Boolean(savingId)} onClick={applyAiPreview}>
                  Áp dụng vào lịch tuần
                </button>
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => setAiPreview(null)}>
                  Hủy
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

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
              <h2 className="panel-title">Lịch ca trong tuần ({items.length})</h2>
              <p className="panel-sub">
                Hạn chốt sửa nguyện vọng: <strong>{cutoff?.employee_cutoff_display ?? "23:59 Thứ Năm (giờ VN)"}</strong> · Lịch công bố chiều Thứ Sáu.
              </p>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              <Badge tone="ok">Ưu tiên {preferCount}</Badge>
              <Badge tone="warn">Tránh {avoidCount}</Badge>
              {isPastCutoff && (
                <Badge tone="neutral">
                  <Lock size={11} /> Đã khóa sau hạn chốt
                </Badge>
              )}
            </div>
          </div>

          <div className="pref-week" role="list" aria-label="Nguyện vọng ca theo ngày">
            {days.map(({ date, shifts }) => (
              <div
                key={date}
                className={`pref-day ${date === today ? "pref-day--today" : ""}`}
                role="listitem"
              >
                <div className="pref-day__head">
                  <span>{fmtDay(vnIso(date, "12:00"))}</span>
                  {date === today && <span className="pref-day__today">Hôm nay</span>}
                </div>
                <div className="pref-day__list">
                  {shifts.length === 0 ? (
                    <div className="pref-day__empty">Chưa có ca</div>
                  ) : (
                    shifts.map((item) => {
                      const busy = Boolean(savingId) || aiApplying;
                      const pref = item.preference_type;
                      const shiftKind = shiftKindOf(item.shift.starts_at, item.shift.shift_type);
                      const isNight = shiftKind.code === "N";
                      return (
                        <article
                          key={item.shift.id}
                          className={`pref-card ${isNight ? "pref-card--night" : ""} ${pref === "PREFER" ? "pref-card--prefer" : pref === "AVOID" ? "pref-card--avoid" : ""} ${!item.open ? "pref-card--locked" : ""}`}
                        >
                          <div className="pref-card__top">
                            <span className="pref-card__kind">
                              {isNight ? <Moon size={14} /> : <Sun size={14} />}
                              <strong>{shiftKind.label} ({shiftKind.timeRange})</strong>
                            </span>
                            {pref === "PREFER" ? (
                              <span className="pref-pill pref-pill--ok"><Check size={11} /> Ưu tiên</span>
                            ) : pref === "AVOID" ? (
                              <span className="pref-pill pref-pill--warn"><Ban size={11} /> Tránh</span>
                            ) : !item.open ? (
                              <Lock size={12} style={{ color: "var(--text-4)" }} aria-label="Đã khóa" />
                            ) : null}
                          </div>

                          <div className="pref-card__time tabular">
                            {fmtHourRange(item.shift.starts_at, item.shift.ends_at)}
                          </div>

                          {item.open && (
                            <div className="pref-card__actions">
                              <button
                                type="button"
                                className={`pref-btn ${pref === "PREFER" ? "pref-btn--prefer" : ""}`}
                                disabled={busy || pref === "PREFER"}
                                onClick={() => choose(item, "PREFER")}
                              >
                                {savingId === item.shift.id ? "…" : "Ưu tiên"}
                              </button>
                              <button
                                type="button"
                                className={`pref-btn ${pref === "AVOID" ? "pref-btn--avoid" : ""}`}
                                disabled={busy || pref === "AVOID"}
                                onClick={() => choose(item, "AVOID")}
                              >
                                {savingId === item.shift.id ? "…" : "Tránh"}
                              </button>
                            </div>
                          )}
                        </article>
                      );
                    })
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <style jsx>{`
        .pref-week {
          display: grid;
          grid-template-columns: repeat(7, minmax(0, 1fr));
        }
        .pref-day {
          min-width: 0;
          border-right: 1px solid var(--hairline);
          display: flex;
          flex-direction: column;
        }
        .pref-day:last-child {
          border-right: 0;
        }
        .pref-day--today {
          background: #f8fbff;
        }
        .pref-day__head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          padding: 11px 12px;
          border-bottom: 1px solid var(--hairline);
          background: var(--surface-muted);
          font-size: 12px;
          font-weight: 700;
          color: var(--text-2);
        }
        .pref-day__today {
          font-size: 10px;
          font-weight: 600;
          padding: 2px 6px;
          border-radius: 999px;
          background: var(--primary-soft);
          color: var(--primary);
        }
        .pref-day__list {
          padding: 10px;
          display: flex;
          flex-direction: column;
          gap: 8px;
          flex: 1;
        }
        .pref-day__empty {
          font-size: 12px;
          color: var(--text-4);
          padding: 12px 4px;
        }
        .pref-card {
          border: 1px solid var(--hairline-strong);
          border-radius: 10px;
          padding: 10px;
          background: var(--surface);
          display: flex;
          flex-direction: column;
          gap: 6px;
          transition: border-color 0.15s, background-color 0.15s;
        }
        .pref-card--night {
          background: #fafafe;
        }
        .pref-card--locked {
          background: var(--surface-muted);
          border-color: var(--hairline);
        }
        .pref-card--prefer {
          border-color: rgba(21, 128, 61, 0.35);
          background: #f3fbf6;
        }
        .pref-card--avoid {
          border-color: rgba(180, 83, 9, 0.35);
          background: #fffbeb;
        }
        .pref-card__top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
        }
        .pref-card__kind {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          font-size: 12.5px;
          color: var(--text);
        }
        .pref-card--night .pref-card__kind :global(svg) {
          color: #6366f1;
        }
        .pref-card:not(.pref-card--night) .pref-card__kind :global(svg) {
          color: #d97706;
        }
        .pref-card__time {
          font-size: 12px;
          font-weight: 600;
          color: var(--text-2);
        }
        .pref-pill {
          display: inline-flex;
          align-items: center;
          gap: 3px;
          font-size: 10.5px;
          font-weight: 600;
          padding: 2px 6px;
          border-radius: 999px;
        }
        .pref-pill--ok {
          background: var(--ok-bg);
          color: var(--ok);
        }
        .pref-pill--warn {
          background: var(--heat-bg);
          color: var(--heat);
        }
        .pref-card__actions {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 4px;
          margin-top: 2px;
        }
        .pref-btn {
          border: 1px solid var(--hairline-strong);
          background: var(--surface);
          color: var(--text-2);
          border-radius: 7px;
          padding: 5px 6px;
          font-size: 11.5px;
          font-weight: 600;
          cursor: pointer;
          transition: border-color 0.14s, background-color 0.14s, color 0.14s;
        }
        .pref-btn:hover:not(:disabled) {
          border-color: var(--primary);
          color: var(--primary);
          background: var(--hover);
        }
        .pref-btn--prefer {
          background: var(--ok);
          border-color: var(--ok);
          color: #ffffff;
        }
        .pref-btn--avoid {
          background: var(--heat);
          border-color: var(--heat);
          color: #ffffff;
        }
        @media (max-width: 1180px) {
          .pref-week {
            grid-template-columns: repeat(4, minmax(0, 1fr));
          }
          .pref-day {
            border-bottom: 1px solid var(--hairline);
          }
        }
        @media (max-width: 720px) {
          .pref-week {
            grid-template-columns: 1fr;
          }
          .pref-day {
            border-right: 0;
          }
        }
      `}</style>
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

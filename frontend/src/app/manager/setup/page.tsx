"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Check, Moon, Plus, Save, Sun, Trash2 } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Draft, Position, Requirement, Shift, ShiftTemplate, Team } from "@/lib/types";
import { addDays, fmtRange, weekStartOf } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel, Segmented, WeekNavigator } from "@/components/ui";

function SetupContent() {
  const params = useSearchParams();
  const { toast } = useAuth();
  const [tab, setTab] = useState<"templates" | "generate" | "staffing">("templates");
  const [weekStart, setWeekStart] = useState(() => params.get("week") || addDays(weekStartOf(new Date()), 7));

  const [templates, setTemplates] = useState<ShiftTemplate[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [drafts, setDrafts] = useState<{ id: string; revision: number }[]>([]);
  const [selectedDraftId, setSelectedDraftId] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editedReqs, setEditedReqs] = useState<Requirement[]>([]);
  const [reviewing, setReviewing] = useState(false);

  // Form mẫu ca mới
  const [tplName, setTplName] = useState("");
  const [tplType, setTplType] = useState<"day" | "night">("day");
  const [tplStart, setTplStart] = useState("07:00");
  const [tplEnd, setTplEnd] = useState("19:00");
  const [tplError, setTplError] = useState<string | null>(null);

  // Sinh ca
  const [selectedTplIds, setSelectedTplIds] = useState<string[]>([]);
  const [genResult, setGenResult] = useState<{ created: number; reused: number } | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tp, sh, tm, ps, wk] = await Promise.all([
        api.shiftTemplates(),
        api.shifts(weekStart),
        api.teams(),
        api.positions(),
        api.scheduleWeek(weekStart),
      ]);
      setTemplates(tp.items);
      setSelectedTplIds((prev) => (prev.length ? prev : tp.items.map((x) => x.id)));
      setShifts(sh.items);
      setTeams(tm.items);
      setPositions(ps.items);
      setDrafts(wk.drafts.map((d) => ({ id: d.id, revision: d.revision })));
      if (wk.drafts.length > 0) {
        const id = wk.drafts.some((d) => d.id === selectedDraftId) ? selectedDraftId : wk.drafts[0].id;
        setSelectedDraftId(id);
        const full = await api.draft(id);
        setDraft(full);
        setEditedReqs(full.requirements);
      } else {
        setDraft(null);
        setEditedReqs([]);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [weekStart, selectedDraftId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleAddTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setTplError(null);
    setBusy(true);
    try {
      await api.createShiftTemplate({ name: tplName, shift_type: tplType, start_time: tplStart, end_time: tplEnd });
      setTplName("");
      toast("Đã thêm mẫu ca mới", "success");
      await load();
    } catch (err) {
      setTplError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    setBusy(true);
    try {
      await api.deleteShiftTemplate(id);
      toast("Đã xóa mẫu ca", "info");
      await load();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleGenerate = async () => {
    setBusy(true);
    setGenResult(null);
    try {
      const res = await api.generateShifts(weekStart, selectedTplIds);
      setGenResult({ created: res.created.length, reused: res.reused.length });
      toast(`Sinh ca hoàn tất: tạo mới ${res.created.length}, dùng lại ${res.reused.length}.`, "success");
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRequirements = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const updated = await api.putRequirements(draft.id, draft.revision, editedReqs);
      setDraft(updated);
      setEditedReqs(updated.requirements);
      setReviewing(false);
      toast(`Đã lưu định biên (revision ${updated.revision}).`, "success");
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const overnightHint = tplStart && tplEnd && tplEnd < tplStart;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Cấu hình khung ca</div>
          <h1 className="page-title">Thiết lập ca và định biên</h1>
          <p className="page-sub">
            Quản lý mẫu ca ngày/đêm, sinh ca cho tuần làm việc và nhập định biên theo ca, vị trí và tổ phụ trách trong bản nháp.
          </p>
        </div>
        <div className="page-actions">
          <Segmented
            value={tab}
            onChange={setTab}
            dark
            options={[
              { value: "templates", label: "Mẫu ca", count: templates.length },
              { value: "generate", label: "Sinh ca theo tuần", count: shifts.length },
              { value: "staffing", label: "Định biên bản nháp" },
            ]}
          />
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}
      {loading ? (
        <LoadingPanel rows={5} />
      ) : tab === "templates" ? (
        <div className="grid-split">
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Danh sách mẫu ca</h2>
                <p className="panel-sub">Giờ kết thúc sớm hơn giờ bắt đầu được hiểu là kết thúc hôm sau.</p>
              </div>
            </div>
            {templates.length === 0 ? (
              <div className="panel-body" style={{ color: "var(--text-2)" }}>Chưa có mẫu ca nào.</div>
            ) : (
              templates.map((t) => {
                const nextDay = t.end_time < t.start_time;
                return (
                  <div key={t.id} className="panel-row">
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        {t.shift_type === "night" ? <Moon size={15} /> : <Sun size={15} />}
                        <strong>{t.name}</strong>
                        <Badge tone={t.shift_type === "night" ? "accent" : "neutral"}>
                          {t.shift_type === "night" ? "Ca đêm" : "Ca ngày"}
                        </Badge>
                      </div>
                      <div className="tabular" style={{ fontSize: 13, color: "var(--text-2)", marginTop: 3 }}>
                        {t.start_time} – {t.end_time} {nextDay ? "(hôm sau)" : "(cùng ngày)"}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      disabled={busy}
                      onClick={() => handleDeleteTemplate(t.id)}
                      aria-label={`Xóa ${t.name}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                );
              })
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Tạo mẫu ca mới</h2>
                <p className="panel-sub">Hai mốc giờ bằng nhau sẽ bị backend từ chối.</p>
              </div>
            </div>
            <form onSubmit={handleAddTemplate} className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {tplError && <div className="banner banner--danger">{tplError}</div>}
              <label className="field">
                <span className="field__label">Tên mẫu ca</span>
                <input className="input" value={tplName} onChange={(e) => setTplName(e.target.value)} placeholder="VD: Ca đêm bảo trì" required />
              </label>
              <label className="field">
                <span className="field__label">Loại ca</span>
                <select className="select" value={tplType} onChange={(e) => setTplType(e.target.value as "day" | "night")}>
                  <option value="day">Ca ngày</option>
                  <option value="night">Ca đêm</option>
                </select>
              </label>
              <div className="grid-2">
                <label className="field">
                  <span className="field__label">Giờ bắt đầu</span>
                  <input type="time" className="input tabular" value={tplStart} onChange={(e) => setTplStart(e.target.value)} required />
                </label>
                <label className="field">
                  <span className="field__label">Giờ kết thúc</span>
                  <input type="time" className="input tabular" value={tplEnd} onChange={(e) => setTplEnd(e.target.value)} required />
                </label>
              </div>
              {overnightHint && (
                <div className="field__hint">Giờ kết thúc sớm hơn giờ bắt đầu: ca này sẽ kết thúc vào ngày hôm sau.</div>
              )}
              <button type="submit" className="btn btn--primary" disabled={busy}>
                <Plus size={15} /> Lưu mẫu ca
              </button>
            </form>
          </section>
        </div>
      ) : tab === "generate" ? (
        <div className="grid-split">
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Ca đã có trong tuần</h2>
                <p className="panel-sub">Hiển thị đầy đủ ngày bắt đầu và ngày kết thúc của từng ca.</p>
              </div>
              <WeekNavigator weekStart={weekStart} onChange={setWeekStart} />
            </div>
            {shifts.length === 0 ? (
              <div className="panel-body" style={{ color: "var(--text-2)", padding: "28px 22px" }}>
                Tuần này chưa có ca nào. Chọn mẫu ca bên phải để sinh tự động cho cả 7 ngày.
              </div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Mã ca</th>
                      <th>Loại</th>
                      <th>Khoảng thời gian</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shifts.map((s) => (
                      <tr key={s.id}>
                        <td className="mono" style={{ fontWeight: 600 }}>{s.code}</td>
                        <td>
                          <Badge tone={s.shift_type === "night" ? "accent" : "neutral"}>
                            {s.shift_type === "night" ? "Ca đêm" : "Ca ngày"}
                          </Badge>
                        </td>
                        <td className="tabular">{fmtRange(s.starts_at, s.ends_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Sinh ca từ mẫu</h2>
                <p className="panel-sub">Ca trùng loại và mốc giờ sẽ được dùng lại (idempotent).</p>
              </div>
            </div>
            <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {templates.map((t) => {
                  const checked = selectedTplIds.includes(t.id);
                  return (
                    <label
                      key={t.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "10px 14px",
                        borderRadius: "var(--r-thumb)",
                        border: `1px solid ${checked ? "var(--accent)" : "var(--hairline-strong)"}`,
                        background: checked ? "var(--accent-bg)" : "var(--surface)",
                        cursor: "pointer",
                      }}
                    >
                      <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedTplIds((prev) =>
                              prev.includes(t.id) ? prev.filter((x) => x !== t.id) : [...prev, t.id],
                            )
                          }
                        />
                        <span>
                          <strong>{t.name}</strong>{" "}
                          <span className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)" }}>
                            ({t.start_time}–{t.end_time}{t.end_time < t.start_time ? " hôm sau" : ""})
                          </span>
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>

              <button type="button" className="btn btn--primary" disabled={busy || selectedTplIds.length === 0} onClick={handleGenerate}>
                Sinh ca cho 7 ngày
              </button>

              {genResult && (
                <div className="banner banner--ok">
                  <div>
                    <strong>Kết quả sinh ca:</strong> Tạo mới {genResult.created} ca, dùng lại {genResult.reused} ca đã tồn tại.
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      ) : (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Định biên theo ca, vị trí và tổ phụ trách</h2>
              <p className="panel-sub">Chỉnh số người cần trong bản nháp và xem lại trước khi lưu.</p>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <WeekNavigator weekStart={weekStart} onChange={setWeekStart} />
              {drafts.length > 0 && (
                <select
                  className="select"
                  style={{ width: "auto", minHeight: 36 }}
                  value={selectedDraftId}
                  onChange={async (e) => {
                    const id = e.target.value;
                    setSelectedDraftId(id);
                    const full = await api.draft(id);
                    setDraft(full);
                    setEditedReqs(full.requirements);
                  }}
                >
                  {drafts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id} (rev {d.revision})
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {!draft ? (
            <div className="panel-body" style={{ padding: "36px 22px", textAlign: "center" }}>
              <div style={{ fontWeight: 650 }}>Tuần này chưa có bản nháp để sửa định biên</div>
              <p style={{ color: "var(--text-2)", fontSize: 13.5, marginTop: 4 }}>
                Tạo bản nháp mới cho tuần đang chọn rồi quay lại nhập định biên.
              </p>
              <div style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={busy || shifts.length === 0}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const d = await api.createDraft(weekStart);
                      setSelectedDraftId(d.id);
                      await load();
                    } catch (e) {
                      toast((e as Error).message, "error");
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Tạo bản nháp cho tuần này
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Ca</th>
                      <th>Vị trí</th>
                      <th>Tổ phụ trách</th>
                      <th style={{ width: 130 }}>Số người cần</th>
                      <th style={{ width: 64 }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {editedReqs.map((r, idx) => {
                      const sh = shifts.find((s) => s.id === r.shift_id);
                      return (
                        <tr key={r.id || idx}>
                          <td className="tabular">
                            <strong>{sh?.code ?? r.shift_id}</strong>{" "}
                            <span style={{ color: "var(--text-2)", fontSize: 12.5 }}>
                              {sh ? fmtRange(sh.starts_at, sh.ends_at) : ""}
                            </span>
                          </td>
                          <td>
                            <select
                              className="select"
                              style={{ minHeight: 34 }}
                              value={r.position_id}
                              onChange={(e) =>
                                setEditedReqs((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, position_id: e.target.value } : x)),
                                )
                              }
                            >
                              {positions.map((p) => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <select
                              className="select"
                              style={{ minHeight: 34 }}
                              value={r.team_id}
                              onChange={(e) =>
                                setEditedReqs((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, team_id: e.target.value } : x)),
                                )
                              }
                            >
                              {teams.map((t) => (
                                <option key={t.id} value={t.id}>{t.name}</option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <input
                              type="number"
                              min={0}
                              className="input tabular"
                              style={{ minHeight: 34 }}
                              value={r.required_count}
                              onChange={(e) =>
                                setEditedReqs((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, required_count: Number(e.target.value) } : x)),
                                )
                              }
                            />
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn btn--ghost btn--sm"
                              onClick={() => setEditedReqs((prev) => prev.filter((_, i) => i !== idx))}
                              aria-label="Xóa dòng"
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="panel-body" style={{ borderTop: "1px solid var(--hairline)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={shifts.length === 0}
                  onClick={() =>
                    setEditedReqs((prev) => [
                      ...prev,
                      {
                        id: `new-${Date.now()}`,
                        shift_id: shifts[0].id,
                        position_id: positions[0]?.id ?? "",
                        team_id: teams[0]?.id ?? "",
                        required_count: 1,
                      },
                    ])
                  }
                >
                  <Plus size={14} /> Thêm dòng định biên
                </button>

                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {!reviewing ? (
                    <button type="button" className="btn btn--primary btn--sm" onClick={() => setReviewing(true)}>
                      Xem lại trước khi lưu ({editedReqs.length} dòng)
                    </button>
                  ) : (
                    <>
                      <span style={{ fontSize: 13, color: "var(--text-2)" }}>
                        Tổng {editedReqs.reduce((n, r) => n + r.required_count, 0)} vị trí-ca trên {editedReqs.length} dòng.
                      </span>
                      <button type="button" className="btn btn--secondary btn--sm" onClick={() => setReviewing(false)}>
                        Hủy
                      </button>
                      <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={handleSaveRequirements}>
                        <Save size={14} /> Xác nhận lưu định biên
                      </button>
                    </>
                  )}
                  <Link href={`/manager/drafts/${draft.id}`} className="btn btn--ghost btn--sm">
                    Mở bản nháp →
                  </Link>
                </div>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}

export default function ManagerSetupPage() {
  return (
    <Suspense fallback={<LoadingPanel rows={4} />}>
      <SetupContent />
    </Suspense>
  );
}

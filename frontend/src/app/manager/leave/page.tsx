"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowRight, Check, Sparkles, X } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Employee, LeaveRequest, Position } from "@/lib/types";
import { fmtDateTime, fmtRange, weekLabel } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel, Segmented } from "@/components/ui";

const DRAFT_STATUS_LABELS: Record<string, { text: string; tone: "neutral" | "accent" | "ok" | "warn" | "danger" }> = {
  none: { text: "Chưa có bản nháp", tone: "neutral" },
  draft: { text: "Chưa chạy tối ưu", tone: "neutral" },
  short: { text: "Còn thiếu người", tone: "danger" },
  pending_consent: { text: "Chờ đồng ý làm thêm", tone: "warn" },
  ready: { text: "Hợp lệ — sẵn sàng công bố", tone: "ok" },
  stale: { text: "Bản nháp đã cũ", tone: "danger" },
};

function LeaveContent() {
  const router = useRouter();
  const params = useSearchParams();
  const { toast } = useAuth();

  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "approved" | "rejected">("pending");
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [selectedId, setSelectedId] = useState<string>(params.get("id") || "");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [lv, em, ps] = await Promise.all([
        api.leaveRequests(statusFilter === "all" ? undefined : statusFilter),
        api.employees(),
        api.positions(),
      ]);
      setLeaves(lv.items);
      setEmployees(em.items);
      setPositions(ps.items);
      setSelectedId((prev) => {
        if (prev && lv.items.some((x) => x.id === prev)) return prev;
        return lv.items[0]?.id ?? "";
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const selected = leaves.find((l) => l.id === selectedId) ?? null;
  const empOf = (id: string) => employees.find((e) => e.id === id);
  const posName = (id: string) => positions.find((p) => p.id === id)?.name ?? id;

  const handleDecision = async (decision: "approve" | "reject") => {
    if (!selected) return;
    setBusy(true);
    try {
      await api.decideLeave(selected.id, decision);
      toast(decision === "approve" ? "Đã duyệt đơn nghỉ." : "Đã từ chối đơn nghỉ.", decision === "approve" ? "success" : "info");
      await load();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateReplacement = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const created: { id: string; revision: number }[] = [];
      for (const w of selected.affected_weeks) {
        if (w.draft_id && w.draft_status !== "stale") {
          const existing = await api.draft(w.draft_id);
          created.push({ id: existing.id, revision: existing.revision });
        } else {
          const d = await api.createDraft(w.week_start, selected.id);
          created.push({ id: d.id, revision: d.revision });
        }
      }
      if (created.length === 1) {
        toast("Đã tạo bản nháp thay thế. Chuyển sang màn hình tái lập lịch.", "success");
        router.push(`/manager/drafts/${created[0].id}`);
      } else if (created.length > 1) {
        await api.optimizeMultiDrafts(
          selected.id,
          created.map((x) => ({ id: x.id, expected_revision: x.revision })),
        );
        toast(`Đã tạo và tối ưu đồng thời ${created.length} bản nháp cho các tuần liên quan.`, "success");
        await load();
      }
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handlePublishAllWeeks = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const payload: { id: string; expected_revision: number }[] = [];
      for (const w of selected.affected_weeks) {
        if (!w.draft_id) throw new Error(`Tuần ${weekLabel(w.week_start)} chưa có bản nháp.`);
        const d = await api.draft(w.draft_id);
        payload.push({ id: d.id, expected_revision: d.revision });
      }
      const res = await api.publish(payload, selected.id);
      toast(`Đã duyệt nghỉ và công bố ${res.published_versions.length} tuần trong cùng giao dịch.`, "success");
      await load();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const allWeeksReady =
    !!selected &&
    selected.affected_weeks.length > 0 &&
    selected.affected_weeks.every((w) => w.draft_status === "ready");

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Phê duyệt & Tái lập lịch</div>
          <h1 className="page-title">Yêu cầu nghỉ</h1>
          <p className="page-sub">
            Đơn không xung đột lịch đã công bố có thể duyệt trực tiếp. Đơn trùng ca đã công bố yêu cầu tạo phương án thay thế hợp lệ trước khi duyệt.
          </p>
        </div>
        <div className="page-actions">
          <Segmented
            value={statusFilter}
            onChange={setStatusFilter}
            dark
            options={[
              { value: "pending", label: "Chờ duyệt" },
              { value: "approved", label: "Đã duyệt" },
              { value: "rejected", label: "Từ chối" },
              { value: "all", label: "Tất cả" },
            ]}
          />
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={5} />
      ) : leaves.length === 0 ? (
        <EmptyPanel
          title="Không có đơn nghỉ nào"
          description="Chưa có đơn nghỉ phù hợp với trạng thái đang lọc."
        />
      ) : (
        <div className="grid-split">
          {/* Danh sách đơn */}
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Danh sách đơn ({leaves.length})</h2>
            </div>
            {leaves.map((l) => {
              const emp = empOf(l.employee_id);
              const active = l.id === selected?.id;
              return (
                <div
                  key={l.id}
                  className="panel-row panel-row--interactive"
                  style={{ background: active ? "var(--accent-bg)" : undefined }}
                  onClick={() => setSelectedId(l.id)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong>{emp?.name ?? l.employee_id}</strong>
                      <span className="mono" style={{ fontSize: 12, color: "var(--text-3)" }}>
                        {emp?.code}
                      </span>
                      <Badge tone={l.status === "pending" ? "warn" : l.status === "approved" ? "ok" : "neutral"}>
                        {l.status === "pending" ? "Chờ duyệt" : l.status === "approved" ? "Đã duyệt" : "Từ chối"}
                      </Badge>
                    </div>
                    <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 3 }}>
                      {fmtRange(l.starts_at, l.ends_at)}
                    </div>
                    {l.affected.length > 0 && (
                      <div style={{ fontSize: 12, color: "var(--danger)", marginTop: 2, fontWeight: 550 }}>
                        Ảnh hưởng {l.affected.length} ca đã công bố ({l.affected_weeks.length} tuần)
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </section>

          {/* Chi tiết đơn */}
          {selected && (
            <section className="panel">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">{empOf(selected.employee_id)?.name}</h2>
                  <p className="panel-sub">
                    Gửi lúc {fmtDateTime(selected.created_at)}
                    {selected.decided_at ? ` · Xử lý lúc ${fmtDateTime(selected.decided_at)}` : ""}
                  </p>
                </div>
                <Badge tone={selected.status === "pending" ? "warn" : selected.status === "approved" ? "ok" : "neutral"}>
                  {selected.status === "pending" ? "Chờ duyệt" : selected.status === "approved" ? "Đã duyệt" : "Từ chối"}
                </Badge>
              </div>

              <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div className="panel" style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)", padding: 14 }}>
                  <div style={{ fontSize: 12, color: "var(--text-3)", fontWeight: 600 }}>Khoảng nghỉ</div>
                  <div className="tabular" style={{ fontWeight: 650, marginTop: 2 }}>
                    {fmtRange(selected.starts_at, selected.ends_at)}
                  </div>
                  <div style={{ fontSize: 13, color: "var(--text-2)", marginTop: 6 }}>
                    Lý do: {selected.reason || "Không ghi chú"}
                  </div>
                </div>

                {/* Ca đã công bố bị ảnh hưởng */}
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 650, color: "var(--text-3)", marginBottom: 8 }}>
                    Ca đã công bố bị ảnh hưởng ({selected.affected.length})
                  </div>
                  {selected.affected.length === 0 ? (
                    <div className="banner banner--ok">
                      Đơn nghỉ này không xung đột với ca nào đã công bố.
                    </div>
                  ) : (
                    <div className="panel" style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}>
                      {selected.affected.map((af) => (
                        <div key={af.assignment_id} className="panel-row" style={{ padding: "11px 14px" }}>
                          <div>
                            <div style={{ fontWeight: 600, fontSize: 13.5 }}>{posName(af.position_id)}</div>
                            <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)" }}>
                              {fmtRange(af.starts_at, af.ends_at)}
                            </div>
                          </div>
                          <Badge tone="neutral">Tuần {weekLabel(af.week_start)}</Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Các tuần liên quan (đặc biệt khi đơn ảnh hưởng nhiều tuần) */}
                {selected.affected_weeks.length > 0 && (
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 650, color: "var(--text-3)", marginBottom: 8 }}>
                      Trạng thái bản nháp theo từng tuần ({selected.affected_weeks.length} tuần)
                    </div>
                    <div className="panel" style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}>
                      {selected.affected_weeks.map((w) => {
                        const meta = DRAFT_STATUS_LABELS[w.draft_status] ?? DRAFT_STATUS_LABELS.none;
                        return (
                          <div key={w.week_start} className="panel-row" style={{ padding: "11px 14px" }}>
                            <div>
                              <div className="tabular" style={{ fontWeight: 600, fontSize: 13.5 }}>
                                Tuần {weekLabel(w.week_start)}
                              </div>
                              <div style={{ marginTop: 4 }}>
                                <Badge tone={meta.tone}>{meta.text}</Badge>
                              </div>
                            </div>
                            {w.draft_id && (
                              <Link href={`/manager/drafts/${w.draft_id}`} className="btn btn--secondary btn--sm">
                                Mở bản nháp <ArrowRight size={14} />
                              </Link>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Hành động */}
                {selected.status === "pending" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 6, borderTop: "1px solid var(--hairline)" }}>
                    {selected.affected.length === 0 ? (
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => handleDecision("approve")}>
                          <Check size={15} /> Duyệt trực tiếp
                        </button>
                        <button type="button" className="btn btn--danger" disabled={busy} onClick={() => handleDecision("reject")}>
                          <X size={15} /> Từ chối
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="banner banner--warn">
                          <div style={{ display: "flex", gap: 8 }}>
                            <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                            <span>
                              {selected.affected_weeks.length > 1
                                ? "Đơn ảnh hưởng nhiều tuần. Công bố sẽ xử lý đồng thời tất cả tuần liên quan trong cùng giao dịch."
                                : "Đơn trùng ca đã công bố. Cần tạo phương án thay thế hợp lệ trước khi duyệt."}
                            </span>
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          <button type="button" className="btn btn--primary" disabled={busy} onClick={handleCreateReplacement}>
                            <Sparkles size={15} />
                            {selected.affected_weeks.length > 1
                              ? "Tạo & tối ưu phương án cho các tuần"
                              : selected.affected_weeks[0]?.draft_id && selected.affected_weeks[0]?.draft_status !== "stale"
                                ? "Mở phương án thay thế"
                                : "Tạo phương án thay thế"}
                          </button>
                          {allWeeksReady && (
                            <button type="button" className="btn btn--dark" disabled={busy} onClick={handlePublishAllWeeks}>
                              <Check size={15} /> Duyệt nghỉ và công bố
                            </button>
                          )}
                          <button type="button" className="btn btn--danger" disabled={busy} onClick={() => handleDecision("reject")}>
                            <X size={15} /> Từ chối đơn
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      )}
    </>
  );
}

export default function ManagerLeavePage() {
  return (
    <Suspense fallback={<LoadingPanel rows={4} />}>
      <LeaveContent />
    </Suspense>
  );
}

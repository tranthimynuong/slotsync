"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import type { Employee, LeaveRequest, Position, Team } from "@/lib/types";
import { fmtDateTime, fmtHourRange, fmtRange, weekLabel, weekStartOf, ymdOf } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

const PAGE_SIZE = 10;

const DRAFT_STATUS_LABELS: Record<string, { text: string; tone: "neutral" | "accent" | "ok" | "warn" | "danger" }> = {
  none: { text: "Chưa có bản nháp", tone: "neutral" },
  draft: { text: "Chưa chạy tối ưu", tone: "neutral" },
  short: { text: "Còn thiếu người", tone: "danger" },
  pending_consent: { text: "Chờ đồng ý làm thêm", tone: "warn" },
  ready: { text: "Hợp lệ — sẵn sàng công bố", tone: "ok" },
  stale: { text: "Bản nháp đã cũ", tone: "danger" },
};

function isoWwOf(isoTs: string): string {
  const ymd = ymdOf(isoTs);
  const d = new Date(`${ymd}T00:00:00Z`);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const ww = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `WW${String(Math.min(52, Math.max(1, ww))).padStart(2, "0")}`;
}

function fmtShortDay(isoTs: string): string {
  const ymd = ymdOf(isoTs);
  return `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;
}

function statusMeta(status: LeaveRequest["status"]) {
  if (status === "approved") return { label: "Đã duyệt", tone: "ok" as const };
  if (status === "rejected") return { label: "Từ chối", tone: "danger" as const };
  if (status === "cancelled") return { label: "Đã hủy", tone: "neutral" as const };
  return { label: "Chờ duyệt", tone: "warn" as const };
}

export function LeaveRequestsTab() {
  const router = useRouter();
  const params = useSearchParams();
  const urlLeaveId = params.get("id") || "";
  const { user, toast } = useAuth();
  const canDecideLeave = hasPermission(user, "leave.decide");
  const canDraft = hasPermission(user, "schedule.draft");

  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "approved" | "rejected">(() =>
    urlLeaveId ? "all" : "pending",
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [wwFilter, setWwFilter] = useState("");
  const [posFilter, setPosFilter] = useState("");
  const [teamFilter, setTeamFilter] = useState("");
  const [impactFilter, setImpactFilter] = useState<"" | "affected" | "clean">("");
  const [page, setPage] = useState(1);

  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [selectedId, setSelectedId] = useState<string>(urlLeaveId);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reqSeqRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (urlLeaveId) {
      setStatusFilter("all");
      setSelectedId(urlLeaveId);
    }
  }, [urlLeaveId]);

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [lv, em, ps, tm] = await Promise.all([
        api.leaveRequests(statusFilter === "all" ? undefined : statusFilter),
        api.employees(),
        api.positions(),
        api.teams(),
      ]);
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      setLeaves(lv.items);
      setEmployees(em.items);
      setPositions(ps.items);
      setTeams([...tm.items].sort((a, b) => a.code.localeCompare(b.code)));
      setSelectedId((prev) => {
        if (prev && lv.items.some((x) => x.id === prev)) return prev;
        return lv.items[0]?.id ?? "";
      });
    } catch (e) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      setError((e as Error).message);
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
    return () => {
      reqSeqRef.current += 1;
    };
  }, [load]);

  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const posName = (id: string) => positions.find((p) => p.id === id)?.name ?? id;

  const wwOptions = useMemo(() => {
    const set = new Set(leaves.map((l) => isoWwOf(l.starts_at)));
    return [...set].sort();
  }, [leaves]);

  const filteredLeaves = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return leaves.filter((l) => {
      const emp = empMap.get(l.employee_id);
      if (q) {
        const name = (emp?.name ?? "").toLowerCase();
        const code = (emp?.code ?? "").toLowerCase();
        if (!name.includes(q) && !code.includes(q)) return false;
      }
      if (wwFilter && isoWwOf(l.starts_at) !== wwFilter) return false;
      if (posFilter) {
        const hasPos =
          emp?.qualifications.some((q) => q.position_id === posFilter) ||
          l.affected.some((af) => af.position_id === posFilter);
        if (!hasPos) return false;
      }
      if (teamFilter && emp?.team_id !== teamFilter) return false;
      if (impactFilter === "affected" && l.affected.length === 0) return false;
      if (impactFilter === "clean" && l.affected.length > 0) return false;
      return true;
    });
  }, [leaves, empMap, searchQuery, wwFilter, posFilter, teamFilter, impactFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredLeaves.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedLeaves = useMemo(
    () => filteredLeaves.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredLeaves, safePage],
  );

  useEffect(() => {
    setPage(1);
  }, [statusFilter, searchQuery, wwFilter, posFilter, teamFilter, impactFilter]);

  useEffect(() => {
    if (filteredLeaves.length === 0) {
      setSelectedId("");
    } else if (!filteredLeaves.some((l) => l.id === selectedId)) {
      setSelectedId(filteredLeaves[0].id);
    }
  }, [filteredLeaves, selectedId]);

  const selected = filteredLeaves.find((l) => l.id === selectedId) ?? null;
  const selectedEmp = selected ? empMap.get(selected.employee_id) : undefined;

  const handleDecision = async (decision: "approve" | "reject") => {
    if (!selected || busy) return;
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
    if (!selected || busy) return;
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
    if (!selected || busy) return;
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

  const startIdx = filteredLeaves.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1;
  const endIdx = Math.min(safePage * PAGE_SIZE, filteredLeaves.length);

  return (
    <>
      <div className="lv-toolbar">
        <strong className="lv-count tabular">
          {filteredLeaves.length}{" "}
          {statusFilter === "pending"
            ? "đơn chờ duyệt"
            : statusFilter === "approved"
              ? "đơn đã duyệt"
              : statusFilter === "rejected"
                ? "đơn đã từ chối"
                : "đơn nghỉ"}
        </strong>

        <div className="lv-filters">
          <div className="lv-search">
            <Search size={14} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--text-4)", pointerEvents: "none" }} />
            <input
              type="text"
              className="input"
              style={{ minHeight: 34, height: 34, paddingLeft: 30, fontSize: 12.5 }}
              placeholder="Tìm nhân viên…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Tìm nhân viên"
            />
          </div>

          <select className="select lv-select" value={wwFilter} onChange={(e) => setWwFilter(e.target.value)} aria-label="Lọc theo tuần">
            <option value="">Tất cả tuần (WW)</option>
            {wwOptions.map((ww) => (
              <option key={ww} value={ww}>{ww}</option>
            ))}
          </select>

          <select className="select lv-select" value={posFilter} onChange={(e) => setPosFilter(e.target.value)} aria-label="Lọc theo vị trí">
            <option value="">Tất cả vị trí</option>
            {positions.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>

          <select className="select lv-select" value={teamFilter} onChange={(e) => setTeamFilter(e.target.value)} aria-label="Lọc theo tổ">
            <option value="">Tất cả tổ</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>

          <select
            className="select lv-select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "all" | "pending" | "approved" | "rejected")}
            aria-label="Lọc theo trạng thái"
          >
            <option value="pending">Chờ duyệt</option>
            <option value="approved">Đã duyệt</option>
            <option value="rejected">Từ chối</option>
            <option value="all">Tất cả trạng thái</option>
          </select>

          <select
            className="select lv-select"
            value={impactFilter}
            onChange={(e) => setImpactFilter(e.target.value as "" | "affected" | "clean")}
            aria-label="Lọc theo ảnh hưởng ca"
          >
            <option value="">Ảnh hưởng ca</option>
            <option value="affected">Có ca bị ảnh hưởng</option>
            <option value="clean">Không xung đột (0 ca)</option>
          </select>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={5} />
      ) : filteredLeaves.length === 0 ? (
        <EmptyPanel
          title="Không có đơn nghỉ nào phù hợp"
          description="Thử thay đổi bộ lọc trạng thái, tuần hoặc tổ để xem các đơn khác."
        />
      ) : (
        <div className="lv-layout">
          <section className="panel" aria-label="Danh sách đơn nghỉ">
            <div className="table-wrap">
              <table className="table tabular lv-table">
                <thead>
                  <tr>
                    <th>Nhân viên</th>
                    <th>Mã NV</th>
                    <th>Work Week</th>
                    <th>Ngày nghỉ</th>
                    <th>Giờ nghỉ</th>
                    <th>Ảnh hưởng ca</th>
                    <th>Trạng thái</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedLeaves.map((item) => {
                    const emp = empMap.get(item.employee_id);
                    const isSelected = item.id === selected?.id;
                    const st = statusMeta(item.status);
                    const impacted = item.affected.length;
                    return (
                      <tr
                        key={item.id}
                        onClick={() => setSelectedId(item.id)}
                        className={isSelected ? "lv-row-active" : "lv-row"}
                      >
                        <td>
                          <strong style={{ color: isSelected ? "var(--primary)" : "var(--text)" }}>
                            {isSelected ? "› " : ""}
                            {emp?.name ?? "Nhân viên"}
                          </strong>
                        </td>
                        <td className="mono" style={{ color: "var(--text-2)" }}>{emp?.code ?? "—"}</td>
                        <td style={{ fontWeight: 600 }}>{isoWwOf(item.starts_at)}</td>
                        <td>{fmtShortDay(item.starts_at)}</td>
                        <td style={{ color: "var(--text-2)" }}>{fmtHourRange(item.starts_at, item.ends_at)}</td>
                        <td>
                          <strong style={{ color: impacted > 0 ? "var(--heat)" : "var(--ok)" }}>
                            {impacted} ca
                          </strong>
                        </td>
                        <td>
                          <Badge tone={st.tone}>{st.label}</Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="lv-pagination">
              <span className="tabular" style={{ fontSize: 12, color: "var(--text-3)" }}>
                {startIdx}–{endIdx} / {filteredLeaves.length} đơn
              </span>
              <div className="lv-page-btns">
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  aria-label="Trang trước"
                >
                  <ChevronLeft size={14} />
                </button>
                {Array.from({ length: totalPages }, (_, i) => i + 1)
                  .slice(Math.max(0, safePage - 3), Math.min(totalPages, safePage + 2))
                  .map((pNum) => (
                    <button
                      key={pNum}
                      type="button"
                      className={`btn btn--sm tabular ${pNum === safePage ? "btn--primary" : "btn--secondary"}`}
                      onClick={() => setPage(pNum)}
                    >
                      {pNum}
                    </button>
                  ))}
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  aria-label="Trang sau"
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
          </section>

          {selected && (
            <aside className="panel lv-inspector" aria-label="Chi tiết yêu cầu nghỉ">
              <div className="panel-head">
                <h2 className="panel-title">Chi tiết yêu cầu</h2>
                <Badge tone={statusMeta(selected.status).tone}>{statusMeta(selected.status).label}</Badge>
              </div>
              <div className="panel-body">
                <div>
                  <div style={{ fontSize: 17, fontWeight: 700, color: "var(--text)" }}>
                    {selectedEmp?.name ?? "Nhân viên"}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 2 }}>
                    <span className="mono">{selectedEmp?.code ?? selected.employee_id.slice(0, 8)}</span>
                    {" · "}
                    {teams.find((t) => t.id === selectedEmp?.team_id)?.name ?? "Chưa rõ tổ"}
                    {selectedEmp?.qualifications?.[0] ? ` · ${posName(selectedEmp.qualifications[0].position_id)}` : ""}
                  </div>
                </div>

                <dl className="lv-meta">
                  <div>
                    <dt>Khoảng nghỉ</dt>
                    <dd className="tabular">{fmtRange(selected.starts_at, selected.ends_at)}</dd>
                  </div>
                  <div>
                    <dt>Lý do</dt>
                    <dd>{selected.reason || "Không có ghi chú lý do."}</dd>
                  </div>
                  <div>
                    <dt>Gửi lúc</dt>
                    <dd className="tabular">{fmtDateTime(selected.created_at)}</dd>
                  </div>
                </dl>

                {selected.affected.length === 0 ? (
                  <div className="lv-conflict lv-conflict--ok">
                    <CheckCircle2 size={18} style={{ color: "var(--ok)", flexShrink: 0 }} />
                    <div>
                      <strong>Không xung đột ca đã công bố</strong>
                      <div style={{ fontSize: 12, color: "var(--text-2)" }}>0 ca bị ảnh hưởng</div>
                    </div>
                  </div>
                ) : (
                  <div className="lv-conflict lv-conflict--warn">
                    <AlertTriangle size={18} style={{ color: "var(--heat)", flexShrink: 0 }} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <strong>Ảnh hưởng {selected.affected.length} ca đã công bố</strong>
                      <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
                        {selected.affected.map((af, idx) => (
                          <div key={`${af.shift_id}-${idx}`} style={{ fontSize: 12, color: "var(--text-body)" }}>
                            • {posName(af.position_id)} · <span className="tabular">{fmtRange(af.starts_at, af.ends_at)}</span>
                          </div>
                        ))}
                      </div>
                      {selected.affected_weeks.length > 0 && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8, paddingTop: 8, borderTop: "1px dashed rgba(180,83,9,0.25)" }}>
                          {selected.affected_weeks.map((w) => {
                            const st = DRAFT_STATUS_LABELS[w.draft_status] ?? DRAFT_STATUS_LABELS.none;
                            return (
                              <div key={w.week_start} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, fontSize: 12 }}>
                                <span className="tabular">{weekLabel(w.week_start)}</span>
                                <Badge tone={st.tone}>{st.text}</Badge>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {selected.status === "pending" && canDecideLeave && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 14 }}>
                    {selected.affected.length === 0 ? (
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => handleDecision("approve")}>
                          <Check size={15} /> Duyệt
                        </button>
                        <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => handleDecision("reject")}>
                          <X size={15} /> Từ chối
                        </button>
                      </div>
                    ) : (
                      <>
                        {canDraft && (
                          <button type="button" className="btn btn--primary" disabled={busy} onClick={handleCreateReplacement}>
                            <Sparkles size={15} /> Tạo bản nháp thay thế
                          </button>
                        )}
                        {allWeeksReady && (
                          <button type="button" className="btn btn--primary" disabled={busy} onClick={handlePublishAllWeeks}>
                            <Check size={15} /> Duyệt &amp; Công bố tất cả tuần
                          </button>
                        )}
                        <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => handleDecision("reject")}>
                          <X size={15} /> Từ chối đơn
                        </button>
                      </>
                    )}
                  </div>
                )}

                <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--hairline)" }}>
                  <Link
                    href={`/manager/scheduling?view=week&week=${weekStartOf(new Date(selected.starts_at))}`}
                    style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 600, color: "var(--primary)" }}
                  >
                    <Calendar size={14} /> Kiểm tra lịch tuần này <ChevronRight size={14} />
                  </Link>
                </div>
              </div>
            </aside>
          )}
        </div>
      )}

      <style jsx>{`
        .lv-toolbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 10px;
          margin-bottom: 14px;
        }
        .lv-count {
          font-size: 14px;
          color: var(--text);
          white-space: nowrap;
        }
        .lv-filters {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 8px;
        }
        .lv-search {
          position: relative;
          width: 180px;
        }
        .lv-select {
          width: auto;
          min-height: 34px;
          height: 34px;
          font-size: 12.5px;
          padding: 4px 28px 4px 10px;
        }
        .lv-layout {
          display: grid;
          grid-template-columns: minmax(0, 1.6fr) minmax(300px, 0.9fr);
          gap: 16px;
          align-items: start;
        }
        .lv-table th {
          background: var(--surface-muted);
          color: var(--text-2);
          font-size: 12px;
        }
        .lv-row {
          cursor: pointer;
        }
        .lv-row:hover {
          background: var(--hover);
        }
        .lv-row-active {
          cursor: pointer;
          background: var(--primary-tint);
        }
        .lv-pagination {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 10px 14px;
          border-top: 1px solid var(--hairline);
        }
        .lv-page-btns {
          display: inline-flex;
          align-items: center;
          gap: 4px;
        }
        .lv-inspector {
          position: sticky;
          top: 72px;
        }
        .lv-meta {
          display: flex;
          flex-direction: column;
          gap: 10px;
          margin: 14px 0;
          padding: 12px 0;
          border-top: 1px solid var(--hairline);
          border-bottom: 1px solid var(--hairline);
        }
        .lv-meta div {
          display: grid;
          grid-template-columns: 92px minmax(0, 1fr);
          gap: 8px;
          font-size: 13px;
        }
        .lv-meta dt {
          color: var(--text-3);
        }
        .lv-meta dd {
          color: var(--text);
          font-weight: 500;
        }
        .lv-conflict {
          display: flex;
          align-items: flex-start;
          gap: 10px;
          padding: 12px;
          border-radius: var(--r-chip);
          font-size: 13px;
        }
        .lv-conflict--ok {
          background: var(--ok-bg);
          border: 1px solid rgba(21, 128, 61, 0.22);
          color: var(--ok);
        }
        .lv-conflict--warn {
          background: var(--heat-bg);
          border: 1px solid rgba(180, 83, 9, 0.25);
          color: var(--heat);
        }
        @media (max-width: 1024px) {
          .lv-layout {
            grid-template-columns: minmax(0, 1fr);
          }
          .lv-inspector {
            position: static;
          }
        }
      `}</style>
    </>
  );
}

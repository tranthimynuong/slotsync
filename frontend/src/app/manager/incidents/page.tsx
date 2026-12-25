"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Plus, RefreshCw } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Employee, Shift } from "@/lib/types";
import { fmtDateTime, fmtRange, fromLocalInput, toLocalInput, weekStartOf } from "@/lib/time";
import { Badge, ErrorPanel, LoadingPanel, Segmented } from "@/components/ui";

interface IncidentRow {
  id: string;
  shift_id: string;
  employee_id: string;
  leave_request_id: string | null;
  reported_by: string;
  unavailable_from: string;
  status: "OPEN" | "RESOLVED";
  resolution_note: string | null;
  resolved_at: string | null;
  created_at: string;
}

export default function ManagerIncidentsPage() {
  const { toast } = useAuth();
  const [filter, setFilter] = useState<"ALL" | "OPEN" | "RESOLVED">("OPEN");
  const [incidents, setIncidents] = useState<IncidentRow[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  // Create form
  const [shiftId, setShiftId] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [unavailableFrom, setUnavailableFrom] = useState(() => toLocalInput(new Date().toISOString()));
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Resolve inline state
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolveNote, setResolveNote] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [incRows, emps, sh] = await Promise.all([
        api.incidents(filter === "ALL" ? undefined : filter),
        api.employees(),
        api.shifts("2027-01-04").catch(() => api.shifts(weekStartOf(new Date()))),
      ]);
      setIncidents(incRows);
      setEmployees(emps.items);
      setShifts(sh.items);
      if (!shiftId && sh.items[0]) setShiftId(sh.items[0].id);
      if (!employeeId && emps.items[0]) setEmployeeId(emps.items[0].id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [filter, shiftId, employeeId]);

  useEffect(() => {
    load();
  }, [load]);

  const empName = (id: string) => {
    const e = employees.find((x) => x.id === id);
    return e ? `${e.code} · ${e.name}` : id.slice(0, 8);
  };

  const shiftLabel = (id: string) => {
    const s = shifts.find((x) => x.id === id);
    return s ? `${s.code} (${fmtRange(s.starts_at, s.ends_at)})` : id.slice(0, 8);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      await api.createIncident({
        shift_id: shiftId,
        employee_id: employeeId,
        unavailable_from: fromLocalInput(unavailableFrom),
        resolution_note: note || undefined,
      });
      toast("Đã ghi nhận sự cố trong ca (BR09).", "warning");
      setShowCreate(false);
      setNote("");
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolve = async (id: string) => {
    if (!resolveNote.trim()) {
      toast("Vui lòng nhập ghi chú phương án xử lý sự cố.", "warning");
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    try {
      await api.resolveIncident(id, resolveNote.trim());
      toast("Đã đóng sự cố (RESOLVED).", "success");
      setResolvingId(null);
      setResolveNote("");
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Vận hành thời gian thực · BR09</div>
          <h1 className="page-title">Sự cố trong ca làm việc</h1>
          <p className="page-sub">
            Ghi nhận nhân sự nghỉ giữa ca hoặc mất khả dụng khi ca đã bắt đầu (không sửa hồi tố lịch sử phân công).
          </p>
        </div>
        <div className="page-actions">
          <Segmented
            value={filter}
            onChange={setFilter}
            dark
            options={[
              { value: "OPEN", label: "Đang mở" },
              { value: "RESOLVED", label: "Đã xử lý" },
              { value: "ALL", label: "Tất cả" },
            ]}
          />
          <button type="button" className="btn btn--secondary" onClick={load} disabled={loading}>
            <RefreshCw size={14} /> Làm mới
          </button>
          <button type="button" className="btn btn--primary" onClick={() => setShowCreate((v) => !v)}>
            <Plus size={15} /> {showCreate ? "Đóng form" : "Ghi nhận sự cố"}
          </button>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {showCreate && (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Ghi nhận sự cố mới (BR09)</h2>
              <p className="panel-sub">Lịch sử phân công của ca đang chạy được giữ nguyên bất biến; sự cố theo dõi điều phối thực tế.</p>
            </div>
          </div>
          <form
            onSubmit={handleCreate}
            className="panel-body"
            style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, alignItems: "end" }}
          >
            <label className="field">
              <span className="field__label">Ca đang chạy</span>
              <select className="input" value={shiftId} onChange={(e) => setShiftId(e.target.value)} required>
                {shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} ({fmtRange(s.starts_at, s.ends_at)})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field__label">Nhân sự phát sinh sự cố</span>
              <select className="input" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} required>
                {employees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.code} · {e.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field__label">Thời điểm mất khả dụng</span>
              <input
                type="datetime-local"
                className="input tabular"
                value={unavailableFrom}
                onChange={(e) => setUnavailableFrom(e.target.value)}
                required
              />
            </label>
            <label className="field">
              <span className="field__label">Ghi chú ban đầu</span>
              <input
                type="text"
                className="input"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="VD: Xin về sớm do lý do sức khỏe"
              />
            </label>
            <button type="submit" className="btn btn--primary" disabled={submitting}>
              {submitting ? "Đang lưu..." : "Lưu sự cố"}
            </button>
          </form>
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <AlertTriangle size={16} /> Danh sách sự cố ({incidents.length})
          </h2>
        </div>
        {loading ? (
          <LoadingPanel rows={4} />
        ) : incidents.length === 0 ? (
          <div className="panel-body" style={{ textAlign: "center", padding: "36px 20px", color: "var(--text-2)" }}>
            Không có sự cố nào phù hợp bộ lọc hiện tại.
          </div>
        ) : (
          <div>
            {incidents.map((inc) => (
              <div key={inc.id} className="panel-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong>{empName(inc.employee_id)}</strong>
                      <Badge tone={inc.status === "OPEN" ? "danger" : "ok"}>
                        {inc.status === "OPEN" ? "Đang mở (OPEN)" : "Đã xử lý (RESOLVED)"}
                      </Badge>
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 4 }}>
                      Ca: <span className="mono">{shiftLabel(inc.shift_id)}</span> · Mất khả dụng từ{" "}
                      <span className="tabular">{fmtDateTime(inc.unavailable_from)}</span>
                    </div>
                    {inc.resolution_note && (
                      <div style={{ fontSize: 12.5, color: "var(--text)", marginTop: 4 }}>
                        Ghi chú xử lý: {inc.resolution_note}
                      </div>
                    )}
                  </div>
                  {inc.status === "OPEN" && (
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={() => {
                        setResolvingId(resolvingId === inc.id ? null : inc.id);
                        setResolveNote(inc.resolution_note || "");
                      }}
                    >
                      <CheckCircle2 size={14} /> Cập nhật & Đóng sự cố
                    </button>
                  )}
                </div>

                {resolvingId === inc.id && (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", paddingTop: 6, borderTop: "1px solid var(--hairline)" }}>
                    <input
                      type="text"
                      className="input"
                      style={{ flex: 1, minWidth: 240 }}
                      value={resolveNote}
                      onChange={(e) => setResolveNote(e.target.value)}
                      placeholder="Nhập phương án điều phối ngoại tuyến đã xử lý..."
                    />
                    <button type="button" className="btn btn--primary btn--sm" disabled={submitting} onClick={() => handleResolve(inc.id)}>
                      Xác nhận RESOLVED
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

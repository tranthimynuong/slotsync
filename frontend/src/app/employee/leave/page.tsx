"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Send } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { LeaveRequest } from "@/lib/types";
import { addDays, fmtDateTime, fmtRange, fromLocalInput, toLocalInput, vnIso, weekStartOf } from "@/lib/time";
import { Badge, ErrorPanel, LoadingPanel } from "@/components/ui";

export default function EmployeeLeavePage() {
  const { toast } = useAuth();
  const nextWed = addDays(addDays(weekStartOf(new Date()), 7), 2);
  const [startsAt, setStartsAt] = useState(() => toLocalInput(vnIso(nextWed, "19:00")));
  const [endsAt, setEndsAt] = useState(() => toLocalInput(vnIso(addDays(nextWed, 1), "07:00")));
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [items, setItems] = useState<LeaveRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.myLeaves();
      setItems(res.items);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      await api.createMyLeave({
        starts_at: fromLocalInput(startsAt),
        ends_at: fromLocalInput(endsAt),
        reason,
      });
      setReason("");
      toast("Đã gửi yêu cầu nghỉ. Quản lý sẽ xem xét và phản hồi.", "success");
      await load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Nghỉ phép & Nghỉ đột xuất</div>
          <h1 className="page-title">Yêu cầu nghỉ của tôi</h1>
          <p className="page-sub">
            Gửi khoảng ngày giờ nghỉ. Nếu đơn trùng ca đã công bố, quản lý sẽ lập phương án thay thế rồi duyệt cùng lúc công bố lịch mới.
          </p>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      <div className="grid-split">
        {/* Danh sách đơn */}
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Đơn nghỉ đã gửi ({items.length})</h2>
          </div>
          {loading ? (
            <div className="panel-body"><LoadingPanel rows={3} /></div>
          ) : items.length === 0 ? (
            <div className="panel-body" style={{ padding: "32px 22px", color: "var(--text-2)", textAlign: "center" }}>
              Bạn chưa gửi yêu cầu nghỉ nào.
            </div>
          ) : (
            items.map((l) => (
              <div key={l.id} className="panel-row">
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong className="tabular">{fmtRange(l.starts_at, l.ends_at)}</strong>
                    <Badge tone={l.status === "pending" ? "warn" : l.status === "approved" ? "ok" : "danger"}>
                      {l.status === "pending" ? "Chờ duyệt" : l.status === "approved" ? "Đã duyệt" : "Từ chối"}
                    </Badge>
                  </div>
                  <div style={{ fontSize: 13, color: "var(--text-2)", marginTop: 3 }}>
                    {l.reason || "Không có ghi chú"} · Gửi lúc {fmtDateTime(l.created_at)}
                  </div>
                </div>
              </div>
            ))
          )}
        </section>

        {/* Form gửi đơn */}
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Gửi đơn nghỉ mới</h2>
              <p className="panel-sub">Giờ kết thúc phải sau giờ bắt đầu.</p>
            </div>
          </div>
          <form onSubmit={handleSubmit} className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {formError && <div className="banner banner--danger" role="alert">{formError}</div>}
            <label className="field">
              <span className="field__label">Ngày giờ bắt đầu</span>
              <input
                type="datetime-local"
                className="input tabular"
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
                required
              />
            </label>
            <label className="field">
              <span className="field__label">Ngày giờ kết thúc</span>
              <input
                type="datetime-local"
                className="input tabular"
                value={endsAt}
                onChange={(e) => setEndsAt(e.target.value)}
                required
              />
            </label>
            <label className="field">
              <span className="field__label">Lý do</span>
              <textarea
                className="textarea"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="VD: Việc gia đình đột xuất"
              />
            </label>
            <button type="submit" className="btn btn--primary" disabled={submitting}>
              <Send size={15} /> {submitting ? "Đang gửi..." : "Gửi yêu cầu nghỉ"}
            </button>
          </form>
        </section>
      </div>
    </>
  );
}

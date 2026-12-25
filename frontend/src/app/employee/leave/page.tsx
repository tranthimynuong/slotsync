"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Send, XCircle } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { LeaveRequest } from "@/lib/types";
import { addDays, fmtDateTime, fmtRange, fromLocalInput, toLocalInput, vnIso, weekStartOf } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

export default function EmployeeLeavePage() {
  const { toast } = useAuth();
  const nextWed = addDays(addDays(weekStartOf(new Date()), 7), 2);
  const [startsAt, setStartsAt] = useState(() => toLocalInput(vnIso(nextWed, "06:00")));
  const [endsAt, setEndsAt] = useState(() => toLocalInput(vnIso(nextWed, "14:00")));
  const [leaveType, setLeaveType] = useState<"PLANNED" | "EMERGENCY">("PLANNED");
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [items, setItems] = useState<LeaveRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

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

  const selectShiftRange = (startTime: string, endTime: string) => {
    const date = startsAt.slice(0, 10);
    if (!date) return;
    const endDate = endTime < startTime ? addDays(date, 1) : date;
    setStartsAt(toLocalInput(vnIso(date, startTime)));
    setEndsAt(toLocalInput(vnIso(endDate, endTime)));
  };

  const isInvalidRange = Boolean(startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt));
  const activeQuickRange = `${startsAt.slice(11, 16)}-${endsAt.slice(11, 16)}`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (isInvalidRange) {
      setFormError("Thời điểm kết thúc phải sau thời điểm bắt đầu.");
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    try {
      await api.createMyLeave({
        starts_at: fromLocalInput(startsAt),
        ends_at: fromLocalInput(endsAt),
        reason,
        leave_type: leaveType,
      });
      setReason("");
      toast(
        leaveType === "EMERGENCY"
          ? "Đã ghi nhận nghỉ khẩn cấp (BR10). Ca đang chạy sẽ chuyển sang Sự cố và Quản lý được cảnh báo ngay."
          : "Đã gửi yêu cầu nghỉ theo kế hoạch. Quản lý sẽ xem xét và phản hồi.",
        leaveType === "EMERGENCY" ? "warning" : "success",
      );
      await load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (leaveId: string) => {
    if (cancellingId) return;
    setCancellingId(leaveId);
    try {
      await api.cancelLeave(leaveId);
      toast("Đã hủy đơn nghỉ phép.", "info");
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Nghỉ phép & Nghỉ đột xuất</div>
          <h1 className="page-title">Yêu cầu nghỉ của tôi</h1>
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
            <div className="panel-body">
              <EmptyPanel
                title="Chưa có đơn nghỉ nào"
                description="Bạn chưa gửi yêu cầu nghỉ phép nào. Sử dụng biểu mẫu bên cạnh để đăng ký nghỉ theo kế hoạch hoặc báo nghỉ khẩn cấp."
              />
            </div>
          ) : (
            items.map((l) => {
              const canCancel =
                l.status === "pending" || (l.status === "approved" && Date.parse(l.starts_at) > Date.now());
              const tone =
                l.status === "pending"
                  ? "warn"
                  : l.status === "approved"
                    ? "ok"
                    : l.status === "cancelled"
                      ? "neutral"
                      : "danger";
              const label =
                l.status === "pending"
                  ? "Chờ duyệt"
                  : l.status === "approved"
                    ? "Đã duyệt"
                    : l.status === "cancelled"
                      ? "Đã hủy"
                      : "Từ chối";
              return (
                <div key={l.id} className="panel-row">
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong className="tabular">{fmtRange(l.starts_at, l.ends_at)}</strong>
                      <Badge tone={tone}>{label}</Badge>
                    </div>
                    <div style={{ fontSize: 13, color: "var(--text-2)", marginTop: 3 }}>
                      {l.reason || "Không có ghi chú"} · Gửi lúc {fmtDateTime(l.created_at)}
                    </div>
                  </div>
                  {canCancel && (
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      disabled={Boolean(cancellingId)}
                      onClick={() => handleCancel(l.id)}
                    >
                      <XCircle size={14} /> {cancellingId === l.id ? "Đang hủy..." : "Hủy đơn"}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </section>

        {/* Form gửi đơn */}
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Gửi đơn nghỉ mới</h2>
            </div>
          </div>
          <form onSubmit={handleSubmit} className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {formError && <div className="banner banner--danger" role="alert">{formError}</div>}
            <div className="field">
              <span className="field__label">Loại nghỉ phép (BR10)</span>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <button
                  type="button"
                  className={`btn btn--sm ${leaveType === "PLANNED" ? "btn--dark" : "btn--secondary"}`}
                  onClick={() => setLeaveType("PLANNED")}
                >
                  Nghỉ theo kế hoạch
                </button>
                <button
                  type="button"
                  className={`btn btn--sm ${leaveType === "EMERGENCY" ? "btn--danger" : "btn--secondary"}`}
                  onClick={() => setLeaveType("EMERGENCY")}
                >
                  Nghỉ khẩn cấp
                </button>
              </div>
              {leaveType === "EMERGENCY" && (
                <div className="banner banner--warn" style={{ marginTop: 8, fontSize: 12 }}>
                  Nghỉ khẩn cấp ghi nhận mất khả dụng ngay lập tức. Nếu ca đã bắt đầu, hệ thống tự tạo bản ghi Sự cố (BR09).
                </div>
              )}
            </div>
            <div className="field" role="group" aria-label="Chọn nhanh khoảng giờ theo ca">
              <span className="field__label">Chọn nhanh theo ca</span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {[
                  { label: "Ca sáng (06:00–14:00)", start: "06:00", end: "14:00" },
                  { label: "Ca chiều (14:00–22:00)", start: "14:00", end: "22:00" },
                  { label: "Ca đêm (22:00–06:00)", start: "22:00", end: "06:00" },
                  { label: "Cả ngày (06:00–22:00)", start: "06:00", end: "22:00" },
                ].map((range) => {
                  const isActiveRange = activeQuickRange === `${range.start}-${range.end}`;
                  return (
                    <button
                      key={range.label}
                      type="button"
                      className={`btn btn--sm ${isActiveRange ? "btn--primary-soft" : "btn--secondary"}`}
                      aria-pressed={isActiveRange}
                      disabled={!startsAt}
                      onClick={() => selectShiftRange(range.start, range.end)}
                    >
                      {range.label}
                    </button>
                  );
                })}
              </div>
            </div>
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
                aria-invalid={isInvalidRange}
                required
              />
              {isInvalidRange && (
                <span className="field__error">Thời điểm kết thúc phải sau thời điểm bắt đầu.</span>
              )}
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

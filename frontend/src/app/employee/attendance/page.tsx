"use client";

import React, { useCallback, useEffect, useState } from "react";
import { RefreshCw, Send } from "lucide-react";
import {
  api,
  type AttendanceAdjustment,
  type AttendanceEntry,
  type TimesheetLine,
  type TimesheetPeriod,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { fmtDateTime, fmtMinutes } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

export default function EmployeeAttendancePage() {
  const { toast } = useAuth();
  const [periods, setPeriods] = useState<TimesheetPeriod[]>([]);
  const [selectedPeriod, setSelectedPeriod] = useState("");
  const [entries, setEntries] = useState<AttendanceEntry[]>([]);
  const [lines, setLines] = useState<TimesheetLine[]>([]);
  const [adjustments, setAdjustments] = useState<AttendanceAdjustment[]>([]);
  const [workDate, setWorkDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ps, adjs] = await Promise.all([api.listTimesheetPeriods(), api.listAttendanceAdjustments()]);
      setPeriods(ps);
      setAdjustments(adjs);
      const pid = selectedPeriod || ps[0]?.id || "";
      setSelectedPeriod(pid);
      if (pid) {
        const [es, ls] = await Promise.all([api.listAttendanceEntries(pid), api.listTimesheetLines(pid)]);
        setEntries(es);
        setLines(ls);
      } else {
        setEntries([]);
        setLines([]);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [selectedPeriod]);

  useEffect(() => {
    load();
  }, [load]);

  const submitAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) return;
    setBusy(true);
    try {
      const row = await api.createAttendanceAdjustment({ work_date: workDate, reason: reason.trim() });
      setAdjustments((prev) => [row, ...prev]);
      setReason("");
      toast("Đã gửi yêu cầu giải trình chấm công tới HR/Quản lý.", "success");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const myLine = lines[0];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Chấm công cá nhân</div>
          <h1 className="page-title">Chấm công & bảng công của tôi</h1>
        </div>
        <div className="page-actions">
          <select
            className="select"
            style={{ width: "auto" }}
            aria-label="Kỳ bảng công"
            value={selectedPeriod}
            onChange={(e) => setSelectedPeriod(e.target.value)}
          >
            {periods.map((p) => (
              <option key={p.id} value={p.id}>
                Tháng {p.period_month.slice(0, 7)} ({p.status})
              </option>
            ))}
          </select>
          <button type="button" className="btn btn--secondary btn--sm" onClick={load}>
            <RefreshCw size={14} /> Làm mới
          </button>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {myLine && (
        <div className="kpi-grid" style={{ marginBottom: 16 }}>
          <div className="kpi-card">
            <div className="kpi-label">Giờ chuẩn tháng</div>
            <div className="kpi-value tabular">{fmtMinutes(myLine.standard_minutes)}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Công thường thực tế</div>
            <div className="kpi-value tabular">{fmtMinutes(myLine.regular_minutes)}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Giờ đêm (22h–06h)</div>
            <div className="kpi-value tabular">{fmtMinutes(myLine.night_minutes)}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Tổng tăng ca</div>
            <div className="kpi-value tabular">
              {fmtMinutes(
                myLine.ot_weekday_minutes +
                  myLine.ot_weekend_minutes +
                  myLine.ot_holiday_minutes +
                  myLine.ot_night_weekday_minutes +
                  myLine.ot_night_weekend_minutes +
                  myLine.ot_night_holiday_minutes,
              )}
            </div>
          </div>
        </div>
      )}

      <section className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-head">
          <div>
            <h2 className="panel-title">Gửi yêu cầu giải trình / điều chỉnh chấm công</h2>
            <p className="panel-sub">Dùng khi quên chấm công vào/ra hoặc sai lệch giờ thực tế.</p>
          </div>
        </div>
        <form onSubmit={submitAdjustment} className="panel-body" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <input type="date" className="input" style={{ width: "auto" }} value={workDate} onChange={(e) => setWorkDate(e.target.value)} required />
          <input
            type="text"
            className="input"
            style={{ flex: 1, minWidth: 220 }}
            placeholder="Lý do giải trình (VD: Quên bấm thẻ ra ca đêm 07:00)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            required
          />
          <button type="submit" className="btn btn--primary btn--sm" disabled={busy || !reason.trim()}>
            <Send size={14} /> Gửi giải trình
          </button>
        </form>
      </section>

      {loading ? (
        <LoadingPanel rows={4} />
      ) : entries.length === 0 ? (
        <EmptyPanel title="Chưa có dữ liệu chấm công trong kỳ" description="Dữ liệu sẽ xuất hiện sau khi HR chạy đối soát bảng công." />
      ) : (
        <section className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head">
            <h2 className="panel-title">Chi tiết theo ngày/ca ({entries.length})</h2>
          </div>
          {entries.map((en) => (
            <div key={en.id} className="panel-row" style={{ flexWrap: "wrap" }}>
              <div>
                <strong>{en.work_date}</strong>
                <div className="tabular" style={{ fontSize: 13, color: "var(--text-2)" }}>
                  Vào: {en.check_in_at ? fmtDateTime(en.check_in_at) : "—"} · Ra: {en.check_out_at ? fmtDateTime(en.check_out_at) : "—"}
                </div>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <Badge tone="neutral">Nghỉ ca: {en.break_minutes}p</Badge>
                <Badge tone="ok">Thực làm: {fmtMinutes(en.actual_worked_minutes)}</Badge>
                {en.night_minutes > 0 && <Badge tone="accent">Đêm: {fmtMinutes(en.night_minutes)}</Badge>}
                {en.anomaly_code && (
                  <Badge tone={en.anomaly_resolved ? "ok" : "warn"}>
                    {en.anomaly_code} {en.anomaly_resolved ? "(Đã xử lý)" : "(Cần giải trình)"}
                  </Badge>
                )}
              </div>
            </div>
          ))}
        </section>
      )}

      {adjustments.length > 0 && (
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Yêu cầu giải trình đã gửi ({adjustments.length})</h2>
          </div>
          {adjustments.map((a) => (
            <div key={a.id} className="panel-row">
              <div>
                <strong>{a.work_date}</strong> — {a.reason}
                {a.review_note && <div style={{ fontSize: 12, color: "var(--text-3)" }}>Phản hồi: {a.review_note}</div>}
              </div>
              <Badge tone={a.status === "APPROVED" ? "ok" : a.status === "REJECTED" ? "danger" : "warn"}>{a.status}</Badge>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

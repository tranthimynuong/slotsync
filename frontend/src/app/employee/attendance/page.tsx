"use client";

import React, { useCallback, useEffect, useState } from "react";
import { MapPin, RefreshCw, Send } from "lucide-react";
import {
  api,
  type AttendanceAdjustment,
  type AttendanceEntry,
  type AttendanceGeofence,
  type AttendancePunchEvent,
  type TimesheetLine,
  type TimesheetPeriod,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { addDays, fmtDateTime, fmtMinutes, fmtTime, vnIso, ymdOf } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

const PERIOD_STATUS_LABEL: Record<TimesheetPeriod["status"], string> = {
  OPEN: "Nháp",
  REVIEW: "Chờ HR duyệt",
  APPROVED: "Đã duyệt",
  LOCKED: "Đã khóa",
};

export default function EmployeeAttendancePage() {
  const { toast } = useAuth();
  const [periods, setPeriods] = useState<TimesheetPeriod[]>([]);
  const [selectedPeriod, setSelectedPeriod] = useState("");
  const [entries, setEntries] = useState<AttendanceEntry[]>([]);
  const [lines, setLines] = useState<TimesheetLine[]>([]);
  const [adjustments, setAdjustments] = useState<AttendanceAdjustment[]>([]);
  const [workDate, setWorkDate] = useState(() => ymdOf(new Date()));
  const [selectedEntryId, setSelectedEntryId] = useState("");
  const [reqInTime, setReqInTime] = useState("");
  const [reqOutTime, setReqOutTime] = useState("");
  const [outNextDay, setOutNextDay] = useState(false);
  const [explanationOnly, setExplanationOnly] = useState(false);
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fence, setFence] = useState<AttendanceGeofence | null>(null);
  const [punches, setPunches] = useState<AttendancePunchEvent[]>([]);
  const [punchBusy, setPunchBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ps, adjs, geo, events] = await Promise.all([
        api.listTimesheetPeriods(),
        api.listAttendanceAdjustments(),
        api.attendanceGeofence(),
        api.myAttendanceEvents(),
      ]);
      setFence(geo);
      setPunches(events.filter((event) => event.source === "EMPLOYEE_GEOFENCE"));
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

  const handleSelectEntry = (entryId: string) => {
    setSelectedEntryId(entryId);
    setReqInTime("");
    setReqOutTime("");
    setOutNextDay(false);
    const entry = entries.find((item) => item.id === entryId);
    if (entry) {
      setWorkDate(entry.work_date);
      if (entry.check_in_at) setReqInTime(fmtTime(entry.check_in_at));
      if (entry.check_out_at) {
        setReqOutTime(fmtTime(entry.check_out_at));
        setOutNextDay(ymdOf(entry.check_out_at) > entry.work_date);
      }
    }
  };

  const submitAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) return;
    if (!explanationOnly && !reqInTime && !reqOutTime) {
      toast("Vui lòng nhập giờ vào hoặc giờ ra đề nghị sửa (hoặc chọn Chỉ giải trình).", "error");
      return;
    }
    setBusy(true);
    try {
      const outDate = outNextDay ? addDays(workDate, 1) : workDate;
      const row = await api.createAttendanceAdjustment({
        entry_id: selectedEntryId || undefined,
        work_date: workDate,
        requested_check_in: !explanationOnly && reqInTime ? vnIso(workDate, reqInTime) : undefined,
        requested_check_out: !explanationOnly && reqOutTime ? vnIso(outDate, reqOutTime) : undefined,
        explanation_only: explanationOnly,
        reason: reason.trim(),
      });
      setAdjustments((prev) => [row, ...prev]);
      setReason("");
      setReqInTime("");
      setReqOutTime("");
      setSelectedEntryId("");
      toast(
        row.is_post_lock
          ? "Đã gửi yêu cầu điều chỉnh sau khóa (tham chiếu kỳ gốc) tới HR/Quản lý."
          : "Đã gửi yêu cầu giải trình chấm công tới HR/Quản lý.",
        "success",
      );
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const myLine = lines[0];

  const punch = (event_type: "CHECK_IN" | "CHECK_OUT") => {
    if (!fence) return;
    if (!navigator.geolocation) {
      toast("Thiết bị không hỗ trợ định vị. Vui lòng liên hệ HR.", "error");
      return;
    }
    const idempotencyKey =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? `punch-${event_type}-${crypto.randomUUID()}`
        : `punch-${event_type}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setPunchBusy(true);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        try {
          const event = await api.attendancePunch({
            event_type,
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracy_m: position.coords.accuracy,
            idempotency_key: idempotencyKey,
          });
          setPunches((prev) => (prev.some((p) => p.id === event.id) ? prev : [event, ...prev]));
          toast(event_type === "CHECK_IN" ? "Đã check-in tại xưởng." : "Đã check-out tại xưởng.", "success");
        } catch (e) {
          toast((e as Error).message, "error");
        } finally {
          setPunchBusy(false);
        }
      },
      (geoErr) => {
        setPunchBusy(false);
        toast(
          geoErr.code === 1
            ? "Hãy cấp quyền vị trí chính xác để chấm công."
            : "Không lấy được vị trí. Hãy bật GPS và thử lại.",
          "error",
        );
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  };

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
                Tháng {p.period_month.slice(0, 7)} ({PERIOD_STATUS_LABEL[p.status] ?? p.status})
              </option>
            ))}
          </select>
          <button type="button" className="btn btn--secondary btn--sm" onClick={load}>
            <RefreshCw size={14} /> Làm mới
          </button>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      <section className="panel employee-punch" aria-label="Chấm công tại khuôn viên">
        <div className="panel-body">
          <div className="employee-punch__heading">
            <MapPin size={20} />
            <div>
              <h2>Chấm công tại xưởng</h2>
              <p>{fence ? `Khu vực: ${fence.name}. Bật vị trí chính xác trước khi bấm.` : "HR chưa thiết lập khuôn viên chấm công."}</p>
            </div>
          </div>
          <div className="employee-punch__actions">
            <button className="btn btn--primary" type="button" disabled={!fence || punchBusy} onClick={() => punch("CHECK_IN")}>
              Chấm vào (Check-in)
            </button>
            <button className="btn btn--secondary" type="button" disabled={!fence || punchBusy} onClick={() => punch("CHECK_OUT")}>
              Chấm ra (Check-out)
            </button>
          </div>
          {punches[0] && (
            <p className="employee-punch__last">
              Trạng thái gần nhất: <strong>{punches[0].event_type === "CHECK_IN" ? "Đang trong ca (Đã vào)" : "Đã ra ca"}</strong> ·{" "}
              {fmtDateTime(punches[0].occurred_at)}
            </p>
          )}
          <p className="employee-punch__note">
            Mỗi lượt chấm gắn khóa chống ghi trùng tự động. Lượt chấm ngoài lịch vẫn được ghi nhận và đánh dấu ngoại lệ để quản lý xác nhận.
          </p>
        </div>
      </section>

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
            <div className="kpi-label">OT đã xác nhận / Chờ duyệt</div>
            <div className="kpi-value tabular">
              {fmtMinutes(
                myLine.ot_weekday_minutes +
                  myLine.ot_weekend_minutes +
                  myLine.ot_holiday_minutes +
                  myLine.ot_night_weekday_minutes +
                  myLine.ot_night_weekend_minutes +
                  myLine.ot_night_holiday_minutes,
              )}
              {myLine.pending_ot_minutes > 0 ? ` (+${fmtMinutes(myLine.pending_ot_minutes)} chờ)` : ""}
            </div>
          </div>
        </div>
      )}

      <section className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-head">
          <div>
            <h2 className="panel-title">Gửi yêu cầu giải trình / điều chỉnh chấm công</h2>
            <p className="panel-sub">Chọn ca cần sửa để điền sẵn ngày và giờ, hoặc nhập giờ vào/ra đề nghị.</p>
          </div>
        </div>
        <form onSubmit={submitAdjustment} className="panel-body" style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <select
              className="select"
              style={{ minWidth: 220, width: "auto" }}
              value={selectedEntryId}
              onChange={(e) => handleSelectEntry(e.target.value)}
            >
              <option value="">-- Chọn ca cần giải trình (tuỳ chọn) --</option>
              {entries.map((en) => (
                <option key={en.id} value={en.id}>
                  {en.work_date} · {en.anomaly_code ?? "Bình thường"} ({fmtMinutes(en.actual_worked_minutes)})
                </option>
              ))}
            </select>
            <input type="date" className="input" style={{ width: "auto" }} value={workDate} onChange={(e) => setWorkDate(e.target.value)} required />
            <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 13 }}>
              <input type="checkbox" checked={explanationOnly} onChange={(e) => setExplanationOnly(e.target.checked)} />
              Chỉ giải trình (không đổi giờ)
            </label>
          </div>
          {!explanationOnly && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <label style={{ fontSize: 13 }}>
                Giờ vào đề nghị{" "}
                <input type="time" className="input" style={{ width: 130 }} value={reqInTime} onChange={(e) => setReqInTime(e.target.value)} />
              </label>
              <label style={{ fontSize: 13 }}>
                Giờ ra đề nghị{" "}
                <input type="time" className="input" style={{ width: 130 }} value={reqOutTime} onChange={(e) => setReqOutTime(e.target.value)} />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 13 }}>
                <input type="checkbox" checked={outNextDay} onChange={(e) => setOutNextDay(e.target.checked)} />
                Giờ ra qua ngày hôm sau (ca đêm)
              </label>
            </div>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <input
              type="text"
              className="input"
              style={{ flex: 1, minWidth: 240 }}
              placeholder="Lý do giải trình (VD: Quên bấm thẻ ra ca đêm 07:00)"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
            />
            <button type="submit" className="btn btn--primary btn--sm" disabled={busy || !reason.trim()}>
              <Send size={14} /> Gửi giải trình
            </button>
          </div>
        </form>
      </section>

      {loading ? (
        <LoadingPanel rows={4} />
      ) : entries.length === 0 ? (
        <EmptyPanel title="Chưa có dữ liệu chấm công trong kỳ" description="Dữ liệu sẽ xuất hiện sau khi HR chạy đối soát bảng công." />
      ) : (
        <section className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head">
            <h2 className="panel-title">Chi tiết công theo ca ({entries.length})</h2>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Ngày</th>
                  <th>Giờ theo lịch</th>
                  <th>Giờ chấm thực tế</th>
                  <th>Nghỉ</th>
                  <th>Công ghi nhận</th>
                  <th>OT chờ / duyệt</th>
                  <th>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((en) => {
                  const approvedOt =
                    en.ot_weekday_minutes +
                    en.ot_weekend_minutes +
                    en.ot_holiday_minutes +
                    en.ot_night_weekday_minutes +
                    en.ot_night_weekend_minutes +
                    en.ot_night_holiday_minutes;
                  return (
                    <tr key={en.id}>
                      <td className="tabular">{en.work_date}</td>
                      <td className="tabular">
                        {en.scheduled_start_at && en.scheduled_end_at
                          ? `${fmtDateTime(en.scheduled_start_at)} → ${fmtDateTime(en.scheduled_end_at)}`
                          : "Ngoài lịch"}
                      </td>
                      <td className="tabular">
                        Vào: {en.check_in_at ? fmtDateTime(en.check_in_at) : "—"}
                        <br />
                        Ra: {en.check_out_at ? fmtDateTime(en.check_out_at) : "—"}
                      </td>
                      <td className="tabular">{en.break_minutes}p</td>
                      <td className="tabular">
                        <strong>{fmtMinutes(en.actual_worked_minutes)}</strong>
                        {en.paid_leave_minutes > 0 && <div style={{ fontSize: 12 }}>Nghỉ hưởng lương: {fmtMinutes(en.paid_leave_minutes)}</div>}
                        {en.unpaid_leave_minutes > 0 && <div style={{ fontSize: 12 }}>Nghỉ không lương: {fmtMinutes(en.unpaid_leave_minutes)}</div>}
                      </td>
                      <td className="tabular">
                        {approvedOt > 0 ? <Badge tone="ok">{fmtMinutes(approvedOt)}</Badge> : null}
                        {en.pending_ot_minutes > 0 ? <Badge tone="warn">Chờ: {fmtMinutes(en.pending_ot_minutes)}</Badge> : null}
                        {approvedOt === 0 && en.pending_ot_minutes === 0 ? "—" : null}
                      </td>
                      <td>
                        {en.anomaly_code ? (
                          <Badge tone={en.anomaly_resolved ? "ok" : "warn"}>
                            {en.anomaly_code} {en.anomaly_resolved ? "(Đã xử lý)" : "(Cần giải trình)"}
                          </Badge>
                        ) : (
                          <Badge tone="ok">Hợp lệ</Badge>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {punches.length > 0 && (
        <section className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head">
            <h2 className="panel-title">Lịch sử bấm chấm công gốc ({punches.length})</h2>
          </div>
          {punches.slice(0, 15).map((p) => (
            <div key={p.id} className="panel-row">
              <span className="tabular">{fmtDateTime(p.occurred_at)}</span>
              <Badge tone={p.event_type === "CHECK_IN" ? "ok" : "neutral"}>
                {p.event_type === "CHECK_IN" ? "CHECK_IN" : "CHECK_OUT"}
              </Badge>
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
            <div key={a.id} className="panel-row" style={{ flexWrap: "wrap" }}>
              <div>
                <strong>{a.work_date}</strong> — {a.reason}
                {(a.requested_check_in || a.requested_check_out) && (
                  <div className="tabular" style={{ fontSize: 12, color: "var(--text-2)" }}>
                    Đề nghị: Vào {a.requested_check_in ? fmtDateTime(a.requested_check_in) : "—"} · Ra{" "}
                    {a.requested_check_out ? fmtDateTime(a.requested_check_out) : "—"}
                  </div>
                )}
                {a.is_post_lock && (
                  <div style={{ fontSize: 12, color: "var(--text-3)" }}>
                    Điều chỉnh sau khóa · Chênh lệch: {a.delta_regular_minutes}p thường / {a.delta_ot_minutes}p OT
                  </div>
                )}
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

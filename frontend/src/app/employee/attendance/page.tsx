"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, MapPin, RefreshCw, Send } from "lucide-react";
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

const ADJUSTMENT_STATUS_LABEL: Record<AttendanceAdjustment["status"], string> = {
  PENDING: "Chờ duyệt",
  APPROVED: "Đã duyệt",
  REJECTED: "Bị từ chối / Trả lại",
  CANCELLED: "Đã hủy",
};

const LOCATION_SAMPLE_WINDOW_MS = 12_000;

function sampleLocation(
  maxAccuracy: number,
  signal: AbortSignal,
  reportAccuracy: (accuracy: number) => void,
): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    let best: GeolocationPosition | undefined;
    let watchId: number | undefined;
    let settled = false;

    const finish = (position?: GeolocationPosition, message?: string) => {
      if (settled) return;
      settled = true;
      if (watchId !== undefined) navigator.geolocation.clearWatch(watchId);
      window.clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      if (position) resolve(position);
      else reject(new Error(message));
    };
    const cancel = () => finish(undefined, "Đã dừng kiểm tra vị trí.");
    const timer = window.setTimeout(() => {
      finish(best, "Edge chưa trả vị trí. Hãy thử lại khi kết nối Wi-Fi tại trường.");
    }, LOCATION_SAMPLE_WINDOW_MS);

    signal.addEventListener("abort", cancel, { once: true });
    watchId = navigator.geolocation.watchPosition(
      (position) => {
        const accuracy = position.coords.accuracy;
        if (settled || !Number.isFinite(accuracy) || accuracy < 0) return;
        if (!best || accuracy < best.coords.accuracy) {
          best = position;
          reportAccuracy(accuracy);
        }
        if (accuracy <= maxAccuracy) finish(position);
      },
      (geoErr) => {
        if (geoErr.code === 1) finish(undefined, "Edge chưa được cấp quyền vị trí cho trang này.");
      },
      { enableHighAccuracy: true, timeout: LOCATION_SAMPLE_WINDOW_MS, maximumAge: 0 },
    );
  });
}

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
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fence, setFence] = useState<AttendanceGeofence | null>(null);
  const [punches, setPunches] = useState<AttendancePunchEvent[]>([]);
  const [punchBusy, setPunchBusy] = useState(false);
  const [locationAccuracy, setLocationAccuracy] = useState<number | null>(null);
  const [locationSampling, setLocationSampling] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const locationRequest = useRef<AbortController | null>(null);

  useEffect(() => () => locationRequest.current?.abort(), []);

  // 1. Load static catalog ONCE (periods, geofence, recent punches)
  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setError(null);
    try {
      const [ps, geo, events] = await Promise.all([
        api.listTimesheetPeriods(),
        api.attendanceGeofence(),
        api.myAttendanceEvents(),
      ]);
      setFence(geo);
      setPunches(events.filter((event) => event.source === "EMPLOYEE_GEOFENCE"));
      setPeriods(ps);
      setSelectedPeriod((prev) => (prev && ps.some((p) => p.id === prev) ? prev : ps[0]?.id ?? ""));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  // 2. Load ONLY selected period detail when switching period
  const loadPeriodDetail = useCallback(async (pid: string) => {
    if (!pid) {
      setEntries([]);
      setLines([]);
      setAdjustments([]);
      return;
    }
    setDetailLoading(true);
    setError(null);
    try {
      const [es, ls, adjs] = await Promise.all([
        api.listAttendanceEntries(pid),
        api.listTimesheetLines(pid),
        api.listAttendanceAdjustments(pid),
      ]);
      setEntries(es);
      setLines(ls);
      setAdjustments(adjs);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    if (selectedPeriod) {
      void loadPeriodDetail(selectedPeriod);
    }
  }, [selectedPeriod, loadPeriodDetail]);

  const loading = catalogLoading || detailLoading;
  const currentPeriod = useMemo(() => periods.find((p) => p.id === selectedPeriod) ?? null, [periods, selectedPeriod]);
  const latestAdjByEntry = useMemo(() => {
    const map = new Map<string, AttendanceAdjustment>();
    for (const a of adjustments) {
      if (a.entry_id && !map.has(a.entry_id)) map.set(a.entry_id, a);
    }
    return map;
  }, [adjustments]);
  const adjSummary = useMemo(
    () => ({
      pending: adjustments.filter((a) => a.status === "PENDING").length,
      approved: adjustments.filter((a) => a.status === "APPROVED").length,
      rejected: adjustments.filter((a) => a.status === "REJECTED").length,
    }),
    [adjustments],
  );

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

  const checkLocation = async (event_type?: "CHECK_IN" | "CHECK_OUT") => {
    if (!fence || locationRequest.current) return;
    if (!navigator.geolocation) {
      setLocationError("Thiết bị hoặc trình duyệt này không hỗ trợ định vị trên trang.");
      return;
    }
    const request = new AbortController();
    locationRequest.current = request;
    setPunchBusy(true);
    setLocationSampling(true);
    setLocationAccuracy(null);
    setLocationError(null);

    try {
      const { coords } = await sampleLocation(fence.max_accuracy_m, request.signal, setLocationAccuracy);
      if (request.signal.aborted) return;
      setLocationSampling(false);
      if (coords.accuracy > fence.max_accuracy_m || !event_type) return;

      const idempotencyKey = typeof crypto.randomUUID === "function"
        ? "punch-" + event_type + "-" + crypto.randomUUID()
        : "punch-" + event_type + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
      const event = await api.attendancePunch({
        event_type,
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy_m: coords.accuracy,
        idempotency_key: idempotencyKey,
      });
      if (request.signal.aborted) return;
      setPunches((prev) => (prev.some((p) => p.id === event.id) ? prev : [event, ...prev]));
      toast(event_type === "CHECK_IN" ? "Đã chấm vào." : "Đã chấm ra.", "success");
    } catch (e) {
      if (!request.signal.aborted) setLocationError((e as Error).message);
    } finally {
      if (locationRequest.current === request) locationRequest.current = null;
      if (!request.signal.aborted) {
        setLocationSampling(false);
        setPunchBusy(false);
      }
    }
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
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => selectedPeriod && void loadPeriodDetail(selectedPeriod)}>
            <RefreshCw size={14} /> Làm mới kỳ
          </button>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={() => void loadCatalog()} />}

      {currentPeriod?.return_reason && (
        <section className="panel" style={{ marginBottom: 14, borderColor: "rgba(239, 68, 68, 0.4)" }}>
          <div className="panel-body" style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--danger, #dc2626)", fontSize: 13.5 }}>
            <AlertTriangle size={16} />
            <span>
              <strong>Kỳ công tháng {currentPeriod.period_month.slice(0, 7)} vừa được HR trả lại để bổ sung:</strong> {currentPeriod.return_reason}
            </span>
          </div>
        </section>
      )}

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
            <button className="btn btn--primary" type="button" disabled={!fence || punchBusy} onClick={() => checkLocation("CHECK_IN")}>
              Chấm vào (Check-in)
            </button>
            <button className="btn btn--secondary" type="button" disabled={!fence || punchBusy} onClick={() => checkLocation("CHECK_OUT")}>
              Chấm ra (Check-out)
            </button>
            <button className="btn btn--secondary" type="button" disabled={!fence || punchBusy} onClick={() => checkLocation()}>
              Kiểm tra vị trí
            </button>
          </div>
          {(locationSampling || locationAccuracy !== null || locationError) && (
            <p className="employee-punch__note" role="status">
              {locationSampling && "Đang đo vị trí… "}
              {locationAccuracy !== null && fence && (
                <>Sai số tốt nhất trình duyệt báo: <strong>{Math.ceil(locationAccuracy)} m</strong>
                  {" · "}Yêu cầu: <strong>≤ {fence.max_accuracy_m} m</strong>.
                  {!locationSampling && locationAccuracy > fence.max_accuracy_m && " Chưa đủ chính xác để chấm công."}
                </>
              )}
              {locationError && <> {locationError}</>}
            </p>
          )}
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
                        <div style={{ display: "grid", gap: 4 }}>
                          {en.anomaly_code ? (
                            <Badge tone={en.anomaly_resolved ? "ok" : "warn"}>
                              {en.anomaly_code} {en.anomaly_resolved ? "(Đã xử lý)" : "(Cần giải trình)"}
                            </Badge>
                          ) : (
                            <Badge tone="ok">Hợp lệ</Badge>
                          )}
                          {(() => {
                            const linkedAdj = latestAdjByEntry.get(en.id);
                            if (!linkedAdj) return null;
                            return (
                              <div style={{ fontSize: 12, display: "grid", gap: 2 }}>
                                <Badge tone={linkedAdj.status === "APPROVED" ? "ok" : linkedAdj.status === "REJECTED" ? "danger" : "warn"}>
                                  Giải trình: {ADJUSTMENT_STATUS_LABEL[linkedAdj.status]}
                                </Badge>
                                {linkedAdj.status === "REJECTED" && linkedAdj.review_note && (
                                  <span style={{ color: "var(--danger, #dc2626)" }}>Lý do trả lại: {linkedAdj.review_note}</span>
                                )}
                              </div>
                            );
                          })()}
                        </div>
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
          <div className="panel-head" style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <h2 className="panel-title">Yêu cầu giải trình đã gửi ({adjustments.length})</h2>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <Badge tone="warn">Chờ duyệt: {adjSummary.pending}</Badge>
              <Badge tone="ok">Đã duyệt: {adjSummary.approved}</Badge>
              {adjSummary.rejected > 0 && <Badge tone="danger">Bị trả lại: {adjSummary.rejected}</Badge>}
            </div>
          </div>
          {adjustments.map((a) => (
            <div key={a.id} className="panel-row" style={{ flexWrap: "wrap", gap: 10 }}>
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
                {a.status === "REJECTED" && a.review_note && (
                  <div style={{ fontSize: 12.5, color: "var(--danger, #dc2626)", fontWeight: 500 }}>
                    Lý do trả lại / từ chối: {a.review_note}
                  </div>
                )}
                {a.status !== "REJECTED" && a.review_note && (
                  <div style={{ fontSize: 12, color: "var(--text-3)" }}>Phản hồi duyệt: {a.review_note}</div>
                )}
              </div>
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <Badge tone={a.status === "APPROVED" ? "ok" : a.status === "REJECTED" ? "danger" : "warn"}>
                  {ADJUSTMENT_STATUS_LABEL[a.status]}
                </Badge>
                {a.status === "REJECTED" && a.entry_id && (
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    onClick={() => handleSelectEntry(a.entry_id!)}
                  >
                    Gửi lại giải trình
                  </button>
                )}
              </div>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

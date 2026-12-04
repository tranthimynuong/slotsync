"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Check, Lock, Plus, RefreshCw, X } from "lucide-react";
import {
  api,
  type AttendanceAdjustment,
  type AttendanceEntry,
  type AttendanceGeofence,
  type TimesheetLine,
  type TimesheetPeriod,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import type { Employee } from "@/lib/types";
import { fmtDateTime, fmtMinutes } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

export default function ManagerAttendancePage() {
  const { user, toast } = useAuth();
  const isHR = hasPermission(user, "attendance.manage");
  const canConfirm = hasPermission(user, "attendance.confirm");

  const [periods, setPeriods] = useState<TimesheetPeriod[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [entries, setEntries] = useState<AttendanceEntry[]>([]);
  const [lines, setLines] = useState<TimesheetLine[]>([]);
  const [adjustments, setAdjustments] = useState<AttendanceAdjustment[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [newMonth, setNewMonth] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [geofence, setGeofence] = useState<AttendanceGeofence | null>(null);
  const [site, setSite] = useState({ name: "", latitude: "", longitude: "", radius_m: "150", max_accuracy_m: "50" });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ps, adjs, emps] = await Promise.all([
        api.listTimesheetPeriods(),
        api.listAttendanceAdjustments(),
        api.employees(),
      ]);
      setPeriods(ps);
      setAdjustments(adjs);
      setEmployees(emps.items);
      if (isHR) {
        const geo = await api.attendanceGeofence();
        setGeofence(geo);
        if (geo) setSite({ name: geo.name, latitude: String(geo.latitude), longitude: String(geo.longitude), radius_m: String(geo.radius_m), max_accuracy_m: String(geo.max_accuracy_m) });
      }
      const pid = selectedId || ps[0]?.id || "";
      setSelectedId(pid);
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
  }, [selectedId, isHR]);

  const saveGeofence = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const row = await api.configureAttendanceGeofence({
        name: site.name.trim(), latitude: Number(site.latitude), longitude: Number(site.longitude),
        radius_m: Number(site.radius_m), max_accuracy_m: Number(site.max_accuracy_m),
      });
      setGeofence(row);
      toast("Đã cập nhật khuôn viên chấm công.", "success");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const useCurrentLocation = () => {
    if (!navigator.geolocation) {
      toast("Trình duyệt không hỗ trợ định vị.", "error");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => setSite((prev) => ({ ...prev, latitude: String(position.coords.latitude), longitude: String(position.coords.longitude) })),
      () => toast("Không lấy được vị trí. Hãy bật GPS hoặc nhập tọa độ thủ công.", "error"),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  };

  useEffect(() => {
    load();
  }, [load]);

  const empName = (id: string) => {
    const emp = employees.find((e) => e.id === id);
    return emp ? `${emp.code} · ${emp.name}` : id.slice(0, 8);
  };

  const selectedPeriod = periods.find((p) => p.id === selectedId) ?? null;

  const createPeriod = async () => {
    setBusy(true);
    try {
      const p = await api.createTimesheetPeriod(`${newMonth}-01`);
      setPeriods((prev) => [p, ...prev]);
      setSelectedId(p.id);
      toast(`Đã mở kỳ bảng công tháng ${newMonth}.`, "success");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const reconcile = async () => {
    if (!selectedPeriod) return;
    setBusy(true);
    try {
      await api.reconcileTimesheetPeriod(selectedPeriod.id);
      toast("Đã chạy đối soát bảng công từ lịch công bố & sự kiện chấm công.", "success");
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const lockPeriod = async () => {
    if (!selectedPeriod) return;
    setBusy(true);
    try {
      await api.lockTimesheetPeriod(selectedPeriod.id, selectedPeriod.revision);
      toast("Đã khóa bảng công (LOCKED). Có thể chuyển sang tính lương tháng.", "success");
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const confirmEntry = async (entryId: string) => {
    setBusy(true);
    try {
      await api.confirmAttendanceEntry(entryId);
      toast("Đã xác nhận dòng chấm công.", "success");
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const decideAdj = async (adjId: string, approved: boolean) => {
    setBusy(true);
    try {
      await api.decideAttendanceAdjustment(adjId, approved);
      toast(approved ? "Đã duyệt giải trình chấm công." : "Đã từ chối giải trình.", "info");
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Chấm công & đối soát</div>
          <h1 className="page-title">Bảng công tháng</h1>
        </div>
        <div className="page-actions">
          {isHR && (
            <>
              <input type="month" className="input" style={{ width: 156 }} value={newMonth} onChange={(e) => setNewMonth(e.target.value)} />
              <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={createPeriod}>
                <Plus size={14} /> Mở kỳ công
              </button>
            </>
          )}
          <select className="select" style={{ width: "auto" }} value={selectedId} onChange={(e) => setSelectedId(e.target.value)}>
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

      {isHR && <section className="panel" aria-label="Cấu hình khuôn viên chấm công">
        <div className="panel-head"><div><h2 className="panel-title">Khuôn viên chấm công</h2><p className="panel-sub">{geofence ? `Đang áp dụng: ${geofence.name}` : "Chưa cấu hình. Nhân viên chưa thể check-in."} Nhập tâm khuôn viên và bán kính theo mét.</p></div></div>
        <form className="panel-body geofence-form" onSubmit={saveGeofence}>
          <label>Tên xưởng<input className="input" required value={site.name} onChange={(e) => setSite({ ...site, name: e.target.value })} /></label>
          <label>Vĩ độ<input className="input" type="number" step="any" min="-90" max="90" required value={site.latitude} onChange={(e) => setSite({ ...site, latitude: e.target.value })} /></label>
          <label>Kinh độ<input className="input" type="number" step="any" min="-180" max="180" required value={site.longitude} onChange={(e) => setSite({ ...site, longitude: e.target.value })} /></label>
          <label>Bán kính (m)<input className="input" type="number" min="30" max="2000" required value={site.radius_m} onChange={(e) => setSite({ ...site, radius_m: e.target.value })} /></label>
          <label>Sai số GPS tối đa (m)<input className="input" type="number" min="10" max="500" required value={site.max_accuracy_m} onChange={(e) => setSite({ ...site, max_accuracy_m: e.target.value })} /></label>
          <button type="button" className="btn btn--secondary" onClick={useCurrentLocation}>Lấy vị trí hiện tại</button>
          <button type="submit" className="btn btn--primary" disabled={busy}>Lưu khuôn viên</button>
        </form>
      </section>}

      {selectedPeriod && isHR && (
        <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap", alignItems: "center" }}>
          <Badge tone={selectedPeriod.status === "LOCKED" ? "ok" : "accent"}>{selectedPeriod.status}</Badge>
          {selectedPeriod.status !== "LOCKED" && (
            <>
              <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={reconcile}>
                Chạy đối soát bảng công
              </button>
              <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={lockPeriod}>
                <Lock size={14} /> Khóa bảng công (LOCKED)
              </button>
            </>
          )}
        </div>
      )}

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={5} />
      ) : (
        <>
          <section className="panel" style={{ marginBottom: 16 }}>
            <div className="panel-head">
              <h2 className="panel-title">Tổng hợp công theo nhân viên ({lines.length})</h2>
            </div>
            {lines.length === 0 ? (
              <EmptyPanel title="Chưa có dữ liệu tổng hợp" description="Nhấn Chạy đối soát bảng công để tổng hợp từ lịch công bố & chấm công." />
            ) : (
              lines.map((ln) => (
                <div key={ln.id} className="panel-row" style={{ flexWrap: "wrap" }}>
                  <strong>{empName(ln.employee_id)}</strong>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <Badge tone="neutral">Chuẩn: {fmtMinutes(ln.standard_minutes)}</Badge>
                    <Badge tone="ok">Thường: {fmtMinutes(ln.regular_minutes)}</Badge>
                    <Badge tone="accent">Đêm: {fmtMinutes(ln.night_minutes)}</Badge>
                    <Badge tone="warn">
                      OT: {fmtMinutes(ln.ot_weekday_minutes + ln.ot_weekend_minutes + ln.ot_holiday_minutes + ln.ot_night_weekday_minutes + ln.ot_night_weekend_minutes + ln.ot_night_holiday_minutes)}
                    </Badge>
                    {ln.unresolved_anomalies > 0 && <Badge tone="danger">{ln.unresolved_anomalies} ngoại lệ</Badge>}
                  </div>
                </div>
              ))
            )}
          </section>

          {entries.some((e) => e.anomaly_code) && (
            <section className="panel" style={{ marginBottom: 16 }}>
              <div className="panel-head">
                <h2 className="panel-title">Ngoại lệ chấm công cần xác nhận</h2>
              </div>
              {entries
                .filter((e) => e.anomaly_code)
                .map((e) => (
                  <div key={e.id} className="panel-row" style={{ flexWrap: "wrap" }}>
                    <div>
                      <strong>{empName(e.employee_id)}</strong> · {e.work_date} · <Badge tone={e.anomaly_resolved ? "ok" : "warn"}>{e.anomaly_code}</Badge>
                      <div style={{ fontSize: 12, color: "var(--text-3)" }}>
                        Vào: {e.check_in_at ? fmtDateTime(e.check_in_at) : "Thiếu"} · Ra: {e.check_out_at ? fmtDateTime(e.check_out_at) : "Thiếu"}
                      </div>
                    </div>
                    {canConfirm && !e.anomaly_resolved && (
                      <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => confirmEntry(e.id)}>
                        <Check size={14} /> Xác nhận hiện diện
                      </button>
                    )}
                  </div>
                ))}
            </section>
          )}

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Yêu cầu giải trình chấm công ({adjustments.length})</h2>
            </div>
            {adjustments.length === 0 ? (
              <div className="panel-body" style={{ color: "var(--text-3)", fontSize: 13 }}>Chưa có yêu cầu giải trình nào.</div>
            ) : (
              adjustments.map((a) => (
                <div key={a.id} className="panel-row" style={{ flexWrap: "wrap" }}>
                  <div>
                    <strong>{empName(a.employee_id)}</strong> · {a.work_date} — {a.reason}
                  </div>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <Badge tone={a.status === "APPROVED" ? "ok" : a.status === "REJECTED" ? "danger" : "warn"}>{a.status}</Badge>
                    {a.status === "PENDING" && (
                      <>
                        <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={() => decideAdj(a.id, true)}>
                          <Check size={14} /> Duyệt
                        </button>
                        <button type="button" className="btn btn--danger btn--sm" disabled={busy} onClick={() => decideAdj(a.id, false)}>
                          <X size={14} /> Từ chối
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </section>
        </>
      )}
    </>
  );
}

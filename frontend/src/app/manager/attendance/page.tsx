"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, Clock, Copy, Download, Lock, Plus, QrCode, RefreshCw, RotateCcw, Send, ShieldAlert, Trash2, X } from "lucide-react";
import {
  api,
  type AttendanceAdjustment,
  type AttendanceEntry,
  type AttendanceGate,
  type AttendanceGeofence,
  type GateQrToken,
  type GeofenceNetworkMode,
  type TimesheetLine,
  type TimesheetPeriod,
  type TimesheetPeriodHistory,
  type TimesheetPeriodReadiness,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import type { Employee, Team } from "@/lib/types";
import { fmtDateTime, fmtMinutes } from "@/lib/time";
import { downloadCsv } from "@/lib/exportUtils";
import { QrCodeSvg } from "@/components/QrCodeSvg";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

const PERIOD_STATUS_LABEL: Record<TimesheetPeriod["status"], string> = {
  OPEN: "Nháp (OPEN)",
  REVIEW: "Chờ HR duyệt (REVIEW)",
  APPROVED: "Đã duyệt (APPROVED)",
  LOCKED: "Đã khóa (LOCKED)",
};

export default function ManagerAttendancePage() {
  const { user, toast } = useAuth();
  const isHR = hasPermission(user, "attendance.manage");
  const canConfirm = hasPermission(user, "attendance.confirm");
  const canReadTotals = isHR || user?.role === "manager";
  const canViewGateKiosk = isHR || user?.role === "manager" || user?.role === "shift_lead";
  const canSubmitReview = canConfirm || isHR;

  const [periods, setPeriods] = useState<TimesheetPeriod[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [entries, setEntries] = useState<AttendanceEntry[]>([]);
  const [lines, setLines] = useState<TimesheetLine[]>([]);
  const [history, setHistory] = useState<TimesheetPeriodHistory[]>([]);
  const [readiness, setReadiness] = useState<TimesheetPeriodReadiness | null>(null);
  const [adjustments, setAdjustments] = useState<AttendanceAdjustment[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamFilter, setTeamFilter] = useState("");
  const [empFilter, setEmpFilter] = useState("");
  const [anomalyFilter, setAnomalyFilter] = useState<"ALL" | "ANOMALY" | "PENDING_OT" | "UNRESOLVED" | "FRAUD_RISK">("ALL");
  const [drillEmpId, setDrillEmpId] = useState("");
  const [returnReasonInput, setReturnReasonInput] = useState("");
  const [adjNotes, setAdjNotes] = useState<Record<string, string>>({});
  const [entryNotes, setEntryNotes] = useState<Record<string, string>>({});

  const [newMonth, setNewMonth] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  });
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [geofence, setGeofence] = useState<AttendanceGeofence | null>(null);
  const [site, setSite] = useState({
    name: "",
    latitude: "",
    longitude: "",
    radius_m: "150",
    max_accuracy_m: "60",
    edge_tolerance_m: "20",
    network_mode: "SIGNAL" as GeofenceNetworkMode,
    allowed_cidrs: "",
    require_gate_qr: false,
    qr_window_seconds: "30",
  });
  const [captureAccuracy, setCaptureAccuracy] = useState<number | null>(null);
  const [gates, setGates] = useState<AttendanceGate[]>([]);
  const [newGateCode, setNewGateCode] = useState("");
  const [newGateName, setNewGateName] = useState("");
  const [activeKioskGateId, setActiveKioskGateId] = useState<string | null>(null);
  const [kioskQr, setKioskQr] = useState<GateQrToken | null>(null);
  const [kioskRemainingSec, setKioskRemainingSec] = useState<number>(0);

  // 1. Load static catalog ONCE (periods, employees, teams, geofence, gates) — never re-fetched on period switch
  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setError(null);
    try {
      const [ps, emps, ts, geo, gateRows] = await Promise.all([
        api.listTimesheetPeriods(),
        api.employeeDirectory(),
        api.teams(),
        isHR ? api.attendanceGeofence() : Promise.resolve(null),
        canViewGateKiosk ? api.listAttendanceGates().catch(() => []) : Promise.resolve([]),
      ]);
      setPeriods(ps);
      setEmployees(emps.items);
      setTeams(ts.items);
      setGates(gateRows);
      if (isHR) {
        setGeofence(geo);
        if (geo) {
          setSite({
            name: geo.name,
            latitude: geo.latitude !== undefined ? String(geo.latitude) : "",
            longitude: geo.longitude !== undefined ? String(geo.longitude) : "",
            radius_m: geo.radius_m !== undefined ? String(geo.radius_m) : "150",
            max_accuracy_m: String(geo.max_accuracy_m),
            edge_tolerance_m: String(geo.edge_tolerance_m ?? 20),
            network_mode: geo.network_mode ?? "SIGNAL",
            allowed_cidrs: (geo.allowed_cidrs ?? []).join(", "),
            require_gate_qr: Boolean(geo.require_gate_qr),
            qr_window_seconds: String(geo.qr_window_seconds ?? 30),
          });
        }
      }
      setSelectedId((prev) => (prev && ps.some((p) => p.id === prev) ? prev : ps[0]?.id ?? ""));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCatalogLoading(false);
    }
  }, [isHR, canViewGateKiosk]);

  // 2. Load ONLY selected period detail when switching period or after period mutations
  const loadPeriodDetail = useCallback(
    async (pid: string) => {
      if (!pid) {
        setEntries([]);
        setLines([]);
        setHistory([]);
        setReadiness(null);
        setAdjustments([]);
        return;
      }
      setDetailLoading(true);
      setError(null);
      try {
        const [es, ls, hist, adjs, rdy] = await Promise.all([
          api.listAttendanceEntries(pid),
          canReadTotals ? api.listTimesheetLines(pid) : Promise.resolve([]),
          api.listTimesheetPeriodHistory(pid),
          api.listAttendanceAdjustments(pid),
          canReadTotals ? api.getTimesheetPeriodReadiness(pid) : Promise.resolve(null),
        ]);
        setEntries(es);
        setLines(ls);
        setHistory(hist);
        setAdjustments(adjs);
        setReadiness(rdy);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setDetailLoading(false);
      }
    },
    [canReadTotals],
  );

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    if (selectedId) {
      void loadPeriodDetail(selectedId);
    }
  }, [selectedId, loadPeriodDetail]);

  const loading = catalogLoading || detailLoading;

  const updatePeriodInState = (updated: TimesheetPeriod) => {
    setPeriods((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  };

  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const empName = (id: string) => {
    const emp = empMap.get(id);
    return emp ? `${emp.code} · ${emp.name}` : id.slice(0, 8);
  };

  const selectedPeriod = periods.find((p) => p.id === selectedId) ?? null;

  const filteredLines = useMemo(() => {
    return lines.filter((ln) => {
      const emp = empMap.get(ln.employee_id);
      if (teamFilter && emp?.team_id !== teamFilter) return false;
      if (empFilter && ln.employee_id !== empFilter) return false;
      if (anomalyFilter === "UNRESOLVED" && ln.unresolved_anomalies === 0) return false;
      if (anomalyFilter === "PENDING_OT" && ln.pending_ot_minutes === 0) return false;
      return true;
    });
  }, [lines, empMap, teamFilter, empFilter, anomalyFilter]);

  const filteredEntries = useMemo(() => {
    return entries.filter((e) => {
      const emp = empMap.get(e.employee_id);
      if (teamFilter && emp?.team_id !== teamFilter) return false;
      if (drillEmpId && e.employee_id !== drillEmpId) return false;
      if (!drillEmpId && empFilter && e.employee_id !== empFilter) return false;
      if (anomalyFilter === "ANOMALY" && !e.anomaly_code) return false;
      if (anomalyFilter === "UNRESOLVED" && (!e.anomaly_code || e.anomaly_resolved)) return false;
      if (anomalyFilter === "PENDING_OT" && (e.pending_ot_minutes === 0 || e.ot_approved)) return false;
      if (anomalyFilter === "FRAUD_RISK" && e.risk_level !== "MEDIUM" && e.risk_level !== "HIGH") return false;
      return true;
    });
  }, [entries, empMap, teamFilter, drillEmpId, empFilter, anomalyFilter]);

  const saveGeofence = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const cidrs = site.allowed_cidrs
        .split(/[,\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const row = await api.configureAttendanceGeofence({
        name: site.name.trim(),
        latitude: Number(site.latitude),
        longitude: Number(site.longitude),
        radius_m: Number(site.radius_m),
        max_accuracy_m: Number(site.max_accuracy_m),
        edge_tolerance_m: Number(site.edge_tolerance_m),
        network_mode: site.network_mode,
        allowed_cidrs: cidrs,
        require_gate_qr: site.require_gate_qr,
        qr_window_seconds: Number(site.qr_window_seconds),
      });
      setGeofence(row);
      toast("Đã cập nhật khuôn viên & chính sách chống gian lận chấm công.", "success");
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
      (position) => {
        const acc = Math.round(position.coords.accuracy);
        setCaptureAccuracy(acc);
        setSite((prev) => ({
          ...prev,
          latitude: String(position.coords.latitude),
          longitude: String(position.coords.longitude),
        }));
        if (acc > 30) {
          toast(`Cảnh báo: Sai số GPS hiện tại là ${acc} m (có thể do máy tính định vị qua IP/Wi-Fi). Nên kiểm tra lại tọa độ trên bản đồ.`, "info");
        }
      },
      () => toast("Không lấy được vị trí. Hãy bật GPS hoặc nhập tọa độ thủ công.", "error"),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  };

  useEffect(() => {
    if (!activeKioskGateId) {
      setKioskQr(null);
      setKioskRemainingSec(0);
      return;
    }
    let cancelled = false;
    let refreshTimer: number | undefined;
    const fetchQr = async () => {
      try {
        const token = await api.getAttendanceGateQr(activeKioskGateId);
        if (cancelled) return;
        setKioskQr(token);
        const msLeft = Math.max(1000, new Date(token.expires_at).getTime() - Date.now() + 250);
        setKioskRemainingSec(Math.ceil(msLeft / 1000));
        refreshTimer = window.setTimeout(fetchQr, msLeft);
      } catch (err) {
        if (!cancelled) toast((err as Error).message, "error");
      }
    };
    void fetchQr();
    const tick = window.setInterval(() => {
      setKioskRemainingSec((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => {
      cancelled = true;
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
      window.clearInterval(tick);
    };
  }, [activeKioskGateId, toast]);

  const createGate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGateCode.trim() || !newGateName.trim()) return;
    setBusy(true);
    try {
      const created = await api.createAttendanceGate({
        gate_code: newGateCode.trim().toUpperCase(),
        name: newGateName.trim(),
      });
      setGates((prev) => [...prev.filter((g) => g.id !== created.id), created]);
      setNewGateCode("");
      setNewGateName("");
      toast(`Đã tạo cổng chấm công ${created.gate_code}.`, "success");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const deactivateGate = async (gateId: string) => {
    setBusy(true);
    try {
      await api.deactivateAttendanceGate(gateId);
      setGates((prev) => prev.filter((g) => g.id !== gateId));
      if (activeKioskGateId === gateId) setActiveKioskGateId(null);
      toast("Đã tắt cổng chấm công.", "info");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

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
      const updatedPeriods = await api.listTimesheetPeriods();
      setPeriods(updatedPeriods);
      toast("Đã chạy đối soát bảng công từ lịch công bố & sự kiện chấm công.", "success");
      await loadPeriodDetail(selectedPeriod.id);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const submitReview = async () => {
    if (!selectedPeriod) return;
    setBusy(true);
    try {
      const updated = await api.submitTimesheetReview(selectedPeriod.id, selectedPeriod.revision);
      updatePeriodInState(updated);
      toast("Đã gửi bảng công lên Chờ HR duyệt (REVIEW).", "success");
      await loadPeriodDetail(selectedPeriod.id);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const returnPeriod = async () => {
    if (!selectedPeriod) return;
    if (!returnReasonInput.trim()) {
      toast("Vui lòng nhập lý do trả lại kỳ bảng công.", "error");
      return;
    }
    setBusy(true);
    try {
      const updated = await api.returnTimesheetPeriod(selectedPeriod.id, selectedPeriod.revision, returnReasonInput.trim());
      updatePeriodInState(updated);
      setReturnReasonInput("");
      toast("Đã trả lại bảng công về trạng thái Nháp (OPEN).", "info");
      await loadPeriodDetail(selectedPeriod.id);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const approvePeriod = async () => {
    if (!selectedPeriod) return;
    setBusy(true);
    try {
      const updated = await api.approveTimesheetPeriod(selectedPeriod.id, selectedPeriod.revision);
      updatePeriodInState(updated);
      toast("Đã duyệt bảng công (APPROVED).", "success");
      await loadPeriodDetail(selectedPeriod.id);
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
      const updated = await api.lockTimesheetPeriod(selectedPeriod.id, selectedPeriod.revision);
      updatePeriodInState(updated);
      toast("Đã khóa bảng công (LOCKED). Có thể chuyển sang tính lương tháng.", "success");
      await loadPeriodDetail(selectedPeriod.id);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const confirmEntry = async (entryId: string, approveOt = false) => {
    setBusy(true);
    try {
      const note = entryNotes[entryId]?.trim();
      await api.confirmAttendanceEntry(entryId, { note: note || undefined, approve_ot: approveOt });
      toast(approveOt ? "Đã xác nhận OT thực tế." : "Đã xác nhận dòng chấm công.", "success");
      if (selectedId) await loadPeriodDetail(selectedId);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const decideAdj = async (adjId: string, approved: boolean) => {
    const note = adjNotes[adjId]?.trim();
    if (!approved && !note) {
      toast("Vui lòng nhập lý do khi từ chối giải trình.", "error");
      return;
    }
    setBusy(true);
    try {
      await api.decideAttendanceAdjustment(adjId, approved, note || undefined);
      toast(approved ? "Đã duyệt giải trình & cập nhật công." : "Đã từ chối giải trình.", "info");
      if (selectedId) await loadPeriodDetail(selectedId);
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
                Tháng {p.period_month.slice(0, 7)} ({PERIOD_STATUS_LABEL[p.status] ?? p.status})
              </option>
            ))}
          </select>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => selectedId && void loadPeriodDetail(selectedId)}>
            <RefreshCw size={14} /> Làm mới kỳ
          </button>
          {selectedPeriod && filteredEntries.length > 0 && (
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() =>
                downloadCsv(
                  `bang-cong-${selectedPeriod.period_month.slice(0, 7)}.csv`,
                  [
                    "Nhân viên",
                    "Ngày công",
                    "Giờ vào thực tế",
                    "Giờ ra thực tế",
                    "Phút thực làm",
                    "Phút thường",
                    "Phút đêm",
                    "OT chờ duyệt (phút)",
                    "Ngoại lệ",
                    "Rủi ro GPS",
                    "Cờ gian lận",
                  ],
                  filteredEntries.map((e) => [
                    empName(e.employee_id),
                    e.work_date,
                    e.check_in_at ? fmtDateTime(e.check_in_at) : "",
                    e.check_out_at ? fmtDateTime(e.check_out_at) : "",
                    e.actual_worked_minutes,
                    e.regular_minutes,
                    e.night_minutes,
                    e.pending_ot_minutes,
                    e.anomaly_code ?? "",
                    e.risk_level ?? "LOW",
                    (e.fraud_flags ?? []).join(" | "),
                  ]),
                )
              }
            >
              <Download size={14} /> Xuất CSV
            </button>
          )}
        </div>
      </div>

      {isHR && (
        <section className="panel" aria-label="Cấu hình khuôn viên chấm công">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Khuôn viên chấm công</h2>
              <p className="panel-sub">
                {geofence ? `Đang áp dụng: ${geofence.name}` : "Chưa cấu hình. Nhân viên chưa thể check-in."}{" "}
                {geofence?.boundary ? "Đang kiểm tra vị trí theo đường bao khuôn viên." : "Nhập tâm khuôn viên và bán kính theo mét."}
              </p>
            </div>
          </div>
          <form className="panel-body geofence-form" onSubmit={saveGeofence}>
            <label>
              Tên xưởng
              <input className="input" required value={site.name} onChange={(e) => setSite({ ...site, name: e.target.value })} />
            </label>
            {!geofence?.boundary && (
              <>
                <label>
                  Vĩ độ
                  <input className="input" type="number" step="any" min="-90" max="90" required value={site.latitude} onChange={(e) => setSite({ ...site, latitude: e.target.value })} />
                </label>
                <label>
                  Kinh độ
                  <input className="input" type="number" step="any" min="-180" max="180" required value={site.longitude} onChange={(e) => setSite({ ...site, longitude: e.target.value })} />
                </label>
                <label>
                  Bán kính (m)
                  <input className="input" type="number" min="30" max="2000" required value={site.radius_m} onChange={(e) => setSite({ ...site, radius_m: e.target.value })} />
                </label>
              </>
            )}
            <label>
              Sai số GPS tối đa (m)
              <input className="input" type="number" min="10" max="500" required value={site.max_accuracy_m} onChange={(e) => setSite({ ...site, max_accuracy_m: e.target.value })} />
            </label>
            <label>
              Dung sai biên trong xưởng (m)
              <input className="input" type="number" min="0" max="100" required value={site.edge_tolerance_m} onChange={(e) => setSite({ ...site, edge_tolerance_m: e.target.value })} />
            </label>
            <label>
              Kiểm tra Wi-Fi xưởng (IP)
              <select
                className="select"
                value={site.network_mode}
                onChange={(e) => setSite({ ...site, network_mode: e.target.value as GeofenceNetworkMode })}
              >
                <option value="OFF">Tắt</option>
                <option value="SIGNAL">Cảnh báo rủi ro (SIGNAL)</option>
                <option value="STRICT">Bắt buộc đúng IP xưởng (STRICT)</option>
              </select>
            </label>
            <label style={{ gridColumn: "1 / -1" }}>
              Dải IP / CIDR Wi-Fi xưởng (phân tách dấu phẩy, VD: 203.162.4.190/32, 10.0.0.0/8)
              <input
                className="input"
                placeholder="Để trống nếu chưa giới hạn IP"
                value={site.allowed_cidrs}
                onChange={(e) => setSite({ ...site, allowed_cidrs: e.target.value })}
              />
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="checkbox"
                checked={site.require_gate_qr}
                onChange={(e) => setSite({ ...site, require_gate_qr: e.target.checked })}
              />
              Bắt buộc quét QR động tại cổng
            </label>
            <label>
              Chu kỳ đổi QR (giây)
              <input
                className="input"
                type="number"
                min="15"
                max="120"
                required
                value={site.qr_window_seconds}
                onChange={(e) => setSite({ ...site, qr_window_seconds: e.target.value })}
              />
            </label>
            {!geofence?.boundary && (
              <button type="button" className="btn btn--secondary" onClick={useCurrentLocation}>
                Lấy vị trí hiện tại
              </button>
            )}
            <button type="submit" className="btn btn--primary" disabled={busy}>
              Lưu khuôn viên
            </button>
            {captureAccuracy !== null && (
              <p style={{ gridColumn: "1 / -1", fontSize: 12.5, color: captureAccuracy > 30 ? "var(--warn, #b45309)" : "var(--ink-muted)" }}>
                Sai số tọa độ vừa lấy: <strong>{captureAccuracy} m</strong>
                {captureAccuracy > 30 && " — Sai số lớn (> 30 m), khuyến nghị đối chiếu tọa độ trên bản đồ trước khi lưu."}
              </p>
            )}
          </form>
        </section>
      )}

      {canViewGateKiosk && (
        <section className="panel" aria-label="Cổng chấm công và QR động" style={{ marginBottom: 14 }}>
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Cổng chấm công & Kiosk QR động</h2>
              <p className="panel-sub">
                Mã QR động đổi liên tục theo chu kỳ HMAC-SHA256 để chống giả lập GPS từ xa.
              </p>
            </div>
          </div>
          <div className="panel-body" style={{ display: "grid", gap: 12 }}>
            {isHR && (
              <form onSubmit={createGate} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input
                  className="input"
                  style={{ width: 160 }}
                  placeholder="Mã cổng (VD: GATE-A)"
                  value={newGateCode}
                  onChange={(e) => setNewGateCode(e.target.value)}
                  required
                />
                <input
                  className="input"
                  style={{ flex: "1 1 220px" }}
                  placeholder="Tên cổng (VD: Cổng chính xưởng 1)"
                  value={newGateName}
                  onChange={(e) => setNewGateName(e.target.value)}
                  required
                />
                <button type="submit" className="btn btn--secondary btn--sm" disabled={busy || !geofence}>
                  <Plus size={14} /> Thêm cổng QR
                </button>
              </form>
            )}
            {gates.length === 0 ? (
              <p style={{ fontSize: 13, color: "var(--ink-muted)" }}>Chưa có cổng chấm công QR nào đang hoạt động.</p>
            ) : (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {gates.map((g) => (
                  <div
                    key={g.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "6px 10px",
                      border: "1px solid var(--line)",
                      borderRadius: 8,
                    }}
                  >
                    <strong>{g.gate_code}</strong>
                    <span style={{ fontSize: 13, color: "var(--ink-muted)" }}>{g.name}</span>
                    <button
                      type="button"
                      className={activeKioskGateId === g.id ? "btn btn--primary btn--sm" : "btn btn--secondary btn--sm"}
                      onClick={() => setActiveKioskGateId(activeKioskGateId === g.id ? null : g.id)}
                    >
                      <QrCode size={14} /> {activeKioskGateId === g.id ? "Ẩn Kiosk" : "Hiện QR động"}
                    </button>
                    {isHR && (
                      <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => deactivateGate(g.id)} title="Tắt cổng">
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            {kioskQr && (
              <div
                style={{
                  padding: 14,
                  border: "1px dashed var(--line)",
                  borderRadius: 10,
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 12,
                }}
              >
                <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
                  <QrCodeSvg value={kioskQr.qr_token} size={148} />
                  <div>
                    <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                      Kiosk cổng <strong>{kioskQr.gate_code}</strong> ({kioskQr.gate_name}) · Đổi mã sau{" "}
                      <strong className="tabular">{kioskRemainingSec}s</strong>
                    </div>
                    <div style={{ fontFamily: "var(--font-mono)", fontSize: 15, fontWeight: 600, marginTop: 4 }}>
                      {kioskQr.qr_token}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => {
                    void navigator.clipboard?.writeText(kioskQr.qr_token);
                    toast("Đã sao chép mã QR động.", "success");
                  }}
                >
                  <Copy size={14} /> Sao chép mã
                </button>
              </div>
            )}
          </div>
        </section>
      )}

      {selectedPeriod && (
        <section className="panel" style={{ marginBottom: 14 }}>
          <div className="panel-body" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Badge tone={selectedPeriod.status === "LOCKED" ? "ok" : selectedPeriod.status === "APPROVED" ? "accent" : "warn"}>
              {PERIOD_STATUS_LABEL[selectedPeriod.status] ?? selectedPeriod.status}
            </Badge>
            {selectedPeriod.return_reason && (
              <Badge tone="danger">Lý do trả lại: {selectedPeriod.return_reason}</Badge>
            )}
            {isHR && selectedPeriod.status !== "LOCKED" && (
              <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={reconcile}>
                Chạy đối soát bảng công
              </button>
            )}
            {canSubmitReview && selectedPeriod.status === "OPEN" && (
              <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={submitReview}>
                <Send size={14} /> Gửi HR duyệt
              </button>
            )}
            {isHR && selectedPeriod.status === "REVIEW" && (
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={busy || (readiness ? !readiness.can_approve : false)}
                title={readiness && !readiness.can_approve ? readiness.blockers.map((b) => b.message).join(" ") : undefined}
                onClick={approvePeriod}
              >
                <Check size={14} /> HR Duyệt bảng công
              </button>
            )}
            {isHR && (selectedPeriod.status === "REVIEW" || selectedPeriod.status === "APPROVED") && (
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input
                  className="input"
                  style={{ width: 220 }}
                  placeholder="Lý do trả lại (nếu chưa đạt)"
                  value={returnReasonInput}
                  onChange={(e) => setReturnReasonInput(e.target.value)}
                />
                <button type="button" className="btn btn--danger btn--sm" disabled={busy} onClick={returnPeriod}>
                  <RotateCcw size={14} /> Trả lại
                </button>
              </div>
            )}
            {isHR && selectedPeriod.status === "APPROVED" && (
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={busy || (readiness ? !readiness.can_lock : false)}
                title={readiness && !readiness.can_lock ? readiness.blockers.map((b) => b.message).join(" ") : undefined}
                onClick={lockPeriod}
              >
                <Lock size={14} /> Khóa bảng công (LOCKED)
              </button>
            )}
          </div>
          {canReadTotals && readiness && selectedPeriod.status !== "LOCKED" && (
            <div
              className="panel-body"
              style={{
                borderTop: "1px solid var(--line)",
                display: "grid",
                gap: 10,
                background: readiness.blockers.length > 0 ? "rgba(245, 158, 11, 0.06)" : "rgba(16, 185, 129, 0.06)",
              }}
            >
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => setAnomalyFilter(readiness.unresolved_anomalies_count > 0 ? "UNRESOLVED" : "ALL")}
                >
                  <AlertTriangle size={14} /> Ngoại lệ chưa xử lý: <strong>{readiness.unresolved_anomalies_count}</strong>
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => setAnomalyFilter(readiness.pending_ot_entries_count > 0 ? "PENDING_OT" : "ALL")}
                >
                  <Clock size={14} /> OT chờ xác nhận: <strong>{readiness.pending_ot_entries_count} ca ({fmtMinutes(readiness.pending_ot_minutes)})</strong>
                </button>
                {(readiness.unconfirmed_high_risk_count ?? 0) > 0 && (
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    onClick={() => setAnomalyFilter("FRAUD_RISK")}
                  >
                    <ShieldAlert size={14} /> Rủi ro GPS HIGH: <strong>{readiness.unconfirmed_high_risk_count}</strong>
                  </button>
                )}
                <Badge tone={readiness.pending_adjustments_count > 0 ? "warn" : "neutral"}>
                  Giải trình chờ duyệt: {readiness.pending_adjustments_count}
                </Badge>
                {readiness.is_stale && <Badge tone="danger">Cần chạy đối soát lại</Badge>}
              </div>
              {readiness.blockers.length > 0 ? (
                <div style={{ display: "grid", gap: 4, fontSize: 13 }}>
                  <strong style={{ color: "var(--text-1)" }}>Điều kiện chưa đạt để HR duyệt / khóa kỳ:</strong>
                  <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text-2)", display: "grid", gap: 2 }}>
                    {readiness.blockers.map((b) => (
                      <li key={b.code}>{b.message}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: "var(--ok, #059669)" }}>
                  <CheckCircle2 size={15} />
                  <span>Kỳ công đã sạch ngoại lệ và OT — sẵn sàng để HR duyệt và khóa.</span>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap", alignItems: "center" }}>
        <select className="select" style={{ width: "auto" }} value={teamFilter} onChange={(e) => setTeamFilter(e.target.value)}>
          <option value="">Tất cả tổ</option>
          {teams.map((t) => (
            <option key={t.id} value={t.id}>
              {t.code} · {t.name}
            </option>
          ))}
        </select>
        <select
          className="select"
          style={{ width: "auto" }}
          value={empFilter}
          onChange={(e) => {
            setEmpFilter(e.target.value);
            setDrillEmpId("");
          }}
        >
          <option value="">Tất cả nhân viên</option>
          {employees.map((emp) => (
            <option key={emp.id} value={emp.id}>
              {emp.code} · {emp.name}
            </option>
          ))}
        </select>
        <select
          className="select"
          style={{ width: "auto" }}
          value={anomalyFilter}
          onChange={(e) => setAnomalyFilter(e.target.value as typeof anomalyFilter)}
        >
          <option value="ALL">Tất cả dòng công</option>
          <option value="UNRESOLVED">Còn ngoại lệ chưa xử lý</option>
          <option value="PENDING_OT">Có OT chờ xác nhận</option>
          <option value="ANOMALY">Có ngoại lệ</option>
          <option value="FRAUD_RISK">Cảnh báo rủi ro GPS (MEDIUM/HIGH)</option>
        </select>
        {drillEmpId && (
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => setDrillEmpId("")}>
            Bỏ lọc drill-down ({empName(drillEmpId)})
          </button>
        )}
      </div>

      {error && <ErrorPanel message={error} onRetry={() => void loadCatalog()} />}

      {loading ? (
        <LoadingPanel rows={5} />
      ) : (
        <>
          {canReadTotals && (
            <section className="panel" style={{ marginBottom: 16 }}>
              <div className="panel-head">
                <h2 className="panel-title">Tổng hợp công theo nhân viên ({filteredLines.length}) — bấm để xem từng ca</h2>
              </div>
              {filteredLines.length === 0 ? (
                <EmptyPanel title="Chưa có dữ liệu tổng hợp" description="Nhấn Chạy đối soát bảng công để tổng hợp từ lịch công bố & chấm công." />
              ) : (
                filteredLines.map((ln) => {
                  const approvedOt =
                    ln.ot_weekday_minutes +
                    ln.ot_weekend_minutes +
                    ln.ot_holiday_minutes +
                    ln.ot_night_weekday_minutes +
                    ln.ot_night_weekend_minutes +
                    ln.ot_night_holiday_minutes;
                  return (
                    <div
                      key={ln.id}
                      className="panel-row"
                      style={{ flexWrap: "wrap", cursor: "pointer" }}
                      onClick={() => setDrillEmpId((prev) => (prev === ln.employee_id ? "" : ln.employee_id))}
                    >
                      <strong>{empName(ln.employee_id)}</strong>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <Badge tone="neutral">Chuẩn: {fmtMinutes(ln.standard_minutes)}</Badge>
                        <Badge tone="ok">Thường: {fmtMinutes(ln.regular_minutes)}</Badge>
                        <Badge tone="accent">Đêm: {fmtMinutes(ln.night_minutes)}</Badge>
                        {ln.paid_leave_minutes > 0 && <Badge tone="neutral">Nghỉ lương: {fmtMinutes(ln.paid_leave_minutes)}</Badge>}
                        <Badge tone="ok">OT duyệt: {fmtMinutes(approvedOt)}</Badge>
                        {ln.pending_ot_minutes > 0 && <Badge tone="warn">OT chờ: {fmtMinutes(ln.pending_ot_minutes)}</Badge>}
                        {ln.unresolved_anomalies > 0 && <Badge tone="danger">{ln.unresolved_anomalies} ngoại lệ</Badge>}
                      </div>
                    </div>
                  );
                })
              )}
            </section>
          )}

          <section className="panel" style={{ marginBottom: 16 }}>
            <div className="panel-head">
              <h2 className="panel-title">
                Chi tiết công theo ca ({filteredEntries.length})
                {drillEmpId ? ` · ${empName(drillEmpId)}` : ""}
              </h2>
            </div>
            {filteredEntries.length === 0 ? (
              <div className="panel-body" style={{ color: "var(--text-3)", fontSize: 13 }}>
                Không có dòng ca phù hợp bộ lọc.
              </div>
            ) : (
              filteredEntries.map((e) => {
                const approvedOt =
                  e.ot_weekday_minutes +
                  e.ot_weekend_minutes +
                  e.ot_holiday_minutes +
                  e.ot_night_weekday_minutes +
                  e.ot_night_weekend_minutes +
                  e.ot_night_holiday_minutes;
                return (
                  <div key={e.id} className="panel-row" style={{ flexWrap: "wrap", gap: 10 }}>
                    <div>
                      <strong>{empName(e.employee_id)}</strong> · <span className="tabular">{e.work_date}</span>{" "}
                      {e.anomaly_code ? (
                        <Badge tone={e.anomaly_resolved ? "ok" : "warn"}>{e.anomaly_code}</Badge>
                      ) : (
                        <Badge tone="ok">Hợp lệ</Badge>
                      )}
                      {e.risk_level && e.risk_level !== "LOW" && (
                        <>
                          {" "}
                          <Badge tone={e.risk_level === "HIGH" ? "danger" : "warn"}>
                            <ShieldAlert size={11} style={{ marginRight: 4 }} />
                            GPS {e.risk_level} ({e.risk_score ?? 0}){e.fraud_flags && e.fraud_flags.length > 0 ? `: ${e.fraud_flags.join(", ")}` : ""}
                          </Badge>
                        </>
                      )}
                      <div className="tabular" style={{ fontSize: 12, color: "var(--text-2)" }}>
                        Lịch: {e.scheduled_start_at && e.scheduled_end_at ? `${fmtDateTime(e.scheduled_start_at)} → ${fmtDateTime(e.scheduled_end_at)}` : "Ngoài lịch"} · Thực tế:{" "}
                        {e.check_in_at ? fmtDateTime(e.check_in_at) : "Thiếu"} → {e.check_out_at ? fmtDateTime(e.check_out_at) : "Thiếu"}
                      </div>
                      <div className="tabular" style={{ fontSize: 12, color: "var(--text-3)" }}>
                        Công: {fmtMinutes(e.actual_worked_minutes)} · Nghỉ: {e.break_minutes}p
                        {e.pending_ot_minutes > 0 && !e.ot_approved ? ` · OT chờ duyệt: ${fmtMinutes(e.pending_ot_minutes)}` : ""}
                        {approvedOt > 0 ? ` · OT đã duyệt: ${fmtMinutes(approvedOt)}` : ""}
                        {e.confirmed_by_lead_role === "SHIFT_LEAD" && " · Trưởng ca đã xác nhận"}
                        {e.confirmed_by_lead_role === "TEAM_LEAD" && " · Tổ trưởng đã xác nhận"}
                        {e.confirmed_by_lead_id && !e.confirmed_by_lead_role && " · Đã xác nhận công"}
                        {e.confirmed_by_manager_id ? " · Quản lý đã xác nhận" : ""}
                        {e.resolution_note ? ` · Ghi chú: ${e.resolution_note}` : ""}
                      </div>
                    </div>
                    {canConfirm &&
                      selectedPeriod?.status !== "LOCKED" &&
                      (!e.anomaly_resolved ||
                        (e.pending_ot_minutes > 0 && !e.ot_approved) ||
                        (e.risk_level === "HIGH" && !e.confirmed_by_manager_id)) && (
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                        <input
                          className="input"
                          style={{ width: 170 }}
                          placeholder="Ghi chú xác nhận"
                          value={entryNotes[e.id] ?? ""}
                          onChange={(ev) => setEntryNotes((prev) => ({ ...prev, [e.id]: ev.target.value }))}
                        />
                        {(!e.anomaly_resolved || !e.confirmed_by_lead_id) && (
                          <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => confirmEntry(e.id, false)}>
                            <Check size={14} /> Xác nhận công
                          </button>
                        )}
                        {user?.role === "manager" && e.pending_ot_minutes > 0 && !e.ot_approved && (
                          <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={() => confirmEntry(e.id, true)}>
                            <Check size={14} /> Duyệt OT thực tế
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </section>

          <section className="panel" style={{ marginBottom: 16 }}>
            <div className="panel-head">
              <h2 className="panel-title">Yêu cầu giải trình chấm công ({adjustments.length})</h2>
            </div>
            {adjustments.length === 0 ? (
              <div className="panel-body" style={{ color: "var(--text-3)", fontSize: 13 }}>
                Chưa có yêu cầu giải trình nào.
              </div>
            ) : (
              adjustments.map((a) => (
                <div key={a.id} className="panel-row" style={{ flexWrap: "wrap", gap: 10 }}>
                  <div>
                    <strong>{empName(a.employee_id)}</strong> · {a.work_date} — {a.reason}
                    {a.is_post_lock && <Badge tone="accent">Điều chỉnh sau khóa</Badge>}
                    {(a.requested_check_in || a.requested_check_out) && (
                      <div className="tabular" style={{ fontSize: 12, color: "var(--text-2)" }}>
                        Đề nghị: Vào {a.requested_check_in ? fmtDateTime(a.requested_check_in) : "—"} · Ra{" "}
                        {a.requested_check_out ? fmtDateTime(a.requested_check_out) : "—"}
                      </div>
                    )}
                    {a.is_post_lock && a.status === "APPROVED" && (
                      <div style={{ fontSize: 12, color: "var(--text-3)" }}>
                        Chênh lệch đã ghi nhận: {a.delta_regular_minutes}p thường / {a.delta_ot_minutes}p OT
                      </div>
                    )}
                    {a.review_note && <div style={{ fontSize: 12, color: "var(--text-3)" }}>Ghi chú duyệt: {a.review_note}</div>}
                  </div>
                  <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    <Badge tone={a.status === "APPROVED" ? "ok" : a.status === "REJECTED" ? "danger" : "warn"}>{a.status}</Badge>
                    {a.status === "PENDING" && (isHR || user?.role === "manager") && (
                      <>
                        <input
                          className="input"
                          style={{ width: 170 }}
                          placeholder="Ghi chú / lý do từ chối"
                          value={adjNotes[a.id] ?? ""}
                          onChange={(ev) => setAdjNotes((prev) => ({ ...prev, [a.id]: ev.target.value }))}
                        />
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

          {history.length > 0 && (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">Lịch sử trạng thái kỳ công ({history.length})</h2>
              </div>
              {history.map((h) => (
                <div key={h.id} className="panel-row">
                  <div>
                    <Badge tone="neutral">{h.action}</Badge>{" "}
                    <span>
                      {h.from_status ?? "—"} → <strong>{h.to_status}</strong>
                    </span>
                    {h.note && <span style={{ color: "var(--text-2)", fontSize: 12.5 }}> · {h.note}</span>}
                  </div>
                  <span className="tabular" style={{ fontSize: 12, color: "var(--text-3)" }}>
                    {fmtDateTime(h.created_at)}
                  </span>
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </>
  );
}

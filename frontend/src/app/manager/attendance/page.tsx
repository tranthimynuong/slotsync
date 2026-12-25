"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, Clock, Download, Lock, Plus, RefreshCw, RotateCcw, Send, ShieldAlert, X } from "lucide-react";
import {
  api,
  type AttendanceAdjustment,
  type AttendanceEntry,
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
  const canSubmitReview = canConfirm;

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
  const [calendarSelection, setCalendarSelection] = useState("");

  const [newMonth, setNewMonth] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  });
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Load periods, employees and teams once; period switches only reload detail.
  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setError(null);
    try {
      const [ps, emps, ts] = await Promise.all([
        api.listTimesheetPeriods(),
        api.employeeDirectory(),
        api.teams(),
      ]);
      setPeriods(ps);
      setEmployees(emps.items);
      setTeams(ts.items);
      setSelectedId((prev) => (prev && ps.some((p) => p.id === prev) ? prev : ps[0]?.id ?? ""));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCatalogLoading(false);
    }
  }, []);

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
  const attendanceOverview = useMemo(() => {
    if (!selectedPeriod) return null;
    const monthKey = selectedPeriod.period_month.slice(0, 7);
    const [year, month] = monthKey.split("-").map(Number);
    if (!year || !month || month > 12) return null;
    const periodEntries = entries.filter((entry) => entry.period_id === selectedPeriod.id && entry.work_date.startsWith(monthKey));
    const periodAdjustments = adjustments.filter((adjustment) => adjustment.period_id === selectedPeriod.id);
    const rejectedIds = new Set(periodAdjustments.filter((adjustment) => adjustment.status === "REJECTED" && adjustment.entry_id).map((adjustment) => adjustment.entry_id));
    const approvedIds = new Set(periodAdjustments.filter((adjustment) => adjustment.status === "APPROVED" && adjustment.entry_id).map((adjustment) => adjustment.entry_id));
    const isRisk = (entry: AttendanceEntry) => entry.risk_level === "MEDIUM" || entry.risk_level === "HIGH" || Boolean(entry.fraud_flags?.length) || Boolean(entry.anomaly_code?.includes("OUTSIDE"));
    const days = Array.from({ length: new Date(year, month, 0).getDate() }, (_, index) => {
      const date = `${monthKey}-${String(index + 1).padStart(2, "0")}`;
      const dailyEntries = periodEntries.filter((entry) => entry.work_date.slice(0, 10) === date);
      let ok = 0;
      let exception = 0;
      let failed = 0;
      for (const entry of dailyEntries) {
        if (rejectedIds.has(entry.id) || entry.anomaly_code?.includes("MISSING_CHECK") || entry.anomaly_code?.includes("ERROR")) failed++;
        else if (entry.anomaly_code || entry.late_minutes > 0 || entry.early_leave_minutes > 0 || isRisk(entry)) exception++;
        else if (entry.check_in_at && entry.check_out_at) ok++;
        else failed++;
      }
      return { date, day: index + 1, total: dailyEntries.length, ok, exception, failed };
    });
    const distribution = [
      { label: "Đi muộn / Về sớm", count: periodEntries.filter((entry) => entry.late_minutes > 0 || entry.early_leave_minutes > 0).length, color: "var(--heat)" },
      { label: "Thiếu check-out", count: periodEntries.filter((entry) => entry.anomaly_code?.includes("MISSING_CHECK_OUT") || Boolean(entry.check_in_at && !entry.check_out_at)).length, color: "var(--danger)" },
      { label: "Rủi ro gian lận / Ngoài vùng", count: periodEntries.filter(isRisk).length, color: "var(--heat)" },
      { label: "Đã xác nhận", count: periodEntries.filter((entry) => entry.confirmed_by_lead_id || entry.confirmed_by_manager_id || entry.anomaly_resolved || approvedIds.has(entry.id)).length, color: "var(--primary)" },
    ];
    return { monthKey, days, offset: (new Date(year, month - 1, 1).getDay() + 6) % 7, total: periodEntries.length, distribution };
  }, [selectedPeriod, entries, adjustments]);
  const selectedCalendarDay = attendanceOverview?.days.find((day) => day.date === calendarSelection);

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

  const createPeriod = async () => {
    if (busy) return;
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

  const bulkConfirmFiltered = async (approveOt: boolean) => {
    const targets = filteredEntries.filter(
      (e) => !e.anomaly_resolved || (approveOt && e.pending_ot_minutes > 0 && !e.ot_approved),
    );
    if (targets.length === 0) return;
    if (busy) return;
    setBusy(true);
    try {
      for (const e of targets) {
        await api.confirmAttendanceEntry(e.id, {
          note: entryNotes[e.id]?.trim() || "Xác nhận hàng loạt theo bộ lọc",
          approve_ot: approveOt && e.pending_ot_minutes > 0 && !e.ot_approved,
        });
      }
      toast(`Đã xác nhận ${targets.length} dòng chấm công.`, "success");
      if (selectedId) await loadPeriodDetail(selectedId);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const reconcile = async () => {
    if (!selectedPeriod) return;
    if (busy) return;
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
    if (busy) return;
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
    if (busy) return;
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
    if (busy) return;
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
    if (busy) return;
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
    if (busy) return;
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
    if (busy) return;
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
          {selectedPeriod && attendanceOverview && !error && (
            <section aria-labelledby="attendance-overview-title" style={{ marginBottom: 16 }}>
              <h2 id="attendance-overview-title" className="panel-title" style={{ marginBottom: 12 }}>Lịch chấm công tháng & Phân bố ngoại lệ</h2>
              <div className="attendance-overview-grid">
                <div className="panel">
                  <div className="panel-head" style={{ flexWrap: "wrap", gap: 8 }}>
                    <div>
                      <h3 className="panel-title">Tháng {attendanceOverview.monthKey.slice(5)} / {attendanceOverview.monthKey.slice(0, 4)}</h3>
                      <p className="panel-sub">{attendanceOverview.total.toLocaleString("vi-VN")} dòng công trong kỳ · Chọn ngày để xem trạng thái</p>
                    </div>
                    <Badge tone="accent">{PERIOD_STATUS_LABEL[selectedPeriod.status]}</Badge>
                  </div>
                  <div className="panel-body">
                    <div className="attendance-legend">
                      {[{ label: "Đúng giờ", color: "var(--ok)" }, { label: "Ngoại lệ", color: "var(--heat)" }, { label: "Bị từ chối / Lỗi", color: "var(--danger)" }].map((item) => (
                        <span key={item.label}><i style={{ background: item.color }} />{item.label}</span>
                      ))}
                    </div>
                    <div className="attendance-month" aria-label={`Lịch chấm công ${attendanceOverview.monthKey}`}>
                      {["T2", "T3", "T4", "T5", "T6", "T7", "CN"].map((day) => <span key={day} className="attendance-weekday">{day}</span>)}
                      {Array.from({ length: attendanceOverview.offset }, (_, index) => <span key={`blank-${index}`} aria-hidden="true" />)}
                      {attendanceOverview.days.map((day) => (
                        <button
                          type="button"
                          key={day.date}
                          className={`attendance-day${selectedCalendarDay?.date === day.date ? " attendance-day--selected" : ""}`}
                          aria-pressed={selectedCalendarDay?.date === day.date}
                          aria-label={`Ngày ${day.day}: ${day.total} dòng công, ${day.ok} đúng giờ, ${day.exception} ngoại lệ, ${day.failed} bị từ chối hoặc lỗi`}
                          onClick={() => setCalendarSelection((previous) => previous === day.date ? "" : day.date)}
                        >
                          <strong className="tabular-nums">{day.day}</strong>
                          <span className="attendance-day-count tabular-nums">{day.total > 0 ? `${day.total} lượt` : "—"}</span>
                          <span className="attendance-day-dots" aria-hidden="true">
                            {day.ok > 0 && <i style={{ background: "var(--ok)" }} />}
                            {day.exception > 0 && <i style={{ background: "var(--heat)" }} />}
                            {day.failed > 0 && <i style={{ background: "var(--danger)" }} />}
                          </span>
                        </button>
                      ))}
                    </div>
                    <div className="attendance-day-summary" aria-live="polite">
                      {selectedCalendarDay ? <><strong>Ngày {selectedCalendarDay.day}</strong><span>{selectedCalendarDay.ok} đúng giờ · {selectedCalendarDay.exception} ngoại lệ · {selectedCalendarDay.failed} bị từ chối / lỗi</span><button type="button" className="btn btn--secondary btn--sm" onClick={() => setCalendarSelection("")}>Bỏ chọn</button></> : <span>{attendanceOverview.total > 0 ? "Mỗi lượt tương ứng một dòng công theo ca." : "Chưa có dữ liệu chấm công trong tháng này."}</span>}
                    </div>
                  </div>
                </div>
                <div className="panel">
                  <div className="panel-head"><div><h3 className="panel-title">Phân bố ngoại lệ trong kỳ</h3><p className="panel-sub">Toàn bộ dữ liệu của kỳ đang chọn</p></div></div>
                  <div className="panel-body" style={{ display: "grid", gap: 24 }}>
                    {attendanceOverview.distribution.map((item) => {
                      const percentage = attendanceOverview.total > 0 ? item.count / attendanceOverview.total * 100 : 0;
                      return (
                        <div key={item.label}>
                          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 9, fontSize: 13 }}><span>{item.label}</span><strong className="tabular-nums">{item.count.toLocaleString("vi-VN")} <span style={{ color: "var(--text-3)", fontWeight: 400 }}>· {percentage.toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%</span></strong></div>
                          <div role="progressbar" aria-label={item.label} aria-valuemin={0} aria-valuemax={attendanceOverview.total || 1} aria-valuenow={item.count} style={{ height: 8, borderRadius: 99, background: "var(--track)", overflow: "hidden" }}><div style={{ width: `${percentage}%`, height: "100%", borderRadius: 99, background: item.color }} /></div>
                        </div>
                      );
                    })}
                    <p className="panel-sub">Tỷ lệ trên {attendanceOverview.total.toLocaleString("vi-VN")} dòng công. Một dòng có thể thuộc nhiều nhóm; xác nhận không xóa dấu hiệu ngoại lệ.</p>
                  </div>
                </div>
              </div>
            </section>
          )}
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
            <div className="panel-head" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <h2 className="panel-title">
                Chi tiết công theo ca ({filteredEntries.length})
                {drillEmpId ? ` · ${empName(drillEmpId)}` : ""}
              </h2>
              {canConfirm && selectedPeriod?.status !== "LOCKED" && filteredEntries.some((e) => !e.anomaly_resolved || (e.pending_ot_minutes > 0 && !e.ot_approved)) && (
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={busy}
                  onClick={() => void bulkConfirmFiltered(user?.role === "manager")}
                >
                  <Check size={14} /> Xác nhận tất cả theo bộ lọc
                </button>
              )}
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
      <style jsx>{`
        .tabular-nums { font-variant-numeric: tabular-nums; }
        .attendance-overview-grid { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 16px; align-items: start; }
        .attendance-legend { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 16px; color: var(--text-2); font-size: 11px; }
        .attendance-legend span { display: inline-flex; align-items: center; gap: 5px; }
        .attendance-legend i, .attendance-day-dots i { width: 6px; height: 6px; border-radius: 50%; display: inline-block; flex: none; }
        .attendance-month { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 5px; }
        .attendance-weekday { text-align: center; font-size: 11px; color: var(--text-3); padding-bottom: 7px; }
        .attendance-day { display: flex; flex-direction: column; align-items: flex-start; gap: 5px; min-width: 0; min-height: 76px; padding: 8px; border: 1px solid var(--hairline); border-radius: 8px; background: var(--surface-muted); color: var(--text); cursor: pointer; text-align: left; font-size: 12px; }
        .attendance-day:hover { background: var(--primary-tint); border-color: var(--primary); }
        .attendance-day--selected { background: var(--primary-soft); border-color: var(--primary); box-shadow: inset 0 0 0 1px var(--primary); }
        .attendance-day-count { color: var(--text-3); font-size: 10px; overflow-wrap: anywhere; }
        .attendance-day-dots { display: flex; gap: 4px; min-height: 6px; margin-top: auto; }
        .attendance-day-summary { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-height: 46px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--hairline); color: var(--text-2); font-size: 12px; }
        @media (max-width: 1000px) { .attendance-overview-grid { grid-template-columns: minmax(0, 1fr); } }
        @media (max-width: 480px) { .attendance-month { gap: 3px; } .attendance-day { min-height: 70px; padding: 5px 3px; } .attendance-day-dots { gap: 3px; } .attendance-day-dots i { width: 5px; height: 5px; } }
      `}</style>
    </>
  );
}

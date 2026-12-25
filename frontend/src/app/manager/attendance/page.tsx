"use client";

import { useEffect, useMemo, useState } from "react";
import { Download, Plus, RefreshCw, Upload } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import { downloadCsv } from "@/lib/exportUtils";
import { fmtDateTime } from "@/lib/time";
import { ErrorPanel, LoadingPanel } from "@/components/ui";
import { useAttendanceData } from "./_hooks/useAttendanceData";
import { useAttendanceActions } from "./_hooks/useAttendanceActions";
import { type AnomalyFilter, PERIOD_STATUS_LABEL } from "./_components/attendanceConstants";
import { PeriodWorkflowPanel } from "./_components/PeriodWorkflowPanel";
import { AttendanceOverviewSection } from "./_components/AttendanceOverviewSection";
import { TimesheetLinesPanel } from "./_components/TimesheetLinesPanel";
import { AttendanceEntriesPanel } from "./_components/AttendanceEntriesPanel";
import { AdjustmentsAndHistorySection } from "./_components/AdjustmentsAndHistorySection";
import { FingerprintImportModal } from "./_components/FingerprintImportModal";

export default function ManagerAttendancePage() {
  const { user, toast } = useAuth();
  const isHR = hasPermission(user, "attendance.manage");
  const canConfirm = hasPermission(user, "attendance.confirm");
  const isManager = user?.role === "manager";
  const canReadTotals = isHR || isManager;

  const data = useAttendanceData({ canReadTotals });
  const actions = useAttendanceActions({
    selectedId: data.selectedId,
    selectedPeriod: data.selectedPeriod,
    toast,
    loadPeriodDetail: data.loadPeriodDetail,
    prependPeriod: data.prependPeriod,
    updatePeriodInState: data.updatePeriodInState,
    setPeriods: data.setPeriods,
  });

  const [teamFilter, setTeamFilter] = useState("");
  const [empFilter, setEmpFilter] = useState("");
  const [anomalyFilter, setAnomalyFilter] = useState<AnomalyFilter>("ALL");
  const [drillEmpId, setDrillEmpId] = useState("");
  const [calendarSelection, setCalendarSelection] = useState("");
  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => {
    setCalendarSelection("");
    setDrillEmpId("");
  }, [data.selectedId]);

  const filteredLines = useMemo(() => {
    return data.lines.filter((ln) => {
      const emp = data.empMap.get(ln.employee_id);
      if (teamFilter && emp?.team_id !== teamFilter) return false;
      if (empFilter && ln.employee_id !== empFilter) return false;
      if (anomalyFilter === "UNRESOLVED" && ln.unresolved_anomalies === 0) return false;
      if (anomalyFilter === "PENDING_OT" && ln.pending_ot_minutes === 0) return false;
      return true;
    });
  }, [data.lines, data.empMap, teamFilter, empFilter, anomalyFilter]);

  const filteredEntries = useMemo(() => {
    return data.entries.filter((e) => {
      const emp = data.empMap.get(e.employee_id);
      if (teamFilter && emp?.team_id !== teamFilter) return false;
      if (drillEmpId && e.employee_id !== drillEmpId) return false;
      if (!drillEmpId && empFilter && e.employee_id !== empFilter) return false;
      if (anomalyFilter === "ANOMALY" && !e.anomaly_code) return false;
      if (anomalyFilter === "UNRESOLVED" && (!e.anomaly_code || e.anomaly_resolved)) return false;
      if (anomalyFilter === "PENDING_OT" && (e.pending_ot_minutes === 0 || e.ot_approved)) return false;
      return true;
    });
  }, [data.entries, data.empMap, teamFilter, drillEmpId, empFilter, anomalyFilter]);

  const handleExportCsv = () => {
    if (!data.selectedPeriod || filteredEntries.length === 0) return;
    downloadCsv(
      `bang-cong-${data.selectedPeriod.period_month.slice(0, 7)}.csv`,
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
      ],
      filteredEntries.map((e) => [
        data.empName(e.employee_id),
        e.work_date,
        e.check_in_at ? fmtDateTime(e.check_in_at) : "",
        e.check_out_at ? fmtDateTime(e.check_out_at) : "",
        e.actual_worked_minutes,
        e.regular_minutes,
        e.night_minutes,
        e.pending_ot_minutes,
        e.anomaly_code ?? "",
      ]),
    );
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
              <input
                type="month"
                className="input"
                aria-label="Chọn tháng mở kỳ công"
                style={{ width: 156 }}
                value={actions.newMonth}
                onChange={(e) => actions.setNewMonth(e.target.value)}
              />
              <button type="button" className="btn btn--secondary btn--sm" disabled={actions.busy} onClick={() => void actions.createPeriod()}>
                <Plus size={14} aria-hidden="true" /> Mở kỳ công
              </button>
              <button type="button" className="btn btn--primary btn--sm" onClick={() => setImportOpen(true)}>
                <Upload size={14} aria-hidden="true" /> Nhập CSV vân tay
              </button>
            </>
          )}
          <select
            className="select"
            aria-label="Chọn kỳ bảng công"
            style={{ width: "auto" }}
            value={data.selectedId}
            onChange={(e) => data.setSelectedId(e.target.value)}
          >
            {data.periods.map((p) => (
              <option key={p.id} value={p.id}>
                Tháng {p.period_month.slice(0, 7)} ({PERIOD_STATUS_LABEL[p.status] ?? p.status})
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            disabled={!data.selectedId || data.refreshing}
            onClick={() => data.selectedId && void data.loadPeriodDetail(data.selectedId)}
          >
            <RefreshCw size={14} aria-hidden="true" /> {data.refreshing ? "Đang làm mới..." : "Làm mới kỳ"}
          </button>
          {data.selectedPeriod && filteredEntries.length > 0 && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={handleExportCsv}>
              <Download size={14} aria-hidden="true" /> Xuất CSV
            </button>
          )}
        </div>
      </div>

      {data.selectedPeriod && (
        <PeriodWorkflowPanel
          selectedPeriod={data.selectedPeriod}
          readiness={data.readiness}
          isHR={isHR}
          canSubmitReview={canConfirm}
          canReadTotals={canReadTotals}
          busy={actions.busy}
          returnReasonInput={actions.returnReasonInput}
          onReturnReasonChange={actions.setReturnReasonInput}
          onReconcile={() => void actions.reconcile()}
          onSubmitReview={() => void actions.submitReview()}
          onApprovePeriod={() => void actions.approvePeriod()}
          onReturnPeriod={() => void actions.returnPeriod()}
          onLockPeriod={() => void actions.lockPeriod()}
          onSetAnomalyFilter={setAnomalyFilter}
        />
      )}

      <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap", alignItems: "center" }}>
        <select
          className="select"
          aria-label="Lọc theo tổ"
          style={{ width: "auto" }}
          value={teamFilter}
          onChange={(e) => setTeamFilter(e.target.value)}
        >
          <option value="">Tất cả tổ</option>
          {data.teams.map((t) => (
            <option key={t.id} value={t.id}>
              {t.code} · {t.name}
            </option>
          ))}
        </select>
        <select
          className="select"
          aria-label="Lọc theo nhân viên"
          style={{ width: "auto" }}
          value={empFilter}
          onChange={(e) => {
            setEmpFilter(e.target.value);
            setDrillEmpId("");
          }}
        >
          <option value="">Tất cả nhân viên</option>
          {data.employees.map((emp) => (
            <option key={emp.id} value={emp.id}>
              {emp.code} · {emp.name}
            </option>
          ))}
        </select>
        <select
          className="select"
          aria-label="Lọc theo trạng thái dòng công"
          style={{ width: "auto" }}
          value={anomalyFilter}
          onChange={(e) => setAnomalyFilter(e.target.value as AnomalyFilter)}
        >
          <option value="ALL">Tất cả dòng công</option>
          <option value="UNRESOLVED">Còn ngoại lệ chưa xử lý</option>
          <option value="PENDING_OT">Có OT chờ xác nhận</option>
          <option value="ANOMALY">Có ngoại lệ</option>
        </select>
        {drillEmpId && (
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => setDrillEmpId("")}>
            Bỏ lọc drill-down ({data.empName(drillEmpId)})
          </button>
        )}
      </div>

      {data.error && <ErrorPanel message={data.error} onRetry={() => void data.loadCatalog()} />}

      {data.loading ? (
        <LoadingPanel rows={5} />
      ) : (
        <>
          {data.selectedPeriod && !data.error && (
            <AttendanceOverviewSection
              selectedPeriod={data.selectedPeriod}
              entries={data.entries}
              adjustments={data.adjustments}
              calendarSelection={calendarSelection}
              onSelectDate={setCalendarSelection}
            />
          )}
          {canReadTotals && (
            <TimesheetLinesPanel
              lines={filteredLines}
              drillEmpId={drillEmpId}
              empName={data.empName}
              onToggleDrillEmp={(empId) => setDrillEmpId((prev) => (prev === empId ? "" : empId))}
            />
          )}
          <AttendanceEntriesPanel
            entries={filteredEntries}
            selectedPeriod={data.selectedPeriod}
            drillEmpId={drillEmpId}
            canConfirm={canConfirm}
            isManager={isManager}
            busy={actions.busy}
            entryNotes={actions.entryNotes}
            empName={data.empName}
            onEntryNoteChange={(entryId, note) =>
              actions.setEntryNotes((prev) => ({ ...prev, [entryId]: note }))
            }
            onConfirmEntry={(entryId, approveOt) => void actions.confirmEntry(entryId, approveOt)}
            onBulkConfirmFiltered={(approveOt) => void actions.bulkConfirmFiltered(filteredEntries, approveOt)}
          />
          <AdjustmentsAndHistorySection
            adjustments={data.adjustments}
            history={data.history}
            canDecideAdjustments={canReadTotals}
            busy={actions.busy}
            adjNotes={actions.adjNotes}
            empName={data.empName}
            onAdjNoteChange={(adjId, note) => actions.setAdjNotes((prev) => ({ ...prev, [adjId]: note }))}
            onDecideAdj={(adjId, approved) => void actions.decideAdj(adjId, approved)}
          />
        </>
      )}

      {isHR && (
        <FingerprintImportModal
          open={importOpen}
          onClose={() => setImportOpen(false)}
          employees={data.employees}
          defaultMonth={data.selectedPeriod?.period_month.slice(0, 7)}
          onImported={async (res) => {
            toast(
              `Đã nhập ${res.imported_count} sự kiện chấm công vân tay (bỏ qua trùng: ${res.skipped_duplicates}).`,
              res.errors.length > 0 ? "warning" : "success",
            );
            if (data.selectedId) {
              await data.loadPeriodDetail(data.selectedId);
            }
          }}
        />
      )}
    </>
  );
}

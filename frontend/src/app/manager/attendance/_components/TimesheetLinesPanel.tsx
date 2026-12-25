"use client";

import type { TimesheetLine } from "@/lib/api";
import { fmtMinutes } from "@/lib/time";
import { Badge, EmptyPanel } from "@/components/ui";

interface TimesheetLinesPanelProps {
  lines: TimesheetLine[];
  drillEmpId: string;
  empName: (id: string) => string;
  onToggleDrillEmp: (empId: string) => void;
}

export function TimesheetLinesPanel({
  lines,
  drillEmpId,
  empName,
  onToggleDrillEmp,
}: TimesheetLinesPanelProps) {
  return (
    <section className="panel" style={{ marginBottom: 16 }}>
      <div className="panel-head">
        <h2 className="panel-title">Tổng hợp công theo nhân viên ({lines.length}) — bấm để xem từng ca</h2>
      </div>
      {lines.length === 0 ? (
        <EmptyPanel
          title="Chưa có dữ liệu tổng hợp"
          description="Nhấn Chạy đối soát bảng công để tổng hợp từ lịch công bố & chấm công."
        />
      ) : (
        lines.map((ln, idx) => {
          const approvedOt =
            ln.ot_weekday_minutes +
            ln.ot_weekend_minutes +
            ln.ot_holiday_minutes +
            ln.ot_night_weekday_minutes +
            ln.ot_night_weekend_minutes +
            ln.ot_night_holiday_minutes;
          const isSelected = drillEmpId === ln.employee_id;
          return (
            <button
              key={ln.id}
              type="button"
              className="panel-row"
              aria-pressed={isSelected}
              style={{
                width: "100%",
                textAlign: "left",
                flexWrap: "wrap",
                cursor: "pointer",
                background: isSelected ? "var(--primary-tint)" : "transparent",
                borderTop: idx > 0 ? "1px solid var(--hairline)" : "none",
                borderLeft: "none",
                borderRight: "none",
                borderBottom: "none",
              }}
              onClick={() => onToggleDrillEmp(ln.employee_id)}
            >
              <strong>{empName(ln.employee_id)}</strong>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <Badge tone="neutral">Chuẩn: {fmtMinutes(ln.standard_minutes)}</Badge>
                <Badge tone="ok">Thường: {fmtMinutes(ln.regular_minutes)}</Badge>
                <Badge tone="accent">Đêm: {fmtMinutes(ln.night_minutes)}</Badge>
                {ln.paid_leave_minutes > 0 && (
                  <Badge tone="neutral">Nghỉ lương: {fmtMinutes(ln.paid_leave_minutes)}</Badge>
                )}
                <Badge tone="ok">OT duyệt: {fmtMinutes(approvedOt)}</Badge>
                {ln.pending_ot_minutes > 0 && <Badge tone="warn">OT chờ: {fmtMinutes(ln.pending_ot_minutes)}</Badge>}
                {ln.unresolved_anomalies > 0 && <Badge tone="danger">{ln.unresolved_anomalies} ngoại lệ</Badge>}
              </div>
            </button>
          );
        })
      )}
    </section>
  );
}

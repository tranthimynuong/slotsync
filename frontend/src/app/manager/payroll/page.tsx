"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Calculator, CheckCircle2, CreditCard, Download, Plus, RefreshCw } from "lucide-react";
import {
  api,
  type PayrollPeriod,
  type PayrollRun,
  type Payslip,
  type TimesheetPeriod,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Employee } from "@/lib/types";
import { downloadCsv } from "@/lib/exportUtils";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

function fmtVnd(value: string | number): string {
  const num = Number(value);
  return Number.isFinite(num) ? `${Math.round(num).toLocaleString("vi-VN")} ₫` : String(value);
}

export default function ManagerPayrollPage() {
  const { toast } = useAuth();
  const [periods, setPeriods] = useState<PayrollPeriod[]>([]);
  const [lockedTimesheets, setLockedTimesheets] = useState<TimesheetPeriod[]>([]);
  const [selectedTsId, setSelectedTsId] = useState("");
  const [selectedPeriodId, setSelectedPeriodId] = useState("");
  const [runs, setRuns] = useState<PayrollRun[]>([]);
  const [payslips, setPayslips] = useState<Payslip[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [paymentRef, setPaymentRef] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pps, tss, emps] = await Promise.all([
        api.listPayrollPeriods(),
        api.listTimesheetPeriods(),
        api.employees(),
      ]);
      setPeriods(pps);
      setLockedTimesheets(tss.filter((t) => t.status === "LOCKED"));
      setEmployees(emps.items);
      const pid = selectedPeriodId || pps[0]?.id || "";
      setSelectedPeriodId(pid);
      if (pid) {
        const rs = await api.listPayrollRuns(pid);
        setRuns(rs);
        if (rs[0]) {
          setPayslips(await api.listPayslips(rs[0].id));
        } else {
          setPayslips([]);
        }
      } else {
        setRuns([]);
        setPayslips([]);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [selectedPeriodId]);

  useEffect(() => {
    load();
  }, [load]);

  const empName = (id: string) => {
    const emp = employees.find((e) => e.id === id);
    return emp ? `${emp.code} · ${emp.name}` : id.slice(0, 8);
  };

  const selectedPeriod = periods.find((p) => p.id === selectedPeriodId) ?? null;
  const latestRun = runs[0] ?? null;

  const createPeriod = async () => {
    const ts = lockedTimesheets.find((t) => t.id === selectedTsId);
    if (!ts) return;
    setBusy(true);
    try {
      const p = await api.createPayrollPeriod({ period_month: ts.period_month, timesheet_period_id: ts.id });
      setPeriods((prev) => [p, ...prev]);
      setSelectedPeriodId(p.id);
      toast(`Đã tạo kỳ lương tháng ${ts.period_month.slice(0, 7)} từ bảng công đã khóa.`, "success");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const calculateDraft = async () => {
    if (!selectedPeriod) return;
    setBusy(true);
    try {
      const kind = selectedPeriod.status === "FINALIZED" || selectedPeriod.status === "PAID" ? "ADJUSTMENT" : "REGULAR";
      await api.calculatePayrollDraft(selectedPeriod.id, kind);
      toast("Đã tính bảng lương nháp theo chính sách 2026 & NĐ 145/2020.", "success");
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const finalize = async () => {
    if (!selectedPeriod || !latestRun) return;
    setBusy(true);
    try {
      await api.finalizePayrollRun(latestRun.id, selectedPeriod.revision);
      toast("Đã chốt bảng lương (FINALIZED) và phát hành phiếu lương cho nhân viên.", "success");
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const markPaid = async () => {
    if (!selectedPeriod || !paymentRef.trim()) return;
    setBusy(true);
    try {
      await api.markPayrollPaid(selectedPeriod.id, selectedPeriod.revision, paymentRef.trim());
      setPaymentRef("");
      toast("Đã xác nhận chi trả bảng lương (PAID).", "success");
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
          <div className="page-eyebrow">Quản trị C&B (Chỉ HR)</div>
          <h1 className="page-title">Bảng lương tháng</h1>
        </div>
        <div className="page-actions">
          <select className="select" style={{ width: "auto" }} value={selectedTsId} onChange={(e) => setSelectedTsId(e.target.value)}>
            <option value="">Chọn bảng công LOCKED</option>
            {lockedTimesheets.map((ts) => (
              <option key={ts.id} value={ts.id}>
                Bảng công {ts.period_month.slice(0, 7)}
              </option>
            ))}
          </select>
          <button type="button" className="btn btn--secondary btn--sm" disabled={busy || !selectedTsId} onClick={createPeriod}>
            <Plus size={14} /> Tạo kỳ lương
          </button>
          <select className="select" style={{ width: "auto" }} value={selectedPeriodId} onChange={(e) => setSelectedPeriodId(e.target.value)}>
            {periods.map((p) => (
              <option key={p.id} value={p.id}>
                Lương {p.period_month.slice(0, 7)} ({p.status})
              </option>
            ))}
          </select>
          <button type="button" className="btn btn--secondary btn--sm" onClick={load}>
            <RefreshCw size={14} /> Làm mới
          </button>
          {selectedPeriod && payslips.length > 0 && (
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() =>
                downloadCsv(
                  `bang-luong-${selectedPeriod.period_month.slice(0, 7)}.csv`,
                  ["Nhân viên", "Tổng thu nhập (VND)", "BH NLĐ (VND)", "Thuế TNCN (VND)", "Thực lĩnh (VND)", "Trạng thái"],
                  payslips.map((ps) => [
                    empName(ps.employee_id),
                    Math.round(Number(ps.gross_income)),
                    Math.round(Number(ps.employee_insurance_total)),
                    Math.round(Number(ps.pit_amount)),
                    Math.round(Number(ps.net_pay)),
                    ps.status,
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
        <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
          <Badge tone={selectedPeriod.status === "PAID" ? "ok" : "accent"}>{selectedPeriod.status}</Badge>
          <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={calculateDraft}>
            <Calculator size={14} /> {selectedPeriod.status === "FINALIZED" || selectedPeriod.status === "PAID" ? "Tạo đợt điều chỉnh" : "Tính lương nháp"}
          </button>
          {latestRun && latestRun.status === "DRAFT" && (
            <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={finalize}>
              <CheckCircle2 size={14} /> Chốt bảng lương (FINALIZED)
            </button>
          )}
          {selectedPeriod.status === "FINALIZED" && (
            <>
              <input
                type="text"
                className="input"
                style={{ width: 210 }}
                placeholder="Mã chứng từ chi lương (UNC...)"
                value={paymentRef}
                onChange={(e) => setPaymentRef(e.target.value)}
              />
              <button type="button" className="btn btn--primary btn--sm" disabled={busy || !paymentRef.trim()} onClick={markPaid}>
                <CreditCard size={14} /> Xác nhận đã chi trả (PAID)
              </button>
            </>
          )}
        </div>
      )}

      {latestRun && (
        <div className="kpi-grid" style={{ marginBottom: 16 }}>
          <div className="kpi-card">
            <div className="kpi-label">Đợt tính lương</div>
            <div className="kpi-value tabular">#{latestRun.run_no} ({latestRun.run_kind})</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Tổng thu nhập (Gross)</div>
            <div className="kpi-value tabular">{fmtVnd(latestRun.total_gross)}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Tổng thực lĩnh (Net)</div>
            <div className="kpi-value tabular">{fmtVnd(latestRun.total_net)}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">BH Doanh nghiệp đóng</div>
            <div className="kpi-value tabular">{fmtVnd(latestRun.total_employer_insurance)}</div>
          </div>
        </div>
      )}

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={5} />
      ) : payslips.length === 0 ? (
        <EmptyPanel
          title="Chưa có phiếu lương nào trong kỳ này"
          description="Khóa bảng công tháng trước, sau đó tạo kỳ lương và nhấn Tính lương nháp."
        />
      ) : (
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Danh sách phiếu lương ({payslips.length})</h2>
          </div>
          {payslips.map((ps) => (
            <div key={ps.id} className="panel-row" style={{ flexWrap: "wrap" }}>
              <div>
                <strong>{empName(ps.employee_id)}</strong> <Badge tone="neutral">{ps.status}</Badge>
                <div style={{ fontSize: 12, color: "var(--text-3)" }}>
                  Cơ bản: {fmtVnd(ps.base_salary_amount)} · OT: {fmtVnd(ps.ot_amount)} · Đêm: {fmtVnd(ps.night_premium_amount)} · BH NLĐ: {fmtVnd(ps.employee_insurance_total)} · TNCN: {fmtVnd(ps.pit_amount)}
                </div>
              </div>
              <strong className="tabular">{fmtVnd(ps.net_pay)}</strong>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

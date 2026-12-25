"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

import { fmtVnd } from "@/lib/format";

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
  const [baseLoading, setBaseLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedPeriodIdRef = useRef(selectedPeriodId);
  selectedPeriodIdRef.current = selectedPeriodId;
  const baseSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadBase = useCallback(async () => {
    const seq = ++baseSeqRef.current;
    setBaseLoading(true);
    setError(null);
    try {
      const [pps, tss, emps] = await Promise.all([
        api.listPayrollPeriods(),
        api.listTimesheetPeriods(),
        api.employees(),
      ]);
      if (!mountedRef.current || seq !== baseSeqRef.current) return null;
      setPeriods(pps);
      setLockedTimesheets(tss.filter((t) => t.status === "LOCKED"));
      setEmployees(emps.items);
      const currentPid = selectedPeriodIdRef.current;
      const nextPid = currentPid && pps.some((p) => p.id === currentPid) ? currentPid : pps[0]?.id ?? "";
      if (nextPid !== currentPid) {
        if (nextPid) setDetailLoading(true);
        setSelectedPeriodId(nextPid);
      }
      return nextPid;
    } catch (e) {
      if (!mountedRef.current || seq !== baseSeqRef.current) return null;
      setError((e as Error).message);
      return null;
    } finally {
      if (mountedRef.current && seq === baseSeqRef.current) {
        setBaseLoading(false);
      }
    }
  }, []);

  const loadPeriodDetails = useCallback(async (pid: string) => {
    const seq = ++detailSeqRef.current;
    if (!pid) {
      setRuns([]);
      setPayslips([]);
      setDetailLoading(false);
      return;
    }
    setDetailLoading(true);
    setError(null);
    try {
      const rs = await api.listPayrollRuns(pid);
      if (!mountedRef.current || seq !== detailSeqRef.current) return;
      setRuns(rs);
      if (rs[0]) {
        const slips = await api.listPayslips(rs[0].id);
        if (!mountedRef.current || seq !== detailSeqRef.current) return;
        setPayslips(slips);
      } else {
        setPayslips([]);
      }
    } catch (e) {
      if (!mountedRef.current || seq !== detailSeqRef.current) return;
      setError((e as Error).message);
    } finally {
      if (mountedRef.current && seq === detailSeqRef.current) {
        setDetailLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadBase();
    return () => {
      baseSeqRef.current += 1;
    };
  }, [loadBase]);

  useEffect(() => {
    if (!selectedPeriodId) {
      setRuns([]);
      setPayslips([]);
      setDetailLoading(false);
      return;
    }
    void loadPeriodDetails(selectedPeriodId);
    return () => {
      detailSeqRef.current += 1;
    };
  }, [selectedPeriodId, loadPeriodDetails]);

  const refreshAll = useCallback(async () => {
    const currentPid = selectedPeriodIdRef.current;
    const nextPid = await loadBase();
    if (nextPid && nextPid === currentPid) {
      await loadPeriodDetails(nextPid);
    }
  }, [loadBase, loadPeriodDetails]);

  const loading = baseLoading || detailLoading;

  const empName = (id: string) => {
    const emp = employees.find((e) => e.id === id);
    return emp ? `${emp.code} · ${emp.name}` : id.slice(0, 8);
  };

  const selectedPeriod = periods.find((p) => p.id === selectedPeriodId) ?? null;
  const latestRun = runs[0] ?? null;
  const payrollOverview = useMemo(() => {
    const currentSlips = latestRun ? payslips.filter((slip) => slip.payroll_run_id === latestRun.id) : [];
    const amount = (value: string) => Number.isFinite(Number(value)) ? Number(value) : 0;
    const totals = currentSlips.reduce((total, slip) => ({
      base: total.base + amount(slip.base_salary_amount),
      extras: total.extras + amount(slip.gross_income) - amount(slip.base_salary_amount),
      deductions: total.deductions + amount(slip.gross_income) - amount(slip.net_pay),
      net: total.net + amount(slip.net_pay),
      gross: total.gross + amount(slip.gross_income),
      employerInsurance: total.employerInsurance + amount(slip.employer_insurance_total),
    }), { base: 0, extras: 0, deductions: 0, net: 0, gross: 0, employerInsurance: 0 });
    const composition = [
      { label: "Lương cơ bản", value: totals.base, color: "var(--primary)" },
      { label: "Phụ cấp / Thưởng / OT", value: totals.extras, color: "var(--text-3)" },
      { label: "Khấu trừ", value: totals.deductions, color: "var(--heat)" },
    ];
    return { ...totals, count: currentSlips.length, composition, compositionTotal: composition.reduce((total, part) => total + Math.abs(part.value), 0) };
  }, [latestRun, payslips]);
  const completedPayrollSteps = selectedPeriod?.status === "PAID" ? 4 : selectedPeriod?.status === "FINALIZED" ? 3 : latestRun ? 2 : 1;
  const payrollSteps = [
    { label: "Khóa bảng công", detail: "Kỳ lương liên kết với bảng công đã khóa." },
    { label: "Tính nháp lương", detail: latestRun ? `Đợt #${latestRun.run_no} · ${latestRun.run_kind}` : "Chờ tính đợt lương nháp đầu tiên." },
    { label: "Chốt bảng lương", detail: "FINALIZED · Phát hành phiếu lương." },
    { label: "Đánh dấu đã chi trả", detail: selectedPeriod?.payment_reference ? `Chứng từ: ${selectedPeriod.payment_reference}` : "PAID · Xác nhận chứng từ chi lương." },
  ];

  const createPeriod = async () => {
    const ts = lockedTimesheets.find((t) => t.id === selectedTsId);
    if (!ts) return;
    if (busy) return;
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
    if (busy) return;
    setBusy(true);
    try {
      const kind = selectedPeriod.status === "FINALIZED" || selectedPeriod.status === "PAID" ? "ADJUSTMENT" : "REGULAR";
      await api.calculatePayrollDraft(selectedPeriod.id, kind);
      toast("Đã tính bảng lương nháp theo chính sách 2026 & NĐ 145/2020.", "success");
      await refreshAll();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const finalize = async () => {
    if (!selectedPeriod || !latestRun) return;
    if (busy) return;
    setBusy(true);
    try {
      await api.finalizePayrollRun(latestRun.id, selectedPeriod.revision);
      toast("Đã chốt bảng lương (FINALIZED) và phát hành phiếu lương cho nhân viên.", "success");
      await refreshAll();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const markPaid = async () => {
    if (!selectedPeriod || !paymentRef.trim()) return;
    if (busy) return;
    setBusy(true);
    try {
      await api.markPayrollPaid(selectedPeriod.id, selectedPeriod.revision, paymentRef.trim());
      setPaymentRef("");
      toast("Đã xác nhận chi trả bảng lương (PAID).", "success");
      await refreshAll();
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
          <div className="page-eyebrow">Quản trị C&amp;B (Chỉ HR)</div>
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
          <button type="button" className="btn btn--secondary btn--sm" disabled={loading || busy} onClick={() => void refreshAll()}>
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

      {error && <ErrorPanel message={error} onRetry={refreshAll} />}

      {selectedPeriod && !loading && !error && (
        <section aria-labelledby="payroll-overview-title" style={{ marginBottom: 16 }}>
          <h2 id="payroll-overview-title" className="panel-title" style={{ marginBottom: 12 }}>Tổng quan quỹ lương &amp; Tiến độ phát hành</h2>
          <div className="payroll-overview-grid">
            <div className="panel">
              <div className="panel-head" style={{ flexWrap: "wrap", gap: 8 }}>
                <h3 className="panel-title">Quỹ lương tháng {selectedPeriod.period_month.slice(5, 7)} / {selectedPeriod.period_month.slice(0, 4)}</h3>
                <Badge tone="accent">{latestRun ? `Đợt #${latestRun.run_no}` : "Chưa tính nháp"}</Badge>
              </div>
              <div className="panel-body">
                {payrollOverview.count > 0 ? (
                  <>
                    <div className="payroll-fund-label">Tổng quỹ lương thực nhận</div>
                    <strong className="payroll-fund-value tabular-nums">{fmtVnd(payrollOverview.net)}</strong>
                    <div className="payroll-fund-meta"><span>{payrollOverview.count.toLocaleString("vi-VN")} phiếu lương</span><span>Tổng chi: <strong className="tabular-nums">{fmtVnd(payrollOverview.gross + payrollOverview.employerInsurance)}</strong></span></div>
                    <div className="payroll-composition" role="img" aria-label={`Cơ cấu quỹ lương: ${payrollOverview.composition.map((part) => `${part.label}: ${fmtVnd(part.value)}`).join("; ")}. Tỷ trọng tính trên tổng giá trị tuyệt đối các khoản.`}>
                      {payrollOverview.composition.map((part) => <span key={part.label} title={`${part.label}: ${fmtVnd(part.value)}`} style={{ width: `${payrollOverview.compositionTotal > 0 ? Math.abs(part.value) / payrollOverview.compositionTotal * 100 : 0}%`, background: part.color }} />)}
                    </div>
                    <div className="payroll-composition-legend">
                      {payrollOverview.composition.map((part) => (
                        <div key={part.label} className="payroll-composition-item"><span className="payroll-composition-label"><i style={{ background: part.color }} />{part.label}</span><strong className="tabular-nums">{fmtVnd(part.value)}</strong><span className="tabular-nums" style={{ color: "var(--text-3)" }}>{(payrollOverview.compositionTotal > 0 ? Math.abs(part.value) / payrollOverview.compositionTotal * 100 : 0).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%</span></div>
                      ))}
                    </div>
                    <p className="panel-sub" style={{ marginTop: 16 }}>Tỷ trọng theo tổng giá trị tuyệt đối của thu nhập và khấu trừ. Khấu trừ được trừ khỏi thu nhập để tính thực nhận; tổng chi gồm thu nhập và bảo hiểm doanh nghiệp.</p>
                    <div className="payroll-fund-footer"><span>Thu nhập trước khấu trừ<strong className="tabular-nums">{fmtVnd(payrollOverview.gross)}</strong></span><span>BH doanh nghiệp<strong className="tabular-nums">{fmtVnd(payrollOverview.employerInsurance)}</strong></span></div>
                  </>
                ) : <p style={{ color: "var(--text-3)", padding: "24px 0", fontSize: 13 }}>Chưa có phiếu lương của đợt hiện tại để tổng hợp quỹ lương.</p>}
              </div>
            </div>
            <div className="panel">
              <div className="panel-head"><h3 className="panel-title">Tiến độ phát hành</h3><Badge tone={selectedPeriod.status === "PAID" ? "ok" : "accent"}>{completedPayrollSteps}/4 hoàn tất</Badge></div>
              <div className="panel-body">
                <ol className="payroll-stepper" aria-label="Tiến độ kỳ lương">
                  {payrollSteps.map((step, index) => {
                    const complete = index < completedPayrollSteps;
                    const current = index === Math.min(completedPayrollSteps, 3);
                    return (
                      <li key={step.label} className={`payroll-step${complete ? " payroll-step--complete" : ""}${current ? " payroll-step--current" : ""}`} aria-current={current ? "step" : undefined}>
                        <span className="payroll-step-marker" aria-hidden="true">{complete ? <CheckCircle2 size={18} /> : index + 1}</span>
                        <div><strong>{step.label}</strong><p>{step.detail}</p><span className="payroll-step-status">{complete ? "Đã hoàn tất" : current ? "Bước tiếp theo" : "Chưa thực hiện"}</span></div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            </div>
          </div>
        </section>
      )}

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
      <style jsx>{`
        .tabular-nums { font-variant-numeric: tabular-nums; }
        .payroll-overview-grid { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 16px; align-items: start; }
        .payroll-fund-label { color: var(--text-2); font-size: 12px; margin-bottom: 8px; }
        .payroll-fund-value { display: block; font-size: clamp(24px, 2.8vw, 36px); line-height: 1.25; letter-spacing: -0.04em; overflow-wrap: anywhere; }
        .payroll-fund-meta { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; color: var(--text-2); font-size: 12px; margin-top: 12px; }
        .payroll-composition { display: flex; overflow: hidden; height: 12px; border-radius: 99px; background: var(--track); margin: 24px 0 20px; }
        .payroll-composition span { height: 100%; }
        .payroll-composition-legend { display: grid; gap: 12px; }
        .payroll-composition-item { display: grid; grid-template-columns: minmax(0, 1fr) auto 46px; gap: 8px; align-items: center; font-size: 12px; }
        .payroll-composition-item > :last-child { text-align: right; }
        .payroll-composition-label { display: flex; align-items: center; gap: 7px; color: var(--text-2); }
        .payroll-composition-label i { flex: none; width: 7px; height: 7px; border-radius: 50%; }
        .payroll-fund-footer { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; border-top: 1px solid var(--hairline); margin-top: 20px; padding-top: 16px; font-size: 11px; color: var(--text-3); }
        .payroll-fund-footer strong { display: block; margin-top: 6px; font-size: 14px; color: var(--text); overflow-wrap: anywhere; }
        .payroll-stepper { list-style: none; padding: 0; margin: 0; }
        .payroll-step { position: relative; display: flex; gap: 12px; padding-bottom: 22px; color: var(--text-3); }
        .payroll-step:last-child { padding-bottom: 0; }
        .payroll-step:not(:last-child)::after { content: ""; position: absolute; left: 13px; top: 32px; bottom: 5px; width: 2px; background: var(--track); }
        .payroll-step--complete:not(:last-child)::after { background: var(--primary-soft); }
        .payroll-step-marker { display: flex; align-items: center; justify-content: center; flex: none; width: 28px; height: 28px; border: 1px solid var(--hairline-strong); border-radius: 50%; font-size: 12px; background: var(--surface); }
        .payroll-step--complete .payroll-step-marker { background: var(--primary); border-color: var(--primary); color: white; }
        .payroll-step--current .payroll-step-marker { border-color: var(--primary); box-shadow: 0 0 0 3px var(--primary-soft); color: var(--primary); background: var(--primary-tint); }
        .payroll-step strong { display: block; font-size: 13px; line-height: 28px; }
        .payroll-step--complete strong { color: var(--text); }
        .payroll-step--current strong { color: var(--primary); }
        .payroll-step p { font-size: 11px; line-height: 1.6; margin: 2px 0 4px; overflow-wrap: anywhere; }
        .payroll-step-status { font-size: 10px; color: var(--text-3); }
        @media (max-width: 1000px) { .payroll-overview-grid { grid-template-columns: minmax(0, 1fr); } }
        @media (max-width: 480px) { .payroll-composition-item { grid-template-columns: minmax(0, 1fr) auto; } .payroll-composition-item > :last-child { grid-column: 2; } }
      `}</style>
    </>
  );
}

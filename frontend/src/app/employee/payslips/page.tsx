"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Printer, RefreshCw } from "lucide-react";
import { api, type Payslip } from "@/lib/api";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

import { fmtVnd } from "@/lib/format";

export default function EmployeePayslipsPage() {
  const [items, setItems] = useState<Payslip[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await api.listPayslips());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Thu nhập cá nhân</div>
          <h1 className="page-title">Phiếu lương của tôi</h1>
        </div>
        <div className="page-actions no-print">
          {items.length > 0 && (
            <button type="button" className="btn btn--primary btn--sm" onClick={() => window.print()}>
              <Printer size={14} /> In / Lưu PDF
            </button>
          )}
          <button type="button" className="btn btn--secondary btn--sm" onClick={load}>
            <RefreshCw size={14} /> Làm mới
          </button>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={4} />
      ) : items.length === 0 ? (
        <EmptyPanel
          title="Chưa có phiếu lương nào được phát hành"
          description="Phiếu lương cá nhân chỉ hiển thị sau khi HR chốt bảng lương (FINALIZED / PAID)."
        />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {items.map((ps) => {
            const visibleLines = ps.lines.filter((ln) => ln.category !== "INSURANCE_EMPLOYER");
            const isDeduction = (cat: string) => cat === "INSURANCE_EMP" || cat === "TAX" || cat === "DEDUCTION";
            const earnings = visibleLines.filter((ln) => !isDeduction(ln.category));
            const deductions = visibleLines.filter((ln) => isDeduction(ln.category));
            const totalEarnings = earnings.reduce((sum, ln) => sum + Number(ln.amount || 0), 0);
            const totalDeductions = deductions.reduce((sum, ln) => sum + Number(ln.amount || 0), 0);
            const grossDiff = Math.abs(totalEarnings - Number(ps.gross_income || 0));
            const netDiff = Math.abs(Number(ps.gross_income || 0) - totalDeductions - Number(ps.net_pay || 0));
            const hasMismatch = grossDiff > 1 || netDiff > 1;

            return (
              <section key={ps.id} className="panel">
                <div className="panel-head">
                  <div>
                    <h2 className="panel-title">Phiếu lương #{ps.id.slice(0, 8)}</h2>
                    <p className="panel-sub">
                      Tổng thu nhập: <strong>{fmtVnd(ps.gross_income)}</strong> · Tổng khấu trừ: <strong>{fmtVnd(totalDeductions)}</strong> (BH NLĐ: {fmtVnd(ps.employee_insurance_total)} · Thuế TNCN: {fmtVnd(ps.pit_amount)})
                    </p>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Badge tone={ps.status === "PAID" ? "ok" : "accent"}>{ps.status}</Badge>
                    <strong className="tabular" style={{ fontSize: 18, color: "var(--primary)" }}>{fmtVnd(ps.net_pay)}</strong>
                  </div>
                </div>
                <div className="panel-body">
                  <div className="payslip-columns">
                    <div className="payslip-col">
                      <div className="payslip-col-head">
                        <span>Các khoản thu nhập (Earnings)</span>
                        <strong className="tabular" style={{ color: "var(--ok)" }}>{fmtVnd(ps.gross_income)}</strong>
                      </div>
                      {earnings.length === 0 ? (
                        <div style={{ fontSize: 12.5, color: "var(--text-3)", padding: "8px 0" }}>Không có khoản thu nhập.</div>
                      ) : (
                        earnings.map((ln) => (
                          <div key={ln.id} className="payslip-line">
                            <div>
                              <strong>{ln.label}</strong>
                              {ln.formula_note && <div style={{ fontSize: 11.5, color: "var(--text-3)" }}>{ln.formula_note}</div>}
                            </div>
                            <span className="tabular" style={{ fontWeight: 600 }}>+{fmtVnd(ln.amount)}</span>
                          </div>
                        ))
                      )}
                    </div>

                    <div className="payslip-col">
                      <div className="payslip-col-head">
                        <span>Các khoản khấu trừ (Deductions)</span>
                        <strong className="tabular" style={{ color: "var(--danger)" }}>−{fmtVnd(totalDeductions)}</strong>
                      </div>
                      {deductions.length === 0 ? (
                        <div style={{ fontSize: 12.5, color: "var(--text-3)", padding: "8px 0" }}>Không có khoản khấu trừ.</div>
                      ) : (
                        deductions.map((ln) => (
                          <div key={ln.id} className="payslip-line">
                            <div>
                              <strong>{ln.label}</strong>
                              {ln.formula_note && <div style={{ fontSize: 11.5, color: "var(--text-3)" }}>{ln.formula_note}</div>}
                            </div>
                            <span className="tabular" style={{ fontWeight: 600, color: "var(--danger)" }}>−{fmtVnd(ln.amount)}</span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="payslip-reconcile tabular">
                    <span>
                      Đối soát: {fmtVnd(totalEarnings)} − {fmtVnd(totalDeductions)}
                      {hasMismatch && <Badge tone="warn">Chênh lệch đối soát</Badge>}
                    </span>
                    <strong>Thực nhận (Net Pay): {fmtVnd(ps.net_pay)}</strong>
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      )}
      <style jsx>{`
        .payslip-columns {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 16px;
        }
        .payslip-col {
          border: 1px solid var(--hairline);
          border-radius: var(--r-chip);
          background: var(--surface-muted);
          padding: 12px 14px;
        }
        .payslip-col-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding-bottom: 10px;
          margin-bottom: 8px;
          border-bottom: 1px solid var(--hairline);
          font-size: 13px;
          font-weight: 700;
          color: var(--text);
        }
        .payslip-line {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 12px;
          padding: 7px 0;
          font-size: 13px;
          border-bottom: 1px dashed var(--hairline);
        }
        .payslip-line:last-child {
          border-bottom: none;
        }
        .payslip-reconcile {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 8px;
          margin-top: 14px;
          padding: 10px 14px;
          border-radius: var(--r-chip);
          background: var(--primary-tint);
          border: 1px solid var(--primary-soft);
          font-size: 13px;
          color: var(--text);
        }
        @media (max-width: 720px) {
          .payslip-columns {
            grid-template-columns: minmax(0, 1fr);
          }
        }
      `}</style>
    </>
  );
}

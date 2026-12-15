"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Printer, RefreshCw } from "lucide-react";
import { api, type Payslip } from "@/lib/api";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

function fmtVnd(value: string | number): string {
  const num = Number(value);
  return Number.isFinite(num) ? `${Math.round(num).toLocaleString("vi-VN")} ₫` : String(value);
}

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
          {items.map((ps) => (
            <section key={ps.id} className="panel">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Phiếu lương #{ps.id.slice(0, 8)}</h2>
                  <p className="panel-sub">
                    Tổng thu nhập: <strong>{fmtVnd(ps.gross_income)}</strong> · BH NLĐ: {fmtVnd(ps.employee_insurance_total)} · Thuế TNCN: {fmtVnd(ps.pit_amount)}
                  </p>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Badge tone={ps.status === "PAID" ? "ok" : "accent"}>{ps.status}</Badge>
                  <strong className="tabular" style={{ fontSize: 18 }}>{fmtVnd(ps.net_pay)}</strong>
                </div>
              </div>
              <div>
                {ps.lines
                  .filter((ln) => ln.category !== "INSURANCE_EMPLOYER")
                  .map((ln) => (
                    <div key={ln.id} className="panel-row" style={{ flexWrap: "wrap" }}>
                      <div>
                        <strong>{ln.label}</strong>
                        {ln.formula_note && <div style={{ fontSize: 12, color: "var(--text-3)" }}>{ln.formula_note}</div>}
                      </div>
                      <div className="tabular" style={{ fontWeight: 600 }}>
                        {ln.category === "INSURANCE_EMP" || ln.category === "TAX" || ln.category === "DEDUCTION" ? "−" : ""}
                        {fmtVnd(ln.amount)}
                      </div>
                    </div>
                  ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

"use client";

import React, { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Employee, PayrollRow } from "@/lib/types";
import { fmtMinutes } from "@/lib/time";
import { Badge, Drawer, ErrorPanel, LoadingPanel } from "@/components/ui";

const fmtVnd = (n: number) => `${n.toLocaleString("vi-VN")} ₫`;

export default function PayrollPage() {
  const [period, setPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [rows, setRows] = useState<PayrollRow[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [selected, setSelected] = useState<PayrollRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pr, em] = await Promise.all([api.payroll(period), api.employees()]);
      setRows(pr.items);
      setEmployees(em.items);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    load();
  }, [load]);

  const empOf = (id: string) => employees.find((e) => e.id === id);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Giai đoạn sau · Mở rộng sau MVP</div>
          <h1 className="page-title">Tổng hợp lương theo kỳ</h1>
          <p className="page-sub">
            Sự đồng ý nhận làm thêm xác nhận một phân công. Tổng hợp lương lấy dữ liệu từ giờ thực tế đã đối soát và duyệt công.
          </p>
        </div>
        <div className="page-actions">
          <input
            type="month"
            className="input tabular"
            style={{ width: 170 }}
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            aria-label="Chọn kỳ lương"
          />
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={5} />
      ) : (
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Bảng tổng hợp kỳ {period} ({rows.length} nhân viên)</h2>
            <Badge tone="neutral">Dự kiến từ công đã duyệt</Badge>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Mã</th>
                  <th>Nhân viên</th>
                  <th>Giờ công đã duyệt</th>
                  <th>Giờ làm thêm đã đối soát</th>
                  <th>Phụ cấp</th>
                  <th>Tổng dự kiến</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const emp = empOf(r.employee_id);
                  return (
                    <tr key={r.employee_id} style={{ cursor: "pointer" }} onClick={() => setSelected(r)}>
                      <td className="mono">{emp?.code}</td>
                      <td><strong>{emp?.name}</strong></td>
                      <td className="tabular">{fmtMinutes(r.regular_minutes)}</td>
                      <td className="tabular">{fmtMinutes(r.overtime_minutes)}</td>
                      <td className="tabular">{fmtVnd(r.allowance)}</td>
                      <td className="tabular"><strong>{fmtVnd(r.total)}</strong></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <Drawer
        open={!!selected}
        onClose={() => setSelected(null)}
        title={selected ? `Chi tiết lương kỳ ${period}` : ""}
        subtitle={selected ? `${empOf(selected.employee_id)?.name} (${empOf(selected.employee_id)?.code})` : ""}
      >
        {selected && (
          <div className="panel" style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}>
            <div className="panel-row">
              <span>Giờ công tiêu chuẩn ({fmtMinutes(selected.regular_minutes)} × {fmtVnd(selected.base_rate)}/giờ)</span>
              <strong className="tabular">{fmtVnd(Math.round((selected.regular_minutes / 60) * selected.base_rate))}</strong>
            </div>
            <div className="panel-row">
              <span>Giờ làm thêm đã đối soát ({fmtMinutes(selected.overtime_minutes)} × 150%)</span>
              <strong className="tabular">{fmtVnd(Math.round((selected.overtime_minutes / 60) * selected.base_rate * 1.5))}</strong>
            </div>
            <div className="panel-row">
              <span>Phụ cấp ca đêm & chuyên cần</span>
              <strong className="tabular">{fmtVnd(selected.allowance)}</strong>
            </div>
            <div className="panel-row" style={{ background: "var(--hover)" }}>
              <strong>Tổng thu nhập dự kiến</strong>
              <strong className="tabular" style={{ fontSize: 16, color: "var(--accent)" }}>{fmtVnd(selected.total)}</strong>
            </div>
          </div>
        )}
      </Drawer>
    </>
  );
}

"use client";

import type React from "react";
import { Plus, Save } from "lucide-react";
import { Badge, LoadingPanel } from "@/components/ui";
import type { CompensationTerm, EmploymentTerm, EmploymentTermInput } from "@/lib/api";
import { fmtNumber } from "@/lib/format";
import type { Employee } from "@/lib/types";
import type { CompTermFormState, EmpTermFormState } from "../_types";

interface ContractsTabProps {
  employees: Employee[];
  contractEmpId: string;
  onSelectEmployee: (empId: string) => void;
  contractsLoading: boolean;
  empTerms: EmploymentTerm[];
  compTerms: CompensationTerm[];
  empTermForm: EmpTermFormState;
  compTermForm: CompTermFormState;
  otBalDate: string;
  otBalMinutes: number;
  saving: boolean;
  onChangeEmpTermForm: React.Dispatch<React.SetStateAction<EmpTermFormState>>;
  onChangeCompTermForm: React.Dispatch<React.SetStateAction<CompTermFormState>>;
  onChangeOtBalDate: (date: string) => void;
  onChangeOtBalMinutes: (minutes: number) => void;
  onSubmitEmpTerm: (e: React.FormEvent) => void;
  onSubmitCompTerm: (e: React.FormEvent) => void;
  onSubmitOtBalance: (e: React.FormEvent) => void;
}

export function ContractsTab({
  employees,
  contractEmpId,
  onSelectEmployee,
  contractsLoading,
  empTerms,
  compTerms,
  empTermForm,
  compTermForm,
  otBalDate,
  otBalMinutes,
  saving,
  onChangeEmpTermForm,
  onChangeCompTermForm,
  onChangeOtBalDate,
  onChangeOtBalMinutes,
  onSubmitEmpTerm,
  onSubmitCompTerm,
  onSubmitOtBalance,
}: ContractsTabProps) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">Hợp đồng, chế độ ca 8h & Điều khoản lương (Chỉ HR)</h2>
            <p className="panel-sub">
              Thiết lập giờ chuẩn (480p/ca), nghỉ giữa ca hưởng lương (30p ngày/chiều, 45p đêm), ngày nghỉ hàng tuần, lương hợp đồng và quỹ OT đầu kỳ.
            </p>
          </div>
          <select
            className="select"
            style={{ width: "auto", minWidth: 240 }}
            value={contractEmpId}
            onChange={(e) => onSelectEmployee(e.target.value)}
          >
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.code} · {e.name}
              </option>
            ))}
          </select>
        </div>
      </section>

      {contractsLoading ? (
        <LoadingPanel rows={4} />
      ) : (
        <div className="grid-split">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Điều khoản hợp đồng ({empTerms.length})</h2>
            </div>
            {empTerms.length === 0 ? (
              <div className="panel-body" style={{ color: "var(--text-2)", fontSize: 13 }}>
                Chưa có điều khoản hợp đồng cho nhân viên này.
              </div>
            ) : (
              empTerms.map((et) => (
                <div key={et.id} className="panel-row">
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong>{et.contract_type}</strong>
                      <Badge tone="neutral">{et.tax_residency}</Badge>
                      <Badge tone="accent">Người phụ thuộc: {et.dependents_count}</Badge>
                    </div>
                    <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 3 }}>
                      Hiệu lực: {et.effective_from} → {et.effective_to ?? "Không thời hạn"} · Giờ chuẩn{" "}
                      {et.standard_daily_minutes}p · Nghỉ ca {et.shift_break_minutes}p (
                      {et.is_paid_break ? "hưởng lương" : "không lương"}) · Trần ca thường{" "}
                      {et.max_regular_shift_minutes}p
                    </div>
                  </div>
                </div>
              ))
            )}
            <form
              onSubmit={onSubmitEmpTerm}
              className="panel-body"
              style={{ display: "flex", flexDirection: "column", gap: 10, borderTop: "1px solid var(--hairline)" }}
            >
              <strong style={{ fontSize: 13.5 }}>Thêm phiên bản hợp đồng mới</strong>
              <div className="grid-2">
                <label className="field">
                  <span className="field__label">Loại hợp đồng</span>
                  <select
                    className="select"
                    value={empTermForm.contract_type}
                    onChange={(e) =>
                      onChangeEmpTermForm((p) => ({
                        ...p,
                        contract_type: e.target.value as EmploymentTermInput["contract_type"],
                      }))
                    }
                  >
                    <option value="INDEFINITE">Không xác định thời hạn</option>
                    <option value="FIXED_TERM">Xác định thời hạn</option>
                    <option value="PROBATION">Thử việc</option>
                    <option value="PART_TIME">Bán thời gian</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">Hiệu lực từ</span>
                  <input
                    type="date"
                    className="input tabular"
                    value={empTermForm.effective_from}
                    onChange={(e) => onChangeEmpTermForm((p) => ({ ...p, effective_from: e.target.value }))}
                    required
                  />
                </label>
              </div>
              <div className="grid-2">
                <label className="field">
                  <span className="field__label">Giờ chuẩn/ngày (phút)</span>
                  <input
                    type="number"
                    min={240}
                    max={720}
                    className="input tabular"
                    value={empTermForm.standard_daily_minutes}
                    onChange={(e) =>
                      onChangeEmpTermForm((p) => ({ ...p, standard_daily_minutes: Number(e.target.value) }))
                    }
                  />
                </label>
                <label className="field">
                  <span className="field__label">Nghỉ giữa ca (phút)</span>
                  <input
                    type="number"
                    min={0}
                    max={180}
                    className="input tabular"
                    value={empTermForm.shift_break_minutes}
                    onChange={(e) =>
                      onChangeEmpTermForm((p) => ({ ...p, shift_break_minutes: Number(e.target.value) }))
                    }
                  />
                </label>
              </div>
              <div className="grid-2">
                <label className="field">
                  <span className="field__label">Trần giờ thường/ca (phút)</span>
                  <input
                    type="number"
                    min={240}
                    max={720}
                    className="input tabular"
                    value={empTermForm.max_regular_shift_minutes}
                    onChange={(e) =>
                      onChangeEmpTermForm((p) => ({
                        ...p,
                        max_regular_shift_minutes: Number(e.target.value),
                      }))
                    }
                  />
                </label>
                <label className="field">
                  <span className="field__label">Người phụ thuộc</span>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    className="input tabular"
                    value={empTermForm.dependents_count}
                    onChange={(e) =>
                      onChangeEmpTermForm((p) => ({ ...p, dependents_count: Number(e.target.value) }))
                    }
                  />
                </label>
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={empTermForm.is_paid_break}
                  onChange={(e) => onChangeEmpTermForm((p) => ({ ...p, is_paid_break: e.target.checked }))}
                />
                Nghỉ giữa ca được tính vào thời giờ làm việc có hưởng lương
              </label>
              <button type="submit" className="btn btn--primary btn--sm" disabled={saving || !contractEmpId}>
                <Save size={14} /> Lưu điều khoản hợp đồng
              </button>
            </form>
          </section>

          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">Điều khoản lương & phụ cấp ({compTerms.length})</h2>
              </div>
              {compTerms.length === 0 ? (
                <div className="panel-body" style={{ color: "var(--text-2)", fontSize: 13 }}>
                  Chưa có điều khoản lương cho nhân viên này.
                </div>
              ) : (
                compTerms.map((ct) => (
                  <div key={ct.id} className="panel-row">
                    <div>
                      <strong className="tabular">Lương cơ bản: {fmtNumber(ct.base_monthly_salary)} ₫</strong>
                      <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 3 }}>
                        Hiệu lực: {ct.effective_from} → {ct.effective_to ?? "Không thời hạn"} · Đóng BH:{" "}
                        {fmtNumber(ct.insurance_salary_base)} ₫ · Phụ cấp ca/ăn/đi lại:{" "}
                        {fmtNumber(
                          Number(ct.shift_allowance) +
                            Number(ct.meal_allowance) +
                            Number(ct.transport_allowance),
                        )}{" "}
                        ₫
                      </div>
                    </div>
                  </div>
                ))
              )}
              <form
                onSubmit={onSubmitCompTerm}
                className="panel-body"
                style={{ display: "flex", flexDirection: "column", gap: 10, borderTop: "1px solid var(--hairline)" }}
              >
                <strong style={{ fontSize: 13.5 }}>Thêm phiên bản lương mới</strong>
                <div className="grid-2">
                  <label className="field">
                    <span className="field__label">Hiệu lực từ</span>
                    <input
                      type="date"
                      className="input tabular"
                      value={compTermForm.effective_from}
                      onChange={(e) => onChangeCompTermForm((p) => ({ ...p, effective_from: e.target.value }))}
                      required
                    />
                  </label>
                  <label className="field">
                    <span className="field__label">Lương cơ bản tháng (VND)</span>
                    <input
                      type="number"
                      min={0}
                      step={100000}
                      className="input tabular"
                      value={compTermForm.base_monthly_salary}
                      onChange={(e) =>
                        onChangeCompTermForm((p) => ({ ...p, base_monthly_salary: Number(e.target.value) }))
                      }
                      required
                    />
                  </label>
                </div>
                <div className="grid-2">
                  <label className="field">
                    <span className="field__label">Mức lương đóng BH (VND)</span>
                    <input
                      type="number"
                      min={0}
                      step={100000}
                      className="input tabular"
                      value={compTermForm.insurance_salary_base}
                      onChange={(e) =>
                        onChangeCompTermForm((p) => ({ ...p, insurance_salary_base: Number(e.target.value) }))
                      }
                      required
                    />
                  </label>
                  <label className="field">
                    <span className="field__label">Phụ cấp ca (VND)</span>
                    <input
                      type="number"
                      min={0}
                      step={50000}
                      className="input tabular"
                      value={compTermForm.shift_allowance}
                      onChange={(e) =>
                        onChangeCompTermForm((p) => ({ ...p, shift_allowance: Number(e.target.value) }))
                      }
                    />
                  </label>
                </div>
                <div className="grid-2">
                  <label className="field">
                    <span className="field__label">Phụ cấp ăn (VND)</span>
                    <input
                      type="number"
                      min={0}
                      step={50000}
                      className="input tabular"
                      value={compTermForm.meal_allowance}
                      onChange={(e) =>
                        onChangeCompTermForm((p) => ({ ...p, meal_allowance: Number(e.target.value) }))
                      }
                    />
                  </label>
                  <label className="field">
                    <span className="field__label">Phụ cấp đi lại (VND)</span>
                    <input
                      type="number"
                      min={0}
                      step={50000}
                      className="input tabular"
                      value={compTermForm.transport_allowance}
                      onChange={(e) =>
                        onChangeCompTermForm((p) => ({ ...p, transport_allowance: Number(e.target.value) }))
                      }
                    />
                  </label>
                </div>
                <button type="submit" className="btn btn--primary btn--sm" disabled={saving || !contractEmpId}>
                  <Save size={14} /> Lưu điều khoản lương
                </button>
              </form>
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">Nạp quỹ OT đầu kỳ (BR04/DS05)</h2>
              </div>
              <form
                onSubmit={onSubmitOtBalance}
                className="panel-body"
                style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}
              >
                <label className="field" style={{ flex: 1, minWidth: 140 }}>
                  <span className="field__label">Ngày ghi nhận</span>
                  <input
                    type="date"
                    className="input tabular"
                    value={otBalDate}
                    onChange={(e) => onChangeOtBalDate(e.target.value)}
                    required
                  />
                </label>
                <label className="field" style={{ flex: 1, minWidth: 120 }}>
                  <span className="field__label">Số phút OT</span>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    className="input tabular"
                    value={otBalMinutes}
                    onChange={(e) => onChangeOtBalMinutes(Number(e.target.value))}
                    required
                  />
                </label>
                <button type="submit" className="btn btn--secondary btn--sm" disabled={saving || !contractEmpId}>
                  <Plus size={14} /> Ghi nhận quỹ OT
                </button>
              </form>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

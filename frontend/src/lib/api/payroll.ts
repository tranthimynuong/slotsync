"use client";

import { rawRequest } from "./http";

export interface CompensationTermInput {
  employee_id: string;
  effective_from: string;
  effective_to?: string | null;
  base_monthly_salary: number | string;
  insurance_salary_base: number | string;
  shift_allowance: number | string;
  meal_allowance: number | string;
  transport_allowance: number | string;
  other_taxable_allowance: number | string;
  other_nontaxable_allowance: number | string;
  currency?: string;
  bank_account_masked?: string | null;
  tax_code_masked?: string | null;
  note?: string | null;
}

export interface CompensationTerm extends CompensationTermInput {
  id: string;
  created_at: string;
}

export interface EmployeeAccrual {
  month: string;
  timesheet_status: string | null;
  standard_minutes: number | null;
  recorded_minutes: number | null;
  paid_leave_minutes: number | null;
  night_minutes: number | null;
  overtime_minutes: number | null;
  unresolved_anomalies: number | null;
  base_accrued_vnd: string | null;
  estimate_note: string;
}

export interface PayrollPolicy {
  id: string;
  code: string;
  name: string;
  effective_from: string;
  ot_weekday_rate: string;
  ot_weekend_rate: string;
  ot_holiday_rate: string;
  night_premium_rate: string;
  personal_tax_deduction: string;
  dependent_tax_deduction: string;
  insurance_salary_cap: string;
  regional_minimum_wage?: string;
  bhtn_salary_cap?: string;
  is_active: boolean;
}

export interface PayrollPeriod {
  id: string;
  period_month: string;
  timesheet_period_id: string;
  policy_id: string;
  status: "DRAFT" | "REVIEW" | "FINALIZED" | "PAID";
  revision: number;
  finalized_at: string | null;
  paid_at: string | null;
  payment_reference: string | null;
}

export interface PayrollRun {
  id: string;
  payroll_period_id: string;
  run_no: number;
  run_kind: "REGULAR" | "ADJUSTMENT";
  status: string;
  total_gross: string;
  total_net: string;
  total_employer_insurance: string;
  created_at: string;
}

export interface PayslipLine {
  id: string;
  line_order: number;
  category: string;
  code: string;
  label: string;
  quantity: string;
  unit: string;
  rate: string;
  amount: string;
  is_taxable: boolean;
  formula_note: string | null;
}

export interface Payslip {
  id: string;
  payroll_run_id: string;
  payroll_period_id: string;
  employee_id: string;
  status: string;
  base_salary_amount: string;
  ot_amount: string;
  night_premium_amount: string;
  allowance_amount: string;
  gross_income: string;
  employee_insurance_total: string;
  employer_insurance_total: string;
  taxable_income: string;
  pit_amount: string;
  net_pay: string;
  lines: PayslipLine[];
}

export const payrollApi = {
  listPayrollPolicies: () => rawRequest<PayrollPolicy[]>("GET", "/payroll/policies"),

  listPayrollPeriods: () => rawRequest<PayrollPeriod[]>("GET", "/payroll/periods"),

  createPayrollPeriod: (body: { period_month: string; timesheet_period_id: string; note?: string }) =>
    rawRequest<PayrollPeriod>("POST", "/payroll/periods", { body }),

  calculatePayrollDraft: (periodId: string, runKind: "REGULAR" | "ADJUSTMENT" = "REGULAR") =>
    rawRequest<PayrollRun>("POST", `/payroll/periods/${periodId}/calculate?run_kind=${runKind}`),

  listPayrollRuns: (periodId: string) =>
    rawRequest<PayrollRun[]>("GET", `/payroll/periods/${periodId}/runs`),

  finalizePayrollRun: (runId: string, revision: number, note?: string) =>
    rawRequest<PayrollRun>("POST", `/payroll/runs/${runId}/finalize`, { body: { revision, note } }),

  markPayrollPaid: (periodId: string, revision: number, payment_reference: string) =>
    rawRequest<PayrollPeriod>("POST", `/payroll/periods/${periodId}/mark-paid`, {
      body: { revision, payment_reference },
    }),

  listPayslips: (runId?: string) =>
    rawRequest<Payslip[]>("GET", runId ? `/payroll/payslips?run_id=${encodeURIComponent(runId)}` : "/payroll/payslips"),

  myAccrual: () => rawRequest<EmployeeAccrual>("GET", "/payroll/me/accrual"),

  listCompensationTerms: (employeeId?: string) =>
    rawRequest<CompensationTerm[]>(
      "GET",
      employeeId ? `/payroll/compensation-terms?employee_id=${encodeURIComponent(employeeId)}` : "/payroll/compensation-terms",
    ),

  createCompensationTerm: (body: CompensationTermInput) =>
    rawRequest<CompensationTerm>("POST", "/payroll/compensation-terms", { body }),
};

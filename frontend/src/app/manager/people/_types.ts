import type { CompensationTermInput, EmploymentTermInput } from "@/lib/api";
import type { Employee, Position, Qualification, Team } from "@/lib/types";

export type PeopleTab = "overview" | "employees" | "positions" | "teams" | "contracts";

export interface GroupedQual {
  positionId: string;
  positionName: string;
  certs: Qualification[];
  expiredCount: number;
  expiringCount: number;
}

export interface AttentionItem {
  employee: Employee;
  tags: Array<{ label: string; tone: "danger" | "warn" | "accent" }>;
}

export interface TeamSummary {
  team: Team;
  total: number;
  active: number;
  posBreakdown: Array<{ id: string; name: string; count: number }>;
  otMonth: number;
}

export interface PositionSummary {
  position: Position;
  qualifiedCount: number;
  expiredCount: number;
  pct: number;
}

export interface OverviewSummary {
  activeCount: number;
  inactiveCount: number;
  validCerts: number;
  expiredCerts: number;
  expiringCerts: number;
  highOtCount: number;
  alertCount: number;
  teamSummaries: TeamSummary[];
  positionSummaries: PositionSummary[];
  attentionList: AttentionItem[];
}

export interface EmployeeGroup {
  teamId: string;
  name: string;
  team: Team | null;
  items: Employee[];
}

export type EmpTermFormState = Omit<EmploymentTermInput, "employee_id">;
export type CompTermFormState = Omit<CompensationTermInput, "employee_id">;

export function resolveQualPositionId(q: Qualification, positions: Position[]): string {
  if (q.position_id && positions.some((p) => p.id === q.position_id)) {
    return q.position_id;
  }
  return positions.find((p) => p.required_certs.includes(q.cert_name))?.id ?? q.position_id;
}

export function qualMatchesPosition(q: Qualification, pos: Position): boolean {
  return q.position_id === pos.id || pos.required_certs.includes(q.cert_name);
}

export function createDefaultEmpTermForm(today: string): EmpTermFormState {
  return {
    contract_type: "INDEFINITE",
    effective_from: today,
    effective_to: null,
    standard_daily_minutes: 480,
    shift_break_minutes: 30,
    max_regular_shift_minutes: 480,
    weekly_rest_weekday: 7,
    is_paid_break: true,
    dependents_count: 0,
    tax_residency: "RESIDENT",
    social_insurance_eligible: true,
    health_insurance_eligible: true,
    unemployment_insurance_eligible: true,
    note: "",
  };
}

export function createDefaultCompTermForm(today: string): CompTermFormState {
  return {
    effective_from: today,
    effective_to: null,
    base_monthly_salary: 12000000,
    insurance_salary_base: 12000000,
    shift_allowance: 500000,
    meal_allowance: 730000,
    transport_allowance: 300000,
    other_taxable_allowance: 0,
    other_nontaxable_allowance: 0,
    note: "",
  };
}

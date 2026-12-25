import { CYCLE_ANCHOR, inferShiftCode, shiftLabel } from "@/lib/api";
import { fmtDateTime } from "@/lib/time";
import type { Employee, Position, Shift, Team } from "@/lib/types";

export interface OverviewCounts {
  pending_leaves: number;
  pending_consents: number;
  open_incidents: number;
  pending_proposals: number;
}

export type ShiftCode3 = "M" | "A" | "N" | "O";

export interface HeatmapCell {
  shift: Shift;
  required: number;
  assigned: number;
  shortage: number;
}

export interface OverviewActionItem {
  id: string;
  tone: "warn" | "danger" | "neutral";
  title: string;
  detail: string;
  href?: string;
  cta?: string;
  onClick?: () => void;
}

export interface IndexedTeam {
  team: Team;
  idx: number;
}

export interface YearWeekOption {
  ww: number;
  label: string;
  start: string;
}

export const ROTATION_8D: readonly ShiftCode3[] = ["M", "M", "A", "A", "N", "N", "O", "O"];

export const SHIFT3_META: Record<ShiftCode3, { label: string; time: string }> = {
  M: { label: "Ca sáng", time: "06:00–14:00" },
  A: { label: "Ca chiều", time: "14:00–22:00" },
  N: { label: "Ca đêm", time: "22:00–06:00" },
  O: { label: "Nghỉ", time: "Nghỉ" },
};

export const COMPACT_MATRIX_LIMIT = 6;

export function isoWeek1Monday(year: number): string {
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const dow = jan4.getUTCDay() || 7;
  const mon = new Date(jan4.getTime() - (dow - 1) * 86_400_000);
  return mon.toISOString().slice(0, 10);
}

export function isoWeeksInYear(year: number): number {
  const start = Date.parse(`${isoWeek1Monday(year)}T00:00:00Z`);
  const nextStart = Date.parse(`${isoWeek1Monday(year + 1)}T00:00:00Z`);
  return Math.round((nextStart - start) / 604_800_000);
}

export function isoWeekInfo(ymd: string): { fy: number; ww: number } {
  const year = Number(ymd.slice(0, 4));
  const nextW1 = isoWeek1Monday(year + 1);
  const currW1 = isoWeek1Monday(year);
  const fy = ymd >= nextW1 ? year + 1 : ymd < currW1 ? year - 1 : year;
  const w1 = fy === year ? currW1 : isoWeek1Monday(fy);
  const diffDays = Math.round(
    (Date.parse(`${ymd}T00:00:00Z`) - Date.parse(`${w1}T00:00:00Z`)) / 86_400_000,
  );
  return { fy, ww: Math.floor(diffDays / 7) + 1 };
}

export function shiftCodeForTeamDay(team: Team, teamIndex: number, ymd: string): ShiftCode3 {
  const anchor = new Date(`${team.cycle_start || CYCLE_ANCHOR}T00:00:00Z`).getTime();
  const target = new Date(`${ymd}T00:00:00Z`).getTime();
  const diffDays = Math.floor((target - anchor) / 86_400_000);
  const offset = (teamIndex % 4) * 2;
  const idx = (((diffDays + offset) % 8) + 8) % 8;
  return ROTATION_8D[idx];
}

export function shiftSlotKind(s: Shift): "M" | "A" | "N" {
  if (s.shift_code) return s.shift_code;
  if (s.shift_type === "night") return "N";
  return inferShiftCode(s.starts_at);
}

export function formatActiveShiftLabel(shift: Shift | undefined): string {
  if (!shift) return "Chưa chọn ca";
  return `${shiftLabel(shift.shift_code ?? shift.starts_at, shift.shift_type)} · ${fmtDateTime(shift.starts_at)}`;
}

export function isEmployeeQualifiedForPosition(
  employee: Employee,
  position: Position | undefined,
): boolean {
  if (!employee.active) return false;
  if (!position) return true;
  return employee.qualifications.some(
    (q) => q.position_id === position.id || position.required_certs.includes(q.cert_name),
  );
}

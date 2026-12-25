import type { Assignment, Employee, Requirement, Shift, Team } from "@/lib/types";
import { shiftKindOf, type ShiftKindCode } from "@/lib/time";

export interface ResolvedShiftKind {
  code: ShiftKindCode;
  label: string;
  shortLabel: string;
  timeRange: string;
}

export function resolveShiftKind(
  shift: Pick<Shift, "starts_at" | "shift_type" | "shift_code">,
): ResolvedShiftKind {
  if (shift.shift_code === "M") {
    return { code: "M", label: "Ca sáng", shortLabel: "Sáng (M)", timeRange: "06:00–14:00" };
  }
  if (shift.shift_code === "A") {
    return { code: "A", label: "Ca chiều", shortLabel: "Chiều (A)", timeRange: "14:00–22:00" };
  }
  if (shift.shift_code === "N") {
    return { code: "N", label: "Ca đêm", shortLabel: "Đêm (N)", timeRange: "22:00–06:00" };
  }
  return shiftKindOf(shift.starts_at, shift.shift_type);
}

const AVATAR_TONES = [
  { bg: "#e8f1ff", fg: "#1d4ed8" },
  { bg: "#ecfdf5", fg: "#047857" },
  { bg: "#fef3c7", fg: "#b45309" },
  { bg: "#f3e8ff", fg: "#7e22ce" },
  { bg: "#ffe4e6", fg: "#be123c" },
] as const;

export function avatarTone(name: string): { bg: string; fg: string } {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) {
    h = (h * 31 + name.charCodeAt(i)) % AVATAR_TONES.length;
  }
  return AVATAR_TONES[Math.abs(h) % AVATAR_TONES.length];
}

export function deriveRequirementTeamIds(
  req: Requirement,
  assignments: readonly Assignment[],
  empMap: Map<string, Employee>,
): string[] {
  if (req.team_id) return [req.team_id];
  const ids = new Set<string>();
  for (const a of assignments) {
    if (a.requirement_id !== req.id) continue;
    const tid = a.assigned_team_id || a.home_team_id || empMap.get(a.employee_id)?.team_id;
    if (tid) ids.add(tid);
  }
  return [...ids];
}

export function requirementHasTeam(
  req: Requirement,
  assignments: readonly Assignment[],
  empMap: Map<string, Employee>,
  teamId: string,
): boolean {
  if (!teamId) return true;
  if (req.team_id === teamId) return true;
  if (req.team_id) return false;
  return deriveRequirementTeamIds(req, assignments, empMap).includes(teamId);
}

export function deriveShiftTeamLabel(
  reqs: readonly Requirement[],
  assignments: readonly Assignment[],
  teamMap: Map<string, Team>,
  empMap: Map<string, Employee>,
): string {
  const codes = new Set<string>();
  for (const r of reqs) {
    for (const tid of deriveRequirementTeamIds(r, assignments, empMap)) {
      const code = teamMap.get(tid)?.code;
      if (code) codes.add(code);
    }
  }
  return [...codes].join("+");
}

export function deriveRequirementTeamNames(
  req: Requirement,
  assignments: readonly Assignment[],
  teamMap: Map<string, Team>,
  empMap: Map<string, Employee>,
): string {
  const names = new Set<string>();
  for (const tid of deriveRequirementTeamIds(req, assignments, empMap)) {
    const name = teamMap.get(tid)?.name;
    if (name) names.add(name);
  }
  return [...names].join(", ");
}

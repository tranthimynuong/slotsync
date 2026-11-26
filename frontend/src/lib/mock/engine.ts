// "Backend giả lập": kiểm tra ràng buộc, độ phủ, làm thêm và bộ tối ưu tham lam.
// Đây là phần thay thế FastAPI + CP-SAT khi chạy demo; giao diện chỉ hiển thị kết quả trả về.
import type { Assignment, Candidate, Change, Requirement, Shortage, Violation, ValidateResult, ValidationIssue, ObjectiveMetrics, SolverStatus } from "../types";
import { addDays, fmtDateTime, fmtHourRange, fmtMinutes, fmtRange, fmtDay, vnIso, vnParts, weekStartOf, ymdOf } from "../time";
import { type DB, type StoredDraft, teamPhase } from "./seed";

const T = (s: string) => Date.parse(s);
type Iv = [number, number];

export const isLocked = (a: { starts_at: string }) => T(a.starts_at) <= Date.now();

export const empName = (db: DB, id: string) => db.employees.find((e) => e.id === id)?.name ?? "Không rõ";
export const posName = (db: DB, id: string) => db.positions.find((p) => p.id === id)?.name ?? "";
const posNoun = (db: DB, id: string) => (id === "pos-bt" ? "kỹ thuật viên" : `nhân viên ${posName(db, id).toLowerCase()}`);

export function currentVersion(db: DB, ws: string) {
  const w = db.weeks.find((x) => x.week_start === ws);
  return w?.current_version_id ? db.versions.find((v) => v.id === w.current_version_id) ?? null : null;
}

// ───────── Kế hoạch làm việc bình thường ─────────
export function workPlan(db: DB, empId: string, from: number, to: number): Iv[] {
  const emp = db.employees.find((e) => e.id === empId);
  if (!emp) return [];
  const team = db.teams.find((t) => t.id === emp.team_id);
  const out: Iv[] = [];
  let day = addDays(ymdOf(new Date(from)), -1);
  const last = ymdOf(new Date(to));
  while (day <= last) {
    const ws = weekStartOf(day);
    const explicit = db.work_plans[empId]?.[ws];
    if (explicit) {
      for (const iv of explicit) if (ymdOf(iv.starts_at) === day) out.push([T(iv.starts_at), T(iv.ends_at)]);
    } else if (team) {
      const dow = vnParts(`${day}T12:00:00+07:00`).dow;
      if (team.work_days.includes(dow)) {
        const phase = teamPhase(team, ws);
        const tpl = db.templates.find((t) => t.shift_type === phase);
        if (tpl) {
          const st = emp.plan_override?.start ?? tpl.start_time;
          const en = emp.plan_override?.end ?? tpl.end_time;
          const s = vnIso(day, st);
          const e = en <= st ? vnIso(addDays(day, 1), en) : vnIso(day, en);
          out.push([T(s), T(e)]);
        }
      }
    }
    day = addDays(day, 1);
  }
  return out;
}

export function planIntervalsForWeek(db: DB, empId: string, ws: string) {
  const from = T(`${ws}T00:00:00+07:00`);
  const to = T(`${addDays(ws, 7)}T00:00:00+07:00`);
  return workPlan(db, empId, from, to)
    .filter(([s]) => s >= from && s < to)
    .map(([s, e]) => ({ starts_at: new Date(s).toISOString(), ends_at: new Date(e).toISOString() }));
}

function subtract(iv: Iv, cuts: Iv[]): Iv[] {
  let parts: Iv[] = [iv];
  for (const [cs, ce] of cuts) {
    const next: Iv[] = [];
    for (const [s, e] of parts) {
      if (ce <= s || cs >= e) next.push([s, e]);
      else {
        if (cs > s) next.push([s, cs]);
        if (ce < e) next.push([ce, e]);
      }
    }
    parts = next;
  }
  return parts;
}

export function overtimeIntervals(db: DB, empId: string, s: string, e: string): Iv[] {
  const a = T(s), b = T(e);
  return subtract([a, b], workPlan(db, empId, a, b));
}

const sumIv = (ivs: Iv[]) => ivs.reduce((n, [s, e]) => n + Math.round((e - s) / 60000), 0);

function minutesByDay(ivs: Iv[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const [s, e] of ivs) {
    let cur = s;
    while (cur < e) {
      const day = ymdOf(new Date(cur));
      const nextMid = T(`${addDays(day, 1)}T00:00:00+07:00`);
      const end = Math.min(e, nextMid);
      m.set(day, (m.get(day) ?? 0) + Math.round((end - cur) / 60000));
      cur = end;
    }
  }
  return m;
}

// ───────── Ngữ cảnh lịch ứng viên ─────────
export interface Ctx {
  db: DB;
  draftWeeks: Map<string, { requirements: Requirement[]; assignments: Assignment[]; draftId: string }>;
  leaveRequestId: string | null;
}

export function makeCtx(db: DB, drafts: StoredDraft[], leaveRequestId: string | null): Ctx {
  const m: Ctx["draftWeeks"] = new Map();
  for (const d of drafts) m.set(d.week_start, { requirements: d.requirements, assignments: d.assignments, draftId: d.id });
  return { db, draftWeeks: m, leaveRequestId };
}

function allAssignments(ctx: Ctx): Assignment[] {
  const out: Assignment[] = [];
  const seen = new Set<string>();
  for (const w of ctx.db.weeks) {
    seen.add(w.week_start);
    const d = ctx.draftWeeks.get(w.week_start);
    if (d) out.push(...d.assignments);
    else {
      const v = currentVersion(ctx.db, w.week_start);
      if (v) out.push(...v.assignments);
    }
  }
  for (const [ws, d] of ctx.draftWeeks) if (!seen.has(ws)) out.push(...d.assignments);
  return out;
}

function requirementOf(ctx: Ctx, reqId: string): Requirement | undefined {
  for (const d of ctx.draftWeeks.values()) {
    const r = d.requirements.find((x) => x.id === reqId);
    if (r) return r;
  }
  for (const v of ctx.db.versions) {
    const r = v.requirements.find((x) => x.id === reqId);
    if (r) return r;
  }
  return undefined;
}

export function checkCandidate(ctx: Ctx, empId: string, req: Requirement, s: string, e: string, exclude: Set<string> = new Set()): { violations: Violation[]; overtime: number } {
  const { db } = ctx;
  const v: Violation[] = [];
  const emp = db.employees.find((x) => x.id === empId);
  if (!emp) return { violations: [{ code: "INACTIVE", message: "Không tìm thấy nhân viên" }], overtime: 0 };
  if (!emp.active) v.push({ code: "INACTIVE", message: "Nhân viên đang ngừng hoạt động" });

  const quals = emp.qualifications.filter((q) => q.position_id === req.position_id);
  const valid = quals.find((q) => q.valid_from <= ymdOf(s) && (!q.valid_to || q.valid_to >= ymdOf(e)));
  if (!valid) {
    const pos = db.positions.find((p) => p.id === req.position_id);
    const expired = quals.find((q) => q.valid_to && q.valid_to < ymdOf(e));
    v.push({
      code: "SKILL_MISSING",
      message: expired
        ? `Chứng nhận ${expired.cert_name} hết hạn ${expired.valid_to!.split("-").reverse().join("/")}`
        : `Thiếu kỹ năng ${pos?.name.toLowerCase()} (${pos?.required_certs.join(", ")})`,
    });
  }

  const mine = allAssignments(ctx).filter((a) => a.employee_id === empId && !exclude.has(a.id));
  const rest = db.config.min_rest_minutes;
  for (const a of mine) {
    if (T(a.starts_at) < T(e) && T(s) < T(a.ends_at)) {
      v.push({ code: "OVERLAP", message: `Trùng giờ với phân công ${fmtRange(a.starts_at, a.ends_at)}` });
    } else if (T(a.ends_at) <= T(s)) {
      const gap = (T(s) - T(a.ends_at)) / 60000;
      if (gap < rest) v.push({ code: "REST_LT_12H", message: `Chỉ nghỉ ${fmtMinutes(gap)} sau phân công kết thúc ${fmtDateTime(a.ends_at)} (cần tối thiểu 12 giờ)` });
    } else if (T(a.starts_at) >= T(e)) {
      const gap = (T(a.starts_at) - T(e)) / 60000;
      if (gap < rest) v.push({ code: "REST_LT_12H", message: `Chỉ nghỉ ${fmtMinutes(gap)} trước phân công bắt đầu ${fmtDateTime(a.starts_at)} (cần tối thiểu 12 giờ)` });
    }
  }

  for (const l of db.leaves) {
    if (l.employee_id !== empId) continue;
    const applies = l.status === "approved" || (l.id === ctx.leaveRequestId && l.status === "pending");
    if (applies && T(l.starts_at) < T(e) && T(s) < T(l.ends_at)) {
      v.push({ code: "LEAVE_CONFLICT", message: `${l.status === "approved" ? "Trùng thời gian nghỉ đã duyệt" : "Trùng đơn nghỉ đang xử lý"} ${fmtRange(l.starts_at, l.ends_at)}` });
    }
  }

  const otIv = overtimeIntervals(db, empId, s, e);
  const overtime = sumIv(otIv);
  if (overtime > 0) {
    const byDay = minutesByDay(otIv);
    const others = mine.filter((a) => a.overtime_minutes > 0);
    const otherIv = others.flatMap((a) => overtimeIntervals(db, empId, a.starts_at, a.ends_at));
    const otherByDay = minutesByDay(otherIv);
    for (const [day, mins] of byDay) {
      const total = mins + (otherByDay.get(day) ?? 0);
      if (total > db.config.ot_day_max) {
        v.push({ code: "OVERTIME_LIMIT", message: `Vượt hạn mức làm thêm ngày ${day.split("-").reverse().slice(0, 2).join("/")}: ${fmtMinutes(total)} > ${fmtMinutes(db.config.ot_day_max)}` });
      }
    }
    const draftOt = others.filter((a) => [...ctx.draftWeeks.values()].some((d) => d.assignments.includes(a))).reduce((n, a) => n + a.overtime_minutes, 0);
    const month = emp.overtime_month_minutes + draftOt + overtime;
    if (month > db.config.ot_month_max) {
      v.push({ code: "OVERTIME_LIMIT", message: `Vượt hạn mức làm thêm tháng: đã có ${fmtMinutes(emp.overtime_month_minutes + draftOt)} + ${fmtMinutes(overtime)} > ${fmtMinutes(db.config.ot_month_max)}` });
    }
    const year = emp.overtime_year_minutes + draftOt + overtime;
    if (year > db.config.ot_year_max) {
      v.push({ code: "OVERTIME_LIMIT", message: `Vượt hạn mức làm thêm năm: ${fmtMinutes(year)} > ${fmtMinutes(db.config.ot_year_max)}` });
    }
  }
  return { violations: v, overtime };
}

// ───────── Độ phủ ─────────
export function computeShortages(db: DB, reqs: Requirement[], asgs: Assignment[]): Shortage[] {
  const out: Shortage[] = [];
  for (const r of reqs) {
    const shift = db.shifts.find((s) => s.id === r.shift_id);
    if (!shift) continue;
    const S = T(shift.starts_at), E = T(shift.ends_at);
    const mine = asgs.filter((a) => a.requirement_id === r.id);
    const pts = new Set<number>([S, E]);
    for (const a of mine) {
      pts.add(Math.max(S, Math.min(E, T(a.starts_at))));
      pts.add(Math.max(S, Math.min(E, T(a.ends_at))));
    }
    const sorted = [...pts].sort((a, b) => a - b);
    let cur: Shortage | null = null;
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i], b = sorted[i + 1];
      if (a === b) continue;
      const cover = mine.filter((x) => T(x.starts_at) <= a && T(x.ends_at) >= b).length;
      const missing = Math.max(0, r.required_count - cover);
      if (missing > 0) {
        if (cur && cur.missing_count === missing && T(cur.ends_at) === a) cur.ends_at = new Date(b).toISOString();
        else {
          cur = { requirement_id: r.id, shift_id: r.shift_id, position_id: r.position_id, starts_at: new Date(a).toISOString(), ends_at: new Date(b).toISOString(), missing_count: missing };
          out.push(cur);
        }
      } else cur = null;
    }
  }
  return out.map((s) => ({ ...s, starts_at: toVn(s.starts_at), ends_at: toVn(s.ends_at) }));
}

/** Chuẩn hóa ISO sang dạng +07:00 để hiển thị nhất quán. */
export function toVn(iso: string) {
  const p = vnParts(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.hh)}:${pad(p.mm)}:00+07:00`;
}

// ───────── Trạng thái làm thêm ─────────
export function consentFor(db: DB, draftId: string, a: Assignment) {
  return db.consents.find(
    (c) => c.draft_id === draftId && c.assignment_id === a.id && c.status !== "superseded" && c.employee_id === a.employee_id && c.starts_at === a.starts_at && c.ends_at === a.ends_at && c.overtime_minutes === a.overtime_minutes,
  );
}

export function decorate(ctx: Ctx, draftId: string, asgs: Assignment[]): Assignment[] {
  return asgs.map((a) => {
    const req = requirementOf(ctx, a.requirement_id);
    const emp = ctx.db.employees.find((e) => e.id === a.employee_id);
    const ot = sumIv(overtimeIntervals(ctx.db, a.employee_id, a.starts_at, a.ends_at));
    const base = { ...a, overtime_minutes: ot, locked: isLocked(a) };
    const c = ot > 0 ? consentFor(ctx.db, draftId, base) : undefined;
    return {
      ...base,
      consent_status: ot === 0 ? "not_required" : c ? (c.status as Assignment["consent_status"]) : a.consent_status === "approved" && draftId === "published" ? "approved" : "not_requested",
      kind: ot > 0 ? "overtime" : req && emp && emp.team_id !== req.team_id ? "transfer" : "regular",
    };
  });
}

export function diff(base: Assignment[], cur: Assignment[]): Change[] {
  const out: Change[] = [];
  const baseMap = new Map(base.map((a) => [a.id, a]));
  const curMap = new Map(cur.map((a) => [a.id, a]));
  for (const a of base) {
    const c = curMap.get(a.id);
    if (!c) out.push({ type: "removed", before: a, after: null });
    else if (c.employee_id !== a.employee_id || c.starts_at !== a.starts_at || c.ends_at !== a.ends_at) out.push({ type: "modified", before: a, after: c });
  }
  for (const c of cur) if (!baseMap.has(c.id)) out.push({ type: "added", before: null, after: c });
  return out;
}

// ───────── Ứng viên ─────────
export function listCandidates(ctx: Ctx, req: Requirement, s: string, e: string, exclude: Set<string>, onlyRelevant = true): Candidate[] {
  const { db } = ctx;
  const shiftId = req.shift_id;
  return db.employees
    .filter((emp) => !onlyRelevant || emp.qualifications.some((q) => q.position_id === req.position_id))
    .map((emp) => {
      const r = checkCandidate(ctx, emp.id, req, s, e, exclude);
      return {
        employee_id: emp.id,
        eligible: r.violations.length === 0,
        overtime_minutes: r.overtime,
        same_team: emp.team_id === req.team_id,
        preferred: db.preferences.some((p) => p.employee_id === emp.id && p.shift_id === shiftId),
        violations: r.violations,
      };
    })
    .sort((a, b) => {
      const ka = [a.eligible ? 0 : 1, a.same_team ? 0 : 1, a.overtime_minutes > 0 ? 1 : 0, a.preferred ? 0 : 1];
      const kb = [b.eligible ? 0 : 1, b.same_team ? 0 : 1, b.overtime_minutes > 0 ? 1 : 0, b.preferred ? 0 : 1];
      for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
      return empCode(db, a.employee_id).localeCompare(empCode(db, b.employee_id));
    });
}
const empCode = (db: DB, id: string) => db.employees.find((e) => e.id === id)?.code ?? "";

// ───────── Bộ tối ưu (tham lam, mô phỏng CP-SAT) ─────────
export function optimizeDrafts(db: DB, drafts: StoredDraft[], leaveRequestId: string | null, newId: (p: string) => string) {
  const ctx = makeCtx(db, drafts, leaveRequestId);
  const leave = leaveRequestId ? db.leaves.find((l) => l.id === leaveRequestId) : undefined;
  const rejected = new Map<string, Set<string>>();

  for (const d of drafts) {
    const entry = ctx.draftWeeks.get(d.week_start)!;
    // Người xin nghỉ không thể làm trong khoảng nghỉ; bỏ phân công trùng nghỉ đã duyệt.
    entry.assignments = entry.assignments.filter((a) => {
      if (isLocked(a)) return true;
      const onLeave = db.leaves.some(
        (l) => l.employee_id === a.employee_id && (l.status === "approved" || l.id === leave?.id) && T(l.starts_at) < T(a.ends_at) && T(a.starts_at) < T(l.ends_at),
      );
      return !onLeave;
    });
  }

  for (const d of drafts) {
    const entry = ctx.draftWeeks.get(d.week_start)!;
    const shortages = computeShortages(db, entry.requirements, entry.assignments).sort((a, b) => T(a.starts_at) - T(b.starts_at));
    for (const sh of shortages) {
      const req = entry.requirements.find((r) => r.id === sh.requirement_id)!;
      if (isLocked({ starts_at: sh.starts_at })) continue;
      for (let k = 0; k < sh.missing_count; k++) {
        const full = listCandidates(ctx, req, sh.starts_at, sh.ends_at, new Set());
        const pick = full.find((c) => c.eligible);
        if (pick) {
          entry.assignments.push(mkAsg(newId, req, pick.employee_id, sh.starts_at, sh.ends_at, pick.overtime_minutes));
          continue;
        }
        for (const c of full) {
          if (!c.violations.length) continue;
          const set = rejected.get(c.employee_id) ?? new Set<string>();
          c.violations.forEach((v) => set.add(`Cả ca ${fmtHourRange(sh.starts_at, sh.ends_at)}: ${v.message}`));
          rejected.set(c.employee_id, set);
        }
        const len = T(sh.ends_at) - T(sh.starts_at);
        const shift = db.shifts.find((x) => x.id === sh.shift_id)!;
        if (len !== T(shift.ends_at) - T(shift.starts_at)) continue;
        // Chia ca tại điểm giữa.
        const mid = toVn(new Date(T(sh.starts_at) + len / 2).toISOString());
        for (const [s, e] of [[sh.starts_at, mid], [mid, sh.ends_at]] as const) {
          const list = listCandidates(ctx, req, s, e, new Set());
          const p = list.find((c) => c.eligible);
          if (p) entry.assignments.push(mkAsg(newId, req, p.employee_id, s, e, p.overtime_minutes));
          else
            for (const c of list) {
              const set = rejected.get(c.employee_id) ?? new Set<string>();
              c.violations.forEach((v) => set.add(`Đoạn ${fmtHourRange(s, e)}: ${v.message}`));
              rejected.set(c.employee_id, set);
            }
        }
      }
    }
  }

  let shortageMinutes = 0;
  let prefs = 0;
  let offTeam = 0;
  let changed = 0;
  const results = drafts.map((d) => {
    const entry = ctx.draftWeeks.get(d.week_start)!;
    const sh = computeShortages(db, entry.requirements, entry.assignments);
    shortageMinutes += sh.reduce((n, s) => n + s.missing_count * Math.round((T(s.ends_at) - T(s.starts_at)) / 60000), 0);
    for (const a of entry.assignments) {
      const req = entry.requirements.find((r) => r.id === a.requirement_id);
      if (db.preferences.some((p) => p.employee_id === a.employee_id && p.shift_id === req?.shift_id)) prefs++;
      const emp = db.employees.find((e) => e.id === a.employee_id);
      if (req && emp && emp.team_id !== req.team_id) offTeam++;
    }
    changed += diff(d.base_assignments, entry.assignments).length;
    return { draft: d, assignments: entry.assignments, shortages: sh };
  });
  const anyOt = results.some((r) => r.assignments.some((a) => a.overtime_minutes > 0));
  const status: SolverStatus = shortageMinutes === 0 && !anyOt ? "OPTIMAL" : "FEASIBLE";
  const metrics: ObjectiveMetrics = { shortage_person_minutes: shortageMinutes, preferences_satisfied: prefs, off_team_or_rotation_assignments: offTeam, changed_assignments: changed };
  return {
    results,
    status,
    metrics,
    rejected: [...rejected.entries()].map(([employee_id, set]) => ({ employee_id, reasons: [...set] })),
  };
}

function mkAsg(newId: (p: string) => string, req: Requirement, empId: string, s: string, e: string, ot: number): Assignment {
  return { id: newId("asg"), requirement_id: req.id, employee_id: empId, starts_at: s, ends_at: e, overtime_minutes: ot, consent_status: ot > 0 ? "not_requested" : "not_required", locked: false };
}

// ───────── Kiểm tra bản nháp ─────────
export function draftStaleReason(db: DB, d: StoredDraft): { code: "DRAFT_STALE" | "INPUT_STALE"; message: string } | null {
  const w = db.weeks.find((x) => x.week_start === d.week_start);
  const cur = currentVersion(db, d.week_start);
  if ((cur?.id ?? null) !== d.base_version_id) {
    const base = db.versions.find((v) => v.id === d.base_version_id);
    return {
      code: "DRAFT_STALE",
      message: `Lịch hiện hành đã chuyển sang phiên bản ${cur?.number ?? "mới"} sau khi bản nháp được tạo từ phiên bản ${base?.number ?? "–"}. Tạo lại bản nháp từ lịch hiện hành.`,
    };
  }
  if (w && w.input_revision !== d.base_input_revision) {
    return { code: "INPUT_STALE", message: `Dữ liệu đầu vào của tuần đã thay đổi (lần sửa ${d.base_input_revision} → ${w.input_revision}). Chạy tối ưu lại để cập nhật phương án.` };
  }
  return null;
}

export function validateDrafts(db: DB, drafts: StoredDraft[], leaveRequestId: string | null): ValidateResult & { per: Map<string, ValidateResult> } {
  const ctx = makeCtx(db, drafts, leaveRequestId);
  const per = new Map<string, ValidateResult>();
  const allErr: ValidationIssue[] = [];
  const allWarn: ValidationIssue[] = [];
  const allSh: Shortage[] = [];
  const consentAgg = { complete: true, not_requested: [] as string[], pending: [] as string[], rejected: [] as string[] };

  for (const d of drafts) {
    const errors: ValidationIssue[] = [];
    const warnings: ValidationIssue[] = [];
    const stale = draftStaleReason(db, d);
    if (stale) errors.push({ code: stale.code, message: stale.message, action: stale.code === "DRAFT_STALE" ? "reload" : "reoptimize" });

    const asgs = decorate(ctx, d.id, d.assignments);
    const shortages = computeShortages(db, d.requirements, asgs);
    for (const s of shortages) {
      const shift = db.shifts.find((x) => x.id === s.shift_id)!;
      errors.push({
        code: "INCOMPLETE_COVERAGE",
        message: `Thiếu ${s.missing_count} ${posNoun(db, s.position_id)} từ ${fmtHourRange(s.starts_at, s.ends_at).replace("–", " đến ")} · ${shift.shift_type === "night" ? "ca đêm" : "ca ngày"} ${fmtDay(shift.starts_at)}`,
        action: "add_people",
        details: { shortage: s },
      });
    }
    for (const a of asgs) {
      if (a.locked) continue;
      const req = d.requirements.find((r) => r.id === a.requirement_id);
      if (!req) continue;
      const r = checkCandidate(ctx, a.employee_id, req, a.starts_at, a.ends_at, new Set([a.id]));
      for (const v of r.violations) {
        errors.push({ code: "INVALID_ASSIGNMENT", message: `${empName(db, a.employee_id)} · ${fmtRange(a.starts_at, a.ends_at)}: ${v.message}`, action: v.code === "LEAVE_CONFLICT" ? "reoptimize" : "fix_assignment", details: { assignment_id: a.id, violation: v.code } });
      }
    }
    const consent = { complete: true, not_requested: [] as string[], pending: [] as string[], rejected: [] as string[] };
    for (const a of asgs) {
      const label = `${empName(db, a.employee_id)} · ${fmtRange(a.starts_at, a.ends_at)} · làm thêm ${fmtMinutes(a.overtime_minutes)}`;
      if (a.consent_status === "not_requested") {
        consent.not_requested.push(a.id);
        errors.push({ code: "OVERTIME_CONSENT_REQUIRED", message: `Chưa gửi yêu cầu đồng ý: ${label}`, action: "send_consent", details: { assignment_id: a.id } });
      } else if (a.consent_status === "pending") {
        consent.pending.push(a.id);
        errors.push({ code: "OVERTIME_CONSENT_REQUIRED", message: `Đang chờ đồng ý làm thêm: ${label}`, action: "reload", details: { assignment_id: a.id } });
      } else if (a.consent_status === "rejected") {
        consent.rejected.push(a.id);
        errors.push({ code: "OVERTIME_CONSENT_REQUIRED", message: `Đã từ chối làm thêm: ${label}. Chọn người khác hoặc chạy tối ưu lại.`, action: "fix_assignment", details: { assignment_id: a.id } });
      }
    }
    consent.complete = !consent.not_requested.length && !consent.pending.length && !consent.rejected.length;

    if (d.leave_request_id) {
      const leave = db.leaves.find((l) => l.id === d.leave_request_id);
      if (leave && leave.status === "pending") {
        const weeks = affectedWeeks(db, leave.id);
        const missing = weeks.filter((ws) => !drafts.some((x) => x.week_start === ws));
        if (missing.length)
          warnings.push({ code: "INCOMPLETE_LEAVE_WEEKS", message: `Đơn nghỉ còn ảnh hưởng tuần ${missing.map((w) => w.split("-").reverse().slice(0, 2).join("/")).join(", ")}. Công bố cần xử lý tất cả tuần liên quan cùng lúc.`, action: "reload", details: { weeks: missing } });
      }
    }

    const res: ValidateResult = {
      valid: errors.length === 0,
      revision: d.revision,
      coverage: { complete: shortages.length === 0, shortages },
      consent,
      errors,
      warnings,
      checked_at: new Date().toISOString(),
    };
    per.set(d.id, res);
    allErr.push(...errors);
    allWarn.push(...warnings);
    allSh.push(...shortages);
    consentAgg.not_requested.push(...consent.not_requested);
    consentAgg.pending.push(...consent.pending);
    consentAgg.rejected.push(...consent.rejected);
  }
  consentAgg.complete = !consentAgg.not_requested.length && !consentAgg.pending.length && !consentAgg.rejected.length;
  return {
    valid: allErr.length === 0,
    revision: drafts[0]?.revision ?? 0,
    coverage: { complete: allSh.length === 0, shortages: allSh },
    consent: consentAgg,
    errors: allErr,
    warnings: allWarn,
    checked_at: new Date().toISOString(),
    per,
  };
}

export function affectedAssignments(db: DB, leaveId: string) {
  const l = db.leaves.find((x) => x.id === leaveId);
  if (!l) return [];
  const out: { a: Assignment; ws: string; req: Requirement }[] = [];
  for (const w of db.weeks) {
    const v = currentVersion(db, w.week_start);
    if (!v) continue;
    for (const a of v.assignments) {
      if (a.employee_id === l.employee_id && T(a.starts_at) < T(l.ends_at) && T(l.starts_at) < T(a.ends_at)) {
        const req = v.requirements.find((r) => r.id === a.requirement_id)!;
        out.push({ a, ws: w.week_start, req });
      }
    }
  }
  return out;
}

export function affectedWeeks(db: DB, leaveId: string) {
  return [...new Set(affectedAssignments(db, leaveId).map((x) => x.ws))].sort();
}

// Bộ định tuyến giả lập cho các endpoint /api/v1 trong THIET_KE_API.md.
// Chạy hoàn toàn trong trình duyệt; dữ liệu lưu localStorage để demo nhiều vai trò.
import type { Assignment, Draft, DraftSummary, LeaveRequest, Requirement, ScheduleVersion, AffectedWeek } from "../types";
import { addDays, fmtDay, fmtHourRange, fmtMinutes, fmtRange, vnIso, weekStartOf, weekLabel, ymdOf } from "../time";
import { createSeed, type Branch, type DB, type StoredDraft, POS_BT } from "./seed";
import {
  affectedAssignments,
  affectedWeeks,
  computeShortages,
  currentVersion,
  decorate,
  diff,
  draftStaleReason,
  empName,
  isLocked,
  listCandidates,
  makeCtx,
  optimizeDrafts,
  planIntervalsForWeek,
  posName,
  validateDrafts,
  toVn,
} from "./engine";

const KEY = "slotsync-mock-db-v3";
let db: DB | null = null;

function load(): DB {
  if (db) return db;
  if (typeof window !== "undefined") {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as DB;
        // Dữ liệu tạo ở tuần khác thì nạp lại để các tuần tương đối vẫn đúng.
        if (weekStartOf(new Date(parsed.seeded_at)) === weekStartOf(new Date())) db = parsed;
      }
    } catch {
      /* bỏ qua dữ liệu hỏng */
    }
  }
  if (!db) db = createSeed(2);
  return db;
}
function save() {
  if (typeof window !== "undefined" && db) localStorage.setItem(KEY, JSON.stringify(db));
}
export function resetMock(branch: Branch) {
  db = createSeed(branch);
  save();
}
export function mockBranch(): Branch {
  return load().branch;
}

class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details: Record<string, unknown> = {}) {
    super(message);
  }
}
const err = (status: number, code: string, message: string, details: Record<string, unknown> = {}) => new HttpError(status, code, message, details);

const newId = (p: string) => {
  const d = load();
  d.seq += 1;
  return `${p}-${d.seq.toString(36)}`;
};
const nowIso = () => new Date().toISOString();

interface Req {
  method: string;
  path: string;
  query: URLSearchParams;
  body: any;
  token: string | null;
  idempotencyKey: string | null;
}
type Handler = (r: Req, p: string[], user: DB["users"][number] | null) => { status?: number; body?: unknown } | unknown;

// ───────── trình bày dữ liệu ─────────
function versionOut(v: ScheduleVersion | (Omit<ScheduleVersion, "shortages"> & { shortages?: unknown })): ScheduleVersion {
  const d = load();
  const assignments = v.assignments.map((a) => ({ ...a, locked: isLocked(a) }));
  return { ...(v as ScheduleVersion), assignments, shortages: computeShortages(d, v.requirements, assignments) };
}

function draftOut(sd: StoredDraft): Draft {
  const d = load();
  const ctx = makeCtx(d, [sd], sd.leave_request_id);
  const assignments = decorate(ctx, sd.id, sd.assignments);
  const stale = draftStaleReason(d, sd);
  return {
    id: sd.id,
    week_start: sd.week_start,
    revision: sd.revision,
    base_version_id: sd.base_version_id,
    leave_request_id: sd.leave_request_id,
    requirements: sd.requirements,
    assignments,
    shortages: computeShortages(d, sd.requirements, assignments),
    changes: diff(sd.base_assignments, assignments),
    solver: sd.solver,
    stale: !!stale,
    stale_reason: stale?.message ?? null,
    created_at: sd.created_at,
    updated_at: sd.updated_at,
  };
}

function draftSummary(sd: StoredDraft): DraftSummary {
  const out = draftOut(sd);
  return {
    id: sd.id,
    week_start: sd.week_start,
    revision: sd.revision,
    base_version_id: sd.base_version_id,
    leave_request_id: sd.leave_request_id,
    shortage_count: out.shortages.length,
    pending_consents: out.assignments.filter((a) => a.consent_status === "pending" || a.consent_status === "not_requested").length,
    stale: out.stale,
    solver_status: sd.solver?.solver_status ?? null,
    updated_at: sd.updated_at,
  };
}

function draftWeekStatus(sd: StoredDraft | undefined): AffectedWeek["draft_status"] {
  if (!sd) return "none";
  const out = draftOut(sd);
  if (out.stale) return "stale";
  if (!sd.solver) return "draft";
  if (out.shortages.length) return "short";
  if (out.assignments.some((a) => a.consent_status !== "not_required" && a.consent_status !== "approved")) return "pending_consent";
  return "ready";
}

function leaveOut(l: DB["leaves"][number]): LeaveRequest {
  const d = load();
  const affected = l.status === "pending" ? affectedAssignments(d, l.id) : [];
  const weeks = [...new Set(affected.map((x) => x.ws))].sort();
  return {
    ...l,
    affected: affected.map(({ a, ws, req }) => ({ shift_id: req.shift_id, assignment_id: a.id, week_start: ws, position_id: req.position_id, starts_at: a.starts_at, ends_at: a.ends_at })),
    affected_weeks: weeks.map((ws) => {
      const sd = d.drafts.find((x) => x.status === "open" && x.week_start === ws && x.leave_request_id === l.id);
      return { week_start: ws, draft_id: sd?.id ?? null, draft_status: draftWeekStatus(sd) };
    }),
  };
}

function notify(userId: string, title: string, body: string, link: string | null) {
  load().notifications.unshift({ id: newId("ntf"), user_id: userId, title, body, created_at: nowIso(), read: false, link });
}
const userOfEmp = (empId: string) => load().users.find((u) => u.employee_id === empId);
function audit(actor: string, action: string, target: string, detail: string) {
  load().audit.unshift({ id: newId("aud"), actor, action, target, created_at: nowIso(), detail });
}

function requireRole(user: DB["users"][number] | null, role: "manager" | "employee") {
  if (!user) throw err(401, "UNAUTHENTICATED", "Phiên đăng nhập đã hết hạn");
  if (user.role !== role) throw err(403, "FORBIDDEN", "Vai trò của bạn không có quyền thực hiện thao tác này");
}

function getDraft(id: string): StoredDraft {
  const sd = load().drafts.find((x) => x.id === id && x.status !== "discarded");
  if (!sd) throw err(404, "NOT_FOUND", "Không tìm thấy bản nháp");
  return sd;
}

function checkRevision(sd: StoredDraft, expected: unknown) {
  if (expected !== undefined && expected !== null && Number(expected) !== sd.revision) {
    throw err(409, "DRAFT_STALE", "Bản nháp đã được thay đổi ở nơi khác. Tải lại để lấy phiên bản mới nhất.", { current_revision: sd.revision });
  }
}

function bumpInput(ws: string) {
  const w = load().weeks.find((x) => x.week_start === ws);
  if (w) w.input_revision += 1;
}

function createDraft(ws: string, leaveId: string | null): StoredDraft {
  const d = load();
  const cur = currentVersion(d, ws);
  let w = d.weeks.find((x) => x.week_start === ws);
  if (!w) {
    w = { week_start: ws, input_revision: 1, current_version_id: null };
    d.weeks.push(w);
    d.weeks.sort((a, b) => a.week_start.localeCompare(b.week_start));
  }
  // Mỗi tuần + đơn nghỉ chỉ giữ một bản nháp mở.
  d.drafts.filter((x) => x.status === "open" && x.week_start === ws && x.leave_request_id === leaveId).forEach((x) => (x.status = "discarded"));
  let requirements: Requirement[];
  if (cur) requirements = JSON.parse(JSON.stringify(cur.requirements));
  else {
    // Tuần chưa có lịch: định biên mặc định theo tổ phụ trách mỗi ca.
    requirements = [];
    for (const s of d.shifts.filter((x) => weekStartOf(x.starts_at.slice(0, 10)) === ws)) {
      const dow = new Date(Date.parse(s.starts_at) + 7 * 3600_000).getUTCDay() || 7;
      const team = d.teams.find((t) => t.work_days.includes(dow) && phaseOf(t, ws) === s.shift_type);
      if (!team) continue;
      requirements.push({ id: newId("req"), shift_id: s.id, position_id: "pos-vh", team_id: team.id, required_count: 3 });
      requirements.push({ id: newId("req"), shift_id: s.id, position_id: POS_BT, team_id: team.id, required_count: 2 });
    }
  }
  const sd: StoredDraft = {
    id: newId("draft"),
    week_start: ws,
    revision: 1,
    base_version_id: cur?.id ?? null,
    base_input_revision: w.input_revision,
    leave_request_id: leaveId,
    requirements,
    assignments: cur ? JSON.parse(JSON.stringify(cur.assignments)) : [],
    base_assignments: cur ? JSON.parse(JSON.stringify(cur.assignments)) : [],
    solver: null,
    status: "open",
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  d.drafts.push(sd);
  return sd;
}
import { teamPhase as phaseOf } from "./seed";

function invalidateConsents(sd: StoredDraft) {
  const d = load();
  const ctx = makeCtx(d, [sd], sd.leave_request_id);
  const decorated = decorate(ctx, sd.id, sd.assignments);
  for (const c of d.consents.filter((x) => x.draft_id === sd.id && x.status !== "superseded")) {
    const a = decorated.find((x) => x.id === c.assignment_id);
    if (!a || a.employee_id !== c.employee_id || a.starts_at !== c.starts_at || a.ends_at !== c.ends_at || a.overtime_minutes !== c.overtime_minutes) {
      c.status = "superseded";
      const u = userOfEmp(c.employee_id);
      if (u) notify(u.id, "Đề xuất làm thêm đã thay đổi", `Đề xuất ${fmtRange(c.starts_at, c.ends_at)} không còn hiệu lực.`, "/employee/overtime");
    }
  }
}

// ───────── endpoint ─────────
const routes: [string, RegExp, Handler][] = [];
const on = (method: string, pattern: string, h: Handler) => routes.push([method, new RegExp("^" + pattern.replace(/\{[^}]+\}/g, "([^/]+)") + "$"), h]);

on("POST", "/auth/login", (r) => {
  const d = load();
  const email = String(r.body?.email ?? "").trim().toLowerCase();
  const password = String(r.body?.password ?? "");
  if (!email || !password) throw err(422, "INVALID_INPUT", "Nhập email và mật khẩu", { fields: { email: !email, password: !password } });
  const u = d.users.find((x) => x.email === email);
  if (!u || u.password !== password) throw err(401, "UNAUTHENTICATED", "Email hoặc mật khẩu không đúng");
  const emp = u.employee_id ? d.employees.find((e) => e.id === u.employee_id) : null;
  if (emp && !emp.active) throw err(403, "FORBIDDEN", "Tài khoản đang ngừng hoạt động");
  const token = `tok-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const expires_in = 8 * 3600;
  d.sessions.push({ token, user_id: u.id, expires_at: Date.now() + expires_in * 1000 });
  return { access_token: token, token_type: "bearer", expires_in, role: u.role, user_id: u.id, employee_id: u.employee_id, name: u.name };
});

on("GET", "/auth/me", (_r, _p, u) => {
  if (!u) throw err(401, "UNAUTHENTICATED", "Phiên đăng nhập đã hết hạn");
  return { user_id: u.id, role: u.role, employee_id: u.employee_id, email: u.email, name: u.name };
});

on("POST", "/auth/logout", (r) => {
  const d = load();
  d.sessions = d.sessions.filter((s) => s.token !== r.token);
  return { ok: true };
});

// Danh mục
on("GET", "/teams", (_r, _p, u) => {
  requireRole(u, "manager");
  const d = load();
  return { items: d.teams.map((t) => ({ ...t, member_count: d.employees.filter((e) => e.team_id === t.id && e.active).length })) };
});
on("POST", "/teams", (r, _p, u) => {
  requireRole(u, "manager");
  const b = r.body ?? {};
  if (!b.name || !b.code) throw err(422, "INVALID_INPUT", "Nhập mã và tên tổ");
  const t = { id: newId("team"), code: b.code, name: b.name, cycle_start: b.cycle_start ?? weekStartOf(), first_phase: b.first_phase ?? "day", work_days: b.work_days ?? [1, 2, 3, 4] };
  load().teams.push(t);
  return { status: 201, body: t };
});
on("PATCH", "/teams/{id}", (r, [id], u) => {
  requireRole(u, "manager");
  const t = load().teams.find((x) => x.id === id);
  if (!t) throw err(404, "NOT_FOUND", "Không tìm thấy tổ");
  if (r.body.cycle_start && weekStartOf(r.body.cycle_start) !== r.body.cycle_start) throw err(422, "INVALID_INPUT", "Ngày bắt đầu chu kỳ phải là thứ Hai");
  if (r.body.work_days && !r.body.work_days.length) throw err(422, "INVALID_INPUT", "Chọn ít nhất một ngày làm việc");
  Object.assign(t, r.body);
  load().weeks.forEach((w) => (w.input_revision += 1));
  return t;
});

on("GET", "/positions", (_r, _p, u) => {
  if (!u) throw err(401, "UNAUTHENTICATED", "Phiên đăng nhập đã hết hạn");
  return { items: load().positions };
});
on("POST", "/positions", (r, _p, u) => {
  requireRole(u, "manager");
  const b = r.body ?? {};
  if (!b.code || !b.name) throw err(422, "INVALID_INPUT", "Nhập mã và tên vị trí");
  if (load().positions.some((p) => p.code === b.code)) throw err(422, "INVALID_INPUT", "Mã vị trí đã tồn tại");
  const p = { id: newId("pos"), code: b.code, name: b.name, required_certs: b.required_certs ?? [], description: b.description ?? "" };
  load().positions.push(p);
  return { status: 201, body: p };
});
on("PATCH", "/positions/{id}", (r, [id], u) => {
  requireRole(u, "manager");
  const p = load().positions.find((x) => x.id === id);
  if (!p) throw err(404, "NOT_FOUND", "Không tìm thấy vị trí");
  Object.assign(p, r.body);
  return p;
});

on("GET", "/employees", (r, _p, u) => {
  requireRole(u, "manager");
  const d = load();
  const q = (r.query.get("q") ?? "").trim().toLowerCase();
  const team = r.query.get("team_id");
  const pos = r.query.get("position_id");
  const active = r.query.get("active");
  const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
  const items = d.employees.filter(
    (e) =>
      (!q || norm(e.name).includes(norm(q)) || e.code.toLowerCase().includes(q)) &&
      (!team || e.team_id === team) &&
      (!pos || e.qualifications.some((x) => x.position_id === pos)) &&
      (active === null || active === "" || String(e.active) === active),
  );
  return { items };
});
on("GET", "/employees/{id}", (_r, [id], u) => {
  requireRole(u, "manager");
  const e = load().employees.find((x) => x.id === id);
  if (!e) throw err(404, "NOT_FOUND", "Không tìm thấy nhân viên");
  return e;
});
on("POST", "/employees", (r, _p, u) => {
  requireRole(u, "manager");
  const d = load();
  const b = r.body ?? {};
  if (!b.code || !b.name || !b.team_id) throw err(422, "INVALID_INPUT", "Nhập mã, tên và tổ gốc");
  if (d.employees.some((e) => e.code === b.code)) throw err(422, "INVALID_INPUT", "Mã nhân viên đã tồn tại");
  const e = { id: newId("emp"), code: b.code, name: b.name, email: b.email ?? `${b.code.toLowerCase()}@slotsync.vn`, team_id: b.team_id, active: true, qualifications: b.qualifications ?? [], overtime_month_minutes: 0, overtime_year_minutes: 0 };
  d.employees.push(e);
  return { status: 201, body: e };
});
on("PATCH", "/employees/{id}", (r, [id], u) => {
  requireRole(u, "manager");
  const d = load();
  const e = d.employees.find((x) => x.id === id);
  if (!e) throw err(404, "NOT_FOUND", "Không tìm thấy nhân viên");
  if (r.body.name !== undefined && !String(r.body.name).trim()) throw err(422, "INVALID_INPUT", "Tên không được để trống");
  Object.assign(e, r.body);
  d.weeks.forEach((w) => (w.input_revision += 1));
  return e;
});
on("PUT", "/employees/{id}/qualifications", (r, [id], u) => {
  requireRole(u, "manager");
  const d = load();
  const e = d.employees.find((x) => x.id === id);
  if (!e) throw err(404, "NOT_FOUND", "Không tìm thấy nhân viên");
  const items = r.body?.items ?? [];
  for (const q of items) {
    if (!q.position_id || !q.cert_name || !q.valid_from) throw err(422, "INVALID_INPUT", "Mỗi năng lực cần vị trí, chứng nhận và ngày hiệu lực");
    if (q.valid_to && q.valid_to < q.valid_from) throw err(422, "INVALID_INPUT", `Ngày hết hạn ${q.cert_name} phải sau ngày hiệu lực`);
  }
  e.qualifications = items;
  d.weeks.forEach((w) => (w.input_revision += 1));
  return { items: e.qualifications };
});
on("GET", "/employees/{id}/work-plan", (r, [id], u) => {
  requireRole(u, "manager");
  const ws = r.query.get("week_start") ?? weekStartOf();
  return { week_start: ws, items: planIntervalsForWeek(load(), id, ws).map((x) => ({ starts_at: toVn(x.starts_at), ends_at: toVn(x.ends_at) })) };
});
on("PUT", "/employees/{id}/work-plan", (r, [id], u) => {
  requireRole(u, "manager");
  const d = load();
  const ws = r.body?.week_start;
  if (!ws) throw err(422, "INVALID_INPUT", "Thiếu week_start");
  const items = (r.body?.items ?? []) as { starts_at: string; ends_at: string }[];
  for (const it of items) if (Date.parse(it.ends_at) <= Date.parse(it.starts_at)) throw err(422, "INVALID_INPUT", "Giờ kết thúc phải sau giờ bắt đầu");
  d.work_plans[id] = { ...(d.work_plans[id] ?? {}), [ws]: items };
  bumpInput(ws);
  return { week_start: ws, items };
});

// Mẫu ca và ca
on("GET", "/shift-templates", (_r, _p, u) => {
  requireRole(u, "manager");
  return { items: load().templates };
});
const validTpl = (b: any) => {
  if (!b.name?.trim()) throw err(422, "INVALID_INPUT", "Nhập tên mẫu ca", { field: "name" });
  if (!/^\d{2}:\d{2}$/.test(b.start_time ?? "") || !/^\d{2}:\d{2}$/.test(b.end_time ?? "")) throw err(422, "INVALID_INPUT", "Nhập giờ bắt đầu và kết thúc", { field: "time" });
  if (b.start_time === b.end_time) throw err(422, "INVALID_INPUT", "Giờ bắt đầu và kết thúc không được bằng nhau", { field: "end_time" });
};
on("POST", "/shift-templates", (r, _p, u) => {
  requireRole(u, "manager");
  validTpl(r.body ?? {});
  const t = { id: newId("tpl"), name: r.body.name.trim(), shift_type: r.body.shift_type ?? "day", start_time: r.body.start_time, end_time: r.body.end_time };
  load().templates.push(t);
  return { status: 201, body: t };
});
on("PATCH", "/shift-templates/{id}", (r, [id], u) => {
  requireRole(u, "manager");
  const t = load().templates.find((x) => x.id === id);
  if (!t) throw err(404, "NOT_FOUND", "Không tìm thấy mẫu ca");
  validTpl({ ...t, ...r.body });
  Object.assign(t, r.body);
  return t;
});
on("DELETE", "/shift-templates/{id}", (_r, [id], u) => {
  requireRole(u, "manager");
  const d = load();
  d.templates = d.templates.filter((x) => x.id !== id);
  return { status: 204 };
});

on("GET", "/shifts", (r, _p, u) => {
  requireRole(u, "manager");
  const ws = r.query.get("week_start") ?? weekStartOf();
  return { items: load().shifts.filter((s) => weekStartOf(ymdOf(s.starts_at)) === ws).sort((a, b) => a.starts_at.localeCompare(b.starts_at)) };
});
on("POST", "/shifts/generate", (r, _p, u) => {
  requireRole(u, "manager");
  const d = load();
  const ws = r.body?.week_start;
  const ids: string[] = r.body?.template_ids ?? [];
  if (!ws || weekStartOf(ws) !== ws) throw err(422, "INVALID_INPUT", "Chọn tuần bắt đầu từ thứ Hai");
  if (!ids.length) throw err(422, "INVALID_INPUT", "Chọn ít nhất một mẫu ca");
  const created: string[] = [];
  const reused: string[] = [];
  for (const tid of ids) {
    const t = d.templates.find((x) => x.id === tid);
    if (!t) continue;
    for (let i = 0; i < 7; i++) {
      const day = addDays(ws, i);
      const s = vnIso(day, t.start_time);
      const e = t.end_time < t.start_time ? vnIso(addDays(day, 1), t.end_time) : vnIso(day, t.end_time);
      const exist = d.shifts.find((x) => x.shift_type === t.shift_type && x.starts_at === s && x.ends_at === e);
      if (exist) reused.push(exist.id);
      else {
        const dd = day.slice(8, 10) + day.slice(5, 7);
        const sh = { id: newId("sh"), code: `${t.shift_type === "day" ? "N" : "Đ"}-${dd}${t.start_time === "07:00" || t.start_time === "19:00" ? "" : "-" + t.start_time.replace(":", "")}`, shift_type: t.shift_type, starts_at: s, ends_at: e, template_id: t.id };
        d.shifts.push(sh);
        created.push(sh.id);
      }
    }
  }
  if (!d.weeks.some((w) => w.week_start === ws)) {
    d.weeks.push({ week_start: ws, input_revision: 1, current_version_id: null });
    d.weeks.sort((a, b) => a.week_start.localeCompare(b.week_start));
  }
  return { status: 201, body: { week_start: ws, created, reused, items: d.shifts.filter((x) => weekStartOf(ymdOf(x.starts_at)) === ws) } };
});
on("POST", "/shifts", (r, _p, u) => {
  requireRole(u, "manager");
  const b = r.body ?? {};
  if (!b.starts_at || !b.ends_at || Date.parse(b.ends_at) <= Date.parse(b.starts_at)) throw err(422, "INVALID_INPUT", "Giờ kết thúc phải sau giờ bắt đầu");
  const sh = { id: newId("sh"), code: b.code ?? "CA", shift_type: b.shift_type ?? "day", starts_at: b.starts_at, ends_at: b.ends_at, template_id: null };
  load().shifts.push(sh);
  return { status: 201, body: sh };
});

// Lịch tuần
on("GET", "/schedule-weeks/{ws}", (_r, [ws], u) => {
  requireRole(u, "manager");
  const d = load();
  const w = d.weeks.find((x) => x.week_start === ws);
  const cur = currentVersion(d, ws);
  return {
    week_start: ws,
    input_revision: w?.input_revision ?? 0,
    current_version: cur ? versionOut(cur) : null,
    drafts: d.drafts.filter((x) => x.week_start === ws && x.status === "open").map(draftSummary),
    shifts: d.shifts.filter((s) => weekStartOf(ymdOf(s.starts_at)) === ws).sort((a, b) => a.starts_at.localeCompare(b.starts_at)),
  };
});
on("GET", "/schedule-versions", (r, _p, u) => {
  requireRole(u, "manager");
  const ws = r.query.get("week_start");
  return { items: load().versions.filter((v) => !ws || v.week_start === ws).sort((a, b) => b.published_at.localeCompare(a.published_at)).map((v) => ({ ...versionOut(v), assignment_count: v.assignments.length })) };
});
on("POST", "/schedule-weeks/{ws}/drafts", (r, [ws], u) => {
  requireRole(u, "manager");
  const d = load();
  if (weekStartOf(ws) !== ws) throw err(422, "INVALID_INPUT", "week_start phải là thứ Hai");
  const hasShifts = d.shifts.some((s) => weekStartOf(ymdOf(s.starts_at)) === ws);
  if (!hasShifts) throw err(422, "INVALID_INPUT", "Tuần chưa có ca. Sinh ca từ mẫu trước khi tạo bản nháp.");
  const leaveId = r.body?.leave_request_id ?? null;
  if (leaveId && !d.leaves.some((l) => l.id === leaveId)) throw err(404, "NOT_FOUND", "Không tìm thấy đơn nghỉ");
  const sd = createDraft(ws, leaveId);
  audit(u!.name, "create_draft", `Tuần ${ws}`, leaveId ? `Tái lập lịch cho đơn nghỉ ${leaveId}` : "Tạo bản nháp");
  return { status: 201, body: draftOut(sd) };
});
on("GET", "/schedule-drafts", (r, _p, u) => {
  requireRole(u, "manager");
  const ws = r.query.get("week_start");
  return { items: load().drafts.filter((x) => x.status === "open" && (!ws || x.week_start === ws)).map(draftSummary) };
});
on("GET", "/schedule-drafts/{id}", (_r, [id], u) => {
  requireRole(u, "manager");
  return draftOut(getDraft(id));
});
on("DELETE", "/schedule-drafts/{id}", (_r, [id], u) => {
  requireRole(u, "manager");
  getDraft(id).status = "discarded";
  return { status: 204 };
});
on("PUT", "/schedule-drafts/{id}/requirements", (r, [id], u) => {
  requireRole(u, "manager");
  const d = load();
  const sd = getDraft(id);
  checkRevision(sd, r.body?.expected_revision);
  const items = (r.body?.items ?? []) as Requirement[];
  const seen = new Set<string>();
  for (const it of items) {
    if (!it.shift_id || !it.position_id || !it.team_id) throw err(422, "INVALID_INPUT", "Mỗi dòng định biên cần ca, vị trí và tổ");
    if (!Number.isInteger(it.required_count) || it.required_count < 0) throw err(422, "INVALID_INPUT", "Số người cần phải là số nguyên không âm");
    const k = `${it.shift_id}|${it.position_id}|${it.team_id}`;
    if (seen.has(k)) throw err(422, "INVALID_INPUT", "Mỗi bộ ca – vị trí – tổ chỉ được xuất hiện một lần");
    seen.add(k);
  }
  sd.requirements = items.map((it) => ({ ...it, id: it.id && !it.id.startsWith("new-") ? it.id : newId("req") }));
  const reqIds = new Set(sd.requirements.map((x) => x.id));
  sd.assignments = sd.assignments.filter((a) => reqIds.has(a.requirement_id) || isLocked(a));
  sd.revision += 1;
  sd.updated_at = nowIso();
  invalidateConsents(sd);
  void d;
  return draftOut(sd);
});
on("GET", "/schedule-drafts/{id}/candidates", (r, [id], u) => {
  requireRole(u, "manager");
  const d = load();
  const sd = getDraft(id);
  const req = sd.requirements.find((x) => x.id === r.query.get("requirement_id"));
  if (!req) throw err(404, "NOT_FOUND", "Không tìm thấy dòng định biên");
  const s = r.query.get("starts_at")!;
  const e = r.query.get("ends_at")!;
  const exclude = new Set((r.query.get("exclude") ?? "").split(",").filter(Boolean));
  const ctx = makeCtx(d, [sd], sd.leave_request_id);
  return { items: listCandidates(ctx, req, s, e, exclude) };
});
on("PUT", "/schedule-drafts/{id}/assignments", (r, [id], u) => {
  requireRole(u, "manager");
  const d = load();
  const sd = getDraft(id);
  checkRevision(sd, r.body?.expected_revision);
  const items = (r.body?.items ?? []) as Assignment[];
  // Phân công đã khóa phải giữ nguyên.
  for (const a of sd.assignments.filter(isLocked)) {
    const x = items.find((i) => i.id === a.id);
    if (!x || x.employee_id !== a.employee_id || x.starts_at !== a.starts_at || x.ends_at !== a.ends_at)
      throw err(422, "INVALID_ASSIGNMENT", "Ca đã bắt đầu đang bị khóa, không thể sửa hoặc bỏ phân công", { assignment_id: a.id, violations: [{ code: "LOCKED", message: "Ca đã bắt đầu" }] });
  }
  const next: Assignment[] = items.map((i) => ({
    id: i.id && sd.assignments.some((a) => a.id === i.id) ? i.id : newId("asg"),
    requirement_id: i.requirement_id,
    employee_id: i.employee_id,
    starts_at: toVn(i.starts_at),
    ends_at: toVn(i.ends_at),
    overtime_minutes: 0,
    consent_status: "not_required",
    locked: false,
  }));
  const ctx = makeCtx(d, [{ ...sd, assignments: next }], sd.leave_request_id);
  const problems: { assignment_id: string; employee: string; violations: unknown[] }[] = [];
  for (const a of next) {
    if (isLocked(a)) continue;
    const req = sd.requirements.find((x) => x.id === a.requirement_id);
    if (!req) throw err(422, "INVALID_INPUT", "Phân công tham chiếu dòng định biên không tồn tại");
    const shift = d.shifts.find((s) => s.id === req.shift_id)!;
    if (Date.parse(a.ends_at) <= Date.parse(a.starts_at) || Date.parse(a.starts_at) < Date.parse(shift.starts_at) || Date.parse(a.ends_at) > Date.parse(shift.ends_at))
      throw err(422, "INVALID_INPUT", "Khoảng phân công phải nằm trong giờ ca");
    // Bỏ qua phân công cũ không đổi để không chặn bản nháp vì dữ liệu đã có từ trước.
    const old = sd.assignments.find((o) => o.id === a.id);
    if (old && old.employee_id === a.employee_id && old.starts_at === a.starts_at && old.ends_at === a.ends_at) continue;
    const v = checkCandidateWrap(ctx, a, req);
    if (v.length) problems.push({ assignment_id: a.id, employee: empName(d, a.employee_id), violations: v });
  }
  if (problems.length) throw err(422, "INVALID_ASSIGNMENT", `${problems[0].employee}: ${(problems[0].violations[0] as { message: string }).message}`, { problems });
  sd.assignments = decorate(ctx, sd.id, next).map((a) => ({ ...a }));
  sd.revision += 1;
  sd.updated_at = nowIso();
  invalidateConsents(sd);
  return draftOut(sd);
});
import { checkCandidate } from "./engine";
function checkCandidateWrap(ctx: ReturnType<typeof makeCtx>, a: Assignment, req: Requirement) {
  return checkCandidate(ctx, a.employee_id, req, a.starts_at, a.ends_at, new Set([a.id])).violations;
}

function runOptimize(drafts: StoredDraft[], leaveId: string | null, user: DB["users"][number]) {
  const d = load();
  const started = Date.now();
  const res = optimizeDrafts(d, drafts, leaveId, newId);
  const elapsed = 1200 + Math.round(Math.random() * 900) + (Date.now() - started);
  const ran_at = nowIso();
  for (const r of res.results) {
    const sd = r.draft;
    const ctx = makeCtx(d, res.results.map((x) => ({ ...x.draft, assignments: x.assignments })), leaveId);
    sd.assignments = decorate(ctx, sd.id, r.assignments);
    sd.revision += 1;
    sd.updated_at = ran_at;
    sd.base_input_revision = d.weeks.find((w) => w.week_start === sd.week_start)?.input_revision ?? sd.base_input_revision;
    sd.solver = { solver_status: res.status as "OPTIMAL" | "FEASIBLE", elapsed_ms: elapsed, ran_at, objective_metrics: res.metrics };
    invalidateConsents(sd);
    d.solver_runs.unshift({ id: newId("run"), draft_id: sd.id, week_start: sd.week_start, input_revision: sd.base_input_revision, solver_status: res.status, elapsed_ms: elapsed, ran_at, objective_metrics: res.metrics });
  }
  audit(user.name, "optimize", drafts.map((x) => `Tuần ${x.week_start}`).join(", "), `Trạng thái ${res.status}`);
  return { res, elapsed };
}

on("POST", "/schedule-drafts/{id}/optimize", (r, [id], u) => {
  requireRole(u, "manager");
  const sd = getDraft(id);
  checkRevision(sd, r.body?.expected_revision);
  const stale = draftStaleReason(load(), sd);
  if (stale?.code === "DRAFT_STALE") throw err(409, "DRAFT_STALE", stale.message, { current_revision: sd.revision });
  const { res, elapsed } = runOptimize([sd], sd.leave_request_id, u!);
  return { solver_status: res.status, elapsed_ms: elapsed, draft_updated: true, draft: draftOut(sd), objective_metrics: res.metrics, rejected_candidates: res.rejected };
});
on("POST", "/schedule-drafts/optimize", (r, _p, u) => {
  requireRole(u, "manager");
  const list = (r.body?.drafts ?? []) as { id: string; expected_revision: number }[];
  if (!list.length) throw err(422, "INVALID_INPUT", "Chọn ít nhất một bản nháp");
  const drafts = list.map((x) => {
    const sd = getDraft(x.id);
    checkRevision(sd, x.expected_revision);
    const stale = draftStaleReason(load(), sd);
    if (stale?.code === "DRAFT_STALE") throw err(409, "DRAFT_STALE", stale.message, { draft_id: sd.id });
    return sd;
  });
  const { res, elapsed } = runOptimize(drafts, r.body?.leave_request_id ?? null, u!);
  return { solver_status: res.status, elapsed_ms: elapsed, draft_updated: true, drafts: drafts.map(draftOut), objective_metrics: res.metrics, rejected_candidates: res.rejected };
});
on("POST", "/schedule-drafts/{id}/validate", (r, [id], u) => {
  requireRole(u, "manager");
  const d = load();
  const sd = getDraft(id);
  checkRevision(sd, r.body?.expected_revision);
  const siblings = sd.leave_request_id ? d.drafts.filter((x) => x.status === "open" && x.leave_request_id === sd.leave_request_id) : [sd];
  const v = validateDrafts(d, siblings, sd.leave_request_id);
  const mine = v.per.get(sd.id)!;
  return { ...mine, warnings: [...mine.warnings], related: siblings.filter((x) => x.id !== sd.id).map((x) => ({ draft_id: x.id, week_start: x.week_start, valid: v.per.get(x.id)!.valid })) };
});
on("POST", "/schedule-drafts/{id}/overtime-consents", (r, [id], u) => {
  requireRole(u, "manager");
  const d = load();
  const sd = getDraft(id);
  const ids: string[] = r.body?.assignment_ids ?? [];
  const ctx = makeCtx(d, [sd], sd.leave_request_id);
  const asgs = decorate(ctx, sd.id, sd.assignments);
  const created = [];
  for (const aid of ids) {
    const a = asgs.find((x) => x.id === aid);
    if (!a) throw err(404, "NOT_FOUND", "Không tìm thấy phân công");
    if (a.overtime_minutes === 0) throw err(422, "INVALID_INPUT", "Phân công này không có làm thêm");
    if (a.consent_status === "pending" || a.consent_status === "approved") continue;
    const req = sd.requirements.find((x) => x.id === a.requirement_id)!;
    const c = { id: newId("otc"), assignment_id: a.id, employee_id: a.employee_id, draft_id: sd.id, shift_id: req.shift_id, position_id: req.position_id, starts_at: a.starts_at, ends_at: a.ends_at, overtime_minutes: a.overtime_minutes, status: "pending" as const, requested_at: nowIso(), responded_at: null, replaced_by: null, published: false };
    // Liên kết đề xuất cũ (đã hết hiệu lực) sang đề xuất mới để nhân viên mở đúng đề xuất.
    d.consents.filter((x) => x.employee_id === a.employee_id && x.draft_id === sd.id && x.status === "superseded" && !x.replaced_by && x.shift_id === req.shift_id).forEach((x) => (x.replaced_by = c.id));
    d.consents.push(c);
    created.push(c);
    const usr = userOfEmp(a.employee_id);
    if (usr) notify(usr.id, "Yêu cầu đồng ý làm thêm", `${posName(d, req.position_id)} · ${fmtRange(a.starts_at, a.ends_at)} · làm thêm ${fmtMinutes(a.overtime_minutes)}.`, `/employee/overtime?id=${c.id}`);
  }
  audit(u!.name, "request_consent", `Bản nháp ${sd.id}`, `${created.length} yêu cầu`);
  return { status: 201, body: { items: created, draft: draftOut(sd) } };
});

// Đơn nghỉ
on("GET", "/leave-requests", (r, _p, u) => {
  requireRole(u, "manager");
  const st = r.query.get("status");
  return { items: load().leaves.filter((l) => !st || l.status === st).sort((a, b) => b.created_at.localeCompare(a.created_at)).map(leaveOut) };
});
on("GET", "/leave-requests/{id}", (_r, [id], u) => {
  requireRole(u, "manager");
  const l = load().leaves.find((x) => x.id === id);
  if (!l) throw err(404, "NOT_FOUND", "Không tìm thấy đơn nghỉ");
  return leaveOut(l);
});
on("POST", "/leave-requests/{id}/decision", (r, [id], u) => {
  requireRole(u, "manager");
  const d = load();
  const l = d.leaves.find((x) => x.id === id);
  if (!l) throw err(404, "NOT_FOUND", "Không tìm thấy đơn nghỉ");
  if (l.status !== "pending") throw err(409, "LEAVE_ALREADY_DECIDED", "Đơn đã được xử lý");
  const decision = r.body?.decision;
  if (decision !== "approve" && decision !== "reject") throw err(422, "INVALID_INPUT", "decision phải là approve hoặc reject");
  if (decision === "approve") {
    const aff = affectedAssignments(d, id);
    if (aff.length) throw err(409, "LEAVE_REQUIRES_RESCHEDULING", "Đơn nghỉ trùng ca đã công bố. Tạo phương án thay thế trước khi duyệt.", { affected: aff.map((x) => x.a.id) });
    l.status = "approved";
    [...new Set([ymdOf(l.starts_at), ymdOf(l.ends_at)].map((x) => weekStartOf(x)))].forEach(bumpInput);
  } else {
    l.status = "rejected";
    d.drafts.filter((x) => x.leave_request_id === id && x.status === "open").forEach((x) => (x.status = "discarded"));
  }
  l.decided_at = nowIso();
  const usr = userOfEmp(l.employee_id);
  if (usr) notify(usr.id, l.status === "approved" ? "Đơn nghỉ đã được duyệt" : "Đơn nghỉ bị từ chối", fmtRange(l.starts_at, l.ends_at), "/employee/leave");
  audit(u!.name, `leave_${decision}`, `Đơn ${empName(d, l.employee_id)}`, fmtRange(l.starts_at, l.ends_at));
  return leaveOut(l);
});

// Công bố
on("POST", "/schedule-publications", (r, _p, u) => {
  requireRole(u, "manager");
  const d = load();
  const bodyStr = JSON.stringify(r.body ?? {});
  if (r.idempotencyKey) {
    const k = `${u!.id}|/schedule-publications|${r.idempotencyKey}`;
    const prev = d.idempotency[k];
    if (prev) {
      if (prev.body !== bodyStr) throw err(409, "IDEMPOTENCY_KEY_REUSED", "Khóa gửi lại đã được dùng cho một yêu cầu khác");
      return { status: 201, body: prev.result };
    }
  }
  const list = (r.body?.drafts ?? []) as { id: string; expected_revision: number }[];
  if (!list.length) throw err(422, "INVALID_INPUT", "Chọn bản nháp cần công bố");
  const leaveId: string | null = r.body?.leave_request_id ?? null;
  const drafts = list.map((x) => {
    const sd = getDraft(x.id);
    if (sd.status !== "open") throw err(409, "DRAFT_STALE", "Bản nháp đã được công bố hoặc hủy");
    checkRevision(sd, x.expected_revision);
    return sd;
  });
  for (const sd of drafts) {
    const stale = draftStaleReason(d, sd);
    if (stale) throw err(409, stale.code, stale.message, { draft_id: sd.id, week_start: sd.week_start });
  }
  if (leaveId) {
    const leave = d.leaves.find((l) => l.id === leaveId);
    if (!leave || leave.status !== "pending") throw err(409, "LEAVE_ALREADY_DECIDED", "Đơn nghỉ không còn ở trạng thái chờ duyệt");
    const missing = affectedWeeks(d, leaveId).filter((ws) => !drafts.some((x) => x.week_start === ws));
    if (missing.length) throw err(409, "INCOMPLETE_LEAVE_WEEKS", `Thiếu bản nháp cho tuần ${missing.map(weekLabel).join(", ")}`, { weeks: missing });
  }
  const v = validateDrafts(d, drafts, leaveId);
  if (!v.coverage.complete) throw err(409, "INCOMPLETE_COVERAGE", "Lịch còn thiếu người", { shortages: v.coverage.shortages });
  const invalid = v.errors.filter((e) => e.code === "INVALID_ASSIGNMENT");
  if (invalid.length) throw err(422, "INVALID_ASSIGNMENT", invalid[0].message, { errors: invalid });
  if (!v.consent.complete) throw err(409, "OVERTIME_CONSENT_REQUIRED", "Còn phân công làm thêm chưa được đồng ý", { assignment_ids: [...v.consent.not_requested, ...v.consent.pending, ...v.consent.rejected] });

  // Giao dịch: ghi tất cả tuần + trạng thái đơn cùng lúc.
  const published: { week_start: string; version_id: string; number: number }[] = [];
  const changedEmps = new Set<string>();
  for (const sd of drafts) {
    const ctx = makeCtx(d, drafts, leaveId);
    const asgs = decorate(ctx, sd.id, sd.assignments);
    const cur = currentVersion(d, sd.week_start);
    const number = Math.max(0, ...d.versions.filter((x) => x.week_start === sd.week_start).map((x) => x.number)) + 1;
    const ver = { id: newId("ver"), week_start: sd.week_start, number, status: "current" as const, published_at: nowIso(), published_by: u!.name, leave_request_id: leaveId, requirements: sd.requirements, assignments: asgs };
    if (cur) cur.status = "superseded";
    d.versions.push(ver);
    const w = d.weeks.find((x) => x.week_start === sd.week_start)!;
    w.current_version_id = ver.id;
    sd.status = "published";
    diff(sd.base_assignments, asgs).forEach((c) => {
      if (c.before) changedEmps.add(c.before.employee_id);
      if (c.after) changedEmps.add(c.after.employee_id);
    });
    if (!cur) asgs.forEach((a) => changedEmps.add(a.employee_id));
    d.consents.filter((c) => c.draft_id === sd.id && c.status === "approved").forEach((c) => (c.published = true));
    // Bản nháp khác của tuần dựa trên phiên bản cũ sẽ bị coi là cũ.
    published.push({ week_start: sd.week_start, version_id: ver.id, number });
  }
  let leave_status: string | null = null;
  if (leaveId) {
    const l = d.leaves.find((x) => x.id === leaveId)!;
    l.status = "approved";
    l.decided_at = nowIso();
    leave_status = "approved";
    const usr = userOfEmp(l.employee_id);
    if (usr) notify(usr.id, "Đơn nghỉ đã được duyệt", `${fmtRange(l.starts_at, l.ends_at)} · lịch thay thế đã công bố.`, "/employee/leave");
  }
  for (const e of changedEmps) {
    const usr = userOfEmp(e);
    if (usr) notify(usr.id, "Lịch làm việc đã cập nhật", `Lịch ${published.map((p) => `tuần ${weekLabel(p.week_start)}`).join(", ")} có thay đổi liên quan đến bạn.`, `/employee?week=${published[0].week_start}`);
  }
  audit(u!.name, "publish", published.map((p) => `Tuần ${p.week_start}`).join(", "), `Công bố ${published.map((p) => `phiên bản ${p.number}`).join(", ")}${leaveId ? " kèm duyệt đơn nghỉ" : ""}`);
  const result = { published_versions: published, leave_status };
  if (r.idempotencyKey) d.idempotency[`${u!.id}|/schedule-publications|${r.idempotencyKey}`] = { body: bodyStr, result };
  return { status: 201, body: result };
});

// Tổng quan (endpoint tổng hợp đề xuất bổ sung)
on("GET", "/dashboard", (r, _p, u) => {
  requireRole(u, "manager");
  const d = load();
  const ws = r.query.get("week_start") ?? weekStartOf();
  const cur = currentVersion(d, ws);
  const curOut = cur ? versionOut(cur) : null;
  const drafts = d.drafts.filter((x) => x.status === "open" && x.week_start === ws);
  const pendingLeaves = d.leaves.filter((l) => l.status === "pending");
  const tasks: unknown[] = [];
  const shiftLabel = (shiftId: string) => {
    const s = d.shifts.find((x) => x.id === shiftId)!;
    return `${s.shift_type === "night" ? "Ca đêm" : "Ca ngày"} ${fmtDay(s.starts_at)}`;
  };
  for (const l of pendingLeaves) {
    const aff = affectedAssignments(d, l.id);
    const lo = leaveOut(l);
    if (aff.length) {
      for (const x of aff.filter((a) => a.ws === ws || !aff.some((b) => b.ws === ws))) {
        const draft = d.drafts.find((dd) => dd.status === "open" && dd.leave_request_id === l.id && dd.week_start === x.ws);
        tasks.push({
          kind: "leave_conflict",
          severity: "high",
          title: `${shiftLabel(x.req.shift_id)} · ${posName(d, x.req.position_id)}`,
          shift_id: x.req.shift_id,
          starts_at: x.a.starts_at,
          ends_at: x.a.ends_at,
          position_id: x.req.position_id,
          reason: `${empName(d, l.employee_id)} xin nghỉ trùng ca đã công bố${lo.affected_weeks.length > 1 ? ` (đơn ảnh hưởng ${lo.affected_weeks.length} tuần)` : ""}`,
          action_label: draft ? "Mở bản nháp thay thế" : "Tạo phương án thay thế",
          link: draft ? `/manager/drafts/${draft.id}` : `/manager/leave?id=${l.id}`,
        });
      }
    } else {
      tasks.push({ kind: "leave_simple", severity: "low", title: `Đơn nghỉ ${empName(d, l.employee_id)}`, shift_id: null, starts_at: l.starts_at, ends_at: l.ends_at, position_id: null, reason: "Không trùng ca đã công bố, có thể duyệt trực tiếp", action_label: "Xem đơn", link: `/manager/leave?id=${l.id}` });
    }
  }
  for (const sd of drafts) {
    const out = draftOut(sd);
    if (out.stale) tasks.push({ kind: "draft_stale", severity: "high", title: "Bản nháp dựa trên dữ liệu cũ", shift_id: null, starts_at: null, ends_at: null, position_id: null, reason: out.stale_reason, action_label: "Mở bản nháp", link: `/manager/drafts/${sd.id}` });
    if (!out.stale && sd.solver) {
      for (const s of out.shortages)
        tasks.push({ kind: "shortage", severity: "high", title: `${shiftLabel(s.shift_id)} · ${posName(d, s.position_id)}`, shift_id: s.shift_id, starts_at: s.starts_at, ends_at: s.ends_at, position_id: s.position_id, reason: `Bản nháp thiếu ${s.missing_count} người ${fmtHourRange(s.starts_at, s.ends_at)}`, action_label: "Mở bản nháp", link: `/manager/drafts/${sd.id}` });
      for (const a of out.assignments.filter((x) => x.consent_status === "pending" || x.consent_status === "not_requested" || x.consent_status === "rejected")) {
        const req = sd.requirements.find((q) => q.id === a.requirement_id)!;
        const label = a.consent_status === "pending" ? "đang chờ đồng ý" : a.consent_status === "rejected" ? "đã từ chối" : "chưa gửi yêu cầu";
        tasks.push({ kind: "consent", severity: "medium", title: `${shiftLabel(req.shift_id)} · ${posName(d, req.position_id)}`, shift_id: req.shift_id, starts_at: a.starts_at, ends_at: a.ends_at, position_id: req.position_id, reason: `${empName(d, a.employee_id)} làm thêm ${fmtMinutes(a.overtime_minutes)}, ${label}`, action_label: "Mở bản nháp", link: `/manager/drafts/${sd.id}` });
      }
    }
  }
  if (curOut)
    for (const s of curOut.shortages)
      tasks.push({ kind: "published_shortage", severity: "high", title: `${shiftLabel(s.shift_id)} · ${posName(d, s.position_id)}`, shift_id: s.shift_id, starts_at: s.starts_at, ends_at: s.ends_at, position_id: s.position_id, reason: `Lịch đang công bố thiếu ${s.missing_count} người`, action_label: "Mở ca", link: `/manager/schedule?week=${ws}&shift=${s.shift_id}` });

  const pendingConsents = drafts.reduce((n, sd) => n + draftOut(sd).assignments.filter((a) => a.consent_status === "pending").length, 0);
  const draftShortages = drafts.reduce((n, sd) => n + (sd.solver ? draftOut(sd).shortages.length : 0), 0);
  return {
    week_start: ws,
    published: curOut ? { version_id: curOut.id, number: curOut.number, published_at: curOut.published_at } : null,
    has_shifts: d.shifts.some((s) => weekStartOf(ymdOf(s.starts_at)) === ws),
    drafts: drafts.map(draftSummary),
    shortage_count: (curOut?.shortages.length ?? 0) + draftShortages,
    pending_leaves: pendingLeaves.length,
    pending_consents: pendingConsents,
    tasks,
  };
});

// Nhân viên
const myEmp = (u: DB["users"][number] | null) => {
  requireRole(u, "employee");
  return u!.employee_id!;
};
on("GET", "/me/shifts", (r, _p, u) => {
  const eid = myEmp(u);
  const d = load();
  const ws = r.query.get("week_start") ?? weekStartOf();
  return {
    week_start: ws,
    items: d.shifts
      .filter((s) => weekStartOf(ymdOf(s.starts_at)) === ws)
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
      .map((s) => ({ shift: s, preferred: d.preferences.some((p) => p.employee_id === eid && p.shift_id === s.id), open: Date.parse(s.starts_at) > Date.now() })),
  };
});
on("PUT", "/me/shift-preferences/{sid}", (_r, [sid], u) => {
  const eid = myEmp(u);
  const d = load();
  const s = d.shifts.find((x) => x.id === sid);
  if (!s) throw err(404, "NOT_FOUND", "Không tìm thấy ca");
  if (Date.parse(s.starts_at) <= Date.now()) throw err(422, "INVALID_INPUT", "Ca đã bắt đầu, không thể đăng ký nguyện vọng");
  if (!d.preferences.some((p) => p.employee_id === eid && p.shift_id === sid)) d.preferences.push({ employee_id: eid, shift_id: sid });
  return { shift_id: sid, preferred: true };
});
on("DELETE", "/me/shift-preferences/{sid}", (_r, [sid], u) => {
  const eid = myEmp(u);
  const d = load();
  d.preferences = d.preferences.filter((p) => !(p.employee_id === eid && p.shift_id === sid));
  return { status: 204 };
});
on("GET", "/me/schedule", (r, _p, u) => {
  const eid = myEmp(u);
  const d = load();
  const ws = r.query.get("week_start") ?? weekStartOf();
  const cur = currentVersion(d, ws);
  if (!cur) return { week_start: ws, version_id: null, assignments: [] };
  return {
    week_start: ws,
    version_id: cur.id,
    version_number: cur.number,
    published_at: cur.published_at,
    assignments: cur.assignments
      .filter((a) => a.employee_id === eid)
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
      .map((a) => {
        const req = cur.requirements.find((x) => x.id === a.requirement_id)!;
        return { assignment: { ...a, locked: isLocked(a) }, shift: d.shifts.find((s) => s.id === req.shift_id), position: d.positions.find((p) => p.id === req.position_id) };
      }),
  };
});
on("GET", "/me/upcoming", (_r, _p, u) => {
  const eid = myEmp(u);
  const d = load();
  const out = [];
  for (const w of d.weeks) {
    const cur = currentVersion(d, w.week_start);
    if (!cur) continue;
    for (const a of cur.assignments) {
      if (a.employee_id !== eid || Date.parse(a.ends_at) < Date.now()) continue;
      const req = cur.requirements.find((x) => x.id === a.requirement_id)!;
      out.push({ assignment: a, shift: d.shifts.find((s) => s.id === req.shift_id), position: d.positions.find((p) => p.id === req.position_id) });
    }
  }
  return { items: out.sort((a, b) => a.assignment.starts_at.localeCompare(b.assignment.starts_at)).slice(0, 5) };
});
on("GET", "/me/leave-requests", (_r, _p, u) => {
  const eid = myEmp(u);
  return { items: load().leaves.filter((l) => l.employee_id === eid).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((l) => ({ ...l, affected: [], affected_weeks: [] })) };
});
on("POST", "/me/leave-requests", (r, _p, u) => {
  const eid = myEmp(u);
  const d = load();
  const { starts_at, ends_at, reason } = r.body ?? {};
  const fields: Record<string, string> = {};
  if (!starts_at) fields.starts_at = "Chọn ngày giờ bắt đầu";
  if (!ends_at) fields.ends_at = "Chọn ngày giờ kết thúc";
  if (starts_at && ends_at && Date.parse(ends_at) <= Date.parse(starts_at)) fields.ends_at = "Giờ kết thúc phải sau giờ bắt đầu";
  if (Object.keys(fields).length) throw err(422, "INVALID_INPUT", Object.values(fields)[0], { fields });
  const l = { id: newId("leave"), employee_id: eid, starts_at: toVn(starts_at), ends_at: toVn(ends_at), reason: String(reason ?? "").trim(), status: "pending" as const, created_at: nowIso(), decided_at: null };
  d.leaves.push(l);
  notify("usr-manager", "Đơn nghỉ mới cần xử lý", `${empName(d, eid)} xin nghỉ ${fmtRange(l.starts_at, l.ends_at)}.`, `/manager/leave?id=${l.id}`);
  return { status: 201, body: { ...l, affected: [], affected_weeks: [] } };
});
on("GET", "/me/overtime-consents", (r, _p, u) => {
  const eid = myEmp(u);
  const st = r.query.get("status");
  return { items: load().consents.filter((c) => c.employee_id === eid && (!st || c.status === st)).sort((a, b) => b.requested_at.localeCompare(a.requested_at)) };
});
on("PUT", "/me/overtime-consents/{id}", (r, [id], u) => {
  const eid = myEmp(u);
  const d = load();
  const c = d.consents.find((x) => x.id === id && x.employee_id === eid);
  if (!c) throw err(404, "NOT_FOUND", "Không tìm thấy đề xuất");
  if (c.status === "superseded") throw err(409, "CONSENT_SUPERSEDED", "Đề xuất đã thay đổi. Mở đề xuất mới để phản hồi.", { replaced_by: c.replaced_by });
  const decision = r.body?.decision;
  if (decision !== "approve" && decision !== "reject") throw err(422, "INVALID_INPUT", "decision phải là approve hoặc reject");
  const target = decision === "approve" ? "approved" : "rejected";
  if (c.status !== "pending") {
    if (c.status === target) return c; // gọi lặp cho cùng kết quả
    throw err(409, "CONSENT_ALREADY_RESPONDED", "Bạn đã phản hồi đề xuất này");
  }
  c.status = target;
  c.responded_at = nowIso();
  notify("usr-manager", decision === "approve" ? "Nhân viên đồng ý làm thêm" : "Nhân viên từ chối làm thêm", `${empName(d, eid)} · ${fmtRange(c.starts_at, c.ends_at)}.`, `/manager/drafts/${c.draft_id}`);
  return c;
});

// Thông báo
on("GET", "/notifications", (_r, _p, u) => {
  if (!u) throw err(401, "UNAUTHENTICATED", "Phiên đăng nhập đã hết hạn");
  return { items: load().notifications.filter((n) => n.user_id === u.id) };
});
on("POST", "/notifications/read-all", (_r, _p, u) => {
  if (!u) throw err(401, "UNAUTHENTICATED", "Phiên đăng nhập đã hết hạn");
  load().notifications.filter((n) => n.user_id === u.id).forEach((n) => (n.read = true));
  return { ok: true };
});

// Lịch sử
on("GET", "/solver-runs", (_r, _p, u) => {
  requireRole(u, "manager");
  return { items: load().solver_runs };
});
on("GET", "/audit-logs", (_r, _p, u) => {
  requireRole(u, "manager");
  return { items: load().audit };
});

// Giai đoạn sau: chấm công và lương (dữ liệu mô phỏng)
on("GET", "/timesheets", (r, _p, u) => {
  requireRole(u, "manager");
  const d = load();
  const ws = r.query.get("week_start") ?? weekStartOf();
  const cur = currentVersion(d, ws);
  if (!cur) return { items: [] };
  let i = 0;
  const items = cur.assignments
    .filter((a) => Date.parse(a.ends_at) < Date.now())
    .map((a) => {
      i++;
      const shift = (m: number) => new Date(Date.parse(a.starts_at) + m * 60000).toISOString();
      const endShift = (m: number) => new Date(Date.parse(a.ends_at) + m * 60000).toISOString();
      const kind = i % 9 === 0 ? "missing_punch" : i % 5 === 0 ? "deviation" : "ok";
      return {
        id: `ts-${a.id}`,
        employee_id: a.employee_id,
        assignment_id: a.id,
        planned_start: a.starts_at,
        planned_end: a.ends_at,
        actual_in: toVn(shift(kind === "deviation" ? 18 : -6)),
        actual_out: kind === "missing_punch" ? null : toVn(endShift(kind === "deviation" ? 35 : 4)),
        overtime_planned_minutes: a.overtime_minutes,
        overtime_approved_minutes: kind === "deviation" ? 30 : a.overtime_minutes,
        status: kind,
      };
    });
  return { items };
});
on("GET", "/payroll", (r, _p, u) => {
  requireRole(u, "manager");
  const d = load();
  const items = d.employees
    .filter((e) => e.active)
    .map((e, i) => {
      const regular = (13 + (i % 4)) * 12 * 60;
      const ot = e.overtime_month_minutes;
      const rate = e.qualifications.some((q) => q.position_id === POS_BT) ? 52000 : 41000;
      const allowance = 650000 + (i % 3) * 150000;
      return { employee_id: e.id, regular_minutes: regular, overtime_minutes: ot, allowance, base_rate: rate, total: Math.round((regular / 60) * rate + (ot / 60) * rate * 1.5 + allowance) };
    });
  return { period: r.query.get("period") ?? ymdOf(new Date()).slice(0, 7), items };
});

on("GET", "/employees/{id}/work-plan-summary", (r, [id], u) => {
  requireRole(u, "manager");
  const ws = r.query.get("week_start") ?? weekStartOf();
  const items = planIntervalsForWeek(load(), id, ws);
  return { items: items.map((x) => ({ starts_at: toVn(x.starts_at), ends_at: toVn(x.ends_at) })) };
});

// ───────── điểm vào ─────────
export async function mockFetch(method: string, url: string, body: unknown, token: string | null, idempotencyKey: string | null): Promise<{ status: number; body: unknown }> {
  const [path, qs] = url.split("?");
  const d = load();
  const isOptimize = /optimize$/.test(path);
  await new Promise((res) => setTimeout(res, isOptimize ? 1400 : method === "GET" ? 220 : 380));
  const session = token ? d.sessions.find((s) => s.token === token) : null;
  let user: DB["users"][number] | null = null;
  if (session) {
    if (session.expires_at < Date.now()) d.sessions = d.sessions.filter((s) => s !== session);
    else user = d.users.find((u) => u.id === session.user_id) ?? null;
  }
  for (const [m, re, h] of routes) {
    if (m !== method) continue;
    const match = re.exec(path);
    if (!match) continue;
    if (!user && path !== "/auth/login") {
      return { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "Phiên đăng nhập đã hết hạn. Đăng nhập lại để tiếp tục.", details: {} } } };
    }
    const snapshot = JSON.stringify(d);
    try {
      const out = h({ method, path, query: new URLSearchParams(qs ?? ""), body: body ? JSON.parse(JSON.stringify(body)) : {}, token, idempotencyKey }, match.slice(1).map(decodeURIComponent), user);
      if (method !== "GET") save();
      if (out && typeof out === "object" && "status" in (out as object) && typeof (out as { status: unknown }).status === "number" && Object.keys(out as object).every((k) => k === "status" || k === "body")) {
        const o = out as { status: number; body?: unknown };
        return { status: o.status, body: o.body ?? null };
      }
      return { status: 200, body: out };
    } catch (e) {
      // Hoàn tác toàn bộ thay đổi nếu thao tác thất bại (mô phỏng giao dịch).
      db = JSON.parse(snapshot);
      if (e instanceof HttpError) return { status: e.status, body: { error: { code: e.code, message: e.message, details: e.details } } };
      console.error(e);
      return { status: 500, body: { error: { code: "INTERNAL", message: "Lỗi máy chủ giả lập", details: {} } } };
    }
  }
  return { status: 404, body: { error: { code: "NOT_FOUND", message: `Không có endpoint ${method} ${path}`, details: {} } } };
}

/** Công cụ demo: mô phỏng phiên hết hạn. */
export function expireSessions() {
  const d = load();
  d.sessions.forEach((s) => (s.expires_at = Date.now() - 1));
  save();
}
export { weekLabel };

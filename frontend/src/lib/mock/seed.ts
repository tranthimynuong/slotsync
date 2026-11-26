// Dữ liệu mẫu SlotSync: 30 nhân viên, 4 tổ, 2 vị trí, tình huống ca bảo trì đêm thứ Tư.
// Các tuần được tính tương đối theo ngày hiện tại để demo luôn chạy được.
import type {
  Assignment,
  Employee,
  Position,
  Requirement,
  Shift,
  ShiftTemplate,
  Team,
  ShiftType,
  Role,
  SolverStatus,
  ObjectiveMetrics,
} from "../types";
import { addDays, vnIso, weekStartOf, vnParts } from "../time";

export type Branch = 1 | 2 | 3 | 4;

export interface StoredLeave {
  id: string;
  employee_id: string;
  starts_at: string;
  ends_at: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  created_at: string;
  decided_at: string | null;
}

export interface StoredVersion {
  id: string;
  week_start: string;
  number: number;
  status: "current" | "superseded";
  published_at: string;
  published_by: string;
  leave_request_id: string | null;
  requirements: Requirement[];
  assignments: Assignment[];
}

export interface StoredDraft {
  id: string;
  week_start: string;
  revision: number;
  base_version_id: string | null;
  base_input_revision: number;
  leave_request_id: string | null;
  requirements: Requirement[];
  assignments: Assignment[];
  base_assignments: Assignment[];
  solver: {
    solver_status: "OPTIMAL" | "FEASIBLE" | "INFEASIBLE" | "UNKNOWN";
    elapsed_ms: number;
    ran_at: string;
    objective_metrics: {
      shortage_person_minutes: number;
      preferences_satisfied: number;
      off_team_or_rotation_assignments: number;
      changed_assignments: number;
    } | null;
  } | null;
  status: "open" | "published" | "discarded";
  created_at: string;
  updated_at: string;
}

export interface StoredConsent {
  id: string;
  assignment_id: string;
  employee_id: string;
  draft_id: string;
  shift_id: string;
  position_id: string;
  starts_at: string;
  ends_at: string;
  overtime_minutes: number;
  status: "pending" | "approved" | "rejected" | "superseded";
  requested_at: string;
  responded_at: string | null;
  replaced_by: string | null;
  published: boolean;
}

export interface MockUser {
  id: string;
  email: string;
  password: string;
  role: Role;
  employee_id: string | null;
  name: string;
}

export interface DB {
  version: number;
  branch: Branch;
  seeded_at: string;
  seq: number;
  config: { ot_day_max: number; ot_month_max: number; ot_year_max: number; min_rest_minutes: number };
  users: MockUser[];
  sessions: { token: string; user_id: string; expires_at: number }[];
  teams: Team[];
  positions: Position[];
  employees: (Employee & { plan_override?: { start: string; end: string } })[];
  work_plans: Record<string, Record<string, { starts_at: string; ends_at: string }[]>>;
  templates: ShiftTemplate[];
  shifts: Shift[];
  preferences: { employee_id: string; shift_id: string }[];
  leaves: StoredLeave[];
  weeks: { week_start: string; input_revision: number; current_version_id: string | null }[];
  versions: StoredVersion[];
  drafts: StoredDraft[];
  consents: StoredConsent[];
  notifications: { id: string; user_id: string; title: string; body: string; created_at: string; read: boolean; link: string | null }[];
  solver_runs: { id: string; draft_id: string; week_start: string; input_revision: number; solver_status: SolverStatus; elapsed_ms: number; ran_at: string; objective_metrics: ObjectiveMetrics | null }[];
  audit: { id: string; actor: string; action: string; target: string; created_at: string; detail: string }[];
  idempotency: Record<string, { body: string; result: unknown }>;
}

export const POS_VH = "pos-vh";
export const POS_BT = "pos-bt";

type Seed = [code: string, name: string, team: string, pos: "VH" | "BT", extra?: Partial<Employee> & { plan_override?: { start: string; end: string } }];

// Thứ tự trong mỗi tổ quyết định vòng xoay phân công mẫu (người ở vị trí thứ 3 làm mọi ngày).
const EMPLOYEES: Seed[] = [
  ["NV001", "Nguyễn Thị Mai Anh", "team-a", "VH"],
  ["NV002", "Lê Hoàng Long", "team-a", "VH"],
  ["NV003", "Phạm Thu Trang", "team-a", "VH"],
  ["NV004", "Hồ Quang Vinh", "team-a", "VH"],
  ["NV005", "Đỗ Minh Châu", "team-a", "VH"],
  ["NV006", "Trịnh Văn Dũng", "team-a", "BT"],
  ["NV007", "Bùi Thị Ngọc", "team-a", "BT"],
  ["NV009", "Nguyễn Văn Phúc", "team-b", "VH"],
  ["NV010", "Lý Thị Hồng", "team-b", "VH"],
  ["NV008", "Vũ Hoàng Nam", "team-b", "VH"],
  ["NV011", "Đinh Công Sơn", "team-b", "VH"],
  ["NV012", "Tạ Thị Yến", "team-b", "VH"],
  ["NV013", "Cao Văn Tài", "team-b", "BT", { overtime_month_minutes: 36 * 60, overtime_year_minutes: 190 * 60 }],
  ["NV014", "Mạc Thị Thảo", "team-b", "BT"],
  ["NV015", "Trần Minh Khoa", "team-c", "BT"],
  ["NV016", "Ngô Thanh Tùng", "team-c", "BT"],
  ["NV017", "Phạm Quốc Bảo", "team-c", "BT"],
  ["NV018", "Đặng Thu Hà", "team-c", "BT", { overtime_month_minutes: 38 * 60, overtime_year_minutes: 210 * 60, plan_override: { start: "19:00", end: "01:00" }, work_plan_note: "Kế hoạch bán ca 19:00–01:00 các đêm làm việc của tổ" }],
  ["NV019", "Hoàng Gia Huy", "team-c", "VH"],
  ["NV020", "Lâm Thị Kim", "team-c", "VH"],
  ["NV021", "Dương Văn Lực", "team-c", "VH"],
  ["NV022", "Phan Thị Nhung", "team-c", "VH"],
  ["NV023", "Kiều Minh Quân", "team-c", "VH"],
  ["NV024", "Lê Văn Hùng", "team-d", "BT", { overtime_month_minutes: 12 * 60, overtime_year_minutes: 96 * 60 }],
  ["NV025", "Võ Thị Lan", "team-d", "BT", { overtime_month_minutes: 36 * 60, overtime_year_minutes: 240 * 60 }],
  ["NV026", "Châu Văn Bình", "team-d", "VH"],
  ["NV027", "Tống Thị Hạnh", "team-d", "VH"],
  ["NV028", "Quách Văn Toàn", "team-d", "VH"],
  ["NV029", "Lưu Thị Diệu", "team-d", "VH"],
  ["NV030", "Ông Văn Khải", "team-d", "VH", { active: false }],
];

const EMAILS: Record<string, string> = {
  NV015: "khoa@slotsync.vn",
  NV024: "hung@slotsync.vn",
  NV017: "bao@slotsync.vn",
  NV018: "ha@slotsync.vn",
  NV008: "nam@slotsync.vn",
};

export const DEMO_PASSWORD = "slotsync";

export function teamPhase(team: Team, ws: string): ShiftType {
  const weeks = Math.round((Date.parse(ws) - Date.parse(team.cycle_start)) / (7 * 86400_000));
  const idx = Math.floor((((weeks % 6) + 6) % 6) / 3);
  return idx === 0 ? team.first_phase : team.first_phase === "day" ? "night" : "day";
}

export function responsibleTeam(teams: Team[], ws: string, dow: number, type: ShiftType): Team | undefined {
  return teams.find((t) => teamPhase(t, ws) === type && t.work_days.includes(dow));
}

export function createSeed(branch: Branch, now = new Date()): DB {
  const W0 = weekStartOf(now);
  const W1 = addDays(W0, 7); // tuần tình huống
  const W2 = addDays(W0, 14);
  let seq = 1000;
  const id = (p: string) => `${p}-${(seq++).toString(36)}`;
  const nowIso = now.toISOString();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();

  const teams: Team[] = [
    { id: "team-a", code: "A", name: "Tổ A", cycle_start: W0, first_phase: "day", work_days: [1, 2, 3, 4] },
    { id: "team-b", code: "B", name: "Tổ B", cycle_start: W0, first_phase: "day", work_days: [5, 6, 7] },
    { id: "team-c", code: "C", name: "Tổ C", cycle_start: W0, first_phase: "night", work_days: [1, 2, 3, 4] },
    { id: "team-d", code: "D", name: "Tổ D", cycle_start: W0, first_phase: "night", work_days: [5, 6, 7] },
  ];

  const positions: Position[] = [
    { id: POS_VH, code: "VH", name: "Vận hành máy", required_certs: ["VH-CNC"], description: "Vận hành dây chuyền lắp ráp và kiểm tra" },
    { id: POS_BT, code: "BT", name: "Kỹ thuật bảo trì", required_certs: ["BT-ĐIỆN"], description: "Bảo trì, sửa chữa thiết bị sản xuất" },
  ];

  const employees: DB["employees"] = EMPLOYEES.map(([code, name, team, pos, extra]) => ({
    id: `emp-${code.toLowerCase()}`,
    code,
    name,
    email: EMAILS[code] ?? `${code.toLowerCase()}@slotsync.vn`,
    team_id: team,
    active: true,
    qualifications: [
      pos === "VH"
        ? { position_id: POS_VH, cert_name: "VH-CNC", valid_from: "2025-01-01", valid_to: "2027-12-31" }
        : { position_id: POS_BT, cert_name: "BT-ĐIỆN", valid_from: "2025-03-01", valid_to: "2027-06-30" },
    ],
    overtime_month_minutes: 0,
    overtime_year_minutes: 0,
    ...extra,
  }));
  // Một nhân viên vận hành có chứng nhận bảo trì đã hết hạn.
  const quan = employees.find((e) => e.code === "NV023")!;
  quan.qualifications.push({ position_id: POS_BT, cert_name: "BT-ĐIỆN", valid_from: "2024-05-01", valid_to: "2026-10-31" });

  const templates: ShiftTemplate[] = [
    { id: "tpl-day", name: "Ca ngày", shift_type: "day", start_time: "07:00", end_time: "19:00" },
    { id: "tpl-night", name: "Ca đêm", shift_type: "night", start_time: "19:00", end_time: "07:00" },
  ];

  const shifts: Shift[] = [];
  const makeShifts = (ws: string) => {
    for (let i = 0; i < 7; i++) {
      const day = addDays(ws, i);
      const p = vnParts(`${day}T12:00:00+07:00`);
      const dd = `${String(p.d).padStart(2, "0")}${String(p.m).padStart(2, "0")}`;
      shifts.push({ id: `sh-${day}-d`, code: `N-${dd}`, shift_type: "day", starts_at: vnIso(day, "07:00"), ends_at: vnIso(day, "19:00"), template_id: "tpl-day" });
      shifts.push({ id: `sh-${day}-n`, code: `Đ-${dd}`, shift_type: "night", starts_at: vnIso(day, "19:00"), ends_at: vnIso(addDays(day, 1), "07:00"), template_id: "tpl-night" });
    }
  };
  [W0, W1, W2].forEach(makeShifts);

  const byTeamPos = (team: string, pos: "VH" | "BT") =>
    employees.filter((e) => e.team_id === team && e.active && e.qualifications[0].position_id === (pos === "VH" ? POS_VH : POS_BT));

  const buildVersion = (ws: string, number: number, status: "current" | "superseded", publishedAt: string): StoredVersion => {
    const requirements: Requirement[] = [];
    const assignments: Assignment[] = [];
    const dayIdx: Record<string, number> = {};
    for (let i = 0; i < 7; i++) {
      const day = addDays(ws, i);
      const dow = i + 1;
      for (const type of ["day", "night"] as ShiftType[]) {
        const shift = shifts.find((s) => s.id === `sh-${day}-${type === "day" ? "d" : "n"}`)!;
        const team = responsibleTeam(teams, ws, dow, type);
        if (!team) continue;
        const k = (dayIdx[team.id] = (dayIdx[team.id] ?? -1) + 1);
        for (const pos of ["VH", "BT"] as const) {
          const req: Requirement = { id: id("req"), shift_id: shift.id, position_id: pos === "VH" ? POS_VH : POS_BT, team_id: team.id, required_count: pos === "VH" ? 3 : 2 };
          requirements.push(req);
          const pool = byTeamPos(team.id, pos);
          const picks = pos === "VH" ? [0, 1, 2].map((j) => pool[(k + j) % pool.length]) : pool.slice(0, 2);
          for (const e of picks) {
            assignments.push({ id: id("asg"), requirement_id: req.id, employee_id: e.id, starts_at: shift.starts_at, ends_at: shift.ends_at, overtime_minutes: 0, consent_status: "not_required", locked: false, kind: "regular" });
          }
        }
      }
    }
    return { id: id("ver"), week_start: ws, number, status, published_at: publishedAt, published_by: "Quản lý ca – Nguyễn Hải Đăng", leave_request_id: null, requirements, assignments };
  };

  const versions: StoredVersion[] = [buildVersion(W0, 1, "current", hoursAgo(24 * 9)), buildVersion(W1, 1, "current", hoursAgo(24 * 3)), buildVersion(W2, 1, "current", hoursAgo(30))];

  const bao = employees.find((e) => e.code === "NV017")!;
  const wedW1 = addDays(W1, 2);
  if (branch === 2 || branch === 3) {
    // Bảo được điều sang hỗ trợ bảo trì ca ngày thứ Tư nên không đủ 12 giờ nghỉ cho ca đêm.
    const v = versions[1];
    const req: Requirement = { id: id("req"), shift_id: `sh-${wedW1}-d`, position_id: POS_BT, team_id: "team-c", required_count: 1 };
    v.requirements.push(req);
    v.assignments.push({ id: id("asg"), requirement_id: req.id, employee_id: bao.id, starts_at: vnIso(wedW1, "07:00"), ends_at: vnIso(wedW1, "19:00"), overtime_minutes: 0, consent_status: "not_required", locked: false, kind: "transfer" });
  }

  const emp = (code: string) => employees.find((e) => e.code === code)!.id;
  const leaves: StoredLeave[] = [
    { id: "leave-khoa", employee_id: emp("NV015"), starts_at: vnIso(wedW1, "19:00"), ends_at: vnIso(addDays(wedW1, 1), "07:00"), reason: "Việc gia đình đột xuất", status: "pending", created_at: hoursAgo(5), decided_at: null },
    { id: "leave-nam", employee_id: emp("NV008"), starts_at: vnIso(addDays(W1, 5), "07:00"), ends_at: vnIso(addDays(W2, 5), "19:00"), reason: "Nghỉ dưỡng sau tiểu phẫu", status: "pending", created_at: hoursAgo(20), decided_at: null },
    { id: "leave-maianh", employee_id: emp("NV001"), starts_at: vnIso(addDays(W1, 5), "08:00"), ends_at: vnIso(addDays(W1, 6), "17:00"), reason: "Về quê dự đám cưới", status: "pending", created_at: hoursAgo(26), decided_at: null },
    { id: "leave-thao", employee_id: emp("NV014"), starts_at: vnIso(addDays(W1, 1), "00:00"), ends_at: vnIso(addDays(W1, 4), "00:00"), reason: "Nghỉ phép năm", status: "approved", created_at: hoursAgo(24 * 6), decided_at: hoursAgo(24 * 5) },
    { id: "leave-kim", employee_id: emp("NV020"), starts_at: vnIso(addDays(W0, 1), "19:00"), ends_at: vnIso(addDays(W0, 2), "07:00"), reason: "Việc cá nhân", status: "rejected", created_at: hoursAgo(24 * 8), decided_at: hoursAgo(24 * 7) },
  ];
  if (branch === 3) {
    leaves.push({ id: "leave-hung", employee_id: emp("NV024"), starts_at: vnIso(addDays(wedW1, 1), "00:00"), ends_at: vnIso(addDays(wedW1, 1), "12:00"), reason: "Khám sức khỏe định kỳ", status: "approved", created_at: hoursAgo(24 * 4), decided_at: hoursAgo(24 * 4) });
  }

  const weeks: DB["weeks"] = [
    { week_start: W0, input_revision: 3, current_version_id: versions[0].id },
    { week_start: W1, input_revision: 5, current_version_id: versions[1].id },
    { week_start: W2, input_revision: 2, current_version_id: versions[2].id },
  ];

  const drafts: StoredDraft[] = [];
  if (branch === 4) {
    // Bản nháp cũ được tạo từ phiên bản 1; sau đó một quản lý khác đã công bố phiên bản 2.
    const v1 = versions[1];
    const v2: StoredVersion = JSON.parse(JSON.stringify(v1));
    v2.id = id("ver");
    v2.number = 2;
    v2.published_at = hoursAgo(2);
    v1.status = "superseded";
    const satVH = v2.requirements.find((r) => r.shift_id === `sh-${addDays(W1, 5)}-d` && r.position_id === POS_VH);
    if (satVH) satVH.required_count = 4; // định biên vận hành ca ngày thứ Bảy tăng lên 4
    versions.push(v2);
    weeks[1].current_version_id = v2.id;
    weeks[1].input_revision = 6;
    const copy = JSON.parse(JSON.stringify(v1.assignments)) as Assignment[];
    drafts.push({
      id: "draft-stale",
      week_start: W1,
      revision: 3,
      base_version_id: v1.id,
      base_input_revision: 5,
      leave_request_id: "leave-khoa",
      requirements: JSON.parse(JSON.stringify(v1.requirements)),
      assignments: copy,
      base_assignments: JSON.parse(JSON.stringify(v1.assignments)),
      solver: null,
      status: "open",
      created_at: hoursAgo(4),
      updated_at: hoursAgo(4),
    });
  }

  const users: MockUser[] = [
    { id: "usr-manager", email: "quanly@slotsync.vn", password: DEMO_PASSWORD, role: "manager", employee_id: null, name: "Nguyễn Hải Đăng" },
    ...employees.map((e) => ({ id: `usr-${e.code.toLowerCase()}`, email: e.email, password: DEMO_PASSWORD, role: "employee" as Role, employee_id: e.id, name: e.name })),
  ];

  const preferences: DB["preferences"] = [];
  const prefer = (code: string, shiftIds: string[]) => shiftIds.forEach((s) => preferences.push({ employee_id: emp(code), shift_id: s }));
  prefer("NV024", [`sh-${addDays(W1, 4)}-n`, `sh-${addDays(W1, 5)}-n`]);
  prefer("NV017", [`sh-${wedW1}-n`, `sh-${addDays(W1, 1)}-n`]);
  prefer("NV015", [`sh-${addDays(W1, 0)}-n`, `sh-${addDays(W1, 1)}-n`]);

  const notifications: DB["notifications"] = [
    { id: id("ntf"), user_id: "usr-manager", title: "Đơn nghỉ mới cần xử lý", body: "Trần Minh Khoa xin nghỉ trùng ca bảo trì đêm thứ Tư.", created_at: hoursAgo(5), read: false, link: "/manager/leave?id=leave-khoa" },
    { id: id("ntf"), user_id: "usr-manager", title: "Đơn nghỉ ảnh hưởng hai tuần", body: "Vũ Hoàng Nam xin nghỉ 8 ngày, ảnh hưởng ca đã công bố ở hai tuần.", created_at: hoursAgo(20), read: false, link: "/manager/leave?id=leave-nam" },
    { id: id("ntf"), user_id: "usr-nv015", title: "Đã gửi đơn nghỉ", body: "Đơn nghỉ ca đêm thứ Tư đang chờ quản lý duyệt.", created_at: hoursAgo(5), read: true, link: "/employee/leave" },
    { id: id("ntf"), user_id: "usr-nv024", title: "Lịch tuần tới đã công bố", body: "Bạn có 3 ca đêm từ thứ Sáu đến Chủ nhật.", created_at: hoursAgo(72), read: true, link: "/employee" },
  ];

  const solver_runs: DB["solver_runs"] = [
    { id: id("run"), draft_id: "draft-w1-initial", week_start: W1, input_revision: 4, solver_status: "OPTIMAL", elapsed_ms: 2840, ran_at: hoursAgo(80), objective_metrics: { shortage_person_minutes: 0, preferences_satisfied: 9, off_team_or_rotation_assignments: 0, changed_assignments: 0 } },
    { id: id("run"), draft_id: "draft-w2-initial", week_start: W2, input_revision: 2, solver_status: "FEASIBLE", elapsed_ms: 10000, ran_at: hoursAgo(32), objective_metrics: { shortage_person_minutes: 0, preferences_satisfied: 7, off_team_or_rotation_assignments: 1, changed_assignments: 0 } },
  ];

  const audit: DB["audit"] = [
    { id: id("aud"), actor: "Nguyễn Hải Đăng", action: "publish", target: `Tuần ${W0}`, created_at: hoursAgo(24 * 9), detail: "Công bố phiên bản 1" },
    { id: id("aud"), actor: "Nguyễn Hải Đăng", action: "publish", target: `Tuần ${W1}`, created_at: hoursAgo(72), detail: "Công bố phiên bản 1" },
    { id: id("aud"), actor: "Nguyễn Hải Đăng", action: "publish", target: `Tuần ${W2}`, created_at: hoursAgo(30), detail: "Công bố phiên bản 1" },
  ];
  if (branch === 4) audit.push({ id: id("aud"), actor: "Phó quản lý – Trần Thu Uyên", action: "publish", target: `Tuần ${W1}`, created_at: hoursAgo(2), detail: "Công bố phiên bản 2 (cập nhật định biên)" });

  return {
    version: 1,
    branch,
    seeded_at: nowIso,
    seq,
    config: { ot_day_max: 6 * 60, ot_month_max: 40 * 60, ot_year_max: 300 * 60, min_rest_minutes: 12 * 60 },
    users,
    sessions: [],
    teams,
    positions,
    employees,
    work_plans: {},
    templates,
    shifts,
    preferences,
    leaves,
    weeks,
    versions,
    drafts,
    consents: [],
    notifications,
    solver_runs,
    audit,
    idempotency: {},
  };
}

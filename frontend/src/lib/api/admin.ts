"use client";

import type { AdminSummary, AdminUser, AuditLog, CoreRole, PermissionMatrix, Role } from "../types";
import { rawRequest } from "./http";
import { toBackendRole, toFrontendRole, type V5AuditLog, type V5User } from "./mappers";

export const adminApi = {
  auditLogs: async (): Promise<{ items: AuditLog[] }> => {
    const rows = await rawRequest<V5AuditLog[]>("GET", "/audit-logs");
    return {
      items: rows.map((a) => ({
        id: a.id,
        actor: a.actor_user_id || "system",
        action: a.action,
        target: `${a.entity_type}${a.entity_id ? `:${a.entity_id.slice(0, 8)}` : ""}`,
        created_at: a.created_at,
        detail: a.description || a.audit_scope,
      })),
    };
  },

  adminSummary: async (): Promise<AdminSummary> => {
    const users = await rawRequest<V5User[]>("GET", "/users");
    return {
      total_users: users.length,
      active_users: users.filter((u) => u.is_active).length,
      inactive_users: users.filter((u) => !u.is_active).length,
      admins: users.filter((u) => u.role === "ADMIN").length,
      managers: users.filter((u) => u.role === "MANAGER").length,
      shift_leads: 0,
      team_leads: users.filter((u) => u.role === "TEAM_LEAD").length,
      hrs: users.filter((u) => u.role === "HR").length,
      employees: users.filter((u) => u.role === "EMPLOYEE").length,
    };
  },

  adminUsers: async (params: { q?: string; role?: string; active?: string } = {}): Promise<{ items: AdminUser[] }> => {
    const qs = new URLSearchParams();
    if (params.role) qs.set("role", params.role.toUpperCase());
    if (params.active === "true" || params.active === "false") qs.set("is_active", params.active);
    const s = qs.toString();
    const rows = await rawRequest<V5User[]>("GET", `/users${s ? `?${s}` : ""}`);
    let items: AdminUser[] = rows.map((u) => ({
      id: u.id,
      email: u.email,
      role: toFrontendRole(u.role),
      is_active: u.is_active,
      employee_id: null,
      employee_code: u.username,
      employee_name: u.username || u.email,
      created_at: u.created_at,
    }));
    if (params.q) {
      const q = params.q.toLowerCase();
      items = items.filter((u) => u.email.toLowerCase().includes(q));
    }
    return { items };
  },

  createAdminUser: async (body: {
    email: string;
    password: string;
    role: Role;
    is_active?: boolean;
  }): Promise<AdminUser> => {
    const u = await rawRequest<V5User>("POST", "/users", {
      body: { email: body.email, password: body.password, role: toBackendRole(body.role) },
    });
    return {
      id: u.id,
      email: u.email,
      role: toFrontendRole(u.role),
      is_active: u.is_active,
      employee_id: null,
      employee_code: u.username,
      employee_name: u.username || u.email,
      created_at: u.created_at,
    };
  },

  updateAdminUser: async (
    id: string,
    body: { role?: Role; is_active?: boolean; password?: string },
  ): Promise<AdminUser> => {
    const payload: Record<string, unknown> = {};
    if (body.role) payload.role = toBackendRole(body.role);
    if (body.is_active !== undefined) {
      payload.lock = !body.is_active;
      payload.is_active = body.is_active;
    }
    if (body.password) payload.reset_password = body.password;
    const u = await rawRequest<V5User>("PATCH", `/users/${id}`, { body: payload });
    return {
      id: u.id,
      email: u.email,
      role: toFrontendRole(u.role),
      is_active: u.is_active,
      employee_id: null,
      employee_code: u.username,
      employee_name: u.username || u.email,
      created_at: u.created_at,
    };
  },

  adminPermissions: async (): Promise<PermissionMatrix> => {
    const overrides = await rawRequest<{ role: string; permission_key: string; granted: boolean }[]>(
      "GET",
      "/rbac/permissions",
    );
    const merged: Record<CoreRole, Set<string>> = {
      admin: new Set(),
      manager: new Set(),
      team_lead: new Set(),
      hr: new Set(),
      employee: new Set(),
    };
    for (const ov of overrides) {
      const r = toFrontendRole(ov.role);
      if (!merged[r]) continue;
      if (ov.granted) merged[r].add(ov.permission_key);
      else merged[r].delete(ov.permission_key);
    }
    return {
      roles: [
        {
          key: "admin",
          label: "Quản trị viên",
          description: "Quản lý tài khoản, khóa/mở khóa, đặt lại mật khẩu và xem audit kỹ thuật",
          default_route: "/admin",
        },
        {
          key: "manager",
          label: "Quản lý bộ phận",
          description: "Lập kế hoạch Năm/Tháng/Tuần, chạy tối ưu, duyệt nghỉ/OT/điều chuyển và công bố lịch",
          default_route: "/manager",
        },
        {
          key: "team_lead",
          label: "Tổ trưởng",
          description: "Theo dõi quân số & lịch tổ được giao, xác nhận hiện diện và gửi đề xuất điều chuyển",
          default_route: "/manager",
        },
        {
          key: "hr",
          label: "Nhân sự (HR)",
          description: "Quản lý hồ sơ nhân sự, chứng nhận, nhập log máy chấm công vân tay, đối soát công và chốt lương tháng",
          default_route: "/manager/people",
        },
        {
          key: "employee",
          label: "Nhân viên",
          description: "Tra cứu lịch cá nhân, gửi nguyện vọng/OT/nghỉ/đổi ca, xem chấm công và phiếu lương cá nhân",
          default_route: "/employee",
        },
      ],
      permissions: [
        {
          key: "admin.users",
          module: "admin",
          module_label: "Quản trị & Bảo mật",
          label: "Quản lý tài khoản & gán vai trò",
          description: "Tạo tài khoản, đổi vai trò, khóa/mở khóa và đặt lại mật khẩu (bảo vệ Admin cuối cùng).",
          endpoints: ["GET/POST /api/v1/users", "PATCH /api/v1/users/{id}"],
        },
        {
          key: "admin.rbac",
          module: "admin",
          module_label: "Quản trị & Bảo mật",
          label: "Xem ma trận phân quyền RBAC 5 vai trò",
          description: "Xem cấu hình phân quyền cố định của 5 vai trò và quy tắc an toàn lõi của hệ thống.",
          endpoints: ["GET /api/v1/rbac/permissions"],
        },
        {
          key: "audit.read",
          module: "admin",
          module_label: "Quản trị & Bảo mật",
          label: "Xem nhật ký kiểm toán (Audit Log)",
          description: "Truy vấn lịch sử bất biến (Append-only) phân tách phạm vi theo từng vai trò.",
          endpoints: ["GET /api/v1/audit-logs"],
        },
        {
          key: "hr.read",
          module: "hr",
          module_label: "Nhân sự & Năng lực",
          label: "Xem hồ sơ nhân sự, tổ & chứng nhận",
          description: "Tra cứu danh sách nhân viên, tổ gốc, kỹ năng và thời hạn chứng nhận còn hiệu lực.",
          endpoints: ["GET /api/v1/employees", "GET /api/v1/teams"],
        },
        {
          key: "hr.manage",
          module: "hr",
          module_label: "Nhân sự & Năng lực",
          label: "Cập nhật nhân sự, chứng nhận & Work Plan",
          description: "Thêm/sửa hồ sơ nhân viên, cấp chứng nhận, sinh Work Plan chu kỳ 8 ngày (2M-2A-2N-2O) và nạp quỹ OT đầu kỳ.",
          endpoints: ["POST/PATCH /api/v1/employees", "PUT /api/v1/employees/{id}/capabilities", "POST /api/v1/overtime-balances"],
        },
        {
          key: "planning.annual.read",
          module: "planning",
          module_label: "Kế hoạch Năm / Tháng",
          label: "Xem lịch vận hành năm theo module",
          description: "Tra cứu quy tắc ngày chạy, ngày nghỉ và định biên năm trong phạm vi quyền.",
          endpoints: ["GET /api/v1/planning/annual", "GET /api/v1/planning/annual/{id}/days"],
        },
        {
          key: "planning.annual",
          module: "planning",
          module_label: "Kế hoạch Năm / Tháng",
          label: "Tạo & cấu hình lịch vận hành năm",
          description: "Khởi tạo lịch năm, quy tắc ngày vận hành và định biên chuẩn theo module.",
          endpoints: ["POST /api/v1/planning/annual", "POST /api/v1/planning/annual/{id}/rules"],
        },
        {
          key: "planning.monthly.read",
          module: "planning",
          module_label: "Kế hoạch Năm / Tháng",
          label: "Xem kế hoạch tháng theo module",
          description: "Tra cứu ngày làm việc và định biên theo ca của kế hoạch tháng.",
          endpoints: ["GET /api/v1/planning/monthly", "GET /api/v1/planning/monthly/{id}/requirements"],
        },
        {
          key: "planning.monthly",
          module: "planning",
          module_label: "Kế hoạch Năm / Tháng",
          label: "Lập, sửa kế hoạch tháng & sinh ca tuần",
          description: "Tạo/đồng bộ kế hoạch tháng, cập nhật ngày nghỉ/định biên và gửi duyệt REVIEW.",
          endpoints: ["POST /api/v1/planning/monthly", "POST /api/v1/planning/weekly/generate"],
        },
        {
          key: "planning.publish",
          module: "planning",
          module_label: "Kế hoạch Năm / Tháng",
          label: "Công bố lịch Năm / Tháng (ACTIVE)",
          description: "Phê duyệt và công bố lịch năm và kế hoạch tháng chính thức.",
          endpoints: ["POST /api/v1/planning/annual/{id}/publish", "POST /api/v1/planning/monthly/{id}/publish"],
        },
        {
          key: "shifts.read",
          module: "shifts",
          module_label: "Ca làm việc & Quy tắc",
          label: "Xem mẫu ca, lịch ca tuần & định biên",
          description: "Tra cứu danh sách 3 ca 8 tiếng (M/A/N) và số lượng định biên yêu cầu theo vị trí.",
          endpoints: ["GET /api/v1/shifts", "GET /api/v1/demands"],
        },
        {
          key: "shifts.manage",
          module: "shifts",
          module_label: "Ca làm việc & Quy tắc",
          label: "Khởi tạo ca tuần, định biên & quy tắc nghiệp vụ",
          description: "Sinh ca theo múi giờ Asia/Ho_Chi_Minh, sửa định biên và ban hành rule_versions (FR22).",
          endpoints: ["POST /api/v1/shifts/generate-week", "PATCH /api/v1/demands/{id}", "POST /api/v1/rule-versions"],
        },
        {
          key: "schedule.read",
          module: "scheduling",
          module_label: "Lập lịch & Công bố",
          label: "Xem phiên bản lịch & so sánh chênh lệch",
          description: "Xem lịch công bố, bản nháp và bảng Diff giữa các phiên bản lịch.",
          endpoints: ["GET /api/v1/schedules", "GET /api/v1/schedules/{id}/diff"],
        },
        {
          key: "schedule.draft",
          module: "scheduling",
          module_label: "Lập lịch & Công bố",
          label: "Chạy tối ưu CP-SAT/Greedy & chỉnh sửa nháp",
          description: "Tạo job tối ưu lập/tái lập lịch, chia ca 4h+4h, chỉnh tay có Optimistic Locking.",
          endpoints: ["POST /api/v1/optimization-runs", "PATCH /api/v1/schedules/{id}/assignments"],
        },
        {
          key: "schedule.review",
          module: "scheduling",
          module_label: "Lập lịch & Công bố",
          label: "Gửi duyệt bản nháp lịch tuần (DRAFT → REVIEW)",
          description: "Chuyển bản nháp tuần sang trạng thái chờ Quản lý rà soát và công bố.",
          endpoints: ["POST /api/v1/schedules/{id}/review"],
        },
        {
          key: "schedule.publish",
          module: "scheduling",
          module_label: "Lập lịch & Công bố",
          label: "Kiểm tra độc lập & Công bố lịch chính thức",
          description: "Chạy RuleValidator độc lập, xác nhận 100% OT ACCEPTED và công bố giao dịch nguyên tử.",
          endpoints: ["POST /api/v1/schedules/{id}/validate", "POST /api/v1/schedules/publish-batch"],
        },
        {
          key: "leave.read",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Xem đơn nghỉ phép trong phạm vi",
          description: "Theo dõi danh sách đơn nghỉ kế hoạch và nghỉ khẩn cấp.",
          endpoints: ["GET /api/v1/leave-requests"],
        },
        {
          key: "leave.decide",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Phê duyệt đơn nghỉ phép",
          description: "Duyệt/từ chối đơn nghỉ (kèm tái lập nếu trùng lịch công bố).",
          endpoints: ["POST /api/v1/leave-requests/{id}/decision"],
        },
        {
          key: "overtime.decide",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Xét duyệt đăng ký tăng ca tuần sau",
          description: "Duyệt/từ chối đăng ký OT (kể cả đơn ngoại lệ sau hạn 23:59 Thứ Năm).",
          endpoints: ["GET /api/v1/planning/overtime-registrations", "POST /api/v1/planning/overtime-registrations/{id}/decision"],
        },
        {
          key: "transfer.read",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Xem đề xuất điều chuyển hỗ trợ",
          description: "Theo dõi đề xuất điều chuyển chéo tổ/ca trong phạm vi tổ hoặc bộ phận.",
          endpoints: ["GET /api/v1/transfer-proposals"],
        },
        {
          key: "transfer.propose",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Tạo đề xuất điều chuyển nhân sự hỗ trợ",
          description: "Tổ trưởng đề xuất điều chuyển nhân sự tổ mình sang hỗ trợ ca thiếu (BR05).",
          endpoints: ["POST /api/v1/transfer-proposals"],
        },
        {
          key: "transfer.decide",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Phê duyệt đề xuất điều chuyển",
          description: "Quản lý phê duyệt hoặc từ chối đề xuất điều chuyển từ Tổ trưởng.",
          endpoints: ["PATCH /api/v1/transfer-proposals/{id}"],
        },
        {
          key: "incidents.manage",
          module: "requests",
          module_label: "Nghỉ phép, OT, Điều chuyển & Sự cố",
          label: "Ghi nhận & xử lý sự cố trong ca (BR09)",
          description: "Ghi nhận sự cố mất khả dụng khi ca đã chạy và cập nhật kết quả xử lý.",
          endpoints: ["GET/POST /api/v1/incidents", "PATCH /api/v1/incidents/{id}/resolve"],
        },
        {
          key: "attendance.read",
          module: "attendance",
          module_label: "Chấm công & Bảng công",
          label: "Xem sự kiện chấm công & bảng công theo phạm vi",
          description: "Xem dữ liệu chấm công máy vân tay, ngoại lệ công và giải trình theo quyền tổ/bộ phận.",
          endpoints: ["GET /api/v1/attendance/periods", "GET /api/v1/attendance/periods/{id}/entries"],
        },
        {
          key: "attendance.confirm",
          module: "attendance",
          module_label: "Chấm công & Bảng công",
          label: "Xác nhận hiện diện & công/OT vận hành",
          description: "Tổ trưởng xác nhận hiện diện tổ; Quản lý xác nhận công và OT.",
          endpoints: ["POST /api/v1/attendance/entries/{id}/confirm"],
        },
        {
          key: "attendance.manage",
          module: "attendance",
          module_label: "Chấm công & Bảng công",
          label: "Nhập log máy chấm công vân tay, đối soát & khóa kỳ công",
          description: "Nhập dữ liệu máy chấm công vân tay (DEVICE/CSV), quản lý hợp đồng, đối soát và khóa kỳ công (LOCKED).",
          endpoints: ["POST /api/v1/attendance/events/import", "POST /api/v1/attendance/periods/{id}/lock"],
        },
        {
          key: "payroll.read",
          module: "payroll",
          module_label: "Bảng lương & Phiếu lương",
          label: "Xem chính sách lương, kỳ lương & phiếu lương (Chỉ HR)",
          description: "Cô lập nghiêm ngặt dữ liệu lương; Admin/Manager/Team Lead bị chặn hoàn toàn.",
          endpoints: ["GET /api/v1/payroll/periods", "GET /api/v1/payroll/payslips"],
        },
        {
          key: "payroll.manage",
          module: "payroll",
          module_label: "Bảng lương & Phiếu lương",
          label: "Quản lý điều khoản lương, tính & chốt lương tháng",
          description: "Thiết lập điều khoản lương, chạy tính nháp, chốt kỳ lương (FINALIZED) và xác nhận trả lương (PAID).",
          endpoints: ["POST /api/v1/payroll/compensation-terms", "POST /api/v1/payroll/runs/{id}/finalize"],
        },
        {
          key: "employee.self_service",
          module: "employee",
          module_label: "Cổng tự phục vụ Nhân viên",
          label: "Lịch cá nhân, nguyện vọng, nghỉ phép & phản hồi OT",
          description: "Chỉ thao tác trên dữ liệu của chính mình: xem lịch công bố, gửi/hủy đơn nghỉ, đồng ý/từ chối OT.",
          endpoints: ["GET /api/v1/me/schedule", "POST /api/v1/overtime-requests/{id}/respond"],
        },
        {
          key: "attendance.self",
          module: "employee",
          module_label: "Cổng tự phục vụ Nhân viên",
          label: "Xem chấm công vân tay & gửi giải trình cá nhân",
          description: "Xem nhật ký quẹt vân tay (DEVICE) và gửi đơn giải trình điều chỉnh công.",
          endpoints: ["GET /api/v1/attendance/events", "POST /api/v1/attendance/adjustments"],
        },
        {
          key: "payroll.self",
          module: "employee",
          module_label: "Cổng tự phục vụ Nhân viên",
          label: "Xem ước tính công cơ bản & phiếu lương cá nhân",
          description: "Chỉ xem phiếu lương đã chốt/đã trả và ước tính công cơ bản của chính mình.",
          endpoints: ["GET /api/v1/payroll/me/accrual", "GET /api/v1/payroll/payslips"],
        },
      ],
      matrix: {
        admin: Array.from(merged.admin),
        manager: Array.from(merged.manager),
        team_lead: Array.from(merged.team_lead),
        hr: Array.from(merged.hr),
        employee: Array.from(merged.employee),
      },
    };
  },
};

import type { Me, Role } from "./types";

export const ROLE_LABELS: Record<Role, string> = {
  admin: "Quản trị viên",
  manager: "Quản lý bộ phận",
  shift_lead: "Trưởng ca (Module)",
  team_lead: "Tổ trưởng",
  hr: "Nhân sự (HR)",
  employee: "Nhân viên",
};

export const ROLE_BADGE_TONE: Record<Role, "accent" | "ok" | "dark" | "warn" | "neutral"> = {
  admin: "dark",
  manager: "accent",
  shift_lead: "accent",
  team_lead: "ok",
  hr: "warn",
  employee: "neutral",
};

export function effectivePermissions(user: Me | null): Set<string> {
  return new Set(user?.permissions ?? []);
}

export function hasPermission(user: Me | null, permission: string): boolean {
  return effectivePermissions(user).has(permission);
}

export function hasAnyPermission(user: Me | null, permissions: string[]): boolean {
  const perms = effectivePermissions(user);
  return permissions.some((p) => perms.has(p));
}

export function defaultRouteForUser(user: Me | null): string {
  if (!user) return "/login";
  if (user.role === "admin" && hasAnyPermission(user, ["admin.users", "admin.rbac"])) {
    return "/admin";
  }
  if (user.role === "hr") {
    if (hasPermission(user, "hr.read")) return "/manager/people";
    if (hasPermission(user, "schedule.read")) return "/manager";
  }
  if (hasPermission(user, "schedule.read")) return "/manager";
  if (hasPermission(user, "hr.read")) return "/manager/people";
  if (hasPermission(user, "leave.read")) return "/manager/leave";
  if (hasPermission(user, "employee.self_service")) return "/employee";
  return "/login";
}

export function requiredPermissionForPath(pathname: string): string | null {
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return "admin.users";
  if (pathname === "/manager") return "attendance.confirm";
  if (pathname.startsWith("/manager/annual")) return "planning.annual.read";
  if (pathname.startsWith("/manager/monthly")) return "planning.monthly.read";
  if (pathname.startsWith("/manager/scheduling")) return "schedule.read";
  if (pathname.startsWith("/manager/schedule")) return "schedule.read";
  if (pathname.startsWith("/manager/setup")) return "shifts.manage";
  if (pathname.startsWith("/manager/people")) return "hr.read";
  if (pathname.startsWith("/manager/leave")) return "leave.read";
  if (pathname.startsWith("/manager/requests")) return null;
  if (pathname.startsWith("/manager/incidents")) return "incidents.manage";
  if (pathname.startsWith("/manager/drafts")) return "schedule.draft";
  if (pathname.startsWith("/manager/rotation")) return "hr.read";
  if (pathname.startsWith("/manager/versions")) return "schedule.read";
  if (pathname.startsWith("/manager/solver-history")) return "schedule.draft";
  if (pathname.startsWith("/manager/attendance")) return "attendance.read";
  if (pathname.startsWith("/manager/payroll")) return "payroll.read";
  if (pathname.startsWith("/manager/notifications")) return null;
  if (pathname === "/employee" || pathname.startsWith("/employee/")) return "employee.self_service";
  return null;
}

import type { CoreRole, Me, Role } from "./types";

const CORE_ROLE_LABELS: Record<CoreRole, string> = {
  admin: "Quản trị viên",
  manager: "Quản lý bộ phận",
  team_lead: "Tổ trưởng",
  hr: "Nhân sự (HR)",
  employee: "Nhân viên",
};

/**
 * @deprecated Temporary M4.1 bridge includes shift_lead fallback;
 * narrow to Record<CoreRole, string> in M4.5.
 */
export const ROLE_LABELS: Record<Role, string> = {
  ...CORE_ROLE_LABELS,
  shift_lead: "Tổ trưởng",
};

const CORE_ROLE_BADGE_TONE: Record<CoreRole, "accent" | "ok" | "dark" | "warn" | "neutral"> = {
  admin: "dark",
  manager: "accent",
  team_lead: "ok",
  hr: "warn",
  employee: "neutral",
};

/**
 * @deprecated Temporary M4.1 bridge includes shift_lead fallback;
 * narrow to Record<CoreRole, ...> in M4.5.
 */
export const ROLE_BADGE_TONE: Record<Role, "accent" | "ok" | "dark" | "warn" | "neutral"> = {
  ...CORE_ROLE_BADGE_TONE,
  shift_lead: "accent",
};

export interface RouteRule {
  prefix: string;
  exact?: boolean;
  permissions?: readonly string[];
  excludeRoles?: readonly CoreRole[];
  authenticated?: boolean;
  public?: boolean;
}

export const WORKSPACE_PERMISSIONS = [
  "schedule.read",
  "hr.read",
  "leave.read",
  "shifts.read",
  "attendance.read",
  "payroll.read",
] as const;

export const ROUTE_RULES: readonly RouteRule[] = [
  { prefix: "/login", public: true },
  { prefix: "/privacy", public: true },
  { prefix: "/admin/notifications", authenticated: true },
  { prefix: "/admin", permissions: ["admin.users", "admin.rbac"] },
  { prefix: "/manager/notifications", authenticated: true },
  { prefix: "/manager/scheduling", permissions: ["schedule.read"] },
  { prefix: "/manager/schedule", permissions: ["schedule.read"] },
  { prefix: "/manager/annual", permissions: ["schedule.read"] },
  { prefix: "/manager/monthly", permissions: ["schedule.read"] },
  { prefix: "/manager/people", permissions: ["hr.read"] },
  { prefix: "/manager/leave", permissions: ["leave.read"] },
  { prefix: "/manager/requests", permissions: ["leave.read", "overtime.decide", "transfer.read", "swap.read"] },
  { prefix: "/manager/incidents", permissions: ["incidents.manage"] },
  { prefix: "/manager/drafts", permissions: ["schedule.draft"] },
  { prefix: "/manager/versions", permissions: ["schedule.read"] },
  { prefix: "/manager/attendance", permissions: ["attendance.read"] },
  { prefix: "/manager/payroll", permissions: ["payroll.read"] },
  { prefix: "/manager", exact: true, permissions: ["schedule.read"] },
  { prefix: "/employee/notifications", authenticated: true },
  { prefix: "/employee", permissions: ["employee.self_service"] },
  { prefix: "/profile", authenticated: true },
];

function normalizeCoreRole(role: Role): CoreRole {
  return role === "shift_lead" ? "team_lead" : role;
}

function matchRouteRule(pathname: string): RouteRule | null {
  const clean = pathname.split("?")[0] || "/";
  for (const rule of ROUTE_RULES) {
    if (rule.exact) {
      if (clean === rule.prefix) return rule;
    } else if (clean === rule.prefix || clean.startsWith(`${rule.prefix}/`)) {
      return rule;
    }
  }
  return null;
}

export function effectivePermissions(user: Me | null): Set<string> {
  return new Set(user?.permissions ?? []);
}

export function hasPermission(user: Me | null, permission: string): boolean {
  return effectivePermissions(user).has(permission);
}

export function hasAnyPermission(user: Me | null, permissions: readonly string[]): boolean {
  const perms = effectivePermissions(user);
  return permissions.some((p) => perms.has(p));
}

export function canEnterManagerWorkspace(user: Me | null): boolean {
  return hasAnyPermission(user, WORKSPACE_PERMISSIONS);
}

export function requiredPermissionsForPath(pathname: string): string[] {
  const rule = matchRouteRule(pathname);
  return rule?.permissions ? [...rule.permissions] : [];
}

/** Backward-compatible single-permission helper for legacy callers. */
export function requiredPermissionForPath(pathname: string): string | null {
  return requiredPermissionsForPath(pathname)[0] ?? null;
}

export function canAccessPath(user: Me | null, pathname: string): boolean {
  const rule = matchRouteRule(pathname);
  if (rule?.public) return true;
  if (!user) return false;
  if (!rule) return true;
  const role = normalizeCoreRole(user.role);
  if (rule.excludeRoles?.includes(role)) return false;
  if (!rule.permissions || rule.permissions.length === 0) return true;
  return hasAnyPermission(user, rule.permissions);
}

export function defaultRouteForUser(user: Me | null): string {
  if (!user) return "/login";
  const role = normalizeCoreRole(user.role);
  if (role === "admin" && hasAnyPermission(user, ["admin.users", "admin.rbac"])) {
    return "/admin";
  }
  if (role === "hr") {
    if (hasPermission(user, "hr.read")) return "/manager/people";
    if (hasPermission(user, "attendance.read")) return "/manager/attendance";
    if (hasPermission(user, "schedule.read")) return "/manager";
  }
  if (hasPermission(user, "schedule.read")) return "/manager";
  if (hasPermission(user, "hr.read")) return "/manager/people";
  if (hasPermission(user, "leave.read")) return "/manager/requests?tab=leave";
  if (hasPermission(user, "employee.self_service")) return "/employee";
  return "/login";
}

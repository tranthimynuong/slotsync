"use client";

import React, { useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { useAuth } from "@/lib/auth";
import {
  defaultRouteForUser,
  hasAnyPermission,
  hasPermission,
  requiredPermissionForPath,
  ROLE_LABELS,
} from "@/lib/rbac";
import { AppShell } from "@/components/AppShell";

const WORKSPACE_PERMISSIONS = [
  "schedule.read",
  "hr.read",
  "leave.read",
  "shifts.read",
];

export default function ManagerLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  const canEnterWorkspace = hasAnyPermission(user, WORKSPACE_PERMISSIONS);
  const neededPerm = requiredPermissionForPath(pathname);
  const canViewRoute = pathname.startsWith("/manager/requests")
    ? hasAnyPermission(user, ["leave.read", "overtime.decide", "transfer.read"])
    : !neededPerm || hasPermission(user, neededPerm);

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace("/login");
    else if (!canEnterWorkspace) router.replace(defaultRouteForUser(user));
  }, [user, loading, canEnterWorkspace, router]);

  if (loading || !user || !canEnterWorkspace) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", color: "var(--text-2)" }}>
        Đang kiểm tra phiên đăng nhập...
      </div>
    );
  }

  const fallbackHome = defaultRouteForUser(user);

  return (
    <AppShell role={user.role === "admin" ? "admin" : "manager"}>
      {canViewRoute ? (
        children
      ) : (
        <section className="panel" style={{ maxWidth: 560, margin: "40px auto", textAlign: "center" }}>
          <div className="panel-body" style={{ padding: "36px 28px", display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
            <span
              style={{
                width: 48,
                height: 48,
                borderRadius: 14,
                background: "var(--danger-soft, #fee2e2)",
                color: "var(--danger)",
                display: "grid",
                placeItems: "center",
              }}
            >
              <ShieldAlert size={22} />
            </span>
            <h1 style={{ fontSize: 19, fontWeight: 600 }}>Không có quyền truy cập chức năng này</h1>
            <p style={{ fontSize: 13.5, color: "var(--text-2)", lineHeight: 1.6 }}>
              Vai trò hiện tại (<strong>{ROLE_LABELS[user.role]}</strong>) không được cấp quyền{" "}
              <code className="mono">{neededPerm}</code> cho trang này. Liên hệ Quản trị viên để kiểm tra vai trò tài khoản.
            </p>
            <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
              <Link href={fallbackHome} className="btn btn--primary btn--sm">
                Quay về trang chính
              </Link>
            </div>
          </div>
        </section>
      )}
    </AppShell>
  );
}

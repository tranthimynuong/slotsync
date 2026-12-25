"use client";

import React, { useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { useAuth } from "@/lib/auth";
import {
  ROLE_LABELS,
  canAccessPath,
  canEnterManagerWorkspace,
  defaultRouteForUser,
  requiredPermissionsForPath,
} from "@/lib/rbac";
import { AppShell } from "@/components/AppShell";
import { SchedulingWorkspaceNav } from "@/components/SchedulingWorkspaceNav";
import { LoadingPanel } from "@/components/ui";

export default function ManagerLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  const canEnterWorkspace = canEnterManagerWorkspace(user);
  const neededPerms = requiredPermissionsForPath(pathname);
  const canViewRoute = canAccessPath(user, pathname);

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace("/login");
    else if (!canEnterWorkspace) router.replace(defaultRouteForUser(user));
  }, [user, loading, canEnterWorkspace, router]);

  if (loading || !user || !canEnterWorkspace) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
        <div style={{ width: "min(560px, 100%)" }}>
          <LoadingPanel rows={4} />
        </div>
      </div>
    );
  }

  const fallbackHome = defaultRouteForUser(user);

  return (
    <AppShell role={user.role === "admin" ? "admin" : "manager"}>
      {canViewRoute ? (
        <>
          {(/^\/manager\/(scheduling|drafts|versions)(\/|$)/).test(pathname) && <SchedulingWorkspaceNav />}
          {children}
        </>
      ) : (
        <section className="panel" style={{ maxWidth: 560, margin: "40px auto", textAlign: "center" }}>
          <div className="panel-body" style={{ padding: "36px 28px", display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
            <span
              style={{
                width: 48,
                height: 48,
                borderRadius: 14,
                background: "var(--danger-bg)",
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
              {neededPerms.length > 0 ? <code className="mono">{neededPerms.join(" / ")}</code> : "phù hợp"} cho trang này. Liên hệ Quản trị viên để kiểm tra vai trò tài khoản.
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

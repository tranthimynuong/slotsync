"use client";

import React, { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { defaultRouteForUser, hasAnyPermission } from "@/lib/rbac";
import { AppShell } from "@/components/AppShell";

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();

  const allowed = hasAnyPermission(user, ["admin.users", "admin.rbac"]);

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace("/login");
    else if (!allowed) router.replace(defaultRouteForUser(user));
  }, [user, loading, allowed, router]);

  if (loading || !user || !allowed) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", color: "var(--text-2)" }}>
        Đang kiểm tra quyền quản trị...
      </div>
    );
  }

  return <AppShell role="admin">{children}</AppShell>;
}

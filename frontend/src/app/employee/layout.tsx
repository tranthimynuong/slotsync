"use client";

import React, { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { defaultRouteForUser, hasPermission } from "@/lib/rbac";
import { AppShell } from "@/components/AppShell";
import { EmployeeRequestsNav } from "@/components/EmployeeRequestsNav";

export default function EmployeeLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();

  const allowed = hasPermission(user, "employee.self_service");

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace("/login");
    else if (!allowed) router.replace(defaultRouteForUser(user));
  }, [user, loading, allowed, router]);

  if (loading || !user || !allowed) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", color: "var(--text-2)" }}>
        Đang kiểm tra phiên đăng nhập...
      </div>
    );
  }

  return <AppShell role="employee"><EmployeeRequestsNav />{children}</AppShell>;
}

"use client";

import React, { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { AppShell } from "@/components/AppShell";

export default function EmployeeLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace("/login");
    else if (user.role !== "employee") router.replace("/manager");
  }, [user, loading, router]);

  if (loading || !user || user.role !== "employee") {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", color: "var(--text-2)" }}>
        Đang kiểm tra phiên đăng nhập...
      </div>
    );
  }

  return <AppShell role="employee">{children}</AppShell>;
}

"use client";

import React, { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { AppShell } from "@/components/AppShell";

export default function ManagerLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();

  const allowed = user && (user.role === "manager" || user.role === "admin" || user.role === "team_lead" || user.role === "hr");

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace("/login");
    else if (!allowed) router.replace("/employee");
  }, [user, loading, allowed, router]);

  if (loading || !allowed) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", color: "var(--text-2)" }}>
        Đang kiểm tra phiên đăng nhập...
      </div>
    );
  }

  return <AppShell role="manager">{children}</AppShell>;
}

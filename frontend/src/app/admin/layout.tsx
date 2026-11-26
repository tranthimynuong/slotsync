"use client";

import React, { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { AppShell } from "@/components/AppShell";

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace("/login");
    else if (user.role !== "admin") router.replace(user.role === "manager" ? "/manager" : "/employee");
  }, [user, loading, router]);

  if (loading || !user || user.role !== "admin") {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", color: "var(--text-2)" }}>
        Đang kiểm tra quyền quản trị...
      </div>
    );
  }

  return <AppShell role="admin">{children}</AppShell>;
}

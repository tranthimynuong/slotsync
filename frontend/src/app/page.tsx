"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { defaultRouteForUser } from "@/lib/rbac";

export default function HomePage() {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    router.replace(defaultRouteForUser(user));
  }, [user, loading, router]);

  return (
    <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", color: "var(--text-2)" }}>
      Đang chuyển hướng...
    </div>
  );
}

"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";

export default function HomePage() {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace("/login");
    else if (user.role === "admin") router.replace("/admin");
    else router.replace(user.role === "manager" ? "/manager" : "/employee");
  }, [user, loading, router]);

  return (
    <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", color: "var(--text-2)" }}>
      Đang chuyển hướng...
    </div>
  );
}

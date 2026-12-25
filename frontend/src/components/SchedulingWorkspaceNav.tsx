"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";

/** Shared navigation keeps planning, review and publication in one workspace. */
export function SchedulingWorkspaceNav() {
  const pathname = usePathname();
  const params = useSearchParams();
  const { user } = useAuth();
  const week = params.get("week");
  const suffix = week ? `?week=${encodeURIComponent(week)}` : "";
  const items = [
    { href: "/manager/scheduling", label: "Lịch làm việc", active: pathname === "/manager/scheduling" },
    ...(hasPermission(user, "schedule.draft")
      ? [{ href: "/manager/drafts", label: "Bản nháp & công bố", active: pathname.startsWith("/manager/drafts") }]
      : []),
    ...(hasPermission(user, "schedule.read")
      ? [{ href: "/manager/versions", label: "Lịch sử", active: pathname === "/manager/versions" }]
      : []),
  ];

  return (
    <nav className="workspace-tabs no-print" aria-label="Quản lý lịch làm việc">
      {items.map((item) => (
        <Link key={item.href} href={`${item.href}${suffix}`} className="workspace-tab" aria-current={item.active ? "page" : undefined}>
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

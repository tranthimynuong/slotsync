"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const items = [
  { href: "/employee/leave", label: "Nghỉ phép" },
  { href: "/employee/overtime", label: "Tăng ca" },
  { href: "/employee/swaps", label: "Đổi & nhượng ca" },
];

export function EmployeeRequestsNav() {
  const pathname = usePathname();
  if (!items.some((item) => item.href === pathname)) return null;
  return (
    <nav className="workspace-tabs no-print" aria-label="Yêu cầu của tôi">
      {items.map((item) => (
        <Link key={item.href} href={item.href} className="workspace-tab" aria-current={pathname === item.href ? "page" : undefined}>
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

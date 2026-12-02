"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bell,
  Building2,
  Calendar,
  CalendarCheck,
  CalendarClock,
  ChevronRight,
  FileCheck2,
  GitBranch,
  History,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Users,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { defaultRouteForUser, hasAnyPermission, hasPermission, ROLE_LABELS } from "@/lib/rbac";
import { BrandLogo } from "@/components/BrandLogo";

interface NavItem {
  href: string;
  label: string;
  icon: React.ReactNode;
  badge?: number;
  permission?: string;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

export function AppShell({
  role,
  children,
}: {
  role: "admin" | "manager" | "employee";
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [unread, setUnread] = useState(0);
  const [pendingConsents, setPendingConsents] = useState(0);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!user) return;
    let alive = true;
    api
      .notifications()
      .then((r) => {
        if (alive) setUnread(r.items.filter((n) => !n.read).length);
      })
      .catch(() => {});
    if (role === "employee") {
      api
        .myOvertimeConsents("pending")
        .then((r) => {
          if (alive) setPendingConsents(r.items.length);
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
  }, [user, role, pathname]);

  const adminGroup: NavGroup = {
    label: "Quản trị hệ thống",
    items: [
      { href: "/admin", label: "Người dùng & tài khoản", icon: <Users size={16} strokeWidth={1.75} />, permission: "admin.users" },
      { href: "/admin?tab=matrix", label: "Ma trận phân quyền", icon: <ShieldCheck size={16} strokeWidth={1.75} />, permission: "admin.rbac" },
    ],
  };

  const managerGroups: NavGroup[] = [
    {
      label: "Điều hành ca",
      items: [
        { href: "/manager", label: "Tổng quan", icon: <LayoutDashboard size={16} strokeWidth={1.75} />, permission: "schedule.read" },
        { href: "/manager/scheduling", label: "Lịch", icon: <Calendar size={16} strokeWidth={1.75} />, permission: "schedule.read" },
        { href: "/manager/setup", label: "Ca & định biên", icon: <Sliders size={16} strokeWidth={1.75} />, permission: "shifts.manage" },
        { href: "/manager/people", label: "Nhân sự & tổ", icon: <Users size={16} strokeWidth={1.75} />, permission: "hr.read" },
        { href: "/manager/requests", label: "Yêu cầu nhân sự", icon: <CalendarClock size={16} strokeWidth={1.75} />, permission: "leave.read" },
        { href: "/manager/incidents", label: "Sự cố trong ca", icon: <ShieldAlert size={16} strokeWidth={1.75} />, permission: "leave.read" },
        { href: "/manager/drafts", label: "Bản nháp & tối ưu", icon: <Layers size={16} strokeWidth={1.75} />, permission: "schedule.draft" },
        { href: "/manager/attendance", label: "Chấm công & bảng công", icon: <CalendarCheck size={16} strokeWidth={1.75} />, permission: "attendance.read" },
        { href: "/manager/payroll", label: "Bảng lương tháng", icon: <FileCheck2 size={16} strokeWidth={1.75} />, permission: "payroll.read" },
      ],
    },
    {
      label: "Theo dõi & lịch sử",
      items: [
        { href: role === "admin" ? "/admin/notifications" : "/manager/notifications", label: "Thông báo & Nhật ký", icon: <Bell size={16} strokeWidth={1.75} />, badge: unread || undefined },
        { href: "/manager/rotation", label: "Chu kỳ xoay ca", icon: <RefreshCw size={16} strokeWidth={1.75} />, permission: "hr.read" },
        { href: "/manager/versions", label: "Phiên bản lịch", icon: <GitBranch size={16} strokeWidth={1.75} />, permission: "schedule.read" },
        { href: "/manager/solver-history", label: "Lịch sử tối ưu", icon: <History size={16} strokeWidth={1.75} />, permission: "schedule.read" },
      ],
    },
  ];

  const employeeGroups: NavGroup[] = [
    {
      label: "Cổng nhân viên",
      items: [
        { href: "/employee", label: "Lịch của tôi", icon: <Calendar size={16} strokeWidth={1.75} />, permission: "employee.self_service" },
        { href: "/employee/preferences", label: "Nguyện vọng ca", icon: <CalendarCheck size={16} strokeWidth={1.75} />, permission: "employee.self_service" },
        { href: "/employee/leave", label: "Đơn nghỉ của tôi", icon: <CalendarClock size={16} strokeWidth={1.75} />, permission: "employee.self_service" },
        {
          href: "/employee/overtime",
          label: "Đăng ký tăng ca",
          icon: <FileCheck2 size={16} strokeWidth={1.75} />,
          badge: pendingConsents || undefined,
          permission: "employee.self_service",
        },
        { href: "/employee/attendance", label: "Chấm công của tôi", icon: <CalendarCheck size={16} strokeWidth={1.75} />, permission: "employee.self_service" },
        { href: "/employee/payslips", label: "Phiếu lương của tôi", icon: <FileCheck2 size={16} strokeWidth={1.75} />, permission: "employee.self_service" },
      ],
    },
    {
      label: "Thông tin",
      items: [
        { href: "/employee/notifications", label: "Thông báo", icon: <Bell size={16} strokeWidth={1.75} />, badge: unread || undefined },
      ],
    },
  ];

  const filterGroups = (raw: NavGroup[]) =>
    raw
      .map((g) => ({
        ...g,
        items: g.items.filter((it) => !it.permission || hasPermission(user, it.permission)),
      }))
      .filter((g) => g.items.length > 0);

  const showAdminNav = hasAnyPermission(user, ["admin.users", "admin.rbac"]);
  const groups =
    role === "employee"
      ? filterGroups(employeeGroups)
      : filterGroups([...(showAdminNav ? [adminGroup] : []), ...managerGroups]);

  const homeHref = defaultRouteForUser(user);
  const roleLabel = user ? ROLE_LABELS[user.role] : role === "admin" ? "Quản trị viên" : role === "manager" ? "Quản lý ca" : "Nhân viên";
  const notifHref =
    role === "employee"
      ? "/employee/notifications"
      : role === "admin"
        ? "/admin/notifications"
        : "/manager/notifications";

  const isActive = (href: string) => {
    const cleanHref = href.split("?")[0];
    if (href.includes("?")) return false;
    if (cleanHref === "/admin" || cleanHref === "/manager" || cleanHref === "/employee") return pathname === cleanHref;
    return pathname === cleanHref || pathname.startsWith(`${cleanHref}/`);
  };

  const initials = (user?.name ?? "SS")
    .split(" ")
    .slice(-2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();

  return (
    <div className="app-shell">
      {mobileOpen && (
        <div
          className="scrim open"
          style={{ zIndex: 90 }}
          onClick={() => setMobileOpen(false)}
        />
      )}

      <div className="app-sidebar-wrap">
        <aside className={`app-sidebar ${mobileOpen ? "mobile-open" : ""}`} aria-label="Điều hướng chính">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <Link href={homeHref} className="brand-mark">
              <BrandLogo surface="light" size={32} />
              <div>
                <div className="brand-name">SlotSync</div>
                <div className="brand-sub">{roleLabel}</div>
              </div>
            </Link>
            <button
              type="button"
              className="btn btn--ghost btn--sm mobile-only"
              onClick={() => setMobileOpen(false)}
              aria-label="Đóng menu"
            >
              <X size={18} />
            </button>
          </div>

          <div className="workspace-pill">
            <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
              <span
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 8,
                  background: "var(--surface)",
                  border: "1px solid var(--hairline)",
                  display: "grid",
                  placeItems: "center",
                  flexShrink: 0,
                  color: "var(--text-2)",
                }}
              >
                <Building2 size={14} strokeWidth={1.75} />
              </span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text)", lineHeight: 1.2 }}>
                  Sản xuất 24/7
                </div>
                <div style={{ fontSize: 11, color: "var(--text-3)" }}>Giờ VN · UTC+7</div>
              </div>
            </div>
          </div>

          <nav className="sidebar-nav">
            {groups.map((g) => (
              <div key={g.label} className="nav-group">
                <div className="nav-group__label">{g.label}</div>
                {g.items.map((it) => (
                  <Link
                    key={it.href}
                    href={it.href}
                    className={`nav-item ${isActive(it.href) ? "active" : ""}`}
                    onClick={() => setMobileOpen(false)}
                  >
                    <span className="nav-item__left">
                      {it.icon}
                      <span>{it.label}</span>
                    </span>
                    {it.badge !== undefined && <span className="nav-badge">{it.badge}</span>}
                  </Link>
                ))}
              </div>
            ))}
          </nav>

          <div className="sidebar-footer">
            <div className="user-chip">
              <Link
                href="/profile"
                style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}
                title="Mở hồ sơ cá nhân & đổi mật khẩu"
              >
                <span className="user-avatar">{initials}</span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {user?.name}
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--text-3)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {user?.email}
                  </div>
                </div>
              </Link>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                style={{ padding: "0 7px", minHeight: 30 }}
                onClick={logout}
                title="Đăng xuất"
                aria-label="Đăng xuất"
              >
                <LogOut size={15} strokeWidth={1.75} />
              </button>
            </div>
          </div>
        </aside>
      </div>

      <div className="app-main">
        <header className={`app-topbar glass-nav ${scrolled ? "scrolled" : ""}`}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button
              type="button"
              className="btn btn--secondary btn--sm mobile-only"
              onClick={() => setMobileOpen(true)}
              aria-label="Mở menu"
            >
              <Menu size={17} />
            </button>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--text-2)" }}>
              <span className="status-dot" style={{ background: "var(--ok-bright)" }} />
              <span>Hệ thống ca 24/7</span>
              <span style={{ color: "var(--faint)" }}>/</span>
              <span style={{ color: "var(--text)", fontWeight: 500 }}>
                {roleLabel}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Link
              href={notifHref}
              className="btn btn--secondary btn--sm"
              aria-label="Thông báo"
              style={{ position: "relative", padding: "0 10px" }}
            >
              <Bell size={15} strokeWidth={1.75} />
              {unread > 0 && (
                <span
                  className="tabular"
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    background: "var(--primary-soft)",
                    color: "var(--primary)",
                    padding: "0 5px",
                    borderRadius: 999,
                  }}
                >
                  {unread}
                </span>
              )}
            </Link>
            {hasPermission(user, "schedule.draft") && (
              <Link href="/manager/drafts" className="btn btn--primary btn--sm hide-sm">
                Bản nháp & tối ưu <ChevronRight size={14} />
              </Link>
            )}
          </div>
        </header>

        <main className="app-content">{children}</main>
      </div>
    </div>
  );
}

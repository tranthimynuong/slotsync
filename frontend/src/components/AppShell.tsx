"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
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
  PanelLeftClose,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  User,
  Users,
  X,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { DEMO_ACCOUNTS, DEMO_ACCOUNTS_ENABLED, DEMO_PASSWORD, type DemoAccount } from "@/lib/demoAccounts";
import {
  ROUTE_RULES,
  ROLE_LABELS,
  canAccessPath,
  canEnterManagerWorkspace,
  defaultRouteForUser,
  hasAnyPermission,
  hasPermission,
} from "@/lib/rbac";
import { BrandLogo } from "@/components/BrandLogo";
import { AiCopilotDrawer } from "@/components/ai/AiCopilotDrawer";
import { CommandPalette, type CommandItem } from "@/components/CommandPalette";

import { CORE_ROLES, type CoreRole } from "@/lib/types";

interface NavItem {
  href: string;
  label: string;
  icon: React.ReactNode;
  badge?: number;
  permission?: string;
  excludeRoles?: CoreRole[];
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const BADGE_TTL_MS = 12_000;
interface ShellBadgeCounts {
  unread: number;
  pendingConsents: number;
  pendingRequests: number;
}
const badgeCache = new Map<string, { expiresAt: number; data: ShellBadgeCounts }>();
const badgeInFlight = new Map<string, Promise<ShellBadgeCounts>>();

function clearShellBadgeCache() {
  badgeCache.clear();
  badgeInFlight.clear();
}

const REQUESTS_BADGE_PERMISSIONS =
  ROUTE_RULES.find((rule) => rule.prefix === "/manager/requests")?.permissions ?? [
    "leave.read",
    "overtime.decide",
    "transfer.read",
    "swap.read",
  ];

function AppShellContent({
  role,
  children,
}: {
  role: "admin" | "manager" | "employee";
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [collapsed, setCollapsed] = useState(false);
  const router = useRouter();
  const { user, login, logout, toast } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [unread, setUnread] = useState(0);
  const [pendingConsents, setPendingConsents] = useState(0);
  const [pendingRequests, setPendingRequests] = useState(0);
  const [switchingEmail, setSwitchingEmail] = useState<string | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  async function handleQuickSwitch(account: DemoAccount) {
    if (switchingEmail || user?.email?.toLowerCase() === account.email.toLowerCase()) return;
    setSwitchingEmail(account.email);
    clearShellBadgeCache();
    try {
      const me = await login(account.email, DEMO_PASSWORD);
      toast(`Đã chuyển sang ${account.shortLabel} (${me.name})`, "success");
      const target = defaultRouteForUser(me);
      if (target !== pathname) {
        router.replace(target);
      } else {
        router.refresh();
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Không thể chuyển tài khoản demo.";
      toast(msg, "error");
    } finally {
      setSwitchingEmail(null);
    }
  }

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!user) {
      clearShellBadgeCache();
      setUnread(0);
      setPendingConsents(0);
      setPendingRequests(0);
      return;
    }
    let alive = true;
    const cacheKey = `${user.user_id}:${role}`;
    for (const existingKey of badgeCache.keys()) {
      if (existingKey !== cacheKey) badgeCache.delete(existingKey);
    }

    const cached = badgeCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      setUnread(cached.data.unread);
      setPendingConsents(cached.data.pendingConsents);
      setPendingRequests(cached.data.pendingRequests);
      return;
    }

    const shouldFetchEmployeeOt = role === "employee";
    const shouldFetchManagerDash = role === "manager" && hasAnyPermission(user, REQUESTS_BADGE_PERMISSIONS);

    let req = badgeInFlight.get(cacheKey);
    if (!req) {
      req = Promise.all([
        api.notifications().then((r) => r.items.filter((n) => !n.read).length),
        shouldFetchEmployeeOt
          ? api
              .myOvertimeConsents("pending")
              .then((r) => r.items.filter((c) => c.status === "pending").length)
              .catch(() => 0)
          : Promise.resolve(0),
        shouldFetchManagerDash
          ? api
              .dashboardCounts()
              .then((dash) => (dash.pending_leaves ?? 0) + (dash.pending_consents ?? 0))
              .catch(() => 0)
          : Promise.resolve(0),
      ])
        .then(([nextUnread, nextConsents, nextRequests]) => {
          const data: ShellBadgeCounts = {
            unread: nextUnread,
            pendingConsents: nextConsents,
            pendingRequests: nextRequests,
          };
          badgeCache.set(cacheKey, { expiresAt: Date.now() + BADGE_TTL_MS, data });
          return data;
        })
        .finally(() => {
          badgeInFlight.delete(cacheKey);
        });
      badgeInFlight.set(cacheKey, req);
    }

    req
      .then((data) => {
        if (!alive) return;
        setUnread(data.unread);
        setPendingConsents(data.pendingConsents);
        setPendingRequests(data.pendingRequests);
      })
      .catch(() => {});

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

  const normalizedCoreRole: CoreRole | undefined = user
    ? (CORE_ROLES as readonly string[]).includes(user.role)
      ? (user.role as CoreRole)
      : "manager"
    : undefined;
  const isDeptManager = normalizedCoreRole === "manager";
  const managerGroups: NavGroup[] = [
    {
      label: "",
      items: [
        { href: "/manager", label: "Tổng quan", icon: <LayoutDashboard size={16} strokeWidth={1.75} />, permission: "attendance.confirm", excludeRoles: ["admin", "hr"] },
      ],
    },
    {
      label: "Điều hành",
      items: [
        { href: "/manager/scheduling", label: isDeptManager ? "Lịch kế hoạch" : "Lịch tuần", icon: <Calendar size={16} strokeWidth={1.75} />, excludeRoles: ["admin", "hr"] },
        { href: "/manager/people", label: user?.role === "team_lead" ? "Nhân sự tổ tôi" : "Nhân sự & tổ", icon: <Users size={16} strokeWidth={1.75} />, excludeRoles: ["admin", "manager"] },
        { href: "/manager/requests", label: user?.role === "team_lead" ? "Đề xuất điều chuyển" : "Yêu cầu & phê duyệt", icon: <CalendarClock size={16} strokeWidth={1.75} />, badge: pendingRequests || undefined, excludeRoles: ["admin", "hr"] },
        { href: "/manager/incidents", label: "Sự cố trong ca", icon: <ShieldAlert size={16} strokeWidth={1.75} />, excludeRoles: ["admin", "hr"] },
        { href: "/manager/drafts", label: "Duyệt & công bố", icon: <Layers size={16} strokeWidth={1.75} />, excludeRoles: ["admin", "hr", "team_lead"] },
        { href: "/manager/attendance", label: user?.role === "team_lead" ? "Xác nhận chấm công" : "Chấm công & bảng công", icon: <CalendarCheck size={16} strokeWidth={1.75} />, excludeRoles: ["admin"] },
        { href: "/manager/payroll", label: "Bảng lương tháng", icon: <FileCheck2 size={16} strokeWidth={1.75} />, excludeRoles: ["admin", "manager", "team_lead"] },
      ],
    },
    {
      label: "Theo dõi",
      items: [
        { href: role === "admin" ? "/admin/notifications" : "/manager/notifications", label: hasPermission(user, "audit.read") ? "Thông báo & Nhật ký" : "Thông báo", icon: <Bell size={16} strokeWidth={1.75} />, badge: unread || undefined },
        { href: "/manager/versions", label: "Phiên bản lịch", icon: <GitBranch size={16} strokeWidth={1.75} />, excludeRoles: ["admin", "hr", "team_lead"] },
      ],
    },
  ];

  const employeeGroups: NavGroup[] = [
    {
      label: "Cổng nhân viên",
      items: [
        { href: "/employee", label: "Lịch của tôi", icon: <Calendar size={16} strokeWidth={1.75} /> },
        { href: "/employee/leave", label: "Đơn nghỉ của tôi", icon: <CalendarClock size={16} strokeWidth={1.75} /> },
        {
          href: "/employee/overtime",
          label: "Đăng ký tăng ca",
          icon: <FileCheck2 size={16} strokeWidth={1.75} />,
          badge: pendingConsents || undefined,
        },
        {
          href: "/employee/swaps",
          label: "Đổi ca / Nhượng ca",
          icon: <RefreshCw size={16} strokeWidth={1.75} />,
        },
        { href: "/employee/payslips", label: "Phiếu lương của tôi", icon: <FileCheck2 size={16} strokeWidth={1.75} /> },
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
        items: g.items.filter(
          (it) =>
            (!it.excludeRoles || !normalizedCoreRole || !it.excludeRoles.includes(normalizedCoreRole)) &&
            canAccessPath(user, it.href) &&
            (!it.permission || it.permission.split("|").some((permission) => hasPermission(user, permission))),
        ),
      }))
      .filter((g) => g.items.length > 0);

  const showAdminNav = hasAnyPermission(user, ["admin.users", "admin.rbac"]);
  const showManagerNav = canEnterManagerWorkspace(user);
  const groups =
    role === "employee"
      ? filterGroups(employeeGroups)
      : filterGroups([...(showAdminNav ? [adminGroup] : []), ...(showManagerNav ? managerGroups : [])]);

  const homeHref = defaultRouteForUser(user);
  const roleLabel = user ? ROLE_LABELS[user.role] : role === "admin" ? "Quản trị viên" : role === "manager" ? "Quản lý bộ phận" : "Nhân viên";
  const notifHref =
    role === "employee"
      ? "/employee/notifications"
      : role === "admin"
        ? "/admin/notifications"
        : "/manager/notifications";

  const isActive = (href: string) => {
    const cleanHref = href.split("?")[0];
    if (cleanHref === "/manager/scheduling" && ["/manager/annual", "/manager/monthly", "/manager/schedule"].includes(pathname)) return true;
    if (cleanHref === "/manager/requests" && pathname === "/manager/leave") return true;
    if (href.includes("?")) return pathname === cleanHref && searchParams.get("tab") === "matrix";
    if (cleanHref === "/admin" && searchParams.get("tab") === "matrix") return false;
    if (cleanHref === "/admin" || cleanHref === "/manager" || cleanHref === "/employee") return pathname === cleanHref;
    return pathname === cleanHref || pathname.startsWith(`${cleanHref}/`);
  };

  const initials = (user?.name ?? "SS")
    .split(" ")
    .slice(-2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();

  const flatNavItems = groups.flatMap((g) => g.items);
  const activeNavItem = flatNavItems.find((it) => isActive(it.href));
  const currentPageLabel = (() => {
    if (pathname.startsWith("/manager/drafts/")) return "Chi tiết phương án lịch";
    if (pathname === "/employee/preferences") return "Nguyện vọng ca";
    if (pathname === "/profile") return "Hồ sơ cá nhân";
    if (pathname === "/privacy") return "Chính sách dữ liệu";
    return activeNavItem?.label ?? roleLabel;
  })();
  const nestedBackHref = pathname.startsWith("/manager/drafts/")
    ? "/manager/drafts"
    : pathname === "/employee/preferences"
      ? "/employee"
      : null;

  const mobileNavItems = flatNavItems.slice(0, 4);

  const commandItems: CommandItem[] = [
    ...groups.flatMap((g) =>
      g.items.map((it) => ({
        id: `nav:${it.href}`,
        label: it.label,
        group: g.label || "Điều hướng",
        icon: it.icon,
        href: it.href,
      })),
    ),
    {
      id: "action:ai",
      label: "Mở Trợ lý AI vận hành",
      group: "Thao tác nhanh",
      hint: "AI Copilot",
      icon: <Sparkles size={16} strokeWidth={1.75} />,
      onSelect: () => setAiOpen(true),
    },
    {
      id: "action:profile",
      label: "Hồ sơ cá nhân & đổi mật khẩu",
      group: "Thao tác nhanh",
      icon: <User size={16} strokeWidth={1.75} />,
      href: "/profile",
    },
    {
      id: "action:sidebar",
      label: collapsed ? "Mở rộng thanh điều hướng" : "Thu gọn thanh điều hướng",
      group: "Thao tác nhanh",
      icon: <PanelLeftClose size={16} strokeWidth={1.75} />,
      onSelect: () => setCollapsed((v) => !v),
    },
    {
      id: "action:logout",
      label: "Đăng xuất khỏi tài khoản",
      group: "Tài khoản",
      icon: <LogOut size={16} strokeWidth={1.75} />,
      onSelect: () => {
        clearShellBadgeCache();
        void logout();
      },
    },
  ];

  return (
    <div className={`app-shell ${collapsed ? "app-shell--collapsed" : ""}`}>
      <a href="#main-content" className="skip-link">
        Chuyển tới nội dung chính
      </a>
      {mobileOpen && (
        <div
          className="scrim open"
          style={{ zIndex: 90 }}
          onClick={() => setMobileOpen(false)}
        />
      )}

      <div className="app-sidebar-wrap">
        <aside className={`app-sidebar ${mobileOpen ? "mobile-open" : ""}`} aria-label="Điều hướng chính">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingBottom: 4, borderBottom: "1px solid var(--hairline)" }}>
            <Link href={homeHref} className="brand-mark">
              <BrandLogo surface="light" size={30} />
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

          <nav className="sidebar-nav">
            {groups.map((g, idx) => (
              <div key={g.label || `group-${idx}`} className="nav-group">
                {g.label && <div className="nav-group__label">{g.label}</div>}
                {g.items.map((it) => (
                  <Link
                    key={it.href}
                    href={it.href}
                    title={it.label}
                    aria-label={it.label}
                    aria-current={isActive(it.href) ? "page" : undefined}
                    className={`nav-item ${isActive(it.href) ? "active" : ""}`}
                    onClick={() => setMobileOpen(false)}
                  >
                    <span className="nav-item__left">
                      {it.icon}
                      <span>{it.label}</span>
                    </span>
                    {it.badge !== undefined && (
                      <>
                        <span className="nav-badge">{it.badge}</span>
                        <span className="nav-item__dot" aria-hidden="true" />
                      </>
                    )}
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
                onClick={() => {
                  clearShellBadgeCache();
                  void logout();
                }}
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
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <button
              type="button"
              className="btn btn--secondary btn--sm mobile-only"
              onClick={() => setMobileOpen(true)}
              aria-label="Mở menu"
            >
              <Menu size={17} />
            </button>
            <button type="button" className="btn btn--ghost btn--sm desktop-only" onClick={() => setCollapsed((value) => !value)} aria-label={collapsed ? "Mở rộng thanh điều hướng" : "Thu gọn thanh điều hướng"} aria-expanded={!collapsed}>
              <Menu size={17} />
            </button>
            {nestedBackHref && (
              <Link
                href={nestedBackHref}
                className="btn btn--ghost btn--sm"
                style={{ padding: "0 8px", minHeight: 32 }}
                aria-label="Quay lại"
                title="Quay lại"
              >
                <ArrowLeft size={16} />
              </Link>
            )}
            <nav className="topbar-status" aria-label="Vị trí hiện tại">
              <span className="status-dot" style={{ background: "var(--ok-bright)" }} />
              <span className="topbar-status__system">{roleLabel}</span>
              <ChevronRight size={13} className="topbar-status__sep" style={{ color: "var(--text-4)", flexShrink: 0 }} />
              <span className="topbar-status__role">{currentPageLabel}</span>
            </nav>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            {DEMO_ACCOUNTS_ENABLED && (
              <div className="demo-switcher" title="Chuyển nhanh tài khoản demo">
                <span className="demo-switcher__tag">Demo</span>
                <select
                  className="demo-switcher__select"
                  aria-label="Chuyển nhanh tài khoản demo"
                  value={DEMO_ACCOUNTS.find((a) => a.email.toLowerCase() === user?.email?.toLowerCase())?.email ?? ""}
                  disabled={Boolean(switchingEmail)}
                  onChange={(e) => {
                    const target = DEMO_ACCOUNTS.find((a) => a.email === e.target.value);
                    if (target) handleQuickSwitch(target);
                  }}
                >
                  <option value="" disabled>
                    Chọn vai trò…
                  </option>
                  {DEMO_ACCOUNTS.map((acc) => (
                    <option key={acc.email} value={acc.email}>
                      {acc.shortLabel} ({acc.code})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <button
              type="button"
              className="cmd-trigger"
              onClick={() => setCmdOpen(true)}
              aria-label="Tìm kiếm và điều hướng nhanh (Ctrl+K)"
              title="Tìm nhanh (Ctrl+K)"
            >
              <Search size={14} strokeWidth={1.85} />
              <span className="cmd-trigger__text">Tìm nhanh</span>
              <kbd className="cmd-kbd">Ctrl K</kbd>
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => setAiOpen(true)}
              aria-label="Mở Trợ lý AI"
            >
              <Sparkles size={15} strokeWidth={1.75} /> <span className="hide-sm">Trợ lý AI</span>
            </button>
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
          </div>
        </header>

        <main id="main-content" className="app-content" key={user?.user_id ?? "anon"} tabIndex={-1}>
          {children}
        </main>
      </div>

      {mobileNavItems.length > 0 && (
        <nav className="mobile-bottom-nav no-print" aria-label="Điều hướng nhanh">
          {mobileNavItems.map((it) => {
            const active = isActive(it.href);
            return (
              <Link
                key={it.href}
                href={it.href}
                className={`mobile-bottom-nav__item ${active ? "active" : ""}`}
                aria-current={active ? "page" : undefined}
              >
                {it.icon}
                <span>{it.label}</span>
                {it.badge !== undefined && it.badge > 0 && (
                  <span className="mobile-bottom-nav__badge tabular">{it.badge > 99 ? "99+" : it.badge}</span>
                )}
              </Link>
            );
          })}
          {flatNavItems.length > 4 && (
            <button
              type="button"
              className={`mobile-bottom-nav__item ${mobileOpen ? "active" : ""}`}
              onClick={() => setMobileOpen(true)}
              aria-label="Mở thêm danh mục"
            >
              <Menu size={17} strokeWidth={1.75} />
              <span>Thêm</span>
            </button>
          )}
        </nav>
      )}

      <AiCopilotDrawer
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        role={user?.role ?? null}
        userKey={user?.user_id ?? user?.email ?? null}
      />
      <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} items={commandItems} />

      <style jsx>{`
        .topbar-status {
          display: flex;
          align-items: center;
          gap: 7px;
          font-size: 13px;
          color: var(--text-2);
          min-width: 0;
          white-space: nowrap;
        }
        .topbar-status__role {
          color: var(--text);
          font-weight: 600;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .demo-switcher {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          min-height: 34px;
          padding: 0 8px 0 10px;
          border-radius: var(--r-pill);
          background: var(--surface);
          border: 1px solid var(--hairline-strong);
        }
        .demo-switcher__tag {
          font-size: 10.5px;
          font-weight: 700;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          color: var(--primary);
          flex-shrink: 0;
        }
        .demo-switcher__select {
          border: none;
          background: transparent;
          color: var(--text);
          font-size: 12.5px;
          font-weight: 600;
          padding: 2px 4px 2px 0;
          outline: none;
          cursor: pointer;
          max-width: 150px;
        }
        @media (max-width: 1200px) {
          .topbar-status__system,
          .topbar-status__sep {
            display: none;
          }
        }
        @media (max-width: 640px) {
          .topbar-status {
            display: none;
          }
          .demo-switcher__select {
            max-width: 120px;
          }
        }
      `}</style>
    </div>
  );
}

export function AppShell(props: React.ComponentProps<typeof AppShellContent>) {
  return <Suspense fallback={<div role="status" style={{ padding: 24 }}>Đang tải giao diện…</div>}><AppShellContent {...props} /></Suspense>;
}

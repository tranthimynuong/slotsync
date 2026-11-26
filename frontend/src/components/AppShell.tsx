"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  AlertTriangle,
  Bell,
  Building2,
  Calendar,
  CalendarCheck,
  CalendarClock,
  ChevronRight,
  Clock,
  FileCheck2,
  FlaskConical,
  GitBranch,
  History,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  RefreshCw,
  Sliders,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { API_MODE, api, demo } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Branch } from "@/lib/mock/seed";
import { DEMO_PASSWORD } from "@/lib/mock/seed";
import { Badge, Drawer } from "./ui";

interface NavItem {
  href: string;
  label: string;
  icon: React.ReactNode;
  badge?: number;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const BRANCH_LABELS: Record<Branch, { title: string; short: string; desc: string }> = {
  1: { title: "Nhánh 1 — Thay trọn ca", short: "Nhánh 1 · Thay trọn ca", desc: "Phạm Quốc Bảo đủ điều kiện nhận trọn ca đêm 19:00–07:00." },
  2: { title: "Nhánh 2 — Chia ca & làm thêm", short: "Nhánh 2 · Chia ca & OT", desc: "Đặng Thu Hà (19:00–01:00) + Lê Văn Hùng (01:00–07:00, làm thêm 6 giờ chờ đồng ý)." },
  3: { title: "Nhánh 3 — Thiếu đoạn 01:00–07:00", short: "Nhánh 3 · Thiếu người", desc: "Lê Văn Hùng đã nghỉ phép, thiếu 1 kỹ thuật viên đoạn 01:00–07:00." },
  4: { title: "Nhánh 4 — Bản nháp cũ (Stale)", short: "Nhánh 4 · Bản nháp cũ", desc: "Bản nháp tạo từ phiên bản 1, lịch hiện hành đã sang phiên bản 2." },
};

const QUICK_ACCOUNTS = [
  { email: "admin@slotsync.vn", label: "Quản trị hệ thống", role: "Admin" },
  { email: "quanly@slotsync.vn", label: "Nguyễn Hải Đăng", role: "Quản lý" },
  { email: "khoa@slotsync.vn", label: "Trần Minh Khoa (NV015)", role: "Người xin nghỉ" },
  { email: "hung@slotsync.vn", label: "Lê Văn Hùng (NV024)", role: "Nhận làm thêm 01:00–07:00" },
  { email: "ha@slotsync.vn", label: "Đặng Thu Hà (NV018)", role: "Nhận đoạn 19:00–01:00" },
];

export function AppShell({
  role,
  children,
}: {
  role: "admin" | "manager" | "employee";
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout, login, toast } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [unread, setUnread] = useState(0);
  const [pendingConsents, setPendingConsents] = useState(0);
  const [demoOpen, setDemoOpen] = useState(false);
  const [branch, setBranch] = useState<Branch>(2);
  const [failNext, setFailNext] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (API_MODE === "mock") {
      setBranch(demo.getBranch());
      setFailNext(demo.isSimulateNextError());
    }
  }, [demoOpen]);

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

  const managerGroups: NavGroup[] = [
    {
      label: "Điều hành ca",
      items: [
        { href: "/manager", label: "Tổng quan", icon: <LayoutDashboard size={16} strokeWidth={1.75} /> },
        { href: "/manager/schedule", label: "Lịch tuần", icon: <Calendar size={16} strokeWidth={1.75} /> },
        { href: "/manager/setup", label: "Ca & định biên", icon: <Sliders size={16} strokeWidth={1.75} /> },
        { href: "/manager/people", label: "Nhân sự & tổ", icon: <Users size={16} strokeWidth={1.75} /> },
        { href: "/manager/leave", label: "Yêu cầu nghỉ", icon: <CalendarClock size={16} strokeWidth={1.75} /> },
        { href: "/manager/drafts", label: "Bản nháp & tối ưu", icon: <Layers size={16} strokeWidth={1.75} /> },
      ],
    },
    {
      label: "Theo dõi & lịch sử",
      items: [
        { href: "/manager/notifications", label: "Thông báo", icon: <Bell size={16} strokeWidth={1.75} />, badge: unread || undefined },
        { href: "/manager/rotation", label: "Chu kỳ xoay ca", icon: <RefreshCw size={16} strokeWidth={1.75} /> },
        { href: "/manager/versions", label: "Phiên bản lịch", icon: <GitBranch size={16} strokeWidth={1.75} /> },
        { href: "/manager/solver-history", label: "Lịch sử tối ưu", icon: <History size={16} strokeWidth={1.75} /> },
      ],
    },
    {
      label: "Chấm công & lương",
      items: [
        { href: "/manager/timesheets", label: "Đối soát chấm công", icon: <Clock size={16} strokeWidth={1.75} /> },
        { href: "/manager/payroll", label: "Tổng hợp lương", icon: <Wallet size={16} strokeWidth={1.75} /> },
      ],
    },
  ];

  const employeeGroups: NavGroup[] = [
    {
      label: "Cổng nhân viên",
      items: [
        { href: "/employee", label: "Lịch của tôi", icon: <Calendar size={16} strokeWidth={1.75} /> },
        { href: "/employee/preferences", label: "Nguyện vọng ca", icon: <CalendarCheck size={16} strokeWidth={1.75} /> },
        { href: "/employee/leave", label: "Đơn nghỉ của tôi", icon: <CalendarClock size={16} strokeWidth={1.75} /> },
        {
          href: "/employee/overtime",
          label: "Xác nhận làm thêm",
          icon: <FileCheck2 size={16} strokeWidth={1.75} />,
          badge: pendingConsents || undefined,
        },
      ],
    },
    {
      label: "Thông tin",
      items: [
        { href: "/employee/notifications", label: "Thông báo", icon: <Bell size={16} strokeWidth={1.75} />, badge: unread || undefined },
      ],
    },
  ];

  const adminGroups: NavGroup[] = [
    {
      label: "Quản trị hệ thống",
      items: [
        { href: "/admin", label: "Người dùng & phân quyền", icon: <Users size={16} strokeWidth={1.75} /> },
      ],
    },
    {
      label: "Điều hành ca",
      items: [
        { href: "/manager", label: "Tổng quan ca", icon: <LayoutDashboard size={16} strokeWidth={1.75} /> },
        { href: "/manager/schedule", label: "Lịch tuần", icon: <Calendar size={16} strokeWidth={1.75} /> },
      ],
    },
  ];

  const groups = role === "admin" ? adminGroups : role === "manager" ? managerGroups : employeeGroups;

  const isActive = (href: string) => {
    if (href === "/admin" || href === "/manager" || href === "/employee") return pathname === href;
    return pathname === href || pathname.startsWith(`${href}/`);
  };

  const initials = (user?.name ?? "SS")
    .split(" ")
    .slice(-2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();

  const handleSwitchBranch = async (b: Branch) => {
    demo.switchBranch(b);
    setBranch(b);
    if (user?.email) {
      try {
        await login(user.email, DEMO_PASSWORD);
      } catch {
        router.replace("/login");
        return;
      }
    }
    setDemoOpen(false);
    toast(`Đã chuyển sang ${BRANCH_LABELS[b].title}`, "success");
    router.refresh();
    window.location.reload();
  };

  const handleSwitchAccount = async (email: string) => {
    try {
      const me = await login(email, DEMO_PASSWORD);
      setDemoOpen(false);
      toast(`Đang xem với tài khoản ${me.name}`, "info");
      router.push(me.role === "admin" ? "/admin" : me.role === "manager" ? "/manager" : "/employee");
    } catch (e: unknown) {
      toast((e as Error).message, "error");
    }
  };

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
            <Link href={role === "manager" ? "/manager" : "/employee"} className="brand-mark">
              <span className="brand-logo">SS</span>
              <div>
                <div className="brand-name">SlotSync</div>
                <div className="brand-sub">{role === "manager" ? "Điều hành ca" : "Cổng nhân viên"}</div>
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

          <nav style={{ display: "flex", flexDirection: "column", gap: 14 }}>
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
            {API_MODE === "mock" && (
              <div className="sidebar-callout">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                    <span
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 7,
                        background: "var(--ink)",
                        color: "var(--lime)",
                        display: "grid",
                        placeItems: "center",
                      }}
                    >
                      <FlaskConical size={13} strokeWidth={2} />
                    </span>
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 700, lineHeight: 1.15 }}>Kịch bản demo</div>
                      <div style={{ fontSize: 11, opacity: 0.72 }}>{BRANCH_LABELS[branch].short}</div>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="sidebar-callout__btn"
                  onClick={() => setDemoOpen(true)}
                >
                  <span>Đổi nhánh / tài khoản</span>
                  <ChevronRight size={13} />
                </button>
              </div>
            )}

            <div className="user-chip">
              <span className="user-avatar">{initials}</span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {user?.name}
                </div>
                <div style={{ fontSize: 11.5, color: "var(--text-3)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {user?.email}
                </div>
              </div>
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
                {role === "manager" ? "Quản lý điều hành" : "Nhân viên"}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {API_MODE === "mock" && (
              <button
                type="button"
                className="btn btn--secondary btn--sm hide-sm"
                onClick={() => setDemoOpen(true)}
                title="Đổi nhanh nhánh kịch bản, tài khoản hoặc mô phỏng lỗi"
              >
                <FlaskConical size={14} strokeWidth={1.75} />
                <span>Nhánh {branch}</span>
              </button>
            )}
            <Link
              href={role === "manager" ? "/manager/notifications" : "/employee/notifications"}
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
                    background: "var(--lime)",
                    color: "var(--ink)",
                    padding: "0 5px",
                    borderRadius: 999,
                  }}
                >
                  {unread}
                </span>
              )}
            </Link>
            {role === "manager" && (
              <Link href="/manager/drafts" className="btn btn--primary btn--sm hide-sm">
                Bản nháp & tối ưu <ChevronRight size={14} />
              </Link>
            )}
          </div>
        </header>

        <main className="app-content">{children}</main>
      </div>

      <Drawer
        open={demoOpen}
        onClose={() => setDemoOpen(false)}
        title="Bảng điều khiển kịch bản demo"
        subtitle="Chuyển nhanh 4 nhánh tình huống ca bảo trì đêm thứ Tư, đổi vai trò hoặc kiểm thử trạng thái lỗi."
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-2)" }}>
            4 nhánh tình huống mẫu
          </div>
          <div className="panel" style={{ boxShadow: "none" }}>
            {([1, 2, 3, 4] as Branch[]).map((b) => (
              <div
                key={b}
                className="panel-row panel-row--interactive"
                onClick={() => handleSwitchBranch(b)}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, display: "flex", alignItems: "center", gap: 8 }}>
                    {BRANCH_LABELS[b].title}
                    {branch === b && <Badge tone="accent">Đang dùng</Badge>}
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 2 }}>{BRANCH_LABELS[b].desc}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-2)" }}>
            Chuyển nhanh tài khoản (giữ nguyên dữ liệu hiện tại)
          </div>
          <div className="panel" style={{ boxShadow: "none" }}>
            {QUICK_ACCOUNTS.map((acc) => (
              <div
                key={acc.email}
                className="panel-row panel-row--interactive"
                onClick={() => handleSwitchAccount(acc.email)}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>{acc.label}</div>
                  <div style={{ fontSize: 12, color: "var(--text-3)" }}>
                    {acc.email} · {acc.role}
                  </div>
                </div>
                {user?.email === acc.email && <Badge tone="ok">Hiện tại</Badge>}
              </div>
            ))}
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-2)" }}>
            Kiểm thử trạng thái biên
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button
              type="button"
              className={`btn btn--sm ${failNext ? "btn--danger" : "btn--secondary"}`}
              onClick={() => {
                const next = !failNext;
                demo.setSimulateNextError(next);
                setFailNext(next);
                toast(next ? "Yêu cầu API kế tiếp sẽ trả lỗi 503 để kiểm thử." : "Đã tắt mô phỏng lỗi.", "warning");
              }}
            >
              <AlertTriangle size={14} />
              {failNext ? "Đang bật: Lỗi ở request kế tiếp" : "Mô phỏng lỗi tải / lưu kế tiếp"}
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => {
                demo.expireSessions();
                setDemoOpen(false);
                toast("Đã làm hết hạn phiên. Thực hiện thao tác bất kỳ để thấy chuyển về Đăng nhập.", "warning");
              }}
            >
              Làm hết hạn phiên đăng nhập
            </button>
          </div>
        </div>
      </Drawer>
    </div>
  );
}

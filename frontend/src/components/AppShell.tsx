"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell,
  Calendar,
  CalendarCheck,
  CalendarClock,
  Clock,
  FileCheck2,
  GitBranch,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  RefreshCw,
  Sliders,
  Sparkles,
  Users,
  Wallet,
  X,
  FlaskConical,
  AlertTriangle,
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

const BRANCH_LABELS: Record<Branch, { title: string; desc: string }> = {
  1: { title: "Nhánh 1 — Thay trọn ca", desc: "Phạm Quốc Bảo đủ điều kiện nhận trọn ca đêm 19:00–07:00." },
  2: { title: "Nhánh 2 — Chia ca & làm thêm", desc: "Đặng Thu Hà (19:00–01:00) + Lê Văn Hùng (01:00–07:00, làm thêm 6 giờ chờ đồng ý)." },
  3: { title: "Nhánh 3 — Thiếu đoạn 01:00–07:00", desc: "Lê Văn Hùng đã nghỉ phép → thiếu 1 kỹ thuật viên đoạn 01:00–07:00." },
  4: { title: "Nhánh 4 — Bản nháp cũ (Stale)", desc: "Bản nháp tạo từ phiên bản 1, lịch hiện hành đã sang phiên bản 2." },
};

const QUICK_ACCOUNTS = [
  { email: "quanly@slotsync.vn", label: "Nguyễn Hải Đăng", role: "Quản lý" },
  { email: "khoa@slotsync.vn", label: "Trần Minh Khoa (NV015)", role: "Người xin nghỉ" },
  { email: "hung@slotsync.vn", label: "Lê Văn Hùng (NV024)", role: "Nhận làm thêm 01:00–07:00" },
  { email: "ha@slotsync.vn", label: "Đặng Thu Hà (NV018)", role: "Nhận đoạn 19:00–01:00" },
  { email: "bao@slotsync.vn", label: "Phạm Quốc Bảo (NV017)", role: "Thay trọn ca (Nhánh 1)" },
];

export function AppShell({
  role,
  children,
}: {
  role: "manager" | "employee";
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
      label: "Điều hành ca (MVP)",
      items: [
        { href: "/manager", label: "Tổng quan", icon: <LayoutDashboard size={17} /> },
        { href: "/manager/schedule", label: "Lịch tuần", icon: <Calendar size={17} /> },
        { href: "/manager/setup", label: "Ca & định biên", icon: <Sliders size={17} /> },
        { href: "/manager/people", label: "Nhân viên, tổ & vị trí", icon: <Users size={17} /> },
        { href: "/manager/leave", label: "Yêu cầu nghỉ", icon: <CalendarClock size={17} /> },
        { href: "/manager/drafts", label: "Lập & tái lập lịch", icon: <Sparkles size={17} /> },
      ],
    },
    {
      label: "Bổ sung sau luồng chính",
      items: [
        { href: "/manager/notifications", label: "Thông báo", icon: <Bell size={17} />, badge: unread || undefined },
        { href: "/manager/rotation", label: "Xem trước chu kỳ", icon: <RefreshCw size={17} /> },
        { href: "/manager/versions", label: "Lịch sử phiên bản", icon: <GitBranch size={17} /> },
        { href: "/manager/solver-history", label: "Lịch sử tối ưu", icon: <History size={17} /> },
      ],
    },
    {
      label: "Giai đoạn sau",
      items: [
        { href: "/manager/timesheets", label: "Đối soát chấm công", icon: <Clock size={17} /> },
        { href: "/manager/payroll", label: "Tổng hợp lương theo kỳ", icon: <Wallet size={17} /> },
      ],
    },
  ];

  const employeeGroups: NavGroup[] = [
    {
      label: "Cổng nhân viên (MVP)",
      items: [
        { href: "/employee", label: "Lịch của tôi", icon: <Calendar size={17} /> },
        { href: "/employee/preferences", label: "Nguyện vọng ca", icon: <CalendarCheck size={17} /> },
        { href: "/employee/leave", label: "Yêu cầu nghỉ của tôi", icon: <CalendarClock size={17} /> },
        {
          href: "/employee/overtime",
          label: "Xác nhận làm thêm",
          icon: <FileCheck2 size={17} />,
          badge: pendingConsents || undefined,
        },
      ],
    },
    {
      label: "Bổ sung sau luồng chính",
      items: [
        { href: "/employee/notifications", label: "Thông báo", icon: <Bell size={17} />, badge: unread || undefined },
      ],
    },
  ];

  const groups = role === "manager" ? managerGroups : employeeGroups;

  const isActive = (href: string) => {
    if (href === "/manager" || href === "/employee") return pathname === href;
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
    // Đăng nhập lại cùng tài khoản trên DB mới để không bị 401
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
      router.push(me.role === "manager" ? "/manager" : "/employee");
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

      <aside className={`app-sidebar ${mobileOpen ? "mobile-open" : ""}`} aria-label="Điều hướng chính">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <Link href={role === "manager" ? "/manager" : "/employee"} className="brand-mark">
            <span className="brand-logo">SS</span>
            <div>
              <div className="brand-name">SlotSync</div>
              <div className="brand-sub">{role === "manager" ? "Khu vực Quản lý" : "Cổng Nhân viên"}</div>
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

        <nav style={{ display: "flex", flexDirection: "column", gap: 16 }}>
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
            <span className="user-avatar">{initials}</span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {user?.name}
              </div>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {user?.email}
              </div>
            </div>
          </div>
          <button type="button" className="btn btn--ghost btn--sm" style={{ justifyContent: "flex-start" }} onClick={logout}>
            <LogOut size={15} /> Đăng xuất
          </button>
        </div>
      </aside>

      <div className="app-main">
        <header className={`app-topbar glass-nav ${scrolled ? "scrolled" : ""}`}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button
              type="button"
              className="btn btn--ghost btn--sm mobile-only"
              onClick={() => setMobileOpen(true)}
              aria-label="Mở menu"
            >
              <Menu size={18} />
            </button>
            <span style={{ fontSize: 13, color: "var(--text-2)" }}>
              Bộ phận Sản xuất 24/7 · <strong style={{ color: "var(--text)", fontWeight: 600 }}>Giờ Việt Nam (UTC+7)</strong>
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {API_MODE === "mock" && (
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => setDemoOpen(true)}
                title="Đổi nhanh nhánh kịch bản, tài khoản hoặc mô phỏng lỗi"
              >
                <FlaskConical size={14} />
                <span>Kịch bản: Nhánh {branch}</span>
              </button>
            )}
            <Link
              href={role === "manager" ? "/manager/notifications" : "/employee/notifications"}
              className="btn btn--ghost btn--sm"
              aria-label="Thông báo"
              style={{ position: "relative", padding: "0 10px" }}
            >
              <Bell size={17} />
              {unread > 0 && (
                <span
                  style={{
                    position: "absolute",
                    top: 5,
                    right: 6,
                    width: 7,
                    height: 7,
                    borderRadius: "50%",
                    background: "var(--heat)",
                  }}
                />
              )}
            </Link>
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
          <div style={{ fontSize: 12, fontWeight: 650, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            4 nhánh tình huống mẫu
          </div>
          <div className="panel" style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}>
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
          <div style={{ fontSize: 12, fontWeight: 650, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Chuyển nhanh tài khoản (giữ nguyên dữ liệu hiện tại)
          </div>
          <div className="panel" style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}>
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
          <div style={{ fontSize: 12, fontWeight: 650, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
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

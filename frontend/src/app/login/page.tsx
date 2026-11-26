"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowRight, Check, Lock, Mail, Moon, Sun } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { ApiError, API_MODE } from "@/lib/api";
import { DEMO_PASSWORD } from "@/lib/mock/seed";
import { Badge } from "@/components/ui";

const DEMO_USERS = [
  { email: "admin@slotsync.vn", name: "Quản trị hệ thống", role: "Admin" },
  { email: "quanly@slotsync.vn", name: "Nguyễn Hải Đăng", role: "Quản lý ca" },
  { email: "totruong@slotsync.vn", name: "Tổ trưởng sản xuất", role: "Tổ trưởng" },
  { email: "hr@slotsync.vn", name: "Bộ phận Nhân sự", role: "HR" },
  { email: "khoa@slotsync.vn", name: "Trần Minh Khoa (NV015)", role: "Nhân viên" },
];

export default function LoginPage() {
  const router = useRouter();
  const { user, loading, expiredMessage, clearExpired, login } = useAuth();
  const [email, setEmail] = useState("quanly@slotsync.vn");
  const [password, setPassword] = useState(DEMO_PASSWORD);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && user) {
      const dest =
        user.role === "admin"
          ? "/admin"
          : user.role === "hr"
            ? "/manager/people"
            : user.role === "manager" || user.role === "team_lead"
              ? "/manager"
              : "/employee";
      router.replace(dest);
    }
  }, [user, loading, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    clearExpired();
    setSubmitting(true);
    try {
      const me = await login(email, password);
      const dest =
        me.role === "admin"
          ? "/admin"
          : me.role === "hr"
            ? "/manager/people"
            : me.role === "manager" || me.role === "team_lead"
              ? "/manager"
              : "/employee";
      router.replace(dest);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Không thể đăng nhập. Thử lại sau.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        padding: "28px 18px",
        background: "var(--bg)",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 980,
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
          gap: 16,
          alignItems: "stretch",
        }}
      >
        {/* Left: Editorial Ink Showcase Card (Zero gradients, zero orbs) */}
        <section
          className="hatch-bg--dark"
          style={{
            borderRadius: "var(--r-hero)",
            padding: "clamp(26px, 3.6vw, 36px)",
            backgroundColor: "var(--ink)",
            color: "#ffffff",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 28,
            border: "1px solid rgba(255,255,255,0.08)",
          }}
        >
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 10,
                    background: "var(--lime)",
                    color: "var(--ink)",
                    display: "grid",
                    placeItems: "center",
                    fontWeight: 700,
                    fontSize: 13,
                    letterSpacing: "-0.03em",
                  }}
                >
                  SS
                </span>
                <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.02em" }}>SlotSync</span>
              </div>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  padding: "4px 10px",
                  borderRadius: 999,
                  background: "rgba(255,255,255,0.08)",
                  color: "rgba(255,255,255,0.78)",
                }}
              >
                Sản xuất 24/7
              </span>
            </div>

            <h1
              style={{
                marginTop: 28,
                fontSize: "clamp(26px, 3.2vw, 34px)",
                fontWeight: 600,
                letterSpacing: "-0.03em",
                lineHeight: 1.15,
              }}
            >
              Lập lịch và tái lập lịch ca sản xuất chính xác
            </h1>
            <p style={{ marginTop: 12, fontSize: 14, color: "rgba(255,255,255,0.68)", lineHeight: 1.6 }}>
              Phân công theo kỹ năng, chu kỳ xoay 3 tuần ngày / 3 tuần đêm, chia ca tại điểm giữa và xác nhận làm thêm trước khi công bố.
            </p>
          </div>

          {/* Real Product Preview Card inside dark shell */}
          <div
            style={{
              background: "#1f1f1d",
              border: "1px solid rgba(255,255,255,0.1)",
              borderRadius: 18,
              padding: 16,
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 500, color: "rgba(255,255,255,0.65)" }}>
                Ca bảo trì đêm Thứ Tư
              </span>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  padding: "3px 9px",
                  borderRadius: 999,
                  background: "var(--lime)",
                  color: "var(--ink)",
                }}
              >
                Chia ca 01:00
              </span>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <div style={{ background: "rgba(255,255,255,0.05)", borderRadius: 12, padding: "10px 12px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "rgba(255,255,255,0.6)" }}>
                  <Sun size={12} /> Ca ngày
                </div>
                <div className="mono" style={{ fontSize: 13.5, fontWeight: 600, marginTop: 4 }}>
                  07:00 – 19:00
                </div>
              </div>
              <div style={{ background: "rgba(255,255,255,0.05)", borderRadius: 12, padding: "10px 12px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "rgba(255,255,255,0.6)" }}>
                  <Moon size={12} /> Ca đêm
                </div>
                <div className="mono" style={{ fontSize: 13.5, fontWeight: 600, marginTop: 4 }}>
                  19:00 – 07:00
                </div>
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12, color: "rgba(255,255,255,0.72)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                <Check size={13} style={{ color: "var(--lime)" }} />
                <span>Kiểm tra ràng buộc nghỉ 12 giờ & chứng chỉ bắt buộc</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                <Check size={13} style={{ color: "var(--lime)" }} />
                <span>
                  Chế độ: <strong style={{ color: "#fff" }}>{API_MODE === "mock" ? "Dữ liệu mẫu tương tác" : "Kết nối FastAPI"}</strong>
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Right: Clean White Login Card */}
        <section className="panel" style={{ padding: "clamp(26px, 3.5vw, 36px)", display: "flex", flexDirection: "column", gap: 20 }}>
          <div>
            <h2 style={{ fontSize: 22, fontWeight: 600, letterSpacing: "-0.025em" }}>Đăng nhập</h2>
            <p style={{ fontSize: 13.5, color: "var(--text-2)", marginTop: 4 }}>
              Hệ thống tự động điều hướng đến khu vực Quản lý hoặc Cổng Nhân viên theo vai trò.
            </p>
          </div>

          {expiredMessage && (
            <div className="banner banner--warn" role="alert">
              <div style={{ display: "flex", gap: 9 }}>
                <AlertCircle size={17} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>{expiredMessage}</span>
              </div>
            </div>
          )}

          {error && (
            <div className="banner banner--danger" role="alert">
              <div style={{ display: "flex", gap: 9 }}>
                <AlertCircle size={17} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>{error}</span>
              </div>
            </div>
          )}

          <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <label className="field">
              <span className="field__label">Email</span>
              <div style={{ position: "relative" }}>
                <Mail size={15} style={{ position: "absolute", left: 13, top: "50%", transform: "translateY(-50%)", color: "var(--text-3)" }} />
                <input
                  type="email"
                  className="input"
                  style={{ paddingLeft: 38 }}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="email@slotsync.vn"
                  autoComplete="username"
                  required
                />
              </div>
            </label>

            <label className="field">
              <span className="field__label">Mật khẩu</span>
              <div style={{ position: "relative" }}>
                <Lock size={15} style={{ position: "absolute", left: 13, top: "50%", transform: "translateY(-50%)", color: "var(--text-3)" }} />
                <input
                  type="password"
                  className="input"
                  style={{ paddingLeft: 38 }}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="current-password"
                  required
                />
              </div>
            </label>

            <button type="submit" className="btn btn--primary" style={{ marginTop: 4, width: "100%", minHeight: 42 }} disabled={submitting}>
              {submitting ? "Đang xác thực..." : "Đăng nhập"}
              <ArrowRight size={15} />
            </button>
          </form>

          <div style={{ borderTop: "1px solid var(--hairline)", paddingTop: 16, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text-2)" }}>
              Tài khoản demo nhanh · mật khẩu <span className="mono" style={{ color: "var(--text)", fontWeight: 600 }}>{DEMO_PASSWORD}</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {DEMO_USERS.map((u) => {
                const selected = email === u.email;
                return (
                  <button
                    key={u.email}
                    type="button"
                    className="btn btn--secondary btn--sm"
                    style={{
                      justifyContent: "space-between",
                      borderRadius: "var(--r-thumb)",
                      minHeight: 38,
                      borderColor: selected ? "var(--ink)" : undefined,
                      background: selected ? "var(--surface-muted)" : undefined,
                    }}
                    onClick={() => {
                      setEmail(u.email);
                      setPassword(DEMO_PASSWORD);
                      setError(null);
                    }}
                  >
                    <span style={{ fontWeight: 600 }}>{u.name}</span>
                    <Badge tone={u.email.startsWith("quanly") ? "accent" : "neutral"}>{u.role}</Badge>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

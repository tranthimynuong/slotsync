"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowRight, Lock, Mail } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { ApiError, API_MODE } from "@/lib/api";
import { DEMO_PASSWORD } from "@/lib/mock/seed";
import { Badge } from "@/components/ui";

const DEMO_USERS = [
  { email: "quanly@slotsync.vn", name: "Nguyễn Hải Đăng", role: "Quản lý ca" },
  { email: "khoa@slotsync.vn", name: "Trần Minh Khoa (NV015)", role: "Kỹ thuật viên · Xin nghỉ" },
  { email: "hung@slotsync.vn", name: "Lê Văn Hùng (NV024)", role: "Kỹ thuật viên · Làm thêm" },
  { email: "ha@slotsync.vn", name: "Đặng Thu Hà (NV018)", role: "Kỹ thuật viên · Chia ca" },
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
      router.replace(user.role === "manager" ? "/manager" : "/employee");
    }
  }, [user, loading, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    clearExpired();
    setSubmitting(true);
    try {
      const me = await login(email, password);
      router.replace(me.role === "manager" ? "/manager" : "/employee");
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
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 920,
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(310px, 1fr))",
          gap: 20,
          alignItems: "stretch",
        }}
      >
        {/* Z-Pattern Top-Left: Brand & System Value */}
        <section
          style={{
            position: "relative",
            overflow: "hidden",
            borderRadius: "var(--r-hero)",
            padding: "clamp(28px, 4vw, 40px)",
            background: "var(--grad-cta)",
            boxShadow: "var(--sh-cta)",
            color: "#fff",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 24,
          }}
        >
          <div
            style={{
              position: "absolute",
              width: 240,
              height: 240,
              borderRadius: "50%",
              background: "rgba(255,255,255,0.18)",
              filter: "blur(46px)",
              top: -70,
              right: -40,
            }}
          />
          <div
            style={{
              position: "absolute",
              width: 200,
              height: 200,
              borderRadius: "50%",
              background: "rgba(120,80,255,0.45)",
              filter: "blur(50px)",
              bottom: -80,
              left: "10%",
            }}
          />

          <div style={{ position: "relative" }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }} className="glass-chip" >
              <span style={{ padding: "5px 12px", fontSize: 12, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 7 }}>
                <span className="live-dot" />
                SlotSync · 24/7 Production
              </span>
            </div>
            <h1
              style={{
                marginTop: 22,
                fontSize: "clamp(28px, 3.6vw, 38px)",
                fontWeight: 700,
                letterSpacing: "-0.03em",
                lineHeight: 1.1,
              }}
            >
              Lập lịch và tái lập lịch ca chính xác.
            </h1>
            <p style={{ marginTop: 14, fontSize: 15, color: "rgba(255,255,255,0.86)", lineHeight: 1.6 }}>
              Phân công theo kỹ năng, chu kỳ 3 tuần ngày / 3 tuần đêm, chia ca tại điểm giữa và xác nhận làm thêm trước khi công bố.
            </p>
          </div>

          <div style={{ position: "relative", display: "flex", flexDirection: "column", gap: 8, fontSize: 13, color: "rgba(255,255,255,0.85)" }}>
            <div>• Ca ngày 07:00–19:00 · Ca đêm 19:00–07:00 hôm sau</div>
            <div>• Mọi ràng buộc và quyết định công bố do backend kiểm tra</div>
            <div>• Chế độ hiện tại: <strong>{API_MODE === "mock" ? "Dữ liệu mẫu tương tác (Mock API)" : "Kết nối FastAPI"}</strong></div>
          </div>
        </section>

        {/* Z-Pattern Right: Login Surface */}
        <section className="panel" style={{ padding: "clamp(26px, 3.5vw, 36px)", display: "flex", flexDirection: "column", gap: 20 }}>
          <div>
            <h2 style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-0.02em" }}>Đăng nhập</h2>
            <p style={{ fontSize: 13.5, color: "var(--text-2)", marginTop: 4 }}>
              Hệ thống tự động đưa bạn đến khu vực Quản lý hoặc Cổng Nhân viên đúng vai trò.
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

            <button type="submit" className="btn btn--primary" style={{ marginTop: 4, width: "100%" }} disabled={submitting}>
              {submitting ? "Đang xác thực..." : "Đăng nhập"}
              <ArrowRight size={16} />
            </button>
          </form>

          {API_MODE === "mock" && (
            <div style={{ borderTop: "1px solid var(--hairline)", paddingTop: 16, display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-3)" }}>
                Tài khoản demo nhanh (mật khẩu: <span className="mono">{DEMO_PASSWORD}</span>)
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {DEMO_USERS.map((u) => (
                  <button
                    key={u.email}
                    type="button"
                    className="btn btn--secondary btn--sm"
                    style={{ justifyContent: "space-between", borderRadius: "var(--r-thumb)", minHeight: 38 }}
                    onClick={() => {
                      setEmail(u.email);
                      setPassword(DEMO_PASSWORD);
                      setError(null);
                    }}
                  >
                    <span style={{ fontWeight: 600 }}>{u.name}</span>
                    <Badge tone={u.email.startsWith("quanly") ? "accent" : "neutral"}>{u.role}</Badge>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, KeyRound, ShieldCheck, User as UserIcon } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { defaultRouteForUser, ROLE_BADGE_TONE, ROLE_LABELS } from "@/lib/rbac";
import { AppShell } from "@/components/AppShell";
import { Badge, LoadingPanel } from "@/components/ui";

export default function ProfilePage() {
  const router = useRouter();
  const { user, loading, logout, toast } = useAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && !user) {
      router.replace("/login");
    }
  }, [loading, user, router]);

  if (loading || !user) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
        <div style={{ width: "min(560px, 100%)" }}>
          <LoadingPanel rows={4} />
        </div>
      </div>
    );
  }

  const shellRole = user.role === "admin" ? "admin" : user.role === "employee" ? "employee" : "manager";

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError("Mật khẩu mới phải có tối thiểu 8 ký tự.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Mật khẩu xác nhận không khớp.");
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      toast("Đổi mật khẩu thành công. Hệ thống sẽ đăng xuất để bạn đăng nhập lại bằng mật khẩu mới.", "success");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      await logout();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppShell role={shellRole}>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Tài khoản &amp; Bảo mật · FR21</div>
          <h1 className="page-title">Hồ sơ cá nhân</h1>
          <p className="page-sub">
            Xem thông tin tài khoản, vai trò phân quyền và thay đổi mật khẩu đăng nhập.
          </p>
        </div>
        <div className="page-actions">
          <Link href={defaultRouteForUser(user)} className="btn btn--secondary">
            <ArrowLeft size={14} /> Quay lại trang làm việc
          </Link>
        </div>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <UserIcon size={16} /> Thông tin tài khoản
          </h2>
          <Badge tone={ROLE_BADGE_TONE[user.role]}>{ROLE_LABELS[user.role]}</Badge>
        </div>
        <div className="panel-body" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
          <div>
            <div style={{ fontSize: 12, color: "var(--text-3)" }}>Họ tên / Hiển thị</div>
            <div style={{ fontWeight: 600, fontSize: 14.5, marginTop: 2 }}>{user.name}</div>
          </div>
          <div>
            <div style={{ fontSize: 12, color: "var(--text-3)" }}>Email đăng nhập</div>
            <div className="mono" style={{ fontWeight: 600, fontSize: 13.5, marginTop: 2 }}>{user.email}</div>
          </div>
          <div>
            <div style={{ fontSize: 12, color: "var(--text-3)" }}>Mã người dùng</div>
            <div className="mono" style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 2 }}>{user.user_id}</div>
          </div>
          <div>
            <div style={{ fontSize: 12, color: "var(--text-3)" }}>Hồ sơ nhân viên liên kết</div>
            <div className="mono" style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 2 }}>
              {user.employee_id ?? "Tài khoản điều hành / quản trị"}
            </div>
          </div>
        </div>
        <div
          style={{
            padding: "10px 18px",
            borderTop: "1px solid var(--hairline)",
            background: "var(--surface-muted)",
            fontSize: 12,
            color: "var(--text-2)",
            display: "flex",
            alignItems: "center",
            gap: 8,
          }}
        >
          <ShieldCheck size={14} />
          Theo quy định FR21, thông tin tổ làm việc, kỹ năng và chứng nhận chỉ do bộ phận HR cập nhật.
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <KeyRound size={16} /> Đổi mật khẩu
            </h2>
            <p className="panel-sub">
              Sau khi đổi mật khẩu, toàn bộ phiên đăng nhập cũ sẽ tự động thu hồi để bảo vệ tài khoản.
            </p>
          </div>
        </div>
        <form onSubmit={handleChangePassword} className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 460 }}>
          {error && <div className="banner banner--danger" role="alert">{error}</div>}
          <label className="field">
            <span className="field__label">Mật khẩu hiện tại</span>
            <input
              type="password"
              className="input"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Mật khẩu mới (tối thiểu 8 ký tự)</span>
            <input
              type="password"
              className="input"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              minLength={8}
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Xác nhận mật khẩu mới</span>
            <input
              type="password"
              className="input"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              minLength={8}
              required
            />
          </label>
          <div>
            <button type="submit" className="btn btn--primary" disabled={submitting}>
              <KeyRound size={14} /> {submitting ? "Đang cập nhật…" : "Cập nhật mật khẩu"}
            </button>
          </div>
        </form>
      </section>
    </AppShell>
  );
}

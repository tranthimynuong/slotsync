"use client";

import React, { useCallback, useEffect, useState } from "react";
import { KeyRound, Plus, Search, Shield, UserCheck, UserX } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { AdminSummary, AdminUser, Role } from "@/lib/types";
import { fmtDateTime } from "@/lib/time";
import { Badge, ErrorPanel, LoadingPanel } from "@/components/ui";

const ROLE_LABELS: Record<Role, string> = {
  admin: "Admin",
  manager: "Quản lý ca",
  team_lead: "Tổ trưởng",
  hr: "Nhân sự (HR)",
  employee: "Nhân viên",
};

export default function AdminUsersPage() {
  const { user: currentUser, toast } = useAuth();
  const [summary, setSummary] = useState<AdminSummary | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [q, setQ] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("");
  const [showCreate, setShowCreate] = useState(false);

  // Create form state
  const [newEmail, setNewEmail] = useState("");
  const [newPassword, setNewPassword] = useState("slotsync");
  const [newRole, setNewRole] = useState<Role>("employee");
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sum, list] = await Promise.all([
        api.adminSummary(),
        api.adminUsers({ q: q.trim() || undefined, role: roleFilter || undefined }),
      ]);
      setSummary(sum);
      setUsers(list.items);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [q, roleFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api.createAdminUser({ email: newEmail.trim(), password: newPassword, role: newRole });
      toast(`Đã tạo tài khoản ${newEmail.trim()}`, "success");
      setNewEmail("");
      setNewPassword("slotsync");
      setNewRole("employee");
      setShowCreate(false);
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Không thể tạo người dùng.", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRoleChange = async (u: AdminUser, role: Role) => {
    try {
      await api.updateAdminUser(u.id, { role });
      toast(`Đã đổi vai trò ${u.email} sang ${ROLE_LABELS[role]}`, "success");
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Không thể đổi vai trò.", "error");
    }
  };

  const handleToggleActive = async (u: AdminUser) => {
    try {
      await api.updateAdminUser(u.id, { is_active: !u.is_active });
      toast(u.is_active ? `Đã khóa tài khoản ${u.email}` : `Đã mở khóa ${u.email}`, "info");
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Không thể cập nhật trạng thái.", "error");
    }
  };

  const handleResetPassword = async (u: AdminUser) => {
    try {
      await api.updateAdminUser(u.id, { password: "slotsync" });
      toast(`Đã đặt lại mật khẩu ${u.email} về "slotsync"`, "success");
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Không thể đặt lại mật khẩu.", "error");
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Quản trị hệ thống</div>
          <h1 className="page-title">Quản lý người dùng & phân quyền</h1>
          <p className="page-sub">
            Tạo tài khoản mới, phân vai trò (Admin / Quản lý / Nhân viên), khóa hoặc đặt lại mật khẩu.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn--primary" onClick={() => setShowCreate((v) => !v)}>
            <Plus size={15} /> {showCreate ? "Đóng form" : "Tạo tài khoản"}
          </button>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {summary && (
        <section className="kpi-grid" aria-label="Thống kê tài khoản">
          <div className="kpi-card kpi-card--highlight">
            <div className="kpi-label">
              <span>Tổng tài khoản</span>
              <Shield size={14} />
            </div>
            <div className="kpi-bottom">
              <span className="kpi-value">{summary.total_users}</span>
              <span className="kpi-meta">{summary.active_users} đang hoạt động</span>
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span>Admin</span>
              <Badge tone="accent">Quản trị</Badge>
            </div>
            <div className="kpi-bottom">
              <span className="kpi-value">{summary.admins}</span>
              <span className="kpi-meta">Toàn quyền người dùng</span>
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span>Quản lý ca</span>
              <Badge tone="ok">Manager</Badge>
            </div>
            <div className="kpi-bottom">
              <span className="kpi-value">{summary.managers}</span>
              <span className="kpi-meta">Lập lịch & duyệt nghỉ</span>
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span>Nhân viên</span>
              <Badge tone="neutral">{summary.inactive_users} đã khóa</Badge>
            </div>
            <div className="kpi-bottom">
              <span className="kpi-value">{summary.employees}</span>
              <span className="kpi-meta">Cổng tự phục vụ</span>
            </div>
          </div>
        </section>
      )}

      {showCreate && (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Tạo tài khoản mới</h2>
              <p className="panel-sub">Mật khẩu tối thiểu 6 ký tự, băm Argon2 trước khi lưu.</p>
            </div>
          </div>
          <form onSubmit={handleCreate} className="panel-body" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12, alignItems: "end" }}>
            <label className="field">
              <span className="field__label">Email</span>
              <input type="email" className="input" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="user@slotsync.vn" required />
            </label>
            <label className="field">
              <span className="field__label">Mật khẩu</span>
              <input type="text" className="input" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} minLength={6} required />
            </label>
            <label className="field">
              <span className="field__label">Vai trò</span>
              <select className="input" value={newRole} onChange={(e) => setNewRole(e.target.value as Role)}>
                <option value="employee">Nhân viên (Employee)</option>
                <option value="team_lead">Tổ trưởng (Team Lead)</option>
                <option value="hr">Nhân sự (HR)</option>
                <option value="manager">Quản lý ca (Manager)</option>
                <option value="admin">Quản trị viên (Admin)</option>
              </select>
            </label>
            <button type="submit" className="btn btn--primary" disabled={submitting}>
              {submitting ? "Đang tạo..." : "Lưu tài khoản"}
            </button>
          </form>
        </section>
      )}

      <section className="panel">
        <div className="panel-head" style={{ flexWrap: "wrap", gap: 12 }}>
          <div>
            <h2 className="panel-title">Danh sách tài khoản ({users.length})</h2>
            <p className="panel-sub">Đổi vai trò, khóa/mở khóa hoặc đặt lại mật khẩu trực tiếp.</p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <div style={{ position: "relative" }}>
              <Search size={14} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--text-3)" }} />
              <input
                type="search"
                className="input"
                style={{ paddingLeft: 32, minWidth: 220 }}
                placeholder="Tìm email, mã NV, tên..."
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            <select className="input" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
              <option value="">Tất cả vai trò</option>
              <option value="admin">Admin</option>
              <option value="manager">Quản lý ca</option>
              <option value="team_lead">Tổ trưởng</option>
              <option value="hr">Nhân sự (HR)</option>
              <option value="employee">Nhân viên</option>
            </select>
          </div>
        </div>

        {loading ? (
          <LoadingPanel rows={5} />
        ) : users.length === 0 ? (
          <div className="panel-body" style={{ textAlign: "center", color: "var(--text-2)" }}>
            Không tìm thấy tài khoản phù hợp.
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Nhân sự liên kết</th>
                  <th>Vai trò</th>
                  <th>Trạng thái</th>
                  <th>Ngày tạo</th>
                  <th style={{ textAlign: "right" }}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const isSelf = currentUser?.user_id === u.id;
                  return (
                    <tr key={u.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{u.email}</div>
                        {isSelf && <Badge tone="accent">Bạn</Badge>}
                      </td>
                      <td>
                        {u.employee_code ? (
                          <span>
                            <span className="mono">{u.employee_code}</span> · {u.employee_name}
                          </span>
                        ) : (
                          <span style={{ color: "var(--text-3)" }}>—</span>
                        )}
                      </td>
                      <td>
                        <select
                          className="input"
                          style={{ padding: "4px 8px", fontSize: 12.5 }}
                          value={u.role}
                          disabled={isSelf}
                          onChange={(e) => handleRoleChange(u, e.target.value as Role)}
                        >
                          <option value="admin">Admin</option>
                          <option value="manager">Quản lý ca</option>
                          <option value="team_lead">Tổ trưởng</option>
                          <option value="hr">Nhân sự (HR)</option>
                          <option value="employee">Nhân viên</option>
                        </select>
                      </td>
                      <td>
                        <Badge tone={u.is_active ? "ok" : "danger"}>
                          {u.is_active ? "Hoạt động" : "Đã khóa"}
                        </Badge>
                      </td>
                      <td className="tabular" style={{ fontSize: 12.5, color: "var(--text-3)" }}>
                        {fmtDateTime(u.created_at)}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <div style={{ display: "inline-flex", gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            title="Đặt lại mật khẩu về slotsync"
                            onClick={() => handleResetPassword(u)}
                          >
                            <KeyRound size={13} /> Reset MK
                          </button>
                          <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            disabled={isSelf}
                            onClick={() => handleToggleActive(u)}
                          >
                            {u.is_active ? <UserX size={13} /> : <UserCheck size={13} />}
                            {u.is_active ? "Khóa" : "Mở"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

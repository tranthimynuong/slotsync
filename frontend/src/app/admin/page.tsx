"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Check,
  KeyRound,
  Lock,
  Minus,
  Plus,
  Search,
  Shield,
  ShieldCheck,
  UserCheck,
  UserX,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission, ROLE_BADGE_TONE, ROLE_LABELS } from "@/lib/rbac";
import type {
  AdminSummary,
  AdminUser,
  PermissionDefinition,
  PermissionMatrix,
  Role,
} from "@/lib/types";
import { fmtDateTime } from "@/lib/time";
import { Badge, ErrorPanel, LoadingPanel, Segmented } from "@/components/ui";

type AdminTab = "users" | "matrix";

function AdminConsoleContent() {
  const { user: currentUser, toast } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab") === "matrix" ? "matrix" : "users";

  const canManageUsers = hasPermission(currentUser, "admin.users");
  const canManageRbac = hasPermission(currentUser, "admin.rbac");
  const [tab, setTab] = useState<AdminTab>(
    tabParam === "matrix" && canManageRbac ? "matrix" : canManageUsers ? "users" : "matrix",
  );

  useEffect(() => {
    if (tabParam === "matrix" && canManageRbac) setTab("matrix");
    else if (tabParam === "users" && canManageUsers) setTab("users");
  }, [tabParam, canManageUsers, canManageRbac]);

  // Users state
  const [summary, setSummary] = useState<AdminSummary | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [usersLoading, setUsersLoading] = useState(true);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("");
  const [showCreate, setShowCreate] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [newPassword, setNewPassword] = useState("SlotSync@2027");
  const [newRole, setNewRole] = useState<Role>("employee");
  const [submitting, setSubmitting] = useState(false);

  const [userActionBusy, setUserActionBusy] = useState(false);

  // Permission Matrix state
  const [matrixData, setMatrixData] = useState<PermissionMatrix | null>(null);
  const [draftMatrix, setDraftMatrix] = useState<Record<Role, Set<string>> | null>(null);
  const [matrixLoading, setMatrixLoading] = useState(false);
  const [matrixError, setMatrixError] = useState<string | null>(null);
  const [moduleFilter, setModuleFilter] = useState<string>("");
  const [matrixSearch, setMatrixSearch] = useState<string>("");
  const [focusedRole, setFocusedRole] = useState<Role | null>(null);
  const visibleRoles = useMemo(
    () => (matrixData?.roles ?? []).filter((role) => role.key !== "shift_lead"),
    [matrixData],
  );

  const loadUsers = useCallback(async () => {
    if (!canManageUsers) return;
    setUsersLoading(true);
    setUsersError(null);
    try {
      const [sum, list] = await Promise.all([
        api.adminSummary(),
        api.adminUsers({ q: q.trim() || undefined, role: roleFilter || undefined }),
      ]);
      setSummary(sum);
      setUsers(list.items);
    } catch (e) {
      setUsersError((e as Error).message);
    } finally {
      setUsersLoading(false);
    }
  }, [q, roleFilter, canManageUsers]);

  const hydrateDraft = (data: PermissionMatrix) => {
    const next = {} as Record<Role, Set<string>>;
    for (const r of data.roles) {
      next[r.key] = new Set(data.matrix[r.key] ?? []);
    }
    setDraftMatrix(next);
  };

  const loadMatrix = useCallback(async () => {
    if (!canManageRbac) return;
    setMatrixLoading(true);
    setMatrixError(null);
    try {
      const data = await api.adminPermissions();
      setMatrixData(data);
      hydrateDraft(data);
    } catch (e) {
      setMatrixError((e as Error).message);
    } finally {
      setMatrixLoading(false);
    }
  }, [canManageRbac]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  useEffect(() => {
    loadMatrix();
  }, [loadMatrix]);

  const switchTab = (next: AdminTab) => {
    setTab(next);
    router.replace(next === "matrix" ? "/admin?tab=matrix" : "/admin", { scroll: false });
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      await api.createAdminUser({ email: newEmail.trim(), password: newPassword, role: newRole });
      toast(`Đã tạo tài khoản ${newEmail.trim()}`, "success");
      setNewEmail("");
      setNewPassword("slotsync");
      setNewRole("employee");
      setShowCreate(false);
      await loadUsers();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Không thể tạo người dùng.", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRoleChange = async (u: AdminUser, role: Role) => {
    if (userActionBusy) return;
    setUserActionBusy(true);
    try {
      await api.updateAdminUser(u.id, { role });
      toast(`Đã đổi vai trò ${u.email} sang ${ROLE_LABELS[role]}`, "success");
      await loadUsers();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Không thể đổi vai trò.", "error");
    } finally {
      setUserActionBusy(false);
    }
  };

  const handleToggleActive = async (u: AdminUser) => {
    if (userActionBusy) return;
    setUserActionBusy(true);
    try {
      await api.updateAdminUser(u.id, { is_active: !u.is_active });
      toast(u.is_active ? `Đã khóa tài khoản ${u.email}` : `Đã mở khóa ${u.email}`, "info");
      await loadUsers();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Không thể cập nhật trạng thái.", "error");
    } finally {
      setUserActionBusy(false);
    }
  };

  const handleResetPassword = async (u: AdminUser) => {
    if (userActionBusy) return;
    setUserActionBusy(true);
    try {
      await api.updateAdminUser(u.id, { password: "slotsync" });
      toast(`Đã đặt lại mật khẩu ${u.email} về "slotsync"`, "success");
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Không thể đặt lại mật khẩu.", "error");
    } finally {
      setUserActionBusy(false);
    }
  };

  const groupedPermissions = useMemo(() => {
    if (!matrixData) return [];
    const term = matrixSearch.trim().toLowerCase();
    const groups: { module: string; module_label: string; items: PermissionDefinition[] }[] = [];
    const byMod = new Map<string, { module: string; module_label: string; items: PermissionDefinition[] }>();
    for (const p of matrixData.permissions) {
      if (moduleFilter && p.module !== moduleFilter) continue;
      if (
        term &&
        !p.label.toLowerCase().includes(term) &&
        !p.description.toLowerCase().includes(term) &&
        !p.key.toLowerCase().includes(term) &&
        !p.endpoints.some((ep) => ep.toLowerCase().includes(term))
      ) {
        continue;
      }
      let g = byMod.get(p.module);
      if (!g) {
        g = { module: p.module, module_label: p.module_label, items: [] };
        byMod.set(p.module, g);
        groups.push(g);
      }
      g.items.push(p);
    }
    return groups;
  }, [matrixData, moduleFilter, matrixSearch]);

  const roleScopeTag: Record<Role, string> = {
    admin: "Toàn hệ thống",
    manager: "Toàn bộ phận",
    shift_lead: "Module phụ trách",
    team_lead: "Tổ được giao",
    hr: "Nhân sự / Công / Lương",
    employee: "Cá nhân",
  };

  const getScopeLabel = (role: Role, permKey: string): string => {
    if (permKey === "audit.read") {
      if (role === "admin") return "Log kỹ thuật";
      if (role === "manager") return "Log lịch";
      if (role === "hr") return "Log nhân sự";
    }
    if (role === "shift_lead") return "Theo module";
    if (role === "team_lead") return "Theo tổ";
    if (role === "employee") return "Cá nhân";
    if (permKey.endsWith(".read")) return "Chỉ xem";
    return "Toàn quyền";
  };

  const moduleOptions = useMemo(() => {
    if (!matrixData) return [];
    const seen = new Map<string, string>();
    for (const p of matrixData.permissions) {
      if (!seen.has(p.module)) seen.set(p.module, p.module_label);
    }
    return Array.from(seen.entries());
  }, [matrixData]);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Quản trị hệ thống</div>
          <h1 className="page-title">
            {tab === "matrix" ? "Ma trận phân quyền theo vai trò" : "Quản lý người dùng & tài khoản"}
          </h1>
        </div>
        <div className="page-actions">
          <Segmented
            value={tab}
            onChange={switchTab}
            dark
            options={[
              ...(canManageUsers ? [{ value: "users" as const, label: "Người dùng", count: summary?.total_users }] : []),
              ...(canManageRbac
                ? [
                    {
                      value: "matrix" as const,
                      label: "Ma trận phân quyền",
                      count: matrixData?.permissions.length,
                    },
                  ]
                : []),
            ]}
          />
          {tab === "users" && canManageUsers && (
            <button type="button" className="btn btn--primary" onClick={() => setShowCreate((v) => !v)}>
              <Plus size={15} /> {showCreate ? "Đóng form" : "Tạo tài khoản"}
            </button>
          )}
        </div>
      </div>

      {/* ───────── TAB 1: USERS MANAGEMENT ───────── */}
      {tab === "users" && canManageUsers && (
        <>
          {usersError && <ErrorPanel message={usersError} onRetry={loadUsers} />}

          {summary && (
            <section className="kpi-grid" aria-label="Thống kê tài khoản">
              <div className="kpi-card kpi-card--highlight">
                <div className="kpi-label">
                  <span>Tổng tài khoản</span>
                  <Shield size={14} />
                </div>
                <div className="kpi-bottom">
                  <span className="kpi-value">{summary.total_users}</span>
                  <span className="kpi-meta">
                    {summary.active_users} hoạt động · {summary.inactive_users} khóa
                  </span>
                </div>
              </div>

              <div className="kpi-card">
                <div className="kpi-label">
                  <span>Admin, Quản lý & Trưởng ca</span>
                  <Badge tone="dark">{summary.admins} Admin</Badge>
                </div>
                <div className="kpi-bottom">
                  <span className="kpi-value">{summary.admins + summary.managers + summary.shift_leads}</span>
                  <span className="kpi-meta">
                    {summary.managers} Quản lý · {summary.shift_leads} Trưởng ca
                  </span>
                </div>
              </div>

              <div className="kpi-card">
                <div className="kpi-label">
                  <span>Tổ trưởng & Nhân sự</span>
                  <Badge tone="ok">{summary.team_leads} Tổ trưởng</Badge>
                </div>
                <div className="kpi-bottom">
                  <span className="kpi-value">{summary.team_leads + summary.hrs}</span>
                  <span className="kpi-meta">{summary.hrs} Nhân sự (HR)</span>
                </div>
              </div>

              <div className="kpi-card">
                <div className="kpi-label">
                  <span>Nhân viên</span>
                  <Badge tone="neutral">Tự phục vụ</Badge>
                </div>
                <div className="kpi-bottom">
                  <span className="kpi-value">{summary.employees}</span>
                  <span className="kpi-meta">Cổng lịch cá nhân</span>
                </div>
              </div>
            </section>
          )}

          {showCreate && (
            <section className="panel">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Tạo tài khoản mới</h2>
                </div>
              </div>
              <form
                onSubmit={handleCreate}
                className="panel-body"
                style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12, alignItems: "end" }}
              >
                <label className="field">
                  <span className="field__label">Email</span>
                  <input
                    type="email"
                    className="input"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="user@slotsync.vn"
                    required
                  />
                </label>
                <label className="field">
                  <span className="field__label">Mật khẩu</span>
                  <input
                    type="text"
                    className="input"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    minLength={6}
                    required
                  />
                </label>
                <label className="field">
                  <span className="field__label">Vai trò</span>
                  <select className="input" value={newRole} onChange={(e) => setNewRole(e.target.value as Role)}>
                    <option value="employee">Nhân viên (Employee)</option>
                    <option value="team_lead">Tổ trưởng (Team Lead)</option>
                    <option value="hr">Nhân sự (HR)</option>
                    <option value="manager">Quản lý bộ phận (Manager)</option>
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
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <div style={{ position: "relative" }}>
                  <Search
                    size={14}
                    style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--text-3)" }}
                  />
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
                  <option value="manager">Quản lý bộ phận</option>
                  <option value="team_lead">Tổ trưởng</option>
                  <option value="hr">Nhân sự (HR)</option>
                  <option value="employee">Nhân viên</option>
                </select>
              </div>
            </div>

            {usersLoading ? (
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
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                              <span style={{ fontWeight: 600 }}>{u.email}</span>
                              {isSelf && <Badge tone="accent">Bạn</Badge>}
                            </div>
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
                              disabled={isSelf || userActionBusy}
                              onChange={(e) => handleRoleChange(u, e.target.value as Role)}
                            >
                              <option value="admin">Admin</option>
                              <option value="manager">Quản lý bộ phận</option>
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
                                disabled={userActionBusy}
                                onClick={() => handleResetPassword(u)}
                              >
                                <KeyRound size={13} /> Reset MK
                              </button>
                              <button
                                type="button"
                                className="btn btn--secondary btn--sm"
                                disabled={isSelf || userActionBusy}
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
      )}

      {/* ───────── TAB 2: RBAC PERMISSION MATRIX ───────── */}
      {tab === "matrix" && canManageRbac && (
        <>
          {matrixError && <ErrorPanel message={matrixError} onRetry={loadMatrix} />}

          {matrixLoading || !matrixData || !draftMatrix ? (
            <LoadingPanel rows={7} />
          ) : (
            <>
              {/* Interactive Role Summary Cards */}
              <section
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(195px, 1fr))",
                  gap: 12,
                }}
                aria-label="Tổng quan quyền theo vai trò"
              >
                {visibleRoles.map((r) => {
                  const grantedCount = draftMatrix[r.key]?.size ?? 0;
                  const total = Math.max(1, matrixData.permissions.length);
                  const pct = Math.round((grantedCount / total) * 100);
                  const isFocused = focusedRole === r.key;
                  return (
                    <button
                      key={r.key}
                      type="button"
                      onClick={() => setFocusedRole((prev) => (prev === r.key ? null : r.key))}
                      className="kpi-card"
                      style={{
                        gap: 10,
                        textAlign: "left",
                        cursor: "pointer",
                        border: isFocused ? "2px solid var(--primary)" : undefined,
                        background: isFocused ? "var(--surface-muted)" : undefined,
                        transition: "border-color 140ms ease, background 140ms ease",
                      }}
                    >
                      <div className="kpi-label" style={{ width: "100%" }}>
                        <Badge tone={ROLE_BADGE_TONE[r.key]}>{r.label}</Badge>
                        <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>
                          {grantedCount}/{matrixData.permissions.length}
                        </span>
                      </div>

                      {/* Visual Coverage Bar */}
                      <div style={{ width: "100%" }}>
                        <div
                          style={{
                            height: 6,
                            width: "100%",
                            borderRadius: 999,
                            background: "var(--hairline)",
                            overflow: "hidden",
                          }}
                        >
                          <div
                            style={{
                              height: "100%",
                              width: `${pct}%`,
                              borderRadius: 999,
                              background: r.key === "manager" ? "var(--primary)" : "var(--ok-bright, #16a34a)",
                              transition: "width 200ms ease",
                            }}
                          />
                        </div>
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            marginTop: 4,
                            fontSize: 11,
                            color: "var(--text-3)",
                          }}
                        >
                          <span>Phạm vi: {roleScopeTag[r.key]}</span>
                          <span className="mono">{pct}%</span>
                        </div>
                      </div>

                      <p style={{ fontSize: 12, color: "var(--text-2)", lineHeight: 1.45, margin: 0 }}>
                        {r.description}
                      </p>
                      <div style={{ fontSize: 11, color: "var(--text-3)", marginTop: "auto" }}>
                        Trang mặc định: <span className="mono">{r.default_route}</span>
                      </div>
                    </button>
                  );
                })}
              </section>

              {/* Permission Matrix Table */}
              <section className="panel">
                <div className="panel-head" style={{ flexWrap: "wrap", gap: 12 }}>
                  <div>
                    <h2 className="panel-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <ShieldCheck size={17} /> Ma trận phân quyền chi tiết ({matrixData.permissions.length} quyền)
                    </h2>
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <div style={{ position: "relative" }}>
                      <Search
                        size={14}
                        style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--text-3)" }}
                      />
                      <input
                        type="search"
                        className="input"
                        style={{ paddingLeft: 32, minWidth: 220, minHeight: 34, fontSize: 12.5 }}
                        placeholder="Tìm tên quyền, endpoint API..."
                        value={matrixSearch}
                        onChange={(e) => setMatrixSearch(e.target.value)}
                      />
                    </div>
                    {focusedRole && (
                      <button
                        type="button"
                        className="btn btn--secondary btn--sm"
                        onClick={() => setFocusedRole(null)}
                      >
                        Bỏ lọc cột ({ROLE_LABELS[focusedRole]})
                      </button>
                    )}
                    <Badge tone="neutral"><Lock size={12}/> Chính sách cố định</Badge>
                  </div>
                </div>

                {/* Module Filter Pills */}
                <div
                  style={{
                    display: "flex",
                    gap: 6,
                    flexWrap: "wrap",
                    padding: "10px 18px",
                    borderBottom: "1px solid var(--hairline)",
                    background: "var(--surface-muted)",
                  }}
                >
                  <button
                    type="button"
                    className={`btn btn--sm ${moduleFilter === "" ? "btn--dark" : "btn--secondary"}`}
                    onClick={() => setModuleFilter("")}
                  >
                    Tất cả ({matrixData.permissions.length})
                  </button>
                  {moduleOptions.map(([mod, label]) => {
                    const cnt = matrixData.permissions.filter((p) => p.module === mod).length;
                    return (
                      <button
                        key={mod}
                        type="button"
                        className={`btn btn--sm ${moduleFilter === mod ? "btn--dark" : "btn--secondary"}`}
                        onClick={() => setModuleFilter(mod)}
                      >
                        {label} ({cnt})
                      </button>
                    );
                  })}
                </div>

                <div style={{ overflowX: "auto" }}>
                  <table className="table">
                    <thead>
                      <tr>
                        <th style={{ minWidth: 300 }}>Chức năng & Quyền hạn</th>
                        {visibleRoles.map((r) => (
                          <th key={r.key} style={{ textAlign: "center", minWidth: 112 }}>
                            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                              <span>{r.label}</span>
                              <span className="mono" style={{ fontSize: 10.5, fontWeight: 500, color: "var(--text-3)" }}>
                                {r.key}
                              </span>
                            </div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {groupedPermissions.map((grp) => (
                        <React.Fragment key={grp.module}>
                          <tr style={{ background: "var(--surface-muted)" }}>
                            <td
                              colSpan={visibleRoles.length + 1}
                              style={{
                                fontSize: 11.5,
                                fontWeight: 700,
                                textTransform: "uppercase",
                                letterSpacing: "0.04em",
                                color: "var(--text-2)",
                                padding: "8px 16px",
                              }}
                            >
                              {grp.module_label}
                            </td>
                          </tr>
                          {grp.items.map((perm) => (
                            <tr key={perm.key}>
                              <td>
                                <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--text)" }}>
                                  {perm.label}
                                </div>
                                <div style={{ fontSize: 12, color: "var(--text-2)", marginTop: 2, lineHeight: 1.45 }}>
                                  {perm.description}
                                </div>
                                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 5 }}>
                                  <span
                                    className="mono"
                                    style={{
                                      fontSize: 11,
                                      padding: "1px 6px",
                                      borderRadius: 6,
                                      background: "var(--surface-muted)",
                                      border: "1px solid var(--hairline)",
                                      color: "var(--text-2)",
                                    }}
                                  >
                                    {perm.key}
                                  </span>
                                  {perm.endpoints.slice(0, 2).map((ep) => (
                                    <span key={ep} className="mono" style={{ fontSize: 10.5, color: "var(--text-3)" }}>
                                      {ep}
                                    </span>
                                  ))}
                                </div>
                              </td>
                              {visibleRoles.map((r) => {
                                const granted = draftMatrix[r.key]?.has(perm.key) ?? false;
                                const isColFocused = focusedRole === r.key;
                                const dimmed = focusedRole !== null && !isColFocused;
                                const scopeLabel = getScopeLabel(r.key, perm.key);
                                return (
                                  <td
                                    key={r.key}
                                    style={{
                                      textAlign: "center",
                                      verticalAlign: "middle",
                                      background: isColFocused ? "var(--surface-muted)" : undefined,
                                      opacity: dimmed ? 0.35 : 1,
                                      transition: "opacity 140ms ease, background 140ms ease",
                                    }}
                                  >
                                    <button
                                      type="button"
                                      role="switch"
                                      aria-checked={granted}
                                      aria-label={`${r.label}: ${perm.label}`}
                                      disabled
                                      title={granted ? `Đã cấp (${scopeLabel}) cho ${r.label}` : `Không cấp quyền cho ${r.label}`}
                                      style={{
                                        minWidth: 96,
                                        height: 30,
                                        padding: "0 10px",
                                        borderRadius: 999,
                                        display: "inline-flex",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        gap: 5,
                                        fontSize: 11.5,
                                        fontWeight: 600,
                                        cursor: "default",
                                        border: granted ? "1px solid rgba(22, 163, 74, 0.32)" : "1px solid var(--hairline)",
                                        background: granted ? "rgba(22, 163, 74, 0.11)" : "transparent",
                                        color: granted ? "var(--ok)" : "var(--text-3)",
                                        transition: "transform 120ms ease, background 120ms ease",
                                      }}
                                    >
                                      {granted ? (
                                        <>
                                          <Check size={12} strokeWidth={2.6} />
                                          <span>{scopeLabel}</span>
                                        </>
                                      ) : (
                                        <Minus size={13} strokeWidth={2} />
                                      )}
                                    </button>
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Legend Footer */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: 12,
                    padding: "12px 18px",
                    borderTop: "1px solid var(--hairline)",
                    background: "var(--surface-muted)",
                    fontSize: 12,
                    color: "var(--text-2)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <span
                        style={{
                          width: 18,
                          height: 18,
                          borderRadius: 5,
                          background: "var(--ok-bright, #16a34a)",
                          color: "#fff",
                          display: "inline-grid",
                          placeItems: "center",
                        }}
                      >
                        <Check size={11} strokeWidth={2.5} />
                      </span>
                      Được cấp quyền
                    </span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <span
                        style={{
                          width: 18,
                          height: 18,
                          borderRadius: 5,
                          background: "var(--surface)",
                          border: "1px solid var(--hairline-strong)",
                          color: "var(--text-3)",
                          display: "inline-grid",
                          placeItems: "center",
                        }}
                      >
                        <Minus size={11} />
                      </span>
                      Không có quyền
                    </span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><Lock size={12}/> Chỉ xem — chính sách từ Backend</span>
                  </div>
                </div>
              </section>
            </>
          )}
        </>
      )}
    </>
  );
}

export default function AdminUsersPage() {
  return (
    <Suspense fallback={<LoadingPanel rows={6} />}>
      <AdminConsoleContent />
    </Suspense>
  );
}

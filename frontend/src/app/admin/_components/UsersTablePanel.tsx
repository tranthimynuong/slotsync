"use client";

import { useState } from "react";
import { KeyRound, Search, UserCheck, UserX } from "lucide-react";
import { ROLE_LABELS } from "@/lib/rbac";
import { fmtDateTime } from "@/lib/time";
import { type AdminUser, CORE_ROLES, type CoreRole } from "@/lib/types";
import { Badge, LoadingPanel } from "@/components/ui";
import { DEFAULT_TEMP_PASSWORD } from "../_hooks/useAdminUsers";

interface UsersTablePanelProps {
  users: AdminUser[];
  currentUserId?: string;
  loading: boolean;
  q: string;
  roleFilter: string;
  userActionBusy: boolean;
  onSearchChange: (value: string) => void;
  onRoleFilterChange: (value: string) => void;
  onClearFilters: () => void;
  onRoleChange: (user: AdminUser, role: CoreRole) => Promise<void> | void;
  onToggleActive: (user: AdminUser) => Promise<void> | void;
  onResetPassword: (user: AdminUser) => Promise<void> | void;
}

export function UsersTablePanel({
  users,
  currentUserId,
  loading,
  q,
  roleFilter,
  userActionBusy,
  onSearchChange,
  onRoleFilterChange,
  onClearFilters,
  onRoleChange,
  onToggleActive,
  onResetPassword,
}: UsersTablePanelProps) {
  const [confirmResetUserId, setConfirmResetUserId] = useState<string | null>(null);
  const hasActiveFilters = Boolean(q.trim() || roleFilter);

  return (
    <section className="panel">
      <div className="panel-head" style={{ flexWrap: "wrap", gap: 12 }}>
        <div>
          <h2 className="panel-title">Danh sách tài khoản ({users.length})</h2>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <div style={{ position: "relative" }}>
            <Search
              size={14}
              aria-hidden="true"
              style={{
                position: "absolute",
                left: 10,
                top: "50%",
                transform: "translateY(-50%)",
                color: "var(--text-3)",
              }}
            />
            <input
              type="search"
              className="input"
              aria-label="Tìm tài khoản theo email"
              style={{ paddingLeft: 32, minWidth: 220 }}
              placeholder="Tìm theo email..."
              value={q}
              onChange={(e) => onSearchChange(e.target.value)}
            />
          </div>
          <select
            className="select"
            aria-label="Lọc theo vai trò"
            style={{ width: "auto", minWidth: 170 }}
            value={roleFilter}
            onChange={(e) => onRoleFilterChange(e.target.value)}
          >
            <option value="">Tất cả vai trò</option>
            {CORE_ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <LoadingPanel rows={5} />
      ) : users.length === 0 ? (
        <div className="panel-body" style={{ textAlign: "center", color: "var(--text-2)", display: "grid", gap: 10, justifyItems: "center" }}>
          <span>Không tìm thấy tài khoản phù hợp.</span>
          {hasActiveFilters && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={onClearFilters}>
              Xóa bộ lọc
            </button>
          )}
        </div>
      ) : (
        <div className="table-wrap">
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
                const isSelf = currentUserId === u.id;
                const isConfirmingReset = confirmResetUserId === u.id;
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
                        className="select"
                        aria-label={`Vai trò của ${u.email}`}
                        style={{ padding: "4px 30px 4px 10px", fontSize: 12.5, minHeight: 34, width: "auto" }}
                        value={u.role}
                        disabled={isSelf || userActionBusy}
                        onChange={(e) => void onRoleChange(u, e.target.value as CoreRole)}
                      >
                        {CORE_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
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
                      <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                        {isConfirmingReset ? (
                          <>
                            <button
                              type="button"
                              className="btn btn--danger btn--sm"
                              disabled={userActionBusy}
                              onClick={() => {
                                setConfirmResetUserId(null);
                                void onResetPassword(u);
                              }}
                            >
                              Xác nhận đặt lại?
                            </button>
                            <button
                              type="button"
                              className="btn btn--ghost btn--sm"
                              disabled={userActionBusy}
                              onClick={() => setConfirmResetUserId(null)}
                            >
                              Hủy
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            title={`Đặt lại mật khẩu về "${DEFAULT_TEMP_PASSWORD}"`}
                            disabled={userActionBusy}
                            onClick={() => setConfirmResetUserId(u.id)}
                          >
                            <KeyRound size={13} aria-hidden="true" /> Đặt lại MK
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn--secondary btn--sm"
                          disabled={isSelf || userActionBusy}
                          onClick={() => void onToggleActive(u)}
                        >
                          {u.is_active ? (
                            <UserX size={13} aria-hidden="true" />
                          ) : (
                            <UserCheck size={13} aria-hidden="true" />
                          )}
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
  );
}

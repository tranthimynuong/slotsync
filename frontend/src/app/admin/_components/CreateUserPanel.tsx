"use client";

import { useState } from "react";
import { ROLE_LABELS } from "@/lib/rbac";
import { CORE_ROLES, type CoreRole } from "@/lib/types";
import { DEFAULT_TEMP_PASSWORD } from "../_hooks/useAdminUsers";

interface CreateUserPanelProps {
  submitting: boolean;
  onCreateUser: (input: { email: string; password: string; role: CoreRole }) => Promise<boolean>;
  onCreated: () => void;
}

export function CreateUserPanel({ submitting, onCreateUser, onCreated }: CreateUserPanelProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState(DEFAULT_TEMP_PASSWORD);
  const [role, setRole] = useState<CoreRole>("employee");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await onCreateUser({ email, password, role });
    if (ok) {
      setEmail("");
      setPassword(DEFAULT_TEMP_PASSWORD);
      setRole("employee");
      onCreated();
    }
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Tạo tài khoản mới</h2>
        </div>
      </div>
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="panel-body"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
          gap: 12,
          alignItems: "end",
        }}
      >
        <label className="field">
          <span className="field__label">Email</span>
          <input
            type="email"
            className="input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="user@slotsync.vn"
            required
          />
        </label>
        <label className="field">
          <span className="field__label">Mật khẩu</span>
          <input
            type="text"
            className="input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={8}
            maxLength={128}
            required
          />
          <span className="field__hint">Tối thiểu 8 ký tự, tối đa 128 ký tự.</span>
        </label>
        <label className="field">
          <span className="field__label">Vai trò</span>
          <select
            className="select"
            value={role}
            onChange={(e) => setRole(e.target.value as CoreRole)}
          >
            {CORE_ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="btn btn--primary" disabled={submitting}>
          {submitting ? "Đang tạo..." : "Lưu tài khoản"}
        </button>
      </form>
    </section>
  );
}

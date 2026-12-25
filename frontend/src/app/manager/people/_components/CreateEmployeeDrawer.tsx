"use client";

import type React from "react";
import { Plus } from "lucide-react";
import { Drawer } from "@/components/ui";
import type { Team } from "@/lib/types";

interface CreateEmployeeDrawerProps {
  open: boolean;
  teams: Team[];
  code: string;
  name: string;
  teamId: string;
  busy: boolean;
  onClose: () => void;
  onChangeCode: (value: string) => void;
  onChangeName: (value: string) => void;
  onChangeTeamId: (value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
}

export function CreateEmployeeDrawer({
  open,
  teams,
  code,
  name,
  teamId,
  busy,
  onClose,
  onChangeCode,
  onChangeName,
  onChangeTeamId,
  onSubmit,
}: CreateEmployeeDrawerProps) {
  return (
    <Drawer open={open} onClose={onClose} title="Thêm hồ sơ nhân viên mới">
      <form onSubmit={onSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <label className="field">
          <span className="field__label">Mã nhân viên</span>
          <input
            className="input mono"
            value={code}
            onChange={(e) => onChangeCode(e.target.value)}
            placeholder="VD: NV049"
            required
          />
        </label>
        <label className="field">
          <span className="field__label">Họ tên đầy đủ</span>
          <input
            className="input"
            value={name}
            onChange={(e) => onChangeName(e.target.value)}
            placeholder="VD: Nguyễn Văn An"
            required
          />
        </label>
        <label className="field">
          <span className="field__label">Tổ sản xuất gốc</span>
          <select
            className="select"
            value={teamId}
            onChange={(e) => onChangeTeamId(e.target.value)}
            required
          >
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 6 }}>
          <button type="button" className="btn btn--secondary btn--sm" onClick={onClose}>
            Hủy
          </button>
          <button type="submit" className="btn btn--primary btn--sm" disabled={busy}>
            <Plus size={14} /> Tạo nhân viên
          </button>
        </div>
      </form>
    </Drawer>
  );
}

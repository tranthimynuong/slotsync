"use client";

import { Shield } from "lucide-react";
import type { AdminSummary } from "@/lib/types";
import { Badge } from "@/components/ui";

export function AdminKpiGrid({ summary }: { summary: AdminSummary }) {
  return (
    <section className="kpi-grid" aria-label="Thống kê tài khoản">
      <div className="kpi-card kpi-card--highlight">
        <div className="kpi-label">
          <span>Tổng tài khoản</span>
          <Shield size={14} aria-hidden="true" />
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
          <span>Admin & Quản lý</span>
          <Badge tone="dark">{summary.admins} Admin</Badge>
        </div>
        <div className="kpi-bottom">
          <span className="kpi-value">{summary.admins + summary.managers}</span>
          <span className="kpi-meta">{summary.managers} Quản lý bộ phận</span>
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
  );
}

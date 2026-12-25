"use client";

import { ChevronRight, Layers, List, Search, X } from "lucide-react";
import { Badge, LoadingPanel } from "@/components/ui";
import { fmtMinutes, fmtYmd } from "@/lib/time";
import type { Employee, Position, Team } from "@/lib/types";
import type { EmployeeGroup, GroupedQual } from "../_types";
import styles from "../people.module.css";

interface EmployeesDirectoryTabProps {
  loading: boolean;
  employees: Employee[];
  teams: Team[];
  positions: Position[];
  q: string;
  teamFilter: string;
  posFilter: string;
  activeFilter: string;
  hasFilters: boolean;
  groupByTeam: boolean;
  expandedTeams: Record<string, boolean>;
  groupedEmployees: EmployeeGroup[];
  teamName: (id: string) => string;
  groupQuals: (emp: Employee) => GroupedQual[];
  onChangeQ: (value: string) => void;
  onChangeTeamFilter: (value: string) => void;
  onChangePosFilter: (value: string) => void;
  onChangeActiveFilter: (value: string) => void;
  onClearFilters: () => void;
  onToggleGroupByTeam: () => void;
  onToggleTeamExpand: (teamId: string) => void;
  onOpenEmployee: (emp: Employee) => void;
}

export function EmployeesDirectoryTab({
  loading,
  employees,
  teams,
  positions,
  q,
  teamFilter,
  posFilter,
  activeFilter,
  hasFilters,
  groupByTeam,
  expandedTeams,
  groupedEmployees,
  teamName,
  groupQuals,
  onChangeQ,
  onChangeTeamFilter,
  onChangePosFilter,
  onChangeActiveFilter,
  onClearFilters,
  onToggleGroupByTeam,
  onToggleTeamExpand,
  onOpenEmployee,
}: EmployeesDirectoryTabProps) {
  const renderEmployeeRow = (e: Employee, showTeamCol: boolean) => {
    const grouped = groupQuals(e);
    return (
      <tr key={e.id} style={{ cursor: "pointer" }} onClick={() => onOpenEmployee(e)}>
        <td className="mono" style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
          {e.code}
        </td>
        <td>
          <div style={{ fontWeight: 600 }}>{e.name}</div>
          {e.email && <div style={{ fontSize: 12, color: "var(--text-3)" }}>{e.email}</div>}
        </td>
        {showTeamCol && (
          <td>
            <Badge tone="neutral">{teamName(e.team_id)}</Badge>
          </td>
        )}
        <td>
          <div className={styles.qualList}>
            {grouped.length === 0 ? (
              <span style={{ fontSize: 12.5, color: "var(--text-3)" }}>Chưa có chứng nhận</span>
            ) : (
              grouped.map((g) => {
                const tooltip = g.certs
                  .map((c) => `${c.cert_name}${c.valid_to ? ` (hạn ${fmtYmd(c.valid_to)})` : ""}`)
                  .join(" · ");
                return (
                  <span
                    key={g.positionId}
                    title={tooltip}
                    className={`${styles.qualChip} ${g.expiredCount > 0 ? styles.qualChipDanger : ""}`}
                  >
                    <span>{g.positionName}</span>
                    <span className={styles.qualChipCount}>
                      {g.expiredCount > 0 ? `${g.expiredCount} hết hạn` : `${g.certs.length} CN`}
                    </span>
                  </span>
                );
              })
            )}
          </div>
        </td>
        <td>
          <div className={styles.otCell}>
            <div className={styles.otPrimary}>{fmtMinutes(e.overtime_month_minutes)} / tháng</div>
            <div className={styles.otSecondary}>Năm: {fmtMinutes(e.overtime_year_minutes)}</div>
          </div>
        </td>
        <td>
          <Badge tone={e.active ? "ok" : "neutral"}>{e.active ? "Hoạt động" : "Ngừng"}</Badge>
        </td>
      </tr>
    );
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", flex: 1 }}>
          <div style={{ position: "relative", minWidth: 210, flex: "1 1 210px", maxWidth: 300 }}>
            <Search
              size={15}
              style={{
                position: "absolute",
                left: 12,
                top: "50%",
                transform: "translateY(-50%)",
                color: "var(--text-3)",
              }}
            />
            <input
              className="input"
              style={{ paddingLeft: 34, minHeight: 36 }}
              placeholder="Tìm theo tên hoặc mã NV..."
              value={q}
              onChange={(e) => onChangeQ(e.target.value)}
            />
          </div>
          <select
            className="select"
            style={{ width: 130, minHeight: 36 }}
            value={teamFilter}
            onChange={(e) => onChangeTeamFilter(e.target.value)}
          >
            <option value="">Tất cả tổ</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <select
            className="select"
            style={{ width: 165, minHeight: 36 }}
            value={posFilter}
            onChange={(e) => onChangePosFilter(e.target.value)}
          >
            <option value="">Tất cả vị trí</option>
            {positions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select
            className="select"
            style={{ width: 145, minHeight: 36 }}
            value={activeFilter}
            onChange={(e) => onChangeActiveFilter(e.target.value)}
          >
            <option value="">Mọi trạng thái</option>
            <option value="true">Đang hoạt động</option>
            <option value="false">Ngừng hoạt động</option>
          </select>
          {hasFilters && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={onClearFilters}>
              <X size={14} /> Xóa lọc
            </button>
          )}
        </div>

        <div className={styles.filterActions}>
          <button
            type="button"
            className={`btn btn--sm ${groupByTeam ? "btn--primary-soft" : "btn--secondary"}`}
            onClick={onToggleGroupByTeam}
            title={groupByTeam ? "Đang nhóm theo tổ" : "Đang hiển thị danh sách phẳng"}
          >
            {groupByTeam ? <Layers size={14} /> : <List size={14} />}
            {groupByTeam ? "Nhóm theo tổ" : "Danh sách phẳng"}
          </button>
        </div>
      </div>

      {loading ? (
        <div className="panel-body">
          <LoadingPanel rows={5} />
        </div>
      ) : employees.length === 0 ? (
        <div className="panel-body" style={{ padding: "32px 22px", textAlign: "center", color: "var(--text-2)" }}>
          Không có nhân viên nào khớp bộ lọc hiện tại.
        </div>
      ) : groupByTeam && !teamFilter ? (
        <div>
          {groupedEmployees.map((group) => {
            const isOpen = hasFilters ? true : Boolean(expandedTeams[group.teamId]);
            const activeInGroup = group.items.filter((x) => x.active).length;
            return (
              <div key={group.teamId} className={styles.groupSection}>
                <button
                  type="button"
                  className={styles.groupHead}
                  onClick={() => onToggleTeamExpand(group.teamId)}
                  aria-expanded={isOpen}
                >
                  <div className={styles.groupHeadLeft}>
                    <ChevronRight
                      size={15}
                      className={`${styles.groupChevron} ${isOpen ? styles.groupChevronOpen : ""}`}
                    />
                    <span className={styles.groupTitle}>{group.name}</span>
                    <Badge tone="neutral">{group.items.length} nhân sự</Badge>
                    {group.team && (
                      <span className={styles.groupSub}>
                        Chu kỳ 3 ca 8h (2M–2A–2N–2O) · {activeInGroup}/{group.items.length} hoạt động
                      </span>
                    )}
                  </div>
                  <span className={styles.groupSub}>{isOpen ? "Thu gọn" : "Mở rộng"}</span>
                </button>

                {isOpen && (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Mã</th>
                          <th>Nhân viên</th>
                          <th>Vị trí & Chứng nhận</th>
                          <th>Làm thêm tích lũy</th>
                          <th>Trạng thái</th>
                        </tr>
                      </thead>
                      <tbody>{group.items.map((e) => renderEmployeeRow(e, false))}</tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Mã</th>
                <th>Nhân viên</th>
                <th>Tổ gốc</th>
                <th>Vị trí & Chứng nhận</th>
                <th>Làm thêm tích lũy</th>
                <th>Trạng thái</th>
              </tr>
            </thead>
            <tbody>{employees.map((e) => renderEmployeeRow(e, true))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

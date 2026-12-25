"use client";

import type React from "react";
import { Plus, Save, Trash2 } from "lucide-react";
import { Badge, Drawer, WeekNavigator } from "@/components/ui";
import { fmtRange, ymdOf } from "@/lib/time";
import type { Employee, Position, Qualification, Team, WorkPlanInterval } from "@/lib/types";

interface EmployeeProfileDrawerProps {
  employee: Employee | null;
  canManageHr: boolean;
  teams: Team[];
  positions: Position[];
  empQuals: Qualification[];
  planWeek: string;
  workPlan: WorkPlanInterval[];
  workPlanLoading: boolean;
  busy: boolean;
  defaultCertDates: { validFrom: string; validTo: string };
  onClose: () => void;
  onChangeEmployee: React.Dispatch<React.SetStateAction<Employee | null>>;
  onChangeEmpQuals: React.Dispatch<React.SetStateAction<Qualification[]>>;
  onChangePlanWeek: (weekStart: string) => void;
  onSave: () => void;
}

export function EmployeeProfileDrawer({
  employee,
  canManageHr,
  teams,
  positions,
  empQuals,
  planWeek,
  workPlan,
  workPlanLoading,
  busy,
  defaultCertDates,
  onClose,
  onChangeEmployee,
  onChangeEmpQuals,
  onChangePlanWeek,
  onSave,
}: EmployeeProfileDrawerProps) {
  return (
    <Drawer
      open={Boolean(employee)}
      onClose={onClose}
      title={employee ? `${employee.name} (${employee.code})` : ""}
      footer={
        employee && (
          <>
            <button type="button" className="btn btn--secondary btn--sm" onClick={onClose}>
              Đóng
            </button>
            {canManageHr && (
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={busy}
                onClick={onSave}
              >
                <Save size={14} /> Lưu hồ sơ
              </button>
            )}
          </>
        )
      }
    >
      {employee && (
        <>
          <div className="grid-2">
            <label className="field">
              <span className="field__label">Họ tên</span>
              <input
                className="input"
                value={employee.name}
                disabled={!canManageHr}
                onChange={(e) =>
                  onChangeEmployee((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                }
              />
            </label>
            <label className="field">
              <span className="field__label">Tổ gốc</span>
              <select
                className="select"
                value={employee.team_id}
                disabled={!canManageHr}
                onChange={(e) =>
                  onChangeEmployee((prev) => (prev ? { ...prev, team_id: e.target.value } : prev))
                }
              >
                {teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13.5, cursor: canManageHr ? "pointer" : "default" }}>
            <input
              type="checkbox"
              checked={employee.active}
              disabled={!canManageHr}
              onChange={(e) =>
                onChangeEmployee((prev) => (prev ? { ...prev, active: e.target.checked } : prev))
              }
            />
            <span>Nhân viên đang hoạt động (cho phép phân công ca)</span>
          </label>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span className="field__label">Kỹ năng & Chứng nhận</span>
              {canManageHr && (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    onChangeEmpQuals((prev) => [
                      ...prev,
                      {
                        position_id: positions[0]?.id ?? "",
                        cert_name: positions[0]?.required_certs[0] ?? "CHỨNG-CHỈ",
                        valid_from: defaultCertDates.validFrom,
                        valid_to: defaultCertDates.validTo,
                      },
                    ])
                  }
                >
                  <Plus size={14} /> Thêm chứng nhận
                </button>
              )}
            </div>
            {empQuals.map((qItem, idx) => (
              <div
                key={idx}
                className="panel"
                style={{
                  boxShadow: "none",
                  border: "1px solid var(--hairline-strong)",
                  padding: 12,
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div className="grid-2">
                  <select
                    className="select"
                    value={qItem.position_id}
                    disabled={!canManageHr}
                    onChange={(e) =>
                      onChangeEmpQuals((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, position_id: e.target.value } : x)),
                      )
                    }
                  >
                    {qItem.position_id === "" && (
                      <option value="" disabled>
                        Chọn vị trí...
                      </option>
                    )}
                    {positions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <input
                      className="input"
                      value={qItem.cert_name}
                      disabled={!canManageHr}
                      onChange={(e) =>
                        onChangeEmpQuals((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, cert_name: e.target.value } : x)),
                        )
                      }
                    />
                    {canManageHr && (
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        aria-label="Xóa chứng nhận"
                        title="Xóa chứng nhận"
                        onClick={() =>
                          onChangeEmpQuals((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
                <div className="grid-2">
                  <input
                    type="date"
                    className="input tabular"
                    value={ymdOf(qItem.valid_from)}
                    disabled={!canManageHr}
                    onChange={(e) =>
                      onChangeEmpQuals((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, valid_from: e.target.value } : x)),
                      )
                    }
                  />
                  <input
                    type="date"
                    className="input tabular"
                    value={qItem.valid_to ? ymdOf(qItem.valid_to) : ""}
                    disabled={!canManageHr}
                    onChange={(e) =>
                      onChangeEmpQuals((prev) =>
                        prev.map((x, i) =>
                          i === idx ? { ...x, valid_to: e.target.value || null } : x,
                        ),
                      )
                    }
                  />
                </div>
              </div>
            ))}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span className="field__label">Khoảng làm việc bình thường theo tuần</span>
              <WeekNavigator weekStart={planWeek} onChange={onChangePlanWeek} />
            </div>
            {employee.work_plan_note && (
              <div className="banner banner--info">{employee.work_plan_note}</div>
            )}
            <div className="panel" style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}>
              {workPlanLoading ? (
                <div className="panel-body" style={{ fontSize: 13, color: "var(--text-2)" }}>
                  Đang tải lịch tuần...
                </div>
              ) : workPlan.length === 0 ? (
                <div className="panel-body" style={{ fontSize: 13, color: "var(--text-2)" }}>
                  Không có khoảng làm việc bình thường trong tuần này (mọi ca phân công sẽ tính làm thêm).
                </div>
              ) : (
                workPlan.map((iv, i) => (
                  <div key={i} className="panel-row" style={{ padding: "10px 14px" }}>
                    <span className="tabular" style={{ fontSize: 13 }}>
                      {fmtRange(iv.starts_at, iv.ends_at)}
                    </span>
                    <Badge tone="neutral">Trong kế hoạch</Badge>
                  </div>
                ))
              )}
            </div>
          </div>
        </>
      )}
    </Drawer>
  );
}

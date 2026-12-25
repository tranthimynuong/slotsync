"use client";

import { fmtMinutes, fmtRange } from "@/lib/time";
import type { Candidate, Employee, Position, Team } from "@/lib/types";
import { Badge, Drawer, LoadingPanel, Segmented } from "@/components/ui";
import type { CandidateTab, DraftEditTarget } from "../_hooks/useDraftDetail";

export interface CandidateEditorDrawerProps {
  editTarget: DraftEditTarget | null;
  onClose: () => void;
  posMap: Map<string, Position>;
  empMap: Map<string, Employee>;
  teamMap: Map<string, Team>;
  weeklyHoursByEmployee: Map<string, number>;
  sortedCandidates: Candidate[];
  candidateTab: CandidateTab;
  onCandidateTabChange: (tab: CandidateTab) => void;
  loadingCandidates: boolean;
  assignError: string | null;
  busy: boolean;
  onApplyCandidate: (employeeId: string) => void;
}

export function CandidateEditorDrawer({
  editTarget,
  onClose,
  posMap,
  empMap,
  teamMap,
  weeklyHoursByEmployee,
  sortedCandidates,
  candidateTab,
  onCandidateTabChange,
  loadingCandidates,
  assignError,
  busy,
  onApplyCandidate,
}: CandidateEditorDrawerProps) {
  const eligibleList = sortedCandidates.filter((c) => c.eligible);
  const ineligibleList = sortedCandidates.filter((c) => !c.eligible);
  const visibleList = candidateTab === "eligible" ? eligibleList : ineligibleList;

  return (
    <Drawer
      open={!!editTarget}
      onClose={onClose}
      title={editTarget ? `Chọn nhân viên · ${posMap.get(editTarget.req.position_id)?.name ?? "Vị trí"}` : ""}
      subtitle={editTarget ? fmtRange(editTarget.starts_at, editTarget.ends_at) : ""}
    >
      {assignError && <div className="banner banner--danger">{assignError}</div>}
      {editTarget?.existing && editTarget.existing.overtime_minutes > 0 && (
        <div className="banner banner--warn">
          Khi thay đổi người nhận hoặc khung giờ làm thêm, xác nhận cũ sẽ hết hiệu lực và cần gửi xác nhận lại.
        </div>
      )}
      {loadingCandidates ? (
        <LoadingPanel rows={4} />
      ) : (
        <div style={{ display: "grid", gap: 12 }}>
          <Segmented
            value={candidateTab}
            onChange={onCandidateTabChange}
            options={[
              { value: "eligible", label: `Hợp lệ (${eligibleList.length})` },
              { value: "ineligible", label: `Bị loại (${ineligibleList.length})` },
            ]}
          />
          {visibleList.length === 0 ? (
            <div className="banner banner--info">
              {candidateTab === "eligible"
                ? "Không có nhân viên hợp lệ nào cho đoạn ca này. Xem tab Bị loại để biết nguyên nhân BRxx."
                : "Không có nhân viên nào bị loại cho đoạn ca này."}
            </div>
          ) : (
            <div
              className="panel"
              style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}
            >
              {visibleList.map((c) => {
                const emp = empMap.get(c.employee_id);
                const weekH =
                  c.weekly_minutes != null
                    ? c.weekly_minutes / 60
                    : (weeklyHoursByEmployee.get(c.employee_id) ?? 0);
                const metaParts = [emp?.code, teamMap.get(emp?.team_id ?? "")?.name].filter(Boolean).join(" · ");
                return (
                  <div key={c.employee_id} className="panel-row" style={{ padding: "12px 14px", gap: 12 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <strong>{emp?.name ?? c.employee_id}</strong>
                        {c.eligible && typeof c.score === "number" && (
                          <Badge tone={c.score >= 70 ? "ok" : c.score >= 45 ? "accent" : "warn"}>
                            Điểm {c.score}/100
                          </Badge>
                        )}
                        <span className="mono" style={{ fontSize: 12, color: "var(--text-2)" }}>
                          · {weekH.toLocaleString("vi-VN", { maximumFractionDigits: 1 })}h/tuần
                        </span>
                        {metaParts && (
                          <span className="mono" style={{ fontSize: 11.5, color: "var(--text-3)" }}>
                            {metaParts}
                          </span>
                        )}
                        {c.same_team && <Badge tone="ok">Cùng tổ</Badge>}
                        {c.preferred && <Badge tone="accent">Ưu tiên ca</Badge>}
                        {c.avoid && <Badge tone="warn">Tránh ca</Badge>}
                        {c.overtime_minutes > 0 && <Badge tone="warn">OT +{fmtMinutes(c.overtime_minutes)}</Badge>}
                      </div>
                      {c.eligible && c.reasons && c.reasons.length > 0 && (
                        <div style={{ fontSize: 12, color: "var(--text-2)", marginTop: 4 }}>
                          {c.reasons.join(" · ")}
                        </div>
                      )}
                      {!c.eligible && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 6 }}>
                          {c.violations.map((v, idx) => (
                            <div
                              key={`${v.code}-${idx}`}
                              style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--danger)" }}
                            >
                              <Badge tone="danger">{v.code}</Badge>
                              <span>{v.message}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      className={`btn btn--sm ${c.eligible ? "btn--primary" : "btn--secondary"}`}
                      disabled={busy}
                      onClick={() => onApplyCandidate(c.employee_id)}
                    >
                      {c.eligible ? "Chọn" : "Thử chọn"}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </Drawer>
  );
}

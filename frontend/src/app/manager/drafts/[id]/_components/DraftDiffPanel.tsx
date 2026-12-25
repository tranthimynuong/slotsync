"use client";

import { GitCompare } from "lucide-react";
import { fmtHourRange, fmtMinutes, fmtRange } from "@/lib/time";
import type { Draft, Employee, Position, Team } from "@/lib/types";
import { Badge } from "@/components/ui";

export interface DraftDiffPanelProps {
  draft: Draft;
  posMap: Map<string, Position>;
  empMap: Map<string, Employee>;
  teamMap: Map<string, Team>;
}

export function DraftDiffPanel({ draft, posMap, empMap, teamMap }: DraftDiffPanelProps) {
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Đối chiếu lịch đã công bố và bản nháp</h2>
        </div>
        <Badge tone="accent">
          <GitCompare size={12} /> {draft.changes.length} thay đổi
        </Badge>
      </div>
      {draft.changes.length === 0 ? (
        <div className="panel-body" style={{ padding: "32px 22px", textAlign: "center", color: "var(--text-2)" }}>
          Chưa có thay đổi nào so với lịch đang công bố. Nhấn <strong>Chạy tối ưu</strong> hoặc chỉnh sửa phân công.
        </div>
      ) : (
        draft.changes.map((c, idx) => {
          const ref = c.after ?? c.before;
          if (!ref) return null;
          const req = draft.requirements.find((r) => r.id === ref.requirement_id);
          const pos = req ? posMap.get(req.position_id) : undefined;
          const empBefore = c.before ? empMap.get(c.before.employee_id) : undefined;
          const empAfter = c.after ? empMap.get(c.after.employee_id) : undefined;
          const empAfterTeam = empAfter?.team_id ? teamMap.get(empAfter.team_id)?.name : undefined;

          return (
            <div key={idx} className="panel-row">
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <Badge tone={c.type === "added" ? "ok" : c.type === "removed" ? "danger" : "accent"}>
                    {c.type === "added" ? "Thêm mới" : c.type === "removed" ? "Gỡ phân công" : "Thay đổi"}
                  </Badge>
                  <strong>{pos?.name ?? "Vị trí"}</strong>
                  {c.after?.kind === "transfer" && <Badge tone="accent">Điều chuyển tạm thời</Badge>}
                  {c.after && c.after.overtime_minutes > 0 && (
                    <Badge tone="warn">Làm thêm {fmtMinutes(c.after.overtime_minutes)}</Badge>
                  )}
                </div>
                <div style={{ fontSize: 13.5, color: "var(--text-body)", marginTop: 4 }}>
                  {c.type === "removed" && c.before && (
                    <>
                      Gỡ <strong>{empBefore?.name ?? c.before.employee_id}</strong> khỏi đoạn{" "}
                      <span className="tabular">{fmtRange(c.before.starts_at, c.before.ends_at)}</span>
                    </>
                  )}
                  {c.type === "added" && c.after && (
                    <>
                      Phân công <strong>{empAfter?.name ?? c.after.employee_id}</strong>
                      {empAfterTeam ? ` (tổ gốc ${empAfterTeam})` : ""} đoạn{" "}
                      <span className="tabular">{fmtRange(c.after.starts_at, c.after.ends_at)}</span>
                    </>
                  )}
                  {c.type === "modified" && c.before && c.after && (
                    <>
                      <strong>{empBefore?.name ?? c.before.employee_id}</strong> (
                      {fmtHourRange(c.before.starts_at, c.before.ends_at)}) →{" "}
                      <strong>{empAfter?.name ?? c.after.employee_id}</strong> (
                      {fmtHourRange(c.after.starts_at, c.after.ends_at)})
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })
      )}
    </section>
  );
}

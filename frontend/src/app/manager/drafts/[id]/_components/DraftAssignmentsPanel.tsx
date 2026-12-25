"use client";

import { AlertTriangle, Lock, Plus, Send, Trash2, UserPlus } from "lucide-react";
import { shiftLabel } from "@/lib/api";
import { fmtHourRange, fmtMinutes, fmtRange } from "@/lib/time";
import type { Assignment, Draft, Employee, Position, Requirement, Shift, Team } from "@/lib/types";
import { Badge } from "@/components/ui";
import { CONSENT_BADGE } from "./draftBadges";

export interface DraftAssignmentsPanelProps {
  draft: Draft;
  relevantReqs: Requirement[];
  shiftMap: Map<string, Shift>;
  posMap: Map<string, Position>;
  teamMap: Map<string, Team>;
  empMap: Map<string, Employee>;
  rejectedCandidates: { employee_id: string; reasons: string[] }[];
  busy: boolean;
  onOpenEditor: (
    req: Requirement,
    shift: Shift,
    existing: Assignment | null,
    starts_at: string,
    ends_at: string,
  ) => void;
  onSendConsents: (assignmentIds: string[]) => void;
  onRemoveAssignment: (assignment: Assignment) => void;
}

export function DraftAssignmentsPanel({
  draft,
  relevantReqs,
  shiftMap,
  posMap,
  teamMap,
  empMap,
  rejectedCandidates,
  busy,
  onOpenEditor,
  onSendConsents,
  onRemoveAssignment,
}: DraftAssignmentsPanelProps) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {relevantReqs.map((req) => {
        const shift = shiftMap.get(req.shift_id);
        if (!shift) return null;
        const pos = posMap.get(req.position_id);
        const tm = teamMap.get(req.team_id);
        const asgs = draft.assignments
          .filter((a) => a.requirement_id === req.id)
          .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
        const shs = draft.shortages.filter((s) => s.requirement_id === req.id);
        const locked = Date.parse(shift.starts_at) <= Date.now();
        const roleNoun =
          pos?.code === "MAINTENANCE" ? "kỹ thuật viên" : (pos?.name?.toLowerCase() ?? "nhân sự");

        return (
          <section key={req.id} className="panel">
            <div className="panel-head">
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong>
                    {shiftLabel(shift.shift_code ?? shift.starts_at, shift.shift_type)} · {pos?.name ?? "Vị trí"}
                  </strong>
                  <span className="tabular" style={{ fontSize: 13, color: "var(--text-2)" }}>
                    {fmtRange(shift.starts_at, shift.ends_at)}
                  </span>
                  <Badge tone="neutral">
                    {tm ? `${tm.name} · ` : ""}Định biên {req.required_count}
                  </Badge>
                  {locked && (
                    <Badge tone="neutral">
                      <Lock size={11} /> Đã khóa
                    </Badge>
                  )}
                  {shs.length === 0 ? <Badge tone="ok">Đủ người</Badge> : <Badge tone="danger">Thiếu người</Badge>}
                </div>
              </div>

              {!locked && (
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={busy}
                  onClick={() => onOpenEditor(req, shift, null, shift.starts_at, shift.ends_at)}
                >
                  <Plus size={14} /> Thêm phân công
                </button>
              )}
            </div>

            {shs.map((s, idx) => (
              <div key={`sh-${idx}`} className="panel-row" style={{ background: "var(--danger-bg)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <AlertTriangle size={16} color="var(--danger)" />
                  <div>
                    <div style={{ fontWeight: 650, color: "var(--danger)" }}>
                      Thiếu {s.missing_count} {roleNoun} từ{" "}
                      <span className="tabular">{fmtHourRange(s.starts_at, s.ends_at).replace("–", " đến ")}</span>
                    </div>
                    <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)" }}>
                      {fmtRange(s.starts_at, s.ends_at)}
                    </div>
                  </div>
                </div>
                {!locked && (
                  <button
                    type="button"
                    className="btn btn--primary btn--sm"
                    disabled={busy}
                    onClick={() => onOpenEditor(req, shift, null, s.starts_at, s.ends_at)}
                  >
                    <UserPlus size={14} /> Chọn người cho đoạn này
                  </button>
                )}
              </div>
            ))}

            {asgs.map((a) => {
              const emp = empMap.get(a.employee_id);
              const isSplit = a.starts_at !== shift.starts_at || a.ends_at !== shift.ends_at;
              const consentMeta = CONSENT_BADGE[a.consent_status] ?? CONSENT_BADGE.not_required;
              const metaParts = [emp?.code, teamMap.get(emp?.team_id ?? "")?.name].filter(Boolean).join(" · ");
              return (
                <div key={a.id} className="panel-row">
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong>{emp?.name ?? a.employee_id}</strong>
                      {metaParts && (
                        <span className="mono" style={{ fontSize: 12, color: "var(--text-3)" }}>
                          {metaParts}
                        </span>
                      )}
                      {isSplit ? (
                        <Badge tone="accent">Chia ca: {fmtHourRange(a.starts_at, a.ends_at)}</Badge>
                      ) : (
                        <Badge tone="neutral">Nguyên ca</Badge>
                      )}
                      {a.kind === "transfer" && <Badge tone="accent">Điều chuyển tạm thời</Badge>}
                      {a.overtime_minutes > 0 && (
                        <>
                          <Badge tone="warn">Làm thêm {fmtMinutes(a.overtime_minutes)}</Badge>
                          <Badge tone={consentMeta.tone}>{consentMeta.label}</Badge>
                        </>
                      )}
                    </div>
                    <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)" }}>
                      {fmtRange(a.starts_at, a.ends_at)}
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {a.overtime_minutes > 0 &&
                      (a.consent_status === "not_requested" || a.consent_status === "rejected") && (
                        <button
                          type="button"
                          className="btn btn--primary btn--sm"
                          disabled={busy}
                          onClick={() => onSendConsents([a.id])}
                        >
                          <Send size={13} /> Gửi yêu cầu đồng ý
                        </button>
                      )}
                    {!a.locked && (
                      <>
                        <button
                          type="button"
                          className="btn btn--secondary btn--sm"
                          disabled={busy}
                          onClick={() => onOpenEditor(req, shift, a, a.starts_at, a.ends_at)}
                        >
                          Đổi người
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          disabled={busy}
                          onClick={() => onRemoveAssignment(a)}
                          aria-label="Bỏ phân công"
                        >
                          <Trash2 size={14} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </section>
        );
      })}

      {rejectedCandidates.length > 0 && (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Ứng viên không phù hợp</h2>
            </div>
          </div>
          {rejectedCandidates.map((rc) => {
            const emp = empMap.get(rc.employee_id);
            return (
              <div key={rc.employee_id} className="panel-row">
                <div>
                  <strong>
                    {emp?.name ?? rc.employee_id}{" "}
                    <span className="mono" style={{ fontSize: 12, color: "var(--text-3)" }}>
                      {emp?.code}
                    </span>
                  </strong>
                  <div style={{ fontSize: 13, color: "var(--text-2)", marginTop: 2 }}>
                    {rc.reasons.join(" · ")}
                  </div>
                </div>
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}

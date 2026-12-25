"use client";

import Link from "next/link";
import { AlertTriangle, ArrowRight, Lock } from "lucide-react";
import type { Draft, Employee, LeaveRequest, Position, ScheduleVersion, Shift, Team } from "@/lib/types";
import { fmtHourRange, fmtMinutes, fmtRange } from "@/lib/time";
import { Badge, Drawer } from "@/components/ui";
import { deriveRequirementTeamNames, resolveShiftKind } from "./shiftHelpers";

export interface ShiftDetailDrawerProps {
  openShift: Shift | null;
  source: ScheduleVersion | Draft | null | undefined;
  activeDraft: Draft | null;
  canDraft: boolean;
  busy: boolean;
  posMap: Map<string, Position>;
  teamMap: Map<string, Team>;
  empMap: Map<string, Employee>;
  leaves: LeaveRequest[];
  onClose: () => void;
  onCreateDraft: () => void;
}

export function ShiftDetailDrawer({
  openShift,
  source,
  activeDraft,
  canDraft,
  busy,
  posMap,
  teamMap,
  empMap,
  leaves,
  onClose,
  onCreateDraft,
}: ShiftDetailDrawerProps) {
  const openKind = openShift ? resolveShiftKind(openShift) : null;

  return (
    <Drawer
      open={!!openShift}
      onClose={onClose}
      title={openShift && openKind ? `${openKind.label} (${openKind.code}) · ${openShift.code}` : ""}
      subtitle={openShift ? fmtRange(openShift.starts_at, openShift.ends_at) : ""}
      footer={
        openShift && (
          <>
            <button type="button" className="btn btn--secondary btn--sm" onClick={onClose}>
              Đóng
            </button>
            {canDraft &&
              (activeDraft ? (
                <Link href={`/manager/drafts/${activeDraft.id}`} className="btn btn--primary btn--sm">
                  Mở trong bản nháp <ArrowRight size={14} />
                </Link>
              ) : (
                <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={onCreateDraft}>
                  Tạo bản nháp chỉnh sửa
                </button>
              ))}
          </>
        )
      }
    >
      {openShift && source && (
        <>
          {Date.parse(openShift.starts_at) <= Date.now() && (
            <div className="banner banner--info">
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Lock size={15} />
                <span>Ca này đã bắt đầu và đang ở trạng thái khóa khi tái lập lịch.</span>
              </div>
            </div>
          )}

          {source.shortages.filter((s) => s.shift_id === openShift.id).length > 0 && (
            <div className="banner banner--danger">
              <div style={{ display: "flex", gap: 8 }}>
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <div style={{ fontWeight: 650 }}>Khoảng thiếu nhân sự</div>
                  {source.shortages
                    .filter((s) => s.shift_id === openShift.id)
                    .map((s, i) => (
                      <div key={i} style={{ marginTop: 2 }}>
                        Thiếu <strong>{s.missing_count}</strong>{" "}
                        {posMap.get(s.position_id)?.name?.toLowerCase() ?? "nhân sự"} từ{" "}
                        <span className="tabular">{fmtHourRange(s.starts_at, s.ends_at).replace("–", " đến ")}</span>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {source.requirements
              .filter((r) => r.shift_id === openShift.id)
              .map((req) => {
                const pos = posMap.get(req.position_id);
                const asgs = source.assignments.filter((a) => a.requirement_id === req.id);
                const teamNames = deriveRequirementTeamNames(req, asgs, teamMap, empMap);
                return (
                  <div
                    key={req.id}
                    className="panel"
                    style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}
                  >
                    <div className="panel-head" style={{ padding: "12px 16px" }}>
                      <div>
                        <div style={{ fontWeight: 650, fontSize: 14 }}>{pos?.name ?? "Vị trí"}</div>
                        <div style={{ fontSize: 12, color: "var(--text-3)" }}>
                          {teamNames ? `Phụ trách: ${teamNames} · ` : ""}Định biên: {req.required_count} người
                        </div>
                      </div>
                      <Badge tone="neutral">{asgs.length} phân công</Badge>
                    </div>
                    {asgs.length === 0 ? (
                      <div className="panel-body" style={{ padding: "12px 16px", fontSize: 13, color: "var(--danger)" }}>
                        Chưa có người được phân công.
                      </div>
                    ) : (
                      asgs.map((a) => {
                        const emp = empMap.get(a.employee_id);
                        const isSplit = a.starts_at !== openShift.starts_at || a.ends_at !== openShift.ends_at;
                        return (
                          <div key={a.id} className="panel-row" style={{ padding: "11px 16px" }}>
                            <div>
                              <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                                {emp?.name ?? a.employee_id}{" "}
                                <span className="mono" style={{ fontSize: 12, color: "var(--text-3)" }}>
                                  {emp?.code}
                                </span>
                              </div>
                              <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)" }}>
                                {fmtRange(a.starts_at, a.ends_at)}
                              </div>
                            </div>
                            <div style={{ display: "flex", gap: 5, flexWrap: "wrap", justifyContent: "flex-end" }}>
                              {isSplit && <Badge tone="accent">Chia ca</Badge>}
                              {a.overtime_minutes > 0 && (
                                <Badge tone={a.consent_status === "approved" ? "ok" : "warn"}>
                                  OT {fmtMinutes(a.overtime_minutes)}
                                </Badge>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                );
              })}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 650, color: "var(--text-3)", textTransform: "uppercase" }}>
              Đơn nghỉ liên quan
            </div>
            {leaves.length === 0 ? (
              <div style={{ fontSize: 13, color: "var(--text-3)" }}>Không có đơn nghỉ trùng ca này.</div>
            ) : (
              leaves.map((l) => (
                <div
                  key={l.id}
                  className="panel"
                  style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}
                >
                  <div className="panel-row" style={{ padding: "12px 16px" }}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                        {empMap.get(l.employee_id)?.name ?? l.employee_id} ·{" "}
                        <Badge tone={l.status === "pending" ? "warn" : "ok"}>
                          {l.status === "pending" ? "Chờ duyệt" : "Đã duyệt"}
                        </Badge>
                      </div>
                      <div style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 2 }}>
                        {fmtRange(l.starts_at, l.ends_at)} · {l.reason}
                      </div>
                    </div>
                    <Link href={`/manager/requests?tab=leave&id=${l.id}`} className="btn btn--secondary btn--sm">
                      Mở đơn
                    </Link>
                  </div>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </Drawer>
  );
}

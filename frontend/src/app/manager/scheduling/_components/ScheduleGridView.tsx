"use client";

import { Lock, Moon, Sun, Sunset } from "lucide-react";
import type { Draft, Employee, LeaveRequest, ScheduleVersion, Shift, Team } from "@/lib/types";
import { dowShort, fmtRange } from "@/lib/time";
import { Badge } from "@/components/ui";
import { deriveShiftTeamLabel, requirementHasTeam, resolveShiftKind } from "./shiftHelpers";

export interface ScheduleGridViewProps {
  days: string[];
  shiftsByDay: Map<string, Shift[]>;
  source: ScheduleVersion | Draft | null | undefined;
  teamFilter: string;
  posFilter: string;
  teamMap: Map<string, Team>;
  empMap: Map<string, Employee>;
  moduleNames: Map<string, string>;
  shiftLeaves: (shift: Shift) => LeaveRequest[];
  onOpenShift: (shiftId: string) => void;
}

export function ScheduleGridView({
  days,
  shiftsByDay,
  source,
  teamFilter,
  posFilter,
  teamMap,
  empMap,
  moduleNames,
  shiftLeaves,
  onOpenShift,
}: ScheduleGridViewProps) {
  const allAsgs = source?.assignments ?? [];

  return (
    <div className="week-grid">
      {days.map((day, idx) => {
        const dayShifts = shiftsByDay.get(day) ?? [];
        const [, m, d] = day.split("-");
        return (
          <div key={day} className="week-col">
            <div className="week-col__head">
              <span style={{ fontWeight: 650, fontSize: 13 }}>{dowShort(idx + 1)}</span>
              <span className="tabular" style={{ fontSize: 12, color: "var(--text-3)" }}>
                {d}/{m}
              </span>
            </div>
            <div className="week-col__body">
              {dayShifts.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--text-4)", padding: "8px 4px" }}>
                  Không có ca phù hợp bộ lọc
                </div>
              ) : (
                dayShifts.map((shift) => {
                  const kind = resolveShiftKind(shift);
                  const reqs = (source?.requirements ?? []).filter(
                    (r) =>
                      r.shift_id === shift.id &&
                      (!teamFilter || requirementHasTeam(r, allAsgs, empMap, teamFilter)) &&
                      (!posFilter || r.position_id === posFilter),
                  );
                  const reqIds = new Set(reqs.map((r) => r.id));
                  const asgs = allAsgs.filter((a) => reqIds.has(a.requirement_id));
                  const shs = (source?.shortages ?? []).filter(
                    (s) => s.shift_id === shift.id && (!posFilter || s.position_id === posFilter),
                  );
                  const need = reqs.reduce((n, r) => n + r.required_count, 0);
                  const teamLabel = deriveShiftTeamLabel(reqs, asgs, teamMap, empMap);
                  const hasPendingLeave = shiftLeaves(shift).some((l) => l.status === "pending");
                  const locked = Date.parse(shift.starts_at) <= Date.now();
                  const shiftTone = kind.code === "M" ? "ok" : kind.code === "A" ? "accent" : "dark";
                  const ShiftIcon = kind.code === "N" ? Moon : kind.code === "A" ? Sunset : Sun;

                  return (
                    <button
                      key={shift.id}
                      type="button"
                      className={`shift-tile ${kind.code === "N" ? "shift-tile--night" : ""} ${
                        shs.length > 0 ? "shift-tile--short" : ""
                      }`}
                      onClick={() => onOpenShift(shift.id)}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <Badge tone={shiftTone}>
                          <ShiftIcon size={12} />
                          {kind.label} ({kind.code})
                        </Badge>
                        <span className="mono" style={{ fontSize: 11, color: "var(--text-3)" }}>
                          {shift.module_id ? moduleNames.get(shift.module_id) ?? "Module" : "Chưa gán module"}
                          {teamLabel ? ` · Tổ ${teamLabel}` : ""}
                        </span>
                      </div>

                      <div className="tabular" style={{ fontSize: 11.5, color: "var(--text-2)" }}>
                        {fmtRange(shift.starts_at, shift.ends_at)}
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap", marginTop: 2 }}>
                        <Badge tone={shs.length > 0 ? "danger" : "ok"}>
                          {asgs.length}/{need} lượt
                        </Badge>
                        {hasPendingLeave && <Badge tone="warn">Có đơn nghỉ</Badge>}
                        {locked && (
                          <Badge tone="neutral">
                            <Lock size={10} /> Khóa
                          </Badge>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

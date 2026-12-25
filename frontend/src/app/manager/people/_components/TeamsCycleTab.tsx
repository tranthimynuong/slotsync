"use client";

import { ArrowRight, Users } from "lucide-react";
import { Badge } from "@/components/ui";
import { dowShort, fmtYmd } from "@/lib/time";
import type { Team } from "@/lib/types";

interface TeamsCycleTabProps {
  teams: Team[];
  onDrillTeam: (teamId: string) => void;
}

export function TeamsCycleTab({ teams, onDrillTeam }: TeamsCycleTabProps) {
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Danh sách tổ và chu kỳ luân phiên 8 ngày (2M–2A–2N–2O)</h2>
        </div>
      </div>
      {teams.map((t) => (
        <div key={t.id} className="panel-row">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <strong>{t.name}</strong>
              <Badge tone="neutral">
                <Users size={12} /> {t.member_count ?? 0} nhân sự
              </Badge>
              <Badge tone={t.first_phase === "day" ? "ok" : "accent"}>
                Chu kỳ 3 ca 8h (2M–2A–2N–2O)
              </Badge>
            </div>
            <div style={{ fontSize: 13, color: "var(--text-2)", marginTop: 4 }}>
              Bắt đầu chu kỳ (thứ Hai): <span className="tabular">{fmtYmd(t.cycle_start)}</span> · Ngày
              làm mặc định: <strong>{t.work_days.map(dowShort).join(", ")}</strong>
            </div>
          </div>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => onDrillTeam(t.id)}
          >
            Xem nhân sự <ArrowRight size={13} />
          </button>
        </div>
      ))}
    </section>
  );
}

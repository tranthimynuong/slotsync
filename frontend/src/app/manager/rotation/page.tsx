"use client";

import React, { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { api } from "@/lib/api";
import type { Team } from "@/lib/types";
import { addDays, dowShort, weekLabel, weekStartOf } from "@/lib/time";
import { Badge, ErrorPanel, LoadingPanel } from "@/components/ui";

function teamPhase(team: Team, weekStart: string): "day" | "night" {
  const anchor = new Date(`${team.cycle_start}T00:00:00Z`).getTime();
  const target = new Date(`${weekStart}T00:00:00Z`).getTime();
  const diffWeeks = Math.floor((target - anchor) / (7 * 86_400_000));
  const blockIdx = Math.floor((((diffWeeks % 6) + 6) % 6) / 3);
  if (blockIdx === 0) return team.first_phase;
  return team.first_phase === "day" ? "night" : "day";
}

export default function RotationPreviewPage() {
  const [teams, setTeams] = useState<Team[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .teams()
      .then((r) => setTeams(r.items))
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, []);

  const base = weekStartOf(new Date());
  const weeks = Array.from({ length: 6 }, (_, i) => addDays(base, i * 7));

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Chu kỳ xoay ca</div>
          <h1 className="page-title">Xem trước chu kỳ 6 tuần</h1>
        </div>
      </div>

      {error && <ErrorPanel message={error} />}
      {loading ? (
        <LoadingPanel rows={4} />
      ) : (
        <section className="panel">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Tổ</th>
                  <th>Ngày làm</th>
                  {weeks.map((w, i) => (
                    <th key={w} className="tabular">
                      Tuần +{i}
                      <div style={{ fontSize: 11, fontWeight: 400, color: "var(--text-3)" }}>{weekLabel(w)}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {teams.map((t) => (
                  <tr key={t.id}>
                    <td><strong>{t.name}</strong></td>
                    <td style={{ fontSize: 12.5, color: "var(--text-2)" }}>{t.work_days.map(dowShort).join(", ")}</td>
                    {weeks.map((w) => {
                      const phase = teamPhase(t, w);
                      return (
                        <td key={w}>
                          <Badge tone={phase === "night" ? "accent" : "ok"}>
                            {phase === "night" ? <Moon size={11} /> : <Sun size={11} />}
                            {phase === "night" ? "Ca đêm" : "Ca ngày"}
                          </Badge>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

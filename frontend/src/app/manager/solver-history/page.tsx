"use client";

import React, { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { SolverRun } from "@/lib/types";
import { fmtDateTime, weekLabel } from "@/lib/time";
import { Badge, ErrorPanel, LoadingPanel } from "@/components/ui";

export default function SolverHistoryPage() {
  const [runs, setRuns] = useState<SolverRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .solverRuns()
      .then((r) => setRuns(r.items))
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, []);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Bổ sung sau luồng chính</div>
          <h1 className="page-title">Lịch sử tối ưu CP-SAT</h1>
          <p className="page-sub">
            Theo dõi trạng thái bộ giải, thời gian chạy và các chỉ số mục tiêu: phút-người thiếu, nguyện vọng đáp ứng, lệch tổ/chu kỳ và phân công thay đổi.
          </p>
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
                  <th>Thời điểm</th>
                  <th>Tuần</th>
                  <th>Trạng thái</th>
                  <th>Thời gian chạy</th>
                  <th>Phút-người thiếu</th>
                  <th>Nguyện vọng</th>
                  <th>Lệch tổ/chu kỳ</th>
                  <th>Thay đổi</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="tabular">{fmtDateTime(r.ran_at)}</td>
                    <td className="tabular">{weekLabel(r.week_start)}</td>
                    <td>
                      <Badge tone={r.solver_status === "OPTIMAL" ? "ok" : r.solver_status === "FEASIBLE" ? "accent" : "danger"}>
                        {r.solver_status}
                      </Badge>
                    </td>
                    <td className="tabular">{(r.elapsed_ms / 1000).toFixed(2)}s</td>
                    <td className="tabular">{r.objective_metrics?.shortage_person_minutes ?? "–"}</td>
                    <td className="tabular">{r.objective_metrics?.preferences_satisfied ?? "–"}</td>
                    <td className="tabular">{r.objective_metrics?.off_team_or_rotation_assignments ?? "–"}</td>
                    <td className="tabular">{r.objective_metrics?.changed_assignments ?? "–"}</td>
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

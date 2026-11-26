"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Check } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Employee, TimesheetRow } from "@/lib/types";
import { fmtHourRange, fmtMinutes, fmtRange, minutesBetween, weekStartOf } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel, WeekNavigator } from "@/components/ui";

export default function TimesheetsPage() {
  const { toast } = useAuth();
  const [weekStart, setWeekStart] = useState(() => weekStartOf(new Date()));
  const [rows, setRows] = useState<TimesheetRow[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ts, em] = await Promise.all([api.timesheets(weekStart), api.employees()]);
      setRows(ts.items);
      setEmployees(em.items);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [weekStart]);

  useEffect(() => {
    load();
  }, [load]);

  const empName = (id: string) => employees.find((e) => e.id === id)?.name ?? id;

  const approveRow = (id: string) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, status: "approved" } : r)));
    toast("Đã duyệt công cho đoạn ca.", "success");
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Giai đoạn sau · Mở rộng sau MVP</div>
          <h1 className="page-title">Đối soát chấm công</h1>
          <p className="page-sub">
            So sánh giờ được phân công với giờ vào/ra thực tế theo từng người và từng đoạn ca; điều chỉnh giờ làm thêm được công nhận và duyệt công.
          </p>
        </div>
        <div className="page-actions">
          <WeekNavigator weekStart={weekStart} onChange={setWeekStart} />
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={5} />
      ) : rows.length === 0 ? (
        <EmptyPanel
          title="Chưa có dữ liệu chấm công cho tuần này"
          description="Đối soát chấm công chỉ hiển thị các ca đã kết thúc trong tuần đã công bố."
        />
      ) : (
        <section className="panel">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Nhân viên</th>
                  <th>Giờ phân công</th>
                  <th>Vào / Ra thực tế</th>
                  <th>Giờ thực tế</th>
                  <th>OT công nhận</th>
                  <th>Trạng thái</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const actualMins = r.actual_in && r.actual_out ? minutesBetween(r.actual_in, r.actual_out) : null;
                  const plannedMins = minutesBetween(r.planned_start, r.planned_end);
                  const diffMins = actualMins !== null ? actualMins - plannedMins : null;
                  return (
                    <tr key={r.id}>
                      <td><strong>{empName(r.employee_id)}</strong></td>
                      <td className="tabular">{fmtRange(r.planned_start, r.planned_end)}</td>
                      <td className="tabular">
                        {r.actual_in && r.actual_out
                          ? fmtHourRange(r.actual_in, r.actual_out)
                          : r.actual_in
                            ? `${fmtHourRange(r.actual_in, r.actual_in).slice(0, 5)} – Thiếu giờ ra`
                            : "Thiếu giờ vào/ra"}
                      </td>
                      <td className="tabular">
                        {actualMins !== null ? (
                          <>
                            {fmtMinutes(actualMins)}
                            {diffMins !== 0 && (
                              <span style={{ fontSize: 12, color: "var(--heat)", marginLeft: 6 }}>
                                ({diffMins! > 0 ? "+" : ""}{diffMins}p)
                              </span>
                            )}
                          </>
                        ) : (
                          "–"
                        )}
                      </td>
                      <td>
                        <input
                          type="number"
                          min={0}
                          step={15}
                          className="input tabular"
                          style={{ width: 92, minHeight: 32 }}
                          value={r.overtime_approved_minutes}
                          disabled={r.status === "approved"}
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((x) => (x.id === r.id ? { ...x, overtime_approved_minutes: Number(e.target.value) } : x)),
                            )
                          }
                        />
                      </td>
                      <td>
                        <Badge
                          tone={
                            r.status === "approved"
                              ? "ok"
                              : r.status === "missing_punch"
                                ? "danger"
                                : r.status === "deviation"
                                  ? "warn"
                                  : "neutral"
                          }
                        >
                          {r.status === "approved"
                            ? "Đã duyệt công"
                            : r.status === "missing_punch"
                              ? "Thiếu giờ vào/ra"
                              : r.status === "deviation"
                                ? "Chênh lệch giờ"
                                : "Khớp giờ"}
                        </Badge>
                      </td>
                      <td>
                        {r.status !== "approved" && (
                          <button type="button" className="btn btn--secondary btn--sm" onClick={() => approveRow(r.id)}>
                            <Check size={13} /> Duyệt công
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

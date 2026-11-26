"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CalendarCheck, CalendarClock, Moon, Sun } from "lucide-react";
import { api } from "@/lib/api";
import type { MyAssignment, MySchedule } from "@/lib/types";
import { addDays, fmtDateTime, fmtHourRange, fmtMinutes, fmtRange, weekStartOf } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel, WeekNavigator } from "@/components/ui";

function EmployeeScheduleContent() {
  const params = useSearchParams();
  const [weekStart, setWeekStart] = useState(() => params.get("week") || addDays(weekStartOf(new Date()), 7));
  const [schedule, setSchedule] = useState<(MySchedule & { version_number?: number; published_at?: string }) | null>(null);
  const [upcoming, setUpcoming] = useState<MyAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sc, up] = await Promise.all([api.mySchedule(weekStart), api.myUpcoming()]);
      setSchedule(sc);
      setUpcoming(up.items);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [weekStart]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">
            <span className="live-dot" /> Lịch cá nhân đã công bố
          </div>
          <h1 className="page-title">Lịch của tôi</h1>
          <p className="page-sub">
            Chỉ hiển thị các ca thuộc phiên bản lịch đã công bố. Đoạn qua nửa đêm luôn ghi đầy đủ ngày bắt đầu và ngày kết thúc.
          </p>
        </div>
        <div className="page-actions">
          <WeekNavigator weekStart={weekStart} onChange={setWeekStart} />
          <Link href="/employee/preferences" className="btn btn--secondary btn--sm">
            <CalendarCheck size={14} /> Nguyện vọng ca
          </Link>
          <Link href="/employee/leave" className="btn btn--primary btn--sm">
            <CalendarClock size={14} /> Gửi đơn nghỉ
          </Link>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {loading ? (
        <LoadingPanel rows={5} />
      ) : (
        <div className="grid-split">
          {/* Lịch tuần đang xem */}
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Phân công trong tuần</h2>
                <p className="panel-sub">
                  {schedule?.version_id
                    ? `Phiên bản ${schedule.version_number ?? 1} · Công bố lúc ${schedule.published_at ? fmtDateTime(schedule.published_at) : "–"}`
                    : "Tuần này chưa có lịch công bố"}
                </p>
              </div>
              <Badge tone={schedule?.version_id ? "ok" : "neutral"}>
                {schedule?.version_id ? `${schedule.assignments.length} ca` : "Chưa công bố"}
              </Badge>
            </div>

            {!schedule?.version_id ? (
              <div className="panel-body" style={{ padding: "36px 22px", textAlign: "center" }}>
                <div style={{ fontWeight: 650 }}>Tuần này chưa công bố lịch</div>
                <p style={{ fontSize: 13.5, color: "var(--text-2)", marginTop: 4 }}>
                  Bạn vẫn có thể đăng ký nguyện vọng ca cho tuần này trước khi quản lý lập lịch.
                </p>
                <div style={{ marginTop: 12 }}>
                  <Link href={`/employee/preferences?week=${weekStart}`} className="btn btn--secondary btn--sm">
                    Đăng ký nguyện vọng
                  </Link>
                </div>
              </div>
            ) : schedule.assignments.length === 0 ? (
              <div className="panel-body" style={{ padding: "36px 22px", textAlign: "center" }}>
                <div style={{ fontWeight: 650 }}>Tuần này bạn không có ca được phân công</div>
                <p style={{ fontSize: 13.5, color: "var(--text-2)", marginTop: 4 }}>
                  Lịch tuần đã công bố nhưng bạn không có phân công nào trong khoảng thời gian này.
                </p>
              </div>
            ) : (
              schedule.assignments.map((item) => {
                const a = item.assignment;
                const sh = item.shift;
                const isPartial = sh && (a.starts_at !== sh.starts_at || a.ends_at !== sh.ends_at);
                return (
                  <div key={a.id} className="panel-row">
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        {sh?.shift_type === "night" ? <Moon size={15} /> : <Sun size={15} />}
                        <strong>{item.position?.name ?? "Vị trí"}</strong>
                        <Badge tone={sh?.shift_type === "night" ? "accent" : "neutral"}>
                          {sh?.shift_type === "night" ? "Ca đêm" : "Ca ngày"}
                        </Badge>
                        {isPartial && <Badge tone="accent">Nhận một phần ca ({fmtHourRange(a.starts_at, a.ends_at)})</Badge>}
                        {a.overtime_minutes > 0 && <Badge tone="warn">Làm thêm {fmtMinutes(a.overtime_minutes)}</Badge>}
                      </div>
                      <div className="tabular" style={{ fontSize: 13.5, color: "var(--text-body)", marginTop: 4 }}>
                        {fmtRange(a.starts_at, a.ends_at)}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </section>

          {/* Ca sắp tới */}
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Ca sắp tới</h2>
                <p className="panel-sub">Tối đa 5 phân công gần nhất đã công bố.</p>
              </div>
            </div>
            {upcoming.length === 0 ? (
              <div className="panel-body" style={{ color: "var(--text-2)", fontSize: 13.5 }}>
                Hiện chưa có ca sắp tới nào.
              </div>
            ) : (
              upcoming.map((item) => (
                <div key={item.assignment.id} className="panel-row">
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                      {item.position?.name}{" "}
                      {item.assignment.overtime_minutes > 0 && (
                        <Badge tone="warn">OT {fmtMinutes(item.assignment.overtime_minutes)}</Badge>
                      )}
                    </div>
                    <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 2 }}>
                      {fmtRange(item.assignment.starts_at, item.assignment.ends_at)}
                    </div>
                  </div>
                </div>
              ))
            )}
          </section>
        </div>
      )}
    </>
  );
}

export default function EmployeeSchedulePage() {
  return (
    <Suspense fallback={<LoadingPanel rows={4} />}>
      <EmployeeScheduleContent />
    </Suspense>
  );
}

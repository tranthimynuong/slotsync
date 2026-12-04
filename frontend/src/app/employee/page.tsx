"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CalendarCheck, CalendarClock, Clock, MapPin, Moon, Sun } from "lucide-react";
import { api, type EmployeeAccrual, type Payslip } from "@/lib/api";
import type { MyAssignment, MySchedule } from "@/lib/types";
import { fmtDateTime, fmtDay, fmtHourRange, fmtMinutes, fmtRange, fmtTime, vnIso, weekDays, weekStartOf, ymdOf } from "@/lib/time";
import { Badge, ErrorPanel, LoadingPanel, WeekNavigator } from "@/components/ui";

function EmployeeScheduleContent() {
  const params = useSearchParams();
  const [weekStart, setWeekStart] = useState(() => params.get("week") || weekStartOf(new Date()));
  const [schedule, setSchedule] = useState<(MySchedule & { version_number?: number; published_at?: string }) | null>(null);
  const [upcoming, setUpcoming] = useState<MyAssignment[]>([]);
  const [accrual, setAccrual] = useState<EmployeeAccrual | null>(null);
  const [lastPayslip, setLastPayslip] = useState<Payslip | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sc, up, accrued, slips] = await Promise.all([
        api.mySchedule(weekStart), api.myUpcoming(), api.myAccrual().catch(() => null), api.listPayslips().catch(() => [] as Payslip[]),
      ]);
      setSchedule(sc);
      setUpcoming(up.items);
      setAccrual(accrued);
      setLastPayslip(slips[0] ?? null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [weekStart]);

  useEffect(() => {
    load();
  }, [load]);

  const stats = useMemo(() => {
    const list = schedule?.assignments ?? [];
    const totalMinutes = list.reduce((sum, item) => {
      const diff = (Date.parse(item.assignment.ends_at) - Date.parse(item.assignment.starts_at)) / 60000;
      return sum + Math.max(0, diff);
    }, 0);
    const otMinutes = list.reduce((sum, item) => sum + (item.assignment.overtime_minutes ?? 0), 0);
    const nightCount = new Set(list.filter((item) => item.shift?.shift_type === "night").map((item) => item.shift.id)).size;
    return {
      count: new Set(list.map((item) => item.shift?.id || item.assignment.id)).size,
      totalHours: Math.round((totalMinutes / 60) * 10) / 10,
      otMinutes,
      nightCount,
    };
  }, [schedule]);
  const days = useMemo(() => weekDays(weekStart).map((date) => {
    const items = (schedule?.assignments ?? []).filter((item) => ymdOf(item.assignment.starts_at) === date)
      .sort((a, b) => Date.parse(a.assignment.starts_at) - Date.parse(b.assignment.starts_at));
    const shifts: { first: MyAssignment; start: string; end: string; overtime: number }[] = [];
    for (const item of items) {
      const previous = shifts[shifts.length - 1];
      if (previous && previous.first.shift?.id === item.shift?.id && previous.first.position?.id === item.position?.id && previous.end === item.assignment.starts_at) {
        previous.end = item.assignment.ends_at;
        previous.overtime += item.assignment.overtime_minutes;
      } else {
        shifts.push({ first: item, start: item.assignment.starts_at, end: item.assignment.ends_at, overtime: item.assignment.overtime_minutes });
      }
    }
    return { date, shifts };
  }), [schedule, weekStart]);
  const today = ymdOf(new Date());
  const money = (amount: string) => `${Math.round(Number(amount)).toLocaleString("vi-VN")} đ`;
  const nextShift = upcoming[0] ? {
    ...upcoming[0],
    end: upcoming.reduce((end, item) => item.shift.id === upcoming[0].shift.id && item.assignment.starts_at === end ? item.assignment.ends_at : end, upcoming[0].assignment.ends_at),
  } : null;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Lịch cá nhân đã công bố</div>
          <h1 className="page-title">Lịch của tôi</h1>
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
        <>
          <section className="employee-hero" aria-label="Ca làm việc gần nhất">
            <div>
              <div className="employee-hero__eyebrow">CA LÀM VIỆC TIẾP THEO</div>
              <h2>{nextShift ? fmtRange(nextShift.assignment.starts_at, nextShift.end) : "Chưa có ca được công bố"}</h2>
              <p>{nextShift ? [nextShift.position?.name, nextShift.module_name].filter(Boolean).join(" · ") : "Xem lịch tuần để biết phân công của bạn."}</p>
            </div>
            <Link href="/employee/attendance" className="employee-hero__action"><Clock size={19} /> Check-in / Check-out</Link>
          </section>
          {/* Compact Bento KPI Row */}
          <section className="grid-3" aria-label="Tóm tắt tuần cá nhân">
            <div className="kpi-card kpi-card--highlight">
              <div className="kpi-label">
                <span>Số ca tuần này</span>
                <span className="mono" style={{ fontSize: 11.5, fontWeight: 600 }}>
                  {schedule?.version_id ? `v${schedule.version_number ?? 1}` : "Chưa công bố"}
                </span>
              </div>
              <div className="kpi-bottom">
                <span className="kpi-value">{stats.count}</span>
                <span className="kpi-meta">{stats.nightCount} ca đêm</span>
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>Tổng giờ dự kiến</span>
                <Clock size={14} style={{ color: "var(--text-3)" }} />
              </div>
              <div className="kpi-bottom">
                <span className="kpi-value">{stats.totalHours}h</span>
                <span className="kpi-meta">
                  {stats.otMinutes > 0 ? `Gồm ${fmtMinutes(stats.otMinutes)} OT` : "Không có làm thêm"}
                </span>
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>Lương cơ bản theo công đã ghi nhận</span>
                <Badge tone="neutral">Tạm tính</Badge>
              </div>
              <div className="kpi-bottom">
                <span className="kpi-value">{accrual?.base_accrued_vnd != null ? money(accrual.base_accrued_vnd) : "—"}</span>
                <span className="kpi-meta">{accrual?.base_accrued_vnd != null ? "Chưa gồm OT, phụ cấp, BH và thuế" : "Chờ HR đối soát công và lương"}</span>
              </div>
            </div>
          </section>

          <section className="employee-personal-summary" aria-label="Công và thu nhập cá nhân">
            <div><span>Đã ghi nhận tháng này</span><strong>{accrual?.recorded_minutes != null ? fmtMinutes(accrual.recorded_minutes) : "Chưa đối soát"}</strong><small>{accrual?.timesheet_status ? `Bảng công: ${accrual.timesheet_status}` : "Chưa mở kỳ công"}</small></div>
            <div><span>OT / Giờ đêm</span><strong>{accrual?.overtime_minutes != null ? `${fmtMinutes(accrual.overtime_minutes)} / ${fmtMinutes(accrual.night_minutes ?? 0)}` : "Chưa đối soát"}</strong><small>{accrual?.unresolved_anomalies ? `${accrual.unresolved_anomalies} ngoại lệ cần xử lý` : "Theo bảng công của HR"}</small></div>
            <div><span>Phiếu lương đã phát hành</span><strong>{lastPayslip ? money(lastPayslip.net_pay) : "Chưa có"}</strong><small>{lastPayslip ? `Thực nhận · ${lastPayslip.status}` : "Xem sau khi HR chốt lương"}</small></div>
          </section>
          <p className="employee-accrual-note">{accrual?.estimate_note || "Dữ liệu công và lương đang được cập nhật."} <Link href="/employee/attendance">Xem bảng công</Link> · <Link href="/employee/payslips">Xem phiếu lương</Link></p>

          <div className="employee-schedule-layout">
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
                  {schedule?.version_id ? `${stats.count} ca` : "Chưa công bố"}
                </Badge>
              </div>

              {!schedule?.version_id ? (
                <div className="panel-body" style={{ padding: "36px 22px", textAlign: "center" }}>
                  <div style={{ fontWeight: 600 }}>Tuần này chưa công bố lịch</div>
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
                  <div style={{ fontWeight: 600 }}>Tuần này bạn không có ca được phân công</div>
                  <p style={{ fontSize: 13.5, color: "var(--text-2)", marginTop: 4 }}>
                    Lịch tuần đã công bố nhưng bạn không có phân công nào trong khoảng thời gian này.
                  </p>
                </div>
              ) : (
                <div className="employee-week" role="list" aria-label="Lịch làm việc theo ngày">
                  {days.map(({ date, shifts }) => (
                    <section key={date} className={`employee-week__day ${date === today ? "employee-week__day--today" : ""}`} role="listitem" aria-label={fmtDay(vnIso(date, "12:00"))}>
                      <div className="employee-week__date"><span>{fmtDay(vnIso(date, "12:00"))}</span>{date === today && <span className="employee-week__today">Hôm nay</span>}</div>
                      <div className="employee-week__shifts">
                        {shifts.length === 0 ? <span className="employee-week__off">Không có ca</span> : shifts.map(({ first: item, start, end, overtime }) => {
                          const a = item.assignment;
                          const isNight = item.shift?.shift_type === "night";
                          const isPartial = Boolean(item.shift && (start !== item.shift.starts_at || end !== item.shift.ends_at));
                          return <article key={a.id} className={`employee-week__shift ${isNight ? "employee-week__shift--night" : ""}`}>
                            <div className="employee-week__time">{fmtTime(start)} <span>→</span> {fmtTime(end)}{ymdOf(end) !== date && <small>+1 ngày</small>}</div>
                            <div className="employee-week__position">{isNight ? <Moon size={15} /> : <Sun size={15} />}<strong>{item.position?.name || "Chưa có tên vị trí"}</strong></div>
                            {item.module_name && <div className="employee-week__module">{item.module_name}</div>}
                            <div className="employee-week__tags">
                              {isPartial && <span>Một phần ca · {fmtHourRange(start, end)}</span>}
                              {overtime > 0 && <span>OT {fmtMinutes(overtime)}</span>}
                            </div>
                          </article>;
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </section>

          </div>
        </>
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

"use client";

import { fmtVnd } from "@/lib/format";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CalendarCheck, CalendarClock, Clock, MapPin, Moon, Sun } from "lucide-react";
import { api, type EmployeeAccrual, type Payslip } from "@/lib/api";
import type { MyAssignment, MySchedule } from "@/lib/types";
import { fmtDateTime, fmtDay, fmtHourRange, fmtMinutes, fmtRange, fmtTime, shiftKindOf, vnIso, weekDays, weekStartOf, ymdOf } from "@/lib/time";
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
  const scheduleHealth = useMemo(() => {
    const assignments = [...(schedule?.assignments ?? [])].sort(
      (a, b) => Date.parse(a.assignment.starts_at) - Date.parse(b.assignment.starts_at),
    );
    const byDay = new Map<string, Set<string>>();
    const flag = (items: MyAssignment[], reason: string) => {
      for (const item of items) {
        const date = ymdOf(item.assignment.starts_at);
        const reasons = byDay.get(date) ?? new Set<string>();
        reasons.add(reason);
        byDay.set(date, reasons);
      }
    };
    const sessions: { items: MyAssignment[]; start: number; end: number; shiftId: string }[] = [];
    let unconfirmedOT = 0;
    for (const item of assignments) {
      const a = item.assignment;
      if (a.overtime_minutes > 0 || a.kind === "overtime") {
        flag([item], "Có OT");
        if (a.consent_status !== "approved") {
          unconfirmedOT += 1;
          flag([item], "OT chưa xác nhận");
        }
      }
      const start = Date.parse(a.starts_at);
      const end = Date.parse(a.ends_at);
      // BR03 exempts contiguous segments of the same shift, even across positions.
      // Overlapping segments stay separate so they still trigger a warning.
      const previous = [...sessions].reverse().find((session) => session.shiftId === item.shift?.id && session.end === start);
      if (previous) {
        previous.items.push(item);
        previous.end = end;
      } else {
        sessions.push({ items: [item], start, end, shiftId: item.shift?.id });
      }
    }
    let shortRest = 0;
    let overlaps = 0;
    for (let i = 0; i < sessions.length; i += 1) {
      for (let j = i + 1; j < sessions.length; j += 1) {
        const before = sessions[i];
        const after = sessions[j];
        const gap = after.start - before.end;
        if (gap >= 12 * 60 * 60 * 1000) break;
        if (gap < 0) {
          overlaps += 1;
          flag([...before.items, ...after.items], "Ca chồng chéo");
        } else {
          shortRest += 1;
          flag([...before.items, ...after.items], "Nghỉ giữa ca dưới 12h");
        }
      }
    }
    return { byDay, shortRest, overlaps, unconfirmedOT, hasWarnings: shortRest > 0 || overlaps > 0 || unconfirmedOT > 0 };
  }, [schedule]);
  const today = ymdOf(new Date());
  const tomorrow = ymdOf(new Date(Date.now() + 86_400_000));
  const money = fmtVnd;
  const nextShift = upcoming[0] ? {
    ...upcoming[0],
    end: upcoming.reduce((end, item) => item.shift.id === upcoming[0].shift.id && item.assignment.starts_at === end ? item.assignment.ends_at : end, upcoming[0].assignment.ends_at),
  } : null;
  const nextShiftDayTag = nextShift
    ? ymdOf(nextShift.assignment.starts_at) === today
      ? "Hôm nay"
      : ymdOf(nextShift.assignment.starts_at) === tomorrow
        ? "Ngày mai"
        : "Sắp tới"
    : null;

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
          <section className="emp-top-grid" aria-label="Ca tiếp theo và tổng hợp công lương">
            <div className="panel emp-next-card">
              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div className="emp-eyebrow">CA LÀM VIỆC TIẾP THEO</div>
                  {nextShiftDayTag && (
                    <Badge tone={nextShiftDayTag === "Hôm nay" ? "ok" : "accent"}>{nextShiftDayTag}</Badge>
                  )}
                </div>
                <h2 className="emp-next-time tabular">
                  {nextShift ? fmtRange(nextShift.assignment.starts_at, nextShift.end) : "Chưa có ca được công bố"}
                </h2>
                <p className="emp-next-meta">
                  {nextShift ? [nextShift.position?.name, nextShift.module_name].filter(Boolean).join(" · ") : "Xem lịch tuần để biết phân công của bạn."}
                </p>
              </div>
              <Link href="/employee/preferences" className="btn btn--primary">
                <CalendarCheck size={16} /> Cập nhật nguyện vọng ca
              </Link>
            </div>

            <div className="panel emp-summary-card" aria-label="Tóm tắt công và thu nhập">
              <div className="emp-summary-grid">
                <div>
                  <span>Số ca tuần này</span>
                  <strong className="tabular">{stats.count} ca</strong>
                  <small>{stats.nightCount} ca đêm · {schedule?.version_id ? `v${schedule.version_number ?? 1}` : "Chưa công bố"}</small>
                </div>
                <div>
                  <span>Tổng giờ dự kiến</span>
                  <strong className="tabular">{stats.totalHours}h</strong>
                  <small>{stats.otMinutes > 0 ? `Gồm ${fmtMinutes(stats.otMinutes)} OT` : "Không có làm thêm"}</small>
                </div>
                <div>
                  <span>Đã ghi nhận tháng</span>
                  <strong className="tabular">{accrual?.recorded_minutes != null ? fmtMinutes(accrual.recorded_minutes) : "—"}</strong>
                  <small>{accrual?.timesheet_status ? `Bảng công: ${accrual.timesheet_status}` : "Chưa mở kỳ công"}</small>
                </div>
                <div>
                  <span>OT / Giờ đêm</span>
                  <strong className="tabular">
                    {accrual?.overtime_minutes != null ? `${fmtMinutes(accrual.overtime_minutes)} / ${fmtMinutes(accrual.night_minutes ?? 0)}` : "—"}
                  </strong>
                  <small>{accrual?.unresolved_anomalies ? `${accrual.unresolved_anomalies} ngoại lệ` : "Theo bảng công HR"}</small>
                </div>
                <div>
                  <span>Lương tạm tính</span>
                  <strong className="tabular">{accrual?.base_accrued_vnd != null ? money(accrual.base_accrued_vnd) : "—"}</strong>
                  <small>Chưa gồm OT, phụ cấp</small>
                </div>
                <div>
                  <span>Phiếu lương gần nhất</span>
                  <strong className="tabular">{lastPayslip ? money(lastPayslip.net_pay) : "Chưa có"}</strong>
                  <small>{lastPayslip ? `Thực nhận · ${lastPayslip.status}` : "Chờ HR chốt lương"}</small>
                </div>
              </div>
              <div className="emp-summary-foot">
                <span>{accrual?.estimate_note || "Dữ liệu công và lương cập nhật theo bảng công."}</span>
                <span style={{ display: "inline-flex", gap: 12 }}>
                  <Link href="/employee/overtime">Đăng ký tăng ca</Link>
                  <Link href="/employee/payslips">Xem phiếu lương</Link>
                </span>
              </div>
            </div>
          </section>

          <style jsx>{`
            .emp-top-grid {
              display: grid;
              grid-template-columns: minmax(280px, 0.9fr) minmax(0, 1.4fr);
              gap: 16px;
              align-items: stretch;
            }
            .emp-next-card {
              padding: 20px 22px;
              display: flex;
              flex-direction: column;
              justify-content: space-between;
              gap: 18px;
              border-left: 3px solid var(--primary);
            }
            .emp-eyebrow {
              font-size: 11px;
              font-weight: 700;
              letter-spacing: 0.06em;
              color: var(--primary);
            }
            .emp-next-time {
              font-size: clamp(20px, 2vw, 25px);
              font-weight: 700;
              letter-spacing: -0.025em;
              line-height: 1.25;
              margin: 8px 0 6px;
              color: var(--text);
            }
            .emp-next-meta {
              font-size: 13px;
              color: var(--text-2);
            }
            .emp-summary-card {
              padding: 18px 22px;
              display: flex;
              flex-direction: column;
              justify-content: space-between;
              gap: 14px;
            }
            .emp-summary-grid {
              display: grid;
              grid-template-columns: repeat(3, minmax(0, 1fr));
              gap: 10px;
            }
            .emp-summary-grid > div {
              display: flex;
              flex-direction: column;
              gap: 3px;
              min-width: 0;
              padding: 11px 13px;
              border-radius: 10px;
              background: var(--surface-muted);
              border: 1px solid var(--hairline);
            }
            .emp-summary-grid span {
              font-size: 12px;
              color: var(--text-3);
              font-weight: 500;
            }
            .emp-summary-grid strong {
              font-size: clamp(17px, 1.6vw, 21px);
              font-weight: 700;
              letter-spacing: -0.02em;
              color: var(--text);
              line-height: 1.25;
            }
            .emp-summary-grid small {
              font-size: 11px;
              color: var(--text-3);
            }
            .emp-summary-foot {
              padding-top: 12px;
              border-top: 1px solid var(--hairline);
              display: flex;
              align-items: center;
              justify-content: space-between;
              gap: 10px;
              flex-wrap: wrap;
              font-size: 12px;
              color: var(--text-2);
            }
            .emp-summary-foot a {
              color: var(--primary);
              font-weight: 600;
            }
            .emp-health {
              margin: 16px 18px;
              padding: 14px 16px;
              border: 1px solid var(--hairline-strong);
              border-radius: var(--r-chip);
              background: var(--ok-bg);
            }
            .emp-health--warn { background: var(--heat-bg); }
            .emp-health--neutral { background: var(--surface-muted); }
            .emp-health :global(.badge) { max-width: 100%; white-space: normal; line-height: 1.6; }
            .employee-week__date { flex-wrap: wrap; }
            .emp-health p { margin-top: 5px; font-size: 12px; color: var(--text-2); line-height: 1.6; }
            .emp-health-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
            .emp-day-status { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
            .emp-day-warning {
              display: inline-flex;
              align-items: center;
              justify-content: center;
              width: 18px;
              height: 18px;
              border-radius: var(--r-pill);
              background: var(--heat-bg);
              color: var(--heat);
              font-weight: 800;
              font-size: 12px;
            }
            .emp-day-reasons { color: var(--heat); font-size: 11px; line-height: 1.5; }
            .emp-shift-kind {
              display: inline-flex;
              align-items: center;
              gap: 4px;
              margin-bottom: 8px;
              padding: 3px 6px;
              border-radius: var(--r-chip);
              color: var(--primary-soft-text);
              background: var(--primary-soft);
              font-size: 11px;
              font-weight: 700;
            }
            .emp-shift-kind--M { color: var(--ok); background: var(--ok-bg); }
            .emp-shift-kind--N { color: #ffffff; background: var(--text); }
            @media (max-width: 600px) {
              .emp-health { margin: 12px; padding: 12px; }
              .emp-health-actions :global(.btn) { width: 100%; justify-content: center; white-space: normal; }
            }
            @media (max-width: 960px) {
              .emp-top-grid {
                grid-template-columns: 1fr;
              }
            }
            @media (max-width: 600px) {
              .emp-summary-grid {
                grid-template-columns: repeat(2, minmax(0, 1fr));
              }
            }
          `}</style>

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

              <div
                className={`emp-health ${scheduleHealth.hasWarnings ? "emp-health--warn" : !schedule?.version_id || !stats.count ? "emp-health--neutral" : ""}`}
                role="status"
                aria-live="polite"
              >
                <Badge tone={scheduleHealth.hasWarnings ? "warn" : !schedule?.version_id || !stats.count ? "neutral" : "ok"}>
                  {scheduleHealth.hasWarnings
                    ? "Lịch tuần cần kiểm tra"
                    : !schedule?.version_id ? "Chưa có lịch để kiểm tra"
                    : !stats.count ? "Tuần này chưa có ca được phân công"
                    : "Lịch tuần hợp lệ · Đủ nghỉ 12h giữa các ca"}
                </Badge>
                {scheduleHealth.hasWarnings && <p className="tabular">
                  {[
                    scheduleHealth.shortRest > 0 && `${scheduleHealth.shortRest} cặp ca nghỉ dưới 12h`,
                    scheduleHealth.overlaps > 0 && `${scheduleHealth.overlaps} cặp phân công chồng chéo`,
                    scheduleHealth.unconfirmedOT > 0 && `${scheduleHealth.unconfirmedOT} phân công OT chưa xác nhận`,
                  ].filter(Boolean).join(" · ")}. Xem dấu ! trên các ngày liên quan và trao đổi với quản lý.
                </p>}
                {schedule?.version_id && stats.count > 0 && <p>
                  Kiểm tra từ các phân công trong tuần đang xem; chưa bao gồm ca ngoài tuần.
                </p>}
                <div className="emp-health-actions">
                  <Link href={`/employee/preferences?week=${weekStart}`} className="btn btn--secondary btn--sm">
                    <CalendarCheck size={14} /> Cập nhật nguyện vọng
                  </Link>
                  <Link href="/employee/leave" className="btn btn--secondary btn--sm">
                    <CalendarClock size={14} /> Đăng ký nghỉ phép
                  </Link>
                </div>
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
                      <div className="employee-week__date">
                        <span>{fmtDay(vnIso(date, "12:00"))}</span>
                        <span className="emp-day-status">
                          {date === today && <span className="employee-week__today">Hôm nay</span>}
                          {scheduleHealth.byDay.has(date) && <span
                            className="emp-day-warning"
                            role="img"
                            title={[...(scheduleHealth.byDay.get(date) ?? [])].join(" · ")}
                            aria-label={[...(scheduleHealth.byDay.get(date) ?? [])].join(" · ")}
                          >!</span>}
                        </span>
                      </div>
                      <div className="employee-week__shifts">
                        {scheduleHealth.byDay.has(date) && <p className="emp-day-reasons">
                          {[...(scheduleHealth.byDay.get(date) ?? [])].join(" · ")}
                        </p>}
                        {shifts.length === 0 ? <span className="employee-week__off">Không có ca</span> : shifts.map(({ first: item, start, end, overtime }) => {
                          const a = item.assignment;
                          const shiftKind = shiftKindOf(start, item.shift?.shift_type);
                          const isNight = shiftKind.code === "N";
                          const isPartial = Boolean(item.shift && (start !== item.shift.starts_at || end !== item.shift.ends_at));
                          return <article key={a.id} className={`employee-week__shift ${isNight ? "employee-week__shift--night" : ""}`}>
                            <div className={`emp-shift-kind emp-shift-kind--${shiftKind.code}`}>
                              {isNight ? <Moon size={12} /> : <Sun size={12} />}{shiftKind.code} · {shiftKind.label}
                            </div>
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

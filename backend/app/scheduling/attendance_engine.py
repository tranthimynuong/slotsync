"""Pure domain Attendance Reconciliation Engine (Section 3.7.1).

Handles:
- 12-hour shift break deduction (e.g., 60 min unpaid break inside 12h shift => max 660 worked minutes)
- Exact minute slicing across 00:00, 06:00, 22:00 (Asia/Ho_Chi_Minh), holidays, and per-employee weekly rest day
- Night work classification (22:00 -> 06:00 VN)
- Explicit OT classification: weekday / weekly rest day / holiday x day / night (no double counting)
- Anomaly detection: MISSING_CHECK_IN, MISSING_CHECK_OUT, UNSCHEDULED_WORK, LATE_ARRIVAL, EARLY_LEAVE
"""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta

from app.core.time import VN_TZ, to_vn


@dataclass(frozen=True)
class EmploymentTermRule:
    standard_daily_minutes: int = 480
    shift_break_minutes: int = 60
    max_regular_shift_minutes: int = 660
    weekly_rest_weekday: int = 7  # ISO weekday: 1=Mon .. 7=Sun
    is_paid_break: bool = False


@dataclass(frozen=True)
class ReconciledAttendance:
    scheduled_minutes: int
    break_minutes: int
    actual_worked_minutes: int
    regular_minutes: int
    night_minutes: int
    ot_weekday_minutes: int
    ot_weekend_minutes: int
    ot_holiday_minutes: int
    ot_night_weekday_minutes: int
    ot_night_weekend_minutes: int
    ot_night_holiday_minutes: int
    late_minutes: int
    early_leave_minutes: int
    anomaly_code: str | None


def _is_night_time(t: time) -> bool:
    return t >= time(22, 0) or t < time(6, 0)


def _slice_boundaries(
    start_vn: datetime,
    end_vn: datetime,
    extra_cuts: list[datetime] | None = None,
) -> list[tuple[datetime, datetime, date, bool]]:
    """Split [start_vn, end_vn) at 00:00, 06:00, 22:00 local time plus any extra cut points.

    Returns list of (seg_start, seg_end, local_date, is_night) with no minute counted twice.
    """
    if end_vn <= start_vn:
        return []
    extra = sorted({c for c in (extra_cuts or []) if start_vn < c < end_vn})
    slices: list[tuple[datetime, datetime, date, bool]] = []
    cursor = start_vn
    while cursor < end_vn:
        cur_date = cursor.date()
        candidates = [
            datetime.combine(cur_date, time(6, 0), tzinfo=VN_TZ),
            datetime.combine(cur_date, time(22, 0), tzinfo=VN_TZ),
            datetime.combine(cur_date + timedelta(days=1), time(0, 0), tzinfo=VN_TZ),
            *(c for c in extra if c > cursor),
        ]
        next_cut = min(c for c in candidates if c > cursor)
        seg_end = min(end_vn, next_cut)
        if seg_end > cursor:
            slices.append((cursor, seg_end, cur_date, _is_night_time(cursor.time())))
        cursor = seg_end
    return slices


def reconcile_shift_attendance(
    *,
    scheduled_start: datetime | None,
    scheduled_end: datetime | None,
    check_in: datetime | None,
    check_out: datetime | None,
    term: EmploymentTermRule,
    holidays: set[date],
    is_scheduled_ot: bool = False,
    ot_intervals: list[tuple[datetime, datetime]] | None = None,
    period_start: datetime | None = None,
    period_end: datetime | None = None,
) -> ReconciledAttendance:
    """Reconcile one shift/day attendance interval into exact payroll-ready minute buckets."""
    ps_vn = to_vn(period_start) if period_start is not None else None
    pe_vn = to_vn(period_end) if period_end is not None else None

    scheduled_minutes = 0
    if scheduled_start is not None and scheduled_end is not None and scheduled_end > scheduled_start:
        ss_clip = to_vn(scheduled_start)
        se_clip = to_vn(scheduled_end)
        if ps_vn is not None:
            ss_clip = max(ss_clip, ps_vn)
        if pe_vn is not None:
            se_clip = min(se_clip, pe_vn)
        if se_clip > ss_clip:
            scheduled_minutes = int((se_clip - ss_clip).total_seconds() // 60)

    # Missing punch detection — never auto-fill worked hours!
    if check_in is None and check_out is None:
        return ReconciledAttendance(
            scheduled_minutes=scheduled_minutes,
            break_minutes=0,
            actual_worked_minutes=0,
            regular_minutes=0,
            night_minutes=0,
            ot_weekday_minutes=0,
            ot_weekend_minutes=0,
            ot_holiday_minutes=0,
            ot_night_weekday_minutes=0,
            ot_night_weekend_minutes=0,
            ot_night_holiday_minutes=0,
            late_minutes=0,
            early_leave_minutes=0,
            anomaly_code="ABSENT_NO_PUNCH" if scheduled_minutes > 0 else None,
        )
    if check_in is None:
        return ReconciledAttendance(
            scheduled_minutes=scheduled_minutes, break_minutes=0, actual_worked_minutes=0,
            regular_minutes=0, night_minutes=0, ot_weekday_minutes=0, ot_weekend_minutes=0,
            ot_holiday_minutes=0, ot_night_weekday_minutes=0, ot_night_weekend_minutes=0,
            ot_night_holiday_minutes=0, late_minutes=0, early_leave_minutes=0,
            anomaly_code="MISSING_CHECK_IN",
        )
    if check_out is None or check_out <= check_in:
        return ReconciledAttendance(
            scheduled_minutes=scheduled_minutes, break_minutes=0, actual_worked_minutes=0,
            regular_minutes=0, night_minutes=0, ot_weekday_minutes=0, ot_weekend_minutes=0,
            ot_holiday_minutes=0, ot_night_weekday_minutes=0, ot_night_weekend_minutes=0,
            ot_night_holiday_minutes=0, late_minutes=0, early_leave_minutes=0,
            anomaly_code="MISSING_CHECK_OUT",
        )

    ci_vn = to_vn(check_in)
    co_vn = to_vn(check_out)

    # Evaluate lateness, early departure, and full-shift break BEFORE period clipping (#9).
    late_minutes = 0
    early_leave_minutes = 0
    anomaly_code: str | None = None
    if scheduled_start is not None and scheduled_end is not None:
        ss_vn = to_vn(scheduled_start)
        se_vn = to_vn(scheduled_end)
        if ci_vn > ss_vn:
            late_minutes = int((ci_vn - ss_vn).total_seconds() // 60)
        if co_vn < se_vn:
            early_leave_minutes = int((se_vn - co_vn).total_seconds() // 60)
        if late_minutes > 15:
            anomaly_code = "LATE_ARRIVAL"
        elif early_leave_minutes > 15:
            anomaly_code = "EARLY_LEAVE"
    else:
        anomaly_code = "UNSCHEDULED_WORK"

    # Check if shift overlaps period at all
    eff_start = max(ci_vn, ps_vn) if ps_vn is not None else ci_vn
    eff_end = min(co_vn, pe_vn) if pe_vn is not None else co_vn
    if eff_end <= eff_start:
        return ReconciledAttendance(
            scheduled_minutes=scheduled_minutes, break_minutes=0, actual_worked_minutes=0,
            regular_minutes=0, night_minutes=0, ot_weekday_minutes=0, ot_weekend_minutes=0,
            ot_holiday_minutes=0, ot_night_weekday_minutes=0, ot_night_weekend_minutes=0,
            ot_night_holiday_minutes=0, late_minutes=0, early_leave_minutes=0,
            anomaly_code=None,
        )

    gross_minutes = int((co_vn - ci_vn).total_seconds() // 60)
    # Apply 12h shift break deduction on full shift duration >= 360 min (6h+) if break is unpaid
    break_deduct = 0
    if not term.is_paid_break and term.shift_break_minutes > 0 and gross_minutes >= 360:
        break_deduct = min(term.shift_break_minutes, gross_minutes)

    ot_vn_intervals = [(to_vn(s), to_vn(e)) for s, e in (ot_intervals or []) if e > s]
    extra_cuts: list[datetime] = []
    if ps_vn is not None:
        extra_cuts.append(ps_vn)
    if pe_vn is not None:
        extra_cuts.append(pe_vn)
    for os_vn, oe_vn in ot_vn_intervals:
        extra_cuts.extend([os_vn, oe_vn])

    slices = _slice_boundaries(ci_vn, co_vn, extra_cuts=extra_cuts)
    remaining_break = break_deduct
    # Each slice: (s_start, s_end, local_day, is_night, in_period, is_ot_slice, minutes, break_taken)
    slice_data: list[list] = []
    for s_start, s_end, local_day, is_night in slices:
        m = int((s_end - s_start).total_seconds() // 60)
        in_period = (ps_vn is None or s_start >= ps_vn) and (pe_vn is None or s_end <= pe_vn)
        in_ot = is_scheduled_ot or any(os_vn <= s_start and s_end <= oe_vn for os_vn, oe_vn in ot_vn_intervals)
        slice_data.append([local_day, is_night, in_period, in_ot, m, 0])

    # First pass: deduct break from daytime slices of the full shift
    for item in slice_data:
        if not item[1] and remaining_break > 0:
            take = min(item[4], remaining_break)
            item[4] -= take
            item[5] += take
            remaining_break -= take
    # Second pass: if break still remains (pure night shift), deduct from night slices
    if remaining_break > 0:
        for item in slice_data:
            if remaining_break > 0:
                take = min(item[4], remaining_break)
                item[4] -= take
                item[5] += take
                remaining_break -= take

    period_break_deduct = sum(item[5] for item in slice_data if item[2])
    actual_worked = sum(item[4] for item in slice_data if item[2])
    regular_budget = 0 if is_scheduled_ot else term.max_regular_shift_minutes

    regular_minutes = 0
    night_minutes = 0
    ot_weekday = 0
    ot_weekend = 0
    ot_holiday = 0
    ot_night_weekday = 0
    ot_night_weekend = 0
    ot_night_holiday = 0

    for local_day, is_night, in_period, in_ot, m, _brk in slice_data:
        if m <= 0:
            continue
        is_holiday = local_day in holidays
        is_weekly_rest = local_day.isoweekday() == term.weekly_rest_weekday

        if is_holiday or is_weekly_rest or in_ot:
            reg_part = 0
            ot_part = m
        else:
            reg_part = min(m, regular_budget)
            regular_budget -= reg_part
            ot_part = m - reg_part

        if not in_period:
            continue

        if reg_part > 0:
            regular_minutes += reg_part
            if is_night:
                night_minutes += reg_part

        if ot_part > 0:
            if is_holiday:
                if is_night:
                    ot_night_holiday += ot_part
                else:
                    ot_holiday += ot_part
            elif is_weekly_rest:
                if is_night:
                    ot_night_weekend += ot_part
                else:
                    ot_weekend += ot_part
            else:
                if is_night:
                    ot_night_weekday += ot_part
                else:
                    ot_weekday += ot_part

    return ReconciledAttendance(
        scheduled_minutes=scheduled_minutes,
        break_minutes=period_break_deduct,
        actual_worked_minutes=actual_worked,
        regular_minutes=regular_minutes,
        night_minutes=night_minutes,
        ot_weekday_minutes=ot_weekday,
        ot_weekend_minutes=ot_weekend,
        ot_holiday_minutes=ot_holiday,
        ot_night_weekday_minutes=ot_night_weekday,
        ot_night_weekend_minutes=ot_night_weekend,
        ot_night_holiday_minutes=ot_night_holiday,
        late_minutes=late_minutes,
        early_leave_minutes=early_leave_minutes,
        anomaly_code=anomaly_code,
    )

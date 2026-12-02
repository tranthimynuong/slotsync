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


def _slice_boundaries(start_vn: datetime, end_vn: datetime) -> list[tuple[datetime, datetime, date, bool]]:
    """Split [start_vn, end_vn) at 00:00, 06:00, 22:00 local time.

    Returns list of (seg_start, seg_end, local_date, is_night) with no minute counted twice.
    """
    if end_vn <= start_vn:
        return []
    slices: list[tuple[datetime, datetime, date, bool]] = []
    cursor = start_vn
    while cursor < end_vn:
        cur_date = cursor.date()
        # Next boundary among 06:00, 22:00 today, or 00:00 tomorrow
        candidates = [
            datetime.combine(cur_date, time(6, 0), tzinfo=VN_TZ),
            datetime.combine(cur_date, time(22, 0), tzinfo=VN_TZ),
            datetime.combine(cur_date + timedelta(days=1), time(0, 0), tzinfo=VN_TZ),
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
    period_start: datetime | None = None,
    period_end: datetime | None = None,
) -> ReconciledAttendance:
    """Reconcile one shift/day attendance interval into exact payroll-ready minute buckets."""
    scheduled_minutes = 0
    if scheduled_start is not None and scheduled_end is not None and scheduled_end > scheduled_start:
        scheduled_minutes = int((scheduled_end - scheduled_start).total_seconds() // 60)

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

    # Clip to payroll/timesheet period boundaries if provided (cross-month night shift!)
    if period_start is not None:
        ci_vn = max(ci_vn, to_vn(period_start))
    if period_end is not None:
        co_vn = min(co_vn, to_vn(period_end))
    if co_vn <= ci_vn:
        return ReconciledAttendance(
            scheduled_minutes=scheduled_minutes, break_minutes=0, actual_worked_minutes=0,
            regular_minutes=0, night_minutes=0, ot_weekday_minutes=0, ot_weekend_minutes=0,
            ot_holiday_minutes=0, ot_night_weekday_minutes=0, ot_night_weekend_minutes=0,
            ot_night_holiday_minutes=0, late_minutes=0, early_leave_minutes=0,
            anomaly_code=None,
        )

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

    gross_minutes = int((co_vn - ci_vn).total_seconds() // 60)
    # Apply 12h shift break deduction only if shift duration >= 360 min (6h+) and break is unpaid
    break_deduct = 0
    if not term.is_paid_break and term.shift_break_minutes > 0 and gross_minutes >= 360:
        break_deduct = min(term.shift_break_minutes, gross_minutes)

    # Walk chronological slices (00:00, 06:00, 22:00) so night/holiday/weekend minutes are exact.
    # Deduct break from the middle of the shift (approximated proportionally across daytime first,
    # then remaining from slices) without double counting.
    slices = _slice_boundaries(ci_vn, co_vn)
    remaining_break = break_deduct
    # Prefer deducting unpaid break from non-night slices first (e.g. meal break)
    slice_mins: list[tuple[date, bool, int]] = []
    for s_start, s_end, local_day, is_night in slices:
        m = int((s_end - s_start).total_seconds() // 60)
        slice_mins.append((local_day, is_night, m))

    # First pass: deduct break from daytime slices
    adjusted_slices: list[tuple[date, bool, int]] = []
    for local_day, is_night, m in slice_mins:
        if not is_night and remaining_break > 0:
            take = min(m, remaining_break)
            m -= take
            remaining_break -= take
        adjusted_slices.append((local_day, is_night, m))
    # Second pass: if break still remains (pure night shift), deduct from night slices
    if remaining_break > 0:
        final_slices: list[tuple[date, bool, int]] = []
        for local_day, is_night, m in adjusted_slices:
            if remaining_break > 0:
                take = min(m, remaining_break)
                m -= take
                remaining_break -= take
            final_slices.append((local_day, is_night, m))
        adjusted_slices = final_slices

    actual_worked = sum(m for _, _, m in adjusted_slices)
    regular_budget = 0 if is_scheduled_ot else term.max_regular_shift_minutes

    regular_minutes = 0
    night_minutes = 0
    ot_weekday = 0
    ot_weekend = 0
    ot_holiday = 0
    ot_night_weekday = 0
    ot_night_weekend = 0
    ot_night_holiday = 0

    for local_day, is_night, m in adjusted_slices:
        if m <= 0:
            continue
        is_holiday = local_day in holidays
        is_weekly_rest = local_day.isoweekday() == term.weekly_rest_weekday

        # Work on holiday or employee's weekly rest day is classified as OT (unless explicitly regular)
        if is_holiday or is_weekly_rest or is_scheduled_ot:
            reg_part = 0
            ot_part = m
        else:
            reg_part = min(m, regular_budget)
            regular_budget -= reg_part
            ot_part = m - reg_part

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
        break_minutes=break_deduct,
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

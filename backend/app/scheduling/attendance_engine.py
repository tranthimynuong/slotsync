"""Pure domain Attendance Reconciliation Engine (Section 3.7.1 — BLLĐ 2019 Điều 109 & NĐ 145/2020 Điều 64).

Handles:
- Standard 8-hour continuous shift (is_paid_break=True, max_regular_shift_minutes=480):
  paid in-shift break (30 min daytime / 45 min night shift) is counted in worked hours.
- Optional unpaid break deduction when is_paid_break=False.
- Exact second-level accumulation across 00:00, 06:00, 22:00 (Asia/Ho_Chi_Minh), holidays,
  and per-employee weekly rest day without losing fractional minutes at cut boundaries.
- Night work classification (22:00 -> 06:00 VN)
- Explicit OT classification: weekday / weekly rest day / holiday x day / night (no double counting)
- Anomaly detection: ABSENT_NO_PUNCH, MISSING_CHECK_IN, MISSING_CHECK_OUT, UNSCHEDULED_WORK, LATE_ARRIVAL, EARLY_LEAVE
"""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta

from app.core.time import VN_TZ, to_vn


@dataclass(frozen=True)
class EmploymentTermRule:
    standard_daily_minutes: int = 480
    shift_break_minutes: int = 30
    max_regular_shift_minutes: int = 480
    weekly_rest_weekday: int = 7  # ISO weekday: 1=Mon .. 7=Sun
    is_paid_break: bool = True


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


def statutory_paid_break_minutes(is_night_shift: bool) -> int:
    """Điều 109 BLLĐ 2019 & Điều 64 NĐ 145/2020: nghỉ giữa ca liên tục >=6h là 30p ngày / 45p đêm tính vào giờ làm việc."""
    return 45 if is_night_shift else 30


def _is_night_time(t: time) -> bool:
    return t >= time(22, 0) or t < time(6, 0)


def _slice_boundaries(
    start_vn: datetime,
    end_vn: datetime,
    extra_cuts: list[datetime] | None = None,
) -> list[tuple[datetime, datetime, date, bool]]:
    """Split [start_vn, end_vn) at 00:00, 06:00, 22:00 local time plus any extra cut points.

    Returns list of (seg_start, seg_end, local_date, is_night) with no second counted twice.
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


def _allocate_seconds_to_minutes(bucket_secs: dict[str, int], target_minutes: int) -> dict[str, int]:
    """Convert second buckets to exact integer minutes summing to target_minutes (largest-remainder)."""
    mins = {k: v // 60 for k, v in bucket_secs.items()}
    remainder_needed = target_minutes - sum(mins.values())
    if remainder_needed > 0:
        ranked = sorted(
            (k for k, v in bucket_secs.items() if v % 60 > 0),
            key=lambda k: (- (bucket_secs[k] % 60), k),
        )
        for k in ranked[:remainder_needed]:
            mins[k] += 1
    return mins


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

    gross_secs = int((co_vn - ci_vn).total_seconds())
    # Continuous 8h shifts have paid break (30m day / 45m night per Art. 109 Labor Code 2019 & Art. 64 Decree 145/2020):
    # only deduct break when is_paid_break=False and shift duration >= 6h (21,600s).
    break_deduct_secs = 0
    if not term.is_paid_break and term.shift_break_minutes > 0 and gross_secs >= 360 * 60:
        break_deduct_secs = min(term.shift_break_minutes * 60, gross_secs)

    ot_vn_intervals = [(to_vn(s), to_vn(e)) for s, e in (ot_intervals or []) if e > s]
    extra_cuts: list[datetime] = []
    if ps_vn is not None:
        extra_cuts.append(ps_vn)
    if pe_vn is not None:
        extra_cuts.append(pe_vn)
    for os_vn, oe_vn in ot_vn_intervals:
        extra_cuts.extend([os_vn, oe_vn])

    slices = _slice_boundaries(ci_vn, co_vn, extra_cuts=extra_cuts)
    remaining_break_secs = break_deduct_secs
    # Each item: [local_day, is_night, in_period, in_ot, worked_secs, break_secs]
    slice_data: list[list] = []
    for s_start, s_end, local_day, is_night in slices:
        secs = int((s_end - s_start).total_seconds())
        in_period = (ps_vn is None or s_start >= ps_vn) and (pe_vn is None or s_end <= pe_vn)
        in_ot = is_scheduled_ot or any(os_vn <= s_start and s_end <= oe_vn for os_vn, oe_vn in ot_vn_intervals)
        slice_data.append([local_day, is_night, in_period, in_ot, secs, 0])

    # First pass: deduct unpaid break from daytime slices of the full shift
    for item in slice_data:
        if not item[1] and remaining_break_secs > 0:
            take = min(item[4], remaining_break_secs)
            item[4] -= take
            item[5] += take
            remaining_break_secs -= take
    # Second pass: if unpaid break still remains (pure night shift), deduct from night slices
    if remaining_break_secs > 0:
        for item in slice_data:
            if remaining_break_secs > 0:
                take = min(item[4], remaining_break_secs)
                item[4] -= take
                item[5] += take
                remaining_break_secs -= take

    period_break_secs = sum(item[5] for item in slice_data if item[2])
    period_worked_secs = sum(item[4] for item in slice_data if item[2])
    regular_budget_secs = 0 if is_scheduled_ot else term.max_regular_shift_minutes * 60

    bucket_secs: dict[str, int] = {
        "regular": 0,
        "ot_weekday": 0,
        "ot_weekend": 0,
        "ot_holiday": 0,
        "ot_night_weekday": 0,
        "ot_night_weekend": 0,
        "ot_night_holiday": 0,
    }
    night_regular_secs = 0

    for local_day, is_night, in_period, in_ot, secs, _brk in slice_data:
        if secs <= 0:
            continue
        is_holiday = local_day in holidays
        is_weekly_rest = local_day.isoweekday() == term.weekly_rest_weekday

        if is_holiday or is_weekly_rest or in_ot:
            reg_part = 0
            ot_part = secs
        else:
            reg_part = min(secs, regular_budget_secs)
            regular_budget_secs -= reg_part
            ot_part = secs - reg_part

        if not in_period:
            continue

        if reg_part > 0:
            bucket_secs["regular"] += reg_part
            if is_night:
                night_regular_secs += reg_part

        if ot_part > 0:
            if is_holiday:
                bucket_secs["ot_night_holiday" if is_night else "ot_holiday"] += ot_part
            elif is_weekly_rest:
                bucket_secs["ot_night_weekend" if is_night else "ot_weekend"] += ot_part
            else:
                bucket_secs["ot_night_weekday" if is_night else "ot_weekday"] += ot_part

    actual_worked_minutes = period_worked_secs // 60
    allocated = _allocate_seconds_to_minutes(bucket_secs, actual_worked_minutes)
    regular_minutes = allocated["regular"]
    night_minutes = min(regular_minutes, night_regular_secs // 60)

    # For continuous paid-break shifts >= 6h, break_minutes records 0 deducted (paid break included in worked hours)
    period_break_minutes = period_break_secs // 60

    return ReconciledAttendance(
        scheduled_minutes=scheduled_minutes,
        break_minutes=period_break_minutes,
        actual_worked_minutes=actual_worked_minutes,
        regular_minutes=regular_minutes,
        night_minutes=night_minutes,
        ot_weekday_minutes=allocated["ot_weekday"],
        ot_weekend_minutes=allocated["ot_weekend"],
        ot_holiday_minutes=allocated["ot_holiday"],
        ot_night_weekday_minutes=allocated["ot_night_weekday"],
        ot_night_weekend_minutes=allocated["ot_night_weekend"],
        ot_night_holiday_minutes=allocated["ot_night_holiday"],
        late_minutes=late_minutes,
        early_leave_minutes=early_leave_minutes,
        anomaly_code=anomaly_code,
    )

from datetime import date, datetime

from app.core.time import VN_TZ
from app.scheduling.attendance_engine import (
    EmploymentTermRule,
    reconcile_shift_attendance,
    statutory_paid_break_minutes,
)


def test_standard_8h_continuous_day_and_night_shifts_paid_break() -> None:
    term = EmploymentTermRule()
    assert term.is_paid_break is True
    assert term.max_regular_shift_minutes == 480
    assert statutory_paid_break_minutes(False) == 30
    assert statutory_paid_break_minutes(True) == 45

    # Day shift 06:00-14:00 (Monday)
    res_day = reconcile_shift_attendance(
        scheduled_start=datetime(2026, 6, 1, 6, 0, tzinfo=VN_TZ),
        scheduled_end=datetime(2026, 6, 1, 14, 0, tzinfo=VN_TZ),
        check_in=datetime(2026, 6, 1, 6, 0, tzinfo=VN_TZ),
        check_out=datetime(2026, 6, 1, 14, 0, tzinfo=VN_TZ),
        term=term,
        holidays=set(),
    )
    assert res_day.actual_worked_minutes == 480
    assert res_day.regular_minutes == 480
    assert res_day.night_minutes == 0
    assert res_day.break_minutes == 0
    assert res_day.anomaly_code is None

    # Night shift 22:00-06:00 (Mon->Tue)
    res_night = reconcile_shift_attendance(
        scheduled_start=datetime(2026, 6, 1, 22, 0, tzinfo=VN_TZ),
        scheduled_end=datetime(2026, 6, 2, 6, 0, tzinfo=VN_TZ),
        check_in=datetime(2026, 6, 1, 22, 0, tzinfo=VN_TZ),
        check_out=datetime(2026, 6, 2, 6, 0, tzinfo=VN_TZ),
        term=term,
        holidays=set(),
    )
    assert res_night.actual_worked_minutes == 480
    assert res_night.regular_minutes == 480
    assert res_night.night_minutes == 480
    assert res_night.break_minutes == 0


def test_second_level_accumulation_across_22_00_00_00_06_00_boundaries() -> None:
    """21:59:30 -> 06:00:30 is exactly 481 minutes across 3 cut boundaries; zero minutes may be lost."""
    term = EmploymentTermRule()
    res = reconcile_shift_attendance(
        scheduled_start=datetime(2026, 6, 1, 22, 0, tzinfo=VN_TZ),
        scheduled_end=datetime(2026, 6, 2, 6, 0, tzinfo=VN_TZ),
        check_in=datetime(2026, 6, 1, 21, 59, 30, tzinfo=VN_TZ),
        check_out=datetime(2026, 6, 2, 6, 0, 30, tzinfo=VN_TZ),
        term=term,
        holidays=set(),
    )
    total_ot = (
        res.ot_weekday_minutes
        + res.ot_weekend_minutes
        + res.ot_holiday_minutes
        + res.ot_night_weekday_minutes
        + res.ot_night_weekend_minutes
        + res.ot_night_holiday_minutes
    )
    assert res.actual_worked_minutes == 481
    assert res.regular_minutes == 480
    assert total_ot == 1
    assert res.regular_minutes + total_ot == res.actual_worked_minutes


def test_unpaid_break_and_holiday_classification() -> None:
    term = EmploymentTermRule(is_paid_break=False, shift_break_minutes=60, max_regular_shift_minutes=480)
    res = reconcile_shift_attendance(
        scheduled_start=datetime(2026, 9, 2, 6, 0, tzinfo=VN_TZ),
        scheduled_end=datetime(2026, 9, 2, 15, 0, tzinfo=VN_TZ),
        check_in=datetime(2026, 9, 2, 6, 0, tzinfo=VN_TZ),
        check_out=datetime(2026, 9, 2, 15, 0, tzinfo=VN_TZ),
        term=term,
        holidays={date(2026, 9, 2)},
    )
    assert res.break_minutes == 60
    assert res.actual_worked_minutes == 480
    assert res.regular_minutes == 0
    assert res.ot_holiday_minutes == 480

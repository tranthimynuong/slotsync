from datetime import date

import pytest

from app.scheduling.plan_calendar import expand_operating_days


def test_annual_calendar_handles_leap_day_and_exceptions() -> None:
    days = expand_operating_days(
        2028,
        {1, 2, 3, 4, 5},
        {date(2028, 2, 29): False, date(2028, 3, 4): True},
    )
    assert date(2028, 2, 29) not in days
    assert date(2028, 3, 4) in days
    assert len(days) == len(set(days))


def test_annual_calendar_rejects_invalid_weekdays() -> None:
    with pytest.raises(ValueError):
        expand_operating_days(2028, {0, 1}, {})

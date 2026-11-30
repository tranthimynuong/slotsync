"""Pure calendar expansion for annual operating plans."""

from datetime import date, timedelta


def expand_operating_days(
    year: int,
    working_weekdays: set[int],
    overrides: dict[date, bool],
) -> list[date]:
    """Return operating dates using ISO weekdays (Monday=1)."""
    if year < 1900 or year > 2100:
        raise ValueError("Year is outside the supported range")
    if not working_weekdays <= set(range(1, 8)):
        raise ValueError("Working weekdays must be ISO weekday numbers")
    current = date(year, 1, 1)
    result: list[date] = []
    while current.year == year:
        if overrides.get(current, current.isoweekday() in working_weekdays):
            result.append(current)
        current += timedelta(days=1)
    return result

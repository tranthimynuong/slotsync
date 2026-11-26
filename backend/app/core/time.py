from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi import status

from app.core.config import settings
from app.core.errors import AppError

VN_TZ = ZoneInfo(settings.app_timezone)


def now_vn() -> datetime:
    return datetime.now(VN_TZ)


def to_vn(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=VN_TZ)
    return dt.astimezone(VN_TZ)


def week_start_of(dt_or_date: datetime | date) -> date:
    d = to_vn(dt_or_date).date() if isinstance(dt_or_date, datetime) else dt_or_date
    return d - timedelta(days=d.weekday())


def ensure_monday(week_start: date) -> date:
    if week_start.weekday() != 0:
        raise AppError(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "INVALID_INPUT",
            f"week_start phải là thứ Hai (nhận {week_start.isoformat()}).",
            {"week_start": week_start.isoformat()},
        )
    return week_start


def combine_vn(d: date, t: time) -> datetime:
    return datetime.combine(d, t, tzinfo=VN_TZ)


def intervals_overlap(a_start: datetime, a_end: datetime, b_start: datetime, b_end: datetime) -> bool:
    return a_start < b_end and b_start < a_end


def duration_minutes(start: datetime, end: datetime) -> int:
    return round((end - start).total_seconds() / 60)


def midpoint(start: datetime, end: datetime) -> datetime:
    return start + (end - start) / 2


def subtract_intervals(
    target: tuple[datetime, datetime],
    covered: list[tuple[datetime, datetime]],
) -> list[tuple[datetime, datetime]]:
    """Return uncovered sub-intervals of [target_start, target_end) after removing covered intervals."""
    t_start, t_end = target
    if t_end <= t_start:
        return []
    relevant = sorted(
        [(max(t_start, s), min(t_end, e)) for s, e in covered if s < t_end and e > t_start],
        key=lambda x: x[0],
    )
    if not relevant:
        return [(t_start, t_end)]

    merged: list[tuple[datetime, datetime]] = []
    for s, e in relevant:
        if not merged or s > merged[-1][1]:
            merged.append((s, e))
        else:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))

    gaps: list[tuple[datetime, datetime]] = []
    cursor = t_start
    for s, e in merged:
        if s > cursor:
            gaps.append((cursor, s))
        cursor = max(cursor, e)
    if cursor < t_end:
        gaps.append((cursor, t_end))
    return gaps


def split_by_local_day(start: datetime, end: datetime) -> list[tuple[date, datetime, datetime, int]]:
    """Split [start, end) at Asia/Ho_Chi_Minh midnight boundaries."""
    cur = to_vn(start)
    end_vn = to_vn(end)
    result: list[tuple[date, datetime, datetime, int]] = []
    while cur < end_vn:
        next_midnight = datetime.combine(cur.date() + timedelta(days=1), time(0, 0), tzinfo=VN_TZ)
        seg_end = min(end_vn, next_midnight)
        mins = duration_minutes(cur, seg_end)
        if mins > 0:
            result.append((cur.date(), cur, seg_end, mins))
        cur = seg_end
    return result

from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")


def rotation_team_code(day: date, anchor: date, cycle_days: int, phase_rules: dict, shift_kind: str) -> str:
    """Resolve the same 42-day team rotation for Work Plan and the solver."""
    cycle_day = (day - anchor).days % cycle_days
    block_key = "block_1" if cycle_day < cycle_days // 2 else "block_2"
    parity = "EVEN" if cycle_day % 2 == 0 else "ODD"
    return phase_rules[block_key][f"{shift_kind}_{parity}"]


def now_utc() -> datetime:
    return datetime.now(UTC)


def to_vn(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=VN_TZ)
    return dt.astimezone(VN_TZ)


def week_start_of(dt: datetime) -> date:
    """BR01: Week runs Monday 00:00 -> next Monday 00:00 in Asia/Ho_Chi_Minh."""
    local_d = to_vn(dt).date()
    return local_d - timedelta(days=local_d.weekday())


def week_bounds_utc(week_start: date) -> tuple[datetime, datetime]:
    """Return [Monday 00:00 VN, next Monday 00:00 VN) converted to UTC."""
    start_local = datetime.combine(week_start, time.min, tzinfo=VN_TZ)
    end_local = start_local + timedelta(days=7)
    return start_local.astimezone(UTC), end_local.astimezone(UTC)


def overlap_minutes(a_start: datetime, a_end: datetime, b_start: datetime, b_end: datetime) -> int:
    """Exact overlap duration in integer minutes between half-open [a_start, a_end) and [b_start, b_end)."""
    start = max(a_start, b_start)
    end = min(a_end, b_end)
    if end <= start:
        return 0
    return int((end - start).total_seconds() // 60)


def subtract_intervals(
    start: datetime,
    end: datetime,
    covered: list[tuple[datetime, datetime]],
) -> list[tuple[datetime, datetime]]:
    """Return sub-intervals of [start, end) not covered by any interval in `covered` (BR07)."""
    if end <= start:
        return []
    clipped = sorted(
        ((max(start, c_s), min(end, c_e)) for c_s, c_e in covered if min(end, c_e) > max(start, c_s)),
        key=lambda x: x[0],
    )
    if not clipped:
        return [(start, end)]

    # Merge overlapping covered intervals
    merged: list[tuple[datetime, datetime]] = [clipped[0]]
    for c_s, c_e in clipped[1:]:
        prev_s, prev_e = merged[-1]
        if c_s <= prev_e:
            merged[-1] = (prev_s, max(prev_e, c_e))
        else:
            merged.append((c_s, c_e))

    result: list[tuple[datetime, datetime]] = []
    cursor = start
    for c_s, c_e in merged:
        if c_s > cursor:
            result.append((cursor, c_s))
        cursor = max(cursor, c_e)
    if cursor < end:
        result.append((cursor, end))
    return result


def split_interval_by_local_day(start: datetime, end: datetime) -> dict[date, int]:
    """BR04: Slice [start, end) into exact minutes per local calendar date (Asia/Ho_Chi_Minh)."""
    if end <= start:
        return {}
    local_start = to_vn(start)
    local_end = to_vn(end)
    buckets: dict[date, int] = {}
    cursor = local_start
    while cursor < local_end:
        next_midnight = datetime.combine(
            cursor.date() + timedelta(days=1),
            time.min,
            tzinfo=VN_TZ,
        )
        chunk_end = min(local_end, next_midnight)
        mins = int((chunk_end - cursor).total_seconds() // 60)
        if mins > 0:
            buckets[cursor.date()] = buckets.get(cursor.date(), 0) + mins
        cursor = chunk_end
    return buckets


def segment_bounds(shift_start: datetime, split_minutes: int, duration_minutes: int, segment_no: int) -> tuple[datetime, datetime]:
    """BR01: Segment 1 = [start, start + split), Segment 2 = [start + split, start + duration)."""
    if segment_no == 1:
        return shift_start, shift_start + timedelta(minutes=split_minutes)
    if segment_no == 2:
        return shift_start + timedelta(minutes=split_minutes), shift_start + timedelta(minutes=duration_minutes)
    raise ValueError(f"Invalid segment_no: {segment_no}")

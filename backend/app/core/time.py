from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")


def rotation_team_code(day: date, anchor: date, cycle_days: int, phase_rules: dict, shift_kind: str) -> str:
    """Resolve team rotation for both 3x8h (ROT_4T_3S_8H) and legacy 2x12h (CYCLE_42D_4TEAMS)."""
    if "pattern" in phase_rules and "team_offsets" in phase_rules:
        pattern = phase_rules["pattern"]
        team_offsets = phase_rules["team_offsets"]
        cycle_len = len(pattern) or cycle_days
        target = {"DAY": "M", "NIGHT": "N"}.get(shift_kind, shift_kind)
        diff = (day - anchor).days
        for team_code, offset in sorted(team_offsets.items()):
            if pattern[(diff + int(offset)) % cycle_len] == target:
                return team_code
        return ""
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


def weekly_cutoff_schedule(week_start: date, extra_config: dict | None = None) -> dict[str, datetime | str]:
    """BR12: Unified Vietnam-timezone weekly governance cutoff schedule for week `week_start` (Monday).

    Default timeline (all in Asia/Ho_Chi_Minh):
    - Employee request deadline (preferences, OT registrations, planned leave):
      Thursday 23:59 (exclusive cutoff = Friday 00:00 of W-1).
    - Leader (MANAGER / TEAM_LEAD) processing window: Friday 00:00 -> 12:00.
    - Manager review window: Friday 12:00 -> 16:00.
    - Weekly schedule publish target: Friday 17:00.
    """
    cfg = extra_config or {}
    cutoff_weekday = int(cfg.get("weekly_cutoff_weekday", cfg.get("ot_registration_cutoff_weekday", 5)))
    if cutoff_weekday not in range(1, 8):
        cutoff_weekday = 5
    cutoff_time_str = str(cfg.get("weekly_cutoff_time", cfg.get("ot_registration_cutoff_time", "00:00")))
    cutoff_time = time.fromisoformat(cutoff_time_str)

    # ISO weekday 5 = Friday of previous week (week_start - 3 days)
    cutoff_date = week_start - timedelta(days=7 - cutoff_weekday + 1)
    cutoff_exclusive = datetime.combine(cutoff_date, cutoff_time, tzinfo=VN_TZ)
    display_dt = cutoff_exclusive - timedelta(minutes=1)
    weekday_names_vi = {
        0: "Thứ Hai",
        1: "Thứ Ba",
        2: "Thứ Tư",
        3: "Thứ Năm",
        4: "Thứ Sáu",
        5: "Thứ Bảy",
        6: "Chủ Nhật",
    }
    display_label = (
        f"{display_dt.strftime('%H:%M')} {weekday_names_vi[display_dt.weekday()]}, "
        f"{display_dt.strftime('%d/%m/%Y')} (giờ VN)"
    )

    friday_date = week_start - timedelta(days=3)
    return {
        "week_start": week_start.isoformat(),
        "employee_cutoff_exclusive": cutoff_exclusive,
        "employee_cutoff_display": display_label,
        "leader_window_start": cutoff_exclusive,
        "leader_window_end": datetime.combine(friday_date, time(12, 0), tzinfo=VN_TZ),
        "manager_review_start": datetime.combine(friday_date, time(12, 0), tzinfo=VN_TZ),
        "manager_review_end": datetime.combine(friday_date, time(16, 0), tzinfo=VN_TZ),
        "publish_target_at": datetime.combine(friday_date, time(17, 0), tzinfo=VN_TZ),
    }

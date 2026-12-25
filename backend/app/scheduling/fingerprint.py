import json
from dataclasses import asdict
from datetime import UTC, date, datetime
from enum import Enum
from typing import Any
from uuid import UUID

from pydantic import TypeAdapter

from app.core.security import sha256_hex
from app.scheduling.domain import SchedulingSnapshot


def _to_utc_iso(value: datetime) -> str:
    if value.tzinfo is not None:
        return value.astimezone(UTC).isoformat()
    return value.replace(tzinfo=UTC).isoformat()


def _canonical(value: Any) -> Any:
    """Convert snapshot values to stable, UTC-normalized, JSON-safe primitives."""
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, datetime):
        return _to_utc_iso(value)
    if isinstance(value, (date, UUID)):
        return str(value)
    if isinstance(value, dict):
        return {str(k): _canonical(v) for k, v in sorted(value.items(), key=lambda pair: str(pair[0]))}
    if isinstance(value, (set, frozenset)):
        return sorted((_canonical(v) for v in value), key=str)
    if isinstance(value, (tuple, list)):
        return [_canonical(v) for v in value]
    return value


def serialize_snapshot(snapshot: SchedulingSnapshot) -> dict[str, Any]:
    """Persist every solver input; sort unordered source collections by identity."""
    payload = asdict(snapshot)
    payload["employees"] = sorted(payload["employees"], key=lambda e: str(e["id"]))
    for employee in payload["employees"]:
        for key in ("allowed_modules", "capabilities", "work_plan_intervals", "approved_leaves", "boundary_assignments"):
            employee[key] = sorted(employee[key], key=lambda item: json.dumps(_canonical(item), sort_keys=True))
    payload["shifts"] = sorted(payload["shifts"], key=lambda s: str(s["id"]))
    payload["demands"] = sorted(payload["demands"], key=lambda d: (str(d["shift_id"]), str(d["position_id"])))
    payload["base_assignments"] = sorted(
        payload["base_assignments"],
        key=lambda a: (str(a["shift_id"]), str(a["position_id"]), a["slot_no"], a["segment_no"], str(a["employee_id"])),
    )
    payload["preferences"] = [
        {"employee_id": employee_id, "shift_id": shift_id, "preference_type": kind}
        for (employee_id, shift_id), kind in sorted(snapshot.preferences.items(), key=lambda p: tuple(map(str, p[0])))
    ]
    payload["approved_ot_registrations"] = sorted(
        payload.get("approved_ot_registrations", []),
        key=lambda item: tuple(map(str, item)),
    )
    payload["source_plan_revisions"] = sorted(
        payload.get("source_plan_revisions", []),
        key=lambda item: tuple(map(str, item)),
    )
    return _canonical(payload)


def deserialize_snapshot(payload: dict[str, Any]) -> SchedulingSnapshot:
    """Reconstruct the archived solver input without querying live data."""
    data = dict(payload)
    data["preferences"] = {
        (UUID(item["employee_id"]), UUID(item["shift_id"])): item["preference_type"]
        for item in payload.get("preferences", [])
    }
    data["approved_ot_registrations"] = tuple(
        (UUID(item[0]), UUID(item[1]), UUID(item[2]), int(item[3]))
        for item in payload.get("approved_ot_registrations", [])
    )
    return TypeAdapter(SchedulingSnapshot).validate_python(data)


def compute_data_fingerprint(payload: dict[str, Any]) -> str:
    """Deterministic SHA-256 over the 5 source domains for BR11 stale detection."""
    canonical = json.dumps(_canonical(payload), sort_keys=True, default=str, separators=(",", ":"))
    return sha256_hex(canonical)


def compute_assignment_signature(
    *,
    assignment_id: UUID,
    shift_id: UUID,
    start_at: datetime,
    end_at: datetime,
    position_id: UUID,
) -> str:
    """BR07 & T14: OT consent binds strictly to (assignment_id, shift_id, start_at, end_at, position_id) in UTC."""
    raw = "|".join(
        [
            str(assignment_id),
            str(shift_id),
            _to_utc_iso(start_at),
            _to_utc_iso(end_at),
            str(position_id),
        ]
    )
    return sha256_hex(raw)

"""Pure domain Anti-Fraud Engine for Attendance Punches (Phase 1 & 2).

Covers:
- Rotating HMAC-SHA256 dynamic gate QR token generation & constant-time verification
- Factory Wi-Fi / WAN IP CIDR allowlist verification
- Privacy-preserving SHA-256 coordinate & device fingerprinting
- Multi-sample GPS telemetry checks & composite fraud risk scoring (LOW / MEDIUM / HIGH)
"""

from dataclasses import dataclass
import hashlib
import hmac
import ipaddress
import secrets
from typing import Literal

from app.scheduling.geofence import haversine_distance_m

RiskLevel = Literal["LOW", "MEDIUM", "HIGH"]

QR_TOKEN_VERSION = "v1"


@dataclass(frozen=True)
class GpsSample:
    latitude: float
    longitude: float
    accuracy_m: float
    timestamp_ms: int
    altitude_m: float | None = None
    speed_mps: float | None = None


@dataclass(frozen=True)
class FraudAssessment:
    risk_score: int
    risk_level: RiskLevel
    flags: tuple[str, ...]


def generate_gate_secret() -> str:
    return secrets.token_hex(32)


def _sign_gate_slot(gate_code: str, slot: int, secret_key: str) -> str:
    message = f"{QR_TOKEN_VERSION}:{gate_code}:{slot}".encode("utf-8")
    digest = hmac.new(secret_key.encode("utf-8"), message, hashlib.sha256).hexdigest()
    return digest[:16]


def generate_gate_qr_token(
    gate_code: str,
    secret_key: str,
    now_epoch: int,
    window_seconds: int = 30,
) -> tuple[str, int]:
    """Return (rotating_token, expires_at_epoch) for a factory entrance kiosk."""
    slot = now_epoch // window_seconds
    sig = _sign_gate_slot(gate_code, slot, secret_key)
    token = f"{QR_TOKEN_VERSION}.{gate_code}.{slot}.{sig}"
    expires_at_epoch = (slot + 1) * window_seconds
    return token, expires_at_epoch


def parse_gate_qr_token(token: str) -> tuple[str, int, str] | None:
    parts = token.strip().split(".")
    if len(parts) != 4 or parts[0] != QR_TOKEN_VERSION:
        return None
    gate_code, slot_str, sig = parts[1], parts[2], parts[3]
    if not gate_code or not sig or not slot_str.isdigit():
        return None
    return gate_code, int(slot_str), sig


def verify_gate_qr_token(
    token: str,
    secret_key: str,
    now_epoch: int,
    window_seconds: int = 30,
    allowed_skew_windows: int = 1,
) -> tuple[bool, str | None]:
    """Verify a rotating gate QR token within +/- allowed_skew_windows."""
    parsed = parse_gate_qr_token(token)
    if parsed is None:
        return False, None
    gate_code, slot, sig = parsed
    current_slot = now_epoch // window_seconds
    if abs(current_slot - slot) > allowed_skew_windows:
        return False, gate_code
    expected = _sign_gate_slot(gate_code, slot, secret_key)
    return hmac.compare_digest(sig, expected), gate_code


def validate_cidrs(cidrs: list[str]) -> list[str]:
    normalized: list[str] = []
    for raw in cidrs:
        cleaned = raw.strip()
        if not cleaned:
            continue
        try:
            net = ipaddress.ip_network(cleaned, strict=False)
        except ValueError as exc:
            raise ValueError(f"Dải IP/CIDR không hợp lệ: {cleaned}") from exc
        normalized.append(str(net))
    return normalized


def is_ip_in_cidrs(ip_str: str | None, cidrs: list[str]) -> bool:
    if not ip_str or not cidrs:
        return False
    try:
        addr = ipaddress.ip_address(ip_str.strip())
    except ValueError:
        return False
    for cidr in cidrs:
        try:
            if addr in ipaddress.ip_network(cidr, strict=False):
                return True
        except ValueError:
            continue
    return False


def hash_coordinates(latitude: float, longitude: float) -> str:
    """Privacy-preserving SHA-256 of coordinates rounded to 6 decimals (~0.11m)."""
    canonical = f"{latitude:.6f},{longitude:.6f}".encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def hash_device_identifier(device_id: str | None, user_agent: str | None = None) -> str | None:
    cleaned = (device_id or "").strip()
    if not cleaned:
        return None
    ua_part = (user_agent or "").strip()[:120]
    raw = f"{cleaned}|{ua_part}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def evaluate_punch_risk(
    *,
    accuracy_m: float,
    near_boundary: bool,
    samples: list[GpsSample] | None = None,
    gps_age_ms: int | None = None,
    exact_coord_replayed: bool = False,
    other_employees_on_device: int = 0,
    off_factory_network: bool = False,
    monthly_adjustments_count: int = 0,
) -> FraudAssessment:
    """Compute a composite anti-fraud risk score (0..100) and diagnostic flags."""
    score = 0
    flags: list[str] = []

    if accuracy_m <= 0.5:
        score += 45
        flags.append("ZERO_OR_SYNTHETIC_ACCURACY")

    if exact_coord_replayed:
        score += 40
        flags.append("EXACT_COORD_REPLAY")

    if samples and len(samples) >= 2:
        ordered = sorted(samples, key=lambda s: s.timestamp_ms)
        distinct_timestamps = len({s.timestamp_ms for s in ordered})
        distinct_positions = {
            (round(s.latitude, 7), round(s.longitude, 7), round(s.accuracy_m, 2))
            for s in ordered
        }
        if distinct_timestamps >= 2 and len(distinct_positions) == 1:
            score += 25
            flags.append("SAMPLE_STATIC_FREEZE")

        for prev, curr in zip(ordered, ordered[1:], strict=False):
            dt_sec = (curr.timestamp_ms - prev.timestamp_ms) / 1000.0
            if dt_sec > 0.2:
                dist = haversine_distance_m(prev.latitude, prev.longitude, curr.latitude, curr.longitude)
                if dist > 80.0 and (dist / dt_sec) > 50.0:
                    score += 35
                    flags.append("SAMPLE_TELEPORT_JUMP")
                    break

    if gps_age_ms is not None and gps_age_ms > 20_000:
        score += 20
        flags.append("STALE_GPS_FIX")

    if other_employees_on_device >= 1:
        score += 55
        flags.append("SHARED_DEVICE")

    if off_factory_network:
        score += 25
        flags.append("OFF_NETWORK")

    if near_boundary:
        score += 15
        flags.append("NEAR_BOUNDARY")

    if monthly_adjustments_count >= 3:
        score += 20
        flags.append("EXCESSIVE_ADJUSTMENTS")

    capped = min(100, score)
    if capped >= 70:
        level: RiskLevel = "HIGH"
    elif capped >= 30:
        level = "MEDIUM"
    else:
        level = "LOW"

    return FraudAssessment(risk_score=capped, risk_level=level, flags=tuple(flags))

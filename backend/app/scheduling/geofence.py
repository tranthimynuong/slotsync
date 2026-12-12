"""Geometry and evaluation for local campus geofences in GeoJSON (lon, lat) order."""

from dataclasses import dataclass
from itertools import pairwise
from math import asin, cos, hypot, radians, sin, sqrt
from typing import Literal

Point = tuple[float, float]  # (longitude, latitude)
METRES_PER_RADIAN = 6_371_000


@dataclass(frozen=True)
class GeofenceEvaluation:
    status: Literal["INSIDE", "INSIDE_NEAR_EDGE", "EDGE_TOLERANCE", "OUTSIDE", "LOW_ACCURACY", "INVALID_ACCURACY"]
    allowed: bool
    near_boundary: bool
    distance_m: float
    signed_clearance_m: float
    effective_buffer_m: float


def haversine_distance_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    rlat1, rlon1, rlat2, rlon2 = map(radians, (lat1, lon1, lat2, lon2))
    hav = sin((rlat2 - rlat1) / 2) ** 2 + cos(rlat1) * cos(rlat2) * sin((rlon2 - rlon1) / 2) ** 2
    return 2 * METRES_PER_RADIAN * asin(min(1.0, sqrt(hav)))


def validate_boundary(boundary: list[Point]) -> None:
    if boundary[0] != boundary[-1] or len(set(boundary[:-1])) != len(boundary) - 1:
        raise ValueError("Ranh giới phải khép kín và không lặp đỉnh.")
    longitudes, latitudes = zip(*boundary, strict=True)
    if max(longitudes) - min(longitudes) > 0.05 or max(latitudes) - min(latitudes) > 0.05:
        raise ValueError("Ranh giới vượt quá phạm vi một khuôn viên.")
    if max(abs(lat) for lat in latitudes) >= 85:
        raise ValueError("Ranh giới nằm ngoài dải vĩ độ được hỗ trợ.")

    edges = list(pairwise(boundary))
    base_x, base_y = boundary[0]
    doubled_area = sum(
        (ax - base_x) * (by - base_y) - (ay - base_y) * (bx - base_x)
        for (ax, ay), (bx, by) in edges
    )
    if abs(doubled_area) < 1e-12:
        raise ValueError("Ranh giới phải bao một vùng có diện tích.")
    for i, (a, b) in enumerate(edges):
        for j in range(i + 2, len(edges)):
            if i == 0 and j == len(edges) - 1:
                continue
            c, d = edges[j]
            if _overlap(a, b, c, d):
                raise ValueError("Các cạnh của ranh giới không được tự cắt nhau.")


def polygon_centroid(boundary: list[Point]) -> Point:
    """Return the area-weighted centroid (lon, lat) of a closed campus polygon."""
    base_x, base_y = boundary[0]
    area2 = 0.0
    cx = 0.0
    cy = 0.0
    for (ax, ay), (bx, by) in pairwise(boundary):
        x1, y1 = ax - base_x, ay - base_y
        x2, y2 = bx - base_x, by - base_y
        cross = x1 * y2 - x2 * y1
        area2 += cross
        cx += (x1 + x2) * cross
        cy += (y1 + y2) * cross
    if abs(area2) < 1e-12:
        pts = boundary[:-1]
        return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
    return (base_x + cx / (3.0 * area2), base_y + cy / (3.0 * area2))


def _overlap(a: Point, b: Point, c: Point, d: Point) -> bool:
    def orientation(p: Point, q: Point, r: Point) -> float:
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    return (
        all(
            max(min(a[i], b[i]), min(c[i], d[i])) <= min(max(a[i], b[i]), max(c[i], d[i]))
            for i in (0, 1)
        )
        and orientation(a, b, c) * orientation(a, b, d) <= 0
        and orientation(c, d, a) * orientation(c, d, b) <= 0
    )


def signed_boundary_distance_m(boundary: list[Point], point: Point) -> float:
    """Signed distance in metres to polygon boundary: positive inside, negative outside."""
    lon, lat = point
    lon_scale = cos(radians(lat))
    local = [
        (
            METRES_PER_RADIAN * radians(x - lon) * lon_scale,
            METRES_PER_RADIAN * radians(y - lat),
        )
        for x, y in boundary
    ]
    inside = False
    min_dist = float("inf")
    for (ax, ay), (bx, by) in pairwise(local):
        dx, dy = bx - ax, by - ay
        seg_len_sq = dx * dx + dy * dy
        if seg_len_sq == 0.0:
            dist = hypot(ax, ay)
        else:
            t = min(1.0, max(0.0, -(ax * dx + ay * dy) / seg_len_sq))
            dist = hypot(ax + t * dx, ay + t * dy)
        min_dist = min(min_dist, dist)
        if (ay > 0) != (by > 0) and ax - ay * dx / dy > 0:
            inside = not inside
    return min_dist if inside else -min_dist


def boundary_clearance_m(boundary: list[Point], point: Point) -> float | None:
    """Return the distance to the closest edge for an interior point."""
    signed = signed_boundary_distance_m(boundary, point)
    return signed if signed > 0.001 else None


def evaluate_geofence(
    *,
    latitude: float,
    longitude: float,
    accuracy_m: float,
    center_lat: float,
    center_lon: float,
    radius_m: int,
    max_accuracy_m: int,
    edge_tolerance_m: int = 20,
    boundary: list[Point] | None = None,
) -> GeofenceEvaluation:
    """Evaluate a GPS fix against a circular or polygon geofence with indoor edge tolerance.

    Unlike worst-case full-circle containment (clearance < accuracy), this avoids false
    rejections for workers under metal factory roofs or near the entrance gate while
    flagging near-boundary / drift-buffer punches for operational review.
    """
    distance_m = haversine_distance_m(latitude, longitude, center_lat, center_lon)
    if boundary:
        signed_clearance = signed_boundary_distance_m(boundary, (longitude, latitude))
    else:
        signed_clearance = float(radius_m) - distance_m

    effective_buffer = min(float(max(0, edge_tolerance_m)), max(0.0, accuracy_m) * 0.5)

    if accuracy_m <= 0.0:
        return GeofenceEvaluation(
            status="INVALID_ACCURACY",
            allowed=False,
            near_boundary=False,
            distance_m=distance_m,
            signed_clearance_m=signed_clearance,
            effective_buffer_m=effective_buffer,
        )

    if accuracy_m > max_accuracy_m:
        return GeofenceEvaluation(
            status="LOW_ACCURACY",
            allowed=False,
            near_boundary=False,
            distance_m=distance_m,
            signed_clearance_m=signed_clearance,
            effective_buffer_m=effective_buffer,
        )

    if signed_clearance >= 0.0:
        near_edge_threshold = min(accuracy_m * 0.5, 15.0)
        if signed_clearance < near_edge_threshold:
            return GeofenceEvaluation(
                status="INSIDE_NEAR_EDGE",
                allowed=True,
                near_boundary=True,
                distance_m=distance_m,
                signed_clearance_m=signed_clearance,
                effective_buffer_m=effective_buffer,
            )
        return GeofenceEvaluation(
            status="INSIDE",
            allowed=True,
            near_boundary=False,
            distance_m=distance_m,
            signed_clearance_m=signed_clearance,
            effective_buffer_m=effective_buffer,
        )

    if signed_clearance >= -effective_buffer:
        return GeofenceEvaluation(
            status="EDGE_TOLERANCE",
            allowed=True,
            near_boundary=True,
            distance_m=distance_m,
            signed_clearance_m=signed_clearance,
            effective_buffer_m=effective_buffer,
        )

    return GeofenceEvaluation(
        status="OUTSIDE",
        allowed=False,
        near_boundary=False,
        distance_m=distance_m,
        signed_clearance_m=signed_clearance,
        effective_buffer_m=effective_buffer,
    )

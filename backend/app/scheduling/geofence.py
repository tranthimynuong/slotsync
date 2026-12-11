"""Geometry for local campus boundaries in GeoJSON longitude, latitude order."""

from itertools import pairwise
from math import cos, hypot, radians

Point = tuple[float, float]
METRES_PER_RADIAN = 6_371_000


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
    doubled_area = sum((ax - base_x) * (by - base_y) - (ay - base_y) * (bx - base_x)
                       for (ax, ay), (bx, by) in edges)
    if abs(doubled_area) < 1e-12:
        raise ValueError("Ranh giới phải bao một vùng có diện tích.")
    for i, (a, b) in enumerate(edges):
        for j in range(i + 2, len(edges)):
            if i == 0 and j == len(edges) - 1:
                continue
            c, d = edges[j]
            if _overlap(a, b, c, d):
                raise ValueError("Các cạnh của ranh giới không được tự cắt nhau.")


def _overlap(a: Point, b: Point, c: Point, d: Point) -> bool:
    def orientation(p: Point, q: Point, r: Point) -> float:
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    return (
        all(max(min(a[i], b[i]), min(c[i], d[i])) <= min(max(a[i], b[i]), max(c[i], d[i]))
            for i in (0, 1))
        and orientation(a, b, c) * orientation(a, b, d) <= 0
        and orientation(c, d, a) * orientation(c, d, b) <= 0
    )


def boundary_clearance_m(boundary: list[Point], point: Point) -> float | None:
    """Return the distance to the closest edge for an interior point."""
    lon, lat = point
    # Project relative to the measured point. For campus-scale boundaries the
    # local plane keeps edge distances in metres without a spatial DB extension.
    lon_scale = cos(radians(lat))
    local = [(METRES_PER_RADIAN * radians(x - lon) * lon_scale,
              METRES_PER_RADIAN * radians(y - lat)) for x, y in boundary]
    inside = False
    clearance = float("inf")
    for (ax, ay), (bx, by) in pairwise(local):
        dx, dy = bx - ax, by - ay
        t = min(1.0, max(0.0, -(ax * dx + ay * dy) / (dx * dx + dy * dy)))
        clearance = min(clearance, hypot(ax + t * dx, ay + t * dy))
        if (ay > 0) != (by > 0) and ax - ay * dx / dy > 0:
            inside = not inside
    return clearance if inside and clearance > 0.001 else None

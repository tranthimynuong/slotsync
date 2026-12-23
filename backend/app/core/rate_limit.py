import threading
import time
from collections import deque

from fastapi import Request, status

from app.core.deps import extract_client_ip
from app.core.errors import AppError


class SlidingWindowRateLimiter:
    """Thread-safe sliding-window rate limiter keyed by scope + client IP."""

    def __init__(self) -> None:
        self._buckets: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def check(self, key: str, *, max_requests: int, window_seconds: int) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            bucket = self._buckets.get(key)
            if bucket is None:
                if len(self._buckets) >= 4096:
                    stale_keys = [k for k, q in self._buckets.items() if not q or q[-1] <= cutoff]
                    for sk in stale_keys:
                        self._buckets.pop(sk, None)
                bucket = deque()
                self._buckets[key] = bucket
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= max_requests:
                raise AppError(
                    "ERR_RATE_LIMITED",
                    "Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút.",
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    details={"retry_after_seconds": window_seconds},
                )
            bucket.append(now)

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()


rate_limiter = SlidingWindowRateLimiter()


def require_rate_limit(scope: str, *, max_requests: int, window_seconds: int):
    def _checker(request: Request) -> None:
        client_ip = extract_client_ip(request) or "unknown"
        rate_limiter.check(
            f"{scope}:{client_ip}",
            max_requests=max_requests,
            window_seconds=window_seconds,
        )

    return _checker

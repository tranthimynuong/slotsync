"""T24: concurrent authenticated reads and refresh writes; no business data changes."""
import argparse
import json
import math
import os
import time
from concurrent.futures import ThreadPoolExecutor

import httpx

from seed.load_baseline import DEMO_PASSWORD


def run(base_url, workers, samples):
    def worker(index):
        reads, writes = [], []
        with httpx.Client(base_url=base_url, timeout=30) as client:
            login = client.post("/api/v1/auth/login", json={"email": "employee@slotsync.vn",
                "password": os.getenv("SLOTSYNC_TEST_PASSWORD", DEMO_PASSWORD)})
            login.raise_for_status()
            auth = login.json()
            for _ in range(samples):
                start = time.perf_counter()
                response = client.get("/api/v1/attendance/periods", headers={"Authorization": f"Bearer {auth['access_token']}"})
                response.raise_for_status()
                reads.append(time.perf_counter() - start)
                start = time.perf_counter()
                response = client.post("/api/v1/auth/refresh", json={"refresh_token": auth["refresh_token"]})
                response.raise_for_status()
                writes.append(time.perf_counter() - start)
                auth = response.json()
        return reads, writes

    with httpx.Client(base_url=base_url, timeout=30) as client:
        login = client.post("/api/v1/auth/login", json={"email": "employee@slotsync.vn",
            "password": os.getenv("SLOTSYNC_TEST_PASSWORD", DEMO_PASSWORD)})
        login.raise_for_status()
        control = login.json()
        try:
            with ThreadPoolExecutor(max_workers=workers) as pool:
                results = list(pool.map(worker, range(workers)))
        finally:
            # Logout revokes every session; run once after all workers, including failures.
            response = client.post("/api/v1/auth/logout", headers={"Authorization": f"Bearer {control['access_token']}"})
            response.raise_for_status()
    passed = True
    for index, (label, limit) in enumerate((("read", 1.0), ("auth_write", 2.0))):
        values = sorted(value for result in results for value in result[index])
        p95 = values[math.ceil(len(values) * .95) - 1]
        passed &= p95 <= limit
        print(json.dumps({"operation": label, "workers": workers, "samples": len(values),
                          "p95_seconds": round(p95, 4), "limit_seconds": limit, "passed": p95 <= limit}))
    if not passed:
        raise SystemExit("Latency threshold exceeded. Results cover only the listed endpoints.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--workers", type=int, default=10)
    parser.add_argument("--samples", type=int, default=10)
    args = parser.parse_args()
    if args.workers < 1 or args.samples < 1:
        parser.error("workers and samples must be positive")
    run(args.base_url, args.workers, args.samples)

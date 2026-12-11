"""Standalone PostgreSQL SKIP LOCKED background worker for optimization_runs (Decision D05).

Run with: uv run python -m app.worker
"""

import argparse
import logging
import os
import socket
import time
from datetime import timedelta

from app.core.database import assert_runtime_connection, worker_session_factory
from app.core.time import now_utc
from app.repositories.schedule_repo import ScheduleRepository
from app.viewmodels.schedule_vm import ScheduleViewModel

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("slotsync.worker")


def run_worker_forever(poll_interval_seconds: float = 1.0, *, once: bool = False) -> None:
    SessionLocal = worker_session_factory()
    with SessionLocal() as db:
        assert_runtime_connection(db)
    worker_id = f"{socket.gethostname()}-{os.getpid()}"
    logger.info("SlotSync optimization worker started (worker_id=%s)", worker_id)

    while True:
        try:
            run_id = None
            with SessionLocal() as db:
                repo = ScheduleRepository(db)
                now = now_utc()
                recovered = repo.fail_interrupted_runs(now - timedelta(minutes=5), now)
                if recovered:
                    logger.warning("Recovered %s interrupted optimization jobs", recovered)
                claimed = repo.claim_next_queued_run(worker_id=worker_id, now=now)
                if claimed is not None:
                    run_id = claimed.id
                db.commit()

            if run_id is None:
                if once:
                    logger.info("No queued jobs; worker RLS connection is ready")
                    return
                time.sleep(poll_interval_seconds)
                continue

            logger.info("Executing optimization run %s", run_id)
            with SessionLocal() as db:
                vm = ScheduleViewModel(db)
                res = vm.execute_optimization_run(run_id, worker_id=worker_id)
                logger.info(
                    "Finished run %s -> status=%s outcome=%s runtime_ms=%s",
                    run_id,
                    res.status.value,
                    res.solver_outcome.value if res.solver_outcome else None,
                    res.runtime_ms,
                )
                if once:
                    if res.status.value in {"FAILED", "STALE"}:
                        raise RuntimeError("Worker job did not succeed")
                    return
        except Exception:
            if once:
                raise
            logger.exception("Optimization worker iteration failed")
            time.sleep(max(1.0, poll_interval_seconds))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true")
    run_worker_forever(once=parser.parse_args().once)

from collections import defaultdict
from datetime import date, datetime
from uuid import UUID

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.orm import Session, contains_eager, selectinload

from app.models.enums import OptimizationStatus, ScheduleReadiness, ScheduleStatus, SolverOutcome
from app.models.scheduling import (
    Assignment,
    OptimizationRun,
    PublicationBatch,
    RuleVersion,
    ScheduleShortage,
    ScheduleVersion,
)


class ScheduleRepository:
    def __init__(self, db: Session) -> None:
        self.db = db

    # ---- Rule Versions ----
    def lock_week(self, week_start: date) -> None:
        """Serialize version allocation/publication for the same scheduling week."""
        self.db.execute(select(func.pg_advisory_xact_lock(59601, week_start.toordinal())))

    def get_active_rule_version(self) -> RuleVersion | None:
        return self.db.scalar(select(RuleVersion).where(RuleVersion.is_active.is_(True)))

    def list_rule_versions(self) -> list[RuleVersion]:
        return list(self.db.scalars(select(RuleVersion).order_by(RuleVersion.version_no.desc())).all())

    def get_next_rule_version_no(self) -> int:
        val = self.db.scalar(select(func.coalesce(func.max(RuleVersion.version_no), 0)))
        return int(val or 0) + 1

    def deactivate_all_rule_versions(self) -> None:
        self.db.execute(update(RuleVersion).where(RuleVersion.is_active.is_(True)).values(is_active=False))

    def add_rule_version(self, rv: RuleVersion) -> RuleVersion:
        self.db.add(rv)
        self.db.flush()
        return rv

    # ---- Schedule Versions ----
    def list_schedule_versions(
        self,
        *,
        week_start: date | None = None,
        status: ScheduleStatus | None = None,
        include_counts: bool = True,
    ) -> list[ScheduleVersion]:
        if include_counts:
            assign_count_sq = (
                select(func.count(Assignment.id))
                .where(Assignment.version_id == ScheduleVersion.id)
                .correlate(ScheduleVersion)
                .scalar_subquery()
            )
            shortage_count_sq = (
                select(func.count(ScheduleShortage.id))
                .where(ScheduleShortage.version_id == ScheduleVersion.id)
                .correlate(ScheduleVersion)
                .scalar_subquery()
            )
            stmt = select(
                ScheduleVersion,
                assign_count_sq.label("assignment_count"),
                shortage_count_sq.label("shortage_count"),
            )
        else:
            stmt = select(ScheduleVersion)

        stmt = stmt.order_by(
            ScheduleVersion.week_start.desc(),
            ScheduleVersion.version_no.desc(),
        )
        if week_start is not None:
            stmt = stmt.where(ScheduleVersion.week_start == week_start)
        if status is not None:
            stmt = stmt.where(ScheduleVersion.status == status)

        if not include_counts:
            return list(self.db.scalars(stmt).all())

        results: list[ScheduleVersion] = []
        for ver, a_cnt, s_cnt in self.db.execute(stmt).all():
            ver._assignment_count = int(a_cnt or 0)
            ver._shortage_count = int(s_cnt or 0)
            results.append(ver)
        return results

    def get_team_counts_for_versions(
        self,
        version_ids: list[UUID],
        team_ids: set[UUID],
    ) -> dict[UUID, tuple[int, int]]:
        """Batch-compute team-scoped (assignment_count, shortage_count) for TEAM_LEAD without N+1."""
        if not version_ids or not team_ids:
            return {}
        rows = self.db.execute(
            select(Assignment.version_id, Assignment.shift_id).where(
                Assignment.version_id.in_(version_ids),
                or_(Assignment.home_team_id.in_(team_ids), Assignment.assigned_team_id.in_(team_ids)),
            )
        ).all()
        assign_counts: dict[UUID, int] = defaultdict(int)
        visible_shifts: dict[UUID, set[UUID]] = defaultdict(set)
        for vid, sid in rows:
            assign_counts[vid] += 1
            visible_shifts[vid].add(sid)
        if not assign_counts:
            return {}
        shortage_counts: dict[UUID, int] = defaultdict(int)
        for vid, sid in self.db.execute(
            select(ScheduleShortage.version_id, ScheduleShortage.shift_id).where(
                ScheduleShortage.version_id.in_(list(visible_shifts.keys()))
            )
        ).all():
            if sid in visible_shifts[vid]:
                shortage_counts[vid] += 1
        return {vid: (cnt, shortage_counts.get(vid, 0)) for vid, cnt in assign_counts.items()}

    def get_schedule_version(self, version_id: UUID, *, for_update: bool = False) -> ScheduleVersion | None:
        stmt = (
            select(ScheduleVersion)
            .options(
                selectinload(ScheduleVersion.assignments),
                selectinload(ScheduleVersion.shortages),
            )
            .where(ScheduleVersion.id == version_id)
        )
        if for_update:
            stmt = stmt.with_for_update()
        return self.db.scalar(stmt)

    def get_published_version(self, week_start: date) -> ScheduleVersion | None:
        stmt = (
            select(ScheduleVersion)
            .options(selectinload(ScheduleVersion.assignments))
            .where(
                ScheduleVersion.week_start == week_start,
                ScheduleVersion.status == ScheduleStatus.PUBLISHED,
            )
        )
        return self.db.scalar(stmt)

    def get_next_schedule_version_no(self, week_start: date) -> int:
        val = self.db.scalar(
            select(func.coalesce(func.max(ScheduleVersion.version_no), 0)).where(
                ScheduleVersion.week_start == week_start
            )
        )
        return int(val or 0) + 1

    def mark_drafts_stale(self, week_start: date | None = None) -> int:
        stmt = (
            update(ScheduleVersion)
            .where(ScheduleVersion.status.in_((ScheduleStatus.DRAFT, ScheduleStatus.REVIEW)))
            .values(readiness=ScheduleReadiness.STALE)
        )
        if week_start is not None:
            stmt = stmt.where(ScheduleVersion.week_start == week_start)
        result = self.db.execute(stmt)
        return int(result.rowcount or 0)

    def add_schedule_version(self, sv: ScheduleVersion) -> ScheduleVersion:
        self.db.add(sv)
        self.db.flush()
        return sv

    def add_publication_batch(self, batch: PublicationBatch) -> PublicationBatch:
        self.db.add(batch)
        self.db.flush()
        return batch

    # ---- Assignments & Shortages ----
    def list_published_assignments_in_window(
        self,
        *,
        window_start: datetime,
        window_end: datetime,
        exclude_week: date | None = None,
    ) -> list[Assignment]:
        stmt = (
            select(Assignment)
            .join(ScheduleVersion, Assignment.version_id == ScheduleVersion.id)
            .options(contains_eager(Assignment.version))
            .where(
                ScheduleVersion.status == ScheduleStatus.PUBLISHED,
                Assignment.start_at < window_end,
                Assignment.end_at > window_start,
            )
        )
        if exclude_week is not None:
            stmt = stmt.where(ScheduleVersion.week_start != exclude_week)
        return list(self.db.scalars(stmt).all())

    def replace_version_assignments_and_shortages(
        self,
        version_id: UUID,
        assignments: list[Assignment],
        shortages: list[ScheduleShortage],
    ) -> None:
        self.db.execute(delete(Assignment).where(Assignment.version_id == version_id))
        self.db.execute(delete(ScheduleShortage).where(ScheduleShortage.version_id == version_id))
        self.db.flush()
        for a in assignments:
            self.db.add(a)
        for sh in shortages:
            self.db.add(sh)
        self.db.flush()

    def get_assignment(self, assignment_id: UUID) -> Assignment | None:
        return self.db.get(Assignment, assignment_id)

    # ---- Optimization Runs (PostgreSQL SKIP LOCKED Queue — Decision D05) ----
    def add_optimization_run(self, run: OptimizationRun) -> OptimizationRun:
        self.db.add(run)
        self.db.flush()
        return run

    def get_optimization_run(self, run_id: UUID, *, for_update: bool = False) -> OptimizationRun | None:
        stmt = select(OptimizationRun).where(OptimizationRun.id == run_id)
        if for_update:
            stmt = stmt.with_for_update()
        return self.db.scalar(stmt)

    def fail_interrupted_runs(self, cutoff: datetime, now: datetime) -> int:
        """Recover abandoned jobs without re-running a job held by an active worker."""
        rows = self.db.scalars(
            select(OptimizationRun)
            .where(OptimizationRun.status == OptimizationStatus.RUNNING, OptimizationRun.locked_at < cutoff)
            .with_for_update(skip_locked=True)
        ).all()
        for run in rows:
            run.status = OptimizationStatus.FAILED
            run.solver_outcome = SolverOutcome.ERROR
            run.error_message = "Worker interrupted; submit a new optimization run."
            run.finished_at = now
        self.db.flush()
        return len(rows)

    def list_optimization_runs(self, *, limit: int = 100) -> list[OptimizationRun]:
        stmt = select(OptimizationRun).order_by(OptimizationRun.created_at.desc()).limit(limit)
        return list(self.db.scalars(stmt).all())

    def delete_schedule_version(self, ver: ScheduleVersion) -> None:
        self.db.delete(ver)
        self.db.flush()

    def claim_next_queued_run(self, worker_id: str, now: datetime) -> OptimizationRun | None:
        stmt = (
            select(OptimizationRun)
            .where(OptimizationRun.status == OptimizationStatus.QUEUED)
            .order_by(OptimizationRun.created_at.asc())
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        run = self.db.scalar(stmt)
        if run is None:
            return None
        run.status = OptimizationStatus.RUNNING
        run.locked_by = worker_id
        run.locked_at = now
        run.started_at = now
        self.db.flush()
        return run

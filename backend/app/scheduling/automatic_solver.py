"""Internal solver selection; operational users choose an outcome, not an engine."""

from dataclasses import replace

from app.models.enums import SolverOutcome
from app.scheduling.cpsat_solver import CPSATSolver
from app.scheduling.domain import SchedulingSnapshot, SolverResult
from app.scheduling.greedy_solver import GreedySolver


class AutomaticSolver:
    def solve(self, snapshot: SchedulingSnapshot, *, time_limit_seconds: float = 10.0,
              seed: int = 42) -> SolverResult:
        primary = CPSATSolver().solve(snapshot, time_limit_seconds=time_limit_seconds, seed=seed)
        if primary.outcome not in (SolverOutcome.TIMEOUT, SolverOutcome.ERROR):
            return primary
        fallback = GreedySolver().solve(snapshot, time_limit_seconds=min(5.0, time_limit_seconds))
        chosen = fallback if fallback.outcome in (SolverOutcome.OPTIMAL, SolverOutcome.FEASIBLE) else primary
        return replace(chosen, runtime_ms=primary.runtime_ms + fallback.runtime_ms,
                       metrics={**chosen.metrics, "fallback_attempted": True,
                                "algorithm_used": chosen.algorithm.value,
                                "primary_outcome": primary.outcome.value})

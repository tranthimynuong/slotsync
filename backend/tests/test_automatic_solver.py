from datetime import date
from unittest.mock import patch

import pytest

from app.models.enums import SolverAlgorithm, SolverOutcome
from app.scheduling.automatic_solver import AutomaticSolver
from app.scheduling.domain import RuleConfig, SchedulingSnapshot, SolverResult


def snapshot():
    return SchedulingSnapshot(date(2027, 1, 4), RuleConfig(), (), {}, (), ())


@pytest.mark.parametrize("outcome", [SolverOutcome.OPTIMAL, SolverOutcome.FEASIBLE, SolverOutcome.INFEASIBLE])
def test_completed_primary_result_does_not_rerun_or_relax_constraints(outcome):
    primary = SolverResult(SolverAlgorithm.CP_SAT, outcome, [], [], 10, {})
    with patch("app.scheduling.automatic_solver.CPSATSolver.solve", return_value=primary), \
         patch("app.scheduling.automatic_solver.GreedySolver.solve") as fallback:
        assert AutomaticSolver().solve(snapshot()) is primary
        fallback.assert_not_called()


@pytest.mark.parametrize("outcome", [SolverOutcome.TIMEOUT, SolverOutcome.ERROR])
def test_internal_fallback_returns_success_and_records_both_runtimes(outcome):
    primary = SolverResult(SolverAlgorithm.CP_SAT, outcome, [], [], 100, {})
    secondary = SolverResult(SolverAlgorithm.GREEDY, SolverOutcome.FEASIBLE, [], [], 20, {})
    with patch("app.scheduling.automatic_solver.CPSATSolver.solve", return_value=primary), \
         patch("app.scheduling.automatic_solver.GreedySolver.solve", return_value=secondary):
        result = AutomaticSolver().solve(snapshot())
    assert result.algorithm == SolverAlgorithm.GREEDY
    assert result.runtime_ms == 120
    assert result.metrics["fallback_attempted"] is True


def test_failed_fallback_never_claims_success():
    failed = SolverResult(SolverAlgorithm.CP_SAT, SolverOutcome.TIMEOUT, [], [], 10, {})
    secondary = SolverResult(SolverAlgorithm.GREEDY, SolverOutcome.ERROR, [], [], 20, {})
    with patch("app.scheduling.automatic_solver.CPSATSolver.solve", return_value=failed), \
         patch("app.scheduling.automatic_solver.GreedySolver.solve", return_value=secondary):
        assert AutomaticSolver().solve(snapshot()).outcome == SolverOutcome.TIMEOUT

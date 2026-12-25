from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ForbiddenError
from app.models.enums import ScheduleReadiness, ScheduleStatus, UserRole
from app.schemas.scheduling import SchedulePublishRequest
from app.viewmodels.schedule_publish_vm import SchedulePublishViewModel


def publication_case(status=ScheduleStatus.DRAFT, readiness=ScheduleReadiness.READY):
    owner = SimpleNamespace(db=MagicMock(), ops_repo=MagicMock(), sched_repo=MagicMock(),
        req_repo=MagicMock(), hr_repo=MagicMock(), validator=MagicMock())
    version = SimpleNamespace(id=uuid4(), revision=2, status=status,
        week_start=date(2027, 1, 4), leave_request_id=None, assignments=[])
    owner.sched_repo.get_schedule_version.return_value = version
    owner.ops_repo.find_idempotency.return_value = None
    owner._build_version_snapshot = MagicMock(return_value=(object(), object(), "current"))
    owner._validate_version_internal = MagicMock(return_value=SimpleNamespace(readiness=readiness))
    owner._commit_single_publish = MagicMock()
    owner.assert_version_scope = MagicMock()
    owner.validator.validate.return_value = SimpleNamespace(is_valid=True)
    owner.db.scalar.return_value = True
    owner.db.scalars.return_value = []
    return SchedulePublishViewModel(owner.db, owner=owner), owner, version


def actor(role):
    return SimpleNamespace(id=uuid4(), role=role)


META = RequestMeta("weekly-workflow", None, None, None)


@pytest.mark.parametrize("status", [ScheduleStatus.DRAFT, ScheduleStatus.REVIEW])
def test_manager_publishes_ready_draft_without_self_review(status):
    vm, owner, version = publication_case(status)
    vm.publish_batch(actor(UserRole.MANAGER), [(version.id, 2)], None, META)
    owner._commit_single_publish.assert_called_once()
    owner.db.commit.assert_called_once()


def test_team_lead_can_publish_ready_week_only_when_database_scope_allows():
    vm, owner, version = publication_case()
    vm.publish_batch(actor(UserRole.TEAM_LEAD), [(version.id, 2)], None, META)
    owner._commit_single_publish.assert_called_once()
    vm, owner, version = publication_case()
    owner.db.scalar.return_value = False
    with pytest.raises(ForbiddenError):
        vm.publish_batch(actor(UserRole.TEAM_LEAD), [(version.id, 2)], None, META)
    owner._commit_single_publish.assert_not_called()


def test_team_lead_cannot_self_approve_escalation_or_approve_leave():
    for status, leave_id in [(ScheduleStatus.REVIEW, None), (ScheduleStatus.DRAFT, uuid4())]:
        vm, owner, version = publication_case(status)
        with pytest.raises(ForbiddenError):
            vm.publish_batch(actor(UserRole.TEAM_LEAD), [(version.id, 2)], leave_id, META)
        owner._commit_single_publish.assert_not_called()


@pytest.mark.parametrize("readiness", [ScheduleReadiness.INVALID, ScheduleReadiness.STALE, ScheduleReadiness.WAITING_OT])
def test_direct_publication_keeps_all_readiness_guards(readiness):
    vm, owner, version = publication_case(readiness=readiness)
    with pytest.raises(BusinessRuleError):
        vm.publish_batch(actor(UserRole.MANAGER), [(version.id, 2)], None, META)
    owner._commit_single_publish.assert_not_called()
    owner.db.rollback.assert_called_once()


def test_manager_cannot_submit_review_to_themself():
    vm, owner, version = publication_case()
    with pytest.raises(ForbiddenError):
        vm.submit_review(actor(UserRole.MANAGER), version.id, SchedulePublishRequest(revision=2), META)
    owner.db.commit.assert_not_called()

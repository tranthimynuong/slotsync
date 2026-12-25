from datetime import date
from typing import Any
from uuid import UUID

from sqlalchemy.orm import Session

from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, NotFoundError
from app.core.time import now_utc
from app.models.enums import (
    AuditScope,
    LeaveStatus,
    OTLedgerSource,
    OTLedgerStatus,
    ScheduleReadiness,
    ScheduleStatus,
)
from app.models.identity import User
from app.models.operations import AuditLog, Notification, OvertimeLedger
from app.models.scheduling import PublicationBatch, ScheduleVersion
from app.repositories.hr_repo import HRRepository
from app.repositories.ops_repo import OperationsRepository
from app.repositories.request_repo import RequestRepository
from app.repositories.schedule_repo import ScheduleRepository
from app.scheduling.domain import SchedulingSnapshot
from app.scheduling.fingerprint import compute_data_fingerprint
from app.scheduling.validator import RuleValidator, compute_ot_slices
from app.schemas.scheduling import SchedulePublishRequest
from app.viewmodels.schedule_editor_vm import ScheduleEditorViewModel
from app.viewmodels.schedule_snapshot_builder import ScheduleSnapshotBuilder


class SchedulePublishViewModel:
    """Focused ViewModel for review submission and atomic ACID schedule publication."""

    def __init__(self, db: Session, *, owner: Any = None) -> None:
        self.db = db
        self._owner = owner
        self.hr_repo = HRRepository(db)
        self.req_repo = RequestRepository(db)
        self.sched_repo = ScheduleRepository(db)
        self.ops_repo = OperationsRepository(db)
        self.validator = RuleValidator()

    def _attr(self, name: str):
        if self._owner is not None and hasattr(self._owner, name):
            return getattr(self._owner, name)
        return getattr(self, name)

    def submit_review(
        self,
        actor: User,
        version_id: UUID,
        payload: SchedulePublishRequest,
        meta: RequestMeta,
    ) -> ScheduleVersion:
        db = self._attr("db")
        sched_repo = self._attr("sched_repo")
        ops_repo = self._attr("ops_repo")
        builder = ScheduleSnapshotBuilder(db, owner=self._owner)
        build_ver_fn = (
            self._owner._build_version_snapshot
            if self._owner is not None and hasattr(self._owner, "_build_version_snapshot")
            else builder.build_version_snapshot
        )
        validate_fn = (
            self._owner._validate_version_internal
            if self._owner is not None and hasattr(self._owner, "_validate_version_internal")
            else builder.validate_version_internal
        )

        if self._owner is not None and hasattr(self._owner, "assert_version_scope"):
            self._owner.assert_version_scope(actor, version_id)
        else:
            ScheduleEditorViewModel(db, owner=self._owner).assert_version_scope(actor, version_id)

        ver = sched_repo.get_schedule_version(version_id, for_update=True)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        if ver.revision != payload.revision:
            raise ConflictError("Bản nháp đã được thay đổi đồng thời (409 Conflict).")
        if ver.status != ScheduleStatus.DRAFT:
            raise BusinessRuleError("BR08", "Chỉ bản nháp mới có thể gửi kiểm tra.")
        snapshot, _, current_fp = build_ver_fn(ver)
        result = validate_fn(ver, snapshot, current_fp)
        if result.readiness != ScheduleReadiness.READY:
            db.commit()
            raise BusinessRuleError("BR08", f"Lịch chưa sẵn sàng: {result.readiness.value}.")
        ver.status = ScheduleStatus.REVIEW
        ver.revision += 1
        ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="SCHEDULE_SUBMITTED_FOR_REVIEW",
                entity_type="schedule_version",
                entity_id=ver.id,
                before_state={"status": ScheduleStatus.DRAFT.value},
                after_state={"status": ScheduleStatus.REVIEW.value},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        db.commit()
        db.refresh(ver)
        return ver

    def publish_batch(
        self,
        actor: User,
        version_items: list[tuple[UUID, int]],
        leave_request_id: UUID | None,
        meta: RequestMeta,
        *,
        commit: bool = True,
    ) -> list[ScheduleVersion]:
        """Atomic multi-week publication (+ optional leave approval) in ONE ACID transaction (BR10, T06)."""
        db = self._attr("db")
        ops_repo = self._attr("ops_repo")
        sched_repo = self._attr("sched_repo")
        req_repo = self._attr("req_repo")
        hr_repo = self._attr("hr_repo")
        validator = self._attr("validator")
        builder = ScheduleSnapshotBuilder(db, owner=self._owner)
        build_ver_fn = (
            self._owner._build_version_snapshot
            if self._owner is not None and hasattr(self._owner, "_build_version_snapshot")
            else builder.build_version_snapshot
        )
        validate_fn = (
            self._owner._validate_version_internal
            if self._owner is not None and hasattr(self._owner, "_validate_version_internal")
            else builder.validate_version_internal
        )
        commit_single_fn = (
            self._owner._commit_single_publish
            if self._owner is not None and hasattr(self._owner, "_commit_single_publish")
            else self.commit_single_publish
        )

        now = now_utc()
        request_hash = compute_data_fingerprint(
            {
                "versions": sorted((str(vid), rev) for vid, rev in version_items),
                "leave_request_id": str(leave_request_id) if leave_request_id else None,
            }
        )
        key = meta.idempotency_key if commit else None
        previous = ops_repo.find_idempotency(actor.id, "schedules/publish", key, request_hash)
        if previous:
            prior = [sched_repo.get_schedule_version(UUID(vid)) for vid in previous.response_body["version_ids"]]
            if any(ver is None for ver in prior):
                raise ConflictError("Phiên bản công bố trước đó không còn tồn tại.")
            return [ver for ver in prior if ver is not None]
        if not version_items or len({vid for vid, _ in version_items}) != len(version_items):
            raise BusinessRuleError("BR10", "Danh sách phiên bản công bố phải khác rỗng và không trùng lặp.")
        versions: list[ScheduleVersion] = []
        for vid, expected_rev in sorted(version_items, key=lambda x: str(x[0])):
            ver = sched_repo.get_schedule_version(vid, for_update=True)
            if ver is None:
                raise NotFoundError(f"Không tìm thấy phiên bản lịch {vid}.")
            if ver.revision != expected_rev:
                raise ConflictError("Bản nháp đã bị thay đổi đồng thời (409 Conflict).")
            if ver.status != ScheduleStatus.REVIEW:
                raise BusinessRuleError("BR08", f"Phiên bản lịch {vid} không ở trạng thái REVIEW.")
            versions.append(ver)
        if len({ver.week_start for ver in versions}) != len(versions):
            raise BusinessRuleError("BR10", "Chỉ được công bố một phiên bản cho mỗi tuần.")
        for week_start in sorted({ver.week_start for ver in versions}):
            sched_repo.lock_week(week_start)
        if any(ver.leave_request_id != leave_request_id for ver in versions):
            raise BusinessRuleError("BR10", "Bản nháp không thuộc đúng đơn nghỉ được chọn.")

        if leave_request_id is not None:
            leave_obj = req_repo.get_leave_request(leave_request_id)
            if leave_obj is None:
                raise NotFoundError("Không tìm thấy đơn nghỉ phép liên quan.")
            if leave_obj.status not in (LeaveStatus.PENDING, LeaveStatus.APPROVED):
                raise BusinessRuleError("BR10", "Đơn nghỉ không còn hợp lệ.")
            affected_weeks = {
                a.version.week_start
                for a in sched_repo.list_published_assignments_in_window(
                    window_start=leave_obj.start_at, window_end=leave_obj.end_at
                )
                if a.employee_id == leave_obj.employee_id
            }
            if not affected_weeks.issubset({ver.week_start for ver in versions}):
                raise BusinessRuleError("BR10", "Thiếu bản nháp thay thế cho tuần bị ảnh hưởng.")
            if leave_obj.status == LeaveStatus.PENDING:
                leave_obj.status = LeaveStatus.APPROVED
                leave_obj.reviewer_id = actor.id
                leave_obj.reviewed_at = now
                db.flush()
                employee = hr_repo.get_employee(leave_obj.employee_id)
                if employee and employee.user_id:
                    ops_repo.add_notification(
                        Notification(
                            user_id=employee.user_id,
                            type="LEAVE_DECISION",
                            title="Đơn nghỉ đã được duyệt",
                            body="Lịch thay thế đã được chuẩn bị để công bố.",
                            payload={"leave_request_id": str(leave_obj.id)},
                        )
                    )
                ops_repo.add_audit_log(
                    AuditLog(
                        actor_user_id=actor.id,
                        audit_scope=AuditScope.SCHEDULING,
                        action="LEAVE_DECISION_RECORDED",
                        entity_type="leave_request",
                        entity_id=leave_obj.id,
                        before_state={"status": LeaveStatus.PENDING.value},
                        after_state={"status": LeaveStatus.APPROVED.value},
                        request_id=meta.request_id,
                        ip_address=meta.ip_address,
                        user_agent=meta.user_agent,
                    )
                )

        batch = PublicationBatch(
            leave_request_id=leave_request_id,
            published_by=actor.id,
        )
        sched_repo.add_publication_batch(batch)

        try:
            validated = []
            for ver in versions:
                snapshot, _, current_fp = build_ver_fn(ver)
                validation = validate_fn(ver, snapshot, current_fp)
                if validation.readiness != ScheduleReadiness.READY:
                    raise BusinessRuleError(
                        "BR08",
                        f"Bản nháp tuần {ver.week_start} chưa đạt READY ({validation.readiness.value}). Đã rollback toàn bộ.",
                        details={"week_start": ver.week_start.isoformat(), "readiness": validation.readiness.value},
                    )
                validated.append((ver, snapshot))
            for ver, snapshot in validated:
                commit_single_fn(actor, ver, batch, meta, snapshot=snapshot)
            db.flush()
            for ver in versions:
                snapshot, _, _ = build_ver_fn(ver)
                report = validator.validate(
                    snapshot, [ScheduleSnapshotBuilder.to_assignment_spec(a) for a in ver.assignments]
                )
                if not report.is_valid:
                    raise BusinessRuleError("BR10", "Lịch thay thế nhiều tuần chưa hợp lệ khi kiểm tra chung.")
            if commit:
                ops_repo.save_idempotency(
                    actor.id,
                    "schedules/publish",
                    key,
                    request_hash,
                    200,
                    {"version_ids": [str(ver.id) for ver in versions]},
                )
                db.commit()
        except Exception:
            db.rollback()
            raise
        return versions

    def publish_schedule(
        self,
        actor: User,
        version_id: UUID,
        payload: SchedulePublishRequest,
        meta: RequestMeta,
    ) -> ScheduleVersion:
        return self.publish_batch(actor, [(version_id, payload.revision)], None, meta)[0]

    def publish_multi_week_atomic(
        self,
        *,
        actor: User,
        version_ids: list[UUID],
        required_weeks: list[date],
        leave_request_id: UUID,
        meta: RequestMeta,
    ) -> list[ScheduleVersion]:
        sched_repo = self._attr("sched_repo")
        ops_repo = self._attr("ops_repo")
        builder = ScheduleSnapshotBuilder(self._attr("db"), owner=self._owner)
        build_ver_fn = (
            self._owner._build_version_snapshot
            if self._owner is not None and hasattr(self._owner, "_build_version_snapshot")
            else builder.build_version_snapshot
        )
        validate_fn = (
            self._owner._validate_version_internal
            if self._owner is not None and hasattr(self._owner, "_validate_version_internal")
            else builder.validate_version_internal
        )

        items = []
        covered = set()
        for vid in sorted(version_ids):
            ver = sched_repo.get_schedule_version(vid, for_update=True)
            if ver is None:
                raise NotFoundError("Không tìm thấy bản nháp thay thế.")
            if ver.status == ScheduleStatus.DRAFT:
                snapshot, _, current_fp = build_ver_fn(ver)
                validation = validate_fn(ver, snapshot, current_fp)
                if validation.readiness != ScheduleReadiness.READY:
                    raise BusinessRuleError("BR08", "Bản nháp thay thế chưa sẵn sàng để công bố.")
                ver.status = ScheduleStatus.REVIEW
                ver.revision += 1
                ops_repo.add_audit_log(
                    AuditLog(
                        actor_user_id=actor.id,
                        audit_scope=AuditScope.SCHEDULING,
                        action="SCHEDULE_SUBMITTED_FOR_REVIEW",
                        entity_type="schedule_version",
                        entity_id=ver.id,
                        before_state={"status": ScheduleStatus.DRAFT.value},
                        after_state={"status": ScheduleStatus.REVIEW.value},
                        request_id=meta.request_id,
                        ip_address=meta.ip_address,
                        user_agent=meta.user_agent,
                    )
                )
            items.append((ver.id, ver.revision))
            covered.add(ver.week_start)
        if not set(required_weeks).issubset(covered):
            raise BusinessRuleError("BR10", "Thiếu bản nháp thay thế cho tuần bị ảnh hưởng.")
        return self.publish_batch(actor, items, leave_request_id, meta, commit=False)

    def commit_single_publish(
        self,
        actor: User,
        ver: ScheduleVersion,
        batch: PublicationBatch,
        meta: RequestMeta,
        *,
        snapshot: SchedulingSnapshot | None = None,
    ) -> None:
        db = self._attr("db")
        sched_repo = self._attr("sched_repo")
        hr_repo = self._attr("hr_repo")
        ops_repo = self._attr("ops_repo")
        builder = ScheduleSnapshotBuilder(db, owner=self._owner)
        build_ver_fn = (
            self._owner._build_version_snapshot
            if self._owner is not None and hasattr(self._owner, "_build_version_snapshot")
            else builder.build_version_snapshot
        )

        now = now_utc()
        old_pub = sched_repo.get_published_version(ver.week_start)
        if old_pub is not None and old_pub.id != ver.id:
            old_pub.status = ScheduleStatus.SUPERSEDED
            db.flush()

        ver.status = ScheduleStatus.PUBLISHED
        ver.readiness = ScheduleReadiness.READY
        ver.publication_batch_id = batch.id
        ver.published_by = actor.id
        ver.published_at = now
        ver.revision += 1

        if snapshot is None:
            snapshot, _, _ = build_ver_fn(ver)
        emp_spec_map = {e.id: e for e in snapshot.employees}
        emp_orm_map = {e.id: e for e in hr_repo.list_employees()}

        committed_entries: list[OvertimeLedger] = []
        notified_users: set[UUID] = set()
        for a in ver.assignments:
            if a.employee_id in emp_spec_map and a.overtime_minutes > 0:
                _, slices = compute_ot_slices(emp_spec_map[a.employee_id], a.start_at, a.end_at)
                for cal_day, mins in slices.items():
                    committed_entries.append(
                        OvertimeLedger(
                            employee_id=a.employee_id,
                            source=OTLedgerSource.SCHEDULE_ASSIGNMENT,
                            version_id=ver.id,
                            assignment_id=a.id,
                            calendar_date=cal_day,
                            ot_minutes=mins,
                            status=OTLedgerStatus.COMMITTED,
                        )
                    )
            emp_orm = emp_orm_map.get(a.employee_id)
            if emp_orm and emp_orm.user_id and emp_orm.user_id not in notified_users:
                notified_users.add(emp_orm.user_id)
                ops_repo.add_notification(
                    Notification(
                        user_id=emp_orm.user_id,
                        type="SCHEDULE_PUBLISHED",
                        title=f"Lịch làm việc tuần {ver.week_start} đã được công bố",
                        body="Vui lòng kiểm tra ca làm việc cá nhân của bạn.",
                        payload={"version_id": str(ver.id), "week_start": ver.week_start.isoformat()},
                    )
                )

        ops_repo.replace_version_ot_ledger(ver.id, committed_entries)
        ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="SCHEDULE_PUBLISHED",
                entity_type="schedule_version",
                entity_id=ver.id,
                after_state={"week_start": ver.week_start.isoformat(), "version_no": ver.version_no},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )

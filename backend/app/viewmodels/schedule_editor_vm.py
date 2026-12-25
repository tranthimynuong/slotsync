from datetime import date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import segment_bounds
from app.models.enums import AuditScope, EmployeeStatus, ScheduleStatus, UserRole
from app.models.identity import User
from app.models.operations import AuditLog
from app.models.scheduling import Assignment, ScheduleVersion
from app.repositories.hr_repo import HRRepository
from app.repositories.ops_repo import OperationsRepository
from app.repositories.planning_repo import PlanningRepository
from app.repositories.schedule_repo import ScheduleRepository
from app.repositories.shift_repo import ShiftRepository
from app.scheduling.recommender import evaluate_candidates
from app.scheduling.validator import RuleValidator, compute_ot_slices
from app.schemas.scheduling import (
    AssignmentOut,
    AssignmentPatchRequest,
    MyAssignmentOut,
    ScheduleDiffItemOut,
    ScheduleDiffOut,
    ScheduleValidationOut,
    ScheduleVersionDetailOut,
)
from app.viewmodels.schedule_snapshot_builder import ScheduleSnapshotBuilder


class ScheduleEditorViewModel:
    """Focused ViewModel for reading, scoping, diffing, recommending, and editing draft schedules."""

    def __init__(self, db: Session, *, owner: Any = None) -> None:
        self.db = db
        self._owner = owner
        self.hr_repo = HRRepository(db)
        self.sched_repo = ScheduleRepository(db)
        self.planning_repo = PlanningRepository(db)
        self.shift_repo = ShiftRepository(db)
        self.ops_repo = OperationsRepository(db)
        self.validator = RuleValidator()

    def _attr(self, name: str):
        if self._owner is not None and hasattr(self._owner, name):
            return getattr(self._owner, name)
        return getattr(self, name)

    def assert_week_scope(self, actor: User, week_start: date) -> None:
        if actor.role == UserRole.MANAGER:
            return
        if actor.role == UserRole.TEAM_LEAD and self._attr("db").scalar(
            text("SELECT slotsync.can_write_week(:week)"), {"week": week_start}
        ) is True:
            return
        raise ForbiddenError("Tuần này nằm ngoài phạm vi điều phối được giao. Hãy đề xuất Quản lý hỗ trợ.")

    def assert_version_scope(self, actor: User, version_id: UUID) -> None:
        sched_repo = self._attr("sched_repo")
        version = sched_repo.get_schedule_version(version_id)
        if version is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        self.assert_week_scope(actor, version.week_start)

    def get_my_published_schedule(self, actor: User, week_start: date) -> list[Assignment]:
        hr_repo = self._attr("hr_repo")
        sched_repo = self._attr("sched_repo")
        emp = hr_repo.get_employee_by_user(actor.id)
        if emp is None:
            return []
        pub = sched_repo.get_published_version(week_start)
        if pub is None:
            return []
        return [a for a in pub.assignments if a.employee_id == emp.id]

    def get_my_published_schedule_with_modules(
        self,
        actor: User,
        week_start: date,
    ) -> list[MyAssignmentOut]:
        """Return employee's published assignments enriched with module names (zero DB queries in router)."""
        rows = self.get_my_published_schedule(actor, week_start)
        module_ids = {a.module_id for a in rows if a.module_id is not None}
        module_names = self.planning_repo.map_module_names(module_ids)
        return [
            MyAssignmentOut(
                **AssignmentOut.model_validate(a).model_dump(),
                module_name=module_names.get(a.module_id) if a.module_id else None,
            )
            for a in rows
        ]

    def scope_schedule_detail(self, actor: User, detail: ScheduleVersionDetailOut) -> ScheduleVersionDetailOut:
        """Apply 5-role scope filtering (TEAM_LEAD sees only own teams)."""
        if actor.role == UserRole.TEAM_LEAD:
            hr_repo = self._attr("hr_repo")
            team_ids = {t.id for t in hr_repo.get_teams_by_lead(actor.id)}
            detail.assignments = [
                a
                for a in detail.assignments
                if a.home_team_id in team_ids or a.assigned_team_id in team_ids
            ]
            detail.assignment_count = len(detail.assignments)
            visible_shifts = {a.shift_id for a in detail.assignments}
            detail.shortages = [s for s in detail.shortages if s.shift_id in visible_shifts]
            detail.shortage_count = len(detail.shortages)
        return detail

    def list_schedules(self, week_start: date | None = None) -> list[ScheduleVersion]:
        return self._attr("sched_repo").list_schedule_versions(week_start=week_start)

    def list_schedules_for_actor(self, actor: User, week_start: date | None = None) -> list[ScheduleVersion]:
        sched_repo = self._attr("sched_repo")
        hr_repo = self._attr("hr_repo")
        if actor.role != UserRole.TEAM_LEAD:
            return sched_repo.list_schedule_versions(week_start=week_start)

        rows = sched_repo.list_schedule_versions(week_start=week_start, include_counts=False)
        if not rows:
            return []
        team_ids = {t.id for t in hr_repo.get_teams_by_lead(actor.id)}
        counts = sched_repo.get_team_counts_for_versions([r.id for r in rows], team_ids)
        scoped: list[ScheduleVersion] = []
        for row in rows:
            if row.id in counts:
                a_cnt, s_cnt = counts[row.id]
                row._assignment_count = a_cnt
                row._shortage_count = s_cnt
                scoped.append(row)
        return scoped

    def get_schedule(self, actor: User, version_id: UUID) -> ScheduleVersionDetailOut:
        ver = self._attr("sched_repo").get_schedule_version(version_id)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        detail = ScheduleVersionDetailOut.model_validate(ver)
        return self.scope_schedule_detail(actor, detail)

    def diff_schedules(self, version_id: UUID, compare_to_id: UUID) -> ScheduleDiffOut:
        sched_repo = self._attr("sched_repo")
        v1 = sched_repo.get_schedule_version(version_id)
        v2 = sched_repo.get_schedule_version(compare_to_id)
        if v1 is None or v2 is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch để so sánh.")

        def key_fn(a: Assignment):
            return (a.employee_id, a.shift_id, a.position_id, a.slot_no, a.segment_no)

        map1 = {key_fn(a): a for a in v1.assignments}
        map2 = {key_fn(a): a for a in v2.assignments}

        items: list[ScheduleDiffItemOut] = []
        for k, a in map1.items():
            if k not in map2:
                items.append(
                    ScheduleDiffItemOut(
                        change_type="ADDED",
                        employee_id=a.employee_id,
                        shift_id=a.shift_id,
                        position_id=a.position_id,
                        slot_no=a.slot_no,
                        segment_no=a.segment_no,
                        start_at=a.start_at,
                        end_at=a.end_at,
                    )
                )
        for k, a in map2.items():
            if k not in map1:
                items.append(
                    ScheduleDiffItemOut(
                        change_type="REMOVED",
                        employee_id=a.employee_id,
                        shift_id=a.shift_id,
                        position_id=a.position_id,
                        slot_no=a.slot_no,
                        segment_no=a.segment_no,
                        start_at=a.start_at,
                        end_at=a.end_at,
                    )
                )
        return ScheduleDiffOut(
            version_id=version_id,
            compare_to_id=compare_to_id,
            changed_count=len(items),
            items=items,
        )

    def diff_for_actor(self, actor: User, version_id: UUID, compare_to: UUID) -> ScheduleDiffOut:
        result = self.diff_schedules(version_id, compare_to)
        if actor.role == UserRole.TEAM_LEAD:
            allowed = {
                (a.employee_id, a.shift_id)
                for key in (version_id, compare_to)
                for a in self.get_schedule(actor, key).assignments
            }
            result.items = [item for item in result.items if (item.employee_id, item.shift_id) in allowed]
            result.changed_count = len(result.items)
        return result

    def delete_draft(self, actor: User, version_id: UUID, meta: RequestMeta) -> None:
        db = self._attr("db")
        sched_repo = self._attr("sched_repo")
        ops_repo = self._attr("ops_repo")
        self.assert_version_scope(actor, version_id)
        ver = sched_repo.get_schedule_version(version_id, for_update=True)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        if ver.status != ScheduleStatus.DRAFT:
            raise BusinessRuleError("BR08", "Chỉ được phép xóa bản nháp (DRAFT), không được xóa lịch đã công bố.")
        sched_repo.delete_schedule_version(ver)
        ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="DRAFT_DELETED",
                entity_type="schedule_version",
                entity_id=version_id,
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        db.commit()

    def list_candidates(
        self,
        version_id: UUID,
        shift_id: UUID,
        position_id: UUID,
        start_at: datetime,
        end_at: datetime,
        exclude_assignment_ids: set[UUID] | None = None,
    ) -> list[dict]:
        sched_repo = self._attr("sched_repo")
        validator = self._attr("validator")
        builder = ScheduleSnapshotBuilder(self.db, owner=self._owner)
        ver = sched_repo.get_schedule_version(version_id)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        build_ver_fn = (
            self._owner._build_version_snapshot
            if self._owner is not None and hasattr(self._owner, "_build_version_snapshot")
            else builder.build_version_snapshot
        )
        snapshot, _, _ = build_ver_fn(ver)
        shift_map = {s.id: s for s in snapshot.shifts}
        shift = shift_map.get(shift_id)
        if shift is None:
            raise NotFoundError("Không tìm thấy ca làm việc.")

        excl = exclude_assignment_ids or set()
        kept_specs = [ScheduleSnapshotBuilder.to_assignment_spec(a) for a in ver.assignments if a.id not in excl]
        segment_pairs = [
            (p, *segment_bounds(shift.start_at, shift.split_minutes, shift.duration_minutes, p))
            for p in (1, 2)
        ]
        requested = [(p, s, e) for p, s, e in segment_pairs if start_at <= s and e <= end_at]
        if not requested or requested[0][1] != start_at or requested[-1][2] != end_at:
            raise BusinessRuleError("BR01", "Khoảng thời gian phải khớp một hoặc hai đoạn ca.")
        return evaluate_candidates(
            snapshot,
            kept_specs,
            shift,
            position_id,
            requested,
            validator,
            include_ineligible=True,
        )

    def patch_assignments(
        self,
        actor: User,
        version_id: UUID,
        payload: AssignmentPatchRequest,
        meta: RequestMeta,
    ) -> ScheduleValidationOut:
        db = self._attr("db")
        sched_repo = self._attr("sched_repo")
        hr_repo = self._attr("hr_repo")
        shift_repo = self._attr("shift_repo")
        ops_repo = self._attr("ops_repo")
        builder = ScheduleSnapshotBuilder(db, owner=self._owner)

        self.assert_version_scope(actor, version_id)
        ver = sched_repo.get_schedule_version(version_id, for_update=True)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
        if ver.status != ScheduleStatus.DRAFT:
            raise BusinessRuleError("BR08", "Chỉ được chỉnh sửa trên phiên bản lịch DRAFT.")
        if ver.revision != payload.revision:
            raise ConflictError("Bản nháp đã bị thay đổi bởi thao tác khác (revision không khớp).")

        emp_map = {e.id: e for e in hr_repo.list_employees(status=EmployeeStatus.ACTIVE)}
        shift_map = {s.id: s for s in shift_repo.list_shifts_for_week(ver.week_start)}

        delete_ids = set(payload.delete_assignment_ids)
        for a in list(ver.assignments):
            if a.id in delete_ids:
                if a.is_locked:
                    raise BusinessRuleError("BR09", "Không được xóa phân công của ca đã bắt đầu.")
                db.delete(a)
        db.flush()

        for item in payload.upserts:
            emp = emp_map.get(item.employee_id)
            shift = shift_map.get(item.shift_id)
            if emp is None or shift is None:
                raise BusinessRuleError("BR02", "Nhân viên hoặc ca làm việc không hợp lệ.")
            seg_s, seg_e = segment_bounds(
                shift.start_at,
                shift.template.split_minutes if shift.template else 240,
                shift.template.duration_minutes if shift.template else 480,
                item.segment_no,
            )
            new_asgn = Assignment(
                version_id=ver.id,
                module_id=shift.module_id,
                employee_id=emp.id,
                shift_id=shift.id,
                position_id=item.position_id,
                slot_no=item.slot_no,
                segment_no=item.segment_no,
                is_split=item.is_split,
                home_team_id=emp.team_id,
                assigned_team_id=emp.team_id,
                start_at=seg_s,
                end_at=seg_e,
                overtime_minutes=0,
                is_locked=False,
            )
            db.add(new_asgn)
        db.flush()

        ver.revision += 1
        db.flush()
        db.refresh(ver)

        build_ver_fn = (
            self._owner._build_version_snapshot
            if self._owner is not None and hasattr(self._owner, "_build_version_snapshot")
            else builder.build_version_snapshot
        )
        sync_ot_fn = (
            self._owner._sync_ot_for_version
            if self._owner is not None and hasattr(self._owner, "_sync_ot_for_version")
            else builder.sync_ot_for_version
        )
        validate_fn = (
            self._owner._validate_version_internal
            if self._owner is not None and hasattr(self._owner, "_validate_version_internal")
            else builder.validate_version_internal
        )

        snapshot, rv, current_fp = build_ver_fn(ver)
        emp_spec_map = {e.id: e for e in snapshot.employees}
        shift_spec_map = {s.id: s for s in snapshot.shifts}
        for a in ver.assignments:
            sh_spec = shift_spec_map.get(a.shift_id)
            if sh_spec is not None:
                a.module_id = sh_spec.module_id
                if sh_spec.expected_team_id is not None:
                    a.assigned_team_id = sh_spec.expected_team_id
            if a.employee_id in emp_spec_map:
                ot_m, _ = compute_ot_slices(emp_spec_map[a.employee_id], a.start_at, a.end_at)
                a.overtime_minutes = ot_m

        sync_ot_fn(ver, snapshot, rv, actor_id=actor.id)
        ver.data_fingerprint = current_fp

        ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="ASSIGNMENT_UPDATED",
                entity_type="schedule_version",
                entity_id=ver.id,
                after_state={"revision": ver.revision},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        validation = validate_fn(ver, snapshot, current_fp)
        if validation.violations:
            db.rollback()
            raise BusinessRuleError(
                "ERR_INVALID_ASSIGNMENTS",
                "Phân công vi phạm quy tắc nghiệp vụ.",
                details=[v.model_dump(mode="json") for v in validation.violations],
            )
        db.commit()
        return validation

    def validate_schedule(self, version_id: UUID) -> ScheduleValidationOut:
        db = self._attr("db")
        sched_repo = self._attr("sched_repo")
        builder = ScheduleSnapshotBuilder(db, owner=self._owner)
        ver = sched_repo.get_schedule_version(version_id, for_update=True)
        if ver is None:
            raise NotFoundError("Không tìm thấy phiên bản lịch.")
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
        snapshot, _, current_fp = build_ver_fn(ver)
        result = validate_fn(ver, snapshot, current_fp)
        db.commit()
        return result

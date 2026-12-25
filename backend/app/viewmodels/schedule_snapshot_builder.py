from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import BusinessRuleError, ConflictError
from app.core.time import VN_TZ, now_utc, rotation_team_code, week_bounds_utc
from app.models.enums import (
    EmployeeStatus,
    LeaveStatus,
    OptimizationMode,
    OTLedgerSource,
    OTLedgerStatus,
    OTRequestStatus,
    PreferenceType,
    ScheduleReadiness,
    ScheduleStatus,
)
from app.models.operations import Notification, OvertimeLedger, OvertimeRequest
from app.models.planning import (
    AnnualOperatingPlan,
    AnnualPlanRule,
    EmployeeModule,
    MonthlyWorkforcePlan,
    OvertimeRegistration,
)
from app.models.scheduling import (
    Assignment,
    RuleVersion,
    ScheduleShortage,
    ScheduleVersion,
)
from app.models.shifts import RotationConfig
from app.repositories.hr_repo import HRRepository
from app.repositories.ops_repo import OperationsRepository
from app.repositories.request_repo import RequestRepository
from app.repositories.schedule_repo import ScheduleRepository
from app.repositories.shift_repo import ShiftRepository
from app.scheduling.domain import (
    AssignmentSpec,
    CapabilityWindow,
    DemandSpec,
    EmployeeSpec,
    ModuleWindow,
    RuleConfig,
    SchedulingSnapshot,
    ShiftSpec,
)
from app.scheduling.fingerprint import (
    compute_assignment_signature,
    compute_data_fingerprint,
    serialize_snapshot,
)
from app.scheduling.validator import RuleValidator, compute_ot_slices
from app.schemas.scheduling import ScheduleValidationOut, ShortageOut, ValidationViolationOut


class ScheduleSnapshotBuilder:
    """Focused builder for scheduling snapshots, fingerprints, OT sync, and readiness validation."""

    def __init__(self, db: Session, *, owner: Any = None) -> None:
        self.db = db
        self._owner = owner
        self._hr_repo = HRRepository(db)
        self._shift_repo = ShiftRepository(db)
        self._req_repo = RequestRepository(db)
        self._sched_repo = ScheduleRepository(db)
        self._ops_repo = OperationsRepository(db)
        self._validator = RuleValidator()

    def _attr(self, name: str):
        if self._owner is not None and hasattr(self._owner, name):
            return getattr(self._owner, name)
        return getattr(self, f"_{name}")

    @staticmethod
    def to_assignment_spec(a: Assignment) -> AssignmentSpec:
        return AssignmentSpec(
            employee_id=a.employee_id,
            shift_id=a.shift_id,
            position_id=a.position_id,
            slot_no=a.slot_no,
            segment_no=a.segment_no,
            start_at=a.start_at,
            end_at=a.end_at,
            home_team_id=a.home_team_id,
            assigned_team_id=a.assigned_team_id,
            overtime_minutes=a.overtime_minutes,
            is_split=a.is_split,
            is_locked=a.is_locked,
        )

    def build_snapshot(
        self,
        week_start: date,
        *,
        mode: OptimizationMode = OptimizationMode.INITIAL,
        base_version_id: UUID | None = None,
        replan_at: datetime | None = None,
        exclude_ot_version_id: UUID | None = None,
        leave_request_id: UUID | None = None,
    ) -> tuple[SchedulingSnapshot, RuleVersion, str]:
        db = self._owner.db if self._owner is not None and hasattr(self._owner, "db") else self.db
        sched_repo = self._attr("sched_repo")
        hr_repo = self._attr("hr_repo")
        shift_repo = self._attr("shift_repo")
        req_repo = self._attr("req_repo")
        ops_repo = self._attr("ops_repo")

        rv = sched_repo.get_active_rule_version()
        if rv is None:
            raise BusinessRuleError("ERR_NO_ACTIVE_RULE", "Chưa có phiên bản quy tắc nghiệp vụ hiệu lực.")

        rules = RuleConfig(
            min_rest_hours=rv.min_rest_hours,
            max_shifts_week=rv.max_shifts_week,
            max_hours_week=rv.max_hours_week,
            ot_daily_limit_minutes=rv.ot_daily_limit_minutes,
            ot_monthly_limit_minutes=rv.ot_monthly_limit_minutes,
            ot_yearly_limit_minutes=rv.ot_yearly_limit_minutes,
            ot_response_ttl_hours=rv.ot_response_ttl_hours,
            ot_min_lead_hours=rv.ot_min_lead_hours,
        )

        week_start_utc, week_end_utc = week_bounds_utc(week_start)
        boundary_start = week_start_utc - timedelta(hours=36)
        boundary_end = week_end_utc + timedelta(hours=36)

        active_emps = hr_repo.list_employees(status=EmployeeStatus.ACTIVE)
        week_end = week_start + timedelta(days=6)
        module_rows = list(
            db.scalars(
                select(EmployeeModule).where(
                    EmployeeModule.valid_from <= week_end,
                    EmployeeModule.valid_to.is_(None) | (EmployeeModule.valid_to >= week_start),
                )
            )
        )
        modules_by_emp: dict[UUID, list[ModuleWindow]] = defaultdict(list)
        for membership in module_rows:
            modules_by_emp[membership.employee_id].append(
                ModuleWindow(
                    module_id=membership.module_id,
                    valid_from=membership.valid_from,
                    valid_to=membership.valid_to,
                )
            )
        pos_caps = hr_repo.get_position_required_caps_map()
        shifts = shift_repo.list_shifts_for_week(week_start)
        demands = shift_repo.list_demands_for_week(week_start)
        work_plans = hr_repo.list_work_plans(week_start=week_start)
        approved_leaves = req_repo.list_leave_requests(
            status=LeaveStatus.APPROVED,
            overlap_start=boundary_start,
            overlap_end=boundary_end,
        )
        if leave_request_id is not None:
            proposed_leave = req_repo.get_leave_request(leave_request_id)
            if proposed_leave is None or proposed_leave.status not in (LeaveStatus.PENDING, LeaveStatus.APPROVED):
                raise BusinessRuleError("BR10", "Đơn nghỉ liên quan không còn hợp lệ.")
            if proposed_leave.end_at <= boundary_start or proposed_leave.start_at >= boundary_end:
                raise BusinessRuleError("BR10", "Đơn nghỉ không liên quan đến tuần lập lịch.")
            if all(leave.id != proposed_leave.id for leave in approved_leaves):
                approved_leaves.append(proposed_leave)
        prefs = req_repo.list_preferences(week_start=week_start)
        boundary_asgns = sched_repo.list_published_assignments_in_window(
            window_start=boundary_start,
            window_end=boundary_end,
            exclude_week=week_start,
        )
        current_published = sched_repo.get_published_version(week_start)
        committed_ot = ops_repo.get_committed_ot_by_employee_day(
            year=week_start.year,
            end_year=(week_start + timedelta(days=7)).year,
            exclude_version_id=current_published.id if current_published else exclude_ot_version_id,
        )

        wp_by_emp: dict[UUID, list[tuple[datetime, datetime]]] = defaultdict(list)
        for wp in work_plans:
            wp_by_emp[wp.employee_id].append((wp.start_at, wp.end_at))

        leaves_by_emp: dict[UUID, list[tuple[datetime, datetime]]] = defaultdict(list)
        for lv in approved_leaves:
            leaves_by_emp[lv.employee_id].append((lv.start_at, lv.end_at))

        boundary_by_emp: dict[UUID, list[tuple[datetime, datetime]]] = defaultdict(list)
        for ba in boundary_asgns:
            boundary_by_emp[ba.employee_id].append((ba.start_at, ba.end_at))

        emp_specs = tuple(
            EmployeeSpec(
                id=e.id,
                emp_code=e.emp_code,
                full_name=e.full_name,
                team_id=e.team_id,
                effective_from=e.effective_from,
                effective_to=e.effective_to,
                allowed_modules=tuple(modules_by_emp.get(e.id, [])),
                capabilities=tuple(
                    CapabilityWindow(
                        capability_id=c.capability_id,
                        valid_from=c.valid_from,
                        valid_to=c.valid_to,
                    )
                    for c in e.capabilities
                ),
                work_plan_intervals=tuple(wp_by_emp.get(e.id, [])),
                approved_leaves=tuple(leaves_by_emp.get(e.id, [])),
                boundary_assignments=tuple(boundary_by_emp.get(e.id, [])),
                committed_ot_by_day=dict(committed_ot.get(e.id, {})),
            )
            for e in active_emps
        )

        rotation = hr_repo.get_rotation_config("ROT_4T_3S_8H") or hr_repo.get_rotation_config("CYCLE_42D_4TEAMS")
        teams_by_code = {t.code: t.id for t in hr_repo.list_teams()}
        monthly_ids = {s.monthly_plan_id for s in shifts if s.monthly_plan_id is not None}
        monthly_map = (
            {p.id: p for p in db.scalars(select(MonthlyWorkforcePlan).where(MonthlyWorkforcePlan.id.in_(monthly_ids)))}
            if monthly_ids
            else {}
        )
        annual_ids = {p.annual_plan_id for p in monthly_map.values()}
        patterns = (
            list(
                db.scalars(
                    select(AnnualPlanRule)
                    .where(
                        AnnualPlanRule.plan_id.in_(annual_ids),
                        AnnualPlanRule.kind == "PATTERN",
                        AnnualPlanRule.start_date <= week_start + timedelta(days=6),
                        AnnualPlanRule.end_date >= week_start,
                    )
                    .order_by(AnnualPlanRule.priority.desc(), AnnualPlanRule.created_at.desc())
                )
            )
            if annual_ids
            else []
        )
        rotation_ids = {r.rotation_config_id for r in patterns if r.rotation_config_id is not None}
        rotations = (
            {r.id: r for r in db.scalars(select(RotationConfig).where(RotationConfig.id.in_(rotation_ids)))}
            if rotation_ids
            else {}
        )

        def expected_team_id(shift) -> UUID | None:
            shift_rotation = rotation
            monthly = monthly_map.get(shift.monthly_plan_id)
            work_date = shift.start_at.astimezone(VN_TZ).date()
            if monthly:
                matching = next(
                    (
                        r
                        for r in patterns
                        if r.plan_id == monthly.annual_plan_id
                        and r.start_date <= work_date <= r.end_date
                        and (r.shift_template_id is None or r.shift_template_id == shift.template_id)
                    ),
                    None,
                )
                if matching:
                    shift_rotation = rotations.get(matching.rotation_config_id)
            if not shift_rotation or not shift.template:
                return None
            shift_kind = (
                shift.template.code
                if "pattern" in (shift_rotation.phase_rules or {})
                else shift.template.shift_type.value
            )
            return teams_by_code.get(
                rotation_team_code(
                    work_date,
                    shift_rotation.anchor_date,
                    shift_rotation.cycle_days,
                    shift_rotation.phase_rules,
                    shift_kind,
                )
            )

        shift_specs = tuple(
            ShiftSpec(
                id=s.id,
                week_start=s.week_start,
                start_at=s.start_at,
                end_at=s.end_at,
                module_id=s.module_id,
                split_minutes=s.template.split_minutes if s.template else 240,
                duration_minutes=s.template.duration_minutes if s.template else 480,
                expected_team_id=expected_team_id(s),
            )
            for s in shifts
        )

        demand_specs = tuple(
            DemandSpec(
                shift_id=d.shift_id,
                position_id=d.position_id,
                position_code=d.position.code if d.position else "",
                required_count=d.required_count,
            )
            for d in demands
        )

        pref_map = {(p.employee_id, p.shift_id): p.preference_type for p in prefs}
        approved_ot_keys: list[tuple[UUID, UUID, UUID, int]] = []
        shift_ids = {s.id for s in shifts}
        if shift_ids:
            approved_ot = list(
                db.scalars(
                    select(OvertimeRegistration).where(
                        OvertimeRegistration.shift_id.in_(shift_ids),
                        OvertimeRegistration.status == "APPROVED",
                    )
                )
            )
            for registration in approved_ot:
                approved_ot_keys.append(
                    (
                        registration.employee_id,
                        registration.shift_id,
                        registration.position_id,
                        int(registration.segment_no),
                    )
                )
                pref_map.setdefault((registration.employee_id, registration.shift_id), PreferenceType.PREFER)
        plan_ids = {s.monthly_plan_id for s in shifts if s.monthly_plan_id is not None}
        source_plan_revisions: list[tuple[str, int, int]] = []
        if plan_ids:
            for plan in db.scalars(select(MonthlyWorkforcePlan).where(MonthlyWorkforcePlan.id.in_(plan_ids))):
                annual = db.get(AnnualOperatingPlan, plan.annual_plan_id)
                source_plan_revisions.append((str(plan.id), plan.revision, annual.revision if annual else -1))

        base_asgn_specs: list[AssignmentSpec] = []
        if base_version_id is not None:
            base_ver = sched_repo.get_schedule_version(base_version_id)
            if base_ver is not None:
                base_asgn_specs = [self.to_assignment_spec(a) for a in base_ver.assignments]

        snapshot = SchedulingSnapshot(
            week_start=week_start,
            rules=rules,
            employees=emp_specs,
            position_required_caps=pos_caps,
            shifts=shift_specs,
            demands=demand_specs,
            preferences=pref_map,
            approved_ot_registrations=tuple(sorted(set(approved_ot_keys), key=lambda k: tuple(map(str, k)))),
            source_plan_revisions=tuple(sorted(source_plan_revisions)),
            base_assignments=tuple(base_asgn_specs),
            mode=mode,
            replan_at=replan_at,
        )
        fp_payload = serialize_snapshot(snapshot)
        fp_payload.pop("replan_at", None)
        fp_payload["rule_version_id"] = str(rv.id)
        fp_payload["demand_revisions"] = sorted((str(d.id), d.revision) for d in demands)
        fp_payload["work_plan_revisions"] = sorted((str(w.id), w.revision) for w in work_plans)
        fingerprint = compute_data_fingerprint(fp_payload)
        return snapshot, rv, fingerprint

    def build_version_snapshot(self, ver: ScheduleVersion) -> tuple[SchedulingSnapshot, RuleVersion, str]:
        sched_repo = self._attr("sched_repo")
        published = sched_repo.get_published_version(ver.week_start)
        if ver.status in (ScheduleStatus.DRAFT, ScheduleStatus.REVIEW) and (
            published.id if published else None
        ) != ver.parent_version_id:
            raise ConflictError("Lịch công bố nguồn đã thay đổi; cần tạo lại bản nháp.")
        builder_fn = self._owner.build_snapshot if self._owner is not None and hasattr(self._owner, "build_snapshot") else self.build_snapshot
        return builder_fn(
            ver.week_start,
            mode=OptimizationMode.REPLAN if ver.parent_version_id else OptimizationMode.INITIAL,
            base_version_id=ver.parent_version_id,
            replan_at=now_utc() if ver.parent_version_id else None,
            exclude_ot_version_id=ver.id,
            leave_request_id=ver.leave_request_id,
        )

    def sync_ot_for_version(
        self,
        ver: ScheduleVersion,
        snapshot: SchedulingSnapshot,
        rv: RuleVersion,
        *,
        actor_id: UUID | None,
    ) -> None:
        ops_repo = self._attr("ops_repo")
        hr_repo = self._attr("hr_repo")
        now = now_utc()
        existing_ot = ops_repo.list_overtime_requests(version_id=ver.id)
        existing_by_asgn = {
            r.assignment_id: r
            for r in existing_ot
            if r.status in (OTRequestStatus.PENDING, OTRequestStatus.ACCEPTED)
        }
        emp_map = {e.id: e for e in snapshot.employees}
        emp_orm_map = {e.id: e for e in hr_repo.list_employees()}
        projected_entries: list[OvertimeLedger] = []

        for a in ver.assignments:
            if a.overtime_minutes <= 0:
                if a.id in existing_by_asgn:
                    existing_by_asgn[a.id].status = OTRequestStatus.CANCELLED
                continue

            sig = compute_assignment_signature(
                assignment_id=a.id,
                shift_id=a.shift_id,
                start_at=a.start_at,
                end_at=a.end_at,
                position_id=a.position_id,
            )
            cur_req = existing_by_asgn.get(a.id)
            if (
                cur_req is not None
                and cur_req.assignment_signature_hash == sig
                and cur_req.employee_id == a.employee_id
                and cur_req.ot_minutes == a.overtime_minutes
            ):
                pass
            else:
                if cur_req is not None:
                    cur_req.status = OTRequestStatus.CANCELLED
                ttl_deadline = now + timedelta(hours=rv.ot_response_ttl_hours)
                shift_deadline = a.start_at - timedelta(hours=rv.ot_min_lead_hours)
                expires_at = min(ttl_deadline, shift_deadline)
                ops_repo.add_overtime_request(
                    OvertimeRequest(
                        version_id=ver.id,
                        assignment_id=a.id,
                        employee_id=a.employee_id,
                        ot_minutes=a.overtime_minutes,
                        assignment_signature_hash=sig,
                        status=OTRequestStatus.PENDING if expires_at > now else OTRequestStatus.EXPIRED,
                        expires_at=expires_at,
                        created_by=actor_id,
                    )
                )
                emp_orm = emp_orm_map.get(a.employee_id)
                if emp_orm and emp_orm.user_id:
                    ops_repo.add_notification(
                        Notification(
                            user_id=emp_orm.user_id,
                            type="OT_REQUEST",
                            title="Bạn có đề nghị làm thêm giờ (OT) mới",
                            body=f"Thời lượng OT: {a.overtime_minutes} phút. Vui lòng phản hồi trước hạn.",
                            payload={"version_id": str(ver.id), "assignment_id": str(a.id)},
                        )
                    )

            if a.employee_id in emp_map:
                _, slices = compute_ot_slices(emp_map[a.employee_id], a.start_at, a.end_at)
                for cal_day, mins in slices.items():
                    projected_entries.append(
                        OvertimeLedger(
                            employee_id=a.employee_id,
                            source=OTLedgerSource.SCHEDULE_ASSIGNMENT,
                            version_id=ver.id,
                            assignment_id=a.id,
                            calendar_date=cal_day,
                            ot_minutes=mins,
                            status=OTLedgerStatus.PROJECTED,
                        )
                    )

        ops_repo.replace_version_ot_ledger(ver.id, projected_entries)

    def validate_version_internal(
        self,
        ver: ScheduleVersion,
        snapshot: SchedulingSnapshot,
        current_fp: str,
    ) -> ScheduleValidationOut:
        db = self._owner.db if self._owner is not None and hasattr(self._owner, "db") else self.db
        ops_repo = self._attr("ops_repo")
        sched_repo = self._attr("sched_repo")
        validator = self._attr("validator")

        now = now_utc()
        ot_reqs = ops_repo.list_overtime_requests(version_id=ver.id)
        for r in ot_reqs:
            if r.status == OTRequestStatus.PENDING and r.expires_at <= now:
                r.status = OTRequestStatus.EXPIRED

        specs = [self.to_assignment_spec(a) for a in ver.assignments]
        report = validator.validate(snapshot, specs)

        ver.shortages.clear()
        db.flush()
        for sh in report.shortages:
            ver.shortages.append(
                ScheduleShortage(
                    version_id=ver.id,
                    shift_id=sh.shift_id,
                    position_id=sh.position_id,
                    segment_no=sh.segment_no,
                    missing_count=sh.missing_count,
                    missing_minutes=sh.missing_minutes,
                    reason_code=sh.reason_code,
                )
            )
        db.flush()

        active_rv = sched_repo.get_active_rule_version()
        is_stale = ver.data_fingerprint != current_fp or (
            active_rv is not None and ver.rule_version_id != active_rv.id
        )
        pending_ot = sum(1 for r in ot_reqs if r.status == OTRequestStatus.PENDING)
        bad_ot = sum(1 for r in ot_reqs if r.status in (OTRequestStatus.REJECTED, OTRequestStatus.EXPIRED))
        readiness = self.compute_readiness(ver.id, report.is_valid, is_stale=is_stale)
        ver.readiness = readiness

        return ScheduleValidationOut(
            version_id=ver.id,
            readiness=readiness,
            is_valid=report.is_valid and bad_ot == 0,
            stale=is_stale,
            pending_ot_count=pending_ot,
            rejected_or_expired_ot_count=bad_ot,
            total_missing_minutes=report.total_missing_minutes,
            total_ot_minutes=report.total_ot_minutes,
            violations=[
                ValidationViolationOut(code=v.code, message=v.message, details=v.details)
                for v in report.violations
            ],
            shortages=[ShortageOut.model_validate(s) for s in ver.shortages],
        )

    def compute_readiness(self, version_id: UUID, rules_and_coverage_ok: bool, *, is_stale: bool) -> ScheduleReadiness:
        if is_stale:
            return ScheduleReadiness.STALE
        if not rules_and_coverage_ok:
            return ScheduleReadiness.INVALID
        sched_repo = self._attr("sched_repo")
        ops_repo = self._attr("ops_repo")
        ver = sched_repo.get_schedule_version(version_id)
        if ver is None:
            return ScheduleReadiness.INVALID
        ot_reqs = ops_repo.list_overtime_requests(version_id=version_id)
        waiting = False
        for assignment in ver.assignments:
            if assignment.overtime_minutes <= 0:
                continue
            signature = compute_assignment_signature(
                assignment_id=assignment.id,
                shift_id=assignment.shift_id,
                start_at=assignment.start_at,
                end_at=assignment.end_at,
                position_id=assignment.position_id,
            )
            matching = [
                r
                for r in ot_reqs
                if r.assignment_id == assignment.id
                and r.assignment_signature_hash == signature
                and r.employee_id == assignment.employee_id
                and r.ot_minutes == assignment.overtime_minutes
                and r.status != OTRequestStatus.CANCELLED
            ]
            if not matching or any(r.status in (OTRequestStatus.REJECTED, OTRequestStatus.EXPIRED) for r in matching):
                return ScheduleReadiness.INVALID
            if not any(r.status == OTRequestStatus.ACCEPTED for r in matching):
                waiting = True
        if waiting:
            return ScheduleReadiness.WAITING_OT
        return ScheduleReadiness.READY

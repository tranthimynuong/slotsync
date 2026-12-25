from datetime import date, datetime, timedelta
from uuid import UUID

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, NotFoundError
from app.core.time import VN_TZ
from app.models.enums import AuditScope
from app.models.identity import User
from app.models.operations import AuditLog
from app.models.shifts import ShiftInstance, ShiftTemplate, StaffingDemand
from app.repositories.hr_repo import HRRepository
from app.repositories.ops_repo import OperationsRepository
from app.repositories.schedule_repo import ScheduleRepository
from app.repositories.shift_repo import ShiftRepository
from app.scheduling.fingerprint import compute_data_fingerprint
from app.schemas.shifts import DemandUpdate, GenerateWeekShiftsRequest


class ShiftViewModel:
    def __init__(self, db: Session) -> None:
        self.db = db
        self.shift_repo = ShiftRepository(db)
        self.hr_repo = HRRepository(db)
        self.sched_repo = ScheduleRepository(db)
        self.ops_repo = OperationsRepository(db)

    def list_templates(self) -> list[ShiftTemplate]:
        return self.shift_repo.list_templates()

    def list_shifts_for_week(self, week_start: date) -> list[ShiftInstance]:
        return self.shift_repo.list_shifts_for_week(week_start)

    def generate_week_shifts(
        self,
        actor: User,
        payload: GenerateWeekShiftsRequest,
        meta: RequestMeta,
    ) -> list[ShiftInstance]:
        if payload.week_start.weekday() != 0:
            raise BusinessRuleError("BR01", "week_start bắt buộc phải là ngày Thứ Hai.")

        request_hash = compute_data_fingerprint(payload.model_dump(mode="json"))
        previous = self.ops_repo.find_idempotency(actor.id, "shifts/generate-week", meta.idempotency_key, request_hash)
        if previous:
            return self.shift_repo.list_shifts_for_week(payload.week_start)
        self.sched_repo.lock_week(payload.week_start)
        existing = self.shift_repo.list_shifts_for_week(payload.week_start)
        if existing:
            self.ops_repo.save_idempotency(actor.id, "shifts/generate-week", meta.idempotency_key, request_hash, 201, {"week_start": payload.week_start.isoformat()})
            self.db.commit()
            return existing
        templates = self.shift_repo.list_templates()
        positions = self.hr_repo.list_positions()
        if not templates:
            raise BusinessRuleError("ERR_NO_TEMPLATES", "Chưa có mẫu ca hoạt động.")

        created: list[ShiftInstance] = []
        for offset in range(7):
            day = payload.week_start + timedelta(days=offset)
            for tpl in templates:
                start_dt = datetime.combine(day, tpl.start_time, tzinfo=VN_TZ)
                end_dt = start_dt + timedelta(minutes=tpl.duration_minutes)
                shift = ShiftInstance(
                    template_id=tpl.id,
                    week_start=payload.week_start,
                    start_at=start_dt,
                    end_at=end_dt,
                )
                self.shift_repo.add_shift(shift)
                for pos in positions:
                    is_operator_line = pos.code in {
                        "OPERATOR",
                        "KV01_OP",
                        "KV02_OP",
                        "KV02_ASM",
                        "KV03_OP",
                        "KV03_QC",
                        "KV04_QC",
                        "KV05_PKG",
                    }
                    req_cnt = (
                        payload.default_operator_count
                        if is_operator_line
                        else payload.default_maintenance_count
                    )
                    self.shift_repo.add_demand(
                        StaffingDemand(
                            shift_id=shift.id,
                            position_id=pos.id,
                            required_count=req_cnt,
                        )
                    )
                created.append(shift)

        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="WEEK_SHIFTS_GENERATED",
                entity_type="shift_instance",
                description=f"Khởi tạo {len(created)} ca cho tuần {payload.week_start}",
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        try:
            self.ops_repo.save_idempotency(actor.id, "shifts/generate-week", meta.idempotency_key, request_hash, 201, {"week_start": payload.week_start.isoformat()})
            self.db.commit()
        except IntegrityError as exc:
            self.db.rollback()
            raise ConflictError("Các ca của tuần này đã được khởi tạo trước đó.") from exc
        return self.shift_repo.list_shifts_for_week(payload.week_start)

    def list_demands(self, week_start: date) -> list[StaffingDemand]:
        return self.shift_repo.list_demands_for_week(week_start)

    def update_demand(
        self,
        actor: User,
        demand_id: UUID,
        payload: DemandUpdate,
        meta: RequestMeta,
    ) -> StaffingDemand:
        demand = self.shift_repo.get_demand(demand_id, for_update=True)
        if demand is None:
            raise NotFoundError("Không tìm thấy định biên ca.")
        if demand.revision != payload.revision:
            raise ConflictError("Định biên đã được cập nhật bởi người khác (revision không khớp).")

        before = {"required_count": demand.required_count, "revision": demand.revision}
        demand.required_count = payload.required_count
        demand.revision += 1

        shift = self.shift_repo.get_shift(demand.shift_id)
        if shift is not None:
            self.sched_repo.mark_drafts_stale(shift.week_start)

        self.ops_repo.add_audit_log(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.SCHEDULING,
                action="STAFFING_REQUIREMENTS_UPDATED",
                entity_type="staffing_demand",
                entity_id=demand.id,
                before_state=before,
                after_state={"required_count": demand.required_count, "revision": demand.revision},
                request_id=meta.request_id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
        )
        self.db.commit()
        return demand

from calendar import monthrange
from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID

from sqlalchemy import Date, cast, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import VN_TZ, to_vn
from app.models.enums import AuditScope, UserRole
from app.models.hr import Employee
from app.models.identity import User
from app.models.operations import AuditLog
from app.models.payroll import AttendanceEvent, EmploymentTerm, TimesheetPeriod
from app.repositories.attendance_repo import AttendanceRepository
from app.repositories.ops_repo import OperationsRepository
from app.scheduling.fingerprint import compute_data_fingerprint
from app.schemas.attendance import (
    AttendanceEventCreate,
    EmploymentTermCreate,
    FingerprintImportError,
    FingerprintImportRequest,
    FingerprintImportResult,
)


class AttendanceEventViewModel:
    """Focused ViewModel for employment terms, raw attendance events, and bulk fingerprint device imports."""

    def __init__(
        self,
        db: Session,
        *,
        scope_fn: Callable,
        lock_open_period_fn: Callable[[date, UUID | None], TimesheetPeriod | None],
    ) -> None:
        self.db = db
        self.att_repo = AttendanceRepository(db)
        self.ops_repo = OperationsRepository(db)
        self._scope = scope_fn
        self._lock_open_period = lock_open_period_fn

    def list_employment_terms(
        self,
        actor: User,
        employee_id: UUID | None = None,
        *,
        limit: int = 200,
        offset: int = 0,
    ) -> list[EmploymentTerm]:
        if actor.role == UserRole.EMPLOYEE:
            emp = self.db.scalar(select(Employee).where(Employee.user_id == actor.id))
            if not emp:
                return []
            return self.att_repo.list_employment_terms(employee_id=emp.id, limit=limit, offset=offset)
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR hoặc chính nhân viên mới được xem điều khoản hợp đồng.")
        return self.att_repo.list_employment_terms(employee_id=employee_id, limit=limit, offset=offset)

    def create_employment_term(
        self,
        actor: User,
        payload: EmploymentTermCreate,
        meta: RequestMeta | None = None,
    ) -> EmploymentTerm:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được cấu hình điều khoản nhân sự.")
        if not self.db.get(Employee, payload.employee_id):
            raise NotFoundError("Không tìm thấy nhân viên.")
        row = EmploymentTerm(**payload.model_dump(), created_by=actor.id)
        self.db.add(row)
        try:
            self.db.flush()
        except IntegrityError as exc:
            self.db.rollback()
            raise ConflictError("Khoảng hiệu lực điều khoản hợp đồng bị chồng lấn với bản ghi hiện có.") from exc
        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.HR_MASTER,
                action="EMPLOYMENT_TERM_CREATED",
                entity_type="employment_term",
                entity_id=row.id,
                after_state={"employee_id": str(row.employee_id), "effective_from": row.effective_from.isoformat()},
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        self.db.commit()
        self.db.refresh(row)
        return row

    def create_event(
        self,
        actor: User,
        payload: AttendanceEventCreate,
        meta: RequestMeta | None = None,
    ) -> AttendanceEvent:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được ghi nhận/import sự kiện chấm công gốc.")
        if not self.db.get(Employee, payload.employee_id):
            raise NotFoundError("Không tìm thấy nhân viên.")
        self._lock_open_period(to_vn(payload.occurred_at).date(), None)
        row = AttendanceEvent(**payload.model_dump(), created_by=actor.id)
        self.db.add(row)
        try:
            self.db.flush()
        except IntegrityError as exc:
            self.db.rollback()
            raise ConflictError("Sự kiện chấm công bị trùng external_event_id.") from exc
        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="ATTENDANCE_EVENT_RECORDED",
                entity_type="attendance_event",
                entity_id=row.id,
                after_state={
                    "employee_id": str(row.employee_id),
                    "event_type": row.event_type,
                    "occurred_at": row.occurred_at.isoformat(),
                    "source": row.source,
                    "device_code": row.device_code,
                },
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        self.db.commit()
        self.db.refresh(row)
        return row

    def list_events(
        self,
        actor: User,
        employee_id: UUID | None = None,
        month: date | None = None,
        *,
        limit: int = 500,
        offset: int = 0,
    ) -> list[AttendanceEvent]:
        query = self._scope(
            select(AttendanceEvent),
            actor,
            AttendanceEvent,
            cast(func.timezone("Asia/Ho_Chi_Minh", AttendanceEvent.occurred_at), Date),
        )
        if employee_id is not None:
            query = query.where(AttendanceEvent.employee_id == employee_id)
        if month is not None:
            m_start = datetime.combine(date(month.year, month.month, 1), time.min, tzinfo=VN_TZ)
            last_day = monthrange(month.year, month.month)[1]
            m_end = datetime.combine(date(month.year, month.month, last_day) + timedelta(days=1), time.min, tzinfo=VN_TZ)
            query = query.where(AttendanceEvent.occurred_at >= m_start, AttendanceEvent.occurred_at < m_end)
        return list(
            self.db.scalars(
                query.order_by(AttendanceEvent.occurred_at.desc()).limit(limit).offset(offset)
            )
        )

    def import_fingerprint_events(
        self,
        actor: User,
        payload: FingerprintImportRequest,
        meta: RequestMeta | None = None,
    ) -> FingerprintImportResult:
        """HR bulk import for fingerprint time-clock logs (DEVICE/IMPORT_CSV) with idempotent deduplication."""
        if actor.role != UserRole.HR:
            raise ForbiddenError("Chỉ HR mới được nhập dữ liệu máy chấm công vân tay.")

        idem_key = meta.idempotency_key if meta else None
        request_hash = compute_data_fingerprint(payload.model_dump(mode="json"))
        previous = self.ops_repo.find_idempotency(
            actor.id, "attendance/events/import", idem_key, request_hash
        )
        if previous is not None:
            return FingerprintImportResult.model_validate(previous.response_body)

        req_emp_ids = {row.employee_id for row in payload.events if row.employee_id is not None}
        req_emp_codes = {row.emp_code.strip().upper() for row in payload.events if row.emp_code}
        emp_by_id = self.att_repo.map_employees_by_id(req_emp_ids)
        emp_by_code = self.att_repo.map_employees_by_code(req_emp_codes)

        # Resolve rows & build deterministic external_event_ids for deduplication
        resolved_rows: list[tuple[int, Employee, str, object]] = []
        errors: list[FingerprintImportError] = []
        candidate_emp_ids: set[UUID] = set()
        candidate_ext_ids: set[str] = set()
        touched_months: set[date] = set()

        for idx, row in enumerate(payload.events):
            emp = (
                emp_by_id.get(row.employee_id)
                if row.employee_id is not None
                else emp_by_code.get((row.emp_code or "").strip().upper())
            )
            if emp is None:
                errors.append(
                    FingerprintImportError(
                        row_index=idx,
                        external_event_id=row.external_event_id,
                        emp_code=row.emp_code,
                        message="Không tìm thấy hồ sơ nhân viên tương ứng với mã nhân viên/ID.",
                    )
                )
                continue
            ext_id = (
                row.external_event_id.strip()
                if row.external_event_id and row.external_event_id.strip()
                else f"{row.device_code.strip()}:{emp.emp_code}:{row.event_type}:{row.occurred_at.astimezone(UTC).isoformat()}"
            )
            resolved_rows.append((idx, emp, ext_id, row))
            candidate_emp_ids.add(emp.id)
            candidate_ext_ids.add(ext_id)
            local_day = to_vn(row.occurred_at).date()
            touched_months.add(date(local_day.year, local_day.month, 1))

        # Check period lock state for all touched months (sorted chronologically for deadlock safety)
        blocked_months: dict[date, str] = {}
        for month_first in sorted(touched_months):
            try:
                self._lock_open_period(month_first, None)
            except BusinessRuleError as exc:
                blocked_months[month_first] = exc.message

        existing_pairs = self.att_repo.find_existing_external_event_pairs(
            candidate_emp_ids, candidate_ext_ids
        )
        seen_in_batch: set[tuple[UUID, str]] = set()
        imported_count = 0
        skipped_duplicates = 0

        for idx, emp, ext_id, row in resolved_rows:
            local_day = to_vn(row.occurred_at).date()
            month_first = date(local_day.year, local_day.month, 1)
            if month_first in blocked_months:
                errors.append(
                    FingerprintImportError(
                        row_index=idx,
                        external_event_id=ext_id,
                        emp_code=emp.emp_code,
                        message=blocked_months[month_first],
                    )
                )
                continue

            pair = (emp.id, ext_id)
            if pair in existing_pairs or pair in seen_in_batch:
                skipped_duplicates += 1
                continue
            seen_in_batch.add(pair)

            self.db.add(
                AttendanceEvent(
                    employee_id=emp.id,
                    event_type=row.event_type,
                    occurred_at=row.occurred_at,
                    source=payload.source,
                    external_event_id=ext_id,
                    device_code=row.device_code.strip(),
                    note=row.note.strip() if row.note else f"Nhập log vân tay từ {row.device_code.strip()}",
                    raw_payload={
                        "device_code": row.device_code.strip(),
                        "emp_code": emp.emp_code,
                        "verify_mode": "FINGERPRINT",
                        "import_source": payload.source,
                    },
                    created_by=actor.id,
                )
            )
            imported_count += 1

        self.db.add(
            AuditLog(
                actor_user_id=actor.id,
                audit_scope=AuditScope.ATTENDANCE,
                action="FINGERPRINT_EVENTS_IMPORTED",
                entity_type="attendance_event",
                description=f"Nhập {imported_count} bản ghi chấm công vân tay (bỏ qua {skipped_duplicates} trùng, {len(errors)} lỗi)",
                after_state={
                    "source": payload.source,
                    "imported_count": imported_count,
                    "skipped_duplicates": skipped_duplicates,
                    "error_count": len(errors),
                },
                request_id=meta.request_id if meta else None,
                ip_address=meta.ip_address if meta else None,
                user_agent=meta.user_agent if meta else None,
            )
        )
        result = FingerprintImportResult(
            imported_count=imported_count,
            skipped_duplicates=skipped_duplicates,
            errors=errors,
        )
        self.ops_repo.save_idempotency(
            actor.id,
            "attendance/events/import",
            idem_key,
            request_hash,
            201,
            result.model_dump(mode="json"),
        )
        self.db.commit()
        return result

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.enums import LeaveStatus
from app.models.requests import LeaveRequest, Preference
from app.models.shifts import ShiftInstance


class RequestRepository:
    def __init__(self, db: Session) -> None:
        self.db = db

    def list_preferences(
        self,
        *,
        week_start: date | None = None,
        employee_id: UUID | None = None,
        employee_ids: list[UUID] | None = None,
    ) -> list[Preference]:
        stmt = select(Preference)
        if week_start is not None:
            stmt = stmt.join(ShiftInstance, Preference.shift_id == ShiftInstance.id).where(
                ShiftInstance.week_start == week_start
            )
        if employee_id is not None:
            stmt = stmt.where(Preference.employee_id == employee_id)
        if employee_ids is not None:
            if not employee_ids:
                return []
            stmt = stmt.where(Preference.employee_id.in_(employee_ids))
        return list(self.db.scalars(stmt).all())

    def get_preference(self, employee_id: UUID, shift_id: UUID) -> Preference | None:
        stmt = select(Preference).where(
            Preference.employee_id == employee_id,
            Preference.shift_id == shift_id,
        )
        return self.db.scalar(stmt)

    def add_preference(self, pref: Preference) -> Preference:
        self.db.add(pref)
        self.db.flush()
        return pref

    def list_leave_requests(
        self,
        *,
        employee_id: UUID | None = None,
        employee_ids: list[UUID] | None = None,
        status: LeaveStatus | None = None,
        overlap_start: datetime | None = None,
        overlap_end: datetime | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[LeaveRequest]:
        stmt = select(LeaveRequest).order_by(LeaveRequest.created_at.desc())
        if employee_id is not None:
            stmt = stmt.where(LeaveRequest.employee_id == employee_id)
        if employee_ids is not None:
            if not employee_ids:
                return []
            stmt = stmt.where(LeaveRequest.employee_id.in_(employee_ids))
        if status is not None:
            stmt = stmt.where(LeaveRequest.status == status)
        if overlap_start is not None and overlap_end is not None:
            stmt = stmt.where(
                LeaveRequest.start_at < overlap_end,
                LeaveRequest.end_at > overlap_start,
            )
        if limit is not None:
            stmt = stmt.limit(limit).offset(offset)
        elif offset:
            stmt = stmt.offset(offset)
        return list(self.db.scalars(stmt).all())

    def get_leave_request(self, leave_id: UUID, *, for_update: bool = False) -> LeaveRequest | None:
        if for_update:
            return self.db.scalar(select(LeaveRequest).where(LeaveRequest.id == leave_id).with_for_update())
        return self.db.get(LeaveRequest, leave_id)

    def add_leave_request(self, leave: LeaveRequest) -> LeaveRequest:
        self.db.add(leave)
        self.db.flush()
        return leave

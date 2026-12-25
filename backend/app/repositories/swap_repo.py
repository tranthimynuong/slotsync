from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models.enums import SwapStatus
from app.models.requests import ShiftSwapRequest


class SwapRepository:
    def __init__(self, db: Session) -> None:
        self.db = db

    def get_swap(self, swap_id: UUID, *, for_update: bool = False) -> ShiftSwapRequest | None:
        if for_update:
            return self.db.scalar(
                select(ShiftSwapRequest).where(ShiftSwapRequest.id == swap_id).with_for_update()
            )
        return self.db.get(ShiftSwapRequest, swap_id)

    def list_swaps(
        self,
        *,
        status_filter: SwapStatus | None = None,
        employee_id: UUID | None = None,
        team_emp_ids: set[UUID] | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> list[ShiftSwapRequest]:
        stmt = select(ShiftSwapRequest).order_by(ShiftSwapRequest.created_at.desc())
        if status_filter is not None:
            stmt = stmt.where(ShiftSwapRequest.status == status_filter)
        if employee_id is not None:
            stmt = stmt.where(
                or_(
                    ShiftSwapRequest.requester_employee_id == employee_id,
                    ShiftSwapRequest.target_employee_id == employee_id,
                    ShiftSwapRequest.status == SwapStatus.OPEN,
                )
            )
        if team_emp_ids is not None:
            if not team_emp_ids:
                return []
            stmt = stmt.where(
                or_(
                    ShiftSwapRequest.requester_employee_id.in_(team_emp_ids),
                    ShiftSwapRequest.target_employee_id.in_(team_emp_ids),
                )
            )
        return list(self.db.scalars(stmt.limit(limit).offset(offset)).all())

    def find_active_for_assignments(
        self,
        assignment_ids: list[UUID],
        active_statuses: tuple[SwapStatus, ...],
    ) -> ShiftSwapRequest | None:
        if not assignment_ids:
            return None
        return self.db.scalar(
            select(ShiftSwapRequest).where(
                ShiftSwapRequest.requester_assignment_id.in_(assignment_ids),
                ShiftSwapRequest.status.in_(active_statuses),
            )
        )

    def add_swap(self, swap: ShiftSwapRequest) -> ShiftSwapRequest:
        self.db.add(swap)
        self.db.flush()
        return swap

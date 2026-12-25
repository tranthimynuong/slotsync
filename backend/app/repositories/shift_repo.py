from datetime import date
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.models.shifts import ShiftInstance, ShiftTemplate, StaffingDemand


class ShiftRepository:
    def __init__(self, db: Session) -> None:
        self.db = db

    def list_templates(self) -> list[ShiftTemplate]:
        stmt = select(ShiftTemplate).where(ShiftTemplate.is_active.is_(True)).order_by(ShiftTemplate.start_time)
        return list(self.db.scalars(stmt).all())

    def list_shifts_for_week(self, week_start: date) -> list[ShiftInstance]:
        stmt = (
            select(ShiftInstance)
            .options(selectinload(ShiftInstance.demands), selectinload(ShiftInstance.template))
            .where(ShiftInstance.week_start == week_start)
            .order_by(ShiftInstance.start_at)
        )
        return list(self.db.scalars(stmt).all())

    def get_shift(self, shift_id: UUID) -> ShiftInstance | None:
        stmt = (
            select(ShiftInstance)
            .options(selectinload(ShiftInstance.template), selectinload(ShiftInstance.demands))
            .where(ShiftInstance.id == shift_id)
        )
        return self.db.scalar(stmt)

    def add_shift(self, shift: ShiftInstance) -> ShiftInstance:
        self.db.add(shift)
        self.db.flush()
        return shift

    def list_demands_for_week(self, week_start: date) -> list[StaffingDemand]:
        stmt = (
            select(StaffingDemand)
            .join(ShiftInstance, StaffingDemand.shift_id == ShiftInstance.id)
            .options(selectinload(StaffingDemand.position))
            .where(ShiftInstance.week_start == week_start)
            .order_by(ShiftInstance.start_at)
        )
        return list(self.db.scalars(stmt).all())

    def get_demand(self, demand_id: UUID, *, for_update: bool = False) -> StaffingDemand | None:
        if for_update:
            return self.db.scalar(select(StaffingDemand).where(StaffingDemand.id == demand_id).with_for_update())
        return self.db.get(StaffingDemand, demand_id)

    def add_demand(self, demand: StaffingDemand) -> StaffingDemand:
        self.db.add(demand)
        self.db.flush()
        return demand

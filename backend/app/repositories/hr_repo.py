from datetime import date
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.orm import Session, selectinload

from app.models.enums import EmployeeStatus
from app.models.hr import (
    Capability,
    Employee,
    EmployeeCapability,
    Position,
    PositionCapability,
    Team,
)
from app.models.planning import EmployeeModule, Module
from app.models.shifts import RotationConfig, WorkPlan


class HRRepository:
    def __init__(self, db: Session) -> None:
        self.db = db

    def list_teams(self) -> list[Team]:
        return list(self.db.scalars(select(Team).order_by(Team.code)).all())

    def get_teams_by_lead(self, lead_user_id: UUID) -> list[Team]:
        stmt = select(Team).where(Team.lead_user_id == lead_user_id).order_by(Team.code)
        return list(self.db.scalars(stmt).all())

    def list_positions(self) -> list[Position]:
        stmt = (
            select(Position)
            .options(selectinload(Position.required_capabilities))
            .order_by(Position.code)
        )
        return list(self.db.scalars(stmt).all())

    def list_capabilities(self) -> list[Capability]:
        return list(self.db.scalars(select(Capability).order_by(Capability.code)).all())

    def list_employees(
        self,
        *,
        team_ids: list[UUID] | None = None,
        status: EmployeeStatus | None = None,
        module_lead_user_id: UUID | None = None,
        active_on: date | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Employee]:
        stmt = (
            select(Employee)
            .options(selectinload(Employee.capabilities))
            .order_by(Employee.emp_code)
        )
        if team_ids is not None:
            stmt = stmt.where(Employee.team_id.in_(team_ids))
        if status is not None:
            stmt = stmt.where(Employee.status == status)
        if module_lead_user_id is not None:
            if active_on is None:
                raise ValueError("active_on is required for module scope")
            scoped = select(EmployeeModule.employee_id).join(Module).where(
                Module.shift_lead_user_id == module_lead_user_id, Module.is_active.is_(True),
                EmployeeModule.valid_from <= active_on,
                EmployeeModule.valid_to.is_(None) | (EmployeeModule.valid_to >= active_on),
            )
            stmt = stmt.where(Employee.id.in_(scoped))
        if limit is not None:
            stmt = stmt.limit(limit).offset(offset)
        elif offset:
            stmt = stmt.offset(offset)
        return list(self.db.scalars(stmt).all())

    def get_employee(self, employee_id: UUID) -> Employee | None:
        stmt = (
            select(Employee)
            .options(selectinload(Employee.capabilities))
            .where(Employee.id == employee_id)
        )
        return self.db.scalar(stmt)

    def get_employee_by_user(
        self,
        user_id: UUID,
        *,
        include_capabilities: bool = False,
    ) -> Employee | None:
        stmt = select(Employee).where(Employee.user_id == user_id)
        if include_capabilities:
            stmt = stmt.options(selectinload(Employee.capabilities))
        return self.db.scalar(stmt)

    def add_employee(self, emp: Employee) -> Employee:
        self.db.add(emp)
        self.db.flush()
        return emp

    def get_employee_capability(self, cap_id: UUID) -> EmployeeCapability | None:
        return self.db.get(EmployeeCapability, cap_id)

    def add_employee_capability(self, emp_cap: EmployeeCapability) -> EmployeeCapability:
        self.db.add(emp_cap)
        self.db.flush()
        return emp_cap

    def get_position_required_caps_map(self) -> dict[UUID, frozenset[UUID]]:
        rows = self.db.scalars(
            select(PositionCapability).where(PositionCapability.is_required.is_(True))
        ).all()
        mapping: dict[UUID, set[UUID]] = {}
        for row in rows:
            mapping.setdefault(row.position_id, set()).add(row.capability_id)
        return {pid: frozenset(cids) for pid, cids in mapping.items()}

    def get_rotation_config(self, code: str) -> RotationConfig | None:
        return self.db.scalar(select(RotationConfig).where(RotationConfig.code == code))

    def list_work_plans(
        self,
        *,
        week_start: date | None = None,
        employee_id: UUID | None = None,
        team_ids: list[UUID] | None = None,
    ) -> list[WorkPlan]:
        stmt = select(WorkPlan).order_by(WorkPlan.start_at)
        if team_ids is not None:
            if not team_ids:
                return []
            stmt = stmt.join(Employee, Employee.id == WorkPlan.employee_id).where(
                Employee.team_id.in_(team_ids)
            )
        if week_start is not None:
            stmt = stmt.where(WorkPlan.week_start == week_start)
        if employee_id is not None:
            stmt = stmt.where(WorkPlan.employee_id == employee_id)
        return list(self.db.scalars(stmt).all())

    def delete_work_plans_for_week(self, week_start: date) -> None:
        self.db.execute(delete(WorkPlan).where(WorkPlan.week_start == week_start))

    def get_work_plan(self, wp_id: UUID, *, for_update: bool = False) -> WorkPlan | None:
        if for_update:
            return self.db.scalar(select(WorkPlan).where(WorkPlan.id == wp_id).with_for_update())
        return self.db.get(WorkPlan, wp_id)

    def add_work_plan(self, wp: WorkPlan) -> WorkPlan:
        self.db.add(wp)
        self.db.flush()
        return wp

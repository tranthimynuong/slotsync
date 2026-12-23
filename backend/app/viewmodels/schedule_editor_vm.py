from datetime import date

from sqlalchemy.orm import Session

from app.models.enums import UserRole
from app.models.identity import User
from app.models.scheduling import Assignment
from app.repositories.hr_repo import HRRepository
from app.repositories.planning_repo import PlanningRepository
from app.repositories.schedule_repo import ScheduleRepository
from app.schemas.scheduling import AssignmentOut, MyAssignmentOut, ScheduleVersionDetailOut


class ScheduleEditorViewModel:
    """Focused ViewModel for reading, scoping, and enriching schedule views and employee self-schedules."""

    def __init__(self, db: Session) -> None:
        self.db = db
        self.hr_repo = HRRepository(db)
        self.sched_repo = ScheduleRepository(db)
        self.planning_repo = PlanningRepository(db)

    def get_my_published_schedule(self, actor: User, week_start: date) -> list[Assignment]:
        emp = self.hr_repo.get_employee_by_user(actor.id)
        if emp is None:
            return []
        pub = self.sched_repo.get_published_version(week_start)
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
            team_ids = {t.id for t in self.hr_repo.get_teams_by_lead(actor.id)}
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

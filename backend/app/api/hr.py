import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy import func, select
from sqlalchemy.orm import joinedload

from app.core.database import DbSessionDep
from app.core.errors import AppError
from app.core.security import hash_password
from app.core.time import ensure_monday, now_vn, week_start_of
from app.deps.auth import require_hr
from app.models import (
    Employee,
    EmployeeQualification,
    EmployeeStatus,
    OvertimeHistory,
    Position,
    PositionQualification,
    Qualification,
    RotationPattern,
    RotationPatternWeek,
    Team,
    TeamMembership,
    TeamRotation,
    User,
    UserRole,
    WorkPlan,
    WorkPlanInterval,
)
from app.schemas.common import ItemsResponse
from app.schemas.hr import (
    EmployeeCreate,
    EmployeeOut,
    EmployeeQualificationsPut,
    EmployeeUpdate,
    PositionCreate,
    PositionOut,
    PositionUpdate,
    QualificationOut,
    TeamCreate,
    TeamOut,
    TeamUpdate,
    WorkPlanIntervalIn,
    WorkPlanOut,
    WorkPlanPut,
)

router = APIRouter(tags=["hr"], dependencies=[Depends(require_hr)])


def _days_mask_from_list(work_days: list[int]) -> int:
    mask = 0
    for d in work_days:
        if 1 <= d <= 7:
            mask |= 1 << (d - 1)
    return mask


def _days_list_from_mask(mask: int) -> list[int]:
    return [i + 1 for i in range(7) if mask & (1 << i)]


def _serialize_team(db: DbSessionDep, team: Team) -> TeamOut:
    rot = db.execute(
        select(TeamRotation)
        .options(joinedload(TeamRotation.pattern).joinedload(RotationPattern.weeks))
        .where(TeamRotation.team_id == team.id, TeamRotation.is_active.is_(True))
        .order_by(TeamRotation.cycle_start_date.desc())
        .limit(1)
    ).unique().scalar_one_or_none()

    member_count = db.execute(
        select(func.count(TeamMembership.id)).where(
            TeamMembership.team_id == team.id,
            TeamMembership.valid_to.is_(None),
        )
    ).scalar_one()

    cycle_start = rot.cycle_start_date if rot else None
    first_phase = "day"
    work_days = [1, 2, 3, 4]
    if rot and rot.pattern and rot.pattern.weeks:
        w0 = min(rot.pattern.weeks, key=lambda w: w.week_index)
        first_phase = "night" if w0.shift_type == "NIGHT" else "day"
        work_days = _days_list_from_mask(w0.days_mask)

    return TeamOut(
        id=team.id,
        code=team.code,
        name=team.name,
        description=team.description,
        cycle_start=cycle_start,
        first_phase=first_phase,
        work_days=work_days,
        member_count=member_count,
    )


def _upsert_team_rotation(
    db: DbSessionDep,
    team: Team,
    cycle_start: date | None,
    first_phase: str,
    work_days: list[int],
) -> None:
    if not cycle_start:
        return
    ensure_monday(cycle_start)
    pat_code = f"PAT_{team.code.upper()}_{first_phase.upper()}_{_days_mask_from_list(work_days)}"
    pat = db.execute(select(RotationPattern).where(RotationPattern.code == pat_code)).scalar_one_or_none()
    if not pat:
        pat = RotationPattern(code=pat_code, name=f"Chu kỳ 3+3 {team.name}", cycle_weeks=6)
        db.add(pat)
        db.flush()
        p1 = first_phase.upper()
        p2 = "NIGHT" if p1 == "DAY" else "DAY"
        mask = _days_mask_from_list(work_days)
        for idx in range(6):
            db.add(
                RotationPatternWeek(
                    pattern_id=pat.id,
                    week_index=idx,
                    shift_type=p1 if idx < 3 else p2,
                    days_mask=mask,
                )
            )
        db.flush()

    existing_rots = db.execute(select(TeamRotation).where(TeamRotation.team_id == team.id)).scalars().all()
    for r in existing_rots:
        r.is_active = False
    existing_same = next((r for r in existing_rots if r.cycle_start_date == cycle_start), None)
    if existing_same:
        existing_same.pattern_id = pat.id
        existing_same.is_active = True
    else:
        db.add(TeamRotation(team_id=team.id, pattern_id=pat.id, cycle_start_date=cycle_start, is_active=True))


@router.get("/teams")
def list_teams(db: DbSessionDep) -> ItemsResponse[TeamOut]:
    teams = db.execute(select(Team).where(Team.is_active.is_(True)).order_by(Team.code)).scalars().all()
    return ItemsResponse(items=[_serialize_team(db, t) for t in teams])


@router.post("/teams", status_code=status.HTTP_201_CREATED)
def create_team(payload: TeamCreate, db: DbSessionDep) -> TeamOut:
    team = Team(code=payload.code.strip(), name=payload.name.strip(), description=payload.description)
    db.add(team)
    db.flush()
    _upsert_team_rotation(db, team, payload.cycle_start, payload.first_phase, payload.work_days)
    db.commit()
    db.refresh(team)
    return _serialize_team(db, team)


@router.patch("/teams/{team_id}")
def update_team(team_id: uuid.UUID, payload: TeamUpdate, db: DbSessionDep) -> TeamOut:
    team = db.get(Team, team_id)
    if not team:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy tổ.")
    if payload.name is not None:
        team.name = payload.name.strip()
    if payload.description is not None:
        team.description = payload.description
    if payload.is_active is not None:
        team.is_active = payload.is_active
    if payload.cycle_start or payload.first_phase or payload.work_days:
        cur = _serialize_team(db, team)
        _upsert_team_rotation(
            db,
            team,
            payload.cycle_start or cur.cycle_start or week_start_of(now_vn()),
            payload.first_phase or cur.first_phase,
            payload.work_days or cur.work_days,
        )
    db.commit()
    return _serialize_team(db, team)


@router.get("/positions")
def list_positions(db: DbSessionDep) -> ItemsResponse[PositionOut]:
    positions = db.execute(
        select(Position)
        .options(joinedload(Position.required_qualifications).joinedload(PositionQualification.qualification))
        .where(Position.is_active.is_(True))
        .order_by(Position.code)
    ).unique().scalars().all()
    return ItemsResponse(
        items=[
            PositionOut(
                id=p.id,
                code=p.code,
                name=p.name,
                description=p.description,
                required_certs=[
                    pq.qualification.name for pq in p.required_qualifications if pq.is_required and pq.qualification
                ],
            )
            for p in positions
        ]
    )


@router.post("/positions", status_code=status.HTTP_201_CREATED)
def create_position(payload: PositionCreate, db: DbSessionDep) -> PositionOut:
    pos = Position(code=payload.code.strip(), name=payload.name.strip(), description=payload.description)
    db.add(pos)
    db.flush()
    for qid in payload.required_qualification_ids:
        db.add(PositionQualification(position_id=pos.id, qualification_id=qid, is_required=True))
    db.commit()
    db.refresh(pos)
    return PositionOut(id=pos.id, code=pos.code, name=pos.name, description=pos.description, required_certs=[])


@router.patch("/positions/{position_id}")
def update_position(position_id: uuid.UUID, payload: PositionUpdate, db: DbSessionDep) -> PositionOut:
    pos = db.get(Position, position_id)
    if not pos:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy vị trí.")
    if payload.name is not None:
        pos.name = payload.name.strip()
    if payload.description is not None:
        pos.description = payload.description
    if payload.is_active is not None:
        pos.is_active = payload.is_active
    db.commit()
    return PositionOut(id=pos.id, code=pos.code, name=pos.name, description=pos.description, required_certs=[])


def _serialize_employee(
    db: DbSessionDep,
    emp: Employee,
    ot_totals: dict[uuid.UUID, tuple[int, int]] | None = None,
) -> EmployeeOut:
    home_team_id = None
    for m in sorted(emp.memberships, key=lambda x: x.valid_from, reverse=True):
        if m.is_home_team and m.valid_to is None:
            home_team_id = m.team_id
            break
    if ot_totals is not None:
        ot_month, ot_year = ot_totals.get(emp.id, (0, 0))
    else:
        now_d = now_vn().date()
        ot_rows = db.execute(select(OvertimeHistory).where(OvertimeHistory.employee_id == emp.id)).scalars().all()
        ot_month = sum(r.overtime_minutes for r in ot_rows if r.local_date.year == now_d.year and r.local_date.month == now_d.month)
        ot_year = sum(r.overtime_minutes for r in ot_rows if r.local_date.year == now_d.year)
    return EmployeeOut(
        id=emp.id,
        code=emp.employee_code,
        name=emp.full_name,
        email=emp.user.email if emp.user else None,
        team_id=home_team_id,
        active=(emp.status == EmployeeStatus.ACTIVE),
        qualifications=[
            QualificationOut(
                id=eq.id,
                qualification_id=eq.qualification_id,
                code=eq.qualification.code if eq.qualification else "",
                cert_name=eq.qualification.name if eq.qualification else "",
                valid_from=eq.valid_from,
                valid_to=eq.valid_until,
            )
            for eq in emp.qualifications
        ],
        overtime_month_minutes=ot_month,
        overtime_year_minutes=ot_year,
    )


@router.get("/employees")
def list_employees(
    db: DbSessionDep,
    q: Annotated[str | None, Query()] = None,
    team_id: Annotated[uuid.UUID | None, Query()] = None,
    active: Annotated[bool | None, Query()] = None,
) -> ItemsResponse[EmployeeOut]:
    stmt = (
        select(Employee)
        .options(
            joinedload(Employee.user),
            joinedload(Employee.memberships),
            joinedload(Employee.qualifications).joinedload(EmployeeQualification.qualification),
        )
        .order_by(Employee.employee_code)
    )
    if active is not None:
        stmt = stmt.where(Employee.status == (EmployeeStatus.ACTIVE if active else EmployeeStatus.INACTIVE))
    emps = db.execute(stmt).unique().scalars().all()

    now_d = now_vn().date()
    ot_rows = db.execute(select(OvertimeHistory)).scalars().all()
    ot_totals: dict[uuid.UUID, list[int]] = {}
    for r in ot_rows:
        if r.local_date.year == now_d.year:
            pair = ot_totals.setdefault(r.employee_id, [0, 0])
            pair[1] += r.overtime_minutes
            if r.local_date.month == now_d.month:
                pair[0] += r.overtime_minutes
    ot_map = {k: (v[0], v[1]) for k, v in ot_totals.items()}

    items = [_serialize_employee(db, e, ot_map) for e in emps]
    if q:
        ql = q.lower()
        items = [e for e in items if ql in e.code.lower() or ql in e.name.lower()]
    if team_id:
        items = [e for e in items if e.team_id == team_id]
    return ItemsResponse(items=items)


@router.get("/employees/{employee_id}")
def get_employee(employee_id: uuid.UUID, db: DbSessionDep) -> EmployeeOut:
    emp = db.execute(
        select(Employee)
        .options(
            joinedload(Employee.user),
            joinedload(Employee.memberships),
            joinedload(Employee.qualifications).joinedload(EmployeeQualification.qualification),
        )
        .where(Employee.id == employee_id)
    ).unique().scalar_one_or_none()
    if not emp:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy nhân viên.")
    return _serialize_employee(db, emp)


@router.post("/employees", status_code=status.HTTP_201_CREATED)
def create_employee(payload: EmployeeCreate, db: DbSessionDep) -> EmployeeOut:
    user_id = None
    if payload.email:
        user = User(
            email=payload.email.strip().lower(),
            password_hash=hash_password(payload.password or "slotsync"),
            role=UserRole.EMPLOYEE,
            is_active=payload.active,
        )
        db.add(user)
        db.flush()
        user_id = user.id
    emp = Employee(
        user_id=user_id,
        employee_code=payload.code.strip(),
        full_name=payload.name.strip(),
        phone=payload.phone,
        status=EmployeeStatus.ACTIVE if payload.active else EmployeeStatus.INACTIVE,
        hire_date=payload.hire_date,
    )
    db.add(emp)
    db.flush()
    if payload.team_id:
        db.add(
            TeamMembership(
                employee_id=emp.id,
                team_id=payload.team_id,
                valid_from=payload.hire_date or date(2025, 1, 1),
                is_home_team=True,
            )
        )
    db.commit()
    return get_employee(emp.id, db)


@router.patch("/employees/{employee_id}")
def update_employee(employee_id: uuid.UUID, payload: EmployeeUpdate, db: DbSessionDep) -> EmployeeOut:
    emp = db.get(Employee, employee_id)
    if not emp:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy nhân viên.")
    if payload.name is not None:
        emp.full_name = payload.name.strip()
    if payload.phone is not None:
        emp.phone = payload.phone
    if payload.active is not None:
        emp.status = EmployeeStatus.ACTIVE if payload.active else EmployeeStatus.INACTIVE
    if payload.team_id is not None:
        today = now_vn().date()
        current_ms = db.execute(
            select(TeamMembership).where(
                TeamMembership.employee_id == emp.id,
                TeamMembership.valid_to.is_(None),
            )
        ).scalars().all()
        for m in current_ms:
            if m.team_id == payload.team_id:
                break
            if m.valid_from < today:
                m.valid_to = today
            else:
                db.delete(m)
        else:
            db.add(TeamMembership(employee_id=emp.id, team_id=payload.team_id, valid_from=today, is_home_team=True))
    db.commit()
    return get_employee(emp.id, db)


@router.put("/employees/{employee_id}/qualifications")
def put_employee_qualifications(
    employee_id: uuid.UUID,
    payload: EmployeeQualificationsPut,
    db: DbSessionDep,
) -> ItemsResponse[QualificationOut]:
    emp = db.get(Employee, employee_id)
    if not emp:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy nhân viên.")
    old = db.execute(select(EmployeeQualification).where(EmployeeQualification.employee_id == employee_id)).scalars().all()
    for eq in old:
        db.delete(eq)
    db.flush()
    for item in payload.items:
        q = db.get(Qualification, item.qualification_id)
        if not q:
            raise AppError(status.HTTP_422_UNPROCESSABLE_ENTITY, "INVALID_INPUT", "Mã năng lực không tồn tại.")
        db.add(
            EmployeeQualification(
                employee_id=employee_id,
                qualification_id=item.qualification_id,
                valid_from=item.valid_from,
                valid_until=item.valid_to,
                note=item.note,
            )
        )
    db.commit()
    return ItemsResponse(items=get_employee(employee_id, db).qualifications)


@router.get("/employees/{employee_id}/work-plan")
def get_work_plan(
    employee_id: uuid.UUID,
    week_start: Annotated[date, Query()],
    db: DbSessionDep,
) -> WorkPlanOut:
    ensure_monday(week_start)
    wp = db.execute(
        select(WorkPlan)
        .options(joinedload(WorkPlan.intervals))
        .where(WorkPlan.employee_id == employee_id, WorkPlan.week_start == week_start)
        .order_by(WorkPlan.revision.desc())
        .limit(1)
    ).unique().scalar_one_or_none()
    if not wp:
        return WorkPlanOut(week_start=week_start, items=[])
    return WorkPlanOut(
        week_start=week_start,
        items=[
            WorkPlanIntervalIn(
                starts_at=iv.starts_at,
                ends_at=iv.ends_at,
                position_id=iv.position_id,
                team_id=iv.team_id,
            )
            for iv in sorted(wp.intervals, key=lambda x: x.starts_at)
        ],
    )


@router.put("/employees/{employee_id}/work-plan")
def put_work_plan(
    employee_id: uuid.UUID,
    payload: WorkPlanPut,
    db: DbSessionDep,
) -> WorkPlanOut:
    ensure_monday(payload.week_start)
    emp = db.get(Employee, employee_id)
    if not emp:
        raise AppError(status.HTTP_404_NOT_FOUND, "NOT_FOUND", "Không tìm thấy nhân viên.")
    latest_rev = db.execute(
        select(WorkPlan.revision)
        .where(WorkPlan.employee_id == employee_id, WorkPlan.week_start == payload.week_start)
        .order_by(WorkPlan.revision.desc())
        .limit(1)
    ).scalar_one_or_none() or 0

    wp = WorkPlan(employee_id=employee_id, week_start=payload.week_start, revision=latest_rev + 1)
    db.add(wp)
    db.flush()
    for iv in payload.items:
        if iv.ends_at <= iv.starts_at:
            raise AppError(status.HTTP_422_UNPROCESSABLE_ENTITY, "INVALID_INPUT", "Giờ kết thúc phải sau giờ bắt đầu.")
        db.add(
            WorkPlanInterval(
                work_plan_id=wp.id,
                starts_at=iv.starts_at,
                ends_at=iv.ends_at,
                position_id=iv.position_id,
                team_id=iv.team_id,
            )
        )
    db.commit()
    return WorkPlanOut(week_start=payload.week_start, items=payload.items)

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import joinedload

from app.core.database import DbSessionDep
from app.core.time import now_vn
from app.deps.auth import CurrentUserDep, require_manager
from app.models import AuditLog, Notification, ScheduleDraft, SolverRun
from app.schemas.common import OkResponse

router = APIRouter(tags=["operations"])


@router.get("/notifications")
def list_notifications(db: DbSessionDep, actor: CurrentUserDep) -> dict:
    rows = db.execute(
        select(Notification)
        .where(Notification.user_id == actor.id)
        .order_by(Notification.created_at.desc())
        .limit(50)
    ).scalars().all()
    return {
        "items": [
            {
                "id": str(n.id),
                "title": n.title,
                "body": n.body,
                "created_at": n.created_at.isoformat(),
                "read": n.read_at is not None,
                "link": None,
            }
            for n in rows
        ]
    }


@router.post("/notifications/read-all")
def mark_all_read(db: DbSessionDep, actor: CurrentUserDep) -> OkResponse:
    rows = db.execute(
        select(Notification).where(Notification.user_id == actor.id, Notification.read_at.is_(None))
    ).scalars().all()
    now = now_vn()
    for n in rows:
        n.read_at = now
    db.commit()
    return OkResponse(ok=True)


@router.get("/solver-runs", dependencies=[Depends(require_manager)])
def list_solver_runs(db: DbSessionDep) -> dict:
    runs = db.execute(
        select(SolverRun)
        .options(joinedload(SolverRun.draft).joinedload(ScheduleDraft.week_scope))
        .order_by(SolverRun.started_at.desc())
        .limit(50)
    ).unique().scalars().all()
    return {
        "items": [
            {
                "id": str(r.id),
                "draft_id": str(r.draft_id),
                "week_start": r.draft.week_scope.week_start.isoformat()
                if r.draft and r.draft.week_scope
                else None,
                "input_revision": r.draft.revision if r.draft else 1,
                "solver_status": r.solver_status.value,
                "elapsed_ms": r.elapsed_ms,
                "ran_at": (r.finished_at or r.started_at).isoformat(),
                "objective_metrics": r.metrics_json or None,
            }
            for r in runs
        ]
    }


@router.get("/audit-logs", dependencies=[Depends(require_manager)])
def list_audit_logs(db: DbSessionDep) -> dict:
    logs = db.execute(select(AuditLog).order_by(AuditLog.created_at.desc()).limit(100)).scalars().all()
    return {
        "items": [
            {
                "id": str(a.id),
                "actor": str(a.actor_user_id) if a.actor_user_id else "system",
                "action": a.action,
                "target": f"{a.entity_type}:{a.entity_id}" if a.entity_id else a.entity_type,
                "created_at": a.created_at.isoformat(),
                "detail": str(a.after_json or ""),
            }
            for a in logs
        ]
    }

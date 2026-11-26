from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.api.router import api_v1_router
from app.core.config import settings
from app.core.database import engine
from app.core.errors import register_exception_handlers

app = FastAPI(
    title="SlotSync API",
    version="0.1.0",
    description="24/7 factory shift scheduling & rescheduling API (FastAPI + PostgreSQL + OR-Tools CP-SAT)",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

register_exception_handlers(app)
app.include_router(api_v1_router)


@app.get("/health", tags=["health"])
def health_check() -> dict:
    return {
        "status": "ok",
        "service": "slotsync-backend",
        "timezone": settings.app_timezone,
    }


@app.get("/health/db", tags=["health"])
def health_db_check() -> dict:
    db_ok = False
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
            db_ok = True
    except SQLAlchemyError:
        db_ok = False
    return {
        "status": "ok" if db_ok else "degraded",
        "database": "connected" if db_ok else "unavailable",
    }

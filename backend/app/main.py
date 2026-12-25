from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.api.router import api_v1_router
from app.core.config import get_settings
from app.core.database import SessionLocal, assert_runtime_connection, get_db
from app.core.errors import register_error_handlers


def create_app() -> FastAPI:
    settings = get_settings()
    is_prod = settings.app_env.lower() == "production"

    @asynccontextmanager
    async def lifespan(_app):
        if settings.database_require_rls and get_db not in _app.dependency_overrides:
            with SessionLocal() as db:
                assert_runtime_connection(db)
        yield

    app = FastAPI(
        lifespan=lifespan,
        title=settings.app_name,
        version="7.0.0",
        docs_url=None if is_prod else "/docs",
        redoc_url=None if is_prod else "/redoc",
        openapi_url=None if is_prod else "/openapi.json",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "X-Request-Id"],
    )

    @app.middleware("http")
    async def add_security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        if is_prod:
            response.headers.setdefault(
                "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
            )
        return response

    register_error_handlers(app)
    app.include_router(api_v1_router)

    @app.get("/", tags=["Health"])
    def root() -> dict[str, str | None]:
        return {
            "service": settings.app_name,
            "version": "7.0.0",
            "docs": None if is_prod else "/docs",
            "health": "/health",
        }

    @app.get("/health", tags=["Health"])
    def health() -> dict[str, str]:
        return {"status": "ok", "version": "7.0.0"}

    @app.get("/ready", tags=["Health"])
    def ready() -> JSONResponse:
        try:
            with SessionLocal() as db:
                db.execute(text("SELECT 1"))
                if settings.database_require_rls:
                    assert_runtime_connection(db)
        except (SQLAlchemyError, RuntimeError):
            return JSONResponse(status_code=503, content={"status": "unavailable", "database": "unavailable"})
        return JSONResponse(content={"status": "ready", "database": "ok"})

    return app


app = create_app()

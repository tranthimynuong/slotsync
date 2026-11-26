from fastapi import APIRouter

from app.api import admin, auth, hr, leave, me, ops, scheduling, shifts

api_v1_router = APIRouter(prefix="/api/v1")
api_v1_router.include_router(auth.router)
api_v1_router.include_router(admin.router)
api_v1_router.include_router(hr.router)
api_v1_router.include_router(shifts.router)
api_v1_router.include_router(me.router)
api_v1_router.include_router(leave.router)
api_v1_router.include_router(scheduling.router)
api_v1_router.include_router(ops.router)

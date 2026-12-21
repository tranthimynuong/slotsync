from fastapi import APIRouter

from app.api import ai, attendance, auth, hr, ops, payroll, planning, requests, scheduling, shifts

api_v1_router = APIRouter(prefix="/api/v1")
api_v1_router.include_router(ai.router)
api_v1_router.include_router(auth.router)
api_v1_router.include_router(hr.router)
api_v1_router.include_router(shifts.router)
api_v1_router.include_router(planning.router)
api_v1_router.include_router(requests.router)
api_v1_router.include_router(scheduling.router)
api_v1_router.include_router(ops.router)
api_v1_router.include_router(attendance.router)
api_v1_router.include_router(payroll.router)

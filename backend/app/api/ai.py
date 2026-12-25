from fastapi import APIRouter, Depends

from app.core.deps import CurrentUserDep
from app.core.rate_limit import require_rate_limit
from app.schemas.ai import (
    CopilotRequest,
    CopilotResponse,
    ParsePreferenceRequest,
    ParsePreferenceResponse,
)
from app.viewmodels.ai_vm import AIViewModel

router = APIRouter(prefix="/ai", tags=["ai"])

AIRateLimitDep = Depends(require_rate_limit("ai", max_requests=30, window_seconds=60))


@router.post("/copilot", response_model=CopilotResponse, dependencies=[AIRateLimitDep])
def copilot_chat(payload: CopilotRequest, actor: CurrentUserDep) -> CopilotResponse:
    return AIViewModel().copilot_chat(actor, payload)


@router.post("/parse-preference", response_model=ParsePreferenceResponse, dependencies=[AIRateLimitDep])
def parse_preference(payload: ParsePreferenceRequest, _actor: CurrentUserDep) -> ParsePreferenceResponse:
    return AIViewModel().parse_preference(payload)

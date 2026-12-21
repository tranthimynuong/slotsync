from datetime import date, timedelta
import json
import re
from typing import Literal

import httpx
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.core.config import get_settings
from app.core.deps import CurrentActor, get_current_actor

router = APIRouter(prefix="/ai", tags=["ai"])


class CopilotRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=2000)


class CopilotResponse(BaseModel):
    reply: str
    model: str


class ParsePreferenceRequest(BaseModel):
    text: str = Field(min_length=1, max_length=1000)
    week_start: date


class ParsePreferenceResponse(BaseModel):
    preferred_dates: list[str]
    avoid_dates: list[str]
    preferred_shift_kind: Literal["ANY", "DAY", "NIGHT"] = "ANY"
    avoid_shift_kind: Literal["NONE", "DAY", "NIGHT"] = "NONE"
    reason: str
    warnings: list[str] = []


def _call_gemini(prompt: str) -> tuple[str | None, str]:
    settings = get_settings()
    if not settings.ai_enabled or not settings.gemini_api_key:
        return None, "fallback"
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{settings.gemini_model}:generateContent?key={settings.gemini_api_key}"
    )
    try:
        resp = httpx.post(
            url,
            json={"contents": [{"parts": [{"text": prompt}]}]},
            timeout=settings.gemini_timeout_seconds,
        )
        resp.raise_for_status()
        data = resp.json()
        text = data["candidates"][0]["content"]["parts"][0]["text"].strip()
        return text, settings.gemini_model
    except Exception:
        return None, "fallback"


@router.post("/copilot", response_model=CopilotResponse)
def copilot_chat(payload: CopilotRequest, actor: CurrentActor = Depends(get_current_actor)):
    sys_prompt = (
        f"Bạn là Trợ lý AI của SlotSync (hệ thống xếp ca sản xuất 24/7: 4 Tổ A-D, 3 ca 8 tiếng M 06:00-14:00, "
        f"A 14:00-22:00, N 22:00-06:00, chu kỳ 2M-2A-2N-2O, 5 vị trí). Vai trò người hỏi: {actor.role.value}. "
        f"Trả lời ngắn gọn bằng tiếng Việt.\nCâu hỏi: {payload.prompt}"
    )
    reply, model = _call_gemini(sys_prompt)
    if not reply:
        reply = (
            "SlotSync đang vận hành mô hình 4 Tổ / 3 Ca 8 tiếng (Sáng 06:00–14:00, Chiều 14:00–22:00, Đêm 22:00–06:00) "
            "với nghỉ tối thiểu 12 giờ giữa hai ca. Bạn có thể kiểm tra lịch năm, lịch tuần hoặc duyệt yêu cầu ngay trên thanh điều hướng."
        )
    return CopilotResponse(reply=reply, model=model)


def _rule_parse_preference(text: str, week_start: date) -> ParsePreferenceResponse:
    low = text.lower()
    day_patterns = [
        (0, r"thứ\s*2|t2|hai"),
        (1, r"thứ\s*3|t3|ba\b"),
        (2, r"thứ\s*4|t4|tư"),
        (3, r"thứ\s*5|t5|năm"),
        (4, r"thứ\s*6|t6|sáu"),
        (5, r"thứ\s*7|t7|bảy"),
        (6, r"chủ\s*nhật|cn\b"),
    ]
    matched_days = [
        (week_start + timedelta(days=offset)).isoformat()
        for offset, pat in day_patterns
        if re.search(pat, low)
    ]
    is_avoid = any(k in low for k in ("tránh", "không làm", "bận", "nghỉ", "khỏi"))
    shift_kind: Literal["ANY", "DAY", "NIGHT"] = "NIGHT" if "đêm" in low else "DAY" if any(k in low for k in ("sáng", "chiều", "ngày")) else "ANY"

    if is_avoid:
        return ParsePreferenceResponse(
            preferred_dates=[],
            avoid_dates=matched_days or [week_start.isoformat()],
            preferred_shift_kind="ANY",
            avoid_shift_kind="NIGHT" if shift_kind == "NIGHT" else "DAY" if shift_kind == "DAY" else "NONE",
            reason="Đã nhận diện ngày/ca muốn tránh từ mô tả tiếng Việt.",
            warnings=[] if matched_days else ["Chưa nêu rõ thứ trong tuần, mặc định chọn ngày đầu tuần."],
        )
    return ParsePreferenceResponse(
        preferred_dates=matched_days or [week_start.isoformat()],
        avoid_dates=[],
        preferred_shift_kind=shift_kind,
        avoid_shift_kind="NONE",
        reason="Đã nhận diện ngày/ca ưu tiên từ mô tả tiếng Việt.",
        warnings=[] if matched_days else ["Chưa nêu rõ thứ trong tuần, mặc định chọn ngày đầu tuần."],
    )


@router.post("/parse-preference", response_model=ParsePreferenceResponse)
def parse_preference(payload: ParsePreferenceRequest, _actor: CurrentActor = Depends(get_current_actor)):
    week_days = [(payload.week_start + timedelta(days=i)).isoformat() for i in range(7)]
    prompt = (
        f"Phân tích nguyện vọng ca làm việc tuần {week_days[0]}..{week_days[-1]} thành JSON thuần (không markdown) với các key: "
        f'preferred_dates (list YYYY-MM-DD), avoid_dates (list YYYY-MM-DD), preferred_shift_kind ("ANY"|"DAY"|"NIGHT"), '
        f'avoid_shift_kind ("NONE"|"DAY"|"NIGHT"), reason (string), warnings (list string).\nVăn bản: {payload.text}'
    )
    raw, _ = _call_gemini(prompt)
    if raw:
        try:
            cleaned = re.sub(r"^```(?:json)?|```$", "", raw.strip(), flags=re.MULTILINE).strip()
            return ParsePreferenceResponse.model_validate(json.loads(cleaned))
        except Exception:
            pass
    return _rule_parse_preference(payload.text, payload.week_start)

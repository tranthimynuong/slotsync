import json
import re
from datetime import date, timedelta
from typing import Literal

from google import genai
from google.genai import types as genai_types

from app.core.config import get_settings
from app.models.identity import User
from app.schemas.ai import (
    CopilotRequest,
    CopilotResponse,
    ParsePreferenceRequest,
    ParsePreferenceResponse,
)

FALLBACK_COPILOT_REPLY = (
    "SlotSync đang vận hành mô hình 4 Tổ (A–D) / 3 Ca 8 tiếng "
    "(Sáng 06:00–14:00, Chiều 14:00–22:00, Đêm 22:00–06:00, chu kỳ 2M-2A-2N-2O) "
    "với thời gian nghỉ tối thiểu 12 giờ giữa hai ca và chấm công vân tay tại cổng. "
    "Bạn có thể tra cứu lịch năm, lịch tuần, chấm công hoặc duyệt yêu cầu ngay trên thanh điều hướng."
)


class AIViewModel:
    """ViewModel encapsulating Gemini (google-genai SDK) Copilot and Vietnamese preference parser."""

    def __init__(self) -> None:
        self.settings = get_settings()

    def _call_gemini(self, prompt: str) -> tuple[str | None, str]:
        if not self.settings.ai_enabled or not self.settings.gemini_api_key:
            return None, "fallback"
        try:
            client = genai.Client(
                api_key=self.settings.gemini_api_key,
                http_options=genai_types.HttpOptions(
                    timeout=int(self.settings.gemini_timeout_seconds * 1000)
                ),
            )
            response = client.models.generate_content(
                model=self.settings.gemini_model,
                contents=prompt,
            )
            text = (response.text or "").strip()
            if not text:
                return None, "fallback"
            return text, self.settings.gemini_model
        except Exception:
            return None, "fallback"

    def copilot_chat(self, actor: User, payload: CopilotRequest) -> CopilotResponse:
        sys_prompt = (
            f"Bạn là Trợ lý AI của SlotSync (hệ thống xếp ca sản xuất 24/7: 4 Tổ A-D, 3 ca 8 tiếng M 06:00-14:00, "
            f"A 14:00-22:00, N 22:00-06:00, chu kỳ 2M-2A-2N-2O, 5 vị trí, chấm công máy vân tay). "
            f"Vai trò người hỏi: {actor.role.value}. "
            f"Trả lời ngắn gọn, chính xác bằng tiếng Việt.\nCâu hỏi: {payload.prompt}"
        )
        reply, model = self._call_gemini(sys_prompt)
        if not reply:
            reply = FALLBACK_COPILOT_REPLY
        return CopilotResponse(reply=reply, model=model)

    @staticmethod
    def rule_parse_preference(text: str, week_start: date) -> ParsePreferenceResponse:
        low = text.lower()
        day_patterns = [
            (0, r"thứ\s*2|t2\b|thứ\s*hai"),
            (1, r"thứ\s*3|t3\b|thứ\s*ba\b"),
            (2, r"thứ\s*4|t4\b|thứ\s*tư"),
            (3, r"thứ\s*5|t5\b|thứ\s*năm"),
            (4, r"thứ\s*6|t6\b|thứ\s*sáu"),
            (5, r"thứ\s*7|t7\b|thứ\s*bảy"),
            (6, r"chủ\s*nhật|cn\b"),
        ]
        matched_days = [
            (week_start + timedelta(days=offset)).isoformat()
            for offset, pat in day_patterns
            if re.search(pat, low)
        ]
        is_avoid = any(k in low for k in ("tránh", "không làm", "bận", "nghỉ", "khỏi"))
        shift_kind: Literal["ANY", "DAY", "NIGHT"] = (
            "NIGHT"
            if "đêm" in low
            else "DAY"
            if any(k in low for k in ("sáng", "chiều", "ngày"))
            else "ANY"
        )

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

    def parse_preference(self, payload: ParsePreferenceRequest) -> ParsePreferenceResponse:
        week_days = [(payload.week_start + timedelta(days=i)).isoformat() for i in range(7)]
        prompt = (
            f"Phân tích nguyện vọng ca làm việc tuần {week_days[0]}..{week_days[-1]} thành JSON thuần (không markdown) với các key: "
            f'preferred_dates (list YYYY-MM-DD), avoid_dates (list YYYY-MM-DD), preferred_shift_kind ("ANY"|"DAY"|"NIGHT"), '
            f'avoid_shift_kind ("NONE"|"DAY"|"NIGHT"), reason (string), warnings (list string).\nVăn bản: {payload.text}'
        )
        raw, _ = self._call_gemini(prompt)
        if raw:
            try:
                cleaned = re.sub(r"^```(?:json)?|```$", "", raw.strip(), flags=re.MULTILINE).strip()
                return ParsePreferenceResponse.model_validate(json.loads(cleaned))
            except Exception:
                pass
        return self.rule_parse_preference(payload.text, payload.week_start)

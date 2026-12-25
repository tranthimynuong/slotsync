from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

from app.models.enums import UserRole
from app.models.identity import User
from app.schemas.ai import CopilotRequest, ParsePreferenceRequest
from app.viewmodels.ai_vm import FALLBACK_COPILOT_REPLY, AIViewModel


def _actor(role: UserRole = UserRole.MANAGER) -> User:
    return User(
        id=uuid4(),
        email=f"{role.value.lower()}@slotsync.vn",
        role=role,
        is_active=True,
        token_version=1,
    )


def test_copilot_chat_uses_fallback_when_ai_disabled() -> None:
    vm = AIViewModel()
    vm.settings = SimpleNamespace(
        ai_enabled=False,
        gemini_api_key="",
        gemini_model="gemini-2.5-flash-lite",
        gemini_timeout_seconds=12.0,
    )
    res = vm.copilot_chat(_actor(), CopilotRequest(prompt="Lịch trực tuần này thế nào?"))
    assert res.model == "fallback"
    assert res.reply == FALLBACK_COPILOT_REPLY


def test_copilot_chat_calls_google_genai_sdk_and_falls_back_on_error() -> None:
    vm = AIViewModel()
    vm.settings = SimpleNamespace(
        ai_enabled=True,
        gemini_api_key="test-key",
        gemini_model="gemini-2.5-flash-lite",
        gemini_timeout_seconds=12.0,
    )

    fake_client = MagicMock()
    fake_client.models.generate_content.return_value = SimpleNamespace(
        text="Tuần này vận hành 3 ca 8 tiếng (2M-2A-2N-2O)."
    )
    with patch("app.viewmodels.ai_vm.genai.Client", return_value=fake_client):
        res = vm.copilot_chat(_actor(UserRole.EMPLOYEE), CopilotRequest(prompt="Giờ ca sáng?"))
    assert res.model == "gemini-2.5-flash-lite"
    assert "3 ca 8 tiếng" in res.reply

    fake_client.models.generate_content.side_effect = RuntimeError("upstream timeout")
    with patch("app.viewmodels.ai_vm.genai.Client", return_value=fake_client):
        res_err = vm.copilot_chat(_actor(UserRole.EMPLOYEE), CopilotRequest(prompt="Giờ ca sáng?"))
    assert res_err.model == "fallback"
    assert res_err.reply == FALLBACK_COPILOT_REPLY


def test_rule_parse_preference_vietnamese_avoid_and_prefer() -> None:
    week = date(2027, 1, 4)  # Monday
    avoid = AIViewModel.rule_parse_preference("Tránh ca đêm thứ 3 và thứ 5", week)
    assert avoid.avoid_dates == ["2027-01-05", "2027-01-07"]
    assert avoid.avoid_shift_kind == "NIGHT"
    assert avoid.preferred_dates == []

    prefer = AIViewModel.rule_parse_preference("Ưu tiên làm ca sáng thứ 2 và chủ nhật", week)
    assert prefer.preferred_dates == ["2027-01-04", "2027-01-10"]
    assert prefer.preferred_shift_kind == "DAY"
    assert prefer.avoid_dates == []


def test_parse_preference_parses_gemini_json_and_falls_back_on_invalid_json() -> None:
    vm = AIViewModel()
    vm.settings = SimpleNamespace(
        ai_enabled=True,
        gemini_api_key="test-key",
        gemini_model="gemini-2.5-flash-lite",
        gemini_timeout_seconds=12.0,
    )
    req = ParsePreferenceRequest(week_start=date(2027, 1, 4), text="Bận thứ 4 không làm ca đêm")

    valid_json = (
        '```json\n'
        '{"preferred_dates":[],"avoid_dates":["2027-01-06"],'
        '"preferred_shift_kind":"ANY","avoid_shift_kind":"NIGHT",'
        '"reason":"Bận thứ 4","warnings":[]}\n'
        '```'
    )
    with patch.object(vm, "_call_gemini", return_value=(valid_json, "gemini-2.5-flash-lite")):
        parsed = vm.parse_preference(req)
    assert parsed.avoid_dates == ["2027-01-06"]
    assert parsed.avoid_shift_kind == "NIGHT"

    with patch.object(vm, "_call_gemini", return_value=("not-json", "gemini-2.5-flash-lite")):
        fallback = vm.parse_preference(req)
    assert fallback.avoid_dates == ["2027-01-06"]
    assert fallback.avoid_shift_kind == "NIGHT"

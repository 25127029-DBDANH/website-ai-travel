"""OpenAI-compatible provider tests (NVIDIA / OpenRouter), no network: httpx.MockTransport."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from datetime import datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock

import httpx
import pytest

from app.schemas.ai import ItineraryPlanResponse, PlaceResponse, TripGenerationRequest
from app.services import gemini_service
from app.services.gemini_service import GeminiService, _planner
from app.services.llm_provider import (
    HCMC_TZ,
    AIProviderError,
    ModelBlockedError,
    OpenAICompatibleProvider,
    build_ai_provider,
    parse_json_content,
    strip_optional_nulls,
    to_strict_schema,
)

NVIDIA = "https://integrate.api.nvidia.com/v1"
OPENROUTER = "https://openrouter.ai/api/v1"
OPENAI = "https://api.openai.com/v1"
# Split so secret scanners do not treat the fake key as real.
SECRET = "nvapi-" + "TESTSECRET0123456789"


def _place(place_id: str, category: str, lat: float) -> dict[str, Any]:
    return {
        "place_id": place_id,
        "place_name": f"Place {place_id}",
        "category": category,
        "description": "Verified local stop in Quận 1.",
        "address": "123 Street, Quận 1",
        "district": "Quận 1",
        "latitude": lat,
        "longitude": 106.69,
        "estimated_cost": 60_000,
        "photo_url": "",
        "editorial_score": 4.6,
        "is_indoor": True,
        "opening_hours": ["08:00 - 21:00"],
        "suggested_duration": 60,
    }


PLACES = [
    PlaceResponse.model_validate(_place("q1-1", "sightseeing", 10.776)),
    PlaceResponse.model_validate(_place("q1-2", "cafe", 10.779)),
    PlaceResponse.model_validate(_place("q1-3", "food", 10.781)),
]


def _generation_request() -> TripGenerationRequest:
    return TripGenerationRequest.model_validate(
        {
            "start_location": "Quận 1, TP. Hồ Chí Minh",
            "budget": 3_000_000,
            "days": 1,
            # Ngày ngắn chỉ có bữa trưa: 3 điểm (1 quán ăn) đủ cho bộ xếp lịch có bữa ăn (#85).
            "day_end": "15:00",
            "districts": ["Quận 1"],
            "places_per_day": 3,
            "companion": "friends",
            "member_count": 3,
            "transport_mode": "grab_bike",
            "preferences": ["food", "culture"],
            "pace": "moderate",
            "special_notes": "",
            "approved_concept": {
                "summary": "Test concept",
                "highlights": ["Place A"],
                "recommended_districts": ["Quận 1"],
                "route_overview": "Quận 1",
                "confirmation_question": "OK?",
            },
        }
    )


def _plan(is_lunch_null: bool = True) -> dict[str, Any]:
    return {
        "itinerary_items": [
            {
                "place_id": PLACES[idx].place_id,
                "day_number": 1,
                "order_index": idx + 1,
                "start_time": f"{8 + idx * 2:02}:30",
                "end_time": f"{10 + idx * 2}:00",
                "is_lunch": None if is_lunch_null else idx == 2,
            }
            for idx in range(3)
        ]
    }


def _ok(content: str, usage: dict[str, Any] | None = None, **extra: Any) -> httpx.Response:
    body: dict[str, Any] = {
        "model": "deepseek-ai/deepseek-v4.1-flash",
        "choices": [{"message": {"role": "assistant", "content": content}}],
        **extra,
    }
    if usage is not None:
        body["usage"] = usage
    return httpx.Response(200, json=body)


USAGE = {
    "prompt_tokens": 100,
    "completion_tokens": 40,
    "total_tokens": 140,
    "completion_tokens_details": {"reasoning_tokens": 10},
}


class Recorder:
    """MockTransport handler that records requests and replays queued responses."""

    def __init__(self, *responses: Any) -> None:
        self.responses = list(responses)
        self.requests: list[httpx.Request] = []

    @property
    def bodies(self) -> list[dict[str, Any]]:
        return [json.loads(r.content) for r in self.requests]

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        item = self.responses.pop(0) if len(self.responses) > 1 else self.responses[0]
        if callable(item):
            item = item(request)
            if asyncio.iscoroutine(item):
                item = await item
        if isinstance(item, Exception):
            raise item
        return item


def _provider(
    handler: Recorder,
    *,
    base_url: str = NVIDIA,
    model: str = "deepseek-ai/deepseek-v4.1-flash",
    fallbacks: tuple[str, ...] = (),
    **kwargs: Any,
) -> OpenAICompatibleProvider:
    return OpenAICompatibleProvider(
        base_url=base_url,
        api_key=SECRET,
        model=model,
        fallback_models=fallbacks,
        transport=httpx.MockTransport(handler),
        **kwargs,
    )


def _gemini_client(payload: dict[str, Any]) -> Mock:
    client = Mock()
    client.models.generate_content.return_value = SimpleNamespace(text=json.dumps(payload))
    return client


@pytest.fixture(autouse=True)
def _single_gemini_model(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_MODELS", "gem")


# --- request shape -------------------------------------------------------------------


@pytest.mark.asyncio
async def test_nvidia_request_has_strict_schema_and_no_openrouter_fields(caplog) -> None:
    handler = Recorder(_ok(json.dumps(_plan(False)), USAGE))
    provider = _provider(handler)
    caplog.set_level(logging.DEBUG)
    schema = ItineraryPlanResponse.model_json_schema()

    result = await provider.generate_json("PROMPT", None, schema, "ItineraryPlanResponse")

    assert result == _plan(False)
    body = handler.bodies[0]
    request = handler.requests[0]
    assert request.url == httpx.URL(f"{NVIDIA}/chat/completions")
    assert request.headers["authorization"] == f"Bearer {SECRET}"
    assert "x-title" not in request.headers and "http-referer" not in request.headers
    assert body["model"] == "deepseek-ai/deepseek-v4.1-flash"
    assert body["messages"] == [{"role": "user", "content": "PROMPT"}]
    fmt = body["response_format"]
    assert fmt["type"] == "json_schema"
    assert fmt["json_schema"]["strict"] is True
    assert fmt["json_schema"]["name"] == "ItineraryPlanResponse"
    assert "provider" not in body and "reasoning" not in body
    assert SECRET not in caplog.text and "PROMPT" not in caplog.text
    assert "prompt_tokens=100 completion_tokens=40 reasoning_tokens=10" in caplog.text
    assert provider.budget.used == 140


@pytest.mark.asyncio
async def test_openrouter_request_denies_data_collection_and_requires_zdr(caplog) -> None:
    handler = Recorder(_ok(json.dumps(_plan(False)), USAGE, provider="DeepInfra"))
    provider = _provider(
        handler,
        base_url=OPENROUTER,
        model="deepseek/deepseek-v4.1-flash",
        reasoning={"effort": "low", "exclude": True},
        app_url="https://example.test",
    )
    caplog.set_level(logging.DEBUG)

    await provider.generate_json("PROMPT", "SYS", ItineraryPlanResponse.model_json_schema(), "P")

    body = handler.bodies[0]
    assert body["provider"] == {
        "data_collection": "deny",
        "zdr": True,
        "require_parameters": True,
        "allow_fallbacks": True,
    }
    assert body["provider"]["zdr"] is True
    assert body["reasoning"] == {"effort": "low", "exclude": True}
    assert body["messages"][0] == {"role": "system", "content": "SYS"}
    assert handler.requests[0].headers["x-title"] == "Sai Gon Guide"
    assert handler.requests[0].headers["http-referer"] == "https://example.test"
    assert "routed=DeepInfra" in caplog.text
    assert SECRET not in caplog.text


def test_strict_schema_requires_every_field_and_nulls_are_stripped() -> None:
    schema = ItineraryPlanResponse.model_json_schema()
    strict = to_strict_schema(schema)
    item = strict["$defs"]["ItineraryPlanItem"]
    assert item["additionalProperties"] is False
    assert set(item["required"]) == set(item["properties"])
    assert {"type": "null"} in item["properties"]["is_lunch"]["anyOf"]
    assert "default" not in json.dumps(item["properties"]["is_lunch"])
    assert strict["additionalProperties"] is False

    cleaned = strip_optional_nulls(_plan(True), schema)
    assert all("is_lunch" not in row for row in cleaned["itinerary_items"])
    assert ItineraryPlanResponse.model_validate(cleaned).itinerary_items[0].is_lunch is False


@pytest.mark.parametrize(
    "content",
    [
        '```json\n{"a": 1}\n```',
        '```\n{"a": 1}\n```',
        'Here you go: {"a": 1}',
        '{"a": 1}',
    ],
)
def test_parse_json_content_handles_code_fences(content: str) -> None:
    assert parse_json_content(content) == {"a": 1}


@pytest.mark.parametrize("content", ["", "not json", "[1, 2]", "```json\n{broken\n```"])
def test_parse_json_content_rejects_broken_json(content: str) -> None:
    with pytest.raises(ValueError):
        parse_json_content(content)


# --- structured output downgrade ---------------------------------------------------------


@pytest.mark.asyncio
async def test_response_format_downgrades_json_schema_to_json_object_to_prompt() -> None:
    rejected = httpx.Response(400, json={"error": {"message": "response_format not supported"}})
    handler = Recorder(rejected, rejected, _ok('{"a": 1}'))
    provider = _provider(handler)
    schema = {"type": "object", "properties": {"a": {"type": "integer"}}, "required": ["a"]}

    assert await provider.generate_json("P", None, schema, "A") == {"a": 1}

    formats = [b.get("response_format", {}).get("type") for b in handler.bodies]
    assert formats == ["json_schema", "json_object", None]
    assert "OUTPUT FORMAT" not in handler.bodies[0]["messages"][-1]["content"]
    assert "OUTPUT FORMAT" in handler.bodies[1]["messages"][-1]["content"]
    assert "OUTPUT FORMAT" in handler.bodies[2]["messages"][-1]["content"]
    # The downgrade is remembered per model for the process.
    assert provider.structured_mode(provider.models[0]) == "prompt"
    await provider.generate_json("P", None, schema, "A")
    assert "response_format" not in handler.bodies[3]


@pytest.mark.asyncio
async def test_json_object_branch_is_used_when_only_json_schema_is_rejected() -> None:
    rejected = httpx.Response(422, text="json_schema is not supported by this model")
    handler = Recorder(rejected, _ok('{"a": 2}'))
    provider = _provider(handler)

    assert await provider.generate_json("P", None, {"type": "object"}, "A") == {"a": 2}
    assert [b["response_format"]["type"] for b in handler.bodies] == ["json_schema", "json_object"]


@pytest.mark.asyncio
async def test_unrelated_400_is_not_a_format_downgrade() -> None:
    handler = Recorder(httpx.Response(400, json={"error": {"message": "bad temperature"}}))
    provider = _provider(handler)
    with pytest.raises(AIProviderError) as raised:
        await provider.generate_json("P", None, {"type": "object"}, "A")
    assert raised.value.status_code == 400
    assert provider.structured_mode(provider.models[0]) == "json_schema"


# --- service integration ----------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.usefixtures("fake_ai_uses_place_ids")
async def test_provider_itinerary_is_grounded_and_keeps_gemini_source() -> None:
    handler = Recorder(_ok(json.dumps(_plan(True)), USAGE))
    gemini = _gemini_client(_plan(False))
    service = GeminiService(client=gemini, ai_provider=_provider(handler))

    result = await service.generate_itinerary(_generation_request(), PLACES)

    assert result.source == "gemini"
    # Bộ xếp lịch có bữa ăn (#85) đặt quán ăn q1-3 vào khung trưa, quán cà phê sang chiều.
    assert [i.place_id for i in result.itinerary_items] == ["q1-1", "q1-3", "q1-2"]
    assert [i.place_id for i in result.itinerary_items if i.is_lunch] == ["q1-3"]
    assert result.itinerary_items[0].place_name == "Place q1-1"  # filled from the catalog
    assert service.get_status()["active_model"] == "deepseek-ai/deepseek-v4.1-flash"
    gemini.models.generate_content.assert_not_called()
    assert len(handler.requests) == 1


@pytest.mark.asyncio
async def test_429_tries_backup_model_then_gemini_in_order() -> None:
    handler = Recorder(httpx.Response(429, json={"error": {"message": "rate limited"}}))
    gemini = _gemini_client(_place("q1", "food", 10.77))
    service = GeminiService(
        client=gemini, ai_provider=_provider(handler, model="primary", fallbacks=("backup",))
    )
    assert service.models == ("primary", "backup", "gem")

    assert await service._generate("prompt", PlaceResponse)

    assert [b["model"] for b in handler.bodies] == ["primary", "backup"]
    assert gemini.models.generate_content.call_args.kwargs["model"] == "gem"
    assert service.get_status()["active_model"] == "gem"
    assert set(service._circuits) == {"primary", "backup"}


@pytest.mark.asyncio
async def test_retry_after_is_honored_within_the_time_budget(monkeypatch) -> None:
    slept: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        slept.append(seconds)

    from app.services import llm_provider

    monkeypatch.setattr(llm_provider.asyncio, "sleep", fake_sleep)
    limited = httpx.Response(429, headers={"Retry-After": "2"}, json={})
    handler = Recorder(limited, _ok('{"a": 1}'))
    provider = _provider(handler)

    assert await provider.generate_json("P", None, {"type": "object"}, "A") == {"a": 1}
    assert slept == [2.0] and len(handler.requests) == 2


@pytest.mark.asyncio
async def test_long_retry_after_opens_the_circuit_for_that_long() -> None:
    handler = Recorder(httpx.Response(429, headers={"Retry-After": "120"}, json={}))
    service = GeminiService(ai_provider=_provider(handler, model="primary"))
    started = time.monotonic()

    assert await service._generate("prompt", PlaceResponse) is None

    assert len(handler.requests) == 1
    until = service._circuits["primary"][0]
    assert 119 < until - started < 125
    assert service.get_status()["state"] == "quota"


@pytest.mark.asyncio
async def test_5xx_falls_back_to_none_and_reports_degraded() -> None:
    handler = Recorder(httpx.Response(503, text="upstream down"))
    service = GeminiService(ai_provider=_provider(handler, model="primary"), max_attempts=1)

    assert await service._generate("prompt", PlaceResponse) is None
    status = service.get_status()
    assert (status["state"], status["last_error_kind"]) == ("degraded", "service_unavailable")


@pytest.mark.asyncio
async def test_slow_provider_does_not_exceed_total_deadline() -> None:
    async def hang(_request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(30)
        return _ok("{}")

    handler = Recorder(hang)
    service = GeminiService(
        ai_provider=_provider(handler, model="primary", fallbacks=("backup",), timeout_seconds=5),
        max_total_seconds=0.6,
    )
    started = time.perf_counter()

    assert await service._generate("prompt", PlaceResponse) is None

    assert time.perf_counter() - started < 1.5
    assert service.get_status()["last_error_kind"] == "timeout"


@pytest.mark.asyncio
async def test_timeout_error_from_transport_moves_to_gemini() -> None:
    handler = Recorder(httpx.ReadTimeout("slow"))
    gemini = _gemini_client(_place("q1", "food", 10.77))
    service = GeminiService(client=gemini, ai_provider=_provider(handler, model="primary"))

    assert await service._generate("prompt", PlaceResponse)
    assert service.get_status()["active_model"] == "gem"


@pytest.mark.asyncio
async def test_broken_json_is_invalid_response_and_uses_fallback() -> None:
    handler = Recorder(_ok("sorry, no json here"))
    service = GeminiService(ai_provider=_provider(handler, model="primary"))

    assert await service._generate("prompt", PlaceResponse) is None
    assert service.get_status()["last_error_kind"] == "invalid_response"


@pytest.mark.asyncio
async def test_missing_usage_is_estimated_and_marked(caplog) -> None:
    caplog.set_level(logging.INFO)
    handler = Recorder(_ok('{"a": 1}'))
    provider = _provider(handler)

    await provider.generate_json("x" * 300, None, {"type": "object"}, "A")

    assert "estimated=True" in caplog.text
    assert provider.budget.used >= 100


# --- daily token budget ------------------------------------------------------------------


@pytest.mark.asyncio
async def test_daily_budget_skips_provider_until_next_hcmc_day() -> None:
    now = datetime(2026, 12, 5, 23, 0, tzinfo=HCMC_TZ)
    usage = {"prompt_tokens": 700, "completion_tokens": 110, "total_tokens": 810}
    handler = Recorder(_ok(json.dumps(_place("q1", "food", 10.77)), usage))
    provider = _provider(
        handler,
        model="primary",
        daily_token_budget=800,
        max_output_tokens=120,
        budget_clock=lambda: now,
    )
    service = GeminiService(ai_provider=provider)

    assert await service._generate("prompt", PlaceResponse)  # uses 810 tokens > 800
    assert provider.budget.exhausted()

    assert await service._generate("prompt", PlaceResponse) is None
    assert len(handler.requests) == 1
    status = service.get_status()
    assert (status["state"], status["last_error_kind"]) == ("degraded", "daily_budget")

    now = now + timedelta(hours=2)  # 01:00 next day in Asia/Ho_Chi_Minh
    assert not provider.budget.exhausted()
    assert await service._generate("prompt", PlaceResponse)
    assert len(handler.requests) == 2


@pytest.mark.asyncio
async def test_daily_budget_exhausted_skips_both_provider_and_gemini() -> None:
    handler = Recorder(_ok("{}"))
    provider = _provider(handler, model="primary", daily_token_budget=10)
    provider.budget.add(10)
    gemini = _gemini_client(_place("q1", "food", 10.77))
    service = GeminiService(client=gemini, ai_provider=provider)

    assert await service._generate("prompt", PlaceResponse) is None
    assert handler.requests == []
    gemini.models.generate_content.assert_not_called()


@pytest.mark.asyncio
async def test_shared_budget_counts_gemini_backup_calls_and_blocks_when_exhausted() -> None:
    handler = Recorder(httpx.Response(503))
    provider = _provider(handler, model="primary", daily_token_budget=1500, max_output_tokens=100)
    gemini = _gemini_client(_place("q1", "food", 10.77))
    gemini.models.generate_content.return_value = SimpleNamespace(
        text=json.dumps(_place("q1", "food", 10.77)),
        usage_metadata=SimpleNamespace(total_token_count=900),
    )
    service = GeminiService(client=gemini, ai_provider=provider)

    # Failed primary call (~670) + Gemini backup (900) -> >= 1500
    assert await service._generate("prompt", PlaceResponse) is not None
    assert provider.budget.used >= 1500
    assert provider.budget.exhausted()

    # Subsequent call skips both providers
    assert await service._generate("prompt", PlaceResponse) is None
    assert gemini.models.generate_content.call_count == 1


def test_daily_token_budget_reservation_prevents_concurrent_overshoot() -> None:
    from app.services.llm_provider import DailyTokenBudget

    now = datetime(2026, 12, 5, 23, 59, tzinfo=HCMC_TZ)
    budget = DailyTokenBudget(100, clock=lambda: now)
    r1 = budget.reserve(60)
    assert r1 is not None and r1.tokens == 60
    assert budget.reserved == 60
    assert not budget.exhausted()

    # Insufficient remaining budget (40 < 60) must be rejected, not partially granted
    assert budget.reserve(60) is None

    r2 = budget.reserve(40)
    assert r2 is not None and r2.tokens == 40
    assert budget.reserved == 100
    assert budget.exhausted()

    budget.release(r2)
    assert budget.reserved == 60
    budget.settle(r1, 55)
    assert budget.reserved == 0
    assert budget.used == 55

    # Yesterday's reservation settled after midnight must not corrupt today's budget
    r_old = budget.reserve(20)
    assert r_old is not None
    now = now + timedelta(minutes=2)
    budget.settle(r_old, 20)
    assert budget.used == 0
    assert budget.reserved == 0


@pytest.mark.asyncio
async def test_concurrent_requests_near_budget_cap_never_exceed_limit() -> None:
    async def slow_ok(_request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(0.05)
        return _ok(
            json.dumps(_place("q1", "food", 10.77)),
            {"prompt_tokens": 700, "completion_tokens": 50, "total_tokens": 750},
        )

    handler = Recorder(slow_ok, slow_ok)
    provider = _provider(handler, model="primary", daily_token_budget=900, max_output_tokens=100)
    service = GeminiService(ai_provider=provider)

    results = await asyncio.gather(
        service._generate("prompt", PlaceResponse),
        service._generate("prompt", PlaceResponse),
    )
    assert sum(1 for r in results if r is not None) == 1
    assert provider.budget.used <= 900
    assert provider.budget.reserved == 0


@pytest.mark.asyncio
async def test_cancelled_request_releases_reserved_budget() -> None:
    async def hang(_request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(10)
        return _ok("{}")

    handler = Recorder(hang)
    provider = _provider(
        handler,
        model="primary",
        daily_token_budget=1500,
        max_output_tokens=100,
        timeout_seconds=0.05,
    )
    service = GeminiService(ai_provider=provider, timeout_seconds=0.05)

    assert await service._generate("prompt", PlaceResponse) is None
    assert provider.budget.reserved == 0
    # Timeout after sending settles full reserved tokens (est_prompt + max_output_tokens)
    assert provider.budget.used > 100


# --- configuration -----------------------------------------------------------------------


def _settings(**overrides: Any) -> SimpleNamespace:
    base = {
        "AI_PROVIDER": "",
        "AI_BASE_URL": NVIDIA,
        "AI_API_KEY": "",
        "AI_MODEL": "deepseek-ai/deepseek-v4.1-flash",
        "AI_FALLBACK_MODELS": "",
        "AI_ZDR": True,
        "AI_REASONING": "",
        "AI_DAILY_TOKEN_BUDGET": 3_000_000,
        "AI_TIMEOUT_SECONDS": 25.0,
        "PUBLIC_WEB_URL": "",
    }
    base.update(overrides)
    return SimpleNamespace(**base)


@pytest.mark.parametrize(
    "overrides",
    [
        {},  # no key, no AI_PROVIDER -> Gemini only, as before
        {"AI_PROVIDER": "openai_compatible"},  # provider chosen but key missing
        {"AI_PROVIDER": "gemini", "AI_API_KEY": SECRET},
        {"AI_API_KEY": SECRET, "AI_BASE_URL": "http://evil.example/v1"},
        {"AI_API_KEY": SECRET, "AI_MODEL": ""},
    ],
)
def test_build_provider_keeps_gemini_only_mode(overrides: dict[str, Any], caplog) -> None:
    caplog.set_level(logging.DEBUG)
    assert build_ai_provider(_settings(**overrides)) is None
    assert SECRET not in caplog.text


@pytest.mark.asyncio
async def test_build_provider_from_settings() -> None:
    provider = build_ai_provider(
        _settings(
            AI_API_KEY=SECRET,
            AI_FALLBACK_MODELS="b, ,c",
            AI_REASONING='{"enabled": false}',
            AI_DAILY_TOKEN_BUDGET=50,
        )
    )
    assert provider is not None
    try:
        assert provider.models == ("deepseek-ai/deepseek-v4.1-flash", "b", "c")
        assert provider.reasoning == {"enabled": False}
        assert provider.budget.limit == 50
        assert not provider.is_openrouter
    finally:
        await provider.aclose()


def test_service_without_provider_is_unchanged() -> None:
    service = GeminiService(client=Mock())
    assert service.models == ("gem",)
    assert service._ai_provider is None
    assert GeminiService().get_status()["last_error_kind"] == "not_configured"


def test_settings_accept_blank_ai_values(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core.config import Settings

    for name in ("AI_ZDR", "AI_DAILY_TOKEN_BUDGET", "AI_TIMEOUT_SECONDS"):
        monkeypatch.setenv(name, "")
    settings = Settings(_env_file=None)
    assert (settings.AI_ZDR, settings.AI_DAILY_TOKEN_BUDGET, settings.AI_TIMEOUT_SECONDS) == (
        True,
        3_000_000,
        25.0,
    )


def test_gemini_service_module_is_importable_with_provider_symbol() -> None:
    assert gemini_service.OpenAICompatibleProvider is OpenAICompatibleProvider


# --- cost guard (T-128b) -----------------------------------------------------------------

PLACE_JSON = json.dumps(_place("q1", "food", 10.77))


def _paid(cost: Any, content: str = PLACE_JSON) -> httpx.Response:
    return _ok(content, {**USAGE, "cost": cost})


@pytest.mark.asyncio
async def test_paid_call_is_used_then_model_is_skipped_without_a_request(caplog) -> None:
    caplog.set_level(logging.INFO)
    handler = Recorder(_paid(0.45), _paid(0))
    provider = _provider(handler, model="A", fallbacks=("B",))
    service = GeminiService(ai_provider=provider)

    first = await service._generate("prompt", PlaceResponse)
    assert first is not None and first.place_id == "q1"  # the paid answer is still used
    assert service.get_status()["active_model"] == "A"

    assert await service._generate("prompt", PlaceResponse)
    assert [b["model"] for b in handler.bodies] == ["A", "B"]  # no 2nd request to A
    assert service.get_status()["active_model"] == "B"
    assert provider.blocked_kind("A") == "paid_model_blocked"
    assert provider.blocked_kind("B") is None
    errors = [r.getMessage() for r in caplog.records if r.levelno == logging.ERROR]
    assert any("model=A" in m and "cost=0.450000" in m for m in errors)
    assert "cost=0.450000" in caplog.text and "cost=0.000000" in caplog.text
    assert SECRET not in caplog.text and "prompt" not in " ".join(errors)


@pytest.mark.asyncio
@pytest.mark.parametrize("usage", [{**USAGE, "cost": 0}, USAGE, {**USAGE, "cost": "abc"}])
async def test_free_or_unknown_cost_does_not_block(usage: dict[str, Any], caplog) -> None:
    caplog.set_level(logging.INFO)
    handler = Recorder(_ok('{"a": 1}', usage))
    provider = _provider(handler, model="A")

    for _ in range(2):
        assert await provider.generate_json("P", None, {"type": "object"}, "X") == {"a": 1}

    assert len(handler.requests) == 2
    assert provider.blocked_kind("A") is None
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]


@pytest.mark.asyncio
async def test_top_level_cost_is_read_too() -> None:
    handler = Recorder(_ok('{"a": 1}', USAGE, cost=0.2))
    provider = _provider(handler, model="A")
    await provider.generate_json("P", None, {"type": "object"}, "X")
    assert provider.blocked_kind("A") == "paid_model_blocked"


@pytest.mark.asyncio
async def test_cost_block_lifts_after_midnight_hcmc() -> None:
    now = datetime(2026, 12, 5, 22, 3, tzinfo=HCMC_TZ)
    handler = Recorder(_paid(0.4488, '{"a": 1}'), _paid(0, '{"a": 2}'))
    provider = _provider(handler, model="A", budget_clock=lambda: now)

    assert await provider.generate_json("P", None, {"type": "object"}, "X") == {"a": 1}
    with pytest.raises(ModelBlockedError) as raised:
        await provider.generate_json("P", None, {"type": "object"}, "X")
    assert raised.value.kind == "paid_model_blocked"
    assert 7000 < raised.value.retry_after <= 2 * 3600  # until 00:00 Asia/Ho_Chi_Minh
    assert len(handler.requests) == 1

    now = datetime(2026, 12, 6, 0, 1, tzinfo=HCMC_TZ)
    assert await provider.generate_json("P", None, {"type": "object"}, "X") == {"a": 2}
    assert len(handler.requests) == 2
    assert provider.blocked_kind("A") is None


@pytest.mark.asyncio
async def test_cost_below_configured_cap_does_not_block() -> None:
    handler = Recorder(_paid(0.005, '{"a": 1}'))
    provider = _provider(handler, model="A", max_cost_per_call=0.01)

    for _ in range(2):
        await provider.generate_json("P", None, {"type": "object"}, "X")

    assert len(handler.requests) == 2
    assert provider.blocked_kind("A") is None


@pytest.mark.asyncio
async def test_402_skips_every_provider_model_and_uses_gemini(caplog) -> None:
    caplog.set_level(logging.INFO)
    handler = Recorder(httpx.Response(402, json={"error": {"message": "insufficient credit"}}))
    gemini = _gemini_client(_place("q1", "food", 10.77))
    provider = _provider(handler, model="A", fallbacks=("B",))
    service = GeminiService(client=gemini, ai_provider=provider)
    started = time.monotonic()

    assert await service._generate("prompt", PlaceResponse)

    assert [b["model"] for b in handler.bodies] == ["A"]  # B is skipped without a request
    assert gemini.models.generate_content.call_args.kwargs["model"] == "gem"
    assert service.get_status()["active_model"] == "gem"
    assert provider.blocked_kind("A") == provider.blocked_kind("B") == "payment_required"
    for name in ("A", "B"):
        until, _, state = service._circuits[name]
        assert state == "quota" and until - started > 60  # locked until midnight, not 60 s
    assert "insufficient credit" not in caplog.text

    assert await service._generate("prompt", PlaceResponse)
    assert len(handler.requests) == 1


def test_classify_cost_guard_errors() -> None:
    assert GeminiService._classify_error(AIProviderError(402)) == ("quota", "payment_required")
    blocked = ModelBlockedError("A", "paid_model_blocked", retry_after=10)
    assert GeminiService._classify_error(blocked) == ("quota", "paid_model_blocked")


# --- output length cap (T-128b) ----------------------------------------------------------


@pytest.mark.asyncio
async def test_body_sends_configured_max_tokens() -> None:
    handler = Recorder(_ok('{"a": 1}'))
    await _provider(handler).generate_json("P", None, {"type": "object"}, "X")
    await _provider(handler, max_output_tokens=1234).generate_json(
        "P", None, {"type": "object"}, "X"
    )
    await _provider(handler, max_output_tokens=0).generate_json("P", None, {"type": "object"}, "X")
    assert handler.bodies[0]["max_tokens"] == 6000
    assert handler.bodies[1]["max_tokens"] == 1234
    assert "max_tokens" not in handler.bodies[2]


@pytest.mark.asyncio
async def test_finish_reason_length_moves_to_next_model(caplog) -> None:
    caplog.set_level(logging.INFO)
    cut = httpx.Response(
        200,
        json={
            "choices": [{"message": {"content": PLACE_JSON[:20]}, "finish_reason": "length"}],
            "usage": USAGE,
        },
    )
    handler = Recorder(cut, _ok(PLACE_JSON, USAGE))
    service = GeminiService(ai_provider=_provider(handler, model="A", fallbacks=("B",)))

    assert await service._generate("prompt", PlaceResponse)

    assert [b["model"] for b in handler.bodies] == ["A", "B"]
    assert service._circuits["A"][2] == "degraded"
    assert service.get_status()["active_model"] == "B"
    assert "finish_reason=length" in caplog.text


@pytest.mark.asyncio
async def test_build_provider_reads_cost_and_output_caps() -> None:
    provider = build_ai_provider(
        _settings(AI_API_KEY=SECRET, AI_MAX_COST_PER_CALL=0.01, AI_MAX_OUTPUT_TOKENS=4000)
    )
    defaults = build_ai_provider(_settings(AI_API_KEY=SECRET))
    assert provider is not None and defaults is not None
    try:
        assert (provider.max_cost_per_call, provider.max_output_tokens) == (0.01, 4000)
        assert (defaults.max_cost_per_call, defaults.max_output_tokens) == (0.0, 6000)
    finally:
        await provider.aclose()
        await defaults.aclose()


def test_settings_accept_blank_cost_guard_values(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core.config import Settings

    for name in ("AI_MAX_COST_PER_CALL", "AI_MAX_OUTPUT_TOKENS"):
        monkeypatch.setenv(name, "")
    settings = Settings(_env_file=None)
    assert (settings.AI_MAX_COST_PER_CALL, settings.AI_MAX_OUTPUT_TOKENS) == (0.0, 6000)


# --- OpenAI host compatibility & 4xx diagnostics (T-157) ---------------------------------


@pytest.mark.asyncio
async def test_openai_request_uses_max_completion_tokens_and_omits_temperature() -> None:
    handler = Recorder(_ok('{"a": 1}', USAGE))
    provider = _provider(
        handler,
        base_url=OPENAI,
        model="gpt-6-luna",
        max_output_tokens=2048,
    )

    result = await provider.generate_json("PROMPT", "SYS", {"type": "object"}, "Obj")

    assert result == {"a": 1}
    assert provider.is_openai is True
    assert not provider.is_openrouter
    body = handler.bodies[0]
    assert "temperature" not in body
    assert "max_tokens" not in body
    assert body["max_completion_tokens"] == 2048
    assert body["model"] == "gpt-6-luna"


@pytest.mark.asyncio
async def test_openai_budget_clamp_uses_max_completion_tokens() -> None:
    handler = Recorder(_ok('{"a": 1}', USAGE))
    provider = _provider(
        handler,
        base_url=OPENAI,
        model="gpt-6-luna",
        max_output_tokens=2048,
    )
    schema = {"type": "object"}
    body = provider._body("gpt-6-luna", "PROMPT", "SYS", schema, "Obj", "json_schema")
    schema_chars = len(
        json.dumps(body["response_format"], ensure_ascii=False, separators=(",", ":"))
    )
    prompt_chars = sum(len(message["content"]) for message in body["messages"]) + schema_chars
    estimated_prompt = max(1, (prompt_chars + 2) // 3)
    remaining_output = 37
    provider.budget.limit = estimated_prompt + remaining_output
    handler.responses[0] = _ok(
        '{"a": 1}',
        {
            "prompt_tokens": estimated_prompt,
            "completion_tokens": 10,
            "total_tokens": estimated_prompt + 10,
        },
    )

    await provider.generate_json("PROMPT", "SYS", schema, "Obj")

    sent = handler.bodies[0]
    assert sent["max_completion_tokens"] == remaining_output
    assert "max_tokens" not in sent
    assert provider.budget.reserved == 0
    assert provider.budget.used <= provider.budget.limit


@pytest.mark.asyncio
async def test_openai_request_with_zero_max_output_tokens_omits_token_caps() -> None:
    handler = Recorder(_ok('{"a": 1}', USAGE))
    provider = _provider(
        handler,
        base_url=OPENAI,
        model="gpt-6-luna",
        max_output_tokens=0,
    )

    await provider.generate_json("PROMPT", None, {"type": "object"}, "Obj")

    body = handler.bodies[0]
    assert "temperature" not in body
    assert "max_tokens" not in body
    assert "max_completion_tokens" not in body


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "base_url",
    [OPENROUTER, NVIDIA, "https://api.oneaiapikey.com/v1"],
    ids=["openrouter", "nvidia", "oneaiapikey"],
)
async def test_non_openai_hosts_keep_temperature_and_max_tokens(base_url: str) -> None:
    handler = Recorder(_ok('{"a": 1}', USAGE))
    provider = _provider(handler, base_url=base_url, max_output_tokens=3000)

    await provider.generate_json("PROMPT", None, {"type": "object"}, "Obj")

    assert provider.is_openai is False
    body = handler.bodies[0]
    assert body["temperature"] == 0.4
    assert body["max_tokens"] == 3000
    assert "max_completion_tokens" not in body


@pytest.mark.asyncio
async def test_build_provider_preserves_zero_max_output_tokens() -> None:
    zero = build_ai_provider(_settings(AI_API_KEY=SECRET, AI_MAX_OUTPUT_TOKENS=0))
    blank = build_ai_provider(_settings(AI_API_KEY=SECRET, AI_MAX_OUTPUT_TOKENS=""))
    missing = build_ai_provider(_settings(AI_API_KEY=SECRET))
    assert zero is not None and blank is not None and missing is not None
    try:
        assert zero.max_output_tokens == 0
        assert blank.max_output_tokens == 6000
        assert missing.max_output_tokens == 6000
    finally:
        await zero.aclose()
        await blank.aclose()
        await missing.aclose()


@pytest.mark.asyncio
async def test_4xx_logs_truncated_error_code_and_param_without_leaking_body(caplog) -> None:
    caplog.set_level(logging.WARNING)
    long_code = "unsupported_" + "x" * 100
    response = httpx.Response(
        400,
        json={
            "error": {
                "message": f"secret-echo-{SECRET}-prompt-leak",
                "type": "invalid_request_error",
                "code": long_code,
                "param": "max_tokens",
            }
        },
    )
    handler = Recorder(response)
    provider = _provider(handler, base_url=OPENAI, model="gpt-6-luna")

    with pytest.raises(AIProviderError) as raised:
        await provider.generate_json("PROMPT", None, {"type": "object"}, "Obj")

    assert raised.value.status_code == 400
    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert any(
        f"error.code={long_code[:64]}" in msg and "error.param=max_tokens" in msg
        for msg in warnings
    )
    assert long_code not in caplog.text
    assert "secret-echo" not in caplog.text
    assert SECRET not in caplog.text
    assert "PROMPT" not in caplog.text


@pytest.mark.parametrize("users", [12, 25, 40])
@pytest.mark.parametrize("legacy", [True, False], ids=["old_limits", "defaults"])
@pytest.mark.usefixtures("fake_ai_uses_place_ids")
async def test_concurrent_itineraries_with_virtual_provider_latency(monkeypatch, users, legacy):
    # Advance timers only after ready coroutines (HTTP, validation and semaphore
    # handoffs) have run. The real service deadline remains 39.5 seconds.
    now = time.monotonic()
    monkeypatch.setattr(time, "monotonic", lambda: now)

    active = peak = 0

    async def slow_response(request):
        nonlocal active, peak
        active += 1
        peak = max(active, peak)
        try:
            await asyncio.sleep(6.5)
            return _ok(json.dumps(_plan()), USAGE)
        finally:
            active -= 1

    limits = {"max_concurrent_requests": 2, "requests_per_minute": 15} if legacy else {}
    provider = _provider(Recorder(slow_response))
    service = GeminiService(ai_provider=provider, **limits)
    try:
        batch = asyncio.gather(
            *(service.generate_itinerary(_generation_request(), PLACES) for _ in range(users))
        )
        for _ in range(81):
            for _ in range(3):
                # Schedules are planned in a worker thread (T-275): let it empty its queue
                # before the virtual clock moves, however slow this machine is.
                await asyncio.get_running_loop().run_in_executor(_planner, int)
                for _ in range(24):
                    await asyncio.sleep(0)
            if batch.done():
                break
            now += 0.5
        assert batch.done()
        replies = await batch
        assert peak == (2 if legacy else 10)
        assert sum(reply.source == "gemini" for reply in replies) == (
            min(users, 12) if legacy else users
        )
    finally:
        await provider.aclose()


async def test_short_429_at_deadline_keeps_model_available(caplog):
    limited = httpx.Response(
        429,
        headers={
            "retry-after": "2",
            "x-ratelimit-limit-requests": "5000",
            "x-ratelimit-remaining-requests": "0",
            "x-ratelimit-limit-tokens": "2000000",
            "x-ratelimit-remaining-tokens": "invalid-private-value",
            "unexpected": "private-header",
        },
    )
    caplog.set_level(logging.INFO)
    handler = Recorder(limited, _ok(json.dumps(_place("p", "food", 10.77))))
    provider = _provider(handler)
    service = GeminiService(ai_provider=provider, max_total_seconds=1)
    try:
        assert await service._generate("private-prompt", PlaceResponse) is None
        assert service.get_status()["state"] == "ok"
        assert await service._generate("next-user", PlaceResponse) is not None
        assert len(handler.requests) == 2
        for name in ("limit-requests", "remaining-requests", "limit-tokens"):
            assert "x-ratelimit-" + name in caplog.text
        assert not any(
            value in caplog.text
            for value in (
                "private-header",
                "private-prompt",
                "invalid-private-value",
                SECRET,
            )
        )
    finally:
        await provider.aclose()


@pytest.mark.parametrize("name", ["AI_MAX_CONCURRENT_REQUESTS", "AI_REQUESTS_PER_MINUTE"])
def test_capacity_settings_require_positive_integers(monkeypatch, name):
    from pydantic import ValidationError

    from app.core.config import Settings

    monkeypatch.setenv(name, "17")
    assert getattr(Settings(_env_file=None), name) == 17
    for invalid in ["0", "-1", "abc", "1.5"]:
        monkeypatch.setenv(name, invalid)
        with pytest.raises(ValidationError):
            Settings(_env_file=None)


async def test_cost_lock_applies_to_request_already_in_backoff(monkeypatch):
    handler = Recorder(
        httpx.Response(429, headers={"retry-after": "1"}), _ok('{"ok": 1}', {"cost": 1})
    )
    provider = _provider(handler, model="primary")

    async def other_request_during_backoff(seconds):
        assert seconds == 1
        assert await provider.generate_json("other", None, {}, "A") == {"ok": 1}

    monkeypatch.setattr(asyncio, "sleep", other_request_during_backoff)
    try:
        with pytest.raises(ModelBlockedError) as rejected:
            await provider.generate_json("first", None, {}, "A")
        assert rejected.value.kind == "paid_model_blocked"
        assert len(handler.requests) == 2
    finally:
        await provider.aclose()

"""Comprehensive tests for subscription plans, entitlements, atomic quotas, and mock billing."""

from __future__ import annotations

import asyncio
import importlib
import json
from collections.abc import AsyncIterator
from datetime import timedelta, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import settings
from app.core.plans import load_plans_config
from app.db.models import Base, Notification, Payment, Subscription, UsageCounter
from app.schemas.ai import (
    ConceptResponse,
    ItineraryItemResponse,
    PlaceResponse,
    SmartSwapOption,
    SmartSwapResponse,
    TripGenerationResponse,
)
from app.services.gemini_service import GeminiServiceError
from app.utils.time import utc_now

_VN_TZ = timezone(timedelta(hours=7))


def _sample_place(
    place_id: str,
    district: str = "Quận 1",
    category: str = "food",
) -> dict[str, Any]:
    return {
        "place_id": place_id,
        "place_name": f"Place {place_id}",
        "category": category,
        "description": f"Verified stop in {district}.",
        "address": f"100 Street, {district}",
        "district": district,
        "latitude": 10.776,
        "longitude": 106.700,
        "estimated_cost": 50_000,
        "photo_url": "",
        "editorial_score": 4.6,
        "is_indoor": True,
        "opening_hours": ["08:00 - 22:00"],
        "suggested_duration": 60,
    }


def _concept_payload(days: int = 2, **overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "start_location": "Quận 1, TP. Hồ Chí Minh",
        "budget": 3_000_000,
        "days": days,
        "districts": ["Quận 1"],
        "places_per_day": 3,
        "companion": "friends",
        "member_count": 2,
        "transport_mode": "grab_bike",
        "preferences": ["food", "culture"],
        "pace": "moderate",
        "special_notes": "",
    }
    payload.update(overrides)
    return payload


def _generation_payload(days: int = 2, **overrides: Any) -> dict[str, Any]:
    concept = {
        "summary": "Saigon concept",
        "highlights": ["Place p1"],
        "recommended_districts": ["Quận 1"],
        "route_overview": "Quận 1",
        "confirmation_question": "OK?",
    }
    return {**_concept_payload(days=days, **overrides), "approved_concept": concept}


def _swap_payload(trip_id: str | None = "trip-1") -> dict[str, Any]:
    current_item = {
        **_sample_place("cur-1", "Quận 1", "culture"),
        "day_number": 1,
        "order_index": 1,
        "time_slot": "09:00 - 10:30",
        "start_time": "09:00",
        "end_time": "10:30",
    }
    body: dict[str, Any] = {"current_item": current_item, "reason": "Đổi quán khác"}
    if trip_id is not None:
        body["trip_id"] = trip_id
    return body


async def _register_user(client: AsyncClient) -> tuple[dict[str, Any], dict[str, str]]:
    username = f"bill_{uuid4().hex[:10]}"
    resp = await client.post(
        "/api/v1/auth/register",
        json={"username": username, "password": "SaigonTrip!2026"},
    )
    assert resp.status_code == 201, resp.text
    data = resp.json()
    return data["user"], {"Authorization": f"Bearer {data['token']}"}


async def _upgrade_user_via_mock(
    client: AsyncClient,
    headers: dict[str, str],
    *,
    plan_code: str = "plus",
    billing: str = "monthly",
) -> dict[str, Any]:
    checkout = await client.post(
        "/api/v1/billing/checkout",
        json={"plan_code": plan_code, "billing": billing},
        headers={**headers, "Idempotency-Key": f"idem-{uuid4().hex}"},
    )
    assert checkout.status_code == 201, checkout.text
    payment_id = checkout.json()["payment_id"]
    completed = await client.post(
        f"/api/v1/billing/mock/{payment_id}/complete",
        json={"result": "success"},
        headers=headers,
    )
    assert completed.status_code == 200, completed.text
    return completed.json()


class _FakeGeminiService:
    def __init__(
        self,
        *,
        generate_source: str = "gemini",
        generate_error: Exception | None = None,
        swap_error: Exception | None = None,
        generate_delay: float = 0.0,
    ) -> None:
        self.generate_source = generate_source
        self.generate_error = generate_error
        self.swap_error = swap_error
        self.generate_delay = generate_delay
        self.generate_calls = 0

    async def suggest_concept(
        self, payload: Any, places: list[PlaceResponse], **_: Any
    ) -> ConceptResponse:
        return ConceptResponse.model_validate(
            {
                "source": "gemini",
                "summary": "Concept summary",
                "highlights": [places[0].place_name],
                "recommended_districts": ["Quận 1"],
                "route_overview": "Quận 1",
                "confirmation_question": "Bạn có muốn tiếp tục?",
            }
        )

    async def generate_itinerary(
        self, payload: Any, places: list[PlaceResponse], **_: Any
    ) -> TripGenerationResponse:
        self.generate_calls += 1
        if self.generate_delay > 0:
            await asyncio.sleep(self.generate_delay)
        if self.generate_error is not None:
            raise self.generate_error
        item = ItineraryItemResponse(
            **places[0].model_dump(),
            day_number=1,
            order_index=1,
            time_slot="09:00 - 10:30",
            start_time="09:00",
            end_time="10:30",
        )
        return TripGenerationResponse(
            itinerary_items=[item],
            source=self.generate_source,  # type: ignore[arg-type]
        )

    async def suggest_swaps(self, payload: Any, places: list[PlaceResponse]) -> SmartSwapResponse:
        if self.swap_error is not None:
            raise self.swap_error
        options = [
            SmartSwapOption(**places[0].model_dump(), replacement_reason="Lựa chọn 1"),
            SmartSwapOption(**places[1].model_dump(), replacement_reason="Lựa chọn 2"),
        ]
        return SmartSwapResponse(alternatives=options, source="gemini")


@pytest_asyncio.fixture
async def billing_ai_setup(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[tuple[AsyncClient, _FakeGeminiService]]:
    from app.api.v1.endpoints import ai as ai_endpoint

    application = importlib.import_module("main").app
    previous_service = getattr(application.state, "gemini_service", None)
    fake_service = _FakeGeminiService()
    application.state.gemini_service = fake_service

    sample_catalog = [
        PlaceResponse.model_validate(_sample_place("p1", "Quận 1", "food")),
        PlaceResponse.model_validate(_sample_place("p2", "Quận 1", "cafe")),
        PlaceResponse.model_validate(_sample_place("p3", "Quận 1", "sightseeing")),
    ]

    async def _fake_load_catalog(*args: Any, **kwargs: Any) -> list[PlaceResponse]:
        return sample_catalog

    monkeypatch.setattr(ai_endpoint, "_load_catalog", _fake_load_catalog)
    try:
        yield client, fake_service
    finally:
        application.state.gemini_service = previous_service


# ---------------------------------------------------------------------------
# 1. plans.json Pydantic validation
# ---------------------------------------------------------------------------
def test_default_plans_json_is_valid_and_contains_two_tiers() -> None:
    cfg = load_plans_config(reload=True)
    codes = [plan.code for plan in cfg.plans]
    assert codes == ["free", "plus"]
    assert cfg.get("plus").prices["monthly"].duration_days == 30
    assert cfg.get("plus").prices["monthly"].amount_vnd == 99000
    assert cfg.get("plus").prices["yearly"].amount_vnd == 799000
    assert cfg.get("plus").prices["yearly"].duration_days == 365
    assert cfg.get("free").limits.ai_trips_per_month == 30
    assert cfg.get("free").limits.max_days == 14
    assert cfg.get("free").limits.swaps_per_trip is None
    assert cfg.get("free").limits.saved_trips is None


def test_plans_loader_raises_clear_errors_for_invalid_configs(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError, match="Plans configuration file not found"):
        load_plans_config(tmp_path / "missing.json")

    bad_json = tmp_path / "bad.json"
    bad_json.write_text("{not valid json", encoding="utf-8")
    with pytest.raises(ValueError, match="Invalid JSON"):
        load_plans_config(bad_json)

    valid_raw = json.loads(
        (Path(__file__).resolve().parents[1] / "core/data/plans.json").read_text(encoding="utf-8")
    )

    missing_plus = tmp_path / "missing_plus.json"
    missing_plus.write_text(
        json.dumps({"plans": [p for p in valid_raw["plans"] if p["code"] != "plus"]}),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="Missing required plan"):
        load_plans_config(missing_plus)

    negative_price = json.loads(json.dumps(valid_raw))
    negative_price["plans"][1]["prices"]["monthly"]["amount_vnd"] = -1000
    neg_file = tmp_path / "negative_price.json"
    neg_file.write_text(json.dumps(negative_price), encoding="utf-8")
    with pytest.raises(ValueError, match="Invalid plans configuration"):
        load_plans_config(neg_file)


# ---------------------------------------------------------------------------
# 2. Public plans & /billing/me for guest and authenticated user
# ---------------------------------------------------------------------------
@pytest.mark.integration
async def test_billing_plans_and_me_for_guest_and_user(client: AsyncClient) -> None:
    plans_resp = await client.get("/api/v1/billing/plans")
    assert plans_resp.status_code == 200, plans_resp.text
    plans_body = plans_resp.json()
    assert plans_body["payment_provider"] == "mock"
    assert plans_body["is_mock"] is True
    assert [p["code"] for p in plans_body["plans"]] == ["free", "plus"]

    guest_me = await client.get("/api/v1/billing/me", headers={"x-session-id": str(uuid4())})
    assert guest_me.status_code == 200, guest_me.text
    assert guest_me.json()["plan"] == "free"
    assert guest_me.json()["subscription"] is None
    assert guest_me.json()["limits"]["max_days"] == 14
    assert guest_me.json()["usage"]["ai_trips_per_month"] == 0
    assert guest_me.json()["usage"]["saved_trips"] == 0
    assert guest_me.json()["checkout_enabled"] is True

    _, headers = await _register_user(client)
    user_me = await client.get("/api/v1/billing/me", headers=headers)
    assert user_me.status_code == 200, user_me.text
    assert user_me.json()["plan"] == "free"
    assert user_me.json()["checkout_enabled"] is True


@pytest.mark.integration
async def test_expired_subscription_automatically_reverts_to_free(
    client: AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    _, session_factory = test_database
    user, headers = await _register_user(client)

    expired_at = utc_now() - timedelta(hours=1)
    async with session_factory() as session:
        sub = Subscription(
            user_id=user["id"],
            plan_code="plus",
            status="active",
            started_at=expired_at - timedelta(days=30),
            expires_at=expired_at,
        )
        session.add(sub)
        await session.commit()
        sub_id = sub.id

    me = await client.get("/api/v1/billing/me", headers=headers)
    assert me.status_code == 200, me.text
    assert me.json()["plan"] == "free"
    assert me.json()["subscription"] is None

    async with session_factory() as session:
        refreshed = await session.get(Subscription, sub_id)
        assert refreshed is not None
        assert refreshed.status == "expired"


# ---------------------------------------------------------------------------
# 3. AI limits: max_days, ai_trips_per_month, fallback/error refund, swaps
# ---------------------------------------------------------------------------
@pytest.mark.integration
async def test_ai_concept_enforces_max_days_and_only_generate_counts(
    billing_ai_setup: tuple[AsyncClient, _FakeGeminiService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = billing_ai_setup
    guest_headers = {"x-session-id": str(uuid4())}

    for _ in range(3):
        ok = await client.post(
            "/api/v1/ai/concept", json=_concept_payload(days=2), headers=guest_headers
        )
        assert ok.status_code == 200, ok.text

    # Free plan allows up to 14 days; 15 days is rejected by schema validation.
    ok_14 = await client.post(
        "/api/v1/ai/concept", json=_concept_payload(days=14), headers=guest_headers
    )
    assert ok_14.status_code == 200, ok_14.text

    blocked_15 = await client.post(
        "/api/v1/ai/concept", json=_concept_payload(days=15), headers=guest_headers
    )
    assert blocked_15.status_code == 422

    # When a plan configures a lower max_days, enforce_max_days returns 402 PLAN_LIMIT_REACHED.
    monkeypatch.setattr(load_plans_config().get("free").limits, "max_days", 7)
    blocked_plus = await client.post(
        "/api/v1/ai/concept", json=_concept_payload(days=8), headers=guest_headers
    )
    assert blocked_plus.status_code == 402
    assert blocked_plus.json() == {
        "code": "PLAN_LIMIT_REACHED",
        "metric": "max_days",
        "limit": 7,
        "used": 8,
        "plan": "free",
        "upgrade_to": "plus",
    }

    blocked_pro = await client.post(
        "/api/v1/ai/concept", json=_concept_payload(days=10), headers=guest_headers
    )
    assert blocked_pro.status_code == 402
    assert blocked_pro.json()["upgrade_to"] == "plus"
    monkeypatch.setattr(load_plans_config().get("free").limits, "max_days", 14)

    generated = await client.post(
        "/api/v1/ai/generate", json=_generation_payload(days=14), headers=guest_headers
    )
    assert generated.status_code == 200
    usage = (await client.get("/api/v1/billing/me", headers=guest_headers)).json()["usage"]
    assert usage["ai_trips_per_month"] == usage["ai_trips_per_month_ip"] == 1


@pytest.mark.integration
async def test_ai_generate_enforces_quota_and_refunds_on_error_or_fallback(
    billing_ai_setup: tuple[AsyncClient, _FakeGeminiService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, fake_ai = billing_ai_setup
    _, headers = await _register_user(client)

    # 15 days is rejected before quota; lower configured max_days returns 402 before quota.
    too_long_schema = await client.post(
        "/api/v1/ai/generate", json=_generation_payload(days=15), headers=headers
    )
    assert too_long_schema.status_code == 422

    monkeypatch.setattr(load_plans_config().get("free").limits, "max_days", 7)
    too_long = await client.post(
        "/api/v1/ai/generate", json=_generation_payload(days=8), headers=headers
    )
    assert too_long.status_code == 402
    assert too_long.json()["metric"] == "max_days"
    assert too_long.json()["upgrade_to"] == "plus"
    monkeypatch.setattr(load_plans_config().get("free").limits, "max_days", 14)

    # Gemini error refunds slot
    fake_ai.generate_error = GeminiServiceError("upstream error")
    err_resp = await client.post(
        "/api/v1/ai/generate", json=_generation_payload(days=2), headers=headers
    )
    assert err_resp.status_code == 503
    fake_ai.generate_error = None

    # Fallback response refunds slot
    fake_ai.generate_source = "fallback"
    fb_resp = await client.post(
        "/api/v1/ai/generate", json=_generation_payload(days=2), headers=headers
    )
    assert fb_resp.status_code == 200, fb_resp.text
    assert fb_resp.json()["source"] == "fallback"

    me_before = await client.get("/api/v1/billing/me", headers=headers)
    assert me_before.json()["usage"]["ai_trips_per_month"] == 0

    # Real gemini generations consume quota (Free limit = 30)
    fake_ai.generate_source = "gemini"
    for _ in range(30):
        response = await client.post(
            "/api/v1/ai/generate", json=_generation_payload(), headers=headers
        )
        assert response.status_code == 200
    r3 = await client.post("/api/v1/ai/generate", json=_generation_payload(), headers=headers)
    assert r3.status_code == 402
    assert r3.json() == {
        "code": "PLAN_LIMIT_REACHED",
        "metric": "ai_trips_per_month",
        "limit": 30,
        "used": 30,
        "scope": "user",
        "plan": "free",
        "upgrade_to": "plus",
    }

    # Upgrading to Plus supports 14 days and 100 trips/month
    await _upgrade_user_via_mock(client, headers, plan_code="plus", billing="monthly")
    r_plus = await client.post(
        "/api/v1/ai/generate", json=_generation_payload(days=7), headers=headers
    )
    assert r_plus.status_code == 200, r_plus.text

    guest_me = (await client.get("/api/v1/billing/me")).json()
    assert guest_me["usage"]["ai_trips_per_month_ip"] == 0


@pytest.mark.integration
async def test_unlimited_ai_swaps_on_free_and_plus(
    billing_ai_setup: tuple[AsyncClient, _FakeGeminiService],
) -> None:
    client, fake_ai = billing_ai_setup
    guest_headers = {"x-session-id": str(uuid4())}

    # Error does not consume swap
    fake_ai.swap_error = GeminiServiceError("swap failed")
    err = await client.post(
        "/api/v1/ai/swap", json=_swap_payload("trip-alpha"), headers=guest_headers
    )
    assert err.status_code == 503
    fake_ai.swap_error = None

    # Free allows unlimited swaps
    for _ in range(3):
        ok = await client.post(
            "/api/v1/ai/swap", json=_swap_payload("trip-alpha"), headers=guest_headers
        )
        assert ok.status_code == 200, ok.text

    blocked = await client.post(
        "/api/v1/ai/swap", json=_swap_payload("trip-alpha"), headers=guest_headers
    )
    assert blocked.status_code == 200

    # Swaps on another trip are also available
    other_trip = await client.post(
        "/api/v1/ai/swap", json=_swap_payload("trip-beta"), headers=guest_headers
    )
    assert other_trip.status_code == 200, other_trip.text

    # Plus user has unlimited swaps
    _, user_headers = await _register_user(client)
    await _upgrade_user_via_mock(client, user_headers, plan_code="plus", billing="monthly")
    for _ in range(5):
        ok_plus = await client.post(
            "/api/v1/ai/swap", json=_swap_payload("trip-plus"), headers=user_headers
        )
        assert ok_plus.status_code == 200, ok_plus.text


# ---------------------------------------------------------------------------
# 4. saved_trips limit on create, clone, and shared clone
# ---------------------------------------------------------------------------
@pytest.mark.integration
async def test_unlimited_saved_trips_on_create_clone_and_shared_clone(
    client: AsyncClient,
    trip_payload: dict[str, Any],
) -> None:
    # A guest can save more than two trips
    guest_headers = {"x-session-id": str(uuid4())}
    t1 = await client.post("/api/v1/trips/", json=trip_payload, headers=guest_headers)
    t2 = await client.post(
        "/api/v1/trips/", json={**trip_payload, "title": "Trip 2"}, headers=guest_headers
    )
    t3 = await client.post(
        "/api/v1/trips/", json={**trip_payload, "title": "Trip 3"}, headers=guest_headers
    )
    assert t1.status_code == 201
    assert t2.status_code == 201
    assert t3.status_code == 201

    _, user_a_headers = await _register_user(client)
    _, user_b_headers = await _register_user(client)

    ua1 = await client.post("/api/v1/trips/", json=trip_payload, headers=user_a_headers)
    ua2 = await client.post(
        "/api/v1/trips/", json={**trip_payload, "title": "User A Trip 2"}, headers=user_a_headers
    )
    assert ua1.status_code == 201 and ua2.status_code == 201

    free_clone = await client.post(
        f"/api/v1/trips/{ua1.json()['id']}/clone", headers=user_a_headers
    )
    assert free_clone.status_code == 200

    # User A can also clone a shared trip on Free
    ub1 = await client.post("/api/v1/trips/", json=trip_payload, headers=user_b_headers)
    assert ub1.status_code == 201
    share = await client.post(f"/api/v1/trips/{ub1.json()['id']}/share", headers=user_b_headers)
    token = share.json()["token"]

    free_shared_clone = await client.post(
        f"/api/v1/trips/shared/{token}/clone", headers=user_a_headers
    )
    assert free_shared_clone.status_code == 200

    # Upgrade User A to Plus → unlimited saved trips
    await _upgrade_user_via_mock(client, user_a_headers, plan_code="plus", billing="monthly")
    shared_clone_ok = await client.post(
        f"/api/v1/trips/shared/{token}/clone", headers=user_a_headers
    )
    assert shared_clone_ok.status_code == 200, shared_clone_ok.text


# ---------------------------------------------------------------------------
# 5. Checkout pricing integrity, idempotency, ownership, mock toggle, notifications
# ---------------------------------------------------------------------------
@pytest.mark.integration
async def test_checkout_server_pricing_validation_and_idempotency(
    client: AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    _, session_factory = test_database

    # Requires auth
    unauth = await client.post(
        "/api/v1/billing/checkout",
        json={"plan_code": "plus", "billing": "monthly"},
        headers={"Idempotency-Key": "k-unauth"},
    )
    assert unauth.status_code == 401

    _, user_a_headers = await _register_user(client)
    _, user_b_headers = await _register_user(client)

    # Missing Idempotency-Key
    no_key = await client.post(
        "/api/v1/billing/checkout",
        json={"plan_code": "plus", "billing": "monthly"},
        headers=user_a_headers,
    )
    assert no_key.status_code == 400

    # Reject free plan & mismatched billing cycle
    free_checkout = await client.post(
        "/api/v1/billing/checkout",
        json={"plan_code": "free", "billing": "monthly"},
        headers={**user_a_headers, "Idempotency-Key": "k-free"},
    )
    assert free_checkout.status_code == 400

    bad_cycle = await client.post(
        "/api/v1/billing/checkout",
        json={"plan_code": "plus", "billing": "trip_pass"},
        headers={**user_a_headers, "Idempotency-Key": "k-cycle"},
    )
    assert bad_cycle.status_code == 422

    # Client-supplied amount_vnd is ignored; server uses plans.json (99000)
    idem_key = f"idem-{uuid4().hex}"
    c1 = await client.post(
        "/api/v1/billing/checkout",
        json={"plan_code": "plus", "billing": "monthly", "amount_vnd": 1},
        headers={**user_a_headers, "Idempotency-Key": idem_key},
    )
    assert c1.status_code == 201, c1.text
    b1 = c1.json()
    assert b1["amount_vnd"] == 99000
    assert b1["status"] == "pending"
    assert b1["checkout_url"] == f"/billing/checkout/{b1['payment_id']}"

    # Idempotent replay by same user returns exact same payment without duplicate DB row
    c2 = await client.post(
        "/api/v1/billing/checkout",
        json={"plan_code": "plus", "billing": "monthly"},
        headers={**user_a_headers, "Idempotency-Key": idem_key},
    )
    assert c2.status_code == 201, c2.text
    assert c2.json()["payment_id"] == b1["payment_id"]

    async with session_factory() as session:
        count = await session.scalar(select(func.count()).select_from(Payment))
        assert count == 1

    # Different user reusing the same Idempotency-Key gets 409
    conflict = await client.post(
        "/api/v1/billing/checkout",
        json={"plan_code": "plus", "billing": "monthly"},
        headers={**user_b_headers, "Idempotency-Key": idem_key},
    )
    assert conflict.status_code == 409


@pytest.mark.integration
async def test_subscription_renewal_and_legacy_plan_compatibility(
    client: AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    _, session_factory = test_database
    user, headers = await _register_user(client)

    first = await _upgrade_user_via_mock(client, headers, plan_code="plus", billing="monthly")
    first_sub_id = first["subscription"]["id"]
    first_expires = first["subscription"]["expires_at"]

    # Renewing the same plan extends expires_at on the active subscription
    renewed = await _upgrade_user_via_mock(client, headers, plan_code="plus", billing="monthly")
    assert renewed["subscription"]["id"] == first_sub_id
    assert renewed["subscription"]["expires_at"] > first_expires

    async with session_factory() as session:
        old_sub = await session.get(Subscription, first_sub_id)
        old_sub.plan_code = "pro"
        old_payment = await session.get(Payment, old_sub.payment_id)
        old_payment.plan_code = "pro"
        await session.commit()
    legacy = (await client.get("/api/v1/billing/me", headers=headers)).json()
    assert legacy["subscription"]["plan_code"] == "plus"
    detail = await client.get(f"/api/v1/billing/payments/{old_payment.id}", headers=headers)
    assert detail.json()["plan_code"] == "plus"
    async with session_factory() as session:
        old_sub = await session.get(Subscription, first_sub_id)
        old_sub.plan_code = "plus"
        old_payment = await session.get(Payment, old_sub.payment_id)
        old_payment.plan_code = "plus"
        old_payment.billing = "trip_pass"
        await session.commit()

    me = await client.get("/api/v1/billing/me", headers=headers)
    assert me.json()["plan"] == "plus"
    assert me.json()["subscription"]["expires_at"] == renewed["subscription"]["expires_at"]
    assert me.json()["limits"]["max_days"] == 14


@pytest.mark.integration
async def test_ai_swap_without_trip_id_falls_back_to_monthly_period(
    billing_ai_setup: tuple[AsyncClient, _FakeGeminiService],
) -> None:
    client, _ = billing_ai_setup
    guest_headers = {"x-session-id": str(uuid4())}

    for _ in range(3):
        resp = await client.post("/api/v1/ai/swap", json=_swap_payload(None), headers=guest_headers)
        assert resp.status_code == 200, resp.text

    blocked = await client.post("/api/v1/ai/swap", json=_swap_payload(None), headers=guest_headers)
    assert blocked.status_code == 200


@pytest.mark.integration
async def test_mock_complete_idempotency_ownership_notification_and_disable(
    client: AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, session_factory = test_database
    user_a, user_a_headers = await _register_user(client)
    _, user_b_headers = await _register_user(client)

    checkout = await client.post(
        "/api/v1/billing/checkout",
        json={"plan_code": "plus", "billing": "monthly"},
        headers={**user_a_headers, "Idempotency-Key": f"idem-{uuid4().hex}"},
    )
    assert checkout.status_code == 201
    payment_id = checkout.json()["payment_id"]

    # Owner can view payment detail; another user cannot view or complete
    own_detail = await client.get(f"/api/v1/billing/payments/{payment_id}", headers=user_a_headers)
    assert own_detail.status_code == 200
    assert own_detail.json()["amount_vnd"] == 99000
    assert own_detail.json()["duration_days"] == 30

    other_view = await client.get(f"/api/v1/billing/payments/{payment_id}", headers=user_b_headers)
    assert other_view.status_code == 404

    other_complete = await client.post(
        f"/api/v1/billing/mock/{payment_id}/complete",
        json={"result": "success"},
        headers=user_b_headers,
    )
    assert other_complete.status_code == 403

    # Complete twice → idempotent (single subscription, unchanged expires_at, single notification)
    first = await client.post(
        f"/api/v1/billing/mock/{payment_id}/complete",
        json={"result": "success"},
        headers=user_a_headers,
    )
    assert first.status_code == 200, first.text
    first_sub = first.json()["subscription"]
    assert first.json()["plan"] == "plus"
    assert first.json()["payment"]["status"] == "paid"

    second = await client.post(
        f"/api/v1/billing/mock/{payment_id}/complete",
        json={"result": "success"},
        headers=user_a_headers,
    )
    assert second.status_code == 200, second.text
    assert second.json()["subscription"]["id"] == first_sub["id"]
    assert second.json()["subscription"]["expires_at"] == first_sub["expires_at"]

    # Cannot fail an already-paid payment
    fail_after_paid = await client.post(
        f"/api/v1/billing/mock/{payment_id}/complete",
        json={"result": "fail"},
        headers=user_a_headers,
    )
    assert fail_after_paid.status_code == 409

    # Verify DB: 1 subscription, 1 notification with Vietnamese dd/mm title
    async with session_factory() as session:
        sub_query = select(Subscription).where(Subscription.user_id == user_a["id"])
        subs = list((await session.execute(sub_query)).scalars().all())
        assert len(subs) == 1
        expires_vn = subs[0].expires_at.replace(tzinfo=timezone.utc).astimezone(_VN_TZ)
        expected_title = f"Đã kích hoạt gói Chất lượng cao tới {expires_vn.strftime('%d/%m')}"

        notifs = list(
            (
                await session.execute(
                    select(Notification).where(
                        Notification.user_id == user_a["id"],
                        Notification.type == "billing_activated",
                    )
                )
            )
            .scalars()
            .all()
        )
        assert len(notifs) == 1
        assert notifs[0].title == expected_title
        assert notifs[0].link == "/settings"
        assert notifs[0].dedupe_key == f"billing_paid:{payment_id}"

    # Payment history returns owner's payments
    history = await client.get("/api/v1/billing/payments", headers=user_a_headers)
    assert history.status_code == 200
    assert history.json()["total"] == 1
    assert history.json()["payments"][0]["id"] == payment_id

    # Mock fail on a fresh pending payment marks failed without downgrading existing Plus plan
    pending_checkout = await client.post(
        "/api/v1/billing/checkout",
        json={"plan_code": "plus", "billing": "monthly"},
        headers={**user_a_headers, "Idempotency-Key": f"idem-{uuid4().hex}"},
    )
    assert pending_checkout.status_code == 201
    pending_id = pending_checkout.json()["payment_id"]
    failed_resp = await client.post(
        f"/api/v1/billing/mock/{pending_id}/complete",
        json={"result": "fail"},
        headers=user_a_headers,
    )
    assert failed_resp.status_code == 200
    assert failed_resp.json()["payment"]["status"] == "failed"
    assert failed_resp.json()["plan"] == "plus"

    # Mock endpoint disabled when PAYMENT_PROVIDER != "mock"
    monkeypatch.setattr(settings, "PAYMENT_PROVIDER", "payos")
    disabled = await client.post(
        f"/api/v1/billing/mock/{payment_id}/complete",
        json={"result": "success"},
        headers=user_a_headers,
    )
    assert disabled.status_code == 403
    assert disabled.json()["detail"] == "MOCK_PAYMENT_DISABLED"


@pytest.mark.integration
async def test_webhook_returns_501_for_unimplemented_providers(client: AsyncClient) -> None:
    for provider in ("payos", "vnpay", "stripe", "mock"):
        resp = await client.post(f"/api/v1/billing/webhook/{provider}", json={"event": "paid"})
        assert resp.status_code == 501, f"Expected 501 for {provider}, got {resp.status_code}"


# ---------------------------------------------------------------------------
# 6. Atomic concurrency test: 2 parallel /ai/generate requests with 1 credit left
# ---------------------------------------------------------------------------
@pytest.mark.integration
async def test_concurrent_ai_generate_does_not_exceed_remaining_quota(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.api.v1.endpoints import ai as ai_endpoint
    from app.db.session import get_db

    db_path = tmp_path / "billing_race.db"
    race_engine = create_async_engine(
        f"sqlite+aiosqlite:///{db_path}",
        connect_args={"check_same_thread": False},
    )
    race_session_factory = async_sessionmaker(race_engine, expire_on_commit=False)
    async with race_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    application = importlib.import_module("main").app
    previous_service = getattr(application.state, "gemini_service", None)
    fake_service = _FakeGeminiService(generate_source="gemini", generate_delay=0.05)
    application.state.gemini_service = fake_service

    sample_catalog = [
        PlaceResponse.model_validate(_sample_place("r1", "Quận 1", "food")),
        PlaceResponse.model_validate(_sample_place("r2", "Quận 1", "cafe")),
        PlaceResponse.model_validate(_sample_place("r3", "Quận 1", "sightseeing")),
    ]

    async def _fake_load_catalog(*args: Any, **kwargs: Any) -> list[PlaceResponse]:
        return sample_catalog

    monkeypatch.setattr(ai_endpoint, "_load_catalog", _fake_load_catalog)

    async def override_get_db() -> AsyncIterator[AsyncSession]:
        async with race_session_factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    application.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(
            transport=ASGITransport(app=application),
            base_url="http://test",
        ) as race_client:
            guest_headers = {"x-session-id": str(uuid4())}
            monkeypatch.setattr(
                load_plans_config().get("free").limits, "guest_ip_ai_trips_per_month", 2
            )
            first = await race_client.post(
                "/api/v1/ai/generate",
                json=_generation_payload(days=2),
                headers=guest_headers,
            )
            assert first.status_code == 200, first.text

            # Fire 2 concurrent requests when only 1 credit remains
            r_a, r_b = await asyncio.gather(
                race_client.post(
                    "/api/v1/ai/generate",
                    json=_generation_payload(days=2),
                    headers={"x-session-id": str(uuid4())},
                ),
                race_client.post(
                    "/api/v1/ai/generate",
                    json=_generation_payload(days=2),
                    headers={"x-session-id": str(uuid4())},
                ),
            )
            statuses = sorted([r_a.status_code, r_b.status_code])
            assert statuses == [200, 402], (r_a.text, r_b.text)
            assert fake_service.generate_calls == 2

            async with race_session_factory() as session:
                counter = await session.scalar(
                    select(UsageCounter.count).where(
                        UsageCounter.owner_key.like("ip:%"),
                        UsageCounter.metric == "ai_trips_per_month",
                    )
                )
                assert counter == 2
    finally:
        application.dependency_overrides.pop(get_db, None)
        application.state.gemini_service = previous_service
        await race_engine.dispose()


async def test_guest_ip_usage_is_visible(client: AsyncClient) -> None:
    me = (await client.get("/api/v1/billing/me")).json()
    assert me["limits"]["guest_ip_ai_trips_per_month"] == 90
    assert me["usage"]["ai_trips_per_month_ip"] == 0


async def test_guest_reservation_refunds_and_ip_isolation(
    billing_ai_setup, monkeypatch, test_database
):
    client, fake = billing_ai_setup
    monkeypatch.setattr(load_plans_config().get("free").limits, "guest_ip_ai_trips_per_month", 1)
    headers = {"x-session-id": str(uuid4())}

    async def generate(headers):
        return await client.post("/api/v1/ai/generate", json=_generation_payload(), headers=headers)

    fake.generate_error = GeminiServiceError("upstream error")
    assert (await generate(headers)).status_code == 503
    fake.generate_error = None
    fake.generate_source = "fallback"
    assert (await generate(headers)).status_code == 200
    usage = (await client.get("/api/v1/billing/me", headers=headers)).json()["usage"]
    assert usage["ai_trips_per_month"] == usage["ai_trips_per_month_ip"] == 0

    fake.generate_source = "gemini"
    assert (await generate({})).status_code == 200
    for changed_headers in (headers, {"x-session-id": "invalid"}, {}):
        response = await generate(changed_headers)
        assert response.status_code == 402
        assert response.json()["scope"] == "ip"
        concept = await client.post(
            "/api/v1/ai/concept", json=_concept_payload(), headers=changed_headers
        )
        assert concept.status_code == 402
        assert concept.json() == response.json()
    usage = (await client.get("/api/v1/billing/me", headers=headers)).json()["usage"]
    assert usage["ai_trips_per_month"] == 0
    assert usage["ai_trips_per_month_ip"] == 1

    transport = ASGITransport(app=importlib.import_module("main").app, client=("192.0.2.8", 4000))
    async with AsyncClient(transport=transport, base_url="http://test") as other:
        response = await other.post(
            "/api/v1/ai/concept", json=_concept_payload(), headers={"x-session-id": "invalid"}
        )
        assert response.status_code == 200
        usage = (await other.get("/api/v1/billing/me")).json()["usage"]
        assert usage["ai_trips_per_month_ip"] == 0

    _, factory = test_database
    async with factory() as db:
        keys = (await db.scalars(select(UsageCounter.owner_key))).all()
        assert keys.count(f"session:{headers['x-session-id']}") == 1
        keys = [key for key in keys if key != f"session:{headers['x-session-id']}"]
        assert len(keys) == 1
        assert all(key.startswith("ip:") and len(key) == 35 for key in keys)


@pytest.mark.parametrize(
    "endpoint,payload", [("concept", _concept_payload), ("generate", _generation_payload)]
)
async def test_session_and_plus_quota_scopes(billing_ai_setup, monkeypatch, endpoint, payload):
    client, _ = billing_ai_setup
    cfg = load_plans_config()
    monkeypatch.setattr(cfg.get("free").limits, "ai_trips_per_month", 0)
    guest = await client.post(
        f"/api/v1/ai/{endpoint}", json=payload(), headers={"x-session-id": str(uuid4())}
    )
    assert guest.status_code == 402
    assert guest.json()["scope"] == "session"
    _, headers = await _register_user(client)
    await _upgrade_user_via_mock(client, headers, plan_code="plus", billing="monthly")
    assert cfg.get("plus").limits.ai_trips_per_month == 100
    monkeypatch.setattr(cfg.get("plus").limits, "ai_trips_per_month", 0)
    paid = await client.post(f"/api/v1/ai/{endpoint}", json=payload(), headers=headers)
    assert paid.status_code == 402
    assert paid.json()["scope"] == "user"
    assert paid.json()["upgrade_to"] is None


@pytest.mark.integration
async def test_ai_concept_and_swap_enforce_user_and_ip_rate_limits(
    billing_ai_setup: tuple[AsyncClient, _FakeGeminiService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.core import rate_limit

    client, _ = billing_ai_setup
    monkeypatch.setattr(rate_limit, "AI_CONCEPT_MAX_REQUESTS", 2)
    monkeypatch.setattr(rate_limit, "AI_SWAP_MAX_REQUESTS", 2)

    headers_a = {"x-session-id": str(uuid4())}
    for _ in range(2):
        resp = await client.post("/api/v1/ai/concept", json=_concept_payload(), headers=headers_a)
        assert resp.status_code == 200

    # Same IP with a different session_id is still rate-limited
    blocked_concept = await client.post(
        "/api/v1/ai/concept", json=_concept_payload(), headers={"x-session-id": str(uuid4())}
    )
    assert blocked_concept.status_code == 429
    assert "Retry-After" in blocked_concept.headers

    # Swap is rate-limited across different trip_ids for the same user/IP
    _, user_headers = await _register_user(client)
    for idx in range(2):
        resp = await client.post(
            "/api/v1/ai/swap", json=_swap_payload(f"trip-{idx}"), headers=user_headers
        )
        assert resp.status_code == 200

    blocked_swap = await client.post(
        "/api/v1/ai/swap", json=_swap_payload("trip-other"), headers=user_headers
    )
    assert blocked_swap.status_code == 429
    assert "Retry-After" in blocked_swap.headers


async def test_production_blocks_mock_payments(authenticated_client, test_database, monkeypatch):
    client = authenticated_client
    monkeypatch.setattr(settings, "PAYMENT_PROVIDER", "mock")
    monkeypatch.setattr(settings, "ALLOW_MOCK_PAYMENTS", False)
    monkeypatch.setattr(settings, "APP_ENV", "development")
    payload = {"plan_code": "plus", "billing": "monthly"}
    pending = await client.post(
        "/api/v1/billing/checkout",
        json=payload,
        headers={"Idempotency-Key": "pending-production-test"},
    )
    assert pending.status_code == 201
    payment_id = pending.json()["payment_id"]

    monkeypatch.setattr(settings, "APP_ENV", "production")
    plans = await client.get("/api/v1/billing/plans")
    assert plans.json()["checkout_enabled"] is False
    me_disabled = await client.get("/api/v1/billing/me")
    assert me_disabled.status_code == 200
    assert me_disabled.json()["checkout_enabled"] is False
    checkout = await client.post(
        "/api/v1/billing/checkout",
        json=payload,
        headers={"Idempotency-Key": "checkout-production-test"},
    )
    complete = await client.post(
        f"/api/v1/billing/mock/{payment_id}/complete", json={"result": "success"}
    )
    for response in (checkout, complete):
        assert response.status_code == 403
        assert response.json()["detail"] == "MOCK_PAYMENT_DISABLED"
    _, session_factory = test_database
    async with session_factory() as db:
        assert await db.scalar(select(func.count()).select_from(Payment)) == 1
        assert (await db.get(Payment, payment_id)).status == "pending"
    me_after = (await client.get("/api/v1/billing/me")).json()
    assert me_after["plan"] == "free"
    assert me_after["checkout_enabled"] is False


@pytest.mark.parametrize(("environment", "allow"), [("production", True), ("development", False)])
async def test_mock_checkout_enabled(client, monkeypatch, environment, allow):
    monkeypatch.setattr(settings, "APP_ENV", environment)
    monkeypatch.setattr(settings, "PAYMENT_PROVIDER", "mock")
    monkeypatch.setattr(settings, "ALLOW_MOCK_PAYMENTS", allow)
    _, headers = await _register_user(client)
    assert (await client.get("/api/v1/billing/plans")).json()["checkout_enabled"] is True
    me_enabled = await client.get("/api/v1/billing/me", headers=headers)
    assert me_enabled.json()["checkout_enabled"] is True
    assert (await _upgrade_user_via_mock(client, headers))["plan"] == "plus"


def test_mock_payment_warning_in_production(monkeypatch, caplog):
    monkeypatch.setattr(settings, "APP_ENV", "production")
    monkeypatch.setattr(settings, "JWT_SECRET", "test-production-secret-at-least-32-bytes")
    monkeypatch.setattr(settings, "PAYMENT_PROVIDER", "mock")
    monkeypatch.setattr(settings, "ALLOW_MOCK_PAYMENTS", True)
    settings.validate_runtime_config()
    assert any(
        record.levelname == "WARNING"
        and record.message
        == "mock payments enabled in production — users can upgrade without paying"
        for record in caplog.records
    )


@pytest.mark.parametrize("consume,billing", [(False, True), (True, False), (True, True)])
async def test_ai_wait_releases_only_pool_connection(tmp_path, consume, billing):
    from types import SimpleNamespace

    from fastapi import Request
    from sqlalchemy import text
    from sqlalchemy.pool import AsyncAdaptedQueuePool

    from app.api.v1.endpoints.ai import _run_with_quota
    from app.services.billing_service import get_entitlements

    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'ai_pool.db'}",
        poolclass=AsyncAdaptedQueuePool,
        pool_size=1,
        max_overflow=0,
    )
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            session_id = str(uuid4())
            await db.execute(text("SELECT 1"))  # catalog read in every AI route
            entitlements = await get_entitlements(db, None, session_id) if billing else None

            async def ai_call():
                assert engine.pool.checkedout() == 0
                async with sessions() as other_request:
                    assert await other_request.scalar(text("SELECT 1")) == 1
                return SimpleNamespace(source="gemini")

            result = await _run_with_quota(
                db,
                None,
                session_id,
                Request({"type": "http", "headers": []}),
                entitlements,
                "ai_trips_per_month",
                "2026-12",
                ai_call,
                consume=consume,
            )
            assert result.source == "gemini"
    finally:
        await engine.dispose()


async def test_guest_generation_storage_and_shared_ip_limits(billing_ai_setup, trip_payload):
    client, fake = billing_ai_setup

    async def generate(headers):
        return await client.post("/api/v1/ai/generate", json=_generation_payload(), headers=headers)

    for guest in range(3):
        headers = {"x-session-id": str(uuid4())}
        for _ in range(30):
            generated = await generate(headers)
            assert generated.status_code == 200, generated.text
            if guest == 0:
                saved = await client.post(
                    "/api/v1/trips/",
                    json={**trip_payload, "itinerary_items": generated.json()["itinerary_items"]},
                    headers=headers,
                )
                assert saved.status_code == 201, saved.text
        if guest == 0:
            blocked = await generate(headers)
            assert blocked.status_code == 402
            assert blocked.json()["scope"] == "session"
            blocked_save = await client.post("/api/v1/trips/", json=trip_payload, headers=headers)
            assert blocked_save.status_code == 429
    blocked = await generate({"x-session-id": str(uuid4())})
    assert blocked.status_code == 402
    assert blocked.json()["scope"] == "ip"
    assert blocked.json()["used"] == 90
    assert fake.generate_calls == 90

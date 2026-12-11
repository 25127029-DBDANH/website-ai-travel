"""T-174: per-owner "already shown / visited" counters, fresh places first, one branch per brand.

No network: the AI service has no key, so /ai/generate uses the local schedule() fallback.
"""

from __future__ import annotations

import importlib
from collections import Counter
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from sqlalchemy import select, text

from app.schemas.ai import ItineraryPlanResponse, TripGenerationRequest
from app.services import exposure_service
from app.services.gemini_service import GeminiService
from app.services.meal_planning import matches_cuisine, place_brand, schedule
from app.tests.test_ai import _generation_payload, _load_real_hcmc_catalog

CATALOG = _load_real_hcmc_catalog()
BY_ID = {p.place_id: p for p in CATALOG}


def _place_id(name: str, district: str) -> str:
    return next(p.place_id for p in CATALOG if p.place_name == name and p.district == district)


def _brands(items) -> Counter:
    return Counter(
        b
        for i in items
        if (b := place_brand(BY_ID.get(i["place_id"] if isinstance(i, dict) else i.place_id, i)))
    )


Q1_MUST = _place_id("Dinh Độc Lập", "Quận 1")
Q5_MUST = next(
    p.place_id
    for p in sorted(CATALOG, key=lambda p: p.place_name)
    if p.district == "Quận 5" and p.category == "sightseeing"
)
REQUESTS = {
    "q1_two_days": _generation_payload(
        days=2, places_per_day=4, districts=["Quận 1"], must_visit_ids=[Q1_MUST]
    ),
    "q5_q10_chinese_dinner": _generation_payload(
        places_per_day=5,
        districts=["Quận 5", "Quận 10"],
        day_start="08:00",
        day_end="21:00",
        must_visit_ids=[Q5_MUST],
        meals=[
            dict(meal="lunch", want=True),
            dict(meal="dinner", want=True, cuisine="chinese", area="district", district="Quận 5"),
        ],
    ),
}


@pytest.fixture
def fallback_ai(monkeypatch: pytest.MonkeyPatch):
    from app.api.v1.endpoints import ai as ai_endpoint

    application = importlib.import_module("main").app
    previous = getattr(application.state, "gemini_service", None)
    application.state.gemini_service = GeminiService(api_key=None)

    async def _catalog(*args: Any, **kwargs: Any):
        return CATALOG

    async def _districts(*args: Any, **kwargs: Any):
        return [{"district": d} for d in sorted({p.district for p in CATALOG})]

    monkeypatch.setattr(ai_endpoint, "_load_catalog", _catalog)
    monkeypatch.setattr(ai_endpoint, "active_districts", _districts)
    try:
        yield
    finally:
        application.state.gemini_service = previous


def _assert_request_rules(name: str, payload: dict, result: dict) -> None:
    """Same checks the existing district/meal/budget tests make on these requests."""
    items = result["itinerary_items"]
    request = TripGenerationRequest(**payload)
    expected_stops = request.days * request.places_per_day
    assert len({i["place_id"] for i in items}) == len(items) == expected_stops
    assert set(request.must_visit_ids) <= {i["place_id"] for i in items}
    assert result["district_warning"] is None and result["meal_warning"] is None
    assert result["budget_warning"] is None
    assert result["total_estimated"] <= request.budget
    assert {i["district"] for i in items} == set(request.districts)
    for day in range(1, request.days + 1):
        meals = Counter(i["meal"] for i in items if i["day_number"] == day and i["meal"])
        assert meals == {"lunch": 1, "dinner": 1}
    if name == "q5_q10_chinese_dinner":
        dinner = next(i for i in items if i["meal"] == "dinner")
        assert dinner["district"] == "Quận 5"
        assert matches_cuisine(BY_ID[dinner["place_id"]], "chinese")
    assert not _brands(items) or max(_brands(items).values()) == 1


@pytest.mark.parametrize("name", list(REQUESTS))
async def test_same_request_three_times_gives_new_places(client, fallback_ai, name):
    """Regression: the same request used to return the same places every time."""
    payload = REQUESTS[name]
    headers = {"x-session-id": str(uuid4())}
    must = set(payload["must_visit_ids"])
    previous: set[str] | None = None
    for _ in range(3):
        response = await client.post("/api/v1/ai/generate", json=payload, headers=headers)
        assert response.status_code == 200, response.text
        result = response.json()
        _assert_request_rules(name, payload, result)
        others = {i["place_id"] for i in result["itinerary_items"]} - must
        if previous is not None:
            assert len(others - previous) / len(others) >= 0.5, (others, previous)
        previous = others
        trip = {
            "title": name,
            "days": payload["days"],
            "itinerary_items": result["itinerary_items"],
        }
        saved = await client.post("/api/v1/trips/", json=trip, headers=headers)
        assert saved.status_code == 201, saved.text


async def test_without_counters_the_same_request_repeats():
    """The ranking stays deterministic: no counters, no change (no random)."""
    request = TripGenerationRequest(**REQUESTS["q1_two_days"])
    runs = [
        {
            i.place_id
            for i in (await GeminiService().generate_itinerary(request, CATALOG)).itinerary_items
        }
        for _ in range(2)
    ]
    assert runs[0] == runs[1]


async def _counts(session_factory, owner_key: str) -> dict[str, tuple[int, int]]:
    from app.db.models import PlaceExposure

    async with session_factory() as db:
        rows = await db.scalars(select(PlaceExposure).where(PlaceExposure.owner_key == owner_key))
        return {r.place_id: (r.shown_count, r.visited_count) for r in rows}


async def test_owner_keys_are_separate_and_score_weights_visits(test_database):
    _, session_factory = test_database
    async with session_factory() as db:
        await exposure_service.record_shown(db, "s:a", ["p1", "p2", "p2", "", None])
        await exposure_service.record_shown(db, "s:a", ["p1"])
        await exposure_service.record_visited(db, "s:a", "p2")
        await exposure_service.record_shown(db, "u:b", ["p3"])
        await db.commit()
        assert await exposure_service.load_exposure(db, ["s:a"]) == {"p1": 2, "p2": 3}
        assert await exposure_service.load_exposure(db, ["u:b"]) == {"p3": 1}
        assert await exposure_service.load_exposure(db, ["s:nobody", None]) == {}


async def test_guest_counters_merge_into_account_on_register(client, test_database):
    _, session_factory = test_database
    sid = str(uuid4())
    items = [
        {"day_number": 1, "order_index": 1, "place_id": "p1"},
        {"day_number": 1, "order_index": 2, "place_id": "p2"},
    ]
    saved = await client.post(
        "/api/v1/trips/", json={"itinerary_items": items}, headers={"x-session-id": sid}
    )
    assert saved.status_code == 201, saved.text
    assert await _counts(session_factory, f"s:{sid}") == {"p1": (1, 0), "p2": (1, 0)}

    registered = await client.post(
        "/api/v1/auth/register",
        json={"username": f"qa_{uuid4().hex[:12]}", "password": "SaigonTrip!2026"},
        headers={"x-session-id": sid},
    )
    assert registered.status_code == 201, registered.text
    user_key = f"u:{registered.json()['user']['id']}"
    assert await _counts(session_factory, user_key) == {"p1": (1, 0), "p2": (1, 0)}
    assert await _counts(session_factory, f"s:{sid}") == {}


async def test_merge_adds_counts_to_existing_rows(test_database):
    _, session_factory = test_database
    async with session_factory() as db:
        await exposure_service.record_shown(db, "s:g", ["p1", "p2"])
        await exposure_service.record_visited(db, "s:g", "p1")
        await exposure_service.record_shown(db, "u:x", ["p1"])
        await exposure_service.merge_owner(db, "s:g", "u:x")
        await db.commit()
    assert await _counts(session_factory, "u:x") == {"p1": (2, 1), "p2": (1, 0)}
    assert await _counts(session_factory, "s:g") == {}


async def test_put_counts_only_new_places_and_patch_counts_new_visits(
    authenticated_client, test_database
):
    _, session_factory = test_database
    client = authenticated_client
    me = (await client.get("/api/v1/auth/me")).json()
    key = f"u:{me['user']['id']}"
    items = [
        {"day_number": 1, "order_index": 1, "place_id": "p1"},
        {"day_number": 1, "order_index": 2, "place_id": "p2"},
    ]
    trip = (await client.post("/api/v1/trips/", json={"itinerary_items": items})).json()
    # Swap p2 for p3: only p3 is new. Clone and share never count.
    swapped = [items[0], {"day_number": 1, "order_index": 2, "place_id": "p3"}]
    put = await client.put(f"/api/v1/trips/{trip['id']}", json={"itinerary_items": swapped})
    assert put.status_code == 200, put.text
    assert (await client.post(f"/api/v1/trips/{trip['id']}/clone")).status_code == 200
    assert (await client.post(f"/api/v1/trips/{trip['id']}/share")).status_code == 200
    assert await _counts(session_factory, key) == {"p1": (1, 0), "p2": (1, 0), "p3": (1, 0)}

    url = f"/api/v1/trips/{trip['id']}/items/1/1"
    assert (await client.patch(url, json={"visited": False})).status_code == 200
    assert await _counts(session_factory, key) == {"p1": (1, 0), "p2": (1, 0), "p3": (1, 0)}
    assert (await client.patch(url, json={"visited": True})).status_code == 200
    # An idempotent retry of the same check-in and a refused uncheck do not count again.
    assert (await client.patch(url, json={"visited": True})).status_code == 200
    assert (await client.patch(url, json={"visited": False})).status_code == 409
    assert await _counts(session_factory, key) == {"p1": (1, 1), "p2": (1, 0), "p3": (1, 0)}


async def test_counter_failure_does_not_break_saving_a_trip(client, monkeypatch):
    async def broken_upsert(db, rows):
        await db.execute(text("UPDATE no_such_table SET x = 1"))

    monkeypatch.setattr(exposure_service, "_upsert", broken_upsert)
    headers = {"x-session-id": str(uuid4())}
    items = [{"day_number": 1, "order_index": 1, "place_id": "p1"}]
    saved = await client.post("/api/v1/trips/", json={"itinerary_items": items}, headers=headers)
    assert saved.status_code == 201, saved.text
    trip_id = saved.json()["id"]
    url = f"/api/v1/trips/{trip_id}"
    assert (
        await client.put(
            url, json={"itinerary_items": [{**items[0], "place_id": "p2"}]}, headers=headers
        )
    ).status_code == 200
    patched = await client.patch(f"{url}/items/1/1", json={"visited": True}, headers=headers)
    assert patched.status_code == 200
    detail = await client.get(url, headers=headers)
    assert detail.status_code == 200
    assert detail.json()["itinerary_items"][0]["visited"] is True


# --- one branch per brand ---------------------------------------------------------------------


def _synthetic(rows):
    return [
        CATALOG[0].model_copy(
            update=dict(
                place_id=pid,
                place_name=pid,
                district="Quận 1",
                category=category,
                brand=brand,
                opening_hours=["07:00 - 22:00"],
                estimated_cost=0,
                tags=[],
                type_code=None,
                cuisine_code=None,
            )
        )
        for pid, category, brand in rows
    ]


BRAND_ROWS = [
    ("museum", "sightseeing", None),
    ("chain_a", "cafe", "Chain"),
    ("chain_b", "cafe", "Chain"),
    ("local_cafe", "cafe", None),
    ("lunch", "food", None),
    ("dinner", "food", None),
]


def _brand_request(**overrides):
    return TripGenerationRequest(
        **_generation_payload(
            places_per_day=5,
            day_start="08:00",
            day_end="21:00",
            meals=[
                dict(meal="breakfast", want=False),
                dict(meal="lunch", want=True),
                dict(meal="dinner", want=True),
            ],
            **overrides,
        )
    )


def _ai_plan(first_cafe: str, second_cafe: str) -> ItineraryPlanResponse:
    # T-206: one cafe per session and never two cafes in a row, so a plan the
    # day-rhythm rules accept puts the two cafes on both sides of lunch.
    stops = [
        (first_cafe, "08:00", "09:00"),
        ("museum", "09:30", "10:30"),
        ("lunch", "11:30", "12:30"),
        (second_cafe, "14:00", "15:00"),
        ("dinner", "18:00", "19:00"),
    ]
    return ItineraryPlanResponse(
        itinerary_items=[
            dict(place_id=pid, day_number=1, order_index=n, start_time=start, end_time=end)
            for n, (pid, start, end) in enumerate(stops, 1)
        ]
    )


@pytest.mark.usefixtures("fake_ai_uses_place_ids")
async def test_ai_plan_with_two_branches_of_one_brand_is_repaired(monkeypatch):
    places = _synthetic(BRAND_ROWS)
    service = GeminiService()
    # Control: the same plan with distinct brands is accepted as the AI wrote it.
    monkeypatch.setattr(
        service, "_generate", AsyncMock(return_value=_ai_plan("chain_a", "local_cafe"))
    )
    accepted = await service.generate_itinerary(_brand_request(), places)
    ids = [i.place_id for i in accepted.itinerary_items]
    assert [ids[0], ids[3]] == ["chain_a", "local_cafe"]

    monkeypatch.setattr(
        service, "_generate", AsyncMock(return_value=_ai_plan("chain_a", "chain_b"))
    )
    result = await service.generate_itinerary(_brand_request(), places)
    ids = {i.place_id for i in result.itinerary_items}
    assert len(ids & {"chain_a", "chain_b"}) == 1
    assert "local_cafe" in ids


async def test_must_visit_branches_of_one_brand_are_kept(monkeypatch):
    places = _synthetic(BRAND_ROWS)
    request = _brand_request(must_visit_ids=["chain_a", "chain_b"])
    fallback = schedule(request, places)
    assert {"chain_a", "chain_b"} <= {i.place_id for i in fallback.itinerary_items}

    service = GeminiService()
    monkeypatch.setattr(
        service, "_generate", AsyncMock(return_value=_ai_plan("chain_a", "chain_b"))
    )
    result = await service.generate_itinerary(request, places)
    assert {"chain_a", "chain_b"} <= {i.place_id for i in result.itinerary_items}


def test_schedule_never_uses_two_branches_of_one_brand():
    places = _synthetic(
        [
            *BRAND_ROWS,
            ("chain_c", "cafe", "Chain"),
            ("other_a", "cafe", "Other"),
            ("other_b", "cafe", "Other"),
        ]
    )
    for exposure in ({}, {"local_cafe": 5}, {"local_cafe": 5, "chain_a": 1}):
        result = schedule(_brand_request(), places, exposure=exposure)
        brands = Counter(
            b
            for i in result.itinerary_items
            if (
                b := place_brand(
                    BY_ID.get(i.place_id) or next(p for p in places if p.place_id == i.place_id)
                )
            )
        )
        assert all(count == 1 for count in brands.values()), brands


async def test_real_catalog_cafe_trips_hold_one_branch_per_brand():
    request = TripGenerationRequest(
        **_generation_payload(
            days=3, places_per_day=6, districts=["Quận 1"], preferences=["cafe"], budget=20_000_000
        )
    )
    exposure: Counter = Counter()
    for _ in range(3):
        result = await GeminiService().generate_itinerary(request, CATALOG, exposure=exposure)
        brands = _brands(result.itinerary_items)
        assert all(count == 1 for count in brands.values()), brands
        exposure.update({i.place_id for i in result.itinerary_items})

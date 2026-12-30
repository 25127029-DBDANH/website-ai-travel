"""Long-trip results, scheduling work and event-loop isolation (T-275)."""

import asyncio
import hashlib
import json
import threading
from contextvars import ContextVar

import pytest

from app.services import gemini_service, meal_planning
from app.services.gemini_service import GeminiService
from app.tests.test_ai import _load_real_hcmc_catalog
from app.tests.test_day_plan_slots import _slot_request
from app.tests.test_district_meals import _budget_request, _generate_with, _priciest_plan

DISTRICTS = ["Quận 5", "Quận 10", "Thủ Đức"]


@pytest.fixture(scope="module")
def catalog():
    return _load_real_hcmc_catalog()


# Digests of the complete canonical API JSON from the synchronous planner.
@pytest.mark.parametrize(
    "days,source,digest",
    [
        (7, "gemini", "2a855dfc4c1867bef582bb7eac51d3bc26da57892d82230a32ceffdef069c9e5"),
        (7, "fallback", "f941fa4c08bf1da75dc7417e46c05e9da39c20eb427f24c74d002c7a46b882c6"),
        (14, "gemini", "a57483d87c8a9ddcc6ce5b6b57f37b60b429bb6cc67a605a1e7c001effc43c4c"),
        (14, "fallback", "430db1b63112761d3a9b29de133a16ce112fd26628830269249b0cf6fac92dcf"),
    ],
)
@pytest.mark.usefixtures("fake_ai_uses_place_ids")
async def test_long_trip_matches_original_response(catalog, days, source, digest):
    request = _budget_request(DISTRICTS, 450_000 * days, days=days)
    plan = _priciest_plan(request, catalog) if source == "gemini" else None
    result = await _generate_with(plan, request, catalog)
    assert result.source == source
    data = json.dumps(
        result.model_dump(mode="json"), sort_keys=True, ensure_ascii=False, separators=(",", ":")
    )
    assert hashlib.sha256(data.encode()).hexdigest() == digest


@pytest.mark.parametrize("mode", ["grab_car", "grab_bike", "public", "self_drive", "walk"])
@pytest.mark.usefixtures("fake_ai_uses_place_ids")
async def test_swap_savings_match_full_day_fares(catalog, mode, monkeypatch):
    request = _budget_request(
        DISTRICTS, 1_200_000, days=3, transport_mode=mode, start_lat=10.77, start_lng=106.69
    ).model_copy(update={"member_count": 5})
    cheaper = GeminiService._cheaper_day
    checked = 0

    def verify(day, *args, **kwargs):
        nonlocal checked
        replacement = cheaper(day, *args, **kwargs)
        if replacement:
            updated, saving = replacement
            old_cost = gemini_service.estimate_trip_total(day, request.member_count, mode)
            new_cost = gemini_service.estimate_trip_total(updated, request.member_count, mode)
            assert saving == old_cost - new_cost
            checked += 1
        return replacement

    monkeypatch.setattr(GeminiService, "_cheaper_day", staticmethod(verify))
    result = await _generate_with(_priciest_plan(request, catalog), request, catalog)
    assert checked and result.source == "gemini"


async def test_district_search_reuses_distances(catalog, monkeypatch):
    distance = meal_planning.haversine_km
    calls = 0

    def counted(*args):
        nonlocal calls
        calls += 1
        return distance(*args)

    monkeypatch.setattr(meal_planning, "haversine_km", counted)
    request = _budget_request(DISTRICTS, 6_300_000, days=14)
    result = await _generate_with(None, request, catalog)
    assert len(result.itinerary_items) == 70
    assert 0 < calls < 200_000


@pytest.mark.parametrize("slots", [False, True])
async def test_long_trip_allows_heartbeat(catalog, slots, monkeypatch):
    request = _slot_request(days=14) if slots else _budget_request(DISTRICTS, 6_300_000, days=14)
    loop = asyncio.get_running_loop()
    loop_thread = threading.get_ident()
    phases = []
    for name in (
        ("_prepare_slots", "_resolve_slots", "_finish_itinerary")
        if slots
        else ("_planning_prompt", "_resolve_itinerary", "_finish_itinerary")
    ):
        method = getattr(GeminiService, name)

        def observed(*args, method=method, **kwargs):
            assert threading.get_ident() != loop_thread
            phases.append(method.__name__)
            return method(*args, **kwargs)

        monkeypatch.setattr(GeminiService, name, staticmethod(observed))

    ticks = [loop.time()]
    task = asyncio.create_task(_generate_with(None, request, catalog))
    while not task.done():
        await asyncio.sleep(0.005)
        ticks.append(loop.time())
    result = await task
    assert len(phases) == 3 and result.itinerary_items[-1].day_number == 14
    assert len(ticks) > 2
    assert max(b - a for a, b in zip(ticks, ticks[1:])) < 0.5


async def test_cancelled_planner_keeps_capacity_until_worker_returns():
    loop = asyncio.get_running_loop()
    started = asyncio.Event()
    release = threading.Event()
    context = ContextVar("request_context")
    context.set("first")
    events = []

    def hold():
        events.append(context.get())
        loop.call_soon_threadsafe(started.set)
        assert release.wait(5)
        events.append("released")

    def record():
        events.append(context.get())

    first = asyncio.create_task(gemini_service._run_planner(hold))
    try:
        await asyncio.wait_for(started.wait(), timeout=5)
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        context.set("discarded")
        discarded = asyncio.create_task(gemini_service._run_planner(record))
        await asyncio.sleep(0)  # submit while the first worker is still occupied
        discarded.cancel()
        with pytest.raises(asyncio.CancelledError):
            await discarded
        context.set("next")
        next_request = asyncio.create_task(gemini_service._run_planner(record))
        # Cancellation of the caller must not free capacity during its active work.
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(asyncio.shield(next_request), timeout=0.05)
    finally:
        release.set()
    await asyncio.wait_for(next_request, timeout=5)
    assert events == ["first", "released", "next"]

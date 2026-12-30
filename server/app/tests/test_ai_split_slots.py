"""Long slot trips use independent codebooks and a shared provider time budget."""

import asyncio
import hashlib
import re
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.schemas.ai import SlotPlanResponse
from app.services.gemini_service import GeminiService, _budget_instructions
from app.services.meal_planning import plan_slots
from app.tests.test_ai import _load_real_hcmc_catalog
from app.tests.test_day_plan_slots import _slot_request


@pytest.fixture(scope="module")
def catalog():
    return _load_real_hcmc_catalog()


def slots(prompt):
    return dict(re.findall(r"^(D\d+#\d+) [^\n]*?: (P\d+(?: P\d+)*)$", prompt, re.M))


def first_picks(prompt):
    return SlotPlanResponse(
        items=[
            dict(slot=slot, place_id=codes.split()[0], note=f"Picked {slot}")
            for slot, codes in slots(prompt).items()
        ]
    )


async def test_seven_days_preserve_original_prompt_bytes(catalog):
    service = GeminiService()
    service._generate = AsyncMock(return_value=None)
    await service.generate_itinerary(_slot_request(days=7, budget=30_000_000), catalog)
    service._generate.assert_awaited_once()
    prompt, schema = service._generate.await_args.args
    assert schema is SlotPlanResponse
    assert hashlib.sha256(prompt.encode()).hexdigest() == (
        "bdc17ede6cb37e8bf90bbf1d54421564065fd0eac3ca686f35732795f48f49e0"
    )


@pytest.mark.parametrize("days", [8, 9, 14])
async def test_both_halves_enter_before_either_returns(catalog, days):
    service = GeminiService()
    request = _slot_request(days=days, budget=30_000_000)
    plan = plan_slots(request, service._apply_constraints(catalog, request))
    entered = asyncio.Event()
    prompts = []
    deadlines = []

    async def respond(prompt, schema, **kwargs):
        deadlines.append(kwargs["deadline"])
        prompts.append(prompt)
        if len(prompts) == 2:
            entered.set()
        await asyncio.wait_for(entered.wait(), 2)
        assert schema is SlotPlanResponse
        return first_picks(prompt)

    service._generate = respond
    result = await service.generate_itinerary(request, catalog)
    assert deadlines[0] == deadlines[1]
    first, second = prompts
    mid = (days + 1) // 2
    assert list(slots(first)) + list(slots(second)) == plan.slot_ids()
    for prompt, start, end in ((first, 1, mid), (second, mid + 1, days)):
        assert f"days {start}-{end} of {days}" in prompt
        assert _budget_instructions(request) in prompt
    assert result.source == "gemini"


@pytest.mark.parametrize("fail", [set(), {1}, {2}, {1, 2}])
async def test_local_codes_notes_and_partial_failure(catalog, fail, caplog):
    # One activity each day, no meals or budget repair to move our marked picks.
    request = _slot_request(
        slots=[dict(session="afternoon", kind="cafe")],
        days=8,
        day_start="13:30",
        day_end="17:30",
        budget=30_000_000,
    )
    service = GeminiService()
    plan = plan_slots(request, service._apply_constraints(catalog, request))

    async def respond(prompt, schema, **kwargs):
        half = 1 if "D1#1" in slots(prompt) else 2
        if half in fail:
            return None
        own = "D1#1" if half == 1 else "D5#1"
        foreign = "D5#1" if half == 1 else "D1#1"
        return SlotPlanResponse(
            items=[
                dict(slot=foreign, place_id="P1", note="wrong half"),
                dict(slot=own, place_id="P1", note=f"half {half}"),
            ]
        )

    service._generate = respond
    result = await service.generate_itinerary(request, catalog)
    assert result.source == ("fallback" if len(fail) == 2 else "gemini")
    assert bool("one half" in caplog.text) == (len(fail) == 1)
    for half, index in [(1, 0), (2, 4)]:
        item = result.itinerary_items[index]
        assert item.place_id == plan.choices[index].candidates[0].place_id
        assert item.description != "wrong half"
        assert (item.description == f"half {half}") == (half not in fail)


@pytest.mark.parametrize(
    "districts,kind,pin",
    [
        (["Quận 1"], "sightseeing", False),
        (["Quận 1", "Quận 3", "Quận 5"], "sightseeing", True),
        (["Quận 1", "Quận 3", "Quận 5"], "food", False),
    ],
)
async def test_fourteen_full_days(catalog, districts, kind, pin):
    service = GeminiService()
    pin_id = next(p.place_id for p in catalog if p.type_code == "museum" and p.district == "Quận 1")
    request = _slot_request(
        slots=[dict(session="morning", kind=kind), dict(session="afternoon", kind="cafe")],
        days=14,
        districts=districts,
        must_visit_ids=[pin_id] if pin else [],
        day_start="06:30",
        day_end="22:00",
        member_count=1,
        budget=30_000_000,
    )
    service._generate = AsyncMock(side_effect=lambda prompt, *a, **kw: first_picks(prompt))
    result = await service.generate_itinerary(request, catalog)
    ids = {item.place_id for item in result.itinerary_items}
    assert result.source == "gemini"
    assert len(result.itinerary_items) == len(ids) == 70
    if pin:
        assert pin_id in ids
    if kind == "food":
        assert sum(i.activity_kind == "food" for i in result.itinerary_items) == 14


def sdk_service(monkeypatch, generate, **options):
    monkeypatch.setenv("GEMINI_MODELS", "test-model")
    models = SimpleNamespace(generate_content=generate)
    service = GeminiService(
        client=SimpleNamespace(aio=SimpleNamespace(models=models)),
        max_attempts=1,
        max_concurrent_requests=2,
        **options,
    )
    service._use_async_sdk = True
    return service


@pytest.mark.parametrize("deadline_expires", [True, False])
async def test_two_timeouts_count_once_per_trip(catalog, monkeypatch, deadline_expires):
    calls = 0
    entered = asyncio.Event()

    async def timeout(**kwargs):
        nonlocal calls
        calls += 1
        if calls % 2 == 0:
            entered.set()
        await entered.wait()
        if deadline_expires:
            await asyncio.Future()
        raise TimeoutError

    service = sdk_service(monkeypatch, timeout, max_total_seconds=0.2)
    request = _slot_request(days=8)
    for expected in (2, 4):
        entered.clear()
        result = await service.generate_itinerary(request, catalog)
        assert result.source == "fallback"
        assert calls == expected
        assert set(service._timeout_strikes) == {"test-model"}
        assert ("test-model" in service._circuits) == (expected == 4)
        assert service.budget.reserved == 0


async def test_cancelling_trip_joins_both_calls_and_settles_reservations(catalog, monkeypatch):
    started = asyncio.Event()
    active = 0
    cancelled = 0

    async def wait(**kwargs):
        nonlocal active, cancelled
        active += 1
        if active == 2:
            started.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            cancelled += 1
            raise

    service = sdk_service(monkeypatch, wait)
    task = asyncio.create_task(service.generate_itinerary(_slot_request(days=8), catalog))
    try:
        await asyncio.wait_for(started.wait(), 3)
        assert service._semaphore.locked() and service.budget.reserved > 0
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert cancelled == 2
    assert service.budget.reserved == 0
    async with asyncio.timeout(1), service._semaphore, service._semaphore:
        assert service._semaphore.locked()


@pytest.mark.parametrize("cause", ["bad_json", "budget"])
async def test_provider_failure_preserves_other_reply(catalog, monkeypatch, cause):
    calls = 0

    entered = asyncio.Event()

    async def respond(contents, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 2:
            entered.set()
        if cause == "budget":
            asyncio.get_running_loop().call_soon(entered.set)
        await asyncio.wait_for(entered.wait(), 1)
        text = first_picks(contents).model_dump_json()
        if cause == "bad_json" and "D1#1" in slots(contents):
            text = "invalid"
        return SimpleNamespace(text=text)

    service = sdk_service(
        monkeypatch, respond, daily_token_budget=5_000 if cause == "budget" else None
    )
    result = await service.generate_itinerary(_slot_request(days=8, budget=30_000_000), catalog)
    assert calls == (1 if cause == "budget" else 2)
    assert result.source == "gemini"
    assert any((item.description or "").startswith("Picked") for item in result.itinerary_items)


def test_only_shared_pins_or_irreplaceable_candidates_may_overlap(catalog):
    request = _slot_request(
        days=14,
        day_schedules=[
            dict(day_number=2, day_start="08:30", day_end="20:00"),
            dict(day_number=9, day_start="09:00", day_end="21:00"),
        ],
    )
    plan, (a, b) = GeminiService._prepare_slots(request, catalog, None)
    original = plan_slots(request, GeminiService._apply_constraints(catalog, request))
    assert plan.choices == original.choices
    shared = {p.place_id for p in a.places} & {p.place_id for p in b.places}
    assert not shared
    assert "Ngày 9:" not in a.prompt and "Ngày 2:" not in b.prompt
    assert "Ngày 2:" in a.prompt and "Ngày 9:" in b.prompt


async def test_grounding_conflict_keeps_unrelated_half(catalog, monkeypatch):
    # Let a first-half pick exhaust the next slot. Its conflict should not
    # discard the second half's valid picks and notes.
    request = _slot_request(
        slots=[dict(session="afternoon", kind="cafe")],
        days=8,
        day_start="13:30",
        day_end="17:30",
        budget=30_000_000,
    )
    service = GeminiService()
    plan = plan_slots(request, service._apply_constraints(catalog, request))
    first, next_slot = plan.choices[:2]
    rival = next_slot.candidates[0]
    next_slot.candidates = [rival]
    first.candidates = [first.candidates[0], rival]
    first.times[rival.place_id] = first.times[first.candidates[0].place_id]
    monkeypatch.setattr("app.services.gemini_service.plan_slots", lambda *a, **kw: plan)

    async def respond(prompt, *args, **kwargs):
        reply = first_picks(prompt)
        if "D1#1" in slots(prompt):
            reply.items[0].place_id = slots(prompt)["D1#1"].split()[1]
        return reply

    service._generate = respond
    result = await service.generate_itinerary(request, catalog)
    assert result.source == "gemini"
    assert result.itinerary_items[4].description == "Picked D5#1"
    assert len({i.place_id for i in result.itinerary_items}) == 8

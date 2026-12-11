"""T-206: day-plan activity slots and the day rhythm (no two cafes in a row)."""

from collections import Counter
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from app.schemas.ai import (
    ItineraryPlanResponse,
    SlotPlanResponse,
    TripConceptRequest,
    TripGenerationRequest,
)
from app.services.activity_kinds import CONCRETE_KINDS, session_ok
from app.services.gemini_service import GeminiService, _shortlist_places
from app.services.meal_planning import (
    Stop,
    meal_sessions,
    opening_intervals,
    place_kind,
    plan_slots,
    rhythm_conflicts,
    type_key,
)
from app.tests.test_ai import _concept_payload, _generation_payload, _load_real_hcmc_catalog

TEMPLATE = [
    dict(day=None, session="morning", kind="sightseeing"),
    dict(day=None, session="afternoon", kind="cafe"),
    dict(day=None, session="afternoon", kind="shopping"),
    dict(day=None, session="evening", kind="night"),
]


@pytest.fixture(scope="module")
def catalog():
    return _load_real_hcmc_catalog()


def _slot_request(slots=TEMPLATE, **overrides):
    payload = dict(
        days=2,
        districts=["Quận 1", "Quận 3"],
        day_end="22:30",
        activity_slots=slots,
    )
    return TripGenerationRequest(**_generation_payload(**{**payload, **overrides}))


def _minutes(value):
    return int(value[:2]) * 60 + int(value[3:])


def _day_stops(items, by_id):
    """Each day's stops in order, as the rhythm rules see them."""
    days = {}
    for item in sorted(items, key=lambda i: (i.day_number, i.order_index)):
        days.setdefault(item.day_number, []).append(item)
    result = {}
    for day, rows in days.items():
        sessions = meal_sessions([(_minutes(i.start_time), i.meal) for i in rows])
        result[day] = [
            Stop(by_id[i.place_id], i.meal is not None, s)
            for i, s in zip(rows, sessions, strict=True)
        ]
    return result


def assert_no_cafe_pair(items, by_id):
    for stops in _day_stops(items, by_id).values():
        keys = [None if s.meal else type_key(s.place) for s in stops]
        assert all(not (a == b == "cafe") for a, b in zip(keys, keys[1:])), keys
        per_session = Counter(
            s.session for s in stops if not s.meal and type_key(s.place) == "cafe"
        )
        assert max(per_session.values(), default=0) <= 1, per_session


# --- (a) CI guard: two cafes in a row ----------------------------------------------------


def test_rhythm_rules_flag_cafe_pair_and_dessert_after_meal(catalog):
    cafes = [p for p in catalog if p.type_code == "cafe"][:2]
    museum = next(p for p in catalog if p.type_code == "museum")
    meal = next(p for p in catalog if p.type_code == "restaurant")
    dessert = next(p for p in catalog if p.type_code == "dessert")
    pair = [Stop(museum, False, "afternoon"), *(Stop(c, False, "afternoon") for c in cafes)]
    assert rhythm_conflicts(pair) == [1, 2]
    assert rhythm_conflicts([Stop(meal, True, "afternoon"), Stop(dessert, False, "afternoon")])
    # The traveler asked for these by kind: requested slots are not "fixed".
    asked = [Stop(c, False, "afternoon", "cafe") for c in cafes]
    assert rhythm_conflicts(asked) == []
    asked_dessert = [Stop(meal, True, "afternoon"), Stop(dessert, False, "afternoon", "dessert")]
    assert rhythm_conflicts(asked_dessert) == []


@pytest.mark.usefixtures("fake_ai_uses_place_ids")
async def test_ai_plan_with_two_cafes_in_a_row_is_repaired(catalog, monkeypatch):
    request = TripGenerationRequest(
        **_generation_payload(
            places_per_day=5,
            districts=["Quận 1"],
            day_end="21:00",
            preferences=["cafe", "culture"],
        )
    )
    pool = _shortlist_places(request, catalog, limit=40)
    assert sum(p.type_code == "cafe" for p in pool) >= 2

    def open_at(p, start, end):
        hours = opening_intervals(p.opening_hours)
        return not hours or any(lo <= start and end <= hi for lo, hi in hours)

    def pick(test, start, end, skip=()):
        return next(
            p
            for p in pool
            if test(p) and open_at(p, _minutes(start), _minutes(end)) and p.place_id not in skip
        )

    sight = pick(lambda p: place_kind(p) == "sightseeing", "09:00", "10:00")
    lunch = pick(lambda p: p.type_code in ("restaurant", "eatery"), "12:00", "13:00")
    cafe_a = pick(lambda p: p.type_code == "cafe", "14:00", "15:00")
    cafe_b = pick(
        lambda p: p.type_code == "cafe" and p.brand != cafe_a.brand,
        "15:10",
        "16:10",
        {cafe_a.place_id},
    )
    dinner = pick(
        lambda p: p.type_code in ("restaurant", "eatery"), "18:30", "19:30", {lunch.place_id}
    )
    stops = [
        (sight, "09:00", "10:00"),
        (lunch, "12:00", "13:00"),
        (cafe_a, "14:00", "15:00"),
        (cafe_b, "15:10", "16:10"),
        (dinner, "18:30", "19:30"),
    ]
    plan = ItineraryPlanResponse(
        itinerary_items=[
            dict(place_id=p.place_id, day_number=1, order_index=n, start_time=s, end_time=e)
            for n, (p, s, e) in enumerate(stops, 1)
        ]
    )
    service = GeminiService()
    monkeypatch.setattr(service, "_generate", AsyncMock(return_value=plan))
    result = await service.generate_itinerary(request, catalog)
    by_id = {p.place_id: p for p in catalog}
    assert len(result.itinerary_items) == 5
    assert_no_cafe_pair(result.itinerary_items, by_id)


async def test_fallback_schedule_keeps_one_cafe_per_session(catalog):
    for district in ("Quận 1", "Quận 3", "Quận 5"):
        request = TripGenerationRequest(
            **_generation_payload(
                places_per_day=6, districts=[district], preferences=["cafe"], day_end="22:00"
            )
        )
        result = await GeminiService().generate_itinerary(request, catalog)
        assert_no_cafe_pair(result.itinerary_items, {p.place_id: p for p in catalog})


# --- schema --------------------------------------------------------------------------------


def test_activity_slots_schema_limits():
    TripConceptRequest(**_concept_payload(days=2, activity_slots=TEMPLATE))
    too_many = [dict(day=None, session="afternoon", kind="cafe")] * 3
    with pytest.raises(ValidationError, match="tối đa 2"):
        TripConceptRequest(**_concept_payload(activity_slots=too_many))
    with pytest.raises(ValidationError, match="exceed trip days"):
        TripConceptRequest(
            **_concept_payload(days=1, activity_slots=[dict(day=2, session="morning", kind="park")])
        )
    with pytest.raises(ValidationError):
        TripConceptRequest(**_concept_payload(activity_slots=[dict(session="night", kind="park")]))
    with pytest.raises(ValidationError):
        TripConceptRequest(**_concept_payload(activity_slots=[{"session": "morning"}] * 61))
    # Three meals with places_per_day=3 used to fail; the slots decide the count now.
    meals = [dict(meal=m, want=True) for m in ("breakfast", "lunch", "dinner")]
    request = TripConceptRequest(
        **_concept_payload(meals=meals, day_start="06:30", activity_slots=TEMPLATE * 1)
    )
    assert len(request.slots_for_day(1)) == 4


async def test_night_slot_in_the_morning_is_rejected(client):
    payload = _concept_payload(activity_slots=[dict(day=None, session="morning", kind="night")])
    response = await client.post("/api/v1/ai/concept", json=payload)
    assert response.status_code == 422, response.text


# --- (b) kinds, sessions and opening hours --------------------------------------------------


async def test_each_slot_gets_its_kind_open_in_its_session(catalog):
    request = _slot_request()
    pool = GeminiService._apply_constraints(catalog, request)
    plan = plan_slots(request, pool)
    for choice in plan.choices:
        slot = choice.slot
        assert choice.candidates and len(choice.candidates) <= 5
        for place in choice.candidates:
            start, end = choice.times[place.place_id]
            assert slot.start <= start < end <= slot.end
            hours = opening_intervals(place.opening_hours)
            assert not hours or any(lo <= start and end <= hi for lo, hi in hours)
            if slot.meal:
                assert place.category == "food" and place_kind(place) != "dessert"
            else:
                assert place_kind(place) == slot.kind, (slot, place.place_name)
                assert session_ok(place, slot.session)
    result = await GeminiService().generate_itinerary(request, catalog)
    assert result.source == "fallback"
    items = result.itinerary_items
    assert len({i.place_id for i in items}) == len(items)
    by_id = {p.place_id: p for p in catalog}
    for day in (1, 2):
        rows = [i for i in items if i.day_number == day]
        assert [i.order_index for i in rows] == list(range(1, len(rows) + 1))
        kinds = [place_kind(by_id[i.place_id]) for i in rows if not i.meal]
        assert kinds == ["sightseeing", "cafe", "shopping", "night"]
        assert [i.meal for i in rows if i.meal] == ["lunch", "dinner"]
        starts = [i.start_time for i in rows]
        assert starts == sorted(starts)


async def test_day_override_replaces_the_template(catalog):
    slots = [*TEMPLATE, dict(day=2, session="morning", kind="park")]
    result = await GeminiService().generate_itinerary(_slot_request(slots), catalog)
    by_id = {p.place_id: p for p in catalog}
    day2 = [place_kind(by_id[i.place_id]) for i in result.itinerary_items if i.day_number == 2]
    assert [k for k in day2 if k] == ["park"]
    assert len([i for i in result.itinerary_items if i.day_number == 1]) == 6


async def test_any_slot_next_to_a_cafe_is_not_another_cafe(catalog):
    slots = [
        dict(day=None, session="afternoon", kind="cafe"),
        dict(day=None, session="afternoon", kind="any"),
    ]
    result = await GeminiService().generate_itinerary(
        _slot_request(slots, days=1, districts=["Quận 3"]), catalog
    )
    by_id = {p.place_id: p for p in catalog}
    afternoon = [by_id[i.place_id] for i in result.itinerary_items if not i.meal]
    assert [place_kind(p) for p in afternoon][0] == "cafe"
    assert type_key(afternoon[1]) != "cafe"


async def test_slot_outside_the_day_is_skipped(catalog):
    result = await GeminiService().generate_itinerary(
        _slot_request(days=1, day_end="17:00"), catalog
    )
    assert "[SLOT_SKIPPED]" in result.district_warning
    assert all(i.end_time <= "17:00" for i in result.itinerary_items)


# --- (e) fallback when a district has no venue of that kind ---------------------------------


async def test_cinema_slot_without_cinema_falls_back_to_any(catalog):
    with_cinema = {p.district for p in catalog if p.type_code == "cinema"}
    district = sorted({p.district for p in catalog} - with_cinema)[0]
    slots = [dict(day=None, session="afternoon", kind="cinema")]
    result = await GeminiService().generate_itinerary(
        _slot_request(slots, days=1, districts=[district]), catalog
    )
    assert "[SLOT_FALLBACK]" in result.district_warning
    visit = next(i for i in result.itinerary_items if not i.meal)
    assert visit.district == district


# --- (g) the AI only chooses among the candidates of the same slot --------------------------


async def test_ai_code_outside_the_slot_takes_the_top_candidate(catalog, monkeypatch):
    request = _slot_request(days=1, districts=["Quận 1"])
    service = GeminiService()
    plan = plan_slots(request, GeminiService._apply_constraints(catalog, request))
    places, prompt = GeminiService._slot_prompt(request, plan)
    assert "D1#1" in prompt and "two cafes" not in prompt
    code_of = {p.place_id: f"P{n}" for n, p in enumerate(places, 1)}
    # Activity slots only: meals may still move to a closer restaurant afterwards.
    a, b = [n for n, c in enumerate(plan.choices) if not c.slot.meal][:2]
    ids = plan.slot_ids()
    first, second = plan.choices[a], plan.choices[b]
    foreign = next(p for p in places if p.place_id not in {c.place_id for c in first.candidates})
    chosen = second.candidates[-1]
    reply = SlotPlanResponse(
        items=[
            dict(slot=ids[a], place_id=code_of[foreign.place_id], note="sai khung"),
            dict(slot=ids[b], place_id=code_of[chosen.place_id], note="Hợp  khẩu vị\n nhóm"),
        ]
    )
    monkeypatch.setattr(service, "_generate", AsyncMock(return_value=reply))
    result = await service.generate_itinerary(request, catalog)
    assert result.source == "gemini"
    items = result.itinerary_items
    assert items[a].place_id == first.candidates[0].place_id
    assert items[a].description != "sai khung"
    assert items[b].place_id == chosen.place_id
    assert items[b].description == "Hợp khẩu vị nhóm"
    assert (items[b].start_time, items[b].end_time) == tuple(
        f"{m // 60:02}:{m % 60:02}" for m in second.times[chosen.place_id]
    )


async def test_concept_prompt_gets_the_slot_summary(catalog, monkeypatch):
    request = TripConceptRequest(
        **_concept_payload(
            days=2,
            activity_slots=[*TEMPLATE, dict(day=2, session="morning", kind="park")],
        )
    )
    service = GeminiService()
    generate = AsyncMock(return_value=None)
    monkeypatch.setattr(service, "_generate", generate)
    await service.suggest_concept(request, catalog)
    prompt = generate.call_args.args[0]
    assert "afternoon cafe>shopping" in prompt and "D2: morning park" in prompt
    assert '"places_per_day"' not in prompt and '"pace"' not in prompt


# --- (f) availability for the form ----------------------------------------------------------


async def test_activity_availability_counts_kind_by_session(client, test_database):
    from app.db.models import Place

    _, sessions = test_database
    rows = [
        ("cafe", "cafe", '["morning", "afternoon", "evening", "night"]', "Quận 1", 4.5),
        ("bar", "entertainment", '["evening", "night"]', "Quận 1", 4.5),
        ("cinema", "entertainment", '["afternoon", "evening"]', "Quận 3", 4.5),
        ("low", "cafe", '["morning"]', "Quận 1", 3.0),
    ]
    types = {"cafe": "cafe", "bar": "bar_pub", "cinema": "cinema", "low": "cafe"}
    async with sessions() as session:
        for name, category, best, district, rating in rows:
            session.add(
                Place(
                    id=f"av-{name}",
                    name=name,
                    address="1 Test",
                    district=district,
                    latitude=10.77,
                    longitude=106.69,
                    category=category,
                    type_code=types[name],
                    best_times=best,
                    average_rating=rating,
                )
            )
        await session.commit()
    response = await client.get(
        "/api/v1/places/activity-availability", params={"districts": "Quận 1"}
    )
    assert response.status_code == 200, response.text
    kinds = response.json()["kinds"]
    assert set(kinds) == set(CONCRETE_KINDS) and len(kinds) == 8
    assert kinds["cafe"] == {"morning": 1, "afternoon": 1, "evening": 1}
    assert kinds["night"] == {"morning": 0, "afternoon": 0, "evening": 1}
    assert kinds["cinema"] == {"morning": 0, "afternoon": 0, "evening": 0}
    city = (await client.get("/api/v1/places/activity-availability")).json()["kinds"]
    assert city["cinema"] == {"morning": 0, "afternoon": 1, "evening": 1}

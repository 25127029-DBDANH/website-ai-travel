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
from app.services.activity_kinds import CONCRETE_KINDS, matches_kind, session_ok
from app.services.adaptive_alternatives import find_alternatives
from app.services.gemini_service import GeminiService, _shortlist_places
from app.services.meal_planning import (
    Stop,
    food_diet_ok,
    ground_slot_plan,
    meal_sessions,
    opening_intervals,
    place_kind,
    plan_slots,
    rhythm_conflicts,
    schedule_slots,
    swap_candidates,
    swap_target,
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
    day2 = [
        place_kind(by_id[i.place_id])
        for i in result.itinerary_items
        if i.day_number == 2 and not i.meal
    ]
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
        ("eat", "food", '["afternoon", "night"]', "Quận 1", 4.5),
        ("restaurant", "food", '["morning"]', "Quận 1", 4.5),
        ("low", "cafe", '["morning"]', "Quận 1", 3.0),
    ]
    types = {"cafe": "cafe", "bar": "bar_pub", "cinema": "cinema", "low": "cafe"}
    types.update(eat="eatery", restaurant="restaurant")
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
    assert set(kinds) == set(CONCRETE_KINDS) and len(kinds) == 9
    assert kinds["food"] == {"morning": 1, "afternoon": 1, "evening": 1}
    assert kinds["cafe"] == {"morning": 1, "afternoon": 1, "evening": 1}
    assert kinds["night"] == {"morning": 0, "afternoon": 0, "evening": 1}
    assert kinds["cinema"] == {"morning": 0, "afternoon": 0, "evening": 0}
    city = (await client.get("/api/v1/places/activity-availability")).json()["kinds"]
    assert city["cinema"] == {"morning": 0, "afternoon": 1, "evening": 1}


@pytest.mark.parametrize("use_ai", [False, True], ids=["fallback", "mock-ai"])
async def test_three_food_visits_are_additional_to_all_nine_meals(catalog, monkeypatch, use_ai):
    slots = [
        dict(day=d, session=s, kind="food")
        for d, s in enumerate(("morning", "afternoon", "evening"), 1)
    ]
    slots.append(dict(day=3, session="evening", kind="any"))
    request = _slot_request(
        slots,
        days=3,
        day_start="06:30",
        day_end="23:00",
        districts=["Quận 1", "Quận 3"],
        avoid_districts=["Quận 3"],
        budget=6_000_000,
        member_count=1,
    )
    service = GeminiService()
    pool = service._apply_constraints(catalog, request)
    plan = plan_slots(request, pool)
    places, _ = service._slot_prompt(request, plan)
    codes = {p.place_id: f"P{i}" for i, p in enumerate(places, 1)}
    reply = SlotPlanResponse(
        items=[
            dict(slot=slot_id, place_id=codes[c.candidates[-1].place_id], note="Gợi ý từ catalog.")
            for slot_id, c in zip(plan.slot_ids(), plan.choices, strict=True)
        ]
    )
    generate = AsyncMock(return_value=reply if use_ai else None)
    monkeypatch.setattr(service, "_generate", generate)
    result = await service.generate_itinerary(request, catalog)
    assert result.source == ("gemini" if use_ai else "fallback")
    assert result.total_estimated <= request.budget
    by_id = {p.place_id: p for p in catalog}
    items = result.itinerary_items
    assert len(items) == len({i.place_id for i in items}) == 13
    for day, session in enumerate(("morning", "afternoon", "evening"), 1):
        rows = [i for i in items if i.day_number == day]
        assert [i.meal for i in rows if i.meal] == ["breakfast", "lunch", "dinner"]
        (food,) = [i for i in rows if not i.meal and place_kind(by_id[i.place_id]) == "food"]
        place = by_id[food.place_id]
        assert food.district == "Quận 1" and not food.is_lunch
        assert place.type_code in ("eatery", "restaurant") and session_ok(place, session)
        assert not matches_kind(place, "any")
        hours = opening_intervals(place.opening_hours)
        assert not hours or any(
            a <= _minutes(food.start_time) < _minutes(food.end_time) <= b for a, b in hours
        )
        assert (
            meal_sessions([(_minutes(i.start_time), i.meal) for i in rows])[rows.index(food)]
            == session
        )
        if day == 3:
            assert rows[-1] == food and not rows[-2].meal
    generate.assert_awaited_once()


async def test_food_visits_respect_diet_even_with_budget_replacements(catalog, monkeypatch):
    request = _slot_request(
        [dict(session="afternoon", kind="food")],
        days=1,
        member_count=1,
        districts=["Quận 1"],
        dietary=["vegetarian"],
        budget=300_000,
    )
    service = GeminiService()
    monkeypatch.setattr(service, "_generate", AsyncMock(return_value=None))
    result = await service.generate_itinerary(request, catalog)
    assert result.total_estimated <= request.budget
    assert len(result.itinerary_items) == 3
    for item in result.itinerary_items:
        place = next(p for p in catalog if p.place_id == item.place_id)
        assert food_diet_ok(place, ["vegetarian"])
    (visit,) = [i for i in result.itinerary_items if not i.meal]
    assert visit.type_code in ("eatery", "restaurant")


async def test_food_slot_falls_back_before_consuming_only_dinner(catalog, monkeypatch):
    request = _slot_request(
        [dict(session="afternoon", kind="food")],
        days=1,
        districts=["Quận 1"],
        meals=[dict(meal="dinner", want=True)],
    )
    pool = [p for p in catalog if p.district == "Quận 1" and matches_kind(p, "park")]
    only_food = next(p for p in catalog if p.district == "Quận 1" and matches_kind(p, "food"))
    pool.append(only_food.model_copy(update={"opening_hours": [], "best_times": []}))
    service = GeminiService()
    monkeypatch.setattr(service, "_generate", AsyncMock(return_value=None))
    result = await service.generate_itinerary(request, pool)
    assert "[SLOT_FALLBACK]" in result.district_warning
    visit, meal = result.itinerary_items
    assert visit.meal is None and visit.type_code == "park"
    assert meal.meal == "dinner" and meal.place_id == only_food.place_id


def test_food_filters_best_times_diet_and_avoids_nearest_meal_cuisine(catalog):
    base = next(p for p in catalog if p.type_code == "eatery" and p.district == "Quận 1")

    def venue(pid, cuisine, times, tags):
        return base.model_copy(
            update=dict(
                place_id=pid,
                place_name=pid,
                cuisine_code=cuisine,
                best_times=times,
                tags=tags,
                opening_hours=[],
                brand=None,
            )
        )

    dinner = venue("dinner", "vn", ["evening"], ["Halal"])
    different = venue("z-other", "western", ["afternoon"], ["Halal"])
    pool = [
        dinner,
        different,
        venue("same", "vn", ["afternoon"], ["Halal"]),
        venue("wrong-diet", "western", ["afternoon"], []),
        venue("wrong-time", "western", ["morning"], ["Halal"]),
    ]
    request = _slot_request(
        [dict(session="afternoon", kind="food")],
        days=1,
        districts=["Quận 1"],
        dietary=["halal"],
        must_visit_ids=["dinner"],
        meals=[dict(meal="dinner", want=True)],
    )
    plan = plan_slots(request, pool)
    visit, meal = plan.choices
    assert meal.candidates[0].place_id == "dinner"
    assert [p.place_id for p in visit.candidates] == ["z-other", "same"]

    result = ground_slot_plan(plan, {0: ("same", "duplicate cuisine")}, request)
    assert result.itinerary_items[0].place_id == "z-other"


@pytest.mark.parametrize(
    "diet", ["vegetarian", "vegan", "halal", "no_seafood", "no_spicy", "nut_allergy"]
)
def test_food_activity_never_costs_a_main_meal_for_any_diet(catalog, diet):
    request = _slot_request([dict(session="afternoon", kind="food")], dietary=[diet])
    items = schedule_slots(request, catalog).itinerary_items

    assert [i.meal for i in items if i.meal] == ["lunch", "dinner"] * 2
    visits = [i for i in items if i.activity_kind == "food"]
    if diet in ("no_seafood", "no_spicy"):
        assert len(visits) == 2
    if diet == "no_seafood":
        assert all(i.cuisine_code != "seafood" for i in items)


def test_generated_food_visit_has_restaurant_swaps_and_indoor_rain_options(catalog):
    request = _slot_request([dict(session="afternoon", kind="food")], days=1, districts=["Quận 1"])

    items = schedule_slots(request, catalog).itinerary_items
    visit = next(i for i in items if not i.meal)
    place = next(p for p in catalog if p.place_id == visit.place_id)
    target = swap_target(
        place,
        meal=visit.meal,
        start=visit.start_time,
        end=visit.end_time,
        food_activity=visit.activity_kind == "food",
    )
    assert target.meal is None
    used = {i.place_id for i in items}
    swaps = swap_candidates(target, catalog, used=used)
    assert swaps and all(matches_kind(p, "food") and p.place_id not in used for p in swaps)
    rain = find_alternatives("rain", [i.model_dump() for i in items], 1, visit.order_index, catalog)
    assert rain and all(
        a.match in ("type", "kind")
        and matches_kind(a.place, "food")
        and a.place.is_indoor
        and a.place.place_id not in used
        for a in rain
    )


def test_food_is_an_activity_even_if_only_open_during_a_declined_meal(catalog):
    request = _slot_request(
        [dict(session="morning", kind="food")],
        days=1,
        districts=["Quận 1"],
        day_start="11:00",
        day_end="15:00",
        meals=[dict(meal="lunch", want=False)],
    )
    result = schedule_slots(request, catalog)
    (visit,) = result.itinerary_items
    assert visit.activity_kind == "food" and visit.meal is None and not visit.is_lunch
    assert "11:00" <= visit.start_time < visit.end_time <= "12:00"
    assert visit.type_code in ("eatery", "restaurant")
    assert not result.district_warning


async def test_food_activity_11_to_12_preserves_role_across_all_paths_while_legacy_infers_lunch(
    authenticated_client, test_database, catalog, monkeypatch
):
    import importlib
    import json

    from sqlalchemy import select

    from app.api.v1.endpoints import ai as ai_endpoint
    from app.db.models import Place, Trip
    from app.schemas.ai import SwapPicksResponse

    request = _slot_request(
        [dict(session="morning", kind="food")],
        days=1,
        districts=["Quận 1"],
        day_start="11:00",
        day_end="15:00",
        meals=[dict(meal="lunch", want=False)],
    )
    (visit,) = schedule_slots(request, catalog).itinerary_items
    assert visit.activity_kind == "food" and visit.meal is None and not visit.is_lunch
    assert "11:00" <= visit.start_time < visit.end_time <= "12:00"

    base_place = next(p for p in catalog if p.place_id == visit.place_id)
    non_lunch_food = base_place.model_copy(
        update=dict(
            place_id="q1-morning-eatery",
            place_name="Quán Sáng Muộn Q1",
            type_code="eatery",
            category="food",
            is_indoor=True,
            opening_hours=["08:00 - 22:00"],
            best_times=["morning", "evening"],
            meal_roles=["breakfast", "dinner"],
            estimated_cost=max(10_000, visit.estimated_cost - 20_000),
            brand=None,
        )
    )
    lunch_restaurant = base_place.model_copy(
        update=dict(
            place_id="q1-lunch-rest",
            place_name="Nhà Hàng Trưa Q1",
            type_code="restaurant",
            category="food",
            is_indoor=True,
            opening_hours=["10:00 - 22:00"],
            best_times=["morning", "afternoon", "evening"],
            meal_roles=["lunch", "dinner"],
            estimated_cost=visit.estimated_cost + 30_000,
            brand=None,
        )
    )
    lunch_eatery = base_place.model_copy(
        update=dict(
            place_id="q1-lunch-eatery",
            place_name="Quán Trưa Q1",
            type_code="eatery",
            category="food",
            is_indoor=True,
            opening_hours=["10:00 - 22:00"],
            best_times=["morning", "afternoon"],
            meal_roles=["lunch"],
            estimated_cost=visit.estimated_cost + 10_000,
            brand=None,
        )
    )
    indoor_museum = base_place.model_copy(
        update=dict(
            place_id="q1-museum",
            place_name="Bảo Tàng Q1",
            type_code="museum",
            category="culture",
            is_indoor=True,
            opening_hours=["08:00 - 17:00"],
            best_times=["morning", "afternoon"],
            meal_roles=[],
            brand=None,
        )
    )
    test_pool = [
        base_place.model_copy(update=dict(opening_hours=["08:00 - 22:00"], is_indoor=False)),
        non_lunch_food,
        lunch_restaurant,
        lunch_eatery,
        indoor_museum,
    ]

    _, sessions = test_database
    async with sessions() as session:
        for p in test_pool:
            session.add(
                Place(
                    id=p.place_id,
                    name=p.place_name,
                    address=p.address or "1 Lê Lợi",
                    district=p.district,
                    latitude=p.latitude,
                    longitude=p.longitude,
                    category=p.category,
                    type_code=p.type_code,
                    is_indoor=p.is_indoor,
                    open_time="08:00",
                    close_time="22:00",
                    best_times=json.dumps(p.best_times or []),
                    meal_roles=json.dumps(p.meal_roles) if p.meal_roles else None,
                    entry_fee_vnd=p.estimated_cost,
                    average_rating=4.6,
                    is_active=True,
                )
            )
        await session.commit()

    application = importlib.import_module("main").app
    prev_service = getattr(application.state, "gemini_service", None)
    application.state.gemini_service = GeminiService(api_key=None)
    monkeypatch.setattr(ai_endpoint, "_load_catalog", AsyncMock(return_value=test_pool))
    prompts: list[str] = []

    async def fake_swap_ai(prompt: str, model, **_):
        prompts.append(prompt)
        line = next(ln for ln in prompt.splitlines() if ln.strip().startswith("S1 "))
        codes = line.split(": ", 1)[1].split()
        return SwapPicksResponse.model_validate(
            {
                "stops": [
                    {"stop": "S1", "options": [{"id": c, "why": f"Chọn {c}"} for c in codes[:3]]}
                ]
            }
        )

    monkeypatch.setattr(GeminiService, "_generate", AsyncMock(side_effect=fake_swap_ai))

    try:

        def assert_food_activity(stop: dict) -> None:
            assert stop.get("activity_kind") == "food"
            assert stop.get("meal") is None
            assert stop.get("is_lunch") is False

        stored_visit = {**visit.model_dump(mode="json"), "is_indoor": False}
        # 1. Lưu + Đọc lại
        created = await authenticated_client.post(
            "/api/v1/trips/",
            json={
                "title": "Ẩm thực 11h",
                "days": 1,
                "budget": 2_000_000,
                "itinerary_items": [stored_visit],
            },
        )
        assert created.status_code == 201, created.text
        trip_id = created.json()["id"]

        loaded = await authenticated_client.get(f"/api/v1/trips/{trip_id}")
        assert loaded.status_code == 200
        loaded_stop = loaded.json()["itinerary_items"][0]
        assert_food_activity(loaded_stop)

        # 2. Link chia sẻ
        share_res = await authenticated_client.post(f"/api/v1/trips/{trip_id}/share")
        assert share_res.status_code == 200
        token = share_res.json()["token"]
        shared = await authenticated_client.get(f"/api/v1/trips/shared/{token}")
        assert shared.status_code == 200
        assert_food_activity(shared.json()["itinerary_items"][0])

        # 3. Clone trực tiếp & Clone từ link chia sẻ
        for clone_url in (f"/api/v1/trips/{trip_id}/clone", f"/api/v1/trips/shared/{token}/clone"):
            cloned = await authenticated_client.post(clone_url)
            assert cloned.status_code == 200, cloned.text
            cloned_detail = await authenticated_client.get(f"/api/v1/trips/{cloned.json()['id']}")
            assert cloned_detail.status_code == 200
            assert_food_activity(cloned_detail.json()["itinerary_items"][0])

        # 4. Tải sẵn lựa chọn thay thế (swap-prefetch)
        prefetched = await authenticated_client.post(
            "/api/v1/ai/swap-prefetch", json={"trip_id": trip_id}
        )
        assert prefetched.status_code == 200, prefetched.text
        s1_line = next(ln for ln in prompts[-1].splitlines() if ln.strip().startswith("S1 "))
        assert " · lunch · " not in s1_line
        pf_alts = prefetched.json()["items"][0]["alternatives"]
        assert {a["place_id"] for a in pf_alts} <= {
            "q1-morning-eatery",
            "q1-lunch-rest",
            "q1-lunch-eatery",
        }
        assert "q1-morning-eatery" in {a["place_id"] for a in pf_alts}
        async with sessions() as session:
            trip_row = await session.scalar(select(Trip).where(Trip.id == trip_id))
            cache_stop = json.loads(trip_row.swap_options_json)["stops"][visit.place_id]
        assert cache_stop["meal"] is None

        # 5. Đổi quán trực tiếp (/ai/swap + PUT /trips/{id})
        direct_swap = await authenticated_client.post(
            "/api/v1/ai/swap", json={"trip_id": trip_id, "current_item": loaded_stop}
        )
        assert direct_swap.status_code == 200, direct_swap.text
        s1_swap_line = next(ln for ln in prompts[-1].splitlines() if ln.strip().startswith("S1 "))
        assert " · lunch · " not in s1_swap_line
        chosen_swap = direct_swap.json()["alternatives"][0]
        assert chosen_swap["category"] == "food"
        swapped_item = {
            **loaded_stop,
            "place_id": chosen_swap["place_id"],
            "place_name": chosen_swap["place_name"],
        }
        updated = await authenticated_client.put(
            f"/api/v1/trips/{trip_id}", json={"itinerary_items": [swapped_item]}
        )
        assert updated.status_code == 200, updated.text
        reloaded = await authenticated_client.get(f"/api/v1/trips/{trip_id}")
        assert_food_activity(reloaded.json()["itinerary_items"][0])

        # 6. Trời mưa (/transit/alternatives payload như client + /transit/adapt)
        client_alt_item = {
            k: loaded_stop[k]
            for k in (
                "day_number",
                "order_index",
                "place_id",
                "place_name",
                "category",
                "district",
                "latitude",
                "longitude",
                "start_time",
                "end_time",
                "time_slot",
                "estimated_cost",
                "is_indoor",
                "visited",
                "is_lunch",
                "activity_kind",
            )
            if k in loaded_stop and loaded_stop[k] is not None
        }
        rain_alts = await authenticated_client.post(
            "/api/v1/transit/alternatives",
            json={
                "mode": "rain",
                "day_number": 1,
                "target_order_index": 1,
                "items": [client_alt_item],
            },
        )
        assert rain_alts.status_code == 200, rain_alts.text
        rain_options = rain_alts.json()["targets"][0]["alternatives"]
        assert rain_options
        assert all(
            a["is_indoor"] and a["match"] in ("type", "kind") and a["category"] == "food"
            for a in rain_options
        )
        assert "q1-morning-eatery" in {a["place_id"] for a in rain_options}

        adapted = await authenticated_client.post(
            "/api/v1/transit/adapt",
            json={
                "items": [loaded_stop],
                "day_number": 1,
                "is_raining": True,
                "replace_outdoor": False,
            },
        )
        assert adapted.status_code == 200, adapted.text
        assert_food_activity(adapted.json()["items"][0])

        # 7. Chuyến cũ không có activity_kind lẫn meal vẫn suy bữa trưa từ khung giờ 11:00–12:00
        legacy_stop = {
            k: v for k, v in stored_visit.items() if k not in ("activity_kind", "meal", "is_lunch")
        }
        legacy_created = await authenticated_client.post(
            "/api/v1/trips/",
            json={
                "title": "Chuyến cũ 11h",
                "days": 1,
                "budget": 2_000_000,
                "itinerary_items": [legacy_stop],
            },
        )
        assert legacy_created.status_code == 201
        legacy_id = legacy_created.json()["id"]
        legacy_loaded = (await authenticated_client.get(f"/api/v1/trips/{legacy_id}")).json()[
            "itinerary_items"
        ][0]
        assert legacy_loaded["meal"] == "lunch" and legacy_loaded["is_lunch"] is True

        legacy_share = (await authenticated_client.post(f"/api/v1/trips/{legacy_id}/share")).json()[
            "token"
        ]
        legacy_public = (
            await authenticated_client.get(f"/api/v1/trips/shared/{legacy_share}")
        ).json()["itinerary_items"][0]
        assert legacy_public["meal"] == "lunch" and legacy_public["is_lunch"] is True

        legacy_pf = await authenticated_client.post(
            "/api/v1/ai/swap-prefetch", json={"trip_id": legacy_id}
        )
        assert legacy_pf.status_code == 200
        legacy_pf_ids = {a["place_id"] for a in legacy_pf.json()["items"][0]["alternatives"]}
        assert "q1-morning-eatery" not in legacy_pf_ids
        async with sessions() as session:
            legacy_row = await session.scalar(select(Trip).where(Trip.id == legacy_id))
            legacy_cache = json.loads(legacy_row.swap_options_json)["stops"][visit.place_id]
        assert legacy_cache["meal"] == "lunch"

        legacy_rain = await authenticated_client.post(
            "/api/v1/transit/alternatives",
            json={"mode": "rain", "day_number": 1, "target_order_index": 1, "items": [legacy_stop]},
        )
        assert legacy_rain.status_code == 200
        legacy_rain_opts = legacy_rain.json()["targets"][0]["alternatives"]
        assert legacy_rain_opts and all(a["match"] == "meal" for a in legacy_rain_opts)
        assert "q1-morning-eatery" not in {a["place_id"] for a in legacy_rain_opts}
    finally:
        application.state.gemini_service = prev_service


# --- A district per session -------------------------------------------------------------


def _at(session, district, day=None):
    return dict(day=day, session=session, district=district)


FOUR_DISTRICTS = ["Quận 1", "Quận 3", "Quận 5", "Quận 10"]
THREE_SESSIONS = [
    _at("morning", "Quận 3"),
    _at("afternoon", "Quận 5"),
    _at("evening", "Quận 10"),
]
SESSION_OF_MEAL = {"breakfast": "morning", "lunch": "afternoon", "dinner": "evening"}


def _districts_by_session(plan):
    """(day, session) -> districts of every candidate the AI may pick there."""
    result = {}
    for choice in plan.choices:
        slot = choice.slot
        session = SESSION_OF_MEAL[slot.meal.meal] if slot.meal else slot.session
        result.setdefault((slot.day, session), set()).update(p.district for p in choice.candidates)
    return result


@pytest.mark.parametrize("days", [1, 3])
def test_every_session_stays_in_its_chosen_district(catalog, days):
    request = _slot_request(days=days, districts=FOUR_DISTRICTS, session_districts=THREE_SESSIONS)
    found = _districts_by_session(plan_slots(request, catalog))
    for day in range(1, days + 1):
        assert found[(day, "morning")] == {"Quận 3"}
        assert found[(day, "afternoon")] == {"Quận 5"}
        assert found[(day, "evening")] == {"Quận 10"}


def test_food_activity_follows_the_session_district(catalog):
    slots = [dict(day=None, session="afternoon", kind="food")]
    request = _slot_request(
        slots=slots, days=1, districts=FOUR_DISTRICTS, session_districts=THREE_SESSIONS
    )
    plan = plan_slots(request, catalog)
    food = next(c for c in plan.choices if c.kind == "food")
    assert {p.district for p in food.candidates} == {"Quận 5"}


def test_day_row_replaces_the_every_day_row_and_null_frees_the_session():
    request = _slot_request(
        days=3,
        districts=FOUR_DISTRICTS,
        session_districts=[
            _at("morning", "Quận 3"),
            _at("morning", "Quận 5", day=2),
            _at("morning", None, day=3),
        ],
    )
    assert [request.session_district(d, "morning") for d in (1, 2, 3)] == ["Quận 3", "Quận 5", None]
    assert request.session_district(1, "evening") is None


def test_sessions_left_open_use_the_other_districts(catalog):
    request = _slot_request(
        days=1, districts=FOUR_DISTRICTS, session_districts=[_at("morning", "Quận 3")]
    )
    plan = plan_slots(request, catalog)
    assert _districts_by_session(plan)[(1, "morning")] == {"Quận 3"}
    later = [c for c in plan.choices if c.slot.start >= 11 * 60]
    assert later and "Quận 3" not in {c.candidates[0].district for c in later}


def test_the_meal_own_district_wins_over_the_session(catalog):
    lunch = dict(meal="lunch", want=True, cuisine="any", area="district", district="Quận 1")
    request = _slot_request(
        days=1, districts=FOUR_DISTRICTS, meals=[lunch], session_districts=THREE_SESSIONS
    )
    plan = plan_slots(request, catalog)
    meal = next(c for c in plan.choices if c.slot.meal)
    cafe = next(c for c in plan.choices if c.kind == "cafe")
    assert {p.district for p in meal.candidates} == {"Quận 1"}
    assert {p.district for p in cafe.candidates} == {"Quận 5"}


def test_a_district_that_runs_out_moves_the_stop_and_says_so(catalog):
    few = [p for p in catalog if p.district != "Quận 5"]
    few += [p for p in catalog if p.district == "Quận 5" and p.category == "food"][:1]
    request = _slot_request(days=2, districts=FOUR_DISTRICTS, session_districts=THREE_SESSIONS)
    plan = plan_slots(request, few)
    assert any("Quận 5 không còn điểm phù hợp" in text for text in plan.warnings)
    lunches = [c for c in plan.choices if c.slot.meal and c.slot.meal.meal == "lunch"]
    assert len(lunches) == 2


def test_session_districts_are_validated():
    for rows in (
        [_at("morning", "Quận 11")],
        [_at("morning", "Quận 3"), _at("morning", "Quận 5")],
        [_at("morning", "Quận 3", day=3)],
    ):
        with pytest.raises(ValidationError):
            _slot_request(days=2, districts=FOUR_DISTRICTS, session_districts=rows)
    with pytest.raises(ValidationError):
        _slot_request(
            districts=FOUR_DISTRICTS,
            avoid_districts=["Quận 3"],
            session_districts=[_at("morning", "Quận 3")],
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("budget", [6_000_000, 700_000])
async def test_budget_repair_keeps_the_session_districts(catalog, budget):
    service = GeminiService(api_key="")
    request = _slot_request(
        days=2, districts=FOUR_DISTRICTS, session_districts=THREE_SESSIONS, budget=budget
    )
    result = await service.generate_itinerary(request, catalog)
    warning = result.district_warning or ""
    assert "[DISTRICT_COVERAGE]" not in warning
    if "[DISTRICT_BUDGET]" in warning:
        return  # the traveler is told which district was left out
    for day in (1, 2):
        rows = [i for i in result.itinerary_items if i.day_number == day]
        sessions = meal_sessions([(_minutes(i.start_time), i.meal) for i in rows])
        wanted = {"morning": "Quận 3", "afternoon": "Quận 5", "evening": "Quận 10"}
        assert [i.district for i in rows] == [wanted[s] for s in sessions]


@pytest.mark.asyncio
async def test_concept_prompt_names_the_session_districts(catalog):
    service = GeminiService(api_key="")
    service._generate = AsyncMock(return_value=None)
    request = _slot_request(days=1, districts=FOUR_DISTRICTS, session_districts=THREE_SESSIONS)
    await service.suggest_concept(request, catalog)
    assert "all days morning: Quận 3" in service._generate.await_args.args[0]

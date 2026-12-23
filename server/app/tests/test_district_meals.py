from collections import Counter
from itertools import combinations, product

import pytest

from app.schemas.ai import TripGenerationRequest
from app.services.gemini_service import GeminiService
from app.tests.test_ai import _generation_payload, _load_real_hcmc_catalog


@pytest.fixture(scope="module")
def catalog():
    return _load_real_hcmc_catalog()


def assert_no_dessert_meals(items, catalog=()):
    """Ice cream, chè, milk tea and bakeries are snacks, never a main meal."""
    from app.services.meal_planning import is_dessert

    by_id = {p.place_id: p for p in catalog}
    for item in items:
        if isinstance(item, dict):
            if item["meal"]:
                assert not is_dessert(by_id[item["place_id"]]), item["place_name"]
        elif item.meal:
            assert not is_dessert(item), item.place_name


@pytest.mark.parametrize(
    "district,pace,count",
    list(product((1, 3, 5, 10, 11), ("relaxed", "moderate", "packed"), range(3, 7))),
)
async def test_default_meals_on_reviewed_catalog(catalog, district, pace, count):
    area = f"Quận {district}"
    req = TripGenerationRequest(
        **_generation_payload(places_per_day=count, districts=[area], pace=pace)
    )
    result = await GeminiService().generate_itinerary(req, catalog)
    items = result.itinerary_items
    assert len({p.place_id for p in items}) == count
    assert {p.district for p in items} == {area}
    assert result.district_warning is None
    assert Counter(i.meal for i in items if i.meal) == {"lunch": 1, "dinner": 1}
    assert_no_dessert_meals(items)
    assert any(p.category not in {"food", "cafe"} for p in items)
    assert sum(p.category == "cafe" for p in items) <= 2
    for item in items:
        assert item.is_lunch == (item.meal == "lunch")
        if item.meal:
            low, high = {"lunch": ("11:00", "13:30"), "dinner": ("17:30", "20:00")}[item.meal]
            assert item.category == "food" and low <= item.start_time <= high


@pytest.mark.parametrize("source", ["gemini", "fallback"])
@pytest.mark.usefixtures("fake_ai_uses_place_ids")
async def test_two_districts_and_chinese_lunch(catalog, source, monkeypatch):
    from unittest.mock import AsyncMock

    from app.schemas.ai import ItineraryPlanResponse

    areas = ["Quận 10", "Quận 5"]
    req = TripGenerationRequest(
        **_generation_payload(
            districts=areas,
            places_per_day=5,
            day_start="08:00",
            day_end="21:00",
            meals=[
                dict(
                    meal="lunch", want=True, cuisine="chinese", area="district", district="Quận 5"
                ),
                dict(meal="dinner", want=True),
            ],
        )
    )
    service = GeminiService()
    if source == "gemini":
        from app.services.gemini_service import _shortlist_places

        cafes = [p for p in _shortlist_places(req, catalog, limit=40) if p.category == "cafe"]
        all_cafes = ItineraryPlanResponse(
            itinerary_items=[
                dict(
                    place_id=cafes[i % len(cafes)].place_id,
                    day_number=1,
                    order_index=i + 1,
                    start_time="12:00",
                    end_time="13:00",
                )
                for i in range(5)
            ]
        )
        monkeypatch.setattr(service, "_generate", AsyncMock(return_value=all_cafes))
    result = await service.generate_itinerary(req, catalog)
    assert result.source == source
    assert result.meal_warning is result.district_warning is None
    items = result.itinerary_items
    # T-126c: one day can reach both chosen districts with a single switch.
    assert {p.district for p in items} == set(areas)
    assert_district_blocks([p.district for p in items])
    assert_no_dessert_meals(items)
    lunch, dinner = [p for p in items if p.meal]
    assert lunch.meal == "lunch" and lunch.district == "Quận 5"
    assert "11:00" <= lunch.start_time <= "13:30" and lunch.category == "food"
    assert any(
        k in t.lower()
        for k in ("người hoa", "chợ lớn", "chinese", "cantonese", "dim sum", "taiwanese")
        for t in lunch.tags
    )
    assert dinner.meal == "dinner" and "17:30" <= dinner.start_time <= "20:00"
    assert sum(p.category == "cafe" for p in items) <= 2
    assert any(p.category not in {"food", "cafe"} for p in items)
    assert len({p.place_id for p in items}) == 5


async def test_meals_by_day_overlap_and_declined_lunch(catalog):
    req = TripGenerationRequest(
        **_generation_payload(
            days=2,
            places_per_day=4,
            day_start="08:00",
            day_end="21:00",
            day_schedules=[dict(day_number=2, day_start="13:00", day_end="18:00")],
            meals=[dict(meal="lunch", want=False), dict(meal="dinner", want=True)],
        )
    )
    result = await GeminiService().generate_itinerary(req, catalog)
    meals = [(p.day_number, p.meal) for p in result.itinerary_items if p.meal]
    assert meals == [(1, "dinner")]
    assert_no_dessert_meals(result.itinerary_items)
    for p in result.itinerary_items:
        assert p.category != "food" or not "11:00" <= p.start_time <= "13:30"
        if p.day_number == 2:
            assert "13:00" <= p.start_time < p.end_time <= "18:00"
            assert p.category != "food" or not "17:30" <= p.start_time <= "20:00"


async def test_all_default_meals_for_long_day(catalog):
    req = TripGenerationRequest(
        **_generation_payload(places_per_day=4, day_start="08:00", day_end="21:00")
    )
    items = (await GeminiService().generate_itinerary(req, catalog)).itinerary_items
    assert [p.meal for p in items if p.meal] == ["breakfast", "lunch", "dinner"]
    assert "08:00" <= items[0].start_time <= "09:00"
    assert_no_dessert_meals(items)


@pytest.mark.parametrize(
    "cuisine,tag",
    [
        ("vietnamese", "Pho restaurant"),
        ("chinese", "ẩm thực người Hoa"),
        ("asian", "Sushi restaurant"),
        ("western", "Italian restaurant"),
        ("vegetarian", "Vegetarian restaurant"),
        ("seafood_hotpot", "Hot pot restaurant"),
    ],
)
def test_cuisine_tags(catalog, cuisine, tag):
    from app.services.meal_planning import matches_cuisine

    # Unlabelled place (T-171b): no taxonomy codes, so the regex fallback decides.
    food = catalog[0].model_copy(
        update={"category": "food", "tags": [tag], "type_code": None, "cuisine_code": None}
    )
    assert matches_cuisine(food, cuisine)
    assert matches_cuisine(food, "any")
    assert not matches_cuisine(food.model_copy(update={"tags": []}), cuisine)


@pytest.mark.parametrize(
    "cuisine,code",
    [
        ("vietnamese", "vn_south"),
        ("chinese", "cantonese"),
        ("asian", "japanese"),
        ("western", "western"),
        ("vegetarian", "vegetarian"),
        ("seafood_hotpot", "seafood"),
    ],
)
def test_cuisine_codes_for_labelled_places(catalog, cuisine, code):
    from app.services.meal_planning import CUISINE_TAGS, matches_cuisine

    # Same idea as the two regex tests above, through codes: a labelled place matches
    # its cuisine_code and ignores words in its name or tags.
    food = catalog[0].model_copy(
        update=dict(
            category="food",
            place_name="Quán thử Pho Pasta",
            tags=["Pho restaurant", "Sushi restaurant"],
            type_code="restaurant",
            cuisine_code=code,
        )
    )
    assert {c for c in CUISINE_TAGS if matches_cuisine(food, c)} == {cuisine}
    assert matches_cuisine(food, "any")
    assert not matches_cuisine(food.model_copy(update={"cuisine_code": None}), cuisine)


async def test_expand_by_centroid_and_warn_for_unavailable_cuisine(catalog):
    template = catalog[0]
    rows = [
        ("visit", "Quận 5", "culture", 0),
        ("lunch", "Quận 5", "food", 0),
        ("near", "Quận 10", "food", 0.01),
        ("far", "Quận 1", "food", 0.1),
        ("avoided", "Quận 3", "food", 0.001),
    ]
    places = [
        template.model_copy(
            update=dict(
                place_id=pid,
                district=d,
                category=c,
                latitude=10.7 + offset,
                opening_hours=[],
                tags=[],
                brand=None,  # T-174: distinct synthetic places, not branches of one chain
            )
        )
        for pid, d, c, offset in rows
    ]
    req = TripGenerationRequest(
        **_generation_payload(
            districts=["Quận 5"],
            avoid_districts=["Quận 3"],
            must_visit_ids=["avoided"],
            meals=[
                dict(
                    meal="lunch",
                    want=True,
                    cuisine="vegetarian",
                    area="district",
                    district="Quận 5",
                ),
                dict(meal="dinner", want=True),
            ],
        )
    )
    result = await GeminiService().generate_itinerary(req, places)
    assert {p.place_id for p in result.itinerary_items} == {"visit", "lunch", "near"}
    assert_no_dessert_meals(result.itinerary_items)
    assert (
        result.district_warning.startswith("[DISTRICT_EXPANDED]")
        and "Quận 10" in result.district_warning
    )
    assert result.meal_warning.startswith("[MEAL_CUISINE]") and "Quận 5" in result.meal_warning


async def test_district_counts_and_legacy_generate(client, test_database, monkeypatch):
    from sqlalchemy import update

    from app.db.hcmc_data import seed_places
    from app.db.models import Place
    from main import app

    monkeypatch.setattr(app.state, "gemini_service", GeminiService(), raising=False)
    _, factory = test_database
    async with factory() as db:
        await seed_places(db)
        await db.execute(update(Place).where(Place.district == "Quận 11").values(is_active=False))
        await db.commit()
    districts = await client.get("/api/v1/places/districts")
    assert districts.status_code == 200
    assert districts.json() == [
        dict(district=d, count=n)
        for d, n in (
            ("Quận 1", 245),
            ("Quận 10", 209),
            ("Bình Thạnh", 171),
            ("Quận 5", 168),
            ("Quận 3", 167),
            ("Thủ Đức", 156),
        )
    ]
    response = await client.post(
        "/api/v1/ai/generate", json=_generation_payload(districts=["Quận 5"])
    )
    assert response.status_code == 200, response.text
    items = response.json()["itinerary_items"]
    assert {p["district"] for p in items} == {"Quận 5"}
    assert [p["meal"] for p in items if p["meal"]] == ["lunch", "dinner"]
    assert_no_dessert_meals(items, _load_real_hcmc_catalog())
    bad_meal = dict(meal="dinner", want=True, area="district", district="Quận 11")
    unknown = await client.post(
        "/api/v1/ai/generate", json=_generation_payload(districts=["Quận 11"], meals=[bad_meal])
    )
    assert unknown.status_code == 422
    assert "đang hoạt động" in unknown.text


@pytest.mark.parametrize(
    "fields",
    [
        {"day_start": "08:00", "day_end": "21:00"},
        {"meals": [dict(meal="dinner", want=False)] * 2},
        {"meals": [dict(meal="dinner", want=True, area="district")]},
        {"districts": ["a" * 41]},
        {"districts": ["q"] * 8},
        {"districts": []},
    ],
)
async def test_invalid_meal_or_district_request(client, fields):
    response = await client.post("/api/v1/ai/generate", json=_generation_payload(**fields))
    assert response.status_code == 422
    if "day_start" in fields:
        assert "điểm chơi" in response.text


async def test_saved_legacy_meals_follow_category_and_time(client):
    headers = {"x-session-id": "31f1779b-20ed-4439-8eee-fc9521d18040"}
    stops = [
        dict(day_number=1, order_index=i + 1, category=c, start_time=t, is_lunch=True)
        for i, (c, t) in enumerate(
            [
                ("food", "07:00"),
                ("park", "12:00"),
                ("food", "13:30"),
                ("food", "16:00"),
                ("food", "18:00"),
            ]
        )
    ]
    created = await client.post(
        "/api/v1/trips/",
        headers=headers,
        json=dict(title="Lịch đã lưu", days=1, itinerary_items=stops),
    )
    assert created.status_code == 201
    response = await client.get("/api/v1/trips/" + created.json()["id"], headers=headers)
    assert response.status_code == 200
    items = response.json()["itinerary_items"]
    assert [p["meal"] for p in items] == ["breakfast", None, "lunch", None, "dinner"]
    assert [p["is_lunch"] for p in items] == [False, False, True, False, False]


async def test_late_must_visit_between_lunch_and_dinner(catalog):
    venue = next(p for p in catalog if p.place_name == "OnTop Bar")
    request = TripGenerationRequest(
        **_generation_payload(districts=[venue.district], must_visit_ids=[venue.place_id])
    )
    result = await GeminiService().generate_itinerary(request, catalog)
    lunch, visit, dinner = result.itinerary_items
    assert [p.order_index for p in (lunch, visit, dinner)] == [1, 2, 3]
    assert lunch.meal == "lunch" and dinner.meal == "dinner"
    assert visit.place_id == venue.place_id and visit.start_time >= "16:30"
    assert lunch.end_time <= visit.start_time < visit.end_time <= dinner.start_time
    assert {p.district for p in result.itinerary_items} == {venue.district}
    assert result.district_warning is None
    assert_no_dessert_meals(result.itinerary_items)


@pytest.mark.usefixtures("fake_ai_uses_place_ids")
async def test_gemini_near_route_lunch_uses_closer_open_restaurant(catalog, monkeypatch):
    from unittest.mock import AsyncMock

    from app.schemas.ai import ItineraryPlanResponse

    area = "Quận 5"
    rows = [
        ("before", "sightseeing", 10.75),
        ("after", "shopping", 10.751),
        ("far", "food", 10.80),
        ("near", "food", 10.751),
        ("closed", "food", 10.7505),
    ]
    places = [
        catalog[0].model_copy(
            update=dict(
                place_id=pid,
                district=area,
                category=category,
                latitude=lat,
                opening_hours=["18:00 - 22:00"] if pid == "closed" else ["08:00 - 20:00"],
                brand=None,  # T-174: distinct synthetic places, not branches of one chain
            )
        )
        for pid, category, lat in rows
    ]
    request = TripGenerationRequest(
        **_generation_payload(
            districts=[area], day_end="17:00", meals=[dict(meal="lunch", want=True)]
        )
    )
    plan = ItineraryPlanResponse(
        itinerary_items=[
            dict(day_number=1, order_index=i, place_id=pid, start_time=start, end_time=end)
            for i, (pid, start, end) in enumerate(
                [
                    ("before", "09:00", "10:00"),
                    ("far", "12:00", "13:00"),
                    ("after", "14:00", "15:00"),
                ],
                start=1,
            )
        ]
    )
    service = GeminiService()
    monkeypatch.setattr(service, "_generate", AsyncMock(return_value=plan))
    result = await service.generate_itinerary(request, places)
    assert result.source == "gemini"
    assert [p.place_id for p in result.itinerary_items] == ["before", "near", "after"]
    assert result.itinerary_items[1].start_time == "12:00"


@pytest.mark.parametrize(
    "name,expected",
    [
        # T-171 labels Lotteria eatery/western with dish pizza_burger; GĐ kept it (09/12).
        ("Lotteria Lý Chính Thắng", {"western"}),
        ("HỦ TIẾU DÊ Gia Đạt", {"vietnamese"}),
        ("Dimsum Ông Sủi", {"chinese"}),
        ("Saiko Sushi", {"asian"}),
        ("Pizza 4P's", {"western"}),
    ],
)
def test_catalog_dish_names(catalog, name, expected):
    from app.services.meal_planning import CUISINE_TAGS, matches_cuisine

    place = next(p for p in catalog if p.place_name == name)
    assert {c for c in CUISINE_TAGS if matches_cuisine(place, c)} == expected
    assert matches_cuisine(place, "any")


def test_generic_tags_do_not_identify_cuisine(catalog):
    from app.services.meal_planning import CUISINE_TAGS, matches_cuisine

    place = catalog[0].model_copy(
        update=dict(
            place_name="Photo Boutique",
            tags=["bình dân", "lâu đời", "nổi tiếng", "Family restaurant", "Bistro", "Fine dining"],
        )
    )
    assert not any(matches_cuisine(place, c) for c in CUISINE_TAGS)


def assert_district_blocks(stops):
    from itertools import groupby

    blocks = [d for d, _ in groupby(stops)]
    assert len(blocks) == len(set(blocks)) <= 2, blocks


@pytest.mark.parametrize(
    "areas,days", list(product([(3, 11), (1, 5), (5, 10, 1), (11, 3, 10)], (1, 2, 3)))
)
@pytest.mark.parametrize("budget", [3_000_000, 30_000_000])
async def test_distribute_selected_districts_across_days(catalog, areas, days, budget):
    districts = [f"Quận {n}" for n in areas]
    request = TripGenerationRequest(
        **_generation_payload(days=days, districts=districts, budget=budget)
    )
    result = await GeminiService().generate_itinerary(request, catalog)
    items = result.itinerary_items
    for day in range(1, days + 1):
        stops = [i.district for i in items if i.day_number == day]
        assert_district_blocks(stops)
        assert districts[(day - 1) % len(districts)] in stops
    # T-126c: every chosen district is visited when the days allow it.
    assert_coverage(result, districts, days)
    assert_no_dessert_meals(items)


@pytest.mark.parametrize("source", ["fallback", "gemini"])
async def test_claude_breakfast_and_district_dinner(
    client, test_database, monkeypatch, source, catalog
):
    from unittest.mock import AsyncMock

    from app.db.hcmc_data import seed_places
    from app.schemas.ai import ItineraryPlanResponse
    from main import app

    payload = _generation_payload(
        days=2,
        districts=["Quận 3", "Quận 11"],
        places_per_day=6,
        pace="packed",
        day_start="07:00",
        day_end="21:30",
        preferences=["cafe"],
        meals=[
            dict(meal="breakfast", want=True, cuisine="vietnamese"),
            dict(meal="lunch", want=False),
            dict(meal="dinner", want=True, area="district", district="Quận 11"),
        ],
    )
    async with test_database[1]() as db:
        await seed_places(db)
    service = GeminiService()

    async def zigzag(prompt, schema):
        table = prompt.split("VERIFIED PLACE CATALOG (pipe-separated):\n")[1].split("\n\n", 1)[0]
        # T-176: rows sit under "## district · ..." headings and start with a short code.
        rows, district = [], None
        for line in table.splitlines():
            if line.startswith("## "):
                district = line[3:].split(" · ")[0]
            elif line.startswith("P") and line.split("|", 1)[0][1:].isdigit():
                rows.append((line.split("|", 1)[0], district))
        pools = {d: iter([code for code, dist in rows if dist == d]) for d in payload["districts"]}
        return ItineraryPlanResponse(
            itinerary_items=[
                dict(
                    place_id=next(pools[payload["districts"][i % 2]]),
                    day_number=d,
                    order_index=i + 1,
                    start_time=start,
                    end_time=end,
                )
                for d in (1, 2)
                for i, (start, end) in enumerate(
                    [
                        ("07:30", "08:15"),
                        ("09:10", "10:10"),
                        ("11:15", "12:15"),
                        ("13:20", "14:20"),
                        ("15:25", "16:25"),
                        ("18:30", "19:30"),
                    ]
                )
            ]
        )

    if source == "gemini":
        monkeypatch.setattr(service, "_generate", zigzag)
    else:
        monkeypatch.setattr(service, "_generate", AsyncMock(return_value=None))
    monkeypatch.setattr(app.state, "gemini_service", service, raising=False)
    response = await client.post("/api/v1/ai/generate", json=payload)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["source"] == source
    assert result["meal_warning"] is None
    for day in (1, 2):
        items = [p for p in result["itinerary_items"] if p["day_number"] == day]
        stops = [p["district"] for p in items]
        assert_district_blocks(stops)
        assert stops == (["Quận 3"] * 5 + ["Quận 11"] if day == 1 else ["Quận 11"] * 6)
        assert [p["meal"] for p in items if p["meal"]] == ["breakfast", "dinner"]
        assert_no_dessert_meals(items, catalog)
        breakfast = next(p for p in catalog if p.place_id == items[0]["place_id"])
        assert breakfast.category == "food"
        assert "Fast food restaurant" not in breakfast.tags
        assert "lotteria" not in breakfast.place_name.casefold()
        assert sum(p["category"] == "cafe" for p in items) <= 2
        assert all(
            p["category"] != "food" or not "11:00" <= p["start_time"] <= "13:30" for p in items
        )


@pytest.mark.parametrize(
    "name,cuisine",
    [
        ("GoI CuOn", "vietnamese"),
        ("Hu Tieu", "vietnamese"),
        ("Mi Van Than", "chinese"),
        ("Pad-Thai", "asian"),
        ("PASTA", "western"),
        ("Nha hang chay", "vegetarian"),
        ("Nuong hai san", "seafood_hotpot"),
    ],
)
def test_dish_keywords_without_cuisine_tags(catalog, name, cuisine):
    from app.services.meal_planning import matches_cuisine

    # Unlabelled place (T-171b): no taxonomy codes, so the regex fallback reads the name.
    place = catalog[0].model_copy(
        update=dict(place_name=name, tags=["Family restaurant"], type_code=None, cuisine_code=None)
    )
    assert matches_cuisine(place, cuisine)


@pytest.mark.usefixtures("fake_ai_uses_place_ids")
async def test_gemini_repairs_geography_in_otherwise_valid_schedule(catalog, monkeypatch):
    from unittest.mock import AsyncMock

    from app.schemas.ai import ItineraryPlanResponse

    # Every place and time is valid. The sole defect is the Q3 → Q11 → Q3 route.
    areas = ["Quận 3", "Quận 11"]
    places = [
        catalog[0].model_copy(
            update=dict(
                place_id=pid,
                district=area,
                opening_hours=["07:00 - 21:00"],
                category=category,
                estimated_cost=0,
                tags=[],
                brand=None,  # T-174: distinct synthetic places, not branches of one chain
            )
        )
        for pid, area, category in [
            ("visit1", areas[0], "culture"),
            ("visit2", areas[0], "shopping"),
            ("away", areas[1], "food"),
            ("local", areas[0], "food"),
        ]
    ]
    request = TripGenerationRequest(
        **_generation_payload(
            districts=areas, day_end="17:00", meals=[dict(meal="lunch", want=True)]
        )
    )
    plan = ItineraryPlanResponse(
        itinerary_items=[
            dict(place_id=pid, day_number=1, order_index=i, start_time=start, end_time=end)
            for i, (pid, start, end) in enumerate(
                [
                    ("visit1", "09:00", "10:00"),
                    ("away", "12:00", "13:00"),
                    ("visit2", "14:00", "15:00"),
                ],
                1,
            )
        ]
    )
    service = GeminiService()
    monkeypatch.setattr(service, "_generate", AsyncMock(return_value=plan))
    result = await service.generate_itinerary(request, places)
    assert result.source == "gemini"
    # T-126c: both chosen districts, one switch and no return to Q3.
    stops = [p.district for p in result.itinerary_items]
    assert_district_blocks(stops)
    assert set(stops) == set(areas)
    assert [p.category for p in result.itinerary_items if p.meal] == ["food"]
    assert_no_dessert_meals(result.itinerary_items)


def assert_coverage(result, districts, days):
    reached = {p.district for p in result.itinerary_items}.intersection(districts)
    warning = result.district_warning or ""
    if len(reached) < min(len(districts), 2 * days):
        assert "[DISTRICT_COVERAGE]" in warning, (sorted(reached), warning)
        assert all(d in warning for d in set(districts) - reached)
    else:
        assert "[DISTRICT_COVERAGE]" not in warning


def _claude_request(districts, days):
    # T-126d: budget outranks coverage, so coverage cases use an ample budget.
    return TripGenerationRequest(
        **_generation_payload(
            days=days,
            districts=districts,
            budget=30_000_000,
            places_per_day=6,
            pace="packed",
            day_start="07:00",
            day_end="21:30",
            preferences=["cafe"],
            meals=[
                dict(meal="breakfast", want=True, cuisine="vietnamese"),
                dict(meal="lunch", want=False),
                dict(meal="dinner", want=True, cuisine="chinese"),
            ],
        )
    )


@pytest.mark.parametrize("source", ["fallback", "gemini"])
@pytest.mark.usefixtures("fake_ai_uses_place_ids")
async def test_claude_case_covers_every_chosen_district(catalog, source, monkeypatch):
    from unittest.mock import AsyncMock

    from app.schemas.ai import ItineraryPlanResponse
    from app.services.gemini_service import _shortlist_places
    from app.services.meal_planning import matches_cuisine

    areas = ["Quận 1", "Quận 5", "Quận 10"]
    request = _claude_request(areas, 2)
    service = GeminiService()
    plan = None
    if source == "gemini":
        # Gemini repeats shortlisted cafes, so the schedule must be repaired.
        pool = _shortlist_places(request, catalog, limit=48)
        plan = ItineraryPlanResponse(
            itinerary_items=[
                dict(
                    place_id=pool[n % len(pool)].place_id,
                    day_number=n // 6 + 1,
                    order_index=n % 6 + 1,
                    start_time=start,
                    end_time=end,
                )
                for n, (start, end) in enumerate(
                    [("07:30", "08:15"), ("09:10", "10:10"), ("11:15", "12:15")]
                    + [("13:20", "14:20"), ("15:25", "16:25"), ("18:30", "19:30")]
                    + [("07:30", "08:15"), ("09:10", "10:10"), ("11:15", "12:15")]
                    + [("13:20", "14:20"), ("15:25", "16:25"), ("18:30", "19:30")]
                )
            ]
        )
    monkeypatch.setattr(service, "_generate", AsyncMock(return_value=plan))
    result = await service.generate_itinerary(request, catalog)
    assert result.source == source
    items = result.itinerary_items
    assert {p.district for p in items} == set(areas)
    assert result.district_warning is None and result.meal_warning is None
    for day in (1, 2):
        stops = [p for p in items if p.day_number == day]
        assert_district_blocks([p.district for p in stops])
        assert [p.meal for p in stops if p.meal] == ["breakfast", "dinner"]
    dinners = [p for p in items if p.meal == "dinner"]
    # T-171b: judge by taxonomy codes (e.g. ÂN KÝ MÌ Gia is chinese), not tag keywords.
    by_id = {p.place_id: p for p in catalog}
    assert all(matches_cuisine(by_id[p.place_id], "chinese") for p in dinners)
    # Dinner has no district constraint here. Chinese venues now exist outside Quận 5
    # (e.g. ÂN KÝ MÌ Gia in Quận 10), so the old "a Q5 dinner" check only held for old data.
    assert_no_dessert_meals(items)


@pytest.mark.parametrize("days", [1, 2, 3])
@pytest.mark.parametrize("count", [2, 3, 4, 5])
async def test_district_coverage_table(catalog, count, days):
    districts = [f"Quận {n}" for n in (1, 5, 10, 3, 11)[:count]]
    for request in (
        _claude_request(districts, days),
        TripGenerationRequest(
            **_generation_payload(days=days, districts=districts, budget=30_000_000)
        ),
    ):
        result = await GeminiService().generate_itinerary(request, catalog)
        for day in range(1, days + 1):
            assert_district_blocks(
                [p.district for p in result.itinerary_items if p.day_number == day]
            )
        assert_coverage(result, districts, days)
        assert_no_dessert_meals(result.itinerary_items)


@pytest.mark.parametrize(
    "name,dessert",
    [
        ("Chè Tang Chao華人甜品店", True),
        ("Chè Thanh Tâm", True),
        ("Kem Vĩnh Sanh", True),
        ("BreadTalk Nguyễn Tri Phương", True),
        ("Tiệm chè Bảo Lâm", True),
        ("Kowloon Bingsutt", False),
        ("Hải Ký Mì Gia", False),
        ("Dim Tu Tac Dong Du", False),
    ],
)
def test_dessert_shops_on_catalog(catalog, name, dessert):
    from app.services.meal_planning import is_dessert

    assert is_dessert(next(p for p in catalog if p.place_name == name)) is dessert


async def test_dessert_is_snack_and_meal_falls_back_to_any_cuisine(catalog):
    area = "Quận 5"
    rows = [
        ("temple", "Chùa", "sightseeing", ["Buddhist temple"]),
        ("che", "Chè Hoa Ký", "food", ["ẩm thực người Hoa"]),
        ("tra-sua", "Trà Sữa Nhà Làm", "food", ["Bubble tea store"]),
        ("com", "Cơm Tấm Ba Ghiền", "food", ["Vietnamese restaurant"]),
        ("museum", "Bảo tàng", "museum", []),
    ]
    places = [
        catalog[0].model_copy(
            update=dict(
                place_id=pid,
                place_name=name,
                district=area,
                category=category,
                tags=tags,
                opening_hours=["07:00 - 22:00"],
                estimated_cost=0,
                brand=None,  # T-174: distinct synthetic places, not branches of one chain
            )
        )
        for pid, name, category, tags in rows
    ]
    request = TripGenerationRequest(
        **_generation_payload(
            districts=[area],
            places_per_day=4,
            day_end="17:00",
            meals=[
                dict(meal="lunch", want=True, cuisine="chinese", area="district", district=area)
            ],
        )
    )
    result = await GeminiService().generate_itinerary(request, places)
    (lunch,) = [p for p in result.itinerary_items if p.meal]
    assert lunch.place_id == "com"
    assert result.meal_warning.startswith("[MEAL_CUISINE]")
    snacks = [p for p in result.itinerary_items if p.category == "food" and not p.meal]
    assert len(snacks) <= 1 and all(p.place_id in {"che", "tra-sua"} for p in snacks)


async def test_district_coverage_warning_names_unreachable_district(catalog):
    rows = [
        ("visit", "Quận 5", "culture", ["07:00 - 21:00"]),
        ("lunch", "Quận 5", "food", ["07:00 - 21:00"]),
        ("dinner", "Quận 5", "food", ["07:00 - 21:00"]),
        ("night", "Quận 10", "culture", ["23:00 - 23:30"]),
    ]
    places = [
        catalog[0].model_copy(
            # T-174: brand=None, distinct synthetic places, not branches of one chain.
            update=dict(
                place_id=pid, district=d, category=c, opening_hours=hours, tags=[], brand=None
            )
        )
        for pid, d, c, hours in rows
    ]
    request = TripGenerationRequest(**_generation_payload(districts=["Quận 5", "Quận 10"]))
    result = await GeminiService().generate_itinerary(request, places)
    assert {p.district for p in result.itinerary_items} == {"Quận 5"}
    assert result.district_warning.startswith("[DISTRICT_COVERAGE]")
    assert "Quận 10" in result.district_warning


def _budget_request(districts, budget, **overrides):
    """T-126d table: 2 days, 5 stops, a couple on GrabBike with all three meals."""
    return TripGenerationRequest(
        **_generation_payload(
            places_per_day=5,
            member_count=2,
            companion="couple",
            districts=districts,
            budget=budget,
            day_start="08:00",
            day_end="20:00",
            **{"days": 2}
            | {"meals": [dict(meal=m, want=True) for m in ("breakfast", "lunch", "dinner")]}
            | overrides,
        )
    )


def assert_budget_plan(result, districts, dropped=()):
    items = result.itinerary_items
    for day in (1, 2):
        assert_district_blocks([p.district for p in items if p.day_number == day])
    assert_no_dessert_meals(items)
    reached = {p.district for p in items}
    warning = result.district_warning or ""
    if dropped:
        budget = warning.split("[DISTRICT_BUDGET]")[1].split("[DISTRICT_COVERAGE]")[0]
        assert all(d in budget for d in dropped), warning
        assert not reached.intersection(dropped)
        coverage = warning.partition("[DISTRICT_COVERAGE]")[2]
        assert not any(d in coverage for d in dropped), warning
    else:
        assert "[DISTRICT_BUDGET]" not in warning
    kept = [d for d in districts if d not in dropped]
    assert_coverage(result, kept, 2)


@pytest.mark.parametrize(
    "districts,budget",
    [(["Quận 1"], 3_200_000), (["Quận 5"], 1_200_000), (["Quận 10"], 1_200_000)],
)
async def test_budget_swaps_cheaper_stops_in_same_district(catalog, districts, budget):
    # Q1 at 1.2 million cost 5.5 million: venues without listed hours were never
    # considered as cheaper replacements, although schedule() treats them as open.
    result = await GeminiService().generate_itinerary(_budget_request(districts, budget), catalog)
    assert result.total_estimated <= budget and result.budget_warning is None
    assert {p.district for p in result.itinerary_items} == set(districts)
    assert_budget_plan(result, districts)


async def test_budget_single_district_reaches_its_cheapest_meals(catalog):
    from app.services.meal_planning import is_dessert

    # T-199 (1212 điểm): the cheapest Q1 plan costs about 870,000 VND, so 800,000 is not
    # reachable there. The plan must still use Q1's cheapest restaurants.
    result = await GeminiService().generate_itinerary(_budget_request(["Quận 1"], 800_000), catalog)
    items = result.itinerary_items
    food = sorted(
        p.estimated_cost
        for p in catalog
        if p.district == "Quận 1" and p.category == "food" and not is_dessert(p)
    )
    meals = sorted(p.estimated_cost for p in items if p.meal)
    assert meals == food[: len(meals)]
    assert {p.district for p in items} == {"Quận 1"}
    assert result.budget_warning and "[DISTRICT_BUDGET]" not in (result.district_warning or "")
    assert_budget_plan(result, ["Quận 1"])


def _priciest_plan(request, catalog, pinned=()):
    """An AI plan made of the priciest shortlisted stops, whatever their kind."""
    from app.schemas.ai import ItineraryPlanResponse
    from app.services.gemini_service import _shortlist_places

    pool = sorted(
        _shortlist_places(request, catalog, limit=40),
        key=lambda p: (p.place_id not in pinned, -p.estimated_cost),
    )
    clock = [("08:00", "09:00"), ("12:00", "13:00"), ("13:40", "14:40")]
    clock += [("15:35", "16:35"), ("18:30", "19:30")]
    # Pinned stops take the free afternoon slots, the others follow in price order.
    slots = range(request.days * 5)
    order = sorted(slots, key=lambda n: (n % 5 not in (2, 3), n)) if pinned else slots
    return ItineraryPlanResponse(
        itinerary_items=[
            dict(
                place_id=place.place_id,
                day_number=n // 5 + 1,
                order_index=n % 5 + 1,
                start_time=clock[n % 5][0],
                end_time=clock[n % 5][1],
            )
            for n, place in zip(order, pool)
        ]
    )


async def _generate_with(plan, request, catalog):
    from unittest.mock import AsyncMock

    service = GeminiService()
    service._generate = AsyncMock(return_value=plan)
    return await service.generate_itinerary(request, catalog)


# T-199: the 1212-place catalog made Q1 cheap; Thủ Đức (far, pricier rides) is now the
# costly district. T-250: the repaired AI plan fits 950k with every district (937k and 946k),
# so nothing is dropped there; the fallback for three districts still leaves Thủ Đức out.
@pytest.mark.parametrize(
    "source,districts,budget,dropped",
    [
        ("fallback", ["Quận 5", "Quận 10", "Thủ Đức"], 950_000, ["Thủ Đức"]),
        # T-206: the rhythm-friendly first plan now fits 950k with both districts.
        ("fallback", ["Quận 5", "Thủ Đức"], 950_000, []),
        ("fallback", ["Quận 1", "Quận 5", "Quận 10"], 3_000_000, []),
        ("gemini", ["Quận 5", "Quận 10", "Thủ Đức"], 950_000, []),
        ("gemini", ["Quận 5", "Thủ Đức"], 950_000, []),
        # Below what three districts can cost: the AI plan leaves the far one out too.
        ("gemini", ["Quận 5", "Quận 10", "Thủ Đức"], 900_000, ["Thủ Đức"]),
        ("gemini", ["Quận 1", "Quận 5", "Quận 10"], 3_000_000, []),
    ],
)
@pytest.mark.usefixtures("fake_ai_uses_place_ids")
async def test_budget_outranks_district_coverage(catalog, source, districts, budget, dropped):
    request = _budget_request(districts, budget)
    plan = _priciest_plan(request, catalog) if source == "gemini" else None
    result = await _generate_with(plan, request, catalog)
    assert result.source == source
    assert result.total_estimated <= budget and result.budget_warning is None
    if dropped:
        assert result.district_warning.startswith(
            f"[DISTRICT_BUDGET] Đã bỏ {', '.join(dropped)} để giữ"
        )
        assert f"{budget:,} ₫".replace(",", ".") in result.district_warning
    else:
        assert {p.district for p in result.itinerary_items} == set(districts)
    assert_budget_plan(result, districts, dropped)


def assert_valid_days(result, request):
    """Repair keeps what the traveler asked for: meals, hours, distinct places and chains."""
    from app.services.meal_planning import opening_intervals, place_brand

    items = result.itinerary_items
    assert len(items) == request.days * request.places_per_day
    assert len({p.place_id for p in items}) == len(items)
    brands = [brand for p in items if (brand := place_brand(p))]
    assert len(brands) == len(set(brands))
    assert_no_dessert_meals(items)
    for day in range(1, request.days + 1):
        stops = [p for p in items if p.day_number == day]
        assert [p.meal for p in stops if p.meal] == ["breakfast", "lunch", "dinner"]
        assert sum(p.category == "food" and not p.meal for p in stops) <= 1
        assert any(p.category not in ("food", "cafe") for p in stops)
    for p in items:
        start, end = (int(t[:2]) * 60 + int(t[3:]) for t in (p.start_time, p.end_time))
        hours = opening_intervals(p.opening_hours)
        assert not hours or any(lo <= start and end <= hi for lo, hi in hours), p.place_name


@pytest.mark.parametrize("days,budget", [(1, 450_000), (1, 500_000), (2, 900_000), (2, 950_000)])
@pytest.mark.usefixtures("fake_ai_uses_place_ids")
async def test_repaired_ai_plan_fits_whenever_the_fallback_does(catalog, days, budget):
    # T-250: paid snacks between meals could not become free visits, so 69 of 378 sets of
    # districts and budgets stayed over budget although the fallback fitted. Thủ Đức alone
    # also needs the reschedule around the AI plan: its cheap places lie far apart.
    areas = sorted({p.district for p in catalog})
    groups = [[a] for a in areas] + [list(pair) for pair in combinations(areas, 2)]
    groups += [[*pair, "Thủ Đức"] for pair in combinations(areas, 2) if "Thủ Đức" not in pair]
    fitted, gaps = 0, []
    for districts in groups:
        request = _budget_request(districts, budget, days=days)
        fallback = await _generate_with(None, request, catalog)
        repaired = await _generate_with(_priciest_plan(request, catalog), request, catalog)
        assert repaired.source == "gemini"
        assert_valid_days(repaired, request)
        if fallback.total_estimated <= budget:
            fitted += 1
            if repaired.total_estimated > budget:
                gaps.append((districts, fallback.total_estimated, repaired.total_estimated))
    assert fitted > len(groups) // 2  # the comparison must not pass on an empty set
    assert gaps == []


@pytest.mark.usefixtures("fake_ai_uses_place_ids")
async def test_budget_repair_keeps_a_pinned_paid_snack(catalog):
    from app.services.meal_planning import is_dessert

    # The pinned snack is exactly what the repair turns into a free visit when unpinned.
    pin = next(p for p in catalog if p.place_name == "Chè Thanh Tâm")
    assert pin.district == "Quận 5" and is_dessert(pin) and pin.estimated_cost > 0
    request = _budget_request(["Quận 5", "Thủ Đức"], 950_000, must_visit_ids=[pin.place_id])
    plan = _priciest_plan(request, catalog, pinned=[pin.place_id])
    result = await _generate_with(plan, request, catalog)
    assert result.source == "gemini"
    assert pin.place_id in {p.place_id for p in result.itinerary_items}
    assert_valid_days(result, request)


async def test_infeasible_budget_keeps_every_district(catalog):
    districts = ["Quận 1", "Quận 5", "Quận 10"]
    result = await GeminiService().generate_itinerary(_budget_request(districts, 400_000), catalog)
    assert result.total_estimated > 400_000 and result.budget_warning
    assert {p.district for p in result.itinerary_items} == set(districts)
    assert_budget_plan(result, districts)


async def test_dropped_district_meal_moves_near_route(catalog):
    districts = ["Quận 5", "Quận 10", "Thủ Đức"]
    dinner = dict(meal="dinner", want=True, area="district", district="Thủ Đức")
    meals = [dict(meal="breakfast", want=True), dict(meal="lunch", want=True), dinner]
    result = await GeminiService().generate_itinerary(
        _budget_request(districts, 950_000, meals=meals), catalog
    )
    assert result.total_estimated <= 950_000
    assert "[DISTRICT_BUDGET] Đã bỏ Thủ Đức" in result.district_warning
    assert "[MEAL_AREA] Bữa tối chuyển sang quán gần lộ trình" in result.meal_warning
    assert all(p.district != "Thủ Đức" for p in result.itinerary_items if p.meal == "dinner")
    assert_budget_plan(result, districts, ["Thủ Đức"])


async def test_budget_never_drops_a_must_visit_district(catalog):
    districts = ["Quận 1", "Quận 5", "Quận 10"]
    pin = next(p for p in catalog if p.place_name == "Bưu điện Trung tâm Sài Gòn")
    result = await GeminiService().generate_itinerary(
        _budget_request(districts, 1_200_000, must_visit_ids=[pin.place_id]), catalog
    )
    assert pin.place_id in {p.place_id for p in result.itinerary_items}
    assert "Quận 1" not in (result.district_warning or "").split("[DISTRICT_COVERAGE]")[0]
    for day in (1, 2):
        assert_district_blocks([p.district for p in result.itinerary_items if p.day_number == day])
    assert_no_dessert_meals(result.itinerary_items)

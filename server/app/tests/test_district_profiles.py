from collections import Counter
from unittest.mock import AsyncMock

import pytest

from app.db.hcmc_data import seed_places
from app.schemas.ai import ItineraryPlanResponse, TripGenerationRequest
from app.services.gemini_service import GeminiService
from app.services.interests import INTEREST_DEFINITIONS
from app.tests.test_ai import _generation_payload, _load_real_hcmc_catalog


async def test_reviewed_districts_api(client, test_database):
    async with test_database[1]() as db:
        await seed_places(db)
    response = await client.get("/api/v1/places/districts")
    assert response.status_code == 200
    districts = response.json()
    assert sum(row["count"] for row in districts) == 511
    strengths = {}
    for row in districts:
        assert len(row["strengths"]) <= 3
        strengths[row["district"]] = {s["interest"] for s in row["strengths"]}
        for s in row["strengths"]:
            assert set(s) == {"interest", "place_count"}
            assert s["interest"] in INTEREST_DEFINITIONS
            assert 4 <= s["place_count"] <= row["count"]
    assert "street_food" in strengths["Quận 10"]
    assert "chinatown" in strengths["Quận 5"]
    assert strengths["Quận 1"] & {"french_architecture", "history", "museums_art"}
    assert "family_fun" in strengths["Quận 11"]


@pytest.mark.parametrize("days, stops", [(1, 3), (1, 4), (2, 5)])
async def test_fallback_places_selected_interests_in_their_strongest_districts(days, stops):
    catalog = _load_real_hcmc_catalog()
    request = TripGenerationRequest(
        **_generation_payload(
            days=days,
            places_per_day=stops,
            districts=["Quận 1", "Quận 10"],
            interests=["street_food", "french_architecture"],
        )
    )
    result = await GeminiService().generate_itinerary(request, catalog)
    assert result.source == "fallback"
    items = result.itinerary_items
    meals = [p for p in items if p.meal]
    assert {p.meal for p in meals} == {"lunch", "dinner"}
    assert sum(p.district == "Quận 10" for p in meals) / len(meals) >= 0.7
    # Inspect verified tags independently of district or the returned reason.
    snacks = [
        p
        for p in items
        if p.category == "food"
        and any(
            t in p.tags
            for t in (
                "ăn vặt",
                "bình dân",
                "vỉa hè",
                "ốc",
                "phở",
                "hủ tiếu",
                "bánh mì",
                "Pho restaurant",
            )
        )
    ]
    architecture = [
        p
        for p in items
        if "kiến trúc Pháp" in p.tags
        or "nhà hát pháp" in p.description.casefold()
        or "nhà pháp" in p.description.casefold()
        or "villa pháp" in p.description.casefold()
    ]
    for matches, district in ((snacks, "Quận 10"), (architecture, "Quận 1")):
        assert matches
        assert sum(p.district == district for p in matches) / len(matches) >= 0.7


async def test_only_q1_still_serves_street_food_and_both_meals():
    request = TripGenerationRequest(
        **_generation_payload(districts=["Quận 1"], interests=["street_food"])
    )
    result = await GeminiService().generate_itinerary(request, _load_real_hcmc_catalog())
    assert {p.district for p in result.itinerary_items} == {"Quận 1"}
    assert Counter(p.meal for p in result.itinerary_items if p.meal) == {"lunch": 1, "dinner": 1}
    assert any(
        any(t in p.tags for t in ("ăn vặt", "bình dân", "vỉa hè"))
        for p in result.itinerary_items
        if p.category == "food"
    )
    assert all(p.match_reason is None for p in result.itinerary_items)


@pytest.mark.parametrize("source", ["fallback", "gemini"])
async def test_match_reasons_at_generation_and_saved_read(
    client, test_database, monkeypatch, source
):
    from main import app

    async with test_database[1]() as db:
        await seed_places(db)
    payload = _generation_payload(districts=["Quận 1"], interests=["french_architecture"])
    service = GeminiService()
    if source == "gemini":
        plan = await service.generate_itinerary(
            TripGenerationRequest(**payload), _load_real_hcmc_catalog()
        )
        monkeypatch.setattr(
            service,
            "_generate",
            AsyncMock(return_value=ItineraryPlanResponse.model_validate(plan.model_dump())),
        )
    monkeypatch.setattr(app.state, "gemini_service", service, raising=False)
    response = await client.post("/api/v1/ai/generate", json=payload)
    assert response.status_code == 200
    assert response.json()["source"] == source
    items = response.json()["itinerary_items"]
    expected = {"interest": "french_architecture", "district": "Quận 1"}
    assert any(p["match_reason"] == expected for p in items if not p["meal"])
    assert all(p["match_reason"] is None for p in items if p["meal"])
    headers = {"x-session-id": "31f1779b-20ed-4439-8eee-fc9521d18040"}
    reasons = [p.pop("match_reason") for p in items]
    saved = await client.post(
        "/api/v1/trips/", json={**payload, "itinerary_items": items}, headers=headers
    )
    assert saved.status_code == 201
    read = await client.get("/api/v1/trips/" + saved.json()["id"], headers=headers)
    assert read.status_code == 200
    assert [p["match_reason"] for p in read.json()["itinerary_items"]] == reasons


def test_catalog_version_tracks_tag_changes_and_excludes_chain_cafes():
    from app.services.district_profiles import profiles_for

    def row(pid, district, category, name, tags):
        return dict(
            id=str(pid),
            district=district,
            category=category,
            name=name,
            name_vi=None,
            tags=tags,
            description="",
        )

    cafes = [row(i, "Quận 3", "cafe", f"Quán {i}", ["Cafe"]) for i in range(4)]
    rows = [
        *cafes,
        row(4, "Quận 3", "cafe", "Highlands Coffee", ["check-in"]),
        *(row(i, "Quận 1", "culture", f"Điểm {i}", []) for i in range(5, 10)),
    ]
    before = profiles_for(rows)
    assert before is profiles_for(reversed(rows))
    (strength,) = before.strengths["Quận 3"]
    assert (strength.interest, strength.place_count, strength.lift) == ("cafe_hopping", 4, 2)
    assert before.reason("4", "Quận 3", ["cafe_hopping"]) is None
    # A local chain remains a chain when its branch name includes the street.
    rows[4] = {**rows[4], "name": "Gờ cafe - Trần Bình Trọng"}
    assert profiles_for(rows).strengths == before.strengths
    rows[0] = {**rows[0], "tags": ["Starbucks"]}
    assert profiles_for(rows).strengths["Quận 3"] == ()


async def test_explicit_district_lunch_overrides_q10_affinity():
    request = TripGenerationRequest(
        **_generation_payload(
            districts=["Quận 1", "Quận 10"],
            interests=["street_food", "french_architecture"],
            meals=[
                dict(meal="lunch", want=True, area="district", district="Quận 1"),
                dict(meal="dinner", want=True),
            ],
        )
    )
    result = await GeminiService().generate_itinerary(request, _load_real_hcmc_catalog())
    assert [(p.meal, p.district) for p in result.itinerary_items if p.meal] == [
        ("lunch", "Quận 1"),
        ("dinner", "Quận 10"),
    ]


def test_affinity_compares_only_selected_districts():
    from app.services.district_profiles import current_profiles

    profiles = current_profiles()
    temples = ["temples_churches"]
    district = "Quận 3"
    temple = next(
        p for p in _load_real_hcmc_catalog() if p.district == district and "tôn giáo" in p.tags
    )
    assert profiles.reason(temple.place_id, district, temples) is not None
    assert profiles.affinities([district], temples)[temple.place_id] == 1
    assert profiles.affinities([district, "Quận 11"], temples).get(temple.place_id, 0) == 0
    assert profiles.reason(temple.place_id, district, ["street_food"]) is None


async def test_older_client_round_trip_and_catalog_refresh(client, test_database):
    from sqlalchemy import update

    from app.db.models import Place

    headers = {"x-session-id": "a611779b-20ed-4439-8eee-fc9521d18041"}
    async with test_database[1]() as db:
        await seed_places(db)
    catalog = _load_real_hcmc_catalog()
    museum = next(p for p in catalog if p.place_name == "Bảo tàng Thành phố Hồ Chí Minh")
    food = next(p for p in catalog if p.place_name == "Phố Hàng Phở")
    hint = {"interest": "french_architecture", "district": "Quận 1"}
    items = [
        dict(
            day_number=1,
            order_index=1,
            place_id=museum.place_id,
            visited=True,
            match_reason=hint,
        ),
        dict(
            day_number=1,
            order_index=2,
            place_id=food.place_id,
            district="Quận 10",
            match_reason=hint,
        ),
    ]
    saved = await client.post("/api/v1/trips/", headers=headers, json={"itinerary_items": items})
    assert saved.status_code == 201
    path = "/api/v1/trips/" + saved.json()["id"]
    read = await client.get(path, headers=headers)
    stops = read.json()["itinerary_items"]
    assert [s["match_reason"] for s in stops] == [hint, None]
    updated = await client.put(path, headers=headers, json={"itinerary_items": stops})
    assert updated.status_code == 200
    async with test_database[1]() as db:
        await db.execute(update(Place).where(Place.id == museum.place_id).values(is_active=False))
        await db.commit()
    refreshed = await client.get(path, headers=headers)
    assert [s["match_reason"] for s in refreshed.json()["itinerary_items"]] == [None, None]


def test_prompt_includes_selected_district_strengths():
    from app.services.gemini_service import _MAX_PROMPT_CHARS

    request = TripGenerationRequest(
        **_generation_payload(
            districts=["Quận 1", "Quận 10"], interests=["french_architecture", "street_food"]
        )
    )
    _, prompt = GeminiService._planning_prompt(
        "Lập lịch", request, _load_real_hcmc_catalog(), 40, ""
    )
    line = next(line for line in prompt.splitlines() if "Thế mạnh quận đã chọn" in line)
    assert "Quận 1:" in line and "Kiến trúc Pháp" in line
    assert "Quận 10:" in line and "Ăn vặt đường phố" in line
    assert "Quận 5:" not in line
    assert 0 < len(prompt) <= _MAX_PROMPT_CHARS

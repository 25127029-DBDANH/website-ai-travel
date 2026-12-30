"""The description index is public presentation data, never a model input or stored trip."""

import json
import re
import subprocess
import sys
import unicodedata
from collections import Counter
from pathlib import Path
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import ai
from app.db.hcmc_data import PLACES
from app.db.models import Place, Trip
from app.services.gemini_service import GeminiService
from app.services.place_descriptions import DATA, lookup
from app.tests.test_ai import _generation_payload, _load_real_hcmc_catalog
from app.tests.test_ai_split_slots import first_picks
from app.tests.test_day_plan_slots import _slot_request
from app.tests.test_swap_prefetch import _fake_ai, _item, _new_trip, _prefetch

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"


def test_catalog_and_reviewed_translations():
    subprocess.run(
        [sys.executable, str(SCRIPTS / "build_place_descriptions.py"), "--check"], check=True
    )
    index = json.loads(DATA.read_bytes())
    assert set(index) == {p["id"] for p in PLACES}
    source = json.loads((SCRIPTS / "place_description_translations.json").read_bytes())
    assert len(source) == 86

    def numbers(value):
        return Counter(re.findall(r"\d+", re.sub(r"(?<=\d)[.,](?=\d{3}(?!\d))", "", value)))

    for p in PLACES:
        values = index[p["id"]]
        assert set(values) == {"vi", "en", "zh", "ja", "ko"}
        assert all(s.strip() for s in values.values())
        assert re.search("[a-zA-Z]", values["en"]) and re.search("[A-Za-zÀ-ỹ]", values["vi"])
        assert not re.search(r"(?i)\b(nhà hàng|quán ăn|mở cửa|phục vụ|nhà thờ)\b", values["en"])
        assert re.search("[一-鿿]", values["zh"])
        assert re.search("[一-鿿ぁ-ヿ]", values["ja"])
        assert re.search("[가-힣]", values["ko"])
        if p["name"] in source:
            assert values == source[p["name"]]
            assert values["vi"] == p["description"]
            for text in values.values():
                assert numbers(text) == numbers(p["description"]), (p["name"], text)


def ai_contract_bytes():
    from app.api.v1.endpoints.ai import _to_place_response
    from app.db.hcmc_data import PLACES
    from app.schemas.ai import (
        ConceptResponse,
        ItineraryPlanResponse,
        SlotPlanResponse,
        SmartSwapResponse,
        SwapPicksResponse,
        TripConceptRequest,
        TripGenerationRequest,
    )
    from app.services.gemini_service import GeminiService, SwapStop
    from app.services.meal_planning import SwapTarget
    from app.tests.test_ai import _concept_payload, _generation_payload

    places = [_to_place_response(r) for r in PLACES[:3]]
    concept = TripConceptRequest(**_concept_payload())
    request = TripGenerationRequest(**_generation_payload())
    prompts = [
        GeminiService._prompt("concept", concept, places, "rules"),
        GeminiService._prompt("generate", request, places, "rules"),
        GeminiService._prompt("slots", request, places, "rules", slots_block="D1#1 P2"),
        GeminiService._swap_prompt([SwapStop(SwapTarget(places[0]), places[1:])], "ja")[1],
    ]
    schemas = [
        model.model_json_schema()
        for model in (
            ConceptResponse,
            ItineraryPlanResponse,
            SlotPlanResponse,
            SwapPicksResponse,
            SmartSwapResponse,
        )
    ]
    return json.dumps(
        [prompts, schemas, [p.model_dump() for p in places]], ensure_ascii=False
    ).encode()


def test_provider_payloads_never_carry_translations():
    payload = ai_contract_bytes().decode()
    assert "description_i18n" not in payload
    assert lookup(PLACES[0]["id"])["ja"] not in payload


def test_a_dish_is_only_claimed_when_the_name_proves_it():
    """Crawl tags put "pho, banh mi" on com tam and bun bo shops."""
    texts = {unicodedata.normalize("NFC", p["name"]): lookup(p["id"])["vi"] for p in PLACES}
    assert texts["Cơm Tấm Dì Út"] == "Quán ăn món Việt, có cơm tấm"
    assert texts["Bún Bò Út Quyên"] == "Quán ăn món Việt, có bún bò"
    assert texts["Nhà hàng Tân Hải Vân"] == "Nhà hàng"
    assert "phở" not in texts["Dong Pho Restaurant"]


async def test_places_lookups_and_search(client, test_database):
    row = PLACES[0]
    async with test_database[1]() as session:
        session.add(Place(**{k: v for k, v in row.items() if k != "dishes"}))
        await session.commit()
    base = "/api/v1/places/"
    for path in (
        row["id"],
        "search?q=Coffee",
        f"nearby?lat={row['latitude']}&lng={row['longitude']}",
    ):
        body = (await client.get(base + path)).json()
        place = body["results"][0] if "results" in body else body
        assert place["description_i18n"] == lookup(row["id"])
        assert place["description"] == row["description"]
    assert (await client.get(base + "search?q=咖啡馆")).json()["total"] == 0


async def test_read_old_trip_share_and_roundtrip(authenticated_client, test_database):
    client = authenticated_client
    row = PLACES[0]
    items = [
        {"place_id": row["id"], "description": "saved note", "order_index": 1},
        {"place_id": "retired", "description": "historic", "order_index": 2},
        {"id": row["id"], "order_index": 3},
    ]
    path = "/api/v1/trips/"
    trip_id = await _new_trip(
        client, {}, [{**i, "description_i18n": {"en": "client copy"}} for i in items]
    )
    token = (await client.post(path + trip_id + "/share")).json()["token"]
    for url in (path + trip_id, path + "shared/" + token):
        read = (await client.get(url)).json()["itinerary_items"]
        assert read[0]["description_i18n"] == lookup(row["id"])
        assert read[0]["description"] == "saved note" and read[1]["description"] == "historic"
        assert all("description_i18n" not in item for item in read[1:])
    async with test_database[1]() as session:
        assert json.loads((await session.get(Trip, trip_id)).itinerary_json) == items
    assert (await client.put(path + trip_id, json={"itinerary_items": read})).is_success
    async with test_database[1]() as session:
        assert "description_i18n" not in (await session.get(Trip, trip_id)).itinerary_json


@pytest.fixture
def planner(monkeypatch):
    places = _load_real_hcmc_catalog()
    service = GeminiService(api_key=None)
    monkeypatch.setattr(ai, "_get_service", lambda _: service)
    monkeypatch.setattr(ai, "_load_catalog", AsyncMock(return_value=places))
    return places, service


@pytest.mark.parametrize(
    ("days", "slots", "with_ai"),
    [(1, False, False), (1, False, True), (1, True, False), (1, True, True), (14, True, False)],
)
async def test_generated_stops(client, planner, days, slots, with_ai):
    _, service = planner
    if with_ai and slots:
        service._generate = AsyncMock(
            side_effect=lambda prompt, *args, **kwargs: first_picks(prompt)
        )
    elif with_ai:
        from app.schemas.ai import ItineraryPlanResponse

        service._generate = AsyncMock(
            return_value=ItineraryPlanResponse(
                itinerary_items=[
                    {
                        "place_id": f"P{n}",
                        "day_number": 1,
                        "order_index": n,
                        "start_time": start,
                        "end_time": end,
                    }
                    for n, (start, end) in enumerate(
                        [("09:00", "10:00"), ("12:00", "13:00"), ("18:00", "19:00")], 1
                    )
                ]
            )
        )
    else:
        service._generate = AsyncMock(return_value=None)
    args = dict(days=days, language="ja", budget=30_000_000)
    payload = (
        _slot_request(**args).model_dump(mode="json") if slots else _generation_payload(**args)
    )
    result = await client.post("/api/v1/ai/generate", json=payload)
    assert result.is_success, result.text
    items = result.json()["itinerary_items"]
    assert {item["day_number"] for item in items} == set(range(1, days + 1))
    notes = []
    for item in items:
        entry = lookup(item["place_id"])
        assert entry == item["description_i18n"]
        if item["description"].startswith("Picked "):
            notes.append(item["description"])
        else:
            assert item["description"] == entry["ja"]
    assert result.json()["source"] == ("gemini" if with_ai else "fallback")
    assert bool(notes) == (with_ai and slots)


async def test_swap_options_live_and_cached(client, planner):
    places, service = planner
    place = next(p for p in places if p.type_code == "cafe")
    current = _item(place, 1, 1, None, "15:00", "16:00")
    headers = {"x-session-id": str(uuid4())}
    trip_id = await _new_trip(client, headers, [current])
    service._generate = _fake_ai(lambda stop, codes: codes[:2])
    result = await client.post(
        "/api/v1/ai/swap", headers=headers, json={"current_item": current, "language": "ko"}
    )
    assert result.is_success, result.text
    fresh = await _prefetch(client, headers, trip_id, language="ko")
    cached = await _prefetch(client, headers, trip_id, language="ko")
    assert fresh["ai_called"] and not cached["ai_called"]
    for options in (
        result.json()["alternatives"],
        fresh["items"][0]["alternatives"],
        cached["items"][0]["alternatives"],
    ):
        assert options
        for opt in options:
            entry = lookup(opt["place_id"])
            assert opt["description_i18n"] == entry and opt["description"] == entry["ko"]

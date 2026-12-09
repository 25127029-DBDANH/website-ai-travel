"""T-176: short place codes (P1..Pn) and the grouped catalog in AI prompts."""

from __future__ import annotations

import re
from unittest.mock import AsyncMock

import pytest

from app.schemas.ai import (
    ConceptResponse,
    ItineraryPlanItem,
    ItineraryPlanResponse,
    TripConceptRequest,
    TripGenerationRequest,
)
from app.services.gemini_service import (
    _CONCEPT_SHORTLIST_LIMIT,
    GeminiService,
    _decode_concept,
    _decode_plan,
    _short_codes,
)
from app.tests.test_ai import _concept_payload, _load_real_hcmc_catalog

_UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def _legacy_row(place) -> str:
    """Row format before T-176, kept here only to measure the saving."""
    return (
        f"{place.place_id}|{place.place_name}|{place.category}|{place.district}|"
        f"{place.estimated_cost}|{str(place.is_indoor).lower()}|"
        f"{';'.join(place.opening_hours) or '-'}|{place.editorial_score:.1f}|"
        f"{place.latitude:.3f}|{place.longitude:.3f}"
    )


def _catalog_rows(prompt: str) -> dict[str, str]:
    """Short code -> place name, read from the prompt like the AI would."""
    table = prompt.split("VERIFIED PLACE CATALOG (pipe-separated):\n")[1].split("\n\n", 1)[0]
    return {
        line.split("|")[0]: line.split("|")[1]
        for line in table.splitlines()
        if line.split("|", 1)[0][1:].isdigit()
    }


def _plan(ids: list[str]) -> ItineraryPlanResponse:
    return ItineraryPlanResponse(
        itinerary_items=[
            ItineraryPlanItem(
                place_id=pid,
                day_number=1,
                order_index=i + 1,
                start_time=f"{9 + 2 * i:02d}:00",
                end_time=f"{10 + 2 * i:02d}:00",
            )
            for i, pid in enumerate(ids)
        ]
    )


@pytest.fixture(scope="module")
def catalog():
    return _load_real_hcmc_catalog()


def _q1_request(**overrides) -> TripConceptRequest:
    return TripConceptRequest.model_validate(
        _concept_payload(districts=["Quận 1"], days=1, places_per_day=4, **overrides)
    )


def test_short_codes_map_both_ways(catalog) -> None:
    places = catalog[:5]
    codes = _short_codes(places)
    assert list(codes) == ["P1", "P2", "P3", "P4", "P5"]
    assert list(codes.values()) == [p.place_id for p in places]
    decoded = _decode_plan(_plan(["P3", "p1", " P5 "]), places)
    assert [i.place_id for i in decoded.itinerary_items] == [
        places[2].place_id,
        places[0].place_id,
        places[4].place_id,
    ]
    concept = ConceptResponse(
        summary="Ghé P2 rồi P9",
        highlights=["P1"],
        recommended_districts=["Quận 1"],
        route_overview="P2 → P3",
        confirmation_question="OK?",
    )
    named = _decode_concept(concept, places)
    assert named.highlights == [places[0].place_name]
    assert named.summary == f"Ghé {places[1].place_name} rồi P9"
    assert named.route_overview == f"{places[1].place_name} → {places[2].place_name}"


@pytest.mark.parametrize("bad", ["uuid", "P999", "X1"])
def test_decode_rejects_place_ids_and_unknown_codes(catalog, bad) -> None:
    places = catalog[:5]
    wrong = places[0].place_id if bad == "uuid" else bad
    with pytest.raises(ValueError):
        _decode_plan(_plan(["P2", wrong]), places)


def test_prompt_groups_rows_and_has_no_uuid(catalog) -> None:
    request = _q1_request(
        must_visit_ids=[next(p.place_id for p in catalog if p.district == "Quận 1")]
    )
    places, prompt = GeminiService._planning_prompt(
        "Concept", request, catalog, _CONCEPT_SHORTLIST_LIMIT, "RULES"
    )
    assert not _UUID_RE.search(prompt)
    assert "## Quận 1 · " in prompt
    assert "roles: B breakfast" in prompt
    rows = _catalog_rows(prompt)
    assert len(rows) == len(places)
    assert rows == {
        code: p.place_name for code, p in zip(_short_codes(places), places, strict=True)
    }
    assert '"must_visit_ids":["P1"]' in prompt
    # Same request, same prompt: the grouping order never depends on chance.
    assert GeminiService._planning_prompt(
        "Concept", request, catalog, _CONCEPT_SHORTLIST_LIMIT, "RULES"
    ) == (places, prompt)


def test_prompt_is_at_least_25_percent_shorter_than_legacy_rows(catalog) -> None:
    request = _q1_request()
    places, prompt = GeminiService._planning_prompt(
        "Concept", request, catalog, _CONCEPT_SHORTLIST_LIMIT, "RULES"
    )
    block = prompt.split("VERIFIED PLACE CATALOG (pipe-separated):\n")[1].split("\n\nTASK")[0]
    legacy_block = "\n".join(
        [
            "place_id|place_name|category|district|estimated_cost|"
            "is_indoor|opening_hours|editorial_score|lat|lng",
            *(_legacy_row(p) for p in places),
        ]
    )
    legacy_len = len(prompt) - len(block) + len(legacy_block)
    assert len(prompt) <= 0.75 * legacy_len, (len(prompt), legacy_len)


@pytest.mark.asyncio
async def test_ai_codes_become_catalog_place_ids(catalog, monkeypatch) -> None:
    service = GeminiService()
    request = _q1_request(day_end="21:00")
    approved = GeminiService._fallback_concept(request, catalog)
    gen_req = TripGenerationRequest(**request.model_dump(), approved_concept=approved)
    seen: dict[str, str] = {}

    async def fake_ai(prompt, schema):
        seen.update(_catalog_rows(prompt))
        return _plan(list(seen)[:4])

    monkeypatch.setattr(service, "_generate", fake_ai)
    result = await service.generate_itinerary(gen_req, catalog)
    by_id = {p.place_id: p for p in catalog}
    assert all(item.place_id in by_id for item in result.itinerary_items)
    assert len(result.itinerary_items) == 4
    assert not any(
        item.place_id.startswith("P") and item.place_id[1:].isdigit()
        for item in result.itinerary_items
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("answer", ["uuid", "unknown"])
async def test_ai_place_ids_or_unknown_codes_take_the_repair_path(
    catalog, monkeypatch, answer
) -> None:
    service = GeminiService()
    request = _q1_request(day_end="21:00")
    approved = GeminiService._fallback_concept(request, catalog)
    gen_req = TripGenerationRequest(**request.model_dump(), approved_concept=approved)
    q1 = [p.place_id for p in catalog if p.district == "Quận 1"][:4]
    ids = q1 if answer == "uuid" else ["P1", "P2", "P3", "P999"]
    monkeypatch.setattr(service, "_generate", AsyncMock(return_value=_plan(ids)))
    result = await service.generate_itinerary(gen_req, catalog)
    assert result.source == "fallback"
    by_id = {p.place_id: p for p in catalog}
    assert len(result.itinerary_items) == 4
    assert all(item.place_id in by_id for item in result.itinerary_items)

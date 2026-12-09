"""Benchmark GeminiService concept + itinerary generation directly on HCMC catalog.

Default: one concept + itinerary run through the configured service (legacy smoke).
`--offline`: prompt size of the fixed sample requests, no AI call.
`--tokens`: the same sample requests through the primary AI provider, printing
prompt_tokens / completion_tokens / cost from the provider usage (T-176).
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import os
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from app.db.hcmc_data import PLACES  # noqa: E402
from app.schemas.ai import (  # noqa: E402
    ConceptResponse,
    PlaceResponse,
    TripConceptRequest,
    TripGenerationRequest,
)
from app.services.gemini_service import _MAX_PROMPT_CHARS, GeminiService  # noqa: E402

_CATEGORY_MAP = {
    "attraction": "sightseeing",
    "culture": "sightseeing",
    "park": "nature",
}


def _to_place_response(place: dict[str, Any]) -> PlaceResponse:
    raw_category = str(place.get("category") or "sightseeing")
    category = _CATEGORY_MAP.get(raw_category, raw_category)
    rating = place.get("average_rating")
    opening = place.get("open_time")
    closing = place.get("close_time")
    opening_hours = (
        [f"{str(opening)[:5]} - {str(closing)[:5]}"]
        if opening is not None and closing is not None
        else []
    )
    return PlaceResponse(
        place_id=str(place.get("id") or place.get("place_id") or ""),
        place_name=str(place.get("name_vi") or place.get("name") or ""),
        category=category,
        description=str(place.get("description") or ""),
        address=str(place.get("address") or ""),
        district=str(place.get("district") or ""),
        latitude=float(place.get("latitude") or 0),
        longitude=float(place.get("longitude") or 0),
        estimated_cost=int(place.get("entry_fee_vnd") or place.get("estimated_cost") or 0),
        photo_url=str(place.get("photo_url") or ""),
        editorial_score=float(rating) if rating is not None else 0.0,
        is_indoor=bool(place.get("is_indoor", False)),
        opening_hours=opening_hours,
        suggested_duration=int(place.get("suggested_duration") or 60),
    )


def load_local_catalog() -> list[PlaceResponse]:
    active_rows = [row for row in PLACES if row.get("is_active", True)]
    active_rows.sort(
        key=lambda row: (
            row.get("average_rating") is None,
            -(float(row.get("average_rating") or 0.0)),
            str(row.get("name") or ""),
        )
    )
    return [
        place
        for place in (_to_place_response(row) for row in active_rows[:400])
        if place.editorial_score >= 4.0
    ]


async def main() -> None:
    try:
        from dotenv import load_dotenv
    except ImportError:
        pass
    else:
        load_dotenv(SERVER_DIR / ".env", override=False)

    # The service logs the actual prompt length, duration and source for both steps.
    logging.basicConfig(level=logging.WARNING, format="%(message)s", stream=sys.stdout)
    logging.getLogger(GeminiService.__module__).setLevel(logging.INFO)
    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip() or None
    model = (os.environ.get("GEMINI_MODEL") or "gemini-3.5-flash").strip() or "gemini-3.5-flash"

    catalog = load_local_catalog()
    catalog_ids = {place.place_id for place in catalog}

    service = GeminiService(api_key=api_key, model=model)
    concept_req = TripConceptRequest(
        start_location="Quận 1, TP. Hồ Chí Minh",
        budget=3_000_000,
        days=2,
        districts=["Quận 1"],
        places_per_day=4,
        companion="friends",
        member_count=3,
        transport_mode="grab_bike",
        preferences=["food", "culture"],
        pace="moderate",
        special_notes="",
    )

    print(
        f"Catalog loaded: {len(catalog)} places (score >= 4.0) | "
        f"model={model} | api_key_configured={bool(api_key)}"
    )

    concept = await service.suggest_concept(concept_req, catalog)

    gen_req = TripGenerationRequest(
        **concept_req.model_dump(),
        approved_concept=concept,
    )

    itinerary = await service.generate_itinerary(gen_req, catalog)
    items = itinerary.itinerary_items
    unknown_ids = [item.place_id for item in items if item.place_id not in catalog_ids]
    all_in_catalog = not unknown_ids
    print(f"stops={len(items)} all_place_ids_in_catalog={all_in_catalog}")
    if len(items) != gen_req.days * gen_req.places_per_day:
        raise SystemExit("Unexpected number of itinerary stops.")
    if not all_in_catalog:
        raise SystemExit(f"Found place_ids outside catalog: {unknown_ids}")


# ---------------------------------------------------------------------------
# T-176: fixed sample requests for prompt size and token measurement
# ---------------------------------------------------------------------------
_WARNING_TAG_RE = re.compile(r"\[((?:DISTRICT|MEAL)_[A-Z_]+)\]")


def load_api_catalog() -> list[PlaceResponse]:
    """Active catalog in the same shape and filter as `/ai/*` endpoints use."""
    from app.api.v1.endpoints.ai import _to_place_response as api_place

    rows = [row for row in PLACES if row.get("is_active", True)]
    return [p for p in (api_place(row) for row in rows) if p.editorial_score >= 4.0]


def _pick(catalog: list[PlaceResponse], district: str, category: str) -> PlaceResponse:
    rows = [p for p in catalog if p.district == district and p.category == category]
    return min(rows, key=lambda p: (-p.editorial_score, p.place_name, p.place_id))


def sample_requests(catalog: list[PlaceResponse]) -> dict[str, TripConceptRequest]:
    base = {
        "start_location": "Quận 1, TP. Hồ Chí Minh",
        "companion": "friends",
        "preferences": ["food", "culture"],
        "pace": "moderate",
    }
    must = [_pick(catalog, "Quận 5", "sightseeing"), _pick(catalog, "Quận 11", "sightseeing")]
    return {
        "q1_1d": TripConceptRequest(
            **base,
            budget=1_500_000,
            days=1,
            districts=["Quận 1"],
            places_per_day=4,
            member_count=2,
            transport_mode="grab_bike",
        ),
        "3q_2d_hoa": TripConceptRequest(
            **base,
            budget=4_000_000,
            days=2,
            districts=["Quận 5", "Quận 10", "Quận 11"],
            places_per_day=4,
            member_count=3,
            transport_mode="grab_bike",
            must_visit_ids=[p.place_id for p in must],
            meals=[
                {"meal": "lunch", "want": True, "cuisine": "chinese"},
                {"meal": "dinner", "want": True, "cuisine": "chinese"},
            ],
        ),
        "5q_3d": TripConceptRequest(
            **base,
            budget=9_000_000,
            days=3,
            districts=["Quận 1", "Quận 3", "Quận 5", "Quận 10", "Quận 11"],
            places_per_day=5,
            member_count=4,
            transport_mode="grab_car",
        ),
    }


def fixed_concept(request: TripConceptRequest, catalog: list[PlaceResponse]) -> ConceptResponse:
    """Approved concept that does not depend on an AI answer, so runs stay comparable."""
    by_id = {p.place_id: p for p in catalog}
    return ConceptResponse(
        summary="Concept cố định cho benchmark.",
        highlights=[by_id[pid].place_name for pid in request.must_visit_ids if pid in by_id],
        recommended_districts=list(request.districts),
        route_overview=" → ".join(request.districts),
        confirmation_question="OK?",
    )


@dataclass
class _Capture(logging.Handler):
    """Collect the service's step log and the provider's per-call usage log."""

    steps: list[dict[str, Any]] = field(default_factory=list)
    calls: list[dict[str, Any]] = field(default_factory=list)

    def __post_init__(self) -> None:
        logging.Handler.__init__(self, logging.INFO)

    def __hash__(self) -> int:
        return id(self)

    def emit(self, record: logging.LogRecord) -> None:
        msg, args = str(record.msg), record.args
        if not isinstance(args, tuple):
            return
        if msg.startswith("AI step="):
            self.steps.append(
                {"step": args[0], "places": args[1], "chars": args[2], "source": args[4]}
            )
        elif msg.startswith("AI call provider="):
            cost = None if args[10] == "-" else float(args[10])
            self.calls.append(
                {"model": args[1], "prompt": args[6], "completion": args[7], "cost": cost}
            )


# OpenAI does not return a cost in usage; price list (USD per 1M tokens) for gpt-6-luna.
_PRICE_IN_PER_M = 0.10
_PRICE_OUT_PER_M = 0.50


def _call_cost(call: dict[str, Any]) -> float:
    if call["cost"] is not None:
        return call["cost"]
    return (call["prompt"] * _PRICE_IN_PER_M + call["completion"] * _PRICE_OUT_PER_M) / 1e6


async def run_samples(*, real: bool, max_cost: float, only: str | None) -> None:
    catalog = load_api_catalog()
    catalog_ids = {p.place_id for p in catalog}
    provider = None
    if real:
        from app.core.config import settings
        from app.services.llm_provider import build_ai_provider

        provider = build_ai_provider(settings)
        if provider is None:
            raise SystemExit("--tokens needs the primary AI provider (AI_API_KEY) configured.")
    capture = _Capture()
    for name in ("app.services.gemini_service", "app.services.llm_provider"):
        log = logging.getLogger(name)
        log.setLevel(logging.INFO)
        log.addHandler(capture)
    # Gemini backup stays off so every counted call comes from one provider's usage.
    service = GeminiService(ai_provider=provider)
    print(f"catalog={len(catalog)} max_prompt_chars={_MAX_PROMPT_CHARS} real_ai={real}")
    print("request|step|rows|prompt_chars|prompt_tokens|completion_tokens|cost_usd|source")
    spent = 0.0
    try:
        for label, request in sample_requests(catalog).items():
            if only and label != only:
                continue
            gen_req = TripGenerationRequest(
                **request.model_dump(), approved_concept=fixed_concept(request, catalog)
            )
            for step, run in (
                ("concept", lambda r=request: service.suggest_concept(r, catalog)),
                ("generate", lambda r=gen_req: service.generate_itinerary(r, catalog)),
            ):
                if real and spent >= max_cost:
                    raise SystemExit(f"Stopped: spent {spent:.4f} USD >= cap {max_cost} USD.")
                calls_before = len(capture.calls)
                result = await run()
                info = capture.steps[-1]
                calls = capture.calls[calls_before:]
                cost = sum(_call_cost(c) for c in calls)
                spent += cost
                prompt_toks = sum(c["prompt"] for c in calls) if calls else "-"
                completion_toks = sum(c["completion"] for c in calls) if calls else "-"
                print(
                    f"{label}|{step}|{info['places']}|{info['chars']}|{prompt_toks}|"
                    f"{completion_toks}|{cost:.5f}|{info['source']}"
                )
                if step == "generate":
                    items = result.itinerary_items
                    unknown = [i.place_id for i in items if i.place_id not in catalog_ids]
                    text = " ".join(filter(None, [result.district_warning, result.meal_warning]))
                    tags = _WARNING_TAG_RE.findall(text)
                    print(
                        f"  quality stops={len(items)} unknown_ids={len(unknown)} "
                        f"warnings={len(tags)} {sorted(tags)}"
                    )
    finally:
        if provider is not None:
            await provider.aclose()
    if real:
        print(f"total_cost_usd={spent:.5f}")


def _cli() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--offline", action="store_true", help="prompt size only, no AI call")
    mode.add_argument("--tokens", action="store_true", help="real AI, print usage tokens")
    parser.add_argument("--only", help="run one sample request by label")
    parser.add_argument("--max-cost", type=float, default=0.05, help="USD cap for --tokens")
    args = parser.parse_args()
    if not (args.offline or args.tokens):
        asyncio.run(main())
        return
    if args.tokens:
        try:
            from dotenv import load_dotenv
        except ImportError:
            pass
        else:
            load_dotenv(SERVER_DIR / ".env", override=False)
    logging.basicConfig(level=logging.WARNING, format="%(message)s", stream=sys.stderr)
    asyncio.run(run_samples(real=args.tokens, max_cost=args.max_cost, only=args.only))


if __name__ == "__main__":
    _cli()

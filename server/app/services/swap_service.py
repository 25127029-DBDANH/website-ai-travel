"""Smart Swap prefetch (T-212): 2–3 alternatives for every stop of a saved trip.

One AI call covers every stop that still needs options. The picks are kept in
`trips.swap_options_json` (place ids and reasons only), so reopening the trip costs no AI.
Every read checks the cached options again against the current itinerary: still outside
the trip, open for the visit, same type and meal. A stop whose place or meal changed, or
whose options no longer fit, is computed again; nothing else is.
"""

from __future__ import annotations

import asyncio
import json
import time
import weakref
from collections.abc import Mapping, Sequence
from typing import Any

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Trip
from app.schemas.ai import PlaceResponse, SmartSwapOption, SwapPrefetchItem, SwapPrefetchResponse
from app.services.gemini_service import GeminiService, SwapStop
from app.services.meal_planning import (
    SwapTarget,
    place_brand,
    swap_candidates,
    swap_fits,
    swap_target,
)

CACHE_VERSION = 1
# At most one AI prefetch per trip in this window; stops changed meanwhile get catalog
# options (still the same type, meal and hours) instead of a second AI call.
AI_COOLDOWN_SECONDS = 30.0
_PLACE_DEFAULTS: dict[str, Any] = {
    "place_name": "",
    "category": "",
    "description": "",
    "address": "",
    "district": "",
    "latitude": 0.0,
    "longitude": 0.0,
    "estimated_cost": 0,
    "photo_url": "",
    "editorial_score": 0.0,
    "is_indoor": False,
    "opening_hours": [],
    "suggested_duration": 60,
}
# One prefetch at a time per trip, so two tabs or a quick double call share one AI call.
_trip_locks: weakref.WeakValueDictionary[str, asyncio.Lock] = weakref.WeakValueDictionary()


def _trip_lock(trip_id: str) -> asyncio.Lock:
    lock = _trip_locks.get(trip_id)
    if lock is None:
        lock = asyncio.Lock()
        _trip_locks[trip_id] = lock
    return lock


def read_cache(trip: Trip) -> dict[str, Any]:
    try:
        data = json.loads(trip.swap_options_json or "")
    except (TypeError, ValueError):
        return {}
    return data if isinstance(data, dict) and data.get("v") == CACHE_VERSION else {}


def _itinerary(trip: Trip) -> list[dict[str, Any]]:
    try:
        data = json.loads(trip.itinerary_json or "[]")
    except (TypeError, ValueError):
        return []
    return [item for item in data if isinstance(item, dict)] if isinstance(data, list) else []


def _order(item: Mapping[str, Any]) -> tuple[int, int]:
    def number(value: Any) -> int:
        try:
            return int(value)
        except (TypeError, ValueError):
            return 0

    return number(item.get("day_number")), number(item.get("order_index"))


def _item_place(item: Mapping[str, Any]) -> PlaceResponse | None:
    """A stop that is no longer in the active catalog keeps the data saved with it."""
    fields = {key: item[key] for key in PlaceResponse.model_fields if key in item}
    try:
        return PlaceResponse.model_validate({**_PLACE_DEFAULTS, **fields})
    except ValidationError:
        return None


def _neighbours(day_items: Sequence[Mapping[str, Any]], index: int) -> list[tuple[float, float]]:
    points = []
    for other in (index - 1, index + 1):
        if 0 <= other < len(day_items):
            lat, lng = day_items[other].get("latitude"), day_items[other].get("longitude")
            if isinstance(lat, int | float) and isinstance(lng, int | float) and (lat or lng):
                points.append((float(lat), float(lng)))
    return points


def _cached(
    entry: Any,
    target: SwapTarget,
    catalog: Mapping[str, PlaceResponse],
    *,
    used: set[str],
    brands: set[str],
) -> list[tuple[PlaceResponse, str]] | None:
    """Cached options that still fit, or None when the stop must be computed again."""
    if (
        not isinstance(entry, dict)
        or entry.get("meal") != target.meal
        or bool(entry.get("food_activity")) != target.food_activity
    ):
        return None
    saved = entry.get("options")
    if not isinstance(saved, list) or not saved:
        return None
    kept = []
    for option in saved:
        if not (isinstance(option, list) and len(option) == 2):
            continue
        place = catalog.get(str(option[0]))
        if place is not None and swap_fits(place, target, used=used, taken_brands=brands):
            kept.append((place, str(option[1])))
    return kept if len(kept) >= 2 or (kept and len(kept) == len(saved)) else None


def _option(place: PlaceResponse, why: str) -> SmartSwapOption:
    return SmartSwapOption(**place.model_dump(mode="json"), replacement_reason=why)


async def prefetch_trip_swaps(
    db: AsyncSession,
    trip: Trip,
    service: GeminiService,
    places: Sequence[PlaceResponse],
    *,
    language: str,
) -> SwapPrefetchResponse:
    """Options for every stop that is not visited yet; at most one AI call."""
    async with _trip_lock(trip.id):
        await db.refresh(trip)  # a prefetch that just finished may have filled the cache
        return await _prefetch(db, trip, service, places, language=language)


async def _prefetch(
    db: AsyncSession,
    trip: Trip,
    service: GeminiService,
    places: Sequence[PlaceResponse],
    *,
    language: str,
) -> SwapPrefetchResponse:
    catalog = {place.place_id: place for place in places}
    items = sorted(_itinerary(trip), key=_order)
    trip_ids = {str(item["place_id"]) for item in items if item.get("place_id")}
    by_day: dict[int, list[dict[str, Any]]] = {}
    for item in items:
        by_day.setdefault(_order(item)[0], []).append(item)

    cache = read_cache(trip)
    old_stops = cache.get("stops") if cache.get("lang") == language else None
    old_stops = old_stops if isinstance(old_stops, dict) else {}
    stops: list[tuple[dict[str, Any], SwapTarget, set[str]]] = []
    for day_items in by_day.values():
        for index, item in enumerate(day_items):
            place_id = str(item.get("place_id") or "")
            if not place_id or item.get("visited"):
                continue
            place = catalog.get(place_id) or _item_place(item)
            if place is None:
                continue
            target = swap_target(
                place,
                meal=item.get("meal"),
                start=item.get("start_time"),
                end=item.get("end_time"),
                near=_neighbours(day_items, index),
                activity_kind=item.get("activity_kind"),
            )
            brands = {
                brand
                for pid in trip_ids - {place_id}
                if pid in catalog and (brand := place_brand(catalog[pid]))
            }
            stops.append((item, target, brands))

    try:
        ai_at = float(cache.get("ai_at") or 0)
    except (TypeError, ValueError):
        ai_at = 0.0
    now = time.time()
    use_ai = now - ai_at >= AI_COOLDOWN_SECONDS

    results: dict[str, tuple[list[tuple[PlaceResponse, str]], str]] = {}
    pending: list[tuple[str, SwapStop]] = []
    for item, target, brands in stops:
        place_id = str(item["place_id"])
        if place_id in results or any(pid == place_id for pid, _ in pending):
            continue
        entry = old_stops.get(place_id)
        kept = _cached(entry, target, catalog, used=trip_ids, brands=brands)
        # Catalog-only options (AI down, or the stop changed during the cooldown) are
        # asked again once the AI may be called; AI picks stay until they stop fitting.
        if kept is not None and not (use_ai and entry.get("source") != "gemini"):
            results[place_id] = (kept, str(entry.get("source") or "fallback"))
            continue
        candidates = swap_candidates(target, places, used=trip_ids, taken_brands=brands)
        pending.append((place_id, SwapStop(target, candidates, known=place_id in catalog)))

    prompt_chars = 0
    if pending:
        options, sources, prompt_chars = await service.pick_swaps(
            [stop for _, stop in pending], language, use_ai=use_ai
        )
        for (place_id, _), chosen, source in zip(pending, options, sources, strict=True):
            results[place_id] = (
                [(catalog.get(o.place_id) or o, o.replacement_reason) for o in chosen],
                source,
            )
    if prompt_chars:
        ai_at = now

    stored = {
        place_id: {
            "meal": target.meal,
            **({"food_activity": True} if target.food_activity else {}),
            "source": results[place_id][1],
            "options": [[place.place_id, why] for place, why in results[place_id][0]],
        }
        for item, target, _ in stops
        if (place_id := str(item["place_id"])) in results
    }
    new_cache = {"v": CACHE_VERSION, "lang": language, "ai_at": ai_at, "stops": stored}
    if new_cache != cache:
        trip.swap_options_json = json.dumps(new_cache, ensure_ascii=False)
        await db.commit()

    return SwapPrefetchResponse(
        trip_id=trip.id,
        items=[
            SwapPrefetchItem(
                day_number=_order(item)[0],
                order_index=_order(item)[1],
                place_id=str(item["place_id"]),
                alternatives=[_option(p, why) for p, why in results[str(item["place_id"])][0]],
                source=results[str(item["place_id"])][1],
            )
            for item, _, _ in stops
        ],
        ai_called=bool(prompt_chars),
    )

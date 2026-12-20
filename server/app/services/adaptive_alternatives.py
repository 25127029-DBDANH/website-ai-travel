"""Catalog alternatives for the adaptive tools (T-220): rain, rush hour and budget.

Every suggestion is a real, active catalog row of the same type as the stop it replaces
(a meal stays a meal of the same role), open for the whole visit, in the trip's
districts or near the stops around it, and not already in the trip. Rain also needs an
indoor place; rush hour needs a place closer to the previous stop; budget needs a
cheaper place. Distances come from coordinates, savings from real prices. No AI.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from app.schemas.ai import MEAL_WINDOWS, PlaceResponse
from app.services.activity_kinds import kind_of, session_ok
from app.services.meal_planning import (
    is_dessert,
    opening_intervals,
    place_brand,
    place_kind,
    type_key,
)
from app.utils.transit_calculator import haversine_km

Mode = Literal["rain", "rush", "budget"]
Match = Literal["meal", "type", "kind", "activity"]

# A place outside the trip's districts still counts when it is this close to a neighbour.
NEAR_KM = 3.0
DEFAULT_LIMIT = 3
BUDGET_TARGETS = 3
# Indoor activity kinds a rained-out outdoor stop may become when no indoor place of
# its own type or kind is open. Never a meal, a cafe or a dessert shop (T-215 #8).
RAIN_ACTIVITY_KINDS = frozenset({"sightseeing", "shopping", "cinema", "fun", "night"})
_NOON, _EVENING = 12 * 60, 18 * 60
_CLOCK_RE = re.compile(r"(\d{1,2}):(\d{2})")


@dataclass(frozen=True)
class Alternative:
    place: PlaceResponse
    distance_km: float
    savings_vnd: int
    match: Match


@dataclass(frozen=True)
class _Target:
    stop: Mapping[str, Any]
    place: PlaceResponse | None
    meal: str | None
    type_code: str | None
    kind: str | None
    session: str
    window: tuple[int, int] | None


def _clock(value: Any) -> int | None:
    match = _CLOCK_RE.search(str(value or ""))
    if not match:
        return None
    hours, minutes = int(match.group(1)), int(match.group(2))
    return hours * 60 + minutes if hours < 24 and minutes < 60 else None


def visit_window(stop: Mapping[str, Any]) -> tuple[int, int] | None:
    """(start, end) minutes of a stop from start/end time, else from its time slot."""
    slot = [_clock(m.group(0)) for m in _CLOCK_RE.finditer(str(stop.get("time_slot") or ""))]
    start = _clock(stop.get("start_time"))
    end = _clock(stop.get("end_time"))
    start = start if start is not None else (slot[0] if slot else None)
    end = end if end is not None else (slot[1] if len(slot) > 1 else None)
    if start is None:
        return None
    return start, end if end is not None and end > start else start + 30


def _norm(name: Any) -> str:
    stripped = re.sub(r"\([^)]*\)", "", str(name or "")).replace("đ", "d").replace("Đ", "d")
    ascii_only = "".join(
        ch for ch in unicodedata.normalize("NFKD", stripped) if not unicodedata.combining(ch)
    )
    return re.sub(r"\s+", " ", ascii_only).strip().casefold()


def _coords(stop: Mapping[str, Any] | PlaceResponse | None) -> tuple[float, float] | None:
    if stop is None:
        return None
    if isinstance(stop, PlaceResponse):
        lat, lng = stop.latitude, stop.longitude
    else:
        lat, lng = stop.get("latitude"), stop.get("longitude")
    try:
        lat, lng = float(lat), float(lng)
    except (TypeError, ValueError):
        return None
    return (lat, lng) if lat and lng else None


def _km(a: tuple[float, float] | None, b: tuple[float, float] | None) -> float | None:
    if a is None or b is None:
        return None
    return haversine_km(a[0], a[1], b[0], b[1])


def stop_meal(stop: Mapping[str, Any], place: PlaceResponse | None = None) -> str | None:
    """The meal a stop stands for: its saved meal, else a main-meal place at meal time."""
    meal = stop.get("meal")
    if meal in MEAL_WINDOWS:
        return str(meal)
    if stop.get("activity_kind"):
        return None
    if stop.get("is_lunch"):
        return "lunch"
    if place is not None and (place.category != "food" or is_dessert(place)):
        return None
    if str(stop.get("category") or "") != "food":
        return None
    window = visit_window(stop)
    if window is None:
        return None
    return next((m for m, (low, high) in MEAL_WINDOWS.items() if low <= window[0] <= high), None)


def _session(window: tuple[int, int] | None) -> str:
    start = window[0] if window else _NOON
    return "morning" if start < _NOON else "afternoon" if start < _EVENING else "evening"


class _CategoryOnly:
    """A stop whose place is not in the catalog: its kind comes from the category."""

    type_code = None

    def __init__(self, category: Any) -> None:
        self.category = str(category or "")


def _target(stop: Mapping[str, Any], by_id: Mapping[str, PlaceResponse]) -> _Target:
    place = by_id.get(str(stop.get("place_id") or ""))
    window = visit_window(stop)
    saved_kind = str(stop.get("activity_kind") or "") or None
    return _Target(
        stop=stop,
        place=place,
        meal=stop_meal(stop, place),
        type_code=getattr(place, "type_code", None) if place else None,
        kind=saved_kind
        or (place_kind(place) if place else kind_of(_CategoryOnly(stop.get("category")))),
        session=_session(window),
        window=window,
    )


def _open_for(place: PlaceResponse, window: tuple[int, int] | None) -> bool:
    if window is None:
        return True
    intervals = opening_intervals(place.opening_hours)
    return not intervals or any(lo <= window[0] and window[1] <= hi for lo, hi in intervals)


def _match(place: PlaceResponse, target: _Target, mode: Mode) -> Match | None:
    """How a catalog place matches the stop it would replace, or None when it does not."""
    if target.meal:
        if place.category != "food" or is_dessert(place):
            return None
        roles = place.meal_roles or []
        return "meal" if not roles or target.meal in roles else None
    kind = place_kind(place)
    if place.category == "food" and kind is None:
        return None  # a main-meal place never replaces an activity (T-215 #6, #8)
    if not session_ok(place, target.session):
        return None
    if target.type_code and place.type_code == target.type_code:
        return "type"
    if target.kind and kind == target.kind:
        return "kind"
    if (
        mode == "rain"
        and target.kind not in ("food", "cafe", "dessert")
        and kind in RAIN_ACTIVITY_KINDS
    ):
        return "activity"
    return None


def _rhythm_ok(place: PlaceResponse, target: _Target, neighbours: Sequence[_Target]) -> bool:
    """No two activities of one type side by side, no dessert right after a meal."""
    key = type_key(place)
    own = type_key(target.place) if target.place else None
    for nb in neighbours:
        if nb.meal or nb.place is None:
            continue
        if type_key(nb.place) == key and own != key:
            return False
    previous = neighbours[0] if neighbours else None
    return not (previous and previous.meal and key == "dessert" and own != "dessert")


_MATCH_RANK = {"meal": 0, "type": 0, "kind": 1, "activity": 2}


def find_alternatives(
    mode: Mode,
    trip_items: Sequence[Mapping[str, Any]],
    day_number: int,
    target_order_index: int,
    catalog: Sequence[PlaceResponse],
    *,
    districts: Sequence[str] = (),
    member_count: int = 1,
    limit: int = DEFAULT_LIMIT,
) -> list[Alternative]:
    """Ranked catalog places that may replace one stop under the given mode."""
    by_id = {p.place_id: p for p in catalog}
    day = sorted(
        (it for it in trip_items if _int(it.get("day_number")) == day_number),
        key=lambda it: _int(it.get("order_index")) or 0,
    )
    pos = next(
        (i for i, it in enumerate(day) if _int(it.get("order_index")) == target_order_index),
        None,
    )
    if pos is None:
        return []
    stop = day[pos]
    target = _target(stop, by_id)
    prev_stop = day[pos - 1] if pos > 0 else None
    next_stop = day[pos + 1] if pos + 1 < len(day) else None
    neighbours = [_target(s, by_id) for s in (prev_stop, next_stop) if s is not None]
    if prev_stop is None:
        neighbours.insert(0, _Target({}, None, None, None, None, "", None))

    used_ids = {str(it.get("place_id")) for it in trip_items if it.get("place_id")}
    used_names = {n for it in trip_items if (n := _norm(it.get("place_name")))}
    taken_brands = {
        brand
        for it in trip_items
        if it is not stop
        and (p := by_id.get(str(it.get("place_id") or ""))) is not None
        and (brand := place_brand(p))
    }
    wanted_districts = {d.strip().casefold() for d in districts if d and d.strip()}
    wanted_districts |= {
        str(it.get("district")).strip().casefold() for it in trip_items if it.get("district")
    }
    stop_xy, prev_xy, next_xy = _coords(stop), _coords(prev_stop), _coords(next_stop)
    anchor_xy = prev_xy if mode == "rush" else stop_xy
    rush_limit = _km(prev_xy, stop_xy) if mode == "rush" else None
    stop_cost = max(0, _int(stop.get("estimated_cost")) or 0)
    members = max(1, member_count)

    found: list[tuple[tuple, Alternative]] = []
    for place in catalog:
        if place.place_id in used_ids or _norm(place.place_name) in used_names:
            continue
        if (brand := place_brand(place)) and brand in taken_brands:
            continue
        if mode == "rain" and not place.is_indoor:
            continue
        if mode == "budget" and place.estimated_cost >= stop_cost:
            continue
        match = _match(place, target, mode)
        if match is None or not _open_for(place, target.window):
            continue
        if not _rhythm_ok(place, target, neighbours):
            continue
        xy = _coords(place)
        near = [d for d in (_km(prev_xy, xy), _km(next_xy, xy)) if d is not None]
        in_districts = place.district.strip().casefold() in wanted_districts
        if not in_districts and not (near and min(near) <= NEAR_KM):
            continue
        distance = _km(anchor_xy, xy)
        if mode == "rush" and (distance is None or rush_limit is None or distance >= rush_limit):
            continue
        savings = (stop_cost - place.estimated_cost) * members if mode == "budget" else 0
        cuisine_miss = bool(
            target.meal and target.place and target.place.cuisine_code != place.cuisine_code
        )
        rank = (
            _MATCH_RANK[match],
            cuisine_miss,
            not in_districts,
            round(distance) if distance is not None else 99,
            -savings,
            -place.editorial_score,
            place.place_id,
        )
        found.append(
            (
                rank,
                Alternative(
                    place=place,
                    distance_km=round(distance, 3) if distance is not None else 0.0,
                    savings_vnd=savings,
                    match=match,
                ),
            )
        )
    found.sort(key=lambda entry: entry[0])
    return [alt for _, alt in found[: max(1, limit)]]


def budget_targets(
    trip_items: Sequence[Mapping[str, Any]],
    day_number: int,
    catalog: Sequence[PlaceResponse],
    *,
    districts: Sequence[str] = (),
    member_count: int = 1,
    limit: int = DEFAULT_LIMIT,
    max_targets: int = BUDGET_TARGETS,
) -> list[tuple[Mapping[str, Any], list[Alternative]]]:
    """Unvisited stops of a day that have a cheaper same-type place, biggest saving first."""
    options = []
    for stop in trip_items:
        if _int(stop.get("day_number")) != day_number or stop.get("visited"):
            continue
        if (_int(stop.get("estimated_cost")) or 0) <= 0:
            continue
        order_index = _int(stop.get("order_index"))
        if order_index is None:
            continue
        alternatives = find_alternatives(
            "budget",
            trip_items,
            day_number,
            order_index,
            catalog,
            districts=districts,
            member_count=member_count,
            limit=limit,
        )
        if alternatives:
            options.append((stop, alternatives))
    options.sort(
        key=lambda entry: (
            -max(a.savings_vnd for a in entry[1]),
            _int(entry[0].get("order_index")) or 0,
        )
    )
    return options[:max_targets]


def _int(value: Any) -> int | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None

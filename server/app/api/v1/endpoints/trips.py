"""
trips.py — CRUD endpoints for trips (create, list, detail, update, delete, clone, share).
Author  : Đỗ Nguyễn An Khang (Backend Lead & Auth Service)
"""

from __future__ import annotations

import functools
import json
import re
import secrets
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.core.dependencies import TripOwner, get_current_user, get_owner
from app.db.models import Trip, User
from app.db.session import get_db
from app.schemas.ai import MEAL_WINDOWS
from app.schemas.trip import (
    COMPANION_MAX_JSON_CHARS,
    BudgetSummary,
    CloneResponse,
    ShareResponse,
    TripCompanion,
    TripCompanionPatch,
    TripCompanionResponse,
    TripCreate,
    TripDetailOut,
    TripItemUpdate,
    TripListOut,
    TripOut,
    TripUpdate,
)
from app.services.billing_service import enforce_saved_trips_limit
from app.services.exposure_service import (
    exposure_owner_key,
    safe_record_shown,
    safe_record_visited,
)
from app.services.meal_planning import meal_at
from app.services.notification_service import safe_create_notification
from app.services.place_descriptions import with_descriptions
from app.utils.time import utc_now

router = APIRouter(prefix="/trips", tags=["trips"])


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _parse_items(trip: Trip) -> list[dict]:
    try:
        items = json.loads(trip.itinerary_json) if trip.itinerary_json else []
        # Old clients could save arbitrary extra keys. Drop their stale translations
        # before comparisons, check-in updates and either clone path reuse the items.
        for item in items:
            if isinstance(item, dict):
                item.pop("description_i18n", None)
        return items
    except (json.JSONDecodeError, TypeError):
        return []


def _with_meal(item: dict) -> dict:
    if not any(field in item for field in ("start_time", "meal", "is_lunch", "activity_kind")):
        return item
    raw_meal = item.get("meal")
    if raw_meal in MEAL_WINDOWS:
        meal = raw_meal
    elif item.get("activity_kind"):
        meal = None
    else:
        meal = meal_at(item.get("category"), item.get("start_time"))
    return {**item, "meal": meal, "is_lunch": meal == "lunch"}


def _parse_prefs(trip: Trip) -> list[str]:
    try:
        return json.loads(trip.preferences) if trip.preferences else []
    except (json.JSONDecodeError, TypeError):
        return []


def _parse_companion(trip: Trip) -> TripCompanion:
    """Owner companion data (T-218). Invalid or legacy JSON degrades to empty sections."""
    raw = getattr(trip, "companion_json", None)
    if not raw:
        return TripCompanion()
    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return TripCompanion()
    if not isinstance(data, dict):
        return TripCompanion()
    try:
        return TripCompanion.model_validate(data)
    except ValueError:
        # Keep each valid section instead of dropping everything.
        kept: dict = {}
        for key in TripCompanion.model_fields:
            if key not in data:
                continue
            try:
                TripCompanion.model_validate({key: data[key]})
            except ValueError:
                continue
            kept[key] = data[key]
        return TripCompanion.model_validate(kept)


def _dump_companion(companion: TripCompanion) -> str:
    return json.dumps(companion.model_dump(mode="json"), ensure_ascii=False, separators=(",", ":"))


def _public_items(items: list[dict]) -> list[dict]:
    """Remove account, check-in, expense, and other private data recursively."""
    private_fragments = (
        "user",
        "session",
        "email",
        "phone",
        "checkin",
        "cost",
        "budget",
        "expense",
        "private",
    )

    def clean(value):
        if isinstance(value, dict):
            cleaned = {}
            for key, item in value.items():
                key_lower = key.lower()
                if key_lower == "visited":
                    cleaned[key] = False
                elif key_lower in {"note", "notes"}:
                    continue
                elif key_lower != "estimated_cost" and any(
                    fragment in key_lower for fragment in private_fragments
                ):
                    continue
                else:
                    cleaned[key] = clean(item)
            return cleaned
        if isinstance(value, list):
            return [clean(item) for item in value]
        return value

    result = []
    for item in items:
        cleaned = clean(item)
        if isinstance(cleaned, dict):
            cleaned["visited"] = False
        result.append(cleaned)
    return result


def _clone_items(items: list[dict]) -> list[dict]:
    """Reset per-stop execution state (visited & check-in media/notes) when cloning."""
    cloned = []
    for item in items:
        if not isinstance(item, dict):
            cloned.append(item)
            continue
        copy_item = {key: value for key, value in item.items() if "checkin" not in key.lower()}
        copy_item["visited"] = False
        cloned.append(copy_item)
    return cloned


def _clone_companion(source: Trip) -> str | None:
    """A copy keeps the day anchors (a plan), not expenses or packing (execution state)."""
    companion = _parse_companion(source)
    if not companion.anchors:
        return None
    kept = TripCompanion(anchors=companion.anchors, anchor_transit_vnd=companion.anchor_transit_vnd)
    return _dump_companion(kept)


def _public_trip_projection(trip: Trip) -> tuple[TripOut, list[dict]]:
    """Return the shared-trip view used by both public reads and clones."""
    public_items = [_with_meal(item) for item in _public_items(_parse_items(trip))]
    public_trip = _trip_out(trip).model_copy(
        update={
            "budget": 0,
            "total_estimated": 0,
            "place_count": len(public_items),
            "special_notes": None,
            "travel_date": None,
            # The start address can be the owner's home (street, alley): never share it.
            "start_location": None,
            "start_lat": None,
            "start_lng": None,
        }
    )
    return public_trip, public_items


def _compute_budget(trip: Trip, items: list[dict]) -> BudgetSummary:
    """Single source of a trip's estimated total (detail page, My Trips list, clones).

    `anchor_transit_cost` is the owner's start/return-anchor leg cost, computed by the
    client from the same leg pricing it shows and stored with the companion data.
    """
    member_count = trip.member_count or (1 if trip.companion == "solo" else 4)
    activities_unit = sum(int(it.get("estimated_cost", 0) or 0) for it in items)
    activities_total = activities_unit * member_count

    transit_total = 0
    for it in items:
        ti = it.get("transit_info")
        if ti:
            fare = int(ti.get("estimated_fare_vnd", 0) or 0)
            mode = ti.get("mode", "")
            if mode == "grab_bike":
                transit_total += fare * member_count
            else:
                transit_total += fare
    transit_total = 0 if trip.transport_mode == "self_drive" else transit_total + len(items) * 5000
    anchor_transit = (
        0 if trip.transport_mode == "self_drive" else _parse_companion(trip).anchor_transit_vnd
    )
    transit_total = max(0, transit_total + anchor_transit)

    total = activities_total + transit_total
    target = trip.budget or 0
    # Integer half-up rounding matches Math.round in the client budget summary.
    pct = (200 * total + target) // (2 * target) if target else 0
    health = (
        "over_budget"
        if total > target
        else ("near_budget" if total > target * 0.85 else "under_budget")
    )

    return BudgetSummary(
        total_budget=target,
        total_estimated=total,
        activities_cost=activities_total,
        transit_cost=transit_total,
        member_count=member_count,
        per_person_estimated=(2 * total + member_count) // (2 * member_count),
        percentage=pct,
        health=health,
        anchor_transit_cost=anchor_transit,
    )


def _trip_out(trip: Trip) -> TripOut:
    # Only stored columns: list endpoints defer itinerary_json, never touch it here (T-221).
    return TripOut(
        id=trip.id,
        title=trip.title,
        days=trip.days,
        budget=trip.budget,
        # T-218: every write stores _compute_budget(...).total_estimated in this column, so
        # the list matches the detail page without parsing itinerary_json (deferred, T-221).
        total_estimated=trip.total_estimated,
        place_count=trip.place_count,
        status=trip.status,
        created_at=trip.created_at,
        is_shared=trip.share_token is not None,
        cover_photo=trip.cover_photo,
        cover_place_name=trip.cover_place_name,
        places_per_day=trip.places_per_day,
        companion=trip.companion,
        member_count=trip.member_count,
        transport_mode=trip.transport_mode,
        start_time=trip.start_time,
        end_time=trip.end_time,
        start_location=trip.start_location,
        start_lat=trip.start_lat,
        start_lng=trip.start_lng,
        preferences=_parse_prefs(trip),
        special_notes=trip.special_notes,
        travel_date=trip.travel_date,
        ai_source=trip.ai_source,
        source="saved",
    )


# Catalog `name` keys of the public demo (T-221): real place_id + photo, so /trip/demo
# no longer fires 4x GET /places/demo-N (404) + 4x search fallbacks. Food sits in the
# 12:00 slot of each day. test_trips.py checks every name still exists in the catalog.
DEMO_PLACE_NAMES = (
    "HCMC Opera House",
    "Saigon Central Post Office",
    "Cơm Tấm Dì Út",
    "Reunification Palace",
    "HCMC Fine Arts Museum",
    "Ben Thanh Market",
    "Cơm Niêu Sài Gòn",
    "FAHASA - Nguyen Hue Bookstore",
    "War Remnants Museum",
    "The Golden Dragon Water Puppet Theater",
    "Cơm tấm Sao Mai",
    "Tao Dan Park",
)
_LH3_SIZE = re.compile(r"=[wsh]\d+[^=/]*$")


def _demo_photo(url: str | None) -> str | None:
    """Timeline cards are 480x360 at most; Google's lh3 CDN resizes for free."""
    if url and url.startswith("https://lh3.googleusercontent.com/"):
        return _LH3_SIZE.sub("", url) + "=w480-h360-k-no"
    return url


@functools.cache
def _demo_catalog_rows() -> tuple[dict, ...]:
    from app.db.hcmc_data import PLACES

    by_name = {row["name"]: row for row in PLACES}
    return tuple(by_name[name] for name in DEMO_PLACE_NAMES if name in by_name)


def _demo_trip_response() -> TripDetailOut:
    """Build the read-only itinerary used by the public /trip/demo page."""
    places = [
        (
            row["id"],
            row.get("name_vi") or row["name"],
            row["category"],
            row["district"],
            row["latitude"],
            row["longitude"],
            int(row.get("entry_fee_vnd") or 0),
            bool(row.get("is_indoor")),
            row.get("address"),
            _demo_photo(row.get("photo_url")),
            row.get("average_rating") or 4.6,
        )
        for row in _demo_catalog_rows()
    ]
    time_slots = (("08:00", "09:30"), ("10:00", "11:30"), ("12:00", "13:30"), ("15:00", "16:30"))
    items: list[dict] = []
    for index, place in enumerate(places):
        place_id, name, category, district, latitude, longitude, cost, indoor = place[:8]
        address, photo_url, rating = place[8:]
        day_number, order_index = divmod(index, 4)
        start_time, end_time = time_slots[order_index]
        transit = (
            None
            if order_index == 0
            else {
                "duration_min": 15,
                "distance_km": 1.2,
                "mode": "walk" if order_index == 1 else "grab_bike",
                "estimated_fare_vnd": 0 if order_index == 1 else 18000,
                "start_time": time_slots[order_index - 1][1],
                "end_time": start_time,
            }
        )
        items.append(
            {
                "place_id": place_id,
                "place_name": name,
                "category": category,
                "description": f"Điểm tham quan tiêu biểu tại {district}, TP. Hồ Chí Minh.",
                "address": address or f"{district}, TP. Hồ Chí Minh",
                "photo_url": photo_url,
                "district": district,
                "latitude": latitude,
                "longitude": longitude,
                "estimated_cost": cost,
                "editorial_score": rating,
                "is_indoor": indoor,
                "day_number": day_number + 1,
                "order_index": order_index + 1,
                "time_slot": f"{start_time} - {end_time}",
                "start_time": start_time,
                "end_time": end_time,
                "meal": meal_at(category, start_time),
                "is_lunch": meal_at(category, start_time) == "lunch",
                "transit_info": transit,
                "visited": False,
                "is_accepted": True,
            }
        )

    trip = TripOut(
        id="demo",
        title="Khám phá Sài Gòn 3 ngày",
        days=3,
        budget=5_000_000,
        total_estimated=sum(item["estimated_cost"] for item in items) * 4,
        place_count=len(items),
        status="completed",
        created_at=datetime(2025, 1, 1, tzinfo=timezone.utc),
        is_shared=False,
        places_per_day=4,
        companion="group",
        member_count=4,
        transport_mode="grab_bike",
        start_location="Quận 1, TP. Hồ Chí Minh",
        start_lat=10.7769,
        start_lng=106.7009,
        preferences=["food", "culture"],
        source="demo",
    )
    return TripDetailOut(
        trip=trip,
        itinerary_items=items,
        budget_summary=_compute_budget(trip, items),
    )


def _owner_filter(owner: TripOwner):
    if owner.user is not None:
        return Trip.user_id == owner.user.id
    return and_(Trip.user_id.is_(None), Trip.session_id == owner.session_id)


def _exposure_key(owner: TripOwner) -> str | None:
    return exposure_owner_key(owner.user.id if owner.user else None, owner.session_id)


def _owner_fields(owner: TripOwner) -> dict:
    if owner.user is not None:
        return {"user_id": owner.user.id, "session_id": None}
    return {"user_id": None, "session_id": owner.session_id}


async def _enforce_guest_trip_limit(owner: TripOwner, db: AsyncSession) -> None:
    if owner.session_id is None:
        return
    guest_trip_count = await db.scalar(
        select(func.count()).select_from(Trip).where(_owner_filter(owner))
    )
    if guest_trip_count >= 30:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="TRIP_SESSION_LIMIT_REACHED",
        )


async def _get_owned_trip(trip_id: str, owner: TripOwner, db: AsyncSession) -> Trip:
    result = await db.execute(select(Trip).where(Trip.id == trip_id, _owner_filter(owner)))
    trip = result.scalar_one_or_none()
    if trip is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="NOT_FOUND")
    return trip


async def _next_clone_title(source_title: str, owner: TripOwner, db: AsyncSession) -> str:
    """Return the first available numbered copy title, e.g. ``Trip (1)``."""
    base_title = source_title.strip()
    base_title = re.sub(r"(?:\s*\(bản sao\))+$", "", base_title, flags=re.IGNORECASE).rstrip()
    match = re.fullmatch(r"(.*?)\s*\((\d+)\)", base_title)
    if match:
        base_title = match.group(1).rstrip()
    result = await db.execute(select(Trip.title).where(_owner_filter(owner)))
    existing = set(result.scalars().all())
    number = 1
    while f"{base_title} ({number})" in existing:
        number += 1
    return f"{base_title} ({number})"


# ---------------------------------------------------------------------------
# POST / — Create a new trip
# ---------------------------------------------------------------------------
@router.post("/", response_model=TripOut, status_code=status.HTTP_201_CREATED)
async def create_trip(
    payload: TripCreate,
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
):
    await enforce_saved_trips_limit(db, owner)
    await _enforce_guest_trip_limit(owner, db)

    items = [item.as_stored_item() for item in payload.itinerary_items]
    cover_photo = items[0].get("photo_url") if items else None
    cover_place_name = items[0].get("place_name") if items else None

    trip = Trip(
        **_owner_fields(owner),
        title=payload.title,
        days=payload.days,
        budget=payload.budget or 5000000,
        places_per_day=payload.places_per_day,
        companion=payload.companion,
        member_count=payload.member_count,
        transport_mode=payload.transport_mode,
        start_time=payload.start_time,
        end_time=payload.end_time,
        start_location=payload.start_location,
        start_lat=payload.start_lat,
        start_lng=payload.start_lng,
        preferences=json.dumps(payload.preferences),
        special_notes=payload.special_notes,
        travel_date=payload.travel_date,
        ai_source="fallback" if payload.source == "fallback" else payload.ai_source,
        status="completed",
        itinerary_json=json.dumps(items),
        place_count=len(items),
        cover_photo=cover_photo,
        cover_place_name=cover_place_name,
    )
    # Every field the budget reads is set above, so price it before the INSERT: one
    # flush instead of flush + refresh + UPDATE + refresh (T-221). The flush fills the
    # Python-side defaults (id, created_at) used below.
    trip.total_estimated = _compute_budget(trip, items).total_estimated
    db.add(trip)
    await db.flush()

    # T-174: every distinct place of the saved plan counts once as shown to this owner.
    await safe_record_shown(db, _exposure_key(owner), (item.get("place_id") for item in items))

    is_fallback = trip.ai_source == "fallback"
    await safe_create_notification(
        db,
        **_owner_fields(owner),
        type="trip_fallback" if is_fallback else "trip_created",
        title="Lịch trình dự phòng đã lưu" if is_fallback else "Đã lưu lịch trình mới",
        body=(
            f'AI đang quá tải, đã dùng lịch dự phòng cho chuyến "{trip.title}".'
            if is_fallback
            else f'Chuyến đi "{trip.title}" ({trip.days} ngày) đã sẵn sàng.'
        ),
        link=f"/trip/{trip.id}",
        meta={"trip_id": trip.id, "source": trip.ai_source or payload.source or "gemini"},
    )

    # The client navigates to the detail page as soon as this response returns.
    # Commit here so the follow-up GET can always see the newly created trip.
    await db.commit()

    return _trip_out(trip)


# ---------------------------------------------------------------------------
# GET /me — List user's trips
# ---------------------------------------------------------------------------
@router.get("/me", response_model=TripListOut)
async def list_my_trips(
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
):
    # The list never shows stops: leave the (possibly multi-MB, check-in photos)
    # itinerary_json column out of the SELECT (T-221).
    result = await db.execute(
        select(Trip)
        .options(defer(Trip.itinerary_json))
        .where(_owner_filter(owner))
        .order_by(Trip.created_at.desc())
    )
    trips = result.scalars().all()
    return TripListOut(trips=[_trip_out(t) for t in trips])


# ---------------------------------------------------------------------------
# GET /{trip_id} — Trip detail
# ---------------------------------------------------------------------------
@router.get("/demo", response_model=TripDetailOut)
async def get_demo_trip():
    """Public, read-only demo itinerary; no user or database row is required."""
    return _demo_trip_response()


@router.get("/{trip_id}", response_model=TripDetailOut)
async def get_trip(
    trip_id: str,
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
):
    trip = await _get_owned_trip(trip_id, owner, db)
    items = _parse_items(trip)
    budget = _compute_budget(trip, items)

    trip_data = _trip_out(trip)
    # Add extra fields the frontend expects
    trip_dict = trip_data.model_dump()

    return TripDetailOut(
        trip=TripOut(**trip_dict),
        itinerary_items=[_with_meal(item) for item in items],
        budget_summary=budget,
        companion=_parse_companion(trip),
    )


# ---------------------------------------------------------------------------
# PUT /{trip_id} — Update trip
# ---------------------------------------------------------------------------
def _ensure_visited_items_locked(
    existing_items: list[dict],
    incoming_items: list[dict],
) -> None:
    """Reject duplicate slots (422) and any PUT mutating/unchecking a visited stop (409)."""
    incoming_by_key: dict[tuple[object, object], dict] = {}
    for item in incoming_items:
        day_num = item.get("day_number")
        order_idx = item.get("order_index")
        if day_num is not None and order_idx is not None:
            key = (day_num, order_idx)
            if key in incoming_by_key:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="DUPLICATE_ITINERARY_SLOT",
                )
            incoming_by_key[key] = item

    for old_item in existing_items:
        if not old_item.get("visited"):
            continue
        key = (old_item.get("day_number"), old_item.get("order_index"))
        new_item = incoming_by_key.get(key)
        if (
            new_item is None
            or not new_item.get("visited")
            or _with_meal(new_item) != _with_meal(old_item)
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="ITEM_VISITED_LOCKED",
            )


@router.put("/{trip_id}", response_model=TripOut)
async def update_trip(
    trip_id: str,
    payload: TripUpdate,
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
):
    trip = await _get_owned_trip(trip_id, owner, db)
    if payload.title is not None:
        trip.title = payload.title
    if payload.status is not None:
        trip.status = payload.status
    if payload.itinerary_items is not None:
        existing_items = _parse_items(trip)
        incoming_items = [item.as_stored_item() for item in payload.itinerary_items]
        _ensure_visited_items_locked(existing_items, incoming_items)
        existing_by_key = {
            (it.get("day_number"), it.get("order_index")): it
            for it in existing_items
            if it.get("day_number") is not None and it.get("order_index") is not None
        }
        now_iso = datetime.now(timezone.utc).isoformat()
        visited_now = []
        for item in incoming_items:
            old_item = existing_by_key.get((item.get("day_number"), item.get("order_index")))
            newly_visited = item.get("visited") and not (old_item and old_item.get("visited"))
            if newly_visited:
                visited_now.append(item.get("place_id"))
            if newly_visited and not item.get("checkin_time"):
                item["checkin_time"] = now_iso
        # T-174: count only places this save adds (e.g. a swap) and stops newly visited.
        owner_key = _exposure_key(owner)
        before = {it.get("place_id") for it in existing_items}
        added = [it.get("place_id") for it in incoming_items if it.get("place_id") not in before]
        await safe_record_shown(db, owner_key, added)
        for place_id in visited_now:
            await safe_record_visited(db, owner_key, place_id)
        trip.itinerary_json = json.dumps(incoming_items)
        trip.place_count = len(incoming_items)
        if incoming_items:
            trip.cover_photo = incoming_items[0].get("photo_url") or trip.cover_photo
            trip.cover_place_name = incoming_items[0].get("place_name") or trip.cover_place_name
        trip.total_estimated = _compute_budget(trip, incoming_items).total_estimated
    trip.updated_at = utc_now()
    await db.flush()
    await db.refresh(trip)
    await db.commit()
    return _trip_out(trip)


@router.patch("/{trip_id}/items/{day_number}/{order_index}")
async def update_trip_item(
    trip_id: str,
    day_number: int,
    order_index: int,
    payload: TripItemUpdate,
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
):
    """Persist a stop's visited state and check-in note/photo."""
    trip = await _get_owned_trip(trip_id, owner, db)
    items = _parse_items(trip)
    item = next(
        (
            value
            for value in items
            if str(value.get("day_number")) == str(day_number)
            and str(value.get("order_index")) == str(order_index)
        ),
        None,
    )
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="TRIP_ITEM_NOT_FOUND")
    updates = payload.model_dump(exclude_unset=True)
    if item.get("visited"):
        is_idempotent_retry = (
            updates.get("visited") is True
            and ("is_accepted" not in updates or updates["is_accepted"] == item.get("is_accepted"))
            and ("photo_url" not in updates or updates["photo_url"] == item.get("checkin_photo"))
            and ("note" not in updates or updates["note"] == item.get("checkin_note"))
        )
        if is_idempotent_retry:
            return {"items": [with_descriptions(_with_meal(value)) for value in items]}
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="ITEM_VISITED_LOCKED",
        )
    if "visited" in updates:
        item["visited"] = updates["visited"]
        if updates["visited"] is True:
            # Visited stops are locked above, so this is always a false -> true change.
            await safe_record_visited(db, _exposure_key(owner), item.get("place_id"))
    if "is_accepted" in updates:
        item["is_accepted"] = updates["is_accepted"]
    if "photo_url" in updates:
        if updates["photo_url"] is not None:
            item["checkin_photo"] = updates["photo_url"]
        else:
            item.pop("checkin_photo", None)
    if "note" in updates:
        if updates["note"] is not None:
            item["checkin_note"] = updates["note"]
        else:
            item.pop("checkin_note", None)
    if updates.get("visited") or updates.get("photo_url") or updates.get("note"):
        item["checkin_time"] = datetime.now(timezone.utc).isoformat()

    trip.itinerary_json = json.dumps(items)
    trip.updated_at = utc_now()
    await db.flush()
    await db.commit()
    return {"items": [with_descriptions(_with_meal(value)) for value in items]}


# ---------------------------------------------------------------------------
# GET/PATCH /{trip_id}/companion — expenses, day anchors, packing (T-218)
# ---------------------------------------------------------------------------
@router.get("/{trip_id}/companion", response_model=TripCompanionResponse)
async def get_trip_companion(
    trip_id: str,
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
):
    trip = await _get_owned_trip(trip_id, owner, db)
    return TripCompanionResponse(
        companion=_parse_companion(trip),
        budget_summary=_compute_budget(trip, _parse_items(trip)),
    )


@router.patch("/{trip_id}/companion", response_model=TripCompanionResponse)
async def update_trip_companion(
    trip_id: str,
    payload: TripCompanionPatch,
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
):
    """Replace only the sections sent; the itinerary itself is never touched here."""
    trip = await _get_owned_trip(trip_id, owner, db)
    current = _parse_companion(trip)
    updates = {
        key: getattr(payload, key)
        for key in payload.model_fields_set
        if getattr(payload, key) is not None
    }
    merged = current.model_copy(update=updates)
    serialized = _dump_companion(TripCompanion.model_validate(merged.model_dump(mode="json")))
    if len(serialized) > COMPANION_MAX_JSON_CHARS:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="COMPANION_TOO_LARGE",
        )
    trip.companion_json = serialized
    items = _parse_items(trip)
    budget = _compute_budget(trip, items)
    trip.total_estimated = budget.total_estimated
    trip.updated_at = utc_now()
    await db.flush()
    await db.commit()
    return TripCompanionResponse(companion=_parse_companion(trip), budget_summary=budget)


# ---------------------------------------------------------------------------
# DELETE /{trip_id}
# ---------------------------------------------------------------------------
@router.delete("/{trip_id}")
async def delete_trip(
    trip_id: str,
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
):
    trip = await _get_owned_trip(trip_id, owner, db)
    await db.delete(trip)
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# POST /{trip_id}/clone — Duplicate trip
# ---------------------------------------------------------------------------
@router.post("/{trip_id}/clone", response_model=CloneResponse)
async def clone_trip(
    trip_id: str,
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
):
    source = await _get_owned_trip(trip_id, owner, db)
    await enforce_saved_trips_limit(db, owner)
    await _enforce_guest_trip_limit(owner, db)
    new_trip = Trip(
        **_owner_fields(owner),
        title=await _next_clone_title(source.title, owner, db),
        days=source.days,
        budget=source.budget,
        total_estimated=source.total_estimated,
        place_count=source.place_count,
        places_per_day=source.places_per_day,
        companion=source.companion,
        member_count=source.member_count,
        transport_mode=source.transport_mode,
        start_time=source.start_time,
        end_time=source.end_time,
        start_location=source.start_location,
        start_lat=source.start_lat,
        start_lng=source.start_lng,
        preferences=source.preferences,
        special_notes=source.special_notes,
        travel_date=source.travel_date,
        ai_source=source.ai_source,
        status="completed",
        itinerary_json=json.dumps(_clone_items(_parse_items(source))),
        cover_photo=source.cover_photo,
        cover_place_name=source.cover_place_name,
        companion_json=_clone_companion(source),
    )
    db.add(new_trip)
    await db.flush()
    await db.refresh(new_trip)
    await db.commit()
    return CloneResponse(id=new_trip.id, trip=_trip_out(new_trip))


# ---------------------------------------------------------------------------
# POST /{trip_id}/share — Generate share link
# ---------------------------------------------------------------------------
@router.post("/{trip_id}/share", response_model=ShareResponse)
async def create_share_link(
    trip_id: str,
    request: Request,
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
):
    trip = await _get_owned_trip(trip_id, owner, db)
    if not trip.share_token:
        trip.share_token = secrets.token_urlsafe(16)
        trip.updated_at = utc_now()
        await db.flush()
        await db.refresh(trip)

    await db.commit()
    # Share URL points to frontend
    share_url = f"{request.headers.get('origin', 'http://localhost:5173')}/s/{trip.share_token}"
    return ShareResponse(token=trip.share_token, share_url=share_url)


# ---------------------------------------------------------------------------
# DELETE /{trip_id}/share — Revoke share link
# ---------------------------------------------------------------------------
@router.delete("/{trip_id}/share")
async def revoke_share_link(
    trip_id: str,
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
):
    trip = await _get_owned_trip(trip_id, owner, db)
    trip.share_token = None
    trip.updated_at = utc_now()
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# GET /shared/{token} — Public shared trip (no auth required)
# ---------------------------------------------------------------------------
@router.get("/shared/{token}", response_model=TripDetailOut)
async def get_shared_trip(token: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Trip).where(Trip.share_token == token))
    trip = result.scalar_one_or_none()
    if trip is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SHARE_TOKEN_INVALID")

    # Do not expose budget or other account details on the public page.
    trip_data, public_items = _public_trip_projection(trip)

    return TripDetailOut(
        trip=trip_data,
        itinerary_items=public_items,
        budget_summary=BudgetSummary(),
    )


# ---------------------------------------------------------------------------
# POST /shared/{token}/clone — Clone shared trip (requires auth)
# ---------------------------------------------------------------------------
@router.post("/shared/{token}/clone", response_model=CloneResponse)
async def clone_shared_trip(
    token: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(Trip).where(Trip.share_token == token))
    source = result.scalar_one_or_none()
    if source is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SHARE_TOKEN_INVALID")

    public_trip, public_items = _public_trip_projection(source)
    owner = TripOwner(user=user)
    await enforce_saved_trips_limit(db, owner)
    new_trip = Trip(
        **_owner_fields(owner),
        title=await _next_clone_title(public_trip.title, owner, db),
        days=public_trip.days,
        # The public view hides the owner's budget; set a usable one below.
        budget=0,
        total_estimated=public_trip.total_estimated,
        place_count=public_trip.place_count,
        places_per_day=public_trip.places_per_day,
        companion=public_trip.companion,
        member_count=public_trip.member_count,
        transport_mode=public_trip.transport_mode,
        start_time=public_trip.start_time,
        end_time=public_trip.end_time,
        start_location=public_trip.start_location,
        start_lat=public_trip.start_lat,
        start_lng=public_trip.start_lng,
        preferences=json.dumps(public_trip.preferences, ensure_ascii=False),
        special_notes=public_trip.special_notes,
        status="completed",
        itinerary_json=json.dumps(public_items, ensure_ascii=False),
        travel_date=None,
        ai_source=public_trip.ai_source,
        cover_photo=public_trip.cover_photo,
        cover_place_name=public_trip.cover_place_name,
    )
    # Recalculate the account copy from the sanitized public itinerary. In
    # particular, do not persist the public-view placeholder total of zero.
    new_trip.total_estimated = _compute_budget(new_trip, public_items).total_estimated
    # Private copy budget: at least 5M VND and 20% above the recomputed estimate
    # (rounded up to 100k) so large trips do not start as over_budget.
    new_trip.budget = max(5_000_000, (new_trip.total_estimated * 12 // 10 // 100_000 + 1) * 100_000)
    db.add(new_trip)
    await db.flush()
    await db.refresh(new_trip)

    if source.user_id != user.id:
        await safe_create_notification(
            db,
            user_id=source.user_id,
            session_id=source.session_id if source.user_id is None else None,
            type="trip_cloned",
            dedupe_key=f"trip_cloned:{source.id}:{user.id}",
            title="Lịch trình chia sẻ vừa được sao chép",
            body=f'Một du khách vừa lưu bản sao từ chuyến đi "{source.title}" của bạn.',
            link=f"/trip/{source.id}",
            meta={"trip_id": source.id},
        )

    await db.commit()
    return CloneResponse(id=new_trip.id, trip=_trip_out(new_trip))

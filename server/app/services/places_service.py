"""
places_service.py — Business logic for searching and filtering the local HCMC catalog.
Author  : Ngô Tấn Đạt (Member 3 — Places & Interactive Map)

Key features:
  - 100% SQLAlchemy ORM (compatible with SQLite dev & PostgreSQL/Supabase prod).
  - Search places by keyword, district, category, indoor/outdoor.
  - Safe distance calculation with Haversine formula + numerical clamping [-1, 1].
"""

from __future__ import annotations

import math
from typing import Any
from uuid import UUID

from sqlalchemy import Select, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Place
from app.services.activity_kinds import CONCRETE_KINDS, SESSIONS, kind_of, session_ok
from app.services.interests import INTEREST_DEFINITIONS, matches_any, remember_catalog_fields

# The AI planner only uses places rated at least this (endpoints/ai.py _load_catalog).
_PLANNER_MIN_RATING = 4.0


def _apply_place_filters(
    stmt: Select[Any],
    *,
    q: str | None = None,
    district: str | None = None,
    category: str | None = None,
    is_indoor: bool | None = None,
) -> Select[Any]:
    """Apply shared active, search, district, category, and indoor filters to a query."""
    stmt = stmt.where(Place.is_active.is_(True))

    if q and q.strip():
        term = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                Place.name.ilike(term),
                Place.name_vi.ilike(term),
                Place.name_en.ilike(term),
                Place.address.ilike(term),
                Place.tags.ilike(term),
                Place.description.ilike(term),
            )
        )

    if district and district.strip():
        stmt = stmt.where(Place.district == district.strip())

    if category and category.strip():
        stmt = stmt.where(Place.category == category.strip().lower())

    if is_indoor is not None:
        stmt = stmt.where(Place.is_indoor == is_indoor)

    return stmt


async def count_places(
    db: AsyncSession,
    *,
    q: str | None = None,
    district: str | None = None,
    category: str | None = None,
    is_indoor: bool | None = None,
) -> int:
    """Return total active places matching filters using SQL COUNT(*)."""
    count_stmt = _apply_place_filters(
        select(func.count()).select_from(Place),
        q=q,
        district=district,
        category=category,
        is_indoor=is_indoor,
    )
    total = await db.scalar(count_stmt)
    return int(total or 0)


async def active_districts(db: AsyncSession) -> list[dict]:
    count = func.count(Place.id).label("count")
    query = (
        select(Place.district, count)
        .where(Place.is_active.is_(True), Place.district.is_not(None), Place.district != "")
        .group_by(Place.district)
        .order_by(count.desc(), Place.district)
    )
    return [dict(row) for row in (await db.execute(query)).mappings()]


async def catalog_stats(db: AsyncSession) -> dict[str, Any]:
    """Landing-page counts in one query (T-221); same rules as catalogSnapshot.json."""
    rows = await db.execute(
        select(Place.district, Place.category, Place.entry_fee_vnd).where(
            Place.is_active.is_(True)
        )
    )
    total = food_cafe = cheap_food = 0
    districts: dict[str, int] = {}
    categories: dict[str, int] = {}
    for district, category, fee in rows:
        total += 1
        if district:
            districts[district] = districts.get(district, 0) + 1
        key = (category or "").lower()
        if key:
            categories[key] = categories.get(key, 0) + 1
        if key in ("food", "cafe"):
            food_cafe += 1
            if (fee or 0) <= 100_000:
                cheap_food += 1
    return {
        "total": total,
        "districts": districts,
        "categories": categories,
        "food_cafe_count": food_cafe,
        "cheap_food_count": cheap_food,
    }


async def count_interest_matches(
    db: AsyncSession, *, interests: list[str], districts: list[str]
) -> dict[str, Any]:
    """Count matching catalog rows and return up to six photos in display order."""
    keys = [key for key in dict.fromkeys(interests) if key in INTEREST_DEFINITIONS]
    stmt = _apply_place_filters(
        select(
            Place.id,
            func.coalesce(Place.name_vi, Place.name).label("name_vi"),
            Place.photo_url,
            Place.category,
            Place.tags,
        )
    )
    if districts:
        stmt = stmt.where(Place.district.in_(districts))
    photo_rank = case(
        (func.coalesce(func.trim(Place.photo_url), "") == "", 2),
        (Place.photo_url.ilike("%unsplash%"), 1),
        else_=0,
    )
    rows = await db.execute(
        stmt.order_by(
            photo_rank,
            Place.average_rating.desc().nulls_last(),
            Place.id,
        )
    )
    count = 0
    samples = []
    for row in rows.mappings():
        if keys and not matches_any(row, keys):
            continue
        count += 1
        if len(samples) < 6:
            samples.append({field: row[field] for field in ("id", "name_vi", "photo_url")})
    return {"count": count, "samples": samples}


async def count_activity_availability(
    db: AsyncSession, *, districts: list[str]
) -> dict[str, dict[str, dict[str, int]]]:
    """Active places per activity kind and session (T-206), for the day-plan form.

    Counts the rows the planner can use (active, rated >= 4.0) in the given districts,
    or the whole city when none is given. A session counts a place by its best_times.
    """
    stmt = select(Place.type_code, Place.category, Place.best_times).where(
        Place.is_active.is_(True), Place.average_rating >= _PLANNER_MIN_RATING
    )
    if districts:
        stmt = stmt.where(Place.district.in_(districts))
    kinds = {kind: dict.fromkeys(SESSIONS, 0) for kind in CONCRETE_KINDS}
    for row in (await db.execute(stmt)).mappings():
        place = _Row(row["type_code"], row["category"], row["best_times"])
        kind = kind_of(place)
        if kind is None:
            continue
        for session in SESSIONS:
            if session_ok(place, session):
                kinds[kind][session] += 1
    return {"kinds": kinds}


class _Row:
    __slots__ = ("type_code", "category", "best_times")

    def __init__(self, type_code: str | None, category: str | None, best_times: Any) -> None:
        self.type_code, self.category, self.best_times = type_code, category, best_times


async def search_places(
    db: AsyncSession,
    *,
    q: str | None = None,
    district: str | None = None,
    category: str | None = None,
    is_indoor: bool | None = None,
    limit: int | None = 20,
    offset: int = 0,
) -> list[dict[str, Any]]:
    """
    Search places with optional filters using SQLAlchemy ORM.
    Compatible with SQLite and PostgreSQL.

    Args:
        db       : async SQLAlchemy session.
        q        : free-text search on name, name_vi, address, tags, description.
        district : exact district filter (e.g. "Quận 1", "TP. Thủ Đức").
        category : attraction | food | cafe | culture | shopping | park | entertainment.
        is_indoor: True / False / None (all).
        limit    : pagination page size.
        offset   : pagination offset.

    Returns:
        List of place dicts ready to be serialised by FastAPI endpoints.
    """
    stmt = _apply_place_filters(
        select(Place),
        q=q,
        district=district,
        category=category,
        is_indoor=is_indoor,
    )

    # Cross-database NULLS LAST ordering:
    # Places with rating appear first (sorted descending), nulls appear last.
    stmt = (
        stmt.order_by(
            case((Place.average_rating.is_(None), 1), else_=0),
            Place.average_rating.desc(),
            Place.name.asc(),
        )
        .limit(limit)
        .offset(offset)
    )

    result = await db.execute(stmt)
    rows = [place.to_dict() for place in result.scalars()]
    remember_catalog_fields(rows)
    return rows


async def search_places_with_count(
    db: AsyncSession,
    *,
    q: str | None = None,
    district: str | None = None,
    category: str | None = None,
    is_indoor: bool | None = None,
    limit: int = 20,
    offset: int = 0,
) -> tuple[list[dict[str, Any]], int]:
    """Return paginated places and the full matching COUNT(*) total."""
    total = await count_places(
        db,
        q=q,
        district=district,
        category=category,
        is_indoor=is_indoor,
    )
    if total == 0:
        return [], 0
    places = await search_places(
        db,
        q=q,
        district=district,
        category=category,
        is_indoor=is_indoor,
        limit=limit,
        offset=offset,
    )
    return places, total


async def get_place_by_id(
    db: AsyncSession,
    place_id: str | UUID,
) -> dict[str, Any] | None:
    """Return an active place from the local catalog by ID."""
    stmt = select(Place).where(Place.id == str(place_id), Place.is_active.is_(True))
    result = await db.execute(stmt)
    place_obj = result.scalar_one_or_none()
    return place_obj.to_dict() if place_obj is not None else None


# ---------------------------------------------------------------------------
# Distance calculation (Haversine with numerical clamping)
# ---------------------------------------------------------------------------
def _haversine_distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """
    Calculate great-circle distance between two points on the Earth (in km)
    using the Haversine formula with numerical clamping to prevent math domain errors.
    """
    R = 6371.0  # Earth's radius in kilometers
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    delta_phi = math.radians(lat2 - lat1)
    delta_lambda = math.radians(lon2 - lon1)

    a = (
        math.sin(delta_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(delta_lambda / 2.0) ** 2
    )
    # [Bug fix] Clamp 'a' to [0.0, 1.0] to prevent floating point inaccuracies
    # from causing math domain error in sqrt or atan2 when coords are identical or close.
    a = max(0.0, min(1.0, a))
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
    return R * c


async def get_nearby_places(
    db: AsyncSession,
    *,
    latitude: float,
    longitude: float,
    radius_km: float = 2.0,
    category: str | None = None,
    is_indoor: bool | None = None,
    limit: int = 10,
) -> list[dict[str, Any]]:
    """
    Find places within a given radius (km) for the Swap Place feature.
    Uses a database bounding-box pre-filter + exact Haversine calculation in Python.
    100% compatible with both SQLite and PostgreSQL.

    Args:
        db         : async SQLAlchemy session.
        latitude   : center latitude.
        longitude  : center longitude.
        radius_km  : search radius in kilometres (default 2 km).
        category   : optional category filter.
        is_indoor  : optional indoor filter.
        limit      : max results.

    Returns:
        List of place dicts ordered by ascending distance, with 'distance_km'.
    """
    # 1 degree lat ~ 110.574 km; 1 degree lon ~ 111.320 * cos(lat) km
    lat_delta = (radius_km * 1.1) / 110.574
    cos_lat = math.cos(math.radians(latitude))
    lon_delta = (radius_km * 1.1) / (111.320 * max(0.01, abs(cos_lat)))

    stmt = select(Place).where(
        Place.is_active.is_(True),
        Place.latitude.between(latitude - lat_delta, latitude + lat_delta),
        Place.longitude.between(longitude - lon_delta, longitude + lon_delta),
    )

    if category and category.strip():
        stmt = stmt.where(Place.category == category.strip().lower())

    if is_indoor is not None:
        stmt = stmt.where(Place.is_indoor == is_indoor)

    result = await db.execute(stmt)
    candidates = result.scalars().all()

    # Compute exact distance and filter within radius
    nearby: list[tuple[float, dict[str, Any]]] = []
    for p in candidates:
        dist = _haversine_distance_km(latitude, longitude, p.latitude, p.longitude)
        if dist <= radius_km:
            p_dict = p.to_dict()
            p_dict["distance_km"] = round(dist, 3)
            nearby.append((dist, p_dict))

    # Sort by distance ascending
    nearby.sort(key=lambda item: item[0])

    return [item[1] for item in nearby[:limit]]

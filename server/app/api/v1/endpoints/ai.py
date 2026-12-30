"""REST endpoints for AI trip concepts, itinerary generation, and Smart Swap."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.trips import _get_owned_trip, _owner_filter
from app.core.config import settings
from app.core.dependencies import TripOwner, get_optional_user, get_owner
from app.core.rate_limit import check_ai_rate_limit
from app.core.request_ip import _client_ip
from app.db.models import Trip, User
from app.db.session import get_db
from app.schemas.ai import (
    ConceptResponse,
    PlaceResponse,
    SmartSwapRequest,
    SmartSwapResponse,
    SwapPrefetchRequest,
    SwapPrefetchResponse,
    TripConceptRequest,
    TripGenerationRequest,
)
from app.schemas.billing import BillingMeOut, PlanLimitErrorOut
from app.schemas.localized_places import LocalizedItinerary
from app.services.billing_service import (
    PlanLimitReachedError,
    build_owner_key,
    check_quota,
    current_month_period,
    enforce_max_days,
    get_entitlements,
    ip_owner_key,
    update_quota,
)
from app.services.exposure_service import exposure_owner_key, safe_load_exposure
from app.services.gemini_service import GeminiService, GeminiServiceError, NoSwapAlternatives
from app.services.place_descriptions import with_descriptions
from app.services.places_service import active_districts, search_places
from app.services.swap_service import _prefetch, _trip_lock

router = APIRouter(prefix="/ai", tags=["AI"], responses={402: {"model": PlanLimitErrorOut}})
DBSession = Annotated[AsyncSession, Depends(get_db)]

_CATEGORY_MAP = {
    "attraction": "sightseeing",
    "culture": "sightseeing",
    "park": "nature",
}


def _format_opening_hours(place: dict[str, Any]) -> list[str]:
    opening = place.get("open_time")
    closing = place.get("close_time")
    if opening is None or closing is None:
        return []
    return [f"{str(opening)[:5]} - {str(closing)[:5]}"]


def _normalize_district(district: str | None) -> str | None:
    if not district:
        return district
    normalized = district.strip()
    if normalized.casefold().startswith("tp. "):
        normalized = normalized[4:].strip()
    return normalized


def _to_place_response(place: dict[str, Any]) -> PlaceResponse:
    """Translate the Places database shape into the itinerary UI shape."""
    raw_category = str(place.get("category") or "sightseeing")
    category = _CATEGORY_MAP.get(raw_category, raw_category)
    rating = place.get("average_rating")
    return PlaceResponse(
        place_id=str(place.get("id") or place.get("place_id") or ""),
        place_name=str(place.get("name_vi") or place.get("name") or ""),
        category=category,
        catalog_category=raw_category,
        tags=place.get("tags") or [],
        type_code=place.get("type_code"),
        cuisine_code=place.get("cuisine_code"),
        brand=place.get("brand"),
        duration_min=place.get("duration_min"),
        group_key=place.get("group_key"),
        meal_roles=place.get("meal_roles"),
        best_times=place.get("best_times"),
        description=str(place.get("description") or ""),
        address=str(place.get("address") or ""),
        district=str(place.get("district") or ""),
        latitude=float(place.get("latitude") or 0),
        longitude=float(place.get("longitude") or 0),
        estimated_cost=int(place.get("entry_fee_vnd") or place.get("estimated_cost") or 0),
        photo_url=str(place.get("photo_url") or ""),
        editorial_score=float(rating) if rating is not None else 0.0,
        is_indoor=bool(place.get("is_indoor", False)),
        opening_hours=_format_opening_hours(place),
        suggested_duration=int(place.get("suggested_duration") or 60),
    )


def _get_service(request: Request) -> GeminiService:
    service = getattr(request.app.state, "gemini_service", None)
    if service is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="AI service is not configured.",
        )
    return service


async def _load_catalog(
    db: AsyncSession,
    *,
    district: str | None = None,
) -> list[PlaceResponse]:
    rows = await search_places(db, district=_normalize_district(district), limit=None)
    places = [
        normalized
        for normalized in (_to_place_response(row) for row in rows)
        if normalized.editorial_score >= 4.0
    ]
    if not places:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="No verified places are available for AI planning.",
        )
    return places


async def _validate_meal_districts(payload: TripConceptRequest, db: AsyncSession) -> None:
    requested = {p.district for p in payload.meals if p.area == "district"}
    requested |= {row.district for row in payload.session_districts if row.district}
    if requested and requested.difference(row["district"] for row in await active_districts(db)):
        raise HTTPException(422, "Quận của bữa ăn hoặc buổi phải có địa điểm đang hoạt động.")


async def _load_exposure(
    db: AsyncSession, user: User | None, session_id: str | None
) -> dict[str, int]:
    """T-174: this traveler's shown/visited counters; empty for an anonymous request."""
    key = exposure_owner_key(user.id if user else None, session_id)
    return await safe_load_exposure(db, [key])


def _service_unavailable() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="AI could not create a result from the available place catalog.",
    )


async def _run_with_quota(
    db: AsyncSession,
    user: User | None,
    session_id: str | None,
    request: Request,
    entitlements: BillingMeOut | None,
    metric: str,
    period: str,
    call: Callable[[], Awaitable[Any]],
    *,
    consume: bool = True,
):
    counters = {}
    plan = "free"
    if entitlements:
        plan = entitlements.plan
        owner = build_owner_key(user, session_id)
        limit = getattr(entitlements.limits, metric)
        if owner and limit is not None:
            counters[owner] = limit
        if user is None and metric == "ai_trips_per_month":
            counters[ip_owner_key(_client_ip(request))] = (
                entitlements.limits.guest_ip_ai_trips_per_month
            )
    try:
        if consume:
            await update_quota(db, counters, metric, period, plan)
        else:
            await check_quota(db, counters, metric, period, plan)
    except PlanLimitReachedError as exc:
        body = PlanLimitErrorOut(
            metric=exc.metric,
            used=exc.used,
            limit=exc.limit,
            scope=exc.scope,
            plan=exc.plan,
            upgrade_to=exc.upgrade_to,
        )
        return JSONResponse(status_code=402, content=body.model_dump())
    # Reservation commits its own transaction. Read-only checks and unlimited
    # plans still hold the catalog connection until we end their transaction.
    if db.in_transaction():
        await db.commit()
    try:
        result = await call()
    except BaseException as error:
        if consume:
            await update_quota(db, counters, metric, period, plan, refund=True)
        if isinstance(error, NoSwapAlternatives):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "SWAP_NO_ALTERNATIVES") from error
        if isinstance(error, GeminiServiceError):
            raise _service_unavailable() from error
        raise
    if consume and result.source == "fallback":
        await update_quota(db, counters, metric, period, plan, refund=True)
    return result


@router.post("/concept", response_model=ConceptResponse, summary="Đề xuất concept chuyến đi")
async def suggest_trip_concept(
    payload: TripConceptRequest,
    db: DBSession,
    request: Request,
    user: User | None = Depends(get_optional_user),
    session_id: str | None = Header(default=None, alias="x-session-id"),
) -> ConceptResponse:
    await _validate_meal_districts(payload, db)
    entitlements = await enforce_max_days(db, user, session_id, payload.days)
    check_ai_rate_limit("concept", build_owner_key(user, session_id), _client_ip(request))
    service = _get_service(request)
    places = await _load_catalog(db)
    exposure = await _load_exposure(db, user, session_id)
    return await _run_with_quota(
        db,
        user,
        session_id,
        request,
        entitlements,
        "ai_trips_per_month",
        current_month_period(),
        lambda: service.suggest_concept(payload, places, exposure=exposure),
        consume=False,
    )


@router.post("/generate", response_model=LocalizedItinerary, summary="Tạo lịch trình chi tiết")
async def generate_trip_itinerary(
    payload: TripGenerationRequest,
    db: DBSession,
    request: Request,
    user: User | None = Depends(get_optional_user),
    session_id: str | None = Header(default=None, alias="x-session-id"),
) -> LocalizedItinerary:
    await _validate_meal_districts(payload, db)
    entitlements = await enforce_max_days(db, user, session_id, payload.days)
    service = _get_service(request)
    places = await _load_catalog(db)
    exposure = await _load_exposure(db, user, session_id)

    result = await _run_with_quota(
        db,
        user,
        session_id,
        request,
        entitlements,
        "ai_trips_per_month",
        current_month_period(),
        lambda: service.generate_itinerary(payload, places, exposure=exposure),
    )
    if isinstance(result, JSONResponse):
        return result
    return {
        **result.model_dump(exclude={"itinerary_items"}),
        "itinerary_items": [
            with_descriptions(
                item.model_dump(),
                None if item._note_place_id == item.place_id else payload.language,
            )
            for item in result.itinerary_items
        ],
    }


@router.post(
    "/swap",
    response_model=SmartSwapResponse,
    summary="Gợi ý địa điểm thay thế",
    responses={404: {"description": "SWAP_NO_ALTERNATIVES"}},
)
async def suggest_place_swaps(
    payload: SmartSwapRequest,
    db: DBSession,
    request: Request,
    user: User | None = Depends(get_optional_user),
    session_id: str | None = Header(default=None, alias="x-session-id"),
) -> SmartSwapResponse:
    """One stop: the modal's "Thêm lựa chọn" (counts one swaps_per_trip use, T-212)."""
    check_ai_rate_limit("swap", build_owner_key(user, session_id), _client_ip(request))
    service = _get_service(request)
    # Whole catalog: a type with few places in the stop's district still finds nearby ones.
    places = await _load_catalog(db)

    trip_id = (payload.trip_id or "").strip()
    period = f"trip:{trip_id}" if trip_id else f"month:{current_month_period()}"
    entitlements = (
        await get_entitlements(db, user, session_id) if settings.BILLING_ENFORCE else None
    )
    result = await _run_with_quota(
        db,
        user,
        session_id,
        request,
        entitlements,
        "swaps_per_trip",
        period,
        lambda: service.suggest_swaps(payload, places),
    )
    if isinstance(result, JSONResponse):
        return result
    return {
        **result.model_dump(exclude={"alternatives"}),
        "alternatives": _localized_options(result.alternatives, payload.language),
    }


def _localized_options(options, language):
    return [with_descriptions(option.model_dump(), language) for option in options]


@router.post(
    "/swap-prefetch",
    response_model=SwapPrefetchResponse,
    summary="Tìm sẵn phương án đổi cho mọi điểm của lịch (1 lượt AI)",
    responses={
        404: {"description": "NOT_FOUND"},
        429: {"description": "AI_SWAP_PREFETCH_RATE_LIMITED (header Retry-After)"},
    },
)
async def prefetch_place_swaps(
    payload: SwapPrefetchRequest,
    db: DBSession,
    request: Request,
    owner: TripOwner = Depends(get_owner),
) -> SwapPrefetchResponse:
    """T-212: 2-3 options per stop, saved with the trip. Not counted in swaps_per_trip."""
    check_ai_rate_limit(
        "swap_prefetch", build_owner_key(owner.user, owner.session_id), _client_ip(request)
    )
    service = _get_service(request)
    # Authentication can start a transaction even before waiting for the trip lock.
    if db.in_transaction():
        await db.commit()
    async with _trip_lock(payload.trip_id):
        trip = await _get_owned_trip(payload.trip_id, owner, db)
        places = await _load_catalog(db)
        # Compute on a detached snapshot. A guest trip can be claimed during
        # the provider call, so persist its cache only under the same owner.
        previous_cache = trip.swap_options_json
        db.expunge(trip)
        await db.commit()
        result = await _prefetch(db, trip, service, places, language=payload.language)
        if previous_cache == trip.swap_options_json:
            await _get_owned_trip(payload.trip_id, owner, db)
        else:
            saved = await db.execute(
                update(Trip)
                .where(Trip.id == payload.trip_id, _owner_filter(owner))
                .values(swap_options_json=trip.swap_options_json)
            )
            if saved.rowcount == 0:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "NOT_FOUND")
            await db.commit()
        return {
            **result.model_dump(exclude={"items"}),
            "items": [
                {
                    **item.model_dump(exclude={"alternatives"}),
                    "alternatives": _localized_options(item.alternatives, payload.language),
                }
                for item in result.items
            ],
        }

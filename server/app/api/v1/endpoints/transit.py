"""
transit.py — API endpoints for multi-provider fare estimation and adaptive contingency.
Author  : Đàng Minh Hạo (Backend Developer — Routing & Adaptive)
"""

from __future__ import annotations

import copy
import math
import re
import unicodedata
from datetime import time
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rate_limit import check_transit_rate_limit
from app.core.request_ip import _client_ip
from app.db.models import Place
from app.db.session import get_db
from app.schemas.transit import (
    AlternativePlace,
    AlternativesRequest,
    AlternativesResponse,
    AlternativeTarget,
    ProviderEstimate,
    ReplacedStopInfo,
    TransitAdaptRequest,
    TransitAdaptResponse,
    TransitEstimateRequest,
    TransitEstimateResponse,
)
from app.services.adaptive_alternatives import Alternative, budget_targets, find_alternatives
from app.services.contingency_service import (
    RUSH_HOUR_BUFFER_MINUTES,
    adapt_transit_info,
    get_rain_transport_modes,
    is_rush_hour,
)
from app.services.place_descriptions import lookup
from app.services.places_service import search_places
from app.utils.transit_calculator import (
    WALK_THRESHOLD_KM,
    VehicleFare,
    calculate_transit,
    cars_needed_for_group,
    estimate_ride_fares,
    grab_fare,
    haversine_km,
)

router = APIRouter(prefix="/transit", tags=["Transit & Adaptive"])

DBSession = Annotated[AsyncSession, Depends(get_db)]

_PROVIDER_META: tuple[tuple[str, str], ...] = (
    ("grab", "Grab"),
    ("xanhsm", "Xanh SM"),
    ("be", "Be"),
)

# Nhóm category tương thích để tránh thay điểm ngoài trời (Công viên/Phố đi bộ) thành Tiệm ăn
_COMPATIBLE_CATEGORIES: dict[str, set[str]] = {
    "sightseeing": {"sightseeing", "attraction", "culture"},
    "attraction": {"attraction", "culture", "sightseeing"},
    "culture": {"culture", "attraction", "sightseeing"},
    "park": {"attraction", "culture", "entertainment"},
    "nature": {"attraction", "culture", "entertainment"},
    "food": {"food"},
    "cafe": {"cafe"},
    "shopping": {"shopping"},
    "entertainment": {"entertainment", "attraction", "culture"},
}


def _parse_time_str(value: str | None) -> time | None:
    if not value:
        return None
    parts = value.split(":")
    try:
        hour, minute = int(parts[0]), int(parts[1])
        return time(hour, minute)
    except (ValueError, IndexError) as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Định dạng giờ không hợp lệ (HH:MM): {value}",
        ) from exc


def _coerce_day_number(value: Any) -> int | None:
    """Parse an int or numeric string day_number without mutating the source dict."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip():
        try:
            return int(value.strip())
        except ValueError:
            return None
    return None


def _coerce_float(value: Any) -> float | None:
    """Parse a finite int/float/numeric-string coordinate without mutating source dicts."""
    if isinstance(value, bool) or value is None:
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _normalize_place_name(name: str | None) -> str:
    """Normalize Vietnamese place name (strip parenthetical suffixes and accents) for dedup."""
    if not name:
        return ""
    stripped = re.sub(r"\([^)]*\)", "", str(name))
    stripped = stripped.replace("đ", "d").replace("Đ", "d")
    decomposed = unicodedata.normalize("NFKD", stripped)
    ascii_only = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", ascii_only).strip().lower()


def _is_place_used(
    candidate: Place,
    used_ids: set[str],
    used_norm_names: set[str],
) -> bool:
    if candidate.id in used_ids:
        return True
    for raw_name in (candidate.name, getattr(candidate, "name_vi", None)):
        norm = _normalize_place_name(raw_name)
        if not norm:
            continue
        if norm in used_norm_names:
            return True
        if len(norm) >= 5 and any(
            (len(existing) >= 5 and (norm in existing or existing in norm))
            for existing in used_norm_names
        ):
            return True
    return False


def _format_transit_label(
    mode: str,
    distance_km: float,
    duration_min: int,
    estimated_fare_vnd: int,
) -> str:
    if mode == "walk":
        return f"🚶 {duration_min} min walk ({int(distance_km * 1000)}m)"
    if mode == "self_drive":
        return f"🚗 {duration_min} min"
    return f"🚕 {duration_min} min ride (~₫{estimated_fare_vnd:,})"


def _group_providers(fares: list[VehicleFare]) -> list[ProviderEstimate]:
    by_brand: dict[str, list[VehicleFare]] = {}
    for fare in fares:
        by_brand.setdefault(fare.brand, []).append(fare)

    providers: list[ProviderEstimate] = []
    for provider_id, brand_name in _PROVIDER_META:
        brand_fares = by_brand.get(brand_name, [])
        bike = next((f for f in brand_fares if "bike" in f.vehicle_type.lower()), None)
        car = next((f for f in brand_fares if "bike" not in f.vehicle_type.lower()), None)
        if bike is None and brand_fares:
            bike = brand_fares[0]
        if car is None and brand_fares:
            car = brand_fares[-1]
        if bike is None or car is None:
            continue

        providers.append(
            ProviderEstimate(
                id=provider_id,
                name=brand_name,
                bike_type=bike.vehicle_type,
                bike_fare_vnd=bike.estimated_fare_vnd,
                bike_duration_min=bike.duration_min,
                car_type=car.vehicle_type,
                car_fare_vnd=car.estimated_fare_vnd,
                car_duration_min=car.duration_min,
                duration_min=min(bike.duration_min, car.duration_min),
            )
        )
    return providers


async def _batch_indoor_candidates_by_district(
    db: AsyncSession,
    districts: set[str],
) -> dict[str, list[Place]]:
    """Fetch active indoor places for all target districts in a single query."""
    if not districts:
        return {}
    stmt = (
        select(Place)
        .where(
            Place.is_indoor.is_(True),
            Place.is_active.is_(True),
            Place.district.in_(sorted(districts)),
        )
        .order_by(Place.average_rating.desc())
    )
    result = await db.execute(stmt)
    grouped: dict[str, list[Place]] = {}
    for place in result.scalars().all():
        grouped.setdefault(place.district, []).append(place)
    return grouped


def _pick_same_district_indoor(
    candidates_by_district: dict[str, list[Place]],
    district: str | None,
    category: str | None,
    used_ids: set[str],
    used_norm_names: set[str],
) -> Place | None:
    """Pick an unused indoor place in the SAME district with compatible category."""
    if not district:
        return None
    candidates = candidates_by_district.get(district, [])
    unused = [p for p in candidates if not _is_place_used(p, used_ids, used_norm_names)]
    if not unused:
        return None

    if category:
        norm_cat = category.strip().lower()
        exact_match = next(
            (p for p in unused if (p.category or "").strip().lower() == norm_cat),
            None,
        )
        if exact_match is not None:
            return exact_match

        allowed = _COMPATIBLE_CATEGORIES.get(norm_cat, {norm_cat})
        compatible_match = next(
            (p for p in unused if (p.category or "").strip().lower() in allowed),
            None,
        )
        return compatible_match

    return unused[0]


def _recalculate_non_rain_fare(
    transit: dict[str, Any], default_mode: str, member_count: int
) -> int:
    """Recalculate non-rain fare from distance_km for legacy stops missing original_fare_vnd."""
    return grab_fare(
        float(transit.get("distance_km") or 0),
        default_mode,
        cars=cars_needed_for_group(member_count),
    )


def _leg_in_rush(item: dict[str, Any], payload: TransitAdaptRequest) -> bool:
    """With `is_traffic`, only a leg arriving in [17:00, 19:00) is slowed (T-220, T-215 #7).

    Stops without a start time keep the old day-wide buffer; a rush `current_time`
    without `is_traffic` still slows every leg, as before.
    """
    if not payload.is_traffic:
        return True
    raw = item.get("start_time") or item.get("time_slot")
    match = re.search(r"(\d{1,2}):(\d{2})", str(raw or ""))
    if not match:
        return True
    hours, minutes = int(match.group(1)), int(match.group(2))
    if hours > 23 or minutes > 59:
        return True
    return is_rush_hour(time(hours, minutes))


def _sync_transit_label(transit: dict[str, Any]) -> None:
    """Keep `transit["label"]` synchronized with duration_min and estimated_fare_vnd."""
    if "label" not in transit and "distance_km" not in transit:
        return
    mode = str(transit.get("mode") or "ride")
    raw_dist = transit.get("distance_km")
    raw_dur = transit.get("duration_min")
    raw_fare = transit.get("estimated_fare_vnd")
    distance_km = float(raw_dist) if raw_dist is not None else 0.0
    duration_min = int(raw_dur) if raw_dur is not None else 0
    fare_vnd = int(raw_fare) if raw_fare is not None else 0
    transit["label"] = _format_transit_label(mode, distance_km, duration_min, fare_vnd)


def _apply_transit_flags(
    transit_raw: dict[str, Any],
    *,
    is_raining: bool,
    rush_active: bool,
    effective_time: time | None,
    default_transport_mode: str,
    member_count: int,
) -> dict[str, Any]:
    """Update a single stop's transit_info for rain & rush hour (idempotent + exact revert)."""
    transit = dict(transit_raw)

    self_drive = default_transport_mode == "self_drive" or transit.get("mode") == "self_drive"
    if is_raining and not self_drive:
        transit["cars_needed"] = cars_needed_for_group(member_count)
    if not is_raining and transit.get("is_rain_mode"):
        original_mode = transit.pop("original_mode", None)
        original_fare = transit.pop("original_fare_vnd", None)
        restored_mode = str(
            original_mode or transit.pop("previous_mode", None) or default_transport_mode
        )
        if restored_mode == "walk" and float(transit.get("distance_km") or 0) >= WALK_THRESHOLD_KM:
            restored_mode = (
                "grab_bike" if default_transport_mode == "walk" else default_transport_mode
            )
            original_fare = None
        transit["mode"] = restored_mode
        if original_fare is not None:
            transit["estimated_fare_vnd"] = int(original_fare)
        else:
            transit["estimated_fare_vnd"] = _recalculate_non_rain_fare(
                transit, restored_mode, member_count
            )
        transit["is_rain_mode"] = False

    if not rush_active and transit.get("is_rush_hour"):
        raw_dur = transit.get("duration_min")
        cur_dur = int(raw_dur) if raw_dur is not None else RUSH_HOUR_BUFFER_MINUTES
        transit["duration_min"] = max(0, cur_dur - RUSH_HOUR_BUFFER_MINUTES)
        transit["is_rush_hour"] = False

    if self_drive:
        transit.update(mode="self_drive", estimated_fare_vnd=0)
    if is_raining or rush_active:
        transit = adapt_transit_info(
            transit,
            current_time=effective_time,
            is_raining=is_raining,
        )

    _sync_transit_label(transit)
    return transit


@router.post(
    "/estimate",
    response_model=TransitEstimateResponse,
    summary="Ước tính quãng đường, thời gian và cước 3 hãng xe (Grab / Xanh SM / Be)",
)
async def estimate_transit(
    payload: TransitEstimateRequest,
    request: Request,
) -> TransitEstimateResponse:
    """Estimate Haversine/road distance, duration, and estimated 3-provider fares in HCMC."""
    client_ip = _client_ip(request)
    check_transit_rate_limit(client_ip)

    parsed_time = _parse_time_str(payload.current_time)
    rush_active = bool(parsed_time is not None and is_rush_hour(parsed_time))

    straight_km = round(
        haversine_km(payload.origin_lat, payload.origin_lng, payload.dest_lat, payload.dest_lng),
        3,
    )
    summary = calculate_transit(
        payload.origin_lat,
        payload.origin_lng,
        payload.dest_lat,
        payload.dest_lng,
    )
    if summary is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Tọa độ điểm xuất phát hoặc điểm đến không hợp lệ.",
        )

    mode = str(summary["mode"])
    road_km = float(summary["distance_km"])
    duration_min = int(summary["duration_min"])
    estimated_fare_vnd = int(summary["estimated_fare_vnd"])
    if rush_active:
        duration_min += RUSH_HOUR_BUFFER_MINUTES

    if payload.is_raining:
        mode = "ride"
        estimated_fare_vnd = grab_fare(road_km, "grab_car", raining=True)
    label = _format_transit_label(mode, road_km, duration_min, estimated_fare_vnd)

    raw_fares = estimate_ride_fares(road_km, is_raining=payload.is_raining)
    fares = [
        fare.model_copy(update={"duration_min": fare.duration_min + RUSH_HOUR_BUFFER_MINUTES})
        if rush_active
        else fare
        for fare in raw_fares
    ]
    providers = _group_providers(fares)

    return TransitEstimateResponse(
        mode=mode,
        straight_distance_km=straight_km,
        distance_km=road_km,
        duration_min=duration_min,
        estimated_fare_vnd=estimated_fare_vnd,
        label=label,
        is_rush_hour=rush_active,
        is_rain_mode=payload.is_raining,
        recommended_vehicles=get_rain_transport_modes() if payload.is_raining else [],
        fares=fares,
        providers=providers,
    )


@router.post(
    "/adapt",
    response_model=TransitAdaptResponse,
    summary="Áp dụng kịch bản thích ứng trời mưa & giờ cao điểm cho lịch trình",
)
async def adapt_itinerary(
    payload: TransitAdaptRequest,
    request: Request,
    db: DBSession,
) -> TransitAdaptResponse:
    """
    Adapt itinerary stops for rain and rush-hour conditions:
    - Rain: swap outdoor stops to same-district indoor places (compatible category only)
      from `places` DB, recalculate affected transit legs, and switch transit to `grab_car`.
    - Rush hour: add +20 minutes buffer to travel duration when `is_traffic` is True
      or `current_time` falls in [17:00, 19:00), and keep `label` synchronized.
    """
    client_ip = _client_ip(request)
    check_transit_rate_limit(client_ip)

    parsed_time = _parse_time_str(payload.current_time)
    rush_active = bool(
        payload.is_traffic or (parsed_time is not None and is_rush_hour(parsed_time))
    )
    effective_time = time(17, 30) if rush_active else parsed_time

    raw_body: Any = None
    try:
        raw_body = await request.json()
    except Exception:
        raw_body = None
    raw_body_items = (
        raw_body.get("items")
        if isinstance(raw_body, dict) and isinstance(raw_body.get("items"), list)
        else []
    )

    raw_items: list[dict[str, Any]] = []
    for idx, item in enumerate(payload.items):
        is_target_day = payload.day_number is None or item.day_number == payload.day_number
        if not is_target_day or item.visited:
            if idx < len(raw_body_items) and isinstance(raw_body_items[idx], dict):
                raw_items.append(copy.deepcopy(raw_body_items[idx]))
            else:
                raw_items.append(item.model_dump(exclude_unset=True))
        else:
            raw_items.append(item.model_dump())
    used_ids: set[str] = {str(it["place_id"]) for it in raw_items if it.get("place_id")}
    used_norm_names: set[str] = {
        norm for it in raw_items if (norm := _normalize_place_name(it.get("place_name")))
    }

    target_districts: set[str] = set()
    if payload.is_raining and payload.replace_outdoor:
        for it in raw_items:
            is_target_day = (
                payload.day_number is None
                or _coerce_day_number(it.get("day_number")) == payload.day_number
            )
            if (
                is_target_day
                and not it.get("is_indoor", False)
                and not it.get("visited", False)
                and it.get("district")
            ):
                target_districts.add(str(it["district"]))

    candidates_by_district = await _batch_indoor_candidates_by_district(db, target_districts)

    adapted_items: list[dict[str, Any]] = []
    replaced_stops: list[ReplacedStopInfo] = []
    replaced_indices: set[int] = set()
    kept_outdoor_count = 0

    for idx, item_copy in enumerate(raw_items):
        is_target_day = (
            payload.day_number is None
            or _coerce_day_number(item_copy.get("day_number")) == payload.day_number
        )
        if not is_target_day:
            adapted_items.append(item_copy)
            continue

        if (
            payload.is_raining
            and payload.replace_outdoor
            and not item_copy.get("is_indoor", False)
            and not item_copy.get("visited", False)
        ):
            replacement = _pick_same_district_indoor(
                candidates_by_district,
                item_copy.get("district"),
                item_copy.get("category"),
                used_ids,
                used_norm_names,
            )
            if replacement is not None:
                original_name = str(item_copy.get("place_name") or "Điểm ngoài trời")
                used_ids.add(replacement.id)
                for r_name in (replacement.name, getattr(replacement, "name_vi", None)):
                    norm_r = _normalize_place_name(r_name)
                    if norm_r:
                        used_norm_names.add(norm_r)
                item_copy.update(
                    {
                        "place_id": replacement.id,
                        "place_name": replacement.name,
                        "address": replacement.address,
                        "district": replacement.district,
                        "latitude": replacement.latitude,
                        "longitude": replacement.longitude,
                        "category": replacement.category,
                        "is_indoor": True,
                        "estimated_cost": replacement.entry_fee_vnd,
                        "photo_url": replacement.photo_url,
                        "description": replacement.description,
                        "editorial_score": replacement.average_rating,
                    }
                )
                replaced_indices.add(idx)
                replaced_stops.append(
                    ReplacedStopInfo(
                        day_number=item_copy.get("day_number"),
                        order_index=item_copy.get("order_index"),
                        original_place_name=original_name,
                        replacement_place_name=replacement.name,
                        district=replacement.district,
                    )
                )
            else:
                kept_outdoor_count += 1

        adapted_items.append(item_copy)

    # Recalculate transit_info for replaced legs and apply rain/rush flags uniformly
    for idx, item_copy in enumerate(adapted_items):
        is_target_day = (
            payload.day_number is None
            or _coerce_day_number(item_copy.get("day_number")) == payload.day_number
        )
        if not is_target_day or item_copy.get("visited"):
            continue

        transit_dict = item_copy.get("transit_info")
        if not isinstance(transit_dict, dict):
            continue

        leg_affected = idx in replaced_indices or (idx - 1) in replaced_indices
        if leg_affected and idx > 0:
            prev_item = adapted_items[idx - 1]
            same_day = _coerce_day_number(prev_item.get("day_number")) == _coerce_day_number(
                item_copy.get("day_number")
            )
            if same_day:
                recalc = calculate_transit(
                    _coerce_float(prev_item.get("latitude")),
                    _coerce_float(prev_item.get("longitude")),
                    _coerce_float(item_copy.get("latitude")),
                    _coerce_float(item_copy.get("longitude")),
                )
                if recalc is not None:
                    preferred = transit_dict.get("original_mode") or transit_dict.get("mode")
                    if preferred == "self_drive" or payload.default_transport_mode == "self_drive":
                        recalc["mode"] = "self_drive"
                    elif recalc["mode"] == "ride":
                        recalc["mode"] = (
                            preferred
                            if preferred in {"grab_car", "grab_bike"}
                            else payload.default_transport_mode
                        )
                    recalc["estimated_fare_vnd"] = grab_fare(
                        recalc["distance_km"],
                        recalc["mode"],
                        cars=cars_needed_for_group(payload.member_count),
                    )
                    transit_dict = {
                        **transit_dict,
                        **recalc,
                        "is_rain_mode": False,
                        "is_rush_hour": False,
                    }
                    transit_dict.pop("original_fare_vnd", None)
                    transit_dict.pop("original_mode", None)

        leg_rush = rush_active and _leg_in_rush(item_copy, payload)
        item_copy["transit_info"] = _apply_transit_flags(
            transit_dict,
            is_raining=payload.is_raining,
            rush_active=leg_rush,
            effective_time=effective_time if leg_rush else None,
            default_transport_mode=payload.default_transport_mode,
            member_count=payload.member_count,
        )

    self_drive = payload.default_transport_mode == "self_drive"
    if payload.is_raining and self_drive:
        summary_msg = (
            f"Đã bật chế độ trời mưa và giữ phương tiện tự lái. Đã đổi {len(replaced_stops)} điểm."
        )
        if rush_active:
            summary_msg += " Đã cộng 20 phút dự phòng di chuyển."
    elif payload.is_raining and rush_active:
        summary_msg = (
            "Đã bật chế độ trời mưa (ưu tiên điểm trong nhà cùng quận & xe có mái che) "
            "và kẹt xe (+20 phút)."
        )
    elif payload.is_raining:
        summary_msg = (
            f"Đã bật chế độ trời mưa: đổi {len(replaced_stops)} điểm ngoài trời "
            "sang điểm trong nhà cùng quận và ưu tiên xe có mái che."
        )
        if kept_outdoor_count > 0:
            summary_msg += (
                f" ({kept_outdoor_count} điểm giữ nguyên do quận chưa có điểm trong nhà trống)."
            )
    elif rush_active:
        summary_msg = "Đã bật chế độ giờ cao điểm: cộng thêm 20 phút dự phòng di chuyển."
    else:
        summary_msg = "Đã khôi phục chế độ di chuyển tiêu chuẩn."

    return TransitAdaptResponse(
        items=adapted_items,
        is_raining=payload.is_raining,
        is_rush_hour=rush_active,
        recommended_vehicles=get_rain_transport_modes()
        if payload.is_raining and not self_drive
        else [],
        replaced_stops=replaced_stops,
        summary_message=summary_msg,
    )


# Catalog rows the planner trusts (endpoints/ai.py _load_catalog uses the same floor).
_ALTERNATIVE_MIN_RATING = 4.0


def _alternative_out(alt: Alternative) -> AlternativePlace:
    p = alt.place
    return AlternativePlace(
        place_id=p.place_id,
        place_name=p.place_name,
        category=p.category,
        description=p.description,
        description_i18n=lookup(p.place_id),
        address=p.address,
        district=p.district,
        latitude=p.latitude,
        longitude=p.longitude,
        estimated_cost=p.estimated_cost,
        photo_url=p.photo_url,
        editorial_score=p.editorial_score,
        is_indoor=p.is_indoor,
        opening_hours=p.opening_hours,
        distance_km=alt.distance_km,
        savings_vnd=alt.savings_vnd,
        match=alt.match,
    )


@router.post(
    "/alternatives",
    response_model=AlternativesResponse,
    summary="Gợi ý điểm thay thế từ catalog cho Trời mưa / Giờ cao điểm / Tối ưu chi phí",
)
async def adaptive_alternatives(
    payload: AlternativesRequest,
    request: Request,
    db: DBSession,
) -> AlternativesResponse:
    """Real catalog places of the same type, open at the visit time, near the day's route.

    - rain: indoor only. rush: closer to the previous stop than the current one.
    - budget: cheaper only; without `target_order_index` the stops with the biggest
      saving come first. `savings_vnd` = (current price - new price) x members.
    """
    from app.api.v1.endpoints.ai import _to_place_response  # local: avoids an import cycle

    client_ip = request.client.host if request.client else "unknown"
    check_transit_rate_limit(client_ip)
    if payload.mode != "budget" and payload.target_order_index is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="target_order_index là bắt buộc với chế độ rain / rush.",
        )

    rows = await search_places(db, limit=None)
    catalog = [
        place
        for place in (_to_place_response(row) for row in rows)
        if place.editorial_score >= _ALTERNATIVE_MIN_RATING
    ]
    items = [item.model_dump() for item in payload.items]
    options = dict(
        districts=payload.districts, member_count=payload.member_count, limit=payload.limit
    )
    if payload.mode == "budget" and payload.target_order_index is None:
        pairs = budget_targets(items, payload.day_number, catalog, **options)
    else:
        order_index = int(payload.target_order_index or 0)
        stop = next(
            (
                it
                for it in items
                if _coerce_day_number(it.get("day_number")) == payload.day_number
                and it.get("order_index") == order_index
            ),
            None,
        )
        if stop is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip item not found")
        alternatives = find_alternatives(
            payload.mode, items, payload.day_number, order_index, catalog, **options
        )
        pairs = [(stop, alternatives)]

    targets = [
        AlternativeTarget(
            day_number=payload.day_number,
            order_index=int(stop.get("order_index") or 0),
            place_name=stop.get("place_name"),
            estimated_cost=int(stop.get("estimated_cost") or 0),
            distance_from="previous" if payload.mode == "rush" else "stop",
            alternatives=[_alternative_out(alt) for alt in alternatives],
        )
        for stop, alternatives in pairs
    ]
    return AlternativesResponse(mode=payload.mode, targets=targets)

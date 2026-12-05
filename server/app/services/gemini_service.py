"""Gemini-backed trip planning with grounded local fallbacks."""

from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import random
import re
import time
from collections import deque
from collections.abc import Sequence
from datetime import date, datetime, timedelta
from typing import Any, Literal, TypeVar

from pydantic import BaseModel

from app.schemas.ai import (
    ConceptResponse,
    ItineraryItemResponse,
    ItineraryPlanResponse,
    PlaceResponse,
    SmartSwapOption,
    SmartSwapRequest,
    SmartSwapResponse,
    TransitInfoResponse,
    TripConceptRequest,
    TripGenerationRequest,
    TripGenerationResponse,
)
from app.services.interests import INTEREST_DEFINITIONS, interest_score, legacy_preferences
from app.services.llm_provider import ModelBlockedError, OpenAICompatibleProvider
from app.utils.time import utc_now
from app.utils.transit_calculator import (
    cars_needed_for_group,
    estimate_road_distance_km,
    grab_fare,
    haversine_km,
)

logger = logging.getLogger(__name__)
ModelT = TypeVar("ModelT", bound=BaseModel)
ResponseSource = Literal["gemini", "fallback"]
AiStatusState = Literal["ok", "degraded", "quota"]

SYSTEM_INSTRUCTION = """You are HCMC Travel Expert, a professional and warm local travel planner
specializing in Ho Chi Minh City, Vietnam. Give realistic, concise recommendations.
Use only the supplied place catalog. Never invent a place, address, coordinate,
photo, opening hour, rating, or price. Cluster stops by district, respect the
traveler's total group budget, preferences, pace, and special notes. Plan in the
Asia/Ho_Chi_Minh time zone around realistic local meal times and travel durations.
"""

_PLACE_FIELDS = {
    "place_id",
    "place_name",
    "category",
    "description",
    "address",
    "district",
    "latitude",
    "longitude",
    "estimated_cost",
    "photo_url",
    "editorial_score",
    "is_indoor",
    "opening_hours",
    "suggested_duration",
}
_TIME_SLOTS = (
    ("08:30", "10:00"),
    ("10:15", "11:30"),
    ("12:00", "13:30"),
    ("14:00", "15:30"),
    ("16:00", "17:30"),
    ("18:00", "20:00"),
)
_PREFERENCE_CATEGORIES = {
    "food": "food",
    "culture": "sightseeing",
    "cafe": "cafe",
    "shopping": "shopping",
    "nature": "nature",
    "nightlife": "entertainment",
}
_RETRYABLE_STATUS_CODES = {408, 500, 502, 503, 504}
_DEFAULT_TIMEOUT_SECONDS = 25.0
_MAX_TOTAL_TIMEOUT_SECONDS = 39.5
_CONCEPT_SHORTLIST_LIMIT = 80
_MAX_PROMPT_CHARS = 30_000
_SIGHTSEEING_CATEGORIES = {"sightseeing", "culture", "attraction", "nature", "park"}
_CATALOG_HEADER = (
    "place_id|place_name|category|district|estimated_cost|"
    "is_indoor|opening_hours|editorial_score|lat|lng"
)
_RETRYABLE_ERROR_NAMES = {
    "ConnectError",
    "ConnectTimeout",
    "DeadlineExceeded",
    "InternalServerError",
    "PoolTimeout",
    "ReadTimeout",
    "ServerError",
    "ServiceUnavailable",
    "TimeoutException",
    "WriteTimeout",
}
_MODE_SPEED_KMH: dict[str, float] = {
    "walk": 5.0,
    "grab_bike": 20.0,
    "self_drive": 20.0,
    "grab_car": 25.0,
    "public": 15.0,
}
_WEEKDAYS_VI = (
    "Thứ Hai",
    "Thứ Ba",
    "Thứ Tư",
    "Thứ Năm",
    "Thứ Sáu",
    "Thứ Bảy",
    "Chủ Nhật",
)
_HHMM_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
_OPENING_RANGE_RE = re.compile(
    r"(\d{1,2}):(\d{2})(?::\d{2})?\s*[-–—]\s*(\d{1,2}):(\d{2})(?::\d{2})?"
)


_STOP_ALLOWANCE_VND = 5_000
_NEARBY_DISTRICT_KM = 5.0


def estimate_trip_total(
    items: Sequence[ItineraryItemResponse], member_count: int, transport_mode: str
) -> int:
    """Group estimate in VND, matching the itinerary's budgetFor display."""
    activities = sum(item.estimated_cost for item in items) * member_count
    if transport_mode == "self_drive":
        return activities
    fares = sum(
        leg.estimated_fare_vnd * (member_count if leg.mode == "grab_bike" else 1)
        for item in items
        if (leg := item.transit_info) is not None
    )
    return activities + fares + len(items) * _STOP_ALLOWANCE_VND


def _budget_instructions(request: TripGenerationRequest) -> str:
    stops = request.days * request.places_per_day
    legs = stops if request.start_lat is not None else stops - request.days
    mode = request.transport_mode
    cars = cars_needed_for_group(request.member_count) if mode == "grab_car" else 1
    # Use a typical short (2 km) leg until actual coordinates are known.
    fare = grab_fare(2, mode, cars=cars)
    transit = legs * fare * (request.member_count if mode == "grab_bike" else 1)
    allowance = 0 if mode == "self_drive" else stops * _STOP_ALLOWANCE_VND
    cap = max(
        0, (request.budget * 85 // 100 - transit - allowance) // (request.member_count * stops)
    )
    return (
        "Catalog estimated_cost is VND per person. Keep the group total within budget: "
        "sum(estimated_cost) × member_count + group transit fares + 5000 VND per stop "
        "(no fares or stop allowance for self_drive). GrabBike needs one bike per person; "
        "GrabCar fares include all cars and public fares are counted once. "
        f"Aim for at most {cap} VND per person per stop on average."
    )


def _normalize_district(district: str) -> str:
    normalized = district.strip()
    if normalized.casefold().startswith("tp. "):
        normalized = normalized[4:].strip()
    return normalized.casefold()


def _parse_hhmm(value: str | None) -> int | None:
    if not value:
        return None
    match = _HHMM_RE.fullmatch(value.strip())
    if match is None:
        return None
    return int(match.group(1)) * 60 + int(match.group(2))


def _parse_opening_intervals(opening_hours: Sequence[str]) -> list[tuple[int, int]]:
    intervals: list[tuple[int, int]] = []
    for entry in opening_hours:
        if not isinstance(entry, str):
            continue
        for match in _OPENING_RANGE_RE.finditer(entry):
            h1, m1, h2, m2 = (int(group) for group in match.groups())
            valid_start = 0 <= h1 <= 23 and 0 <= m1 <= 59
            valid_end = (0 <= h2 <= 23 and 0 <= m2 <= 59) or (h2 == 24 and m2 == 0)
            if not (valid_start and valid_end):
                continue
            open_min = h1 * 60 + m1
            close_min = h2 * 60 + m2
            if open_min == close_min:
                intervals.append((0, 24 * 60))
            elif open_min < close_min:
                intervals.append((open_min, close_min))
            else:
                intervals.append((open_min, 24 * 60))
                intervals.append((0, close_min))
    return intervals


def _is_open_during_window(
    place: PlaceResponse,
    window_start: int | None,
    window_end: int | None,
) -> bool:
    if window_start is None and window_end is None:
        return True
    intervals = _parse_opening_intervals(place.opening_hours)
    if not intervals:
        return True
    start = 0 if window_start is None else window_start
    end = 24 * 60 if window_end is None else window_end
    return any(start < close_min and open_min < end for open_min, close_min in intervals)


def _is_ready_during_slot(
    place: PlaceResponse,
    slot_start: int | None,
    slot_end: int | None,
) -> bool:
    """True when the venue is open near arrival and covers at least half the slot."""
    if slot_start is None or slot_end is None:
        return True
    intervals = _parse_opening_intervals(place.opening_hours)
    if not intervals:
        return True
    min_overlap = min(60, max(1, (slot_end - slot_start) // 2))
    return any(
        open_min <= slot_start + 15
        and (min(close_min, slot_end) - max(open_min, slot_start)) >= min_overlap
        for open_min, close_min in intervals
    )


def _format_hhmm(total_minutes: int) -> str:
    clamped = max(0, min(23 * 60 + 59, total_minutes))
    hours, minutes = divmod(clamped, 60)
    return f"{hours:02d}:{minutes:02d}"


def _build_day_time_slots(
    places_per_day: int,
    day_start: str | None,
    day_end: str | None,
) -> list[tuple[str, str]]:
    """Build evenly spaced schedule slots inside [day_start, day_end] or default slots."""
    if day_start is None and day_end is None:
        return list(_TIME_SLOTS[:places_per_day])

    start_min = _parse_hhmm(day_start)
    end_min = _parse_hhmm(day_end)
    explicit_end = end_min
    if start_min is None and end_min is None:
        return list(_TIME_SLOTS[:places_per_day])
    min_window = max(240, places_per_day * 60)
    if start_min is None:
        start_min = min(8 * 60 + 30, max(0, end_min - min_window))
    if end_min is None:
        end_min = max(22 * 60, min(23 * 60 + 59, start_min + min_window))
    if end_min <= start_min and explicit_end is None:
        end_min = min(23 * 60 + 59, start_min + min_window)

    span = max(0, end_min - start_min)
    gap = 15 if span >= places_per_day * 45 + max(0, places_per_day - 1) * 15 else 10
    total_gaps = max(0, places_per_day - 1) * gap
    usable = max(places_per_day * 30, span - total_gaps)
    per_stop = min(120, usable // places_per_day)

    slots: list[tuple[str, str]] = []
    cursor = start_min
    for _ in range(places_per_day):
        slot_end = min(end_min, 23 * 60 + 59, cursor + per_stop)
        slots.append((_format_hhmm(cursor), _format_hhmm(slot_end)))
        cursor = slot_end + gap
    return slots


def _resolve_day_window(
    request: TripConceptRequest,
    day_number: int,
) -> tuple[str | None, str | None]:
    for entry in getattr(request, "day_schedules", None) or []:
        if entry.day_number == day_number:
            return entry.day_start, entry.day_end
    return getattr(request, "day_start", None), getattr(request, "day_end", None)


class GeminiServiceError(RuntimeError):
    """Raised when Gemini and the local fallback cannot produce a valid result."""


def _model_dict(value: BaseModel, *, exclude: set[str] | None = None) -> dict[str, Any]:
    if hasattr(value, "model_dump"):
        return value.model_dump(mode="json", exclude=exclude)
    return value.dict(exclude=exclude)


def _model_schema(model_type: type[ModelT]) -> dict[str, Any]:
    if hasattr(model_type, "model_json_schema"):
        return model_type.model_json_schema()
    return model_type.schema()


def _validate_json(model_type: type[ModelT], value: str) -> ModelT:
    if hasattr(model_type, "model_validate_json"):
        return model_type.model_validate_json(value)
    return model_type.parse_raw(value)


def _validate_object(model_type: type[ModelT], value: Any) -> ModelT:
    if isinstance(value, model_type):
        return value
    if hasattr(model_type, "model_validate"):
        return model_type.model_validate(value)
    return model_type.parse_obj(value)


def _clean_catalog_cell(value: str) -> str:
    return " ".join(value.replace("|", "/").split())


def _compact_opening_hours(opening_hours: Sequence[str]) -> str:
    if not opening_hours:
        return "-"
    parts = [
        _clean_catalog_cell(entry).replace(" - ", "-")
        for entry in opening_hours
        if isinstance(entry, str) and entry.strip()
    ]
    joined = ";".join(parts)
    return joined[:40] if joined else "-"


def _format_catalog_row(place: PlaceResponse) -> str:
    return (
        f"{_clean_catalog_cell(place.place_id)}|{_clean_catalog_cell(place.place_name)}|"
        f"{_clean_catalog_cell(place.category)}|{_clean_catalog_cell(place.district)}|"
        f"{place.estimated_cost}|{str(place.is_indoor).lower()}|"
        f"{_compact_opening_hours(place.opening_hours)}|{place.editorial_score:.1f}|"
        f"{place.latitude:.3f}|{place.longitude:.3f}"
    )


def _shortlist_places(
    request: TripConceptRequest,
    places: Sequence[PlaceResponse],
    *,
    limit: int,
) -> list[PlaceResponse]:
    """Keep required stops, then rank eligible places within the narrowest viable area."""
    needed = request.days * request.places_per_day
    unique_places = {place.place_id: place for place in places}
    pool = GeminiService._apply_constraints(list(unique_places.values()), request, min_count=needed)
    must_rank = {pid: i for i, pid in enumerate(request.must_visit_ids) if pid in unique_places}
    requested = {_normalize_district(d) for d in request.districts}
    approved = (
        {_normalize_district(d) for d in request.approved_concept.recommended_districts}
        if isinstance(request, TripGenerationRequest)
        else set()
    )
    if approved:
        # Widen only when the current districts cannot supply the requested number of stops.
        for districts in (approved, approved | requested):
            candidates = [
                p
                for p in pool
                if _normalize_district(p.district) in districts or p.place_id in must_rank
            ]
            if len(candidates) >= needed:
                pool = candidates
                break

    preferences = {
        pref.strip().casefold()
        for pref in request.preferences or legacy_preferences(request.interests)
    }
    categories = {_PREFERENCE_CATEGORIES.get(pref, pref) for pref in preferences}

    def rank(place: PlaceResponse) -> tuple:
        district = _normalize_district(place.district)
        matches = place.category.casefold() in categories or any(
            tag.strip().casefold() in preferences for tag in place.tags
        )
        return (
            must_rank.get(place.place_id, len(request.must_visit_ids)),
            bool(approved) and district not in approved,
            district not in requested and district not in approved,
            request.prefer_indoor and not place.is_indoor,
            -interest_score(place, request.interests) if request.interests else 0.0,
            not matches,
            -place.editorial_score,
            place.estimated_cost,
            place.place_name,
            place.place_id,
        )

    ranked = sorted(pool, key=rank)
    limit = max(limit, len(must_rank))
    if len(ranked) <= limit:
        return ranked

    # Reserve a meal, a visit and a café option per day before filling by rank.
    selected = set(must_rank)
    for group in ({"food"}, _SIGHTSEEING_CATEGORIES, {"cafe"}):
        count = sum(unique_places[pid].category in group for pid in selected)
        for place in ranked:
            if count >= request.days or len(selected) >= limit:
                break
            if place.category in group and place.place_id not in selected:
                selected.add(place.place_id)
                count += 1

    for place in ranked:
        if len(selected) >= limit:
            break
        selected.add(place.place_id)
    return [place for place in ranked if place.place_id in selected]


def _resolve_timeout_seconds(timeout_seconds: float | None) -> float:
    if timeout_seconds is not None:
        value = float(timeout_seconds)
    else:
        raw = os.getenv("GEMINI_TIMEOUT_SECONDS", "").strip()
        if not raw:
            value = _DEFAULT_TIMEOUT_SECONDS
        else:
            try:
                value = float(raw)
            except ValueError:
                logger.warning(
                    "Invalid GEMINI_TIMEOUT_SECONDS. Using %.0fs.",
                    _DEFAULT_TIMEOUT_SECONDS,
                )
                value = _DEFAULT_TIMEOUT_SECONDS
    if not math.isfinite(value) or value <= 0:
        raise ValueError("timeout_seconds must be positive.")
    return value


class GeminiService:
    """Generate concepts, itineraries, and swap options from grounded places.

    Keep one instance in the application so its concurrency and per-minute
    request limits apply across requests. API keys are passed in by the caller;
    this service does not read or log secrets itself.
    """

    def __init__(
        self,
        api_key: str | None = None,
        *,
        client: Any | None = None,
        model: str = "gemini-3.5-flash",
        timeout_seconds: float | None = None,
        max_total_seconds: float = _MAX_TOTAL_TIMEOUT_SECONDS,
        max_attempts: int = 3,
        retry_base_seconds: float = 0.75,
        requests_per_minute: int = 15,
        max_concurrent_requests: int = 2,
        ai_provider: OpenAICompatibleProvider | None = None,
    ) -> None:
        if max_attempts < 1:
            raise ValueError("max_attempts must be at least 1.")
        if requests_per_minute < 1 or max_concurrent_requests < 1:
            raise ValueError("Rate and concurrency limits must be positive.")
        if not math.isfinite(max_total_seconds) or max_total_seconds <= 0:
            raise ValueError("max_total_seconds must be positive.")

        self.timeout_seconds = _resolve_timeout_seconds(timeout_seconds)
        # Primary OpenAI-compatible provider (NVIDIA/OpenRouter); Gemini stays as backup.
        self._ai_provider = ai_provider
        self._provider_models = frozenset(ai_provider.models) if ai_provider else frozenset()
        self._budget_tripped = False
        self.max_total_seconds = min(max_total_seconds, _MAX_TOTAL_TIMEOUT_SECONDS)
        if api_key:
            cleaned = api_key.strip().removeprefix("GEMINI_API_KEY=").strip()
            if len(cleaned) >= 2 and cleaned[0] == cleaned[-1] and cleaned[0] in ("'", '"'):
                cleaned = cleaned[1:-1].strip().removeprefix("GEMINI_API_KEY=").strip()
            if cleaned != api_key:
                logger.warning("key đã được làm sạch")
                api_key = cleaned
        self._use_async_sdk = client is None and bool(api_key)
        if self._use_async_sdk:
            try:
                from google import genai
            except ImportError as error:
                raise RuntimeError(
                    "The Google Gen AI SDK is missing. Install the project's "
                    "google-genai dependency before creating GeminiService."
                ) from error
            client = genai.Client(api_key=api_key, http_options={"retry_options": {"attempts": 1}})

        self._client = client
        configured = os.getenv("GEMINI_MODELS", "").split(",")
        if not any(name.strip() for name in configured):
            configured = [
                model,
                os.getenv("GEMINI_FALLBACK_MODEL", ""),
                "gemini-3.5-flash-lite",
                "gemini-2.5-flash",
            ]
        self.models = tuple(dict.fromkeys(name.strip() for name in configured if name.strip()))
        if ai_provider is not None:
            gemini_models = self.models if client is not None else ()
            self.models = tuple(dict.fromkeys((*ai_provider.models, *gemini_models)))
        self.active_model: str | None = None
        self.max_attempts = max_attempts
        self.retry_base_seconds = retry_base_seconds
        self.requests_per_minute = requests_per_minute
        self._semaphore = asyncio.Semaphore(max_concurrent_requests)
        self._request_times: deque[float] = deque()
        self._circuits: dict[str, tuple[float, datetime, AiStatusState]] = {}
        self._rate_lock = asyncio.Lock()
        if self._client is not None or ai_provider is not None:
            self._status_state: AiStatusState = "ok"
            self._last_error_kind: str = "none"
        else:
            self._status_state = "degraded"
            self._last_error_kind = "not_configured"
        self._status_since: datetime = utc_now()
        if client is None and not api_key and ai_provider is None:
            logger.warning(
                "GEMINI_API_KEY is not configured; AI requests will use local fallback responses."
            )

    def get_status(self) -> dict[str, Any]:
        """Return sanitized AI health status without raw error text or secrets."""
        self._refresh_status()
        return {
            "state": self._status_state,
            "active_model": self.active_model,
            "since": self._status_since,
            "last_error_kind": self._last_error_kind,
        }

    def _refresh_status(self) -> None:
        if self._client is None and self._ai_provider is None:
            return
        now = time.monotonic()
        expired = [entry[1] for entry in self._circuits.values() if entry[0] <= now]
        self._circuits = {m: entry for m, entry in self._circuits.items() if entry[0] > now}
        if len(self._circuits) < len(self.models):
            if self._status_state != "ok":
                self._status_since = min(expired) if expired else utc_now()
            self._status_state = "ok"
        else:
            state = "quota" if all(v[2] == "quota" for v in self._circuits.values()) else "degraded"
            self._record_status(state, self._last_error_kind)

    def _trip(self, model: str, state: AiStatusState, kind: str, duration: float) -> None:
        self._refresh_status()
        until = time.monotonic() + duration
        previous = self._circuits.get(model)
        if previous is None or previous[0] <= until:
            self._circuits[model] = (until, utc_now() + timedelta(seconds=duration), state)
            self._last_error_kind = kind
        self._refresh_status()

    def _record_status(self, state: AiStatusState, error_kind: str) -> None:
        if state != self._status_state:
            self._status_state = state
            self._status_since = utc_now()
        self._last_error_kind = error_kind

    @classmethod
    def _classify_error(cls, error: Exception) -> tuple[AiStatusState, str]:
        if isinstance(error, ModelBlockedError):
            return "quota", error.kind
        status_code = cls._error_status_code(error)
        error_name = type(error).__name__
        if status_code == 402:
            return "quota", "payment_required"
        if status_code == 429 or error_name in {"ResourceExhausted", "TooManyRequests"}:
            message = str(error).casefold()
            if "quota" in message or "perday" in message or cls._quota_metadata(error)[1]:
                return "quota", "quota_exceeded"
            return "quota", "rate_limited"
        key_rejected = status_code == 400 and any(
            r.startswith("API_KEY") for r in cls._error_reasons(error)
        )
        if (
            key_rejected
            or status_code in {401, 403}
            or error_name
            in {
                "PermissionDenied",
                "Unauthenticated",
            }
        ):
            return "degraded", "auth_error"
        if status_code == 404:
            return "degraded", "model_not_found"
        if cls._is_timeout_error(error):
            return "degraded", "timeout"
        if status_code is not None and 500 <= status_code < 600:
            return "degraded", "service_unavailable"
        if isinstance(error, ValueError):
            return "degraded", "invalid_response"
        return "degraded", "service_unavailable"

    @staticmethod
    def _error_reasons(error: Exception) -> list[str]:
        """Google ErrorInfo reasons (enum values only, never the provider message)."""
        body = getattr(error, "details", None)
        body = body.get("error", body) if isinstance(body, dict) else {}
        details = body.get("details") if isinstance(body, dict) else None
        return [
            str(d["reason"])
            for d in (details if isinstance(details, list) else [])
            if isinstance(d, dict) and d.get("reason")
        ]

    @staticmethod
    def _quota_metadata(error: Exception) -> tuple[float | None, list[str]]:
        body = getattr(error, "details", {})
        if isinstance(body, dict):
            body = body.get("error", body)
        details = body.get("details", []) if isinstance(body, dict) else []
        delay = None
        quota_ids = []
        for detail in details if isinstance(details, list) else []:
            if not isinstance(detail, dict):
                continue
            if detail.get("@type") == "type.googleapis.com/google.rpc.RetryInfo":
                match = re.fullmatch(r"(\d{1,12}(?:\.\d{1,9})?)s", str(detail.get("retryDelay")))
                if match:
                    seconds = float(match[1])
                    if seconds <= (datetime.max.year - utc_now().year - 1) * 365 * 86400:
                        delay = seconds
            if detail.get("@type") == "type.googleapis.com/google.rpc.QuotaFailure":
                for violation in detail.get("violations") or []:
                    quota_id = violation.get("quotaId") if isinstance(violation, dict) else None
                    if isinstance(quota_id, str) and re.fullmatch(
                        r"[A-Za-z0-9_.-]{1,200}", quota_id
                    ):
                        quota_ids.append(quota_id)
        return delay, quota_ids

    async def suggest_concept(
        self,
        request: TripConceptRequest,
        available_places: Sequence[PlaceResponse],
    ) -> ConceptResponse:
        started_at = time.perf_counter()
        places, prompt = self._planning_prompt(
            "Suggest a trip concept before the traveler approves a detailed plan.",
            request,
            available_places,
            _CONCEPT_SHORTLIST_LIMIT,
            "Return a concept summary, a few highlights, recommended districts, "
            "a high-level route flow, and a concise confirmation question. Do not "
            "write a timed day-by-day itinerary yet.",
        )
        generated = await self._generate(prompt, ConceptResponse)
        source: ResponseSource = "gemini" if generated is not None else "fallback"
        try:
            result = self._ground_concept(
                generated or self._fallback_concept(request, places), request, places
            )
        except ValueError as error:
            logger.error(
                "Gemini concept could not be grounded (%s); using local fallback.",
                type(error).__name__,
            )
            result = self._fallback_concept(request, places)
            source = "fallback"
        self._log_step_metrics("concept", len(places), len(prompt), started_at, source)
        return self._with_source(result, source)

    async def generate_itinerary(
        self,
        request: TripGenerationRequest,
        available_places: Sequence[PlaceResponse],
    ) -> TripGenerationResponse:
        started_at = time.perf_counter()
        needed_stops = request.days * request.places_per_day
        places, prompt = self._planning_prompt(
            "Create the detailed trip after the traveler approved the concept.",
            request,
            available_places,
            max(40, needed_stops * 4),
            "Create exactly the requested number of days and stops per day. Use "
            "only place_id values from the supplied catalog. Group nearby stops, "
            "follow the selected pace and treat special notes as constraints. "
            "Avoid repeating a place, cluster each day in as few districts as "
            "possible and fit meals near local meal times. "
            f"{_budget_instructions(request)} Return only place_id and "
            "schedule fields (day_number, order_index, start_time, end_time, is_lunch).",
        )
        generated = await self._generate(prompt, ItineraryPlanResponse)
        source: ResponseSource = "gemini" if generated is not None else "fallback"
        try:
            result = self._ground_itinerary(
                generated or self._fallback_itinerary(request, places), request, places
            )
        except ValueError as error:
            logger.warning(
                "Using local itinerary fallback after invalid AI output (%s).", type(error).__name__
            )
            result = self._fallback_itinerary(request, places)
            source = "fallback"
        start_coords = (
            (request.start_lat, request.start_lng)
            if request.start_lat is not None and request.start_lng is not None
            else None
        )
        result.itinerary_items = self._fill_transit_info(
            result.itinerary_items,
            request.transport_mode,
            start_coords=start_coords,
            member_count=request.member_count,
        )
        total = estimate_trip_total(
            result.itinerary_items, request.member_count, request.transport_mode
        )
        if total > request.budget:
            # The prompt shortlist can omit affordable stops from the verified catalog.
            pool = self._apply_constraints(self._require_places(available_places), request)
            total = self._fit_budget(result.itinerary_items, request, pool, start_coords, total)
        result.total_estimated = total
        if total > request.budget:
            excess = f"{total - request.budget:,}".replace(",", ".")
            result.budget_warning = (
                f"Lịch trình ước tính vượt ngân sách nhóm {excess} ₫. "
                "Chưa tìm được điểm thay thế phù hợp để giữ nguyên lịch trong ngân sách."
            )
        self._log_step_metrics("generate", len(places), len(prompt), started_at, source)
        return self._with_source(result, source)

    async def suggest_swaps(
        self,
        request: SmartSwapRequest,
        available_places: Sequence[PlaceResponse],
    ) -> SmartSwapResponse:
        started_at = time.perf_counter()
        places = self._require_places(available_places)
        prompt = self._prompt(
            "Suggest Smart Swap options for one itinerary stop.",
            request,
            places,
            "Return two or three alternatives. Prefer the same district, category, "
            "and a similar estimated cost. Briefly explain why each alternative "
            "fits the requested change. Do not return the current place.",
        )
        generated = await self._generate(prompt, SmartSwapResponse)
        source: ResponseSource = "gemini" if generated is not None else "fallback"
        try:
            result = self._ground_swaps(
                generated or self._fallback_swaps(request, places), request, places
            )
        except ValueError as error:
            logger.warning(
                "Using local Smart Swap fallback after invalid AI output (%s).",
                type(error).__name__,
            )
            result = self._fallback_swaps(request, places)
            source = "fallback"
        self._log_step_metrics("swap", len(places), len(prompt), started_at, source)
        return self._with_source(result, source)

    @staticmethod
    def _log_step_metrics(
        step: str,
        place_count: int,
        prompt_chars: int,
        started_at: float,
        source: ResponseSource,
    ) -> None:
        elapsed_ms = round((time.perf_counter() - started_at) * 1000)
        logger.info(
            "AI step=%s places=%d prompt_chars=%d elapsed_ms=%d source=%s",
            step,
            place_count,
            prompt_chars,
            elapsed_ms,
            source,
        )

    async def _generate(
        self,
        prompt: str,
        response_model: type[ModelT],
    ) -> ModelT | None:
        if self._client is None and self._ai_provider is None:
            self._record_status("degraded", "not_configured")
            return None
        loop = asyncio.get_running_loop()
        deadline = loop.time() + self.max_total_seconds
        schema = _model_schema(response_model)
        config = {
            "temperature": 0.4,
            "response_mime_type": "application/json",
            "response_json_schema": schema,
        }
        provider = self._ai_provider
        if provider is not None:
            if provider.budget.exhausted():
                if not self._budget_tripped:
                    logger.warning(
                        "AI daily token budget reached (%d); skipping %s until midnight.",
                        provider.budget.limit,
                        provider.label,
                    )
                self._budget_tripped = True
                for name in provider.models:
                    self._trip(
                        name, "degraded", "daily_budget", provider.budget.seconds_until_reset()
                    )
                self._record_status("degraded", "daily_budget")
            elif self._budget_tripped:
                self._budget_tripped = False
                for name in provider.models:
                    self._circuits.pop(name, None)
                self._refresh_status()
        pending_model = None
        previous_model = None
        try:
            async with asyncio.timeout_at(deadline):
                for model in self.models:
                    attempts = min(self.max_attempts, 2) if model == self.models[-1] else 1
                    retry_circuit = None
                    for attempt in range(attempts):
                        try:
                            async with self._semaphore:
                                self._refresh_status()
                                if (
                                    self._circuits.get(model) is not retry_circuit
                                    and model in self._circuits
                                ):
                                    logger.info("AI model circuit open; skipping %s.", model)
                                    break
                                if not await self._wait_for_rate_slot(deadline):
                                    return None
                                self._refresh_status()
                                if (
                                    self._circuits.get(model) is not retry_circuit
                                    and model in self._circuits
                                ):
                                    break
                                is_provider = model in self._provider_models
                                limit = (
                                    provider.timeout_seconds
                                    if is_provider and provider is not None
                                    else self.timeout_seconds
                                )
                                timeout = min(limit, deadline - loop.time())
                                if timeout <= 0:
                                    return None
                                if previous_model and previous_model != model:
                                    logger.info(
                                        "AI %s overloaded → using %s", previous_model, model
                                    )
                                previous_model = model
                                if is_provider and provider is not None:
                                    call = provider.generate_json(
                                        prompt,
                                        None,  # SYSTEM_INSTRUCTION is already in the prompt.
                                        schema,
                                        response_model.__name__,
                                        model=model,
                                        timeout=timeout,
                                    )
                                elif self._use_async_sdk:
                                    call = self._client.aio.models.generate_content(
                                        model=model,
                                        contents=prompt,
                                        config={
                                            **config,
                                            "http_options": {
                                                "timeout": max(1, int(timeout * 1000)),
                                                "retry_options": {"attempts": 1},
                                            },
                                        },
                                    )
                                else:
                                    call = asyncio.to_thread(
                                        self._client.models.generate_content,
                                        model=model,
                                        contents=prompt,
                                        config=config,
                                    )
                                pending_model = model
                                response = await asyncio.wait_for(call, timeout)
                                pending_model = None
                            if is_provider:
                                if not response:
                                    raise ValueError("AI provider returned an empty response.")
                                parsed = _validate_object(response_model, response)
                            else:
                                if not response.text:
                                    raise ValueError(
                                        "Gemini returned an empty structured response."
                                    )
                                parsed = _validate_json(response_model, response.text)
                            if (
                                retry_circuit is not None
                                and self._circuits.get(model) is retry_circuit
                            ):
                                del self._circuits[model]
                                self._refresh_status()
                            self.active_model = model
                            self._last_error_kind = "none"
                            return parsed
                        except Exception as error:
                            pending_model = None
                            state, kind = self._classify_error(error)
                            # Chỉ log loại lỗi, mã và lý do enum của Google; không log nội dung.
                            reasons = self._error_reasons(error)
                            if state != "quota":  # quota đã có cảnh báo riêng bên dưới
                                logger.warning(
                                    "AI %s failed: %s %s reason=%s",
                                    model,
                                    self._safe_error_message(error),
                                    getattr(error, "status", "") or "",
                                    ",".join(reasons) or "-",
                                )
                            delay = {"auth_error": 900, "model_not_found": 3600}.get(kind, 60)
                            retry = (
                                kind not in {"auth_error", "model_not_found"}
                                and attempt + 1 < attempts
                                and self._is_retryable(error)
                            )
                            if state == "quota":
                                requested, ids = self._quota_metadata(error)
                                retry_after = getattr(error, "retry_after", None)
                                if isinstance(retry_after, (int, float)) and retry_after > 0:
                                    requested = float(retry_after)
                                daily = "perday" in (str(error) + " ".join(ids)).casefold()
                                delay = (
                                    requested if requested is not None else (900 if daily else 60)
                                )
                                if daily:
                                    delay = min(delay, 900)
                                retry = False
                                logger.warning(
                                    "AI %s %s quotaId=%s", model, kind, ",".join(ids) or "unknown"
                                )
                            existing = self._circuits.get(model)
                            self._trip(model, state, kind, delay)
                            if retry and existing is retry_circuit:
                                retry_circuit = self._circuits.get(model)
                                backoff = self.retry_base_seconds * random.uniform(0.8, 1.2)
                                if kind == "timeout":
                                    backoff = min(backoff, 0.2, self.timeout_seconds * 0.2)
                                if loop.time() + backoff < deadline:
                                    await asyncio.sleep(backoff)
                                    continue
                            break
        except TimeoutError:
            if pending_model is not None:
                self._trip(pending_model, "degraded", "timeout", 60)
        return None

    @staticmethod
    def _error_status_code(error: Exception) -> int | None:
        status = getattr(error, "code", None) or getattr(error, "status_code", None)
        response = getattr(error, "response", None)
        status = status or getattr(response, "status_code", None)
        return status if isinstance(status, int) else None

    @staticmethod
    def _with_source(result: ModelT, source: ResponseSource) -> ModelT:
        if hasattr(result, "model_copy"):
            return result.model_copy(update={"source": source})
        return result.copy(update={"source": source})

    @classmethod
    def _safe_error_message(cls, error: Exception) -> str:
        # Provider text can contain credentials, so only log diagnostic metadata.
        _, kind = cls._classify_error(error)
        return f"{kind}, status={cls._error_status_code(error) or 'unknown'}"

    async def _wait_for_rate_slot(self, deadline: float | None = None) -> bool:
        window_seconds = 60.0
        while True:
            async with self._rate_lock:
                now = time.monotonic()
                while self._request_times and now - self._request_times[0] >= window_seconds:
                    self._request_times.popleft()
                if len(self._request_times) < self.requests_per_minute:
                    self._request_times.append(now)
                    return True
                wait_seconds = window_seconds - (now - self._request_times[0])
            if (
                deadline is not None
                and asyncio.get_running_loop().time() + wait_seconds >= deadline
            ):
                self._last_error_kind = "local_rate_limited"
                logger.warning("Gemini local_rate_limited; using local fallback.")
                return False
            await asyncio.sleep(max(wait_seconds, 0.01))

    @staticmethod
    def _is_timeout_error(error: Exception) -> bool:
        if isinstance(error, (TimeoutError, asyncio.TimeoutError)):
            return True
        name = error.__class__.__name__
        return name == "DeadlineExceeded" or "timeout" in name.lower()

    @classmethod
    def _is_retryable(cls, error: Exception) -> bool:
        if cls._error_status_code(error) in _RETRYABLE_STATUS_CODES:
            return True
        if cls._is_timeout_error(error):
            return True
        if isinstance(error, (ConnectionError, OSError)):
            return True
        return error.__class__.__name__ in _RETRYABLE_ERROR_NAMES

    @staticmethod
    def _require_places(places: Sequence[PlaceResponse]) -> list[PlaceResponse]:
        normalized = [_validate_object(PlaceResponse, place) for place in places]
        if not normalized:
            raise GeminiServiceError("No verified places were provided to the AI service.")
        return normalized

    @staticmethod
    def _apply_constraints(
        places: Sequence[PlaceResponse],
        request: TripConceptRequest,
        min_count: int = 0,
    ) -> list[PlaceResponse]:
        base_places = list(places)
        catalog_ids = {place.place_id for place in base_places}

        raw_must_visit_ids = list(dict.fromkeys(getattr(request, "must_visit_ids", None) or []))
        must_visit_set: set[str] = set()
        for place_id in raw_must_visit_ids:
            if place_id in catalog_ids:
                must_visit_set.add(place_id)
            else:
                logger.debug("Ignoring unknown must_visit_id %r not in place catalog.", place_id)

        avoid_districts = getattr(request, "avoid_districts", None) or []
        normalized_avoid = {_normalize_district(d) for d in avoid_districts if d and d.strip()}

        day_windows = [
            (_parse_hhmm(start), _parse_hhmm(end))
            for start, end in (
                _resolve_day_window(request, day) for day in range(1, request.days + 1)
            )
        ]
        # Only filter places by opening hours when every day in the trip is bounded;
        # otherwise flexible days still need full daytime/evening catalog coverage.
        bounded_windows = [(ws, we) for ws, we in day_windows if ws is not None or we is not None]
        has_time_window = bool(day_windows) and len(bounded_windows) == len(day_windows)

        filtered = [
            place
            for place in base_places
            if place.place_id in must_visit_set
            or (
                _normalize_district(place.district) not in normalized_avoid
                and (
                    not has_time_window
                    or any(_is_open_during_window(place, ws, we) for ws, we in bounded_windows)
                )
            )
        ]

        if len(filtered) < min_count and has_time_window:
            filtered = [
                place
                for place in base_places
                if place.place_id in must_visit_set
                or _normalize_district(place.district) not in normalized_avoid
            ]
        if len(filtered) < min_count:
            filtered = base_places

        if getattr(request, "prefer_indoor", False):
            filtered = sorted(filtered, key=lambda place: not place.is_indoor)

        return filtered

    @classmethod
    def _planning_prompt(
        cls,
        task: str,
        request: TripConceptRequest,
        available_places: Sequence[PlaceResponse],
        limit: int,
        instructions: str,
    ) -> tuple[list[PlaceResponse], str]:
        catalog = cls._require_places(available_places)
        minimum = max(
            len(request.must_visit_ids), min(limit, request.days * request.places_per_day)
        )
        while True:
            places = _shortlist_places(request, catalog, limit=limit)
            prompt = cls._prompt(task, request, places, instructions)
            if len(prompt) <= _MAX_PROMPT_CHARS or len(places) <= minimum:
                return places, prompt
            # Long, multi-district trips can reach the character budget before the row limit.
            limit = max(minimum, len(places) * _MAX_PROMPT_CHARS // len(prompt))

    @staticmethod
    def _prompt(
        task: str,
        request: BaseModel,
        places: Sequence[PlaceResponse],
        instructions: str,
    ) -> str:
        if isinstance(request, SmartSwapRequest):
            # SmartSwapResponse still requires the complete place fields for every alternative.
            catalog = json.dumps([_model_dict(p) for p in places], ensure_ascii=False)
            catalog_block = f"VERIFIED PLACE CATALOG:\n{catalog}"
        else:
            catalog = "\n".join([_CATALOG_HEADER, *(_format_catalog_row(p) for p in places)])
            catalog_block = f"VERIFIED PLACE CATALOG (pipe-separated):\n{catalog}"
        catalog_by_id = {place.place_id: place for place in places}
        example = GeminiService._few_shot_example(places)
        request_data = _model_dict(request, exclude={"interests", "vibe_energy", "vibe_spend"})

        valid_must_visits = [
            catalog_by_id[pid]
            for pid in dict.fromkeys(getattr(request, "must_visit_ids", None) or [])
            if pid in catalog_by_id
        ]
        if "must_visit_ids" in request_data:
            request_data["must_visit_ids"] = [place.place_id for place in valid_must_visits]

        constraints: list[str] = []
        if isinstance(request, TripConceptRequest):
            details = []
            if request.interests:
                labels = [
                    INTEREST_DEFINITIONS[k]["label"] for k in dict.fromkeys(request.interests)
                ]
                details.append("Sở thích: " + ", ".join(labels))
            for value, bands in (
                (request.vibe_energy, ("nhịp thong thả", "cân bằng", "khám phá nhiều")),
                (request.vibe_spend, ("ưu tiên bình dân", "tầm trung", "chịu chi, nơi đẹp/sang")),
            ):
                if value is not None:
                    details.append(bands[0] if value < 34 else bands[1] if value < 67 else bands[2])
            if details:
                constraints.append(". ".join(details) + ".")
        dietary = getattr(request, "dietary", None) or []
        avoid_districts = getattr(request, "avoid_districts", None) or []
        if dietary:
            constraints.append(
                "DIETARY REQUIREMENTS (strictly respect for food and cafe stops): "
                + ", ".join(str(item) for item in dietary)
            )
        if avoid_districts:
            constraints.append(
                "DISTRICTS TO AVOID (do not recommend or schedule stops here): "
                + ", ".join(str(item) for item in avoid_districts)
            )

        travel_date = getattr(request, "travel_date", None)
        if isinstance(travel_date, date):
            weekday_vi = _WEEKDAYS_VI[travel_date.weekday()]
            constraints.append(f"Ngày đi: {travel_date.isoformat()} ({weekday_vi})")

        day_start = getattr(request, "day_start", None)
        day_end = getattr(request, "day_end", None)
        valid_start = day_start if _parse_hhmm(day_start) is not None else None
        valid_end = day_end if _parse_hhmm(day_end) is not None else None
        day_schedules = sorted(
            getattr(request, "day_schedules", None) or [],
            key=lambda w: w.day_number,
        )
        if day_schedules:
            by_day = {w.day_number: f"{w.day_start} - {w.day_end}" for w in day_schedules}
            default_label = (
                f"{valid_start} - {valid_end}"
                if valid_start and valid_end
                else "linh hoạt (08:30 - 20:00)"
            )
            per_day_parts = [
                f"Ngày {d}: {by_day.get(d, default_label)}" for d in range(1, request.days + 1)
            ]
            constraints.append(
                "Khung giờ theo từng ngày: "
                + "; ".join(per_day_parts)
                + " (xếp từng ngày đúng khung giờ riêng, không ép các ngày giống nhau)"
            )
        elif valid_start and valid_end:
            constraints.append(
                f"Khung giờ mỗi ngày: {valid_start} - {valid_end} "
                "(xếp các điểm trong khung giờ này)"
            )
        elif valid_start:
            constraints.append(f"Khung giờ mỗi ngày: bắt đầu từ {valid_start}")
        elif valid_end:
            constraints.append(f"Khung giờ mỗi ngày: kết thúc trước {valid_end}")

        if getattr(request, "has_children", False):
            constraints.append(
                "Có trẻ nhỏ: chọn ít điểm hơn, nhịp nhẹ nhàng và có chỗ nghỉ ngơi phù hợp"
            )

        has_elderly = bool(getattr(request, "has_elderly", False))
        mobility_limited = getattr(request, "mobility", "normal") == "limited"
        if has_elderly and mobility_limited:
            constraints.append(
                "Có người lớn tuổi và hạn chế đi bộ: hạn chế đi bộ xa, ưu tiên các điểm gần nhau"
            )
        elif has_elderly:
            constraints.append("Có người lớn tuổi: hạn chế đi bộ xa, ưu tiên các điểm gần nhau")
        elif mobility_limited:
            constraints.append(
                "Hạn chế đi bộ (mobility=limited): hạn chế đi bộ xa, ưu tiên các điểm gần nhau"
            )

        if getattr(request, "prefer_indoor", False):
            constraints.append("Ưu tiên địa điểm trong nhà (is_indoor=true) khi sắp lịch")

        if valid_must_visits:
            formatted = ", ".join(
                f"{place.place_name} ({place.place_id})" for place in valid_must_visits
            )
            constraints.append(f"BẮT BUỘC đưa vào lịch: {formatted}")

        constraints_block = (
            "ADDITIONAL CONSTRAINTS:\n" + "\n".join(f"- {line}" for line in constraints) + "\n\n"
            if constraints
            else ""
        )
        request_json = json.dumps(request_data, ensure_ascii=False, separators=(",", ":"))
        return (
            f"{SYSTEM_INSTRUCTION}\nTASK: {task}\n\n"
            f"FEW-SHOT EXAMPLE (format only):\n{example}\n\n"
            f"TRAVELER REQUEST:\n{request_json}\n\n"
            f"{constraints_block}"
            f"{catalog_block}\n\n"
            f"TASK RULES:\n{instructions}"
        )

    @staticmethod
    def _few_shot_example(places: Sequence[PlaceResponse]) -> str:
        by_district: dict[str, list[PlaceResponse]] = {}
        for place in places:
            by_district.setdefault(place.district, []).append(place)
        for district, district_places in by_district.items():
            food = next((place for place in district_places if place.category == "food"), None)
            other = [place for place in district_places if place.category != "food"]
            if food and len(other) >= 2:
                return (
                    f"{district}: 08:30 {other[0].place_id} -> 12:00 {food.place_id} (lunch) -> "
                    f"14:00 {other[1].place_id}."
                )
        return "Cluster same district: morning sight -> noon food -> afternoon sight/cafe."

    @staticmethod
    def _fallback_concept(
        request: TripConceptRequest,
        places: Sequence[PlaceResponse],
    ) -> ConceptResponse:
        available_by_norm = {
            _normalize_district(place.district): place.district for place in places
        }
        available_districts = list(dict.fromkeys(place.district for place in places))
        catalog_by_id = {place.place_id: place for place in places}
        must_visit_places = [
            catalog_by_id[pid]
            for pid in dict.fromkeys(request.must_visit_ids)
            if pid in catalog_by_id
        ]
        must_visit_districts = list(dict.fromkeys(place.district for place in must_visit_places))
        requested_districts = list(
            dict.fromkeys(
                available_by_norm[_normalize_district(district)]
                for district in request.districts
                if _normalize_district(district) in available_by_norm
            )
        )
        districts = list(
            dict.fromkeys([*must_visit_districts, *requested_districts, *available_districts])
        )
        district_limit = max(min(request.days, 3), len(must_visit_districts))
        districts = districts[:district_limit]
        other_highlights = [place.place_name for place in places if place.district in districts]
        highlights = list(
            dict.fromkeys([*(place.place_name for place in must_visit_places), *other_highlights])
        )[: max(3, len(must_visit_places))]
        route = " → ".join(districts)
        return ConceptResponse(
            summary=(
                f"Gợi ý chuyến đi {request.days} ngày tại TP.HCM, ưu tiên "
                f"{', '.join(request.preferences) or 'khám phá địa phương'} "
                f"với nhịp độ {request.pace}, trong ngân sách nhóm {request.budget:,} VND."
            ),
            highlights=highlights,
            recommended_districts=districts,
            route_overview=route or "Khám phá các điểm phù hợp trong TP.HCM.",
            confirmation_question="Bạn có đồng ý với concept này không?",
        )

    @classmethod
    def _fallback_itinerary(
        cls,
        request: TripGenerationRequest,
        places: Sequence[PlaceResponse],
    ) -> TripGenerationResponse:
        districts = {_normalize_district(d) for d in request.approved_concept.recommended_districts}
        preferred_categories = {
            _PREFERENCE_CATEGORIES.get(preference, preference) for preference in request.preferences
        }
        must_visit_rank = {
            pid: idx for idx, pid in enumerate(dict.fromkeys(request.must_visit_ids))
        }
        ordered_places = sorted(
            places,
            key=lambda place: (
                place.place_id not in must_visit_rank,
                must_visit_rank.get(place.place_id, 0),
                (not place.is_indoor) if request.prefer_indoor else False,
                _normalize_district(place.district) not in districts,
                place.category not in preferred_categories,
                place.estimated_cost,
            ),
        )
        slots_by_day = {
            day: _build_day_time_slots(request.places_per_day, *_resolve_day_window(request, day))
            for day in range(1, request.days + 1)
        }
        day_windows_min = {
            day: tuple(_parse_hhmm(part) for part in _resolve_day_window(request, day))
            for day in range(1, request.days + 1)
        }
        future_slots_by_day = {
            day: [
                (_parse_hhmm(start), _parse_hhmm(end))
                for future_day in range(day + 1, request.days + 1)
                for start, end in slots_by_day[future_day]
            ]
            for day in range(1, request.days + 1)
        }

        total_slots = request.days * request.places_per_day
        selected: list[PlaceResponse] = []
        used_place_ids: set[str] = set()
        for day_number in range(1, request.days + 1):
            day_places: list[PlaceResponse] = []
            day_start_min, day_end_min = day_windows_min[day_number]
            later_day_slots = future_slots_by_day[day_number]
            for order_index in range(1, request.places_per_day + 1):
                slot_start_str, slot_end_str = slots_by_day[day_number][order_index - 1]
                slot_start_min = _parse_hhmm(slot_start_str)
                slot_end_min = _parse_hhmm(slot_end_str)

                all_candidates = [
                    place for place in ordered_places if place.place_id not in used_place_ids
                ]
                slot_ready = [
                    place
                    for place in all_candidates
                    if _is_ready_during_slot(place, slot_start_min, slot_end_min)
                ]
                slot_open = [
                    place
                    for place in all_candidates
                    if _is_open_during_window(place, slot_start_min, slot_end_min)
                ]
                day_open = (
                    [
                        place
                        for place in all_candidates
                        if _is_open_during_window(place, day_start_min, day_end_min)
                    ]
                    if (day_start_min is not None or day_end_min is not None)
                    else all_candidates
                )
                candidates = slot_ready or slot_open or day_open or all_candidates
                if later_day_slots and len(candidates) > 1:
                    # Prefer stops that only fit today so all-day stops stay available later.
                    candidates = sorted(
                        candidates,
                        key=lambda place: (
                            place.place_id not in must_visit_rank,
                            any(
                                _is_ready_during_slot(place, f_start, f_end)
                                for f_start, f_end in later_day_slots
                            ),
                        ),
                    )

                remaining_slots_after = total_slots - len(selected) - len(day_places) - 1
                remaining_must_visits_open = [
                    place for place in candidates if place.place_id in must_visit_rank
                ]
                remaining_must_visits_all = [
                    place for place in all_candidates if place.place_id in must_visit_rank
                ]
                if order_index == 3:
                    must_visit_food = next(
                        (place for place in remaining_must_visits_open if place.category == "food"),
                        None,
                    )
                    if must_visit_food is not None:
                        place = must_visit_food
                    elif len(remaining_must_visits_all) > remaining_slots_after:
                        place = (
                            remaining_must_visits_open[0]
                            if remaining_must_visits_open
                            else remaining_must_visits_all[0]
                        )
                    else:
                        food = next(
                            (place for place in candidates if place.category == "food"), None
                        )
                        place = food or (candidates[0] if candidates else None)
                else:
                    place = candidates[0] if candidates else None
                if place is None:
                    raise GeminiServiceError(
                        "The verified catalog has too few unique places for this itinerary."
                    )
                used_place_ids.add(place.place_id)
                day_places.append(place)
            selected.extend(day_places)

        items: list[ItineraryItemResponse] = []
        for index, place in enumerate(selected):
            day_number = index // request.places_per_day + 1
            order_index = index % request.places_per_day + 1
            start_time, end_time = slots_by_day[day_number][order_index - 1]
            start_min = _parse_hhmm(start_time) or 0
            items.append(
                ItineraryItemResponse(
                    **_model_dict(place),
                    day_number=day_number,
                    order_index=order_index,
                    time_slot=f"{start_time} - {end_time}",
                    start_time=start_time,
                    end_time=end_time,
                    is_lunch=place.category == "food" and order_index == 3 and start_min < 15 * 60,
                    transit_info=None,
                    visited=False,
                )
            )
        return TripGenerationResponse(itinerary_items=items)

    @staticmethod
    def _fallback_swaps(
        request: SmartSwapRequest,
        places: Sequence[PlaceResponse],
    ) -> SmartSwapResponse:
        current = request.current_item
        tolerance = max(50_000, int(current.estimated_cost * 0.5))
        candidates = [
            place
            for place in places
            if place.place_id != current.place_id
            and _normalize_district(place.district) == _normalize_district(current.district)
            and place.category == current.category
            and abs(place.estimated_cost - current.estimated_cost) <= tolerance
        ]
        candidates.sort(
            key=lambda place: (
                abs(place.estimated_cost - current.estimated_cost),
                -place.editorial_score,
            )
        )
        options = [
            SmartSwapOption(
                **_model_dict(place),
                replacement_reason=(
                    f"Cùng khu vực {place.district}; chi phí ước tính {place.estimated_cost:,} VND."
                ),
            )
            for place in candidates[:3]
        ]
        if len(options) < 2:
            raise GeminiServiceError("The verified catalog has fewer than two swap alternatives.")
        return SmartSwapResponse(alternatives=options)

    @staticmethod
    def _fill_transit_info(
        items: list[ItineraryItemResponse],
        transport_mode: str,
        start_coords: tuple[float, float] | None = None,
        *,
        member_count: int = 1,
    ) -> list[ItineraryItemResponse]:
        """Estimate each leg from the departure point or the preceding stop."""

        speed_kmh = _MODE_SPEED_KMH.get(transport_mode, 20.0)
        cars_needed = cars_needed_for_group(member_count) if transport_mode == "grab_car" else 1

        def _build_leg(
            dist_km: float,
            start_hhmm: str | None,
            end_hhmm: str,
        ) -> TransitInfoResponse:
            duration_min = max(2, round(dist_km / speed_kmh * 60))
            fare_vnd = grab_fare(dist_km, transport_mode, cars=cars_needed)
            if start_hhmm is None:
                parsed_end = _parse_hhmm(end_hhmm)
                if parsed_end is not None:
                    dep_min = max(0, parsed_end - duration_min)
                    start_hhmm = f"{dep_min // 60:02d}:{dep_min % 60:02d}"
                else:
                    start_hhmm = end_hhmm
            return TransitInfoResponse(
                distance_km=dist_km,
                duration_min=duration_min,
                mode=transport_mode,
                estimated_fare_vnd=fare_vnd,
                cars_needed=cars_needed,
                start_time=start_hhmm,
                end_time=end_hhmm,
            )

        sorted_items = sorted(items, key=lambda it: (it.day_number, it.order_index))
        result: list[ItineraryItemResponse] = []
        prev: ItineraryItemResponse | None = None
        for item in sorted_items:
            if prev is None or item.day_number != prev.day_number:
                if start_coords is not None:
                    first_transit = _build_leg(
                        round(haversine_km(*start_coords, item.latitude, item.longitude), 2),
                        None,
                        item.start_time,
                    )
                    result.append(item.model_copy(update={"transit_info": first_transit}))
                else:
                    result.append(item)
                prev = item
                continue

            transit = _build_leg(
                estimate_road_distance_km(
                    prev.latitude, prev.longitude, item.latitude, item.longitude
                ),
                prev.end_time,
                item.start_time,
            )
            updated = item.model_copy(update={"transit_info": transit})
            result.append(updated)
            prev = item
        return result

    @classmethod
    def _fit_budget(
        cls,
        items: list[ItineraryItemResponse],
        request: TripGenerationRequest,
        places: Sequence[PlaceResponse],
        start_coords: tuple[float, float] | None,
        total: int,
    ) -> int:
        per_day = request.places_per_day
        # An isolated swap can add a fare that a later neighbouring swap removes.
        # Each trial strictly reduces activity prices, so the search always terminates.
        best_items, best_total = items.copy(), total
        while total > request.budget:
            used = {item.place_id for item in items}
            for index in sorted(range(len(items)), key=lambda i: -items[i].estimated_cost):
                item = items[index]
                if item.place_id in request.must_visit_ids:
                    continue
                first = index - (index % per_day)
                day = items[first : first + per_day]
                replacement = cls._cheaper_day(
                    day, index - first, request, places, used, start_coords
                )
                if replacement is None:
                    continue
                new_day, saving = replacement
                items[first : first + per_day] = new_day
                total -= saving
                if total < best_total:
                    best_items, best_total = items.copy(), total
                break
            else:
                break
        items[:] = best_items
        return best_total

    @classmethod
    def _cheaper_day(
        cls,
        day: list[ItineraryItemResponse],
        index: int,
        request: TripGenerationRequest,
        places: Sequence[PlaceResponse],
        used: set[str],
        start_coords: tuple[float, float] | None,
    ) -> tuple[list[ItineraryItemResponse], int] | None:
        """Compare a stop's replacements with all affected fares, including departure."""
        item = day[index]
        category = "food" if item.is_lunch else item.category
        start, end = _parse_hhmm(item.start_time), _parse_hhmm(item.end_time)
        if start is None or end is None or end <= start:
            return None
        original = estimate_trip_total(day, request.member_count, request.transport_mode)
        best_key = None
        best_day = day
        for place in places:
            if (
                place.place_id in used
                or place.category != category
                or place.estimated_cost >= item.estimated_cost
            ):
                continue
            if not any(
                opens <= start and end <= closes
                for opens, closes in _parse_opening_intervals(place.opening_hours)
            ):
                continue
            other_district = _normalize_district(place.district) != _normalize_district(
                item.district
            )
            distance = haversine_km(item.latitude, item.longitude, place.latitude, place.longitude)
            if other_district and distance > _NEARBY_DISTRICT_KM:
                continue
            trial = day.copy()
            trial[index] = item.model_copy(
                update={field: getattr(place, field) for field in PlaceResponse.model_fields}
            )
            trial = cls._fill_transit_info(
                trial, request.transport_mode, start_coords, member_count=request.member_count
            )
            cost = estimate_trip_total(trial, request.member_count, request.transport_mode)
            key = (cost, other_district, distance)
            if best_key is None or key < best_key:
                best_day, best_key = trial, key
        return (best_day, original - best_key[0]) if best_key is not None else None

    @staticmethod
    def _ground_itinerary(
        result: ItineraryPlanResponse | TripGenerationResponse,
        request: TripGenerationRequest,
        places: Sequence[PlaceResponse],
    ) -> TripGenerationResponse:
        canonical = {place.place_id: place for place in places}
        expected_count = request.days * request.places_per_day
        if len(result.itinerary_items) != expected_count:
            raise ValueError(f"Expected {expected_count} itinerary stops.")

        items: list[ItineraryItemResponse] = []
        seen_slots: set[tuple[int, int]] = set()
        for item in result.itinerary_items:
            place = canonical.get(item.place_id)
            slot = (item.day_number, item.order_index)
            if place is None or slot in seen_slots:
                raise ValueError("Gemini returned an unknown place or duplicate itinerary slot.")
            if not 1 <= item.day_number <= request.days:
                raise ValueError("Gemini returned an itinerary day outside the requested range.")
            if not 1 <= item.order_index <= request.places_per_day:
                raise ValueError("Gemini returned a stop order outside the requested range.")
            seen_slots.add(slot)
            schedule = _model_dict(item, exclude=_PLACE_FIELDS)
            if not schedule.get("time_slot"):
                schedule["time_slot"] = f"{item.start_time} - {item.end_time}"
            schedule["transit_info"] = None
            items.append(ItineraryItemResponse(**_model_dict(place), **schedule))
        expected_must_visits = [
            pid for pid in dict.fromkeys(request.must_visit_ids) if pid in canonical
        ]
        scheduled_ids = {item.place_id for item in items}
        missing_must_visits = [pid for pid in expected_must_visits if pid not in scheduled_ids]
        if missing_must_visits:
            logger.warning(
                "Gemini itinerary omitted must_visit_ids: %s",
                ", ".join(missing_must_visits),
            )
        return TripGenerationResponse(itinerary_items=items)

    @staticmethod
    def _ground_swaps(
        result: SmartSwapResponse,
        request: SmartSwapRequest,
        places: Sequence[PlaceResponse],
    ) -> SmartSwapResponse:
        canonical = {place.place_id: place for place in places}
        options: list[SmartSwapOption] = []
        seen_place_ids: set[str] = set()
        tolerance = max(50_000, int(request.current_item.estimated_cost * 0.5))
        for option in result.alternatives:
            place = canonical.get(option.place_id)
            current = request.current_item
            if (
                place is None
                or place.place_id == current.place_id
                or place.place_id in seen_place_ids
                or _normalize_district(place.district) != _normalize_district(current.district)
                or place.category != current.category
                or abs(place.estimated_cost - current.estimated_cost) > tolerance
            ):
                raise ValueError("Gemini returned an ungrounded or non-equivalent swap option.")
            seen_place_ids.add(place.place_id)
            options.append(
                SmartSwapOption(
                    **_model_dict(place),
                    replacement_reason=option.replacement_reason,
                )
            )
        return SmartSwapResponse(alternatives=options)

    @staticmethod
    def _ground_concept(
        result: ConceptResponse,
        request: TripConceptRequest,
        places: Sequence[PlaceResponse],
    ) -> ConceptResponse:
        available_by_norm = {
            _normalize_district(place.district): place.district for place in places
        }
        recommended = list(
            dict.fromkeys(
                available_by_norm[_normalize_district(district)]
                for district in result.recommended_districts
                if _normalize_district(district) in available_by_norm
            )
        )
        if not recommended:
            raise ValueError("Gemini returned no district represented in the verified catalog.")
        catalog_by_id = {place.place_id: place for place in places}
        expected_must_visits = [
            catalog_by_id[pid]
            for pid in dict.fromkeys(request.must_visit_ids)
            if pid in catalog_by_id
        ]
        if expected_must_visits:
            haystack = "\n".join(
                [result.summary, result.route_overview, *result.highlights]
            ).casefold()
            missing_must_visits = [
                place.place_id
                for place in expected_must_visits
                if place.place_name.casefold() not in haystack
                and place.place_id.casefold() not in haystack
            ]
            if missing_must_visits:
                logger.warning(
                    "Gemini concept omitted must_visit_ids: %s",
                    ", ".join(missing_must_visits),
                )
        return ConceptResponse(
            summary=result.summary,
            highlights=result.highlights,
            recommended_districts=recommended,
            route_overview=result.route_overview,
            confirmation_question=result.confirmation_question,
        )

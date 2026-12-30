"""
trip.py — Pydantic schemas for trip management.
Author  : Đỗ Nguyễn An Khang (Backend Lead & Auth Service)
"""

from __future__ import annotations

import re
from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, field_validator, model_validator

from app.services.place_descriptions import with_descriptions

_SAFE_DATA_IMAGE_RE = re.compile(
    r"^data:image/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$",
    re.IGNORECASE,
)
# Cap for any stored photo. PUT /trips re-sends the stored itinerary, so check-in photos
# saved before T-213 (old 2 MB client limit) must keep validating here.
_MAX_PHOTO_DATA_CHARS = 2_800_000
# T-213: the client now shrinks check-in photos to <= 1920x1080 (target ~600 KB, at most
# 1 MB), so a new check-in upload above this data URL size (~1.1 MB of image data) gets a
# clear 422 instead of bloating itinerary_json.
MAX_CHECKIN_DATA_URL_CHARS = 1_500_000
CHECKIN_PHOTO_TOO_LARGE = "CHECKIN_PHOTO_TOO_LARGE"


def _validate_safe_photo_url(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("Photo URL must be a string.")
    cleaned = value.strip()
    if not cleaned:
        return value
    if len(cleaned) > _MAX_PHOTO_DATA_CHARS:
        raise ValueError("Photo data exceeds maximum allowed size.")
    if cleaned.startswith(("http://", "https://")) or (
        cleaned.startswith("/") and not cleaned.startswith("//")
    ):
        return value
    if _SAFE_DATA_IMAGE_RE.fullmatch(cleaned):
        return value
    raise ValueError("Unsupported or unsafe photo URL scheme.")


def _validate_checkin_upload(value: Any) -> str | None:
    if isinstance(value, str):
        cleaned = value.strip()
        if cleaned[:5].lower() == "data:" and len(cleaned) > MAX_CHECKIN_DATA_URL_CHARS:
            raise ValueError(
                f"{CHECKIN_PHOTO_TOO_LARGE}: check-in photo data URL has {len(cleaned):,}"
                f" characters, limit is {MAX_CHECKIN_DATA_URL_CHARS:,} (about 1.1 MB of image"
                " data). Resize the photo to 1920x1080 or smaller before uploading."
            )
    return _validate_safe_photo_url(value)


def _reject_bool_value(value: Any) -> Any:
    if isinstance(value, bool):
        raise ValueError("Boolean value is not valid for numeric field.")
    return value


class ItineraryItemIn(BaseModel):
    model_config = ConfigDict(extra="allow")

    day_number: int = Field(default=1, ge=1, le=14)
    order_index: int = Field(default=0, ge=0)
    place_id: str | None = Field(default=None, max_length=128)
    place_name: str | None = Field(default=None, max_length=255)
    estimated_cost: int | None = Field(default=0, ge=0)
    latitude: float | None = Field(default=None, ge=-90.0, le=90.0)
    longitude: float | None = Field(default=None, ge=-180.0, le=180.0)
    visited: bool = False
    is_accepted: bool = False
    checkin_note: str | None = Field(default=None, max_length=500)
    checkin_photo: str | None = None
    photo_url: str | None = None

    _legacy_numbers: dict[str, str] = PrivateAttr(default_factory=dict)

    @model_validator(mode="wrap")
    @classmethod
    def _validate_legacy_visited_numbers(cls, data, handler):
        if not isinstance(data, dict):
            return handler(data)
        blank_cost = data.get("estimated_cost") == ""
        item = handler({**data, "estimated_cost": None} if blank_cost else data)
        if blank_cost and not item.visited:
            raise ValueError("An empty estimated_cost is only valid on a legacy visited stop.")
        if item.visited:
            # Keep the serialized representation of already checked-in records after validation.
            for field in ("day_number", "order_index", "latitude", "longitude", "estimated_cost"):
                value = data.get(field)
                if isinstance(value, str) and (
                    field in {"latitude", "longitude"} or value.isdecimal() or value == ""
                ):
                    item._legacy_numbers[field] = value
        return item

    def as_stored_item(self) -> dict[str, Any]:
        return {
            **self.model_dump(exclude_unset=True, exclude={"description_i18n"}),
            **self._legacy_numbers,
        }

    @field_validator("day_number", "order_index", "estimated_cost", mode="before")
    @classmethod
    def _reject_bool_ints(cls, value: Any) -> Any:
        return _reject_bool_value(value)

    @field_validator("checkin_photo", "photo_url", mode="before")
    @classmethod
    def _validate_photos(cls, value: Any) -> str | None:
        return _validate_safe_photo_url(value)


def _validate_unique_slots(items: list[ItineraryItemIn] | None) -> list[ItineraryItemIn] | None:
    if not items:
        return items
    seen: set[tuple[int, int]] = set()
    for item in items:
        if "day_number" in item.model_fields_set and "order_index" in item.model_fields_set:
            slot = (item.day_number, item.order_index)
            if slot in seen:
                raise ValueError("DUPLICATE_ITINERARY_SLOT")
            seen.add(slot)
    return items


# ---------------------------------------------------------------------------
# Request schemas
# ---------------------------------------------------------------------------
class TripCreate(BaseModel):
    title: str = Field(default="Khám phá Sài Gòn")
    days: int = Field(default=1, ge=1, le=14)
    budget: int | None = None
    places_per_day: int = Field(default=4, ge=3, le=6)
    companion: str = "group"
    member_count: int = Field(default=4, ge=1)
    transport_mode: str = "grab_bike"
    start_time: str = "08:00"
    end_time: str = "21:30"
    start_location: str = "Quận 1, TP. Hồ Chí Minh"
    start_lat: float | None = Field(default=None, ge=8.0, le=12.0, allow_inf_nan=False)
    start_lng: float | None = Field(default=None, ge=104.0, le=108.0, allow_inf_nan=False)
    preferences: list[str] = Field(default_factory=lambda: ["food", "culture"])
    special_notes: str | None = None
    travel_date: str | None = None
    source: str | None = None
    ai_source: str | None = None
    # Full itinerary items array from AI or form generation
    itinerary_items: list[ItineraryItemIn] = Field(default_factory=list)

    @field_validator("itinerary_items")
    @classmethod
    def _unique_itinerary_slots(cls, value: list[ItineraryItemIn]) -> list[ItineraryItemIn]:
        return _validate_unique_slots(value) or []

    @field_validator("travel_date", mode="before")
    @classmethod
    def _validate_travel_date(cls, value: Any) -> str | None:
        if value is None:
            return None
        if isinstance(value, date) and not isinstance(value, datetime):
            return value.isoformat()
        if isinstance(value, str):
            cleaned = value.strip()
            if not cleaned:
                return None
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", cleaned):
                raise ValueError("travel_date must match YYYY-MM-DD")
            date.fromisoformat(cleaned)
            return cleaned
        raise ValueError("travel_date must match YYYY-MM-DD")

    @model_validator(mode="after")
    def _validate_start_coords(self) -> TripCreate:
        if (self.start_lat is None) != (self.start_lng is None):
            raise ValueError("start_lat and start_lng must be provided together.")
        return self


class TripUpdate(BaseModel):
    title: str | None = None
    status: str | None = None
    itinerary_items: list[ItineraryItemIn] | None = None

    @field_validator("itinerary_items")
    @classmethod
    def _unique_itinerary_slots(
        cls, value: list[ItineraryItemIn] | None
    ) -> list[ItineraryItemIn] | None:
        return _validate_unique_slots(value)


class TripItemUpdate(BaseModel):
    visited: bool | None = None
    is_accepted: bool | None = None
    photo_url: str | None = None
    note: str | None = Field(default=None, max_length=500)

    @field_validator("photo_url", mode="before")
    @classmethod
    def _validate_photo_url(cls, value: Any) -> str | None:
        return _validate_checkin_upload(value)


# ---------------------------------------------------------------------------
# Response schemas
# ---------------------------------------------------------------------------
class TripOut(BaseModel):
    id: str
    title: str
    days: int
    budget: int
    total_estimated: int = 0
    place_count: int = 0
    status: str = "completed"
    created_at: datetime
    is_shared: bool = False
    cover_photo: str | None = None
    cover_place_name: str | None = None
    places_per_day: int = 4
    companion: str = "group"
    member_count: int = 4
    transport_mode: str = "grab_bike"
    start_time: str = "08:00"
    end_time: str = "21:30"
    start_location: str = "Quận 1, TP. Hồ Chí Minh"
    start_lat: float | None = Field(default=None, ge=8.0, le=12.0, allow_inf_nan=False)
    start_lng: float | None = Field(default=None, ge=104.0, le=108.0, allow_inf_nan=False)
    preferences: list[str] = Field(default_factory=list)
    special_notes: str | None = None
    travel_date: str | None = None
    source: str = "saved"
    ai_source: str | None = None

    model_config = {"from_attributes": True}


class BudgetSummary(BaseModel):
    total_budget: int = 0
    total_estimated: int = 0
    activities_cost: int = 0
    transit_cost: int = 0
    member_count: int = 1
    per_person_estimated: int = 0
    percentage: int = 0
    health: str = "under_budget"
    # T-218: transit cost added by the owner's per-day start/return anchors (already
    # included in transit_cost and total_estimated). Can be negative.
    anchor_transit_cost: int = 0


# ---------------------------------------------------------------------------
# T-218: companion data (expenses, day anchors, packing) stored per trip
# ---------------------------------------------------------------------------
COMPANION_MAX_JSON_CHARS = 64_000
_MAX_VND = 1_000_000_000
_MAX_ANCHOR_DELTA_VND = 100_000_000
_ROW_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,96}$")
_PACKING_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
ExpenseCategory = Literal["transport", "food", "cafe", "sightseeing", "other"]


def _check_row_id(value: str) -> str:
    if not isinstance(value, str) or not _ROW_ID_RE.fullmatch(value):
        raise ValueError("Invalid expense row id.")
    return value


class CompanionExpenseOverride(BaseModel):
    model_config = ConfigDict(extra="forbid")

    actual: int = Field(ge=0, le=_MAX_VND)

    @field_validator("actual", mode="before")
    @classmethod
    def _reject_bool(cls, value: Any) -> Any:
        return _reject_bool_value(value)


class CompanionCustomExpense(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^custom-[A-Za-z0-9_-]{1,64}$")
    name: str = Field(min_length=1, max_length=120)
    amount: int = Field(ge=0, le=_MAX_VND)
    category: ExpenseCategory = "other"
    day_number: int = Field(default=1, ge=1, le=14)

    @field_validator("amount", "day_number", mode="before")
    @classmethod
    def _reject_bool(cls, value: Any) -> Any:
        return _reject_bool_value(value)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Expense name must not be blank.")
        return cleaned


class CompanionExpenses(BaseModel):
    model_config = ConfigDict(extra="forbid")

    overrides: dict[str, CompanionExpenseOverride] = Field(default_factory=dict)
    removed: list[str] = Field(default_factory=list, max_length=400)
    custom: list[CompanionCustomExpense] = Field(default_factory=list, max_length=100)

    @field_validator("overrides")
    @classmethod
    def _check_overrides(
        cls, value: dict[str, CompanionExpenseOverride]
    ) -> dict[str, CompanionExpenseOverride]:
        if len(value) > 400:
            raise ValueError("Too many expense overrides.")
        for key in value:
            _check_row_id(key)
        return value

    @field_validator("removed")
    @classmethod
    def _check_removed(cls, value: list[str]) -> list[str]:
        return list(dict.fromkeys(_check_row_id(item) for item in value))

    @field_validator("custom")
    @classmethod
    def _unique_custom_ids(
        cls, value: list[CompanionCustomExpense]
    ) -> list[CompanionCustomExpense]:
        ids = [item.id for item in value]
        if len(ids) != len(set(ids)):
            raise ValueError("Duplicate custom expense id.")
        return value


class CompanionAnchorPoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["custom"] = "custom"
    label: str = Field(default="", max_length=200)
    lat: float = Field(ge=8.0, le=12.0, allow_inf_nan=False)
    lng: float = Field(ge=104.0, le=108.0, allow_inf_nan=False)


class CompanionAnchorEnd(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["return_start", "custom"]
    label: str | None = Field(default=None, max_length=200)
    lat: float | None = Field(default=None, ge=8.0, le=12.0, allow_inf_nan=False)
    lng: float | None = Field(default=None, ge=104.0, le=108.0, allow_inf_nan=False)
    visited: bool = False

    @model_validator(mode="after")
    def _custom_needs_coords(self) -> CompanionAnchorEnd:
        if self.mode == "custom" and (self.lat is None or self.lng is None):
            raise ValueError("A custom end anchor needs lat and lng.")
        if self.mode == "return_start":
            self.label = None
            self.lat = None
            self.lng = None
        return self


class CompanionDayAnchor(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: CompanionAnchorPoint | None = None
    end: CompanionAnchorEnd | None = None


def _check_anchor_days(value: dict[str, CompanionDayAnchor]) -> dict[str, CompanionDayAnchor]:
    cleaned: dict[str, CompanionDayAnchor] = {}
    for key, entry in value.items():
        if not re.fullmatch(r"\d{1,2}", key) or not 1 <= int(key) <= 14:
            raise ValueError("Anchor day must be between 1 and 14.")
        if entry.start is not None or entry.end is not None:
            cleaned[str(int(key))] = entry
    return cleaned


def _check_packing(value: list[str]) -> list[str]:
    for item in value:
        if not isinstance(item, str) or not _PACKING_ID_RE.fullmatch(item):
            raise ValueError("Invalid packing item id.")
    return list(dict.fromkeys(value))


class TripCompanion(BaseModel):
    """Owner-only companion data of a trip (never part of the public share view)."""

    expenses: CompanionExpenses = Field(default_factory=CompanionExpenses)
    anchors: dict[str, CompanionDayAnchor] = Field(default_factory=dict)
    packing: list[str] = Field(default_factory=list, max_length=30)
    anchor_transit_vnd: int = Field(default=0, ge=-_MAX_ANCHOR_DELTA_VND, le=_MAX_ANCHOR_DELTA_VND)

    @field_validator("anchors")
    @classmethod
    def _anchor_days(cls, value: dict[str, CompanionDayAnchor]) -> dict[str, CompanionDayAnchor]:
        return _check_anchor_days(value)

    @field_validator("packing")
    @classmethod
    def _packing_ids(cls, value: list[str]) -> list[str]:
        return _check_packing(value)


class TripCompanionPatch(BaseModel):
    """Partial update: every section sent replaces that section, others are kept."""

    model_config = ConfigDict(extra="forbid")

    expenses: CompanionExpenses | None = None
    anchors: dict[str, CompanionDayAnchor] | None = None
    packing: list[str] | None = Field(default=None, max_length=30)
    anchor_transit_vnd: int | None = Field(
        default=None, ge=-_MAX_ANCHOR_DELTA_VND, le=_MAX_ANCHOR_DELTA_VND
    )

    @field_validator("anchors")
    @classmethod
    def _anchor_days(
        cls, value: dict[str, CompanionDayAnchor] | None
    ) -> dict[str, CompanionDayAnchor] | None:
        return None if value is None else _check_anchor_days(value)

    @field_validator("packing")
    @classmethod
    def _packing_ids(cls, value: list[str] | None) -> list[str] | None:
        return None if value is None else _check_packing(value)

    @field_validator("anchor_transit_vnd", mode="before")
    @classmethod
    def _reject_bool(cls, value: Any) -> Any:
        return _reject_bool_value(value)


class TripCompanionResponse(BaseModel):
    companion: TripCompanion
    budget_summary: BudgetSummary


class TripDetailOut(BaseModel):
    trip: TripOut
    itinerary_items: list[dict[str, Any]] = Field(default_factory=list)
    budget_summary: BudgetSummary = Field(default_factory=BudgetSummary)
    # T-218: owner view only; None on the public share view and the demo trip.
    companion: TripCompanion | None = None

    @field_validator("itinerary_items")
    @classmethod
    def _translate_items(cls, items):
        return [with_descriptions(item) for item in items]


class TripListOut(BaseModel):
    trips: list[TripOut]


class ShareResponse(BaseModel):
    token: str
    share_url: str


class CloneResponse(BaseModel):
    id: str
    trip: TripOut

import re
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, Json, PrivateAttr, field_validator, model_validator
from pydantic.json_schema import SkipJsonSchema, WithJsonSchema

from app.services.activity_kinds import ActivityKind, Session, kind_allows_session
from app.services.interests import catalog_fields_for

InterestKey = Literal[
    "street_food",
    "local_classics",
    "seafood_nhau",
    "cafe_hopping",
    "coffee_retro",
    "rooftop_night",
    "nightlife_street",
    "french_architecture",
    "temples_churches",
    "museums_art",
    "history",
    "markets",
    "riverside",
    "parks",
    "photo_spots",
    "local_life",
    "chinatown",
    "family_fun",
]

_VN_TZ = timezone(timedelta(hours=7))
_TIME_24H_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
_MIN_DAY_WINDOW_MINUTES = 4 * 60
_DEFAULT_DAY_START_MINUTES = 8 * 60 + 30
_DEFAULT_DAY_END_MINUTES = 22 * 60


def _parse_hhmm_minutes(value: str) -> int:
    match = _TIME_24H_RE.fullmatch(value)
    if match is None:
        raise ValueError("Time must be in 24-hour HH:MM format (00:00-23:59).")
    return int(match.group(1)) * 60 + int(match.group(2))


OutputLanguage = Literal["vi", "en", "zh", "ko", "ja"]
TransportMode = Literal["walk", "grab_bike", "grab_car", "public", "self_drive"]


class DayScheduleWindow(BaseModel):
    """Khung giờ hoạt động tuỳ chọn cho một ngày cụ thể."""

    day_number: int = Field(ge=1, le=14)
    day_start: str
    day_end: str

    @field_validator("day_start", "day_end")
    @classmethod
    def _validate_day_time(cls, value: str) -> str:
        _parse_hhmm_minutes(value)
        return value

    @model_validator(mode="after")
    def _validate_window_duration(self) -> "DayScheduleWindow":
        start_min = _parse_hhmm_minutes(self.day_start)
        end_min = _parse_hhmm_minutes(self.day_end)
        if end_min - start_min < _MIN_DAY_WINDOW_MINUTES:
            raise ValueError("day_end must be at least 4 hours after day_start.")
        return self


Meal = Literal["breakfast", "lunch", "dinner"]
Cuisine = Literal[
    "any", "vietnamese", "chinese", "asian", "western", "vegetarian", "seafood_hotpot"
]
MEAL_WINDOWS: dict[Meal, tuple[int, int]] = {
    "breakfast": (390, 540),
    "lunch": (660, 810),
    "dinner": (1050, 1200),
}


class MealPreference(BaseModel):
    meal: Meal
    want: bool
    cuisine: Cuisine = "any"
    area: Literal["near_route", "district"] = "near_route"
    district: str | None = Field(default=None, max_length=40)

    @model_validator(mode="after")
    def validate_area(self) -> "MealPreference":
        if self.area == "district" and not (self.district or "").strip():
            raise ValueError("Hãy chọn quận cho bữa ăn.")
        return self


class ActivitySlot(BaseModel):
    """One activity slot of the day plan (T-206). `day: null` is the template for every day."""

    day: int | None = Field(default=None, ge=1, le=14)
    session: Session
    kind: ActivityKind

    @model_validator(mode="after")
    def _night_only_in_evening(self) -> "ActivitySlot":
        if not kind_allows_session(self.kind, self.session):
            raise ValueError("Hoạt động về đêm chỉ xếp được vào buổi tối.")
        return self


MEAL_SESSIONS: dict[Meal, Session] = {
    "breakfast": "morning",
    "lunch": "afternoon",
    "dinner": "evening",
}


class SessionDistrict(BaseModel):
    """The district the traveler wants for one session. `day: null` applies to every day.

    A row of day N replaces the every-day row of that session; `district: null` there
    hands the session back to the planner.
    """

    day: int | None = Field(default=None, ge=1, le=14)
    session: Session
    district: str | None = Field(default=None, max_length=40)


MAX_SLOTS_PER_SESSION = 2


class TripConceptRequest(BaseModel):
    """Thông tin form gửi lên để AI đề xuất concept chuyến đi."""

    language: OutputLanguage = "vi"
    start_location: str = Field(min_length=1)
    start_lat: float | None = Field(default=None, ge=8.0, le=12.0, allow_inf_nan=False)
    start_lng: float | None = Field(default=None, ge=104.0, le=108.0, allow_inf_nan=False)
    budget: int = Field(gt=0)
    days: int = Field(ge=1, le=14)
    # T-199: catalog có 7 quận (thêm Bình Thạnh, Thủ Đức), cho chọn tối đa cả 7.
    districts: list[Annotated[str, Field(max_length=40)]] = Field(min_length=1, max_length=7)
    meals: list[MealPreference] = Field(default_factory=list, max_length=3)
    places_per_day: int = Field(ge=3, le=6)
    companion: Literal["solo", "couple", "friends", "family"]
    member_count: int = Field(ge=1)
    transport_mode: TransportMode
    preferences: list[str] = Field(min_length=1)
    interests: list[InterestKey] = Field(default_factory=list, max_length=5)
    vibe_energy: int | None = Field(default=None, ge=0, le=100)
    vibe_spend: int | None = Field(default=None, ge=0, le=100)
    pace: Literal["relaxed", "moderate", "packed"]
    special_notes: str = Field(default="", max_length=500)
    # Giới hạn để chuỗi người dùng nhập không phình prompt Gemini (chống prompt injection dài).
    dietary: list[Annotated[str, Field(max_length=40)]] = Field(default_factory=list, max_length=5)
    avoid_districts: list[Annotated[str, Field(max_length=40)]] = Field(
        default_factory=list, max_length=3
    )
    travel_date: date | None = None
    day_start: str | None = None
    day_end: str | None = None
    day_schedules: list[DayScheduleWindow] = Field(default_factory=list, max_length=14)
    has_children: bool = False
    has_elderly: bool = False
    mobility: Literal["normal", "limited"] = "normal"
    prefer_indoor: bool = False
    must_visit_ids: list[Annotated[str, Field(max_length=64)]] = Field(
        default_factory=list, max_length=5
    )
    # T-206: when present, these slots decide each day's activities; places_per_day,
    # pace and interests stay only for old clients and the concept wording.
    activity_slots: list[ActivitySlot] = Field(default_factory=list, max_length=60)
    # Only used together with activity_slots: 3 sessions x (every day + 14 days).
    session_districts: list[SessionDistrict] = Field(default_factory=list, max_length=45)

    @field_validator("travel_date")
    @classmethod
    def _validate_travel_date(cls, value: date | None) -> date | None:
        if value is None:
            return None
        today_vn = datetime.now(_VN_TZ).date()
        min_date = today_vn - timedelta(days=1)
        max_date = today_vn + timedelta(days=365)
        if value < min_date or value > max_date:
            raise ValueError(
                "travel_date must be within 1 day before today and 365 days ahead "
                "(Asia/Ho_Chi_Minh)."
            )
        return value

    @field_validator("day_start", "day_end")
    @classmethod
    def _validate_day_time(cls, value: str | None) -> str | None:
        if value is None:
            return None
        _parse_hhmm_minutes(value)
        return value

    @model_validator(mode="after")
    def _validate_day_window(self) -> "TripConceptRequest":
        if (self.start_lat is None) != (self.start_lng is None):
            raise ValueError("start_lat and start_lng must be provided together.")
        if self.day_start is not None and self.day_end is not None:
            start_min = _parse_hhmm_minutes(self.day_start)
            end_min = _parse_hhmm_minutes(self.day_end)
            if end_min - start_min < _MIN_DAY_WINDOW_MINUTES:
                raise ValueError("day_end must be at least 4 hours after day_start.")
        elif self.day_start is not None:
            start_min = _parse_hhmm_minutes(self.day_start)
            if 24 * 60 - start_min < _MIN_DAY_WINDOW_MINUTES:
                raise ValueError("day_start leaves less than 4 hours before midnight.")
        elif self.day_end is not None:
            end_min = _parse_hhmm_minutes(self.day_end)
            if end_min - _DEFAULT_DAY_START_MINUTES < _MIN_DAY_WINDOW_MINUTES:
                raise ValueError(
                    "day_end must be at least 4 hours after default start time (08:30)."
                )
        seen_days: set[int] = set()
        for entry in self.day_schedules:
            if entry.day_number > self.days:
                raise ValueError("day_schedules day_number cannot exceed trip days.")
            if entry.day_number in seen_days:
                raise ValueError("Duplicate day_number in day_schedules.")
            seen_days.add(entry.day_number)
        if len({pref.meal for pref in self.meals}) != len(self.meals):
            raise ValueError("Mỗi loại bữa ăn chỉ được chọn một lần.")
        for pref in self.meals:
            if (
                pref.want
                and pref.area == "district"
                and (pref.district not in self.districts or pref.district in self.avoid_districts)
            ):
                raise ValueError("Quận của bữa ăn phải thuộc các quận đi và không bị tránh.")
        per_session: dict[tuple[int | None, str], int] = {}
        for slot in self.activity_slots:
            if slot.day is not None and slot.day > self.days:
                raise ValueError("activity_slots day cannot exceed trip days.")
            key = (slot.day, slot.session)
            per_session[key] = per_session.get(key, 0) + 1
            if per_session[key] > MAX_SLOTS_PER_SESSION:
                raise ValueError(
                    f"Mỗi buổi tối đa {MAX_SLOTS_PER_SESSION} hoạt động trong activity_slots."
                )
        seen_sessions: set[tuple[int | None, str]] = set()
        for row in self.session_districts:
            if row.day is not None and row.day > self.days:
                raise ValueError("session_districts day cannot exceed trip days.")
            if (row.day, row.session) in seen_sessions:
                raise ValueError("Mỗi buổi chỉ được chọn một quận.")
            seen_sessions.add((row.day, row.session))
            if row.district is not None and (
                row.district not in self.districts or row.district in self.avoid_districts
            ):
                raise ValueError("Quận của buổi phải thuộc các quận đi và không bị tránh.")
        for day in range(1, self.days + 1):
            if self.activity_slots:
                break  # the slots set the stop count; places_per_day no longer applies
            if len(self.wanted_meals(day)) >= self.places_per_day:
                raise ValueError(
                    f"Ngày {day} cần thêm điểm dừng hoặc bớt bữa ăn để còn ít nhất một điểm chơi."
                )
        return self

    def day_bounds(self, day: int) -> tuple[int, int]:
        schedule = next((s for s in self.day_schedules if s.day_number == day), self)
        start = _parse_hhmm_minutes(schedule.day_start or "08:30")
        end = (
            _parse_hhmm_minutes(schedule.day_end)
            if schedule.day_end
            else max(_DEFAULT_DAY_END_MINUTES, min(1439, start + _MIN_DAY_WINDOW_MINUTES))
        )
        return start, end

    def slots_for_day(self, day: int) -> list[ActivitySlot]:
        """Day N rows replace the template completely; otherwise the template applies."""
        own = [s for s in self.activity_slots if s.day == day]
        return own or [s for s in self.activity_slots if s.day is None]

    def session_district(self, day: int, session: str) -> str | None:
        """The district chosen for this session of day N, or None when the planner decides."""
        if not self.activity_slots:
            return None
        rows = {row.day: row.district for row in self.session_districts if row.session == session}
        return rows.get(day, rows.get(None))

    def has_session_districts(self) -> bool:
        return any(
            self.session_district(day, session)
            for day in range(1, self.days + 1)
            for session in MEAL_SESSIONS.values()
        )

    def _meal_in_session(self, pref: MealPreference, day: int) -> MealPreference:
        """A meal "near the route" stays in the session's district; its own district wins."""
        district = self.session_district(day, MEAL_SESSIONS[pref.meal])
        if district is None or pref.area == "district":
            return pref
        return pref.model_copy(update={"area": "district", "district": district})

    def wanted_meals(self, day: int) -> list[MealPreference]:
        start, end = self.day_bounds(day)
        preferences = self.meals or [MealPreference(meal=m, want=True) for m in MEAL_WINDOWS]
        return sorted(
            (
                self._meal_in_session(p, day)
                for p in preferences
                if p.want
                and min(end, MEAL_WINDOWS[p.meal][1]) - max(start, MEAL_WINDOWS[p.meal][0]) >= 45
            ),
            key=lambda p: MEAL_WINDOWS[p.meal][0],
        )


class ConceptResponse(BaseModel):
    """Concept AI trả về trước khi tạo lịch trình chi tiết."""

    source: Literal["gemini", "fallback"] = "gemini"
    summary: str
    highlights: list[str]
    recommended_districts: list[str]
    route_overview: str
    confirmation_question: str


class PlaceResponse(BaseModel):
    """Thông tin địa điểm mà giao diện lịch trình cần hiển thị."""

    place_id: str
    place_name: str
    category: str
    # Ranking uses the original catalog category and tags, including JSON-encoded seed tags.
    # Keep these internal inputs out of the itinerary and Gemini response schemas.
    catalog_category: SkipJsonSchema[str | None] = Field(default=None, exclude=True)
    tags: SkipJsonSchema[list[str] | Json[list[str]]] = Field(default_factory=list, exclude=True)
    # Taxonomy fields (T-167) for grouping and ranking. Like the two fields above they stay
    # out of API output, the AI response schema and the Smart Swap prompt, which dumps places.
    type_code: SkipJsonSchema[str | None] = Field(default=None, exclude=True)
    cuisine_code: SkipJsonSchema[str | None] = Field(default=None, exclude=True)
    brand: SkipJsonSchema[str | None] = Field(default=None, exclude=True)
    duration_min: SkipJsonSchema[int | None] = Field(default=None, exclude=True)
    group_key: SkipJsonSchema[str | None] = Field(default=None, exclude=True)
    # Catalog rows (hcmc_data.PLACES) keep these as JSON strings for the DB, like tags.
    meal_roles: SkipJsonSchema[list[str] | Json[list[str]] | None] = Field(
        default=None, exclude=True
    )
    best_times: SkipJsonSchema[list[str] | Json[list[str]] | None] = Field(
        default=None, exclude=True
    )
    description: str
    address: str
    district: str
    latitude: float
    longitude: float
    estimated_cost: int
    photo_url: str
    editorial_score: float
    is_indoor: bool
    opening_hours: list[str]
    suggested_duration: int

    @model_validator(mode="before")
    @classmethod
    def _include_catalog_fields(cls, data: Any) -> Any:
        if isinstance(data, dict) and isinstance(place_id := data.get("place_id"), str):
            if fields := catalog_fields_for(place_id):
                return {**fields, **data}
        return data


class TransitInfoResponse(BaseModel):
    """Thông tin chặng di chuyển do backend bổ sung cho mỗi điểm."""

    duration_min: int
    distance_km: float
    mode: TransportMode
    estimated_fare_vnd: int
    cars_needed: int = Field(default=1, ge=1)
    start_time: str
    end_time: str


class ItineraryItemResponse(PlaceResponse):
    """Một địa điểm đã được xếp vào ngày và khung giờ cụ thể."""

    # A budget repair may replace this place after its slot received a provider note.
    _note_place_id: str | None = PrivateAttr(default=None)
    day_number: int
    order_index: int
    time_slot: str
    start_time: str
    end_time: str
    meal: Meal | None = None
    # Legacy stops infer meals from time. A culinary activity retains its explicit role.
    activity_kind: Literal["food"] | None = Field(default=None, exclude_if=lambda v: v is None)
    is_lunch: bool = False
    transit_info: TransitInfoResponse | None = None
    visited: bool = False


class TripGenerationRequest(TripConceptRequest):
    """Yêu cầu tạo lịch trình sau khi người dùng duyệt concept."""

    approved_concept: ConceptResponse


class ItineraryPlanItem(BaseModel):
    """Khung giờ của một địa điểm do Gemini trả về (chỉ gồm place_id và lịch)."""

    place_id: str
    day_number: int
    order_index: int
    start_time: str
    end_time: str
    is_lunch: bool = False


class ItineraryPlanResponse(BaseModel):
    """Schema gọn gửi Gemini khi tạo lịch trình, trước khi ghép lại từ catalog."""

    itinerary_items: list[ItineraryPlanItem]


class SlotPlanItem(BaseModel):
    """AI pick for one slot (T-206): the slot id, one candidate code and a short note."""

    slot: str
    place_id: str
    note: str = ""


class SlotPlanResponse(BaseModel):
    """Lean AI schema for the slot branch; times always come from the backend."""

    items: list[SlotPlanItem]


class TripGenerationResponse(BaseModel):
    """Danh sách các điểm theo ngày, sẵn sàng cho giao diện lịch trình."""

    itinerary_items: list[ItineraryItemResponse]
    total_estimated: int | None = Field(
        default=None, description="Tổng chi phí ước tính của nhóm (VND)."
    )
    district_warning: str | None = None
    meal_warning: str | None = None
    budget_warning: str | None = Field(
        default=None, description="Cảnh báo khi lịch trình vượt ngân sách nhóm."
    )
    source: Literal["gemini", "fallback"] = "gemini"


class SmartSwapRequest(BaseModel):
    """Thông tin điểm hiện tại và lý do người dùng muốn đổi điểm."""

    language: OutputLanguage = "vi"
    current_item: ItineraryItemResponse
    reason: str | None = Field(default=None, max_length=300)
    trip_id: str | None = Field(default=None, max_length=64)
    # T-212 "Thêm lựa chọn": options already shown and the trip's other stops.
    exclude_place_ids: list[Annotated[str, Field(max_length=64)]] = Field(
        default_factory=list, max_length=300
    )


class SmartSwapOption(PlaceResponse):
    """Một địa điểm thay thế kèm lý do phù hợp."""

    description_i18n: Annotated[dict[str, str] | None, WithJsonSchema(None, mode="validation")] = (
        Field(None, exclude_if=lambda v: v is None)
    )
    replacement_reason: str


class SmartSwapResponse(BaseModel):
    """Một đến ba lựa chọn thay thế; chỉ còn 1 khi danh mục hết điểm cùng loại."""

    alternatives: list[SmartSwapOption] = Field(min_length=1, max_length=3)
    source: Literal["gemini", "fallback"] = "gemini"


class SwapPick(BaseModel):
    """One AI pick: a candidate code of that stop and a short reason."""

    id: str
    why: str = ""


class SwapStopPicks(BaseModel):
    stop: str
    options: list[SwapPick] = Field(default_factory=list)


class SwapPicksResponse(BaseModel):
    """Lean AI schema for Smart Swap (T-212): codes only, the backend adds place data."""

    stops: list[SwapStopPicks] = Field(default_factory=list)


class SwapPrefetchRequest(BaseModel):
    """Find 2–3 alternatives for every stop of a saved trip in one AI call (T-212)."""

    trip_id: str = Field(min_length=1, max_length=64)
    language: OutputLanguage = "vi"


class SwapPrefetchItem(BaseModel):
    day_number: int
    order_index: int
    place_id: str
    alternatives: list[SmartSwapOption] = Field(default_factory=list, max_length=3)
    source: Literal["gemini", "fallback"] = "fallback"


class SwapPrefetchResponse(BaseModel):
    trip_id: str
    items: list[SwapPrefetchItem]
    # True when this request called the AI; False when every stop came from the cache
    # or the catalog (cooldown, AI unavailable).
    ai_called: bool = False

"""Local meal windows and catalog-grounded scheduling shared by both generators."""

from __future__ import annotations

import re
import unicodedata
from collections import Counter
from collections.abc import Collection, Iterator, Mapping, Sequence
from dataclasses import dataclass, replace
from functools import lru_cache

from app.db.hcmc_data import PLACES
from app.db.taxonomy import expand_cuisine, load_taxonomy
from app.schemas.ai import (
    MEAL_SESSIONS,
    MEAL_WINDOWS,
    ItineraryItemResponse,
    Meal,
    MealPreference,
    PlaceResponse,
    TripConceptRequest,
    TripGenerationResponse,
)
from app.services.activity_kinds import KIND_TYPE_CODES, SESSIONS, kind_of, session_ok
from app.services.interests import interest_score
from app.utils.transit_calculator import haversine_km

_OPENING_RANGE_RE = re.compile(
    r"(\d{1,2}):(\d{2})(?::\d{2})?\s*[-–—]\s*(\d{1,2}):(\d{2})(?::\d{2})?"
)

# Only culinary evidence belongs here. Price, neighborhood and type of venue
# (bistro, family restaurant, fine dining, fast food) do not identify a cuisine.
CUISINE_TAGS = {
    "vietnamese": ("vietnamese", "pho restaurant"),
    "chinese": ("ẩm thực người hoa", "cantonese", "taiwanese", "chinese", "hakka", "hong kong"),
    "asian": ("korean", "japanese", "thai", "asian", "sukiyaki", "sushi", "ramen"),
    "western": ("american", "italian", "french", "tapas", "pizza", "steak", "burger"),
    "vegetarian": ("vegan", "vegetarian"),
    "seafood_hotpot": ("seafood", "hot pot", "hotpot"),
}
DISH_NAMES = {
    "vietnamese": (
        "phở",
        "bún",
        "cơm",
        "hủ tiếu",
        "bánh mì",
        "bánh xèo",
        "bánh cuốn",
        "bánh canh",
        "gỏi cuốn",
        "bò kho",
        "ốc",
        "xôi",
        "chè",
        "cháo",
        "nem nướng",
    ),
    "chinese": (
        "dimsum",
        "dim sum",
        "sủi cảo",
        "mì vằn thắn",
        "há cảo",
        "vịt quay",
        "vịt tiềm",
        "hồng kông",
        "hongkong",
        "đài loan",
    ),
    "asian": ("sushi", "ramen", "kimchi", "tokbokki", "tteokbokki", "pad thai", "thái lan"),
    "western": ("pizza", "pasta", "steak", "burger"),
    "vegetarian": ("chay", "vegetarian", "vegan"),
    "seafood_hotpot": ("hải sản", "lẩu", "hotpot", "hot pot"),
}
# PlaceResponse exposes the localized display name. Retain the reviewed alias
# for catalog rows whose original name carries additional culinary information.
_CATALOG_ALIASES = {p["name_vi"]: p["name"] for p in PLACES if p["name_vi"] != p["name"]}


def _words(value: str) -> str:
    folded = unicodedata.normalize("NFD", value.casefold().replace("đ", "d"))
    letters = "".join(ch for ch in folded if not unicodedata.combining(ch))
    return " " + " ".join(re.findall(r"\w+", letters)) + " "


@lru_cache(maxsize=2048)
def _cuisines(name: str, tags: tuple[str, ...]) -> frozenset[str]:
    # Double spaces separate fields so a phrase cannot span two different tags.
    tag_words = {_words(tag) for tag in tags}
    labels = " ".join(tag_words)
    # An explicitly written “phố” (street) is distinguishable from the dish phở.
    names = " ".join(
        _words(re.sub(r"\bphố\b", " ", unicodedata.normalize("NFC", n.casefold())))
        for n in (name, _CATALOG_ALIASES.get(name, ""))
    )
    signals = {
        cuisine
        for cuisine in CUISINE_TAGS
        if any(word in labels for word in _TAG_WORDS[cuisine])
        or any(word in names or word in tag_words for word in _DISH_WORDS[cuisine])
    }
    if " fast food restaurant " in labels:
        signals.discard("vietnamese")
    return frozenset(signals)


_TAG_WORDS = {c: tuple(map(_words, words)) for c, words in CUISINE_TAGS.items()}
_DISH_WORDS = {c: tuple(map(_words, words)) for c, words in DISH_NAMES.items()}

# Dessert and drink shops are snacks. They never stand in for breakfast, lunch or dinner.
DESSERT_TAGS = (
    "ice cream",
    "dessert",
    "bakery",
    "cake shop",
    "pastry",
    "bubble tea",
    "juice shop",
    "frozen yogurt",
)
DESSERT_NAMES = (
    "chè",
    "kem",
    "trà sữa",
    "tào phớ",
    "tàu hũ",
    "tàu hủ",
    "bánh ngọt",
    "sinh tố",
    "sữa chua",
    "bingsu",
    "gelato",
    "ice cream",
    "dessert",
    "bakery",
    "milk tea",
)
# Han script has no spaces between words, so these match as substrings.
DESSERT_HAN = ("甜品", "糖水")
_DESSERT_TAG_WORDS = tuple(map(_words, DESSERT_TAGS))
_DESSERT_NAME_WORDS = tuple(map(_words, DESSERT_NAMES))


@lru_cache(maxsize=2048)
def _dessert(name: str, tags: tuple[str, ...]) -> bool:
    names = (name, _CATALOG_ALIASES.get(name, ""))
    if any(mark in text for text in (*names, *tags) for mark in DESSERT_HAN):
        return True
    labels = " ".join(_words(tag) for tag in tags)
    folded = " ".join(_words(n) for n in names)
    return any(w in labels for w in _DESSERT_TAG_WORDS) or any(
        w in folded for w in _DESSERT_NAME_WORDS
    )


def is_dessert(place: PlaceResponse) -> bool:
    """Ice cream, chè, milk tea and bakeries may be a snack, never a main meal."""
    if getattr(place, "type_code", None):
        return place.type_code == "dessert"
    return _dessert(place.place_name, tuple(place.tags))


def place_brand(place: PlaceResponse) -> str | None:
    """Normalized chain name; one trip holds at most one branch of a chain (T-174)."""
    brand = getattr(place, "brand", None)
    return brand.strip().casefold() if isinstance(brand, str) and brand.strip() else None


def coverage_targets(request: TripConceptRequest) -> list[str]:
    avoid = {d.strip().casefold() for d in getattr(request, "avoid_districts", None) or []}
    return list(dict.fromkeys(d for d in request.districts if d.strip().casefold() not in avoid))


def uncovered_districts(
    request: TripConceptRequest, items: Sequence[ItineraryItemResponse]
) -> list[str]:
    """Selected districts left out when the trip reaches fewer than min(K, 2·D) of them."""
    if request.has_session_districts():
        return []  # the traveler decided where each session goes
    targets = coverage_targets(request)
    visited = {item.district.strip().casefold() for item in items}
    missing = [d for d in targets if d.strip().casefold() not in visited]
    if len(targets) - len(missing) >= min(len(targets), 2 * request.days):
        return []
    return missing


def opening_intervals(opening_hours: Sequence[str]) -> list[tuple[int, int]]:
    return [
        span for entry in opening_hours if isinstance(entry, str) for span in _opening_ranges(entry)
    ]


@lru_cache(maxsize=2048)
def _opening_ranges(entry: str) -> tuple[tuple[int, int], ...]:
    intervals: list[tuple[int, int]] = []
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
    return tuple(intervals)


# Labelled places (T-171) match the form value through taxonomy codes, not regex.
# PlaceResponse has no dish list yet, so dishes come from the catalog by display name.
_FORM_TARGETS = {
    form: (
        frozenset(code for c in target.get("cuisines") or [] for code in expand_cuisine(c)),
        frozenset(target.get("dishes") or []),
    )
    for form, target in load_taxonomy()["form_cuisine_map"].items()
}
_DISH_CUISINE = {d["code"]: d["cuisine_code"] for d in load_taxonomy()["dishes"]}
_CATALOG_DISHES = {
    p["name_vi"] or p["name"]: tuple(p.get("dishes") or ()) for p in PLACES if p.get("dishes")
}


def matches_cuisine(place: PlaceResponse, cuisine: str) -> bool:
    if cuisine == "any":
        return True
    if not getattr(place, "type_code", None):  # not labelled yet: keep the regex guess
        return cuisine in _cuisines(place.place_name, tuple(place.tags))
    cuisines, dishes = _FORM_TARGETS.get(cuisine, (frozenset(), frozenset()))
    if place.cuisine_code in cuisines:
        return True
    return any(
        dish in dishes or _DISH_CUISINE.get(dish) in cuisines
        for dish in _CATALOG_DISHES.get(place.place_name, ())
    )


# Only affirmative catalog labels qualify a venue for a dietary request. `no_spicy` is a
# choice of dish, and `no_seafood` only rules out seafood venues, so neither needs a label.
_DIET_LABELS = {
    "vegetarian": {"vegetarian", "vegan", "chay"},
    "chay": {"vegetarian", "vegan", "chay"},
    "vegan": {"vegan", "thuần chay"},
    "halal": {"halal"},
    "nut_allergy": {"nut free", "không hạt"},
}


def food_diet_ok(place: PlaceResponse, dietary: Sequence[str]) -> bool:
    if not dietary:
        return True
    evidence = [
        _words(label.replace("-", " "))
        for label in (place.cuisine_code or "", place.place_name, *place.tags)
    ]
    for diet in dietary:
        if diet == "no_spicy":
            continue
        if diet == "no_seafood":
            if place.cuisine_code == "seafood" or any("hai san" in field for field in evidence):
                return False
            continue
        labels = _DIET_LABELS.get(diet.strip().casefold(), {diet.strip()})
        if not any(_words(label) in field for label in labels if label for field in evidence):
            return False
    return True


def meal_at(category: str | None, start: str | None) -> Meal | None:
    if category == "food" and isinstance(start, str) and len(start) == 5:
        for meal, (low, high) in MEAL_WINDOWS.items():
            if hhmm(low) <= start <= hhmm(high):
                return meal
    return None


def hhmm(value: int) -> str:
    return f"{value // 60:02}:{value % 60:02}"


# Route trials per cover-mode search before falling back to the plain grouping.
_COVER_ATTEMPTS = 400
# Matching runs that may try to satisfy the rhythm rules before they are relaxed.
_STRICT_SOLVES = 24


class NoSchedule(ValueError):
    """No distinct set of eligible venues covers the slots in this pool."""


@dataclass(frozen=True)
class Slot:
    day: int
    start: int
    end: int
    meal: MealPreference | None = None
    # T-206 activity slots: the session and the requested kind of a non-meal slot.
    session: str | None = None
    kind: str | None = None


def place_kind(place: PlaceResponse) -> str | None:
    """Activity kind (T-206); unlabelled dessert shops still count as dessert."""
    kind = kind_of(place)
    if kind is None and not getattr(place, "type_code", None) and place.category == "food":
        return "dessert" if is_dessert(place) else None
    return kind


def type_key(place: PlaceResponse) -> str:
    """The type compared by the rhythm rules: type_code, else dessert, else category."""
    if getattr(place, "type_code", None):
        return place.type_code
    if place.category == "food" and is_dessert(place):
        return "dessert"
    return place.category


@dataclass(frozen=True)
class Stop:
    """One stop of a day for the rhythm rules, in chronological order."""

    place: PlaceResponse
    meal: bool
    session: str
    kind: str | None = None  # requested slot kind; None in the legacy branch


def _replaceable(stop: Stop, key: str) -> bool:
    """A stop the traveler asked for by kind keeps a type that only that kind offers."""
    if stop.kind is None or stop.kind == "any":
        return True
    return KIND_TYPE_CODES.get(stop.kind, frozenset()) != {key}


def rhythm_conflicts(stops: Sequence[Stop]) -> list[int]:
    """Stops that break the day rhythm (T-206) and could take another place.

    At most one cafe per session; never two consecutive non-meal stops of the same
    type; no dessert right after a main meal unless the traveler asked for dessert.
    """
    found: set[int] = set()
    for session in SESSIONS:
        cafes = [
            i
            for i, s in enumerate(stops)
            if not s.meal and s.session == session and type_key(s.place) == "cafe"
        ]
        if len(cafes) > 1:
            found.update(i for i in cafes if _replaceable(stops[i], "cafe"))
    for i in range(1, len(stops)):
        before, after = stops[i - 1], stops[i]
        if before.meal or after.meal:
            if before.meal and not after.meal and type_key(after.place) == "dessert":
                if after.kind != "dessert":
                    found.add(i)
            continue
        key = type_key(after.place)
        if key == type_key(before.place):
            found.update(j for j in (i - 1, i) if _replaceable(stops[j], key))
    return sorted(found)


def meal_sessions(day_stops: Sequence[tuple[int, str | None]]) -> list[str]:
    """Session of each (start minute, meal) stop: before lunch, until dinner, after dinner."""
    starts = {meal: start for start, meal in day_stops if meal}
    noon = starts.get("lunch", _NOON)
    evening = starts.get("dinner", _EVENING)
    return [
        "morning" if start < noon else "afternoon" if start < evening else "evening"
        for start, _ in day_stops
    ]


# T-206: session borders when lunch or dinner is not wanted, the ideal meal times,
# and the shortest activity slot (plus a 10-minute transfer between stops).
_NOON, _EVENING = 720, 1080
_MEAL_IDEAL = {"breakfast": 450, "lunch": 720, "dinner": 1110}
_SLOT_MIN, _SLOT_GAP = 30, 10
SESSION_LABELS = {"morning": "sáng", "afternoon": "chiều", "evening": "tối"}
KIND_LABELS = {
    "any": "tự chọn",
    "food": "ẩm thực",
    "sightseeing": "tham quan",
    "cafe": "cà phê",
    "dessert": "ăn vặt, tráng miệng",
    "cinema": "xem phim",
    "shopping": "mua sắm",
    "park": "công viên",
    "fun": "vui chơi",
    "night": "về đêm",
}


def activity_day_slots(request: TripConceptRequest, day: int) -> tuple[list[Slot], list[str]]:
    """One day of the slot plan: meals at their usual times, activities in their session.

    Morning runs from the day start (after breakfast) to lunch, afternoon from lunch to
    dinner, evening from dinner to the day end. Slots that do not fit are skipped and
    described for the [SLOT_SKIPPED] warning.
    """
    start, end = request.day_bounds(day)
    meals: dict[str, Slot] = {}
    for pref in request.wanted_meals(day):
        low, high = max(start, MEAL_WINDOWS[pref.meal][0]), min(end, MEAL_WINDOWS[pref.meal][1])
        ideal = _MEAL_IDEAL[pref.meal]
        band = (max(low, ideal - 30), min(high, ideal + 60))
        if band[1] - band[0] < 45:
            band = (low, high)
        meals[pref.meal] = Slot(day, *band, pref)
    breakfast, lunch, dinner = (meals.get(m) for m in ("breakfast", "lunch", "dinner"))
    ranges = {
        "morning": (
            breakfast.end + _SLOT_GAP if breakfast else start,
            lunch.start - _SLOT_GAP if lunch else _NOON,
        ),
        "afternoon": (
            lunch.end + _SLOT_GAP if lunch else _NOON + _SLOT_GAP,
            dinner.start - _SLOT_GAP if dinner else _EVENING,
        ),
        "evening": (dinner.end + _SLOT_GAP if dinner else _EVENING + _SLOT_GAP, end),
    }
    rows = request.slots_for_day(day)
    slots = list(meals.values())
    skipped = []
    for session in SESSIONS:
        kinds = [row.kind for row in rows if row.session == session]
        low, high = max(start, ranges[session][0]), min(end, ranges[session][1])
        fit = min(len(kinds), max(0, (high - low + _SLOT_GAP) // (_SLOT_MIN + _SLOT_GAP)))
        skipped.extend(
            f"Ngày {day}, buổi {SESSION_LABELS[session]}: bỏ hoạt động "
            f"{KIND_LABELS[kind]} vì ngoài khung giờ của ngày."
            for kind in kinds[fit:]
        )
        if fit:
            width = (high - low + _SLOT_GAP) / fit
            slots.extend(
                Slot(
                    day,
                    low + int(n * width),
                    low + int((n + 1) * width) - _SLOT_GAP,
                    session=session,
                    kind=kind,
                )
                for n, kind in enumerate(kinds[:fit])
            )
    if not slots:
        session = meal_sessions([(start, None)])[0]
        slots.append(Slot(day, start, end, session=session, kind="any"))
    slots.sort(key=lambda s: s.start)
    # Up to two activities per session. Swap them only if that removes a meal neighbour.
    for i, slot in enumerate(slots[:-1]):
        following = slots[i + 1]
        if slot.session is None or slot.session != following.session:
            continue
        before_meal = i > 0 and slots[i - 1].meal is not None
        after_meal = i + 2 < len(slots) and slots[i + 2].meal is not None
        if before_meal == after_meal or slot.kind == following.kind:
            continue
        if (before_meal and slot.kind == "food") or (after_meal and following.kind == "food"):
            slots[i] = replace(slot, kind=following.kind)
            slots[i + 1] = replace(following, kind=slot.kind)
    return slots, skipped


def planned_stop_count(request: TripConceptRequest) -> int:
    """Stops the trip will hold: places_per_day per day, or the slots of each day."""
    return sum(len(day_slots(request, d)) for d in range(1, request.days + 1))


def day_slots(request: TripConceptRequest, day: int) -> list[Slot]:
    if request.activity_slots:
        return activity_day_slots(request, day)[0]
    start, end = request.day_bounds(day)
    meals = [
        Slot(day, max(start, MEAL_WINDOWS[p.meal][0]), min(end, MEAL_WINDOWS[p.meal][1]), p)
        for p in request.wanted_meals(day)
    ]
    visit_count = request.places_per_day - len(meals)
    # Leave meals flexible for restaurants that open late. Compress their bands
    # only on short days where visits would otherwise have no room.
    if end - start - sum(s.end - s.start for s in meals) < 45 * visit_count + 10 * len(meals):
        meals = [
            Slot(day, (s.start + s.end - 45) // 2, (s.start + s.end - 45) // 2 + 45, s.meal)
            for s in meals
        ]
    edges = [start, *(s.end + 10 for s in meals)]
    ends = [*(s.start - 10 for s in meals), end]
    visits = [0] * len(edges)
    for n in range(visit_count):
        if n == 0 and ends[0] - start >= 60:
            index = 0
        else:
            index = max(
                range(len(edges)), key=lambda i: (ends[i] - edges[i] + 10) / (visits[i] + 1)
            )
        visits[index] += 1
    slots = []
    for i, count in enumerate(visits):
        if count:
            width = (ends[i] - edges[i] + 10) / count
            for n in range(count):
                slots.append(
                    Slot(day, edges[i] + int(n * width), edges[i] + int((n + 1) * width) - 10)
                )
        if i < len(meals):
            slots.append(meals[i])
    return slots


def _visit_windows(slots: list[Slot], request: TripConceptRequest) -> list[list[Slot]]:
    """A day's sole activity can move between meals without displacing another visit."""
    windows = [[s] for s in slots]
    for day in range(1, request.days + 1):
        visits = [i for i, s in enumerate(slots) if s.day == day and not s.meal]
        if len(visits) != 1:
            continue
        visit = visits[0]
        start, end = request.day_bounds(day)
        meals = [s for s in slots if s.day == day and s.meal]
        for low, high in zip(
            [start, *(s.end + 10 for s in meals)],
            [*(s.start - 10 for s in meals), end],
            strict=True,
        ):
            if high - low >= 30 and low != slots[visit].start:
                windows[visit].append(Slot(day, low, high))
    return windows


def _visit_time(slot, place, intervals, wanted):
    # Try each opening interval; unknown hours remain eligible as in the catalog policy.
    for opens, closes in intervals or [(0, 1440)]:
        arrival, end = max(opens, slot.start), min(closes, slot.end)
        if slot.meal:
            ideal = {"breakfast": 450, "lunch": 720, "dinner": 1110}[slot.meal.meal]
            arrival = max(arrival, min(ideal, end - 45))
        else:
            if place.category == "cafe":
                windows = [MEAL_WINDOWS[m] for m in wanted]
            elif place.category == "food" and slot.kind != "food":
                windows = MEAL_WINDOWS.values()
            else:
                windows = ()
            for low, high in windows:
                if arrival <= high and arrival + 30 > low:
                    arrival = high + 1
                elif arrival < low:
                    end = min(end, low)
        if end - arrival >= min(30, slot.end - slot.start) and end > arrival:
            return arrival, min(arrival + max(30, min(90, place.suggested_duration)), end)
    return None


def _district_routes(
    home: str, districts: list[str], anchors: set[str], boundaries: list[int]
) -> Iterator[tuple[str, str, int]]:
    """Try the day's base first. A fixed meal can require a prefix or suffix away."""
    yield home, home, 0
    away_meals = anchors - {home}
    for other in districts:
        if other in away_meals:
            for cut in reversed(boundaries):
                yield home, other, cut
            for cut in boundaries:
                yield other, home, cut
    for district in districts:
        if district != home:
            yield district, district, 0
    for first in districts:
        for last in districts:
            if first == last or (home in (first, last) and away_meals.intersection((first, last))):
                continue
            for cut in reversed(boundaries):
                yield first, last, cut


def schedule(
    request: TripConceptRequest,
    places: Sequence[PlaceResponse],
    *,
    proposal: Sequence[ItineraryItemResponse] = (),
    exposure: Mapping[str, float] | None = None,
    rhythm: bool = True,
) -> TripGenerationResponse:
    """Match scarce slots first and reassign earlier venues if a later slot needs one.

    `exposure` (place_id -> how often this traveler already saw it) breaks ties toward
    new places. A chain brand holds one slot at most, except for must-visit places.
    `rhythm` first tries to keep the day rhythm rules (T-206), then relaxes them.
    """
    if request.activity_slots:
        return schedule_slots(request, places, exposure=exposure)
    exposure = exposure or {}
    slots = [s for d in range(1, request.days + 1) for s in day_slots(request, d)]
    wanted = {d: [p.meal for p in request.wanted_meals(d)] for d in range(1, request.days + 1)}
    by_id = {p.place_id: p for p in places}
    pinned = set(request.must_visit_ids).intersection(by_id)
    brands = {pid: place_brand(place) for pid, place in by_id.items()}
    pinned_brands = {brands[pid] for pid in pinned} - {None}
    # Branches of one brand share an owner, except for explicitly pinned branches.
    tokens = {
        pid: ("brand", brand) if brand and pid not in pinned else pid
        for pid, brand in brands.items()
    }

    proposed = {(p.day_number, p.order_index): p.place_id for p in proposal}
    supplied = {p.place_id: p.day_number for p in proposal}
    intervals = {p.place_id: opening_intervals(p.opening_hours) for p in places}
    counts = Counter(p.category for p in places)
    meal_count = sum(s.meal is not None for s in slots)
    activities = len(places) - counts["food"] - counts["cafe"]
    maximum = (
        activities
        + min(counts["food"], meal_count + request.days)
        + min(counts["cafe"], 2 * request.days)
    )
    if activities < request.days or counts["food"] < meal_count or maximum < len(slots):
        raise NoSchedule("Thiếu quán ăn hoặc điểm chơi.")
    candidates = []
    times = []
    windows = _visit_windows(slots, request)
    # Identical service windows on later days have identical feasible visit times.
    by_window = {}
    for slot, options in zip(slots, windows, strict=True):
        pref = slot.meal
        key = (
            tuple((w.start, w.end, w.kind) for w in options),
            (pref.meal, pref.area, pref.district) if pref else None,
            tuple(wanted[slot.day]),
        )
        if key not in by_window:
            eligible = {}
            for p in places:
                if pinned_brands and p.place_id not in pinned and place_brand(p) in pinned_brands:
                    continue
                if pref and (
                    p.category != "food"
                    or is_dessert(p)
                    or (pref.area == "district" and p.district != pref.district)
                ):
                    continue
                for window in options:
                    time = _visit_time(window, p, intervals[p.place_id], wanted[slot.day])
                    if time:
                        eligible[p.place_id] = time
                        break
            by_window[key] = eligible
        eligible = by_window[key]
        candidates.append(tuple(eligible))
        times.append(eligible)

    exact = []
    for slot, ids in zip(slots, candidates, strict=True):
        pref = slot.meal
        matches = [pid for pid in ids if matches_cuisine(by_id[pid], pref.cuisine)] if pref else ids
        exact.append(tuple(matches) or ids)
    domains = exact
    district_names = set(request.districts)
    ordered = sorted(
        range(len(slots)),
        key=lambda i: (
            # Place visits before near-route meals so their neighbors can guide distance.
            slots[i].meal is not None,
            bool(slots[i].meal and slots[i].meal.cuisine == "any"),
            len(candidates[i]),
            i,
        ),
    )
    chosen = {}
    owner = {}

    type_bans = {pid: "t:" + type_key(place) for pid, place in by_id.items()}

    def banned(index, pid, bans):
        return (index, by_id[pid].category) in bans or (index, type_bans[pid]) in bans

    @lru_cache(maxsize=8192)
    def distance(left, right):
        a, b = by_id[left], by_id[right]
        return haversine_km(a.latitude, a.longitude, b.latitude, b.longitude)

    @lru_cache(maxsize=512)
    def ranked(domain, neighbors, cuisine, proposed_id, proposal_day):
        # Different days often have the same domain and wishes. Bans and ownership
        # affect availability, but never the order of candidates with equal ranks.
        def rank(pid):
            p = by_id[pid]
            route = sum(distance(other, pid) for other in neighbors) if neighbors else 0
            return (
                pid not in pinned,
                p.district not in district_names,
                bool(cuisine and not matches_cuisine(p, cuisine)),
                route,
                exposure.get(pid, 0),
                pid != proposed_id,
                supplied.get(pid) != proposal_day,
                cuisine is None and p.category == "food",
            )

        return sorted(domain, key=rank)

    def assign(index, seen, bans):
        slot = slots[index]
        neighbors = ()
        if slot.meal and slot.meal.area == "near_route":
            neighbors = tuple(
                chosen[j]
                for j in (index - 1, index + 1)
                if j in chosen and slots[j].day == slot.day
            )
        ids = ranked(
            domains[index],
            neighbors,
            slot.meal.cuisine if slot.meal else None,
            proposed.get((slot.day, index % request.places_per_day + 1)),
            slot.day if supplied else None,
        )
        for pid in ids:
            if tokens[pid] not in owner and not banned(index, pid, bans):
                break
        else:
            for pid in ids:
                token = tokens[pid]
                if token not in seen and not banned(index, pid, bans):
                    seen.add(token)
                    if assign(owner[token], seen, bans):
                        break
            else:
                return False
        chosen[index] = pid
        owner[tokens[pid]] = index
        return True

    def include_pins(bans):
        # Walk alternating place/slot paths until a non-mandatory venue can yield its seat.
        def insert(pid, seen):
            for i in ordered:
                if i in seen or pid not in domains[i] or banned(i, pid, bans):
                    continue
                seen.add(i)
                previous = chosen[i]
                if previous not in pinned or insert(previous, seen):
                    chosen[i] = pid
                    return True
            return False

        return all(insert(pid, set()) for pid in sorted(pinned.difference(chosen.values())))

    def rhythm_bans():
        """T-206: ban the replaceable stops that break the day rhythm, pins last."""
        conflicts = []
        for day in range(1, request.days + 1):
            order = sorted(
                (i for i, s in enumerate(slots) if s.day == day),
                key=lambda i: times[i][chosen[i]][0],
            )
            sessions = meal_sessions(
                [(times[i][chosen[i]][0], slots[i].meal and slots[i].meal.meal) for i in order]
            )
            stops = [
                Stop(by_id[chosen[i]], slots[i].meal is not None, session)
                for i, session in zip(order, sessions, strict=True)
            ]
            conflicts += [
                (order[n], "t:" + type_key(stops[n].place)) for n in rhythm_conflicts(stops)
            ]
        return sorted(conflicts, key=lambda pair: chosen[pair[0]] in pinned)

    strict_calls = [0]

    @lru_cache(maxsize=256)
    def solve(bans, strict):
        # strict: the rhythm rules must hold too. A bounded search; the caller then
        # retries without them so a thin catalog still gets the old schedule.
        if strict:
            strict_calls[0] += 1
            if strict_calls[0] > _STRICT_SOLVES:
                return False
        chosen.clear()
        owner.clear()
        for index in ordered:
            if not assign(index, set(), bans):
                return False
        if not include_pins(bans):
            return False
        for day in range(1, request.days + 1):
            visits = [i for i, s in enumerate(slots) if s.day == day and not s.meal]
            cafes = [i for i in visits if by_id[chosen[i]].category == "cafe"]
            snacks = [i for i in visits if by_id[chosen[i]].category == "food"]
            if len(cafes) > 2:
                conflicts = [(i, "cafe") for i in cafes]
            elif len(snacks) > 1:
                conflicts = [(i, "food") for i in snacks]
            elif len(cafes) + len(snacks) == len(visits):
                conflicts = [(i, by_id[chosen[i]].category) for i in visits]
            else:
                continue
            conflicts.sort(key=lambda pair: chosen[pair[0]] in pinned)
            return any(solve(bans | {conflict}, strict) for conflict in conflicts)
        if strict and (soft := rhythm_bans()):
            return any(solve(bans | {conflict}, True) for conflict in soft)
        return True

    def solve_rhythm():
        strict_calls[0] = 0
        return (rhythm and solve(frozenset(), True)) or solve(frozenset(), False)

    available_districts = {p.district for p in places}
    canonical = {d.strip().casefold(): d for d in available_districts}
    bases = list(dict.fromkeys(canonical.get(d.strip().casefold(), d) for d in request.districts))
    districts = list(dict.fromkeys([*bases, *(p.district for p in places)]))
    districts = [d for d in districts if d in available_districts]
    per_day = request.places_per_day
    # Detect an impossible sequence of fixed meals before trying other days' routes.
    for day in range(1, request.days + 1):
        fixed = [p.district for p in request.wanted_meals(day) if p.area == "district"]
        if sum(a != b for a, b in zip(fixed, fixed[1:])) > 1:
            raise NoSchedule("Các bữa ăn đã chọn yêu cầu đổi quận nhiều lần trong ngày.")

    targets = {d for d in bases if d in available_districts}.intersection(
        canonical.get(d.strip().casefold(), d) for d in coverage_targets(request)
    )
    goal = min(len(targets), 2 * request.days)
    budget = [0]

    def group_days(day: int, covered: frozenset[str], cover: bool) -> bool:
        """Fix one day's geographic domains; keep all days in the uniqueness/pin match.

        In cover mode the days must reach min(K, 2·D) selected districts. Each day
        still changes district at most once, so a scarce cuisine moves only the
        part of a day after the switch.
        """
        first = (day - 1) * per_day
        after = first + per_day
        original = domains[first:after]
        anchors = {
            s.meal.district for s in slots[first:after] if s.meal and s.meal.area == "district"
        }
        home = bases[(day - 1) % len(bases)]
        missing = [d for d in bases if d in targets and d not in covered]
        if cover and missing:
            home = missing[0]
        elif request.days == 1 and len(anchors) == 1:
            home = next(iter(anchors))
        boundaries = sorted({w.start for opts in windows[first:after] for w in opts})[1:]
        routes = list(dict.fromkeys(_district_routes(home, districts, anchors, boundaries)))
        if cover:
            later_days = request.days - day
            routes = sorted(
                (
                    r
                    for r in routes
                    if goal - len(covered | targets.intersection(r[:2])) <= 2 * later_days
                ),
                key=lambda r: home not in r[:2],
            )
        for before, later, cut in routes:
            if not anchors.issubset((before, later)):
                continue
            restricted = [
                tuple(
                    pid
                    for pid in ids
                    if by_id[pid].district == (before if times[i][pid][0] < cut else later)
                )
                for i, ids in enumerate(original, first)
            ]
            if not all(restricted):
                continue
            visits = [
                ids for s, ids in zip(slots[first:after], restricted, strict=True) if not s.meal
            ]
            if not any(
                by_id[pid].category not in ("food", "cafe") for ids in visits for pid in ids
            ):
                continue
            if cover:
                # Bound the search; the plain grouping below still answers with a warning.
                budget[0] += 1
                if budget[0] > _COVER_ATTEMPTS:
                    break
            domains[first:after] = restricted
            solve.cache_clear()
            if not solve_rhythm():
                continue
            if day == request.days:
                reached = targets.intersection(by_id[pid].district for pid in chosen.values())
                if not cover or len(reached) >= goal:
                    return True
                continue
            if group_days(day + 1, covered | targets.intersection((before, later)), cover):
                return True
        domains[first:after] = original
        return False

    def grouped_match(cover: bool) -> bool:
        if len(available_districts) == 1:
            solve.cache_clear()
            return solve_rhythm()
        budget[0] = 0
        return group_days(1, frozenset(), cover)

    # Prefer the requested cuisine, then district coverage. Competing meals can
    # exhaust one cuisine; the cuisine fallback keeps its explicit meal warning.
    passes = (True, False) if goal > 1 else (False,)
    if not any(grouped_match(cover) for cover in passes):
        if domains == candidates:
            raise NoSchedule("Không đủ địa điểm mở cửa phù hợp với các bữa ăn và điểm chơi.")
        domains = candidates.copy()
        if not any(grouped_match(cover) for cover in passes):
            raise NoSchedule("Không đủ địa điểm mở cửa phù hợp với các bữa ăn và điểm chơi.")
    items = []
    warnings = []
    chronological = sorted(range(len(slots)), key=lambda i: (slots[i].day, times[i][chosen[i]]))
    for position, i in enumerate(chronological):
        slot = slots[i]
        p = by_id[chosen[i]]
        start, end = map(hhmm, times[i][p.place_id])
        pref = slot.meal
        if pref and not matches_cuisine(p, pref.cuisine):
            name = {"breakfast": "sáng", "lunch": "trưa", "dinner": "tối"}[pref.meal]
            warnings.append(
                f"Ngày {slot.day}, bữa {name} tại {p.district} dùng quán khác loại món đã chọn."
            )
        items.append(
            ItineraryItemResponse(
                **p.model_dump(),
                tags=p.tags,
                catalog_category=p.catalog_category,
                day_number=slot.day,
                order_index=position % request.places_per_day + 1,
                start_time=start,
                end_time=end,
                time_slot=f"{start} - {end}",
                meal=pref.meal if pref else None,
                is_lunch=bool(pref and pref.meal == "lunch"),
            )
        )
    return TripGenerationResponse(
        itinerary_items=items,
        meal_warning=("[MEAL_CUISINE] " + " ".join(warnings)) if warnings else None,
    )


def group_budget_day(
    day: list[ItineraryItemResponse], index: int, request: TripConceptRequest
) -> list[ItineraryItemResponse] | None:
    """Keep a cheaper meal reachable in one transfer, retaining its verified hours."""
    if sum(a.district != b.district for a, b in zip(day, day[1:])) <= 1:
        return day
    meal = day[index]
    visits = day[:index] + day[index + 1 :]
    if not meal.meal or any(v.meal for v in visits) or len({v.district for v in visits}) != 1:
        return None

    # A lone out-of-district meal can bookend the visits. Recheck opening hours
    # and cafe/snack windows when packing visits on either side of that meal.
    start, end = request.day_bounds(meal.day_number)
    meal_start, meal_end = (int(t[:2]) * 60 + int(t[3:]) for t in (meal.start_time, meal.end_time))
    wanted = [p.meal for p in request.wanted_meals(meal.day_number)]
    for low, high, meal_first in [(start, meal_start - 10, False), (meal_end + 10, end, True)]:
        width = (high - low + 10) // len(visits)
        if width < 40:
            continue
        result = [meal] if meal_first else []
        for n, visit in enumerate(visits):
            slot = Slot(meal.day_number, low + n * width, low + (n + 1) * width - 10)
            when = _visit_time(slot, visit, opening_intervals(visit.opening_hours), wanted)
            if not when:
                break
            arrival, departure = map(hhmm, when)
            result.append(
                visit.model_copy(
                    update=dict(
                        start_time=arrival, end_time=departure, time_slot=f"{arrival} - {departure}"
                    )
                )
            )
        else:
            if not meal_first:
                result.append(meal)
            return [v.model_copy(update={"order_index": n}) for n, v in enumerate(result, 1)]
    return None


def prefer_near_route_meals(
    items: list[ItineraryItemResponse],
    request: TripConceptRequest,
    places: Sequence[PlaceResponse],
) -> None:
    """Shorten meal detours while retaining times, cuisine, pins and the group budget."""
    # Free-text dietary needs cannot be verified from distance or cuisine tags.
    # Keep the restaurant already selected for these requests.
    if request.dietary:
        return
    preferences = {p.meal: p for p in request.meals}
    used = {item.place_id for item in items}
    brand_of = {p.place_id: place_brand(p) for p in places}
    for i, item in enumerate(items):
        if not item.meal or item.place_id in request.must_visit_ids:
            continue
        pref = preferences.get(item.meal)
        cuisine = pref.cuisine if pref else "any"
        if (pref and pref.area != "near_route") or not matches_cuisine(item, cuisine):
            continue
        neighbors = [
            items[j]
            for j in (i - 1, i + 1)
            if 0 <= j < len(items) and items[j].day_number == item.day_number
        ]

        def distance(p):
            return sum(
                haversine_km(n.latitude, n.longitude, p.latitude, p.longitude) for n in neighbors
            )

        food_cuisines = {
            visit.cuisine_code
            for visit in items
            if visit.day_number == item.day_number and visit.activity_kind == "food"
        }
        best, best_km = item, distance(item)
        taken = {brand_of.get(other.place_id) for other in items if other is not item} - {None}
        for p in places:
            if (
                p.place_id in used
                or brand_of[p.place_id] in taken
                or p.category != "food"
                or is_dessert(p)
                or p.district != item.district
                or (
                    p.cuisine_code
                    and p.cuisine_code in food_cuisines
                    and p.cuisine_code != item.cuisine_code
                )
                or p.estimated_cost > item.estimated_cost
                or not matches_cuisine(p, cuisine)
            ):
                continue
            hours = opening_intervals(p.opening_hours)
            if hours and not any(
                hhmm(lo) <= item.start_time and item.end_time <= hhmm(hi) for lo, hi in hours
            ):
                continue
            km = distance(p)
            if km < best_km:
                best, best_km = p, km
        if best.place_id != item.place_id:
            used.remove(item.place_id)
            used.add(best.place_id)
            items[i] = item.model_copy(
                update={field: getattr(best, field) for field in PlaceResponse.model_fields}
            )


# ---------------------------------------------------------------------------
# T-206: activity slots. Each slot gets a short ranked candidate list; the AI only picks
# one code per slot, and the backend keeps the times.
# ---------------------------------------------------------------------------
SLOT_CANDIDATES = 5
_NOTE_MAX_CHARS = 300
_OTHER_DISTRICT_KM = 3.0


@dataclass
class SlotChoice:
    slot: Slot
    candidates: list[PlaceResponse]  # ranked, top 1 = default pick
    times: dict[str, tuple[int, int]]  # place_id -> (arrival, departure) minutes
    kind: str | None = None  # kind actually used; "any" after a [SLOT_FALLBACK]


@dataclass
class SlotPlan:
    choices: list[SlotChoice]
    warnings: list[str]  # district_warning parts
    meal_notes: list[str]  # [MEAL_CUISINE] parts

    def slot_ids(self) -> list[str]:
        ids, order = [], Counter()
        for choice in self.choices:
            order[choice.slot.day] += 1
            ids.append(f"D{choice.slot.day}#{order[choice.slot.day]}")
        return ids


def _day_districts(bases: list[str], days: int) -> list[list[str]]:
    """Home district(s) per day: one each, a second one when there are more districts."""
    plan = [[bases[d % len(bases)]] for d in range(days)]
    for n, extra in enumerate(bases[days : 2 * days]):
        plan[n].append(extra)
    return plan


def moved_note(day: int, session: str, wanted: str, actual: str) -> str:
    return (
        f"Ngày {day}, buổi {SESSION_LABELS[session]}: {wanted} không còn điểm phù hợp "
        f"nên chuyển sang {actual}."
    )


def _repeats_meal_cuisine(
    place: PlaceResponse, start: int, meals: Sequence[tuple[int, str | None]]
) -> bool:
    if not meals or not place.cuisine_code:
        return False
    _, cuisine = min(meals, key=lambda meal: abs(meal[0] - start))
    return cuisine == place.cuisine_code


def slot_candidates(
    slot: Slot,
    places: Sequence[PlaceResponse],
    request: TripConceptRequest,
    *,
    kind: str | None,
    used: set[str],
    taken_brands: set[str],
    pinned: set[str],
    district: str,
    previous: tuple[float, float],
    day_stops: Sequence[Stop],
    exposure: Mapping[str, float],
    intervals: Mapping[str, list[tuple[int, int]]],
    meal_cuisines: Sequence[tuple[int, str | None]] = (),
    cuisine_strict: bool = True,
    diet_strict: bool = True,
    limit: int = SLOT_CANDIDATES,
    cost_cap: int | None = None,
) -> tuple[list[PlaceResponse], dict[str, tuple[int, int]]]:
    """Places for one slot: right kind (or meal), open at the slot time and still unused.

    Ranked by pins, the day rhythm, the meal role, the per-stop budget, the slot's home
    district, distance from the previous stop, this traveler's exposure and the score.
    """
    wanted = [p.meal for p in request.wanted_meals(slot.day)]
    pref = slot.meal
    visit_slot = replace(slot, kind=kind) if slot.kind != kind else slot
    food_trip = any(row.kind == "food" for row in request.activity_slots)
    allowed_food_districts = {d.casefold() for d in coverage_targets(request)}
    times: dict[str, tuple[int, int]] = {}
    for p in places:
        if p.place_id in used or (p.place_id not in pinned and place_brand(p) in taken_brands):
            continue
        if pref:
            if (
                p.category != "food"
                or is_dessert(p)
                or (food_trip and diet_strict and not food_diet_ok(p, request.dietary))
                or (pref.area == "district" and p.district != pref.district)
                or (cuisine_strict and not matches_cuisine(p, pref.cuisine))
            ):
                continue
        else:
            found = place_kind(p)
            if found != kind and (kind != "any" or found in (None, "food")):
                continue
            if kind == "food" and (
                p.district.casefold() not in allowed_food_districts
                or not food_diet_ok(p, request.dietary)
            ):
                continue
            if not session_ok(p, slot.session or "afternoon"):
                continue
        time = _visit_time(visit_slot, p, intervals[p.place_id], wanted)
        if time:
            times[p.place_id] = time

    def rank(pid: str) -> tuple:
        p = by_id[pid]
        stop = Stop(p, pref is not None, slot.session or "", None if pref else kind)
        km = haversine_km(previous[0], previous[1], p.latitude, p.longitude)
        if p.district != district:
            km += _OTHER_DISTRICT_KM
        secondary = kind == "any" and place_kind(p) in ("cafe", "dessert")
        roles = p.meal_roles or []
        return (
            pid not in pinned,
            len(day_stops) in rhythm_conflicts([*day_stops, stop]),
            bool(pref and roles and pref.meal not in roles),
            secondary,
            cost_cap is not None and p.estimated_cost > cost_cap,
            kind == "food" and _repeats_meal_cuisine(p, times[pid][0], meal_cuisines),
            round(km),
            -interest_score(p, request.interests) if kind == "any" and request.interests else 0,
            exposure.get(pid, 0),
            -p.editorial_score,
            p.estimated_cost,
            pid,
        )

    by_id = {p.place_id: p for p in places}
    ranked = sorted(times, key=rank)[:limit]
    return [by_id[pid] for pid in ranked], {pid: times[pid] for pid in ranked}


def plan_slots(
    request: TripConceptRequest,
    places: Sequence[PlaceResponse],
    *,
    exposure: Mapping[str, float] | None = None,
    limit: int = SLOT_CANDIDATES,
) -> SlotPlan:
    """Candidates for every slot of the trip, in order; each slot reserves its top 1.

    A kind without a candidate in the chosen districts falls back to `any`
    ([SLOT_FALLBACK]); a meal without its cuisine uses any cuisine ([MEAL_CUISINE]).
    """
    exposure = exposure or {}
    places = list({p.place_id: p for p in places}.values())
    if not places:
        raise NoSchedule("Không có địa điểm để xếp lịch.")
    intervals = {p.place_id: opening_intervals(p.opening_hours) for p in places}
    pinned = set(request.must_visit_ids).intersection(intervals)
    canonical = {p.district.strip().casefold(): p.district for p in places}
    bases = list(
        dict.fromkeys(
            canonical[d.strip().casefold()]
            for d in coverage_targets(request)
            if d.strip().casefold() in canonical
        )
    ) or [max(Counter(p.district for p in places).items(), key=lambda kv: kv[1])[0]]
    inside = [p for p in places if p.district in bases]
    centers = {
        d: (
            sum(p.latitude for p in inside if p.district == d)
            / sum(p.district == d for p in inside),
            sum(p.longitude for p in inside if p.district == d)
            / sum(p.district == d for p in inside),
        )
        for d in bases
    }
    # Per person and stop, like the prompt's budget hint; a soft ranking key only.
    stops = sum(len(activity_day_slots(request, d)[0]) for d in range(1, request.days + 1))
    cost_cap = request.budget * 85 // 100 // max(1, request.member_count * stops)
    used: set[str] = set()
    brands: set[str] = set()
    choices: list[SlotChoice] = []
    skipped: list[str] = []
    fallbacks: list[str] = []
    meal_notes: list[str] = []
    food_slots = []

    def chosen_district(day: int, session: str | None) -> str | None:
        name = request.session_district(day, session or "")
        return canonical.get(name.strip().casefold()) if name else None

    chosen = {chosen_district(d, s) for d in range(1, request.days + 1) for s in SESSIONS}
    # Sessions left to the planner go to the districts no session asked for yet.
    open_bases = [d for d in bases if d not in chosen] or bases
    for day, homes in enumerate(_day_districts(open_bases, request.days), start=1):
        slots, missing = activity_day_slots(request, day)
        skipped += missing
        previous = centers[homes[0]]
        day_stops: list[Stop] = []
        half = (len(slots) + 1) // 2
        for n, slot in enumerate(slots):
            session = MEAL_SESSIONS[slot.meal.meal] if slot.meal else slot.session
            fixed = chosen_district(day, session)
            in_fixed = [p for p in inside if p.district == fixed] if fixed else []
            district = fixed or (homes[0] if n < half else homes[-1])
            kind = None if slot.meal else slot.kind
            if fixed and not day_stops:
                previous = centers[fixed]
            common = dict(
                used=used,
                taken_brands=brands,
                pinned=pinned,
                district=district,
                previous=previous,
                day_stops=day_stops,
                exposure=exposure,
                intervals=intervals,
                limit=limit,
                cost_cap=cost_cap,
            )
            if kind == "food":
                # Main meals (including later days) get first claim on scarce restaurants.
                food_slots.append((slot, in_fixed, {**common, "day_stops": tuple(day_stops)}))
                continue
            if slot.meal:
                # A diet the catalog cannot confirm must never cost the traveler a main meal.
                attempts = [
                    (pool, cuisine, diet)
                    for diet in (True, False)
                    for pool in (inside, places)
                    for cuisine in (True, False)
                ]
                for pool, strict, diet in attempts:
                    found, times = slot_candidates(
                        slot,
                        pool,
                        request,
                        kind=None,
                        cuisine_strict=strict,
                        diet_strict=diet,
                        **common,
                    )
                    if found:
                        break
                if not found and fixed and slot.meal.district == fixed:
                    # A long trip can run out of restaurants in one district; keep the meal.
                    slot = replace(
                        slot,
                        meal=slot.meal.model_copy(update={"area": "near_route", "district": None}),
                    )
                    found, times = slot_candidates(
                        slot, inside, request, kind=None, cuisine_strict=False, **common
                    )
                if found and not matches_cuisine(found[0], slot.meal.cuisine):
                    name = {"breakfast": "sáng", "lunch": "trưa", "dinner": "tối"}[slot.meal.meal]
                    meal_notes.append(
                        f"Ngày {day}, bữa {name} tại {found[0].district} "
                        "dùng quán khác loại món đã chọn."
                    )
            else:
                pools = [in_fixed, inside, places] if fixed else [inside, places]
                attempts = [(pool, use) for pool in pools for use in (kind, "any")]
                for pool, use in attempts:
                    found, times = slot_candidates(slot, pool, request, kind=use, **common)
                    if found:
                        kind = use
                        break
                if found and kind == "any" and slot.kind != "any":
                    fallbacks.append(
                        f"Ngày {day}, buổi {SESSION_LABELS[slot.session]}: không có điểm "
                        f"{KIND_LABELS[slot.kind]} phù hợp nên chọn hoạt động khác."
                    )
            if not found:
                skipped.append(
                    f"Ngày {day}, buổi {SESSION_LABELS.get(slot.session or '', '')}: "
                    "bỏ một khung vì không có điểm mở cửa phù hợp."
                )
                continue
            top = found[0]
            if fixed and top.district != fixed and not (slot.meal and slot.meal.district):
                fallbacks.append(moved_note(slot.day, session, fixed, top.district))
            used.add(top.place_id)
            if (brand := place_brand(top)) and top.place_id not in pinned:
                brands.add(brand)
            previous = (top.latitude, top.longitude)
            day_stops.append(Stop(top, slot.meal is not None, slot.session or "", kind))
            choices.append(SlotChoice(slot, found, times, kind))
    for slot, in_fixed, common in food_slots:
        meals = [
            (c.times[c.candidates[0].place_id][0], c.candidates[0].cuisine_code)
            for c in choices
            if c.slot.day == slot.day and c.slot.meal
        ]
        # A district chosen for the session outranks the kind, as for other activities.
        for pool, kind in [(pool, use) for pool in (in_fixed, inside) for use in ("food", "any")]:
            cuisines = {"meal_cuisines": meals} if kind == "food" else {}
            found, times = slot_candidates(slot, pool, request, kind=kind, **cuisines, **common)
            if found:
                break
        if kind == "any":
            fallbacks.append(
                f"Ngày {slot.day}, buổi {SESSION_LABELS[slot.session]}: không có điểm "
                "ẩm thực phù hợp nên chọn hoạt động khác."
            )
        if found:
            if in_fixed and found[0].district != common["district"]:
                fallbacks.append(
                    moved_note(slot.day, slot.session, common["district"], found[0].district)
                )
            used.add(found[0].place_id)
            if (brand := place_brand(found[0])) and found[0].place_id not in pinned:
                brands.add(brand)
            choices.append(SlotChoice(slot, found, times, kind))
        else:
            skipped.append(
                f"Ngày {slot.day}, buổi {SESSION_LABELS[slot.session]}: bỏ khung ẩm thực."
            )
    choices.sort(key=lambda c: (c.slot.day, c.slot.start))
    if not choices:
        raise NoSchedule("Không đủ địa điểm mở cửa phù hợp với các khung đã chọn.")
    _place_pins(choices, pinned.difference(used), places, request, intervals)
    if food_slots:
        # A meal and a culinary visit share a pool. Never offer the AI another slot's
        # reserved restaurant (or another branch of that restaurant).
        reserved = {c.candidates[0].place_id for c in choices}
        brands = {place_brand(c.candidates[0]) for c in choices} - {None}
        for choice in choices:
            top, *others = choice.candidates
            choice.candidates = [
                top,
                *(
                    p
                    for p in others
                    if p.place_id not in reserved
                    and (p.place_id in pinned or place_brand(p) not in brands)
                ),
            ]
    warnings = []
    if skipped:
        warnings.append("[SLOT_SKIPPED] " + " ".join(skipped))
    if fallbacks:
        warnings.append("[SLOT_FALLBACK] " + " ".join(fallbacks))
    return SlotPlan(choices, warnings, meal_notes)


def _place_pins(
    choices: list[SlotChoice],
    pins: set[str],
    places: Sequence[PlaceResponse],
    request: TripConceptRequest,
    intervals: Mapping[str, list[tuple[int, int]]],
) -> None:
    """A must-visit place that matched no slot kind takes an open activity slot, `any` first."""
    by_id = {p.place_id: p for p in places}
    all_pins = set(request.must_visit_ids)
    for pid in sorted(pins):
        place = by_id[pid]
        options = sorted(
            (c for c in choices if not c.slot.meal and c.candidates[0].place_id not in all_pins),
            key=lambda c: (
                request.session_district(c.slot.day, c.slot.session or "")
                not in (None, place.district),
                c.kind != "any",
            ),
        )
        for choice in options:
            # A pin cannot turn an activity into a restaurant or bypass food constraints.
            if choice.slot.kind == "food" or place_kind(place) == "food":
                continue
            wanted = [p.meal for p in request.wanted_meals(choice.slot.day)]
            if time := _visit_time(choice.slot, place, intervals[pid], wanted):
                choice.candidates.insert(0, place)
                choice.times[pid] = time
                break


def _clean_note(note: str) -> str:
    text = " ".join(str(note or "").split())
    return text[:_NOTE_MAX_CHARS]


def ground_slot_plan(
    plan: SlotPlan,
    picks: Mapping[int, tuple[str, str]],
    request: TripConceptRequest,
) -> TripGenerationResponse:
    """Build the itinerary from the plan; `picks` maps a slot index to (place_id, note).

    A pick must be a candidate of that same slot and unused in the trip, else the slot
    takes its first free candidate. A pinned top 1 always stays. Raises ValueError when
    a slot has no free candidate left.
    """
    pinned = set(request.must_visit_ids)
    used: set[str] = set()
    brands: set[str] = set()
    items: list[ItineraryItemResponse] = []
    day_stops: dict[int, list[Stop]] = {}
    order: Counter[int] = Counter()
    # Ground food after the actual meal picks, then restore the original time order.
    ordered = sorted(enumerate(plan.choices), key=lambda pair: pair[1].kind == "food")
    for index, choice in ordered:
        slot = choice.slot
        by_id = {p.place_id: p for p in choice.candidates}
        pick_id, note = picks.get(index, ("", ""))
        options = list(choice.candidates)
        if pick_id in by_id and choice.candidates[0].place_id not in pinned:
            options.insert(0, by_id[pick_id])
        free = [
            p
            for p in options
            if p.place_id not in used and (p.place_id in pinned or place_brand(p) not in brands)
        ]
        if not free:
            raise ValueError("Every candidate of a slot is already used in the trip.")
        stops = day_stops.setdefault(slot.day, [])

        def stop_of(p: PlaceResponse) -> Stop:
            return Stop(p, slot.meal is not None, slot.session or "", choice.kind)

        if choice.kind == "food" and free[0].place_id not in pinned:
            meals = [
                (clock_minutes(i.start_time), i.cuisine_code)
                for i in items
                if i.day_number == slot.day and i.meal
            ]
            free.sort(key=lambda p: _repeats_meal_cuisine(p, choice.times[p.place_id][0], meals))
        place = free[0]
        if place.place_id not in pinned and choice.kind != "food":
            place = next(
                (p for p in free if len(stops) not in rhythm_conflicts([*stops, stop_of(p)])),
                place,
            )
        stops.append(stop_of(place))
        used.add(place.place_id)
        if (brand := place_brand(place)) and place.place_id not in pinned:
            brands.add(brand)
        order[slot.day] += 1
        start, end = map(hhmm, choice.times[place.place_id])
        data = place.model_dump()
        has_note = place.place_id == pick_id and (text := _clean_note(note))
        if has_note:
            data["description"] = text
        items.append(
            ItineraryItemResponse(
                **data,
                tags=place.tags,
                catalog_category=place.catalog_category,
                type_code=place.type_code,
                cuisine_code=place.cuisine_code,
                activity_kind="food" if choice.kind == "food" else None,
                day_number=slot.day,
                order_index=order[slot.day],
                start_time=start,
                end_time=end,
                time_slot=f"{start} - {end}",
                meal=slot.meal.meal if slot.meal else None,
                is_lunch=bool(slot.meal and slot.meal.meal == "lunch"),
            )
        )
        if has_note:
            items[-1]._note_place_id = place.place_id
    if any(c.kind == "food" for c in plan.choices):
        items.sort(key=lambda i: (i.day_number, i.start_time))
        order.clear()
        for item in items:
            order[item.day_number] += 1
            item.order_index = order[item.day_number]
    return TripGenerationResponse(
        itinerary_items=items,
        district_warning=" ".join(plan.warnings) or None,
        meal_warning=("[MEAL_CUISINE] " + " ".join(plan.meal_notes)) if plan.meal_notes else None,
    )


def schedule_slots(
    request: TripConceptRequest,
    places: Sequence[PlaceResponse],
    *,
    exposure: Mapping[str, float] | None = None,
) -> TripGenerationResponse:
    """The slot branch without AI: every slot takes its top candidate."""
    return ground_slot_plan(plan_slots(request, places, exposure=exposure), {}, request)


def slots_summary(request: TripConceptRequest) -> str:
    """Compact text of the slot template and day overrides for the concept prompt."""

    def describe(rows) -> str:
        parts = []
        for session in SESSIONS:
            kinds = [r.kind for r in rows if r.session == session]
            if kinds:
                parts.append(f"{session} " + ">".join(kinds))
        return "; ".join(parts) or "-"

    text = [f"all days: {describe([s for s in request.activity_slots if s.day is None])}"]
    for day in sorted({s.day for s in request.activity_slots if s.day is not None}):
        text.append(f"D{day}: {describe(request.slots_for_day(day))}")
    return " | ".join(text)


# ---------------------------------------------------------------------------
# T-212: Smart Swap candidates. An alternative keeps the stop's taxonomy type
# (type_code), its meal role for a meal stop, is open for the whole visit and is not in
# the trip yet. The same cuisine, district and session rank first, then distance.
# ---------------------------------------------------------------------------
SWAP_CANDIDATES = 5
_SWAP_NEAR_KM = 4.0
_CLOCK_RE = re.compile(r"\s*(\d{1,2}):(\d{2})")


def clock_minutes(value: str | None) -> int | None:
    """Minutes after midnight of an "HH:MM" string; None when it is not a clock time."""
    match = _CLOCK_RE.match(value) if isinstance(value, str) else None
    if match is None:
        return None
    hours, minutes = int(match.group(1)), int(match.group(2))
    if hours > 23 or minutes > 59:
        return None
    return hours * 60 + minutes


@dataclass(frozen=True)
class SwapTarget:
    """The stop to replace: its catalog row and the visit an alternative must keep."""

    place: PlaceResponse
    start: int | None = None
    end: int | None = None
    meal: Meal | None = None
    # Neighbouring stops of the same day (lat, lng); distance falls back to the stop.
    near: tuple[tuple[float, float], ...] = ()
    food_activity: bool = False


def swap_meal(place: PlaceResponse, meal: str | None, start: str | None) -> Meal | None:
    """The meal a stop serves: its saved meal, else the meal window of a food stop.

    A dessert shop, or a place whose meal roles lack that meal, is not a meal stop, so
    its alternatives only need the same type.
    """
    value = meal if meal in MEAL_WINDOWS else meal_at(place.category, start)
    if value is None or is_dessert(place):
        return None
    roles = place.meal_roles or []
    return value if not roles or value in roles else None


def swap_target(
    place: PlaceResponse,
    *,
    meal: str | None,
    start: str | None,
    end: str | None,
    near: Sequence[tuple[float, float]] = (),
    activity_kind: str | None = None,
    food_activity: bool = False,
) -> SwapTarget:
    is_activity = food_activity or (bool(activity_kind) and meal not in MEAL_WINDOWS)
    is_food_activity = food_activity or (activity_kind == "food" and meal not in MEAL_WINDOWS)
    role = None if is_activity else swap_meal(place, meal, start)
    return SwapTarget(
        place, clock_minutes(start), clock_minutes(end), role, tuple(near), is_food_activity
    )


def _same_type(place: PlaceResponse, current: PlaceResponse) -> bool:
    """Same type_code; rows without one compare category and the dessert flag."""
    if getattr(current, "type_code", None):
        return place.type_code == current.type_code
    return place.category == current.category and is_dessert(place) == is_dessert(current)


def _serves(place: PlaceResponse, meal: Meal) -> bool:
    roles = place.meal_roles or []
    return meal in roles if roles else not is_dessert(place)


def _open_for(place: PlaceResponse, start: int | None, end: int | None) -> bool:
    """Open for the whole visit; unknown hours stay eligible, as in the catalog policy."""
    if start is None or end is None:
        return True
    intervals = opening_intervals(place.opening_hours)
    if not intervals:
        return True
    if end <= start:
        end = min(24 * 60, start + _SLOT_MIN)
    return any(opens <= start and end <= closes for opens, closes in intervals)


def swap_fits(
    place: PlaceResponse,
    target: SwapTarget,
    *,
    used: Collection[str],
    taken_brands: Collection[str] = (),
) -> bool:
    """The hard rules of an alternative; cached options are checked again with these."""
    current = target.place
    brand = place_brand(place)
    return not (
        place.place_id == current.place_id
        or place.place_id in used
        or (brand is not None and (brand == place_brand(current) or brand in taken_brands))
        or not (
            _same_type(place, current) or (target.food_activity and place_kind(place) == "food")
        )
        or (target.meal is not None and not _serves(place, target.meal))
        or not _open_for(place, target.start, target.end)
    )


def swap_candidates(
    target: SwapTarget,
    places: Sequence[PlaceResponse],
    *,
    used: Collection[str],
    taken_brands: Collection[str] = (),
    limit: int = SWAP_CANDIDATES,
) -> list[PlaceResponse]:
    """Alternatives for one stop, best first (T-212).

    Ranked by: within _SWAP_NEAR_KM of the neighbouring stops, the stop's cuisine, its
    district, the session's best_times, distance, cost gap and score. A chain keeps only
    its best-ranked branch, so the options are really different places.
    """
    current = target.place
    near = target.near or ((current.latitude, current.longitude),)
    session = meal_sessions([(target.start, None)])[0] if target.start is not None else None
    district = current.district.strip().casefold()

    def rank(place: PlaceResponse) -> tuple:
        km = sum(haversine_km(lat, lng, place.latitude, place.longitude) for lat, lng in near)
        km /= len(near)
        return (
            km > _SWAP_NEAR_KM,
            bool(current.cuisine_code) and place.cuisine_code != current.cuisine_code,
            place.district.strip().casefold() != district,
            session is not None and not session_ok(place, session),
            round(km),
            abs(place.estimated_cost - current.estimated_cost) // 50_000,
            -place.editorial_score,
            place.place_id,
        )

    found = [p for p in places if swap_fits(p, target, used=used, taken_brands=taken_brands)]
    chosen: list[PlaceResponse] = []
    brands: set[str] = set()
    for place in sorted(found, key=rank):
        brand = place_brand(place)
        if brand is not None and brand in brands:
            continue
        if brand is not None:
            brands.add(brand)
        chosen.append(place)
        if len(chosen) == limit:
            break
    return chosen

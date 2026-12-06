"""Local meal windows and catalog-grounded scheduling shared by both generators."""

from __future__ import annotations

import re
import unicodedata
from collections import Counter
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from functools import lru_cache

from app.db.hcmc_data import PLACES
from app.schemas.ai import (
    MEAL_WINDOWS,
    ItineraryItemResponse,
    Meal,
    MealPreference,
    PlaceResponse,
    TripConceptRequest,
    TripGenerationResponse,
)
from app.services.district_profiles import current_profiles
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
    return _dessert(place.place_name, tuple(place.tags))


def coverage_targets(request: TripConceptRequest) -> list[str]:
    avoid = {d.strip().casefold() for d in getattr(request, "avoid_districts", None) or []}
    return list(dict.fromkeys(d for d in request.districts if d.strip().casefold() not in avoid))


def uncovered_districts(
    request: TripConceptRequest, items: Sequence[ItineraryItemResponse]
) -> list[str]:
    """Selected districts left out when the trip reaches fewer than min(K, 2·D) of them."""
    targets = coverage_targets(request)
    visited = {item.district.strip().casefold() for item in items}
    missing = [d for d in targets if d.strip().casefold() not in visited]
    if len(targets) - len(missing) >= min(len(targets), 2 * request.days):
        return []
    return missing


def opening_intervals(opening_hours: Sequence[str]) -> list[tuple[int, int]]:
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


def matches_cuisine(place: PlaceResponse, cuisine: str) -> bool:
    return cuisine == "any" or cuisine in _cuisines(place.place_name, tuple(place.tags))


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


class NoSchedule(ValueError):
    """No distinct set of eligible venues covers the slots in this pool."""


@dataclass(frozen=True)
class Slot:
    day: int
    start: int
    end: int
    meal: MealPreference | None = None


def day_slots(request: TripConceptRequest, day: int) -> list[Slot]:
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
            elif place.category == "food":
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
) -> TripGenerationResponse:
    """Match scarce slots first and reassign earlier venues if a later slot needs one."""
    slots = [s for d in range(1, request.days + 1) for s in day_slots(request, d)]
    wanted = {d: [p.meal for p in request.wanted_meals(d)] for d in range(1, request.days + 1)}
    by_id = {p.place_id: p for p in places}
    pinned = set(request.must_visit_ids).intersection(by_id)
    affinity = current_profiles().affinities(request.districts, request.interests)
    fit = (
        {
            p.place_id: (
                int(request.prefer_indoor and p.is_indoor),
                interest_score(p, request.interests),
                affinity.get(p.place_id, 0),
            )
            for p in places
        }
        if request.interests
        else {}
    )
    preference_rank = {pid: tuple(-v for v in values) for pid, values in fit.items()}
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
    for slot, options in zip(slots, windows, strict=True):
        pref = slot.meal
        eligible = {}
        for p in places:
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
        candidates.append(list(eligible))
        times.append(eligible)

    exact = []
    for slot, ids in zip(slots, candidates, strict=True):
        pref = slot.meal
        matches = [pid for pid in ids if matches_cuisine(by_id[pid], pref.cuisine)] if pref else ids
        exact.append(matches or ids)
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

    def assign(index, seen, bans):
        slot = slots[index]
        pref = slot.meal
        neighbors = [
            by_id[chosen[j]]
            for j in (index - 1, index + 1)
            if j in chosen and slots[j].day == slot.day
        ]

        def rank(pid):
            p = by_id[pid]
            route = (
                sum(
                    haversine_km(other.latitude, other.longitude, p.latitude, p.longitude)
                    for other in neighbors
                )
                if pref and pref.area == "near_route"
                else 0
            )
            return (
                pid not in pinned,
                p.district not in district_names,
                bool(pref and not matches_cuisine(p, pref.cuisine)),
                preference_rank.get(pid, ()) if not proposal else (),
                route,
                pid != proposed.get((slot.day, index % request.places_per_day + 1)),
                supplied.get(pid) != slot.day,
                not pref and p.category == "food",
            )

        ids = sorted(
            (pid for pid in domains[index] if (index, by_id[pid].category) not in bans), key=rank
        )
        for pid in ids:
            if pid not in owner:
                break
        else:
            for pid in ids:
                if pid not in seen:
                    seen.add(pid)
                    if assign(owner[pid], seen, bans):
                        break
            else:
                return False
        chosen[index] = pid
        owner[pid] = index
        return True

    def include_pins(bans):
        # Walk alternating place/slot paths until a non-mandatory venue can yield its seat.
        def insert(pid, seen):
            for i in ordered:
                if i in seen or pid not in domains[i] or (i, by_id[pid].category) in bans:
                    continue
                seen.add(i)
                previous = chosen[i]
                if previous not in pinned or insert(previous, seen):
                    chosen[i] = pid
                    return True
            return False

        return all(insert(pid, set()) for pid in sorted(pinned.difference(chosen.values())))

    @lru_cache(maxsize=256)
    def solve(bans):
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
            return any(solve(bans | {conflict}) for conflict in conflicts)
        return True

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
        # A shortlist alone cannot steer the split: the first feasible route fixes
        # every slot's district. Compare feasible interest matches at each side of
        # each cut, leaving pinned stops, cuisine and coverage to the existing solver.
        if cover and any(affinity.values()):

            def route_fit(route):
                before, later, cut = route
                indoor = score = aligned = 0
                meal_score = meal_affinity = 0
                best_visit = (0.0, 0)
                for i, ids in enumerate(original, first):
                    eligible = [
                        pid
                        for pid in ids
                        if by_id[pid].district == (before if times[i][pid][0] < cut else later)
                        and (
                            slots[i].meal
                            or per_day - len(wanted[day]) > 1
                            or by_id[pid].category != "food"
                        )
                    ]
                    best = max((fit[pid] for pid in eligible), default=(0, 0, 0))
                    indoor += best[0]
                    score += best[1]
                    aligned += best[2]
                    if slots[i].meal:
                        meal_score += best[1]
                        meal_affinity += best[2]
                    else:
                        # The solver requires at least one activity per day. A snack
                        # candidate cannot stand in for that activity in the estimate.
                        visit = max(
                            (
                                fit[pid][1:]
                                for pid in eligible
                                if by_id[pid].category not in ("food", "cafe")
                            ),
                            default=(0.0, 0),
                        )
                        best_visit = max(best_visit, visit)
                return (
                    sum(d not in district_names for d in (before, later)),
                    home not in (before, later),
                    -indoor,
                    -best_visit[0],
                    -meal_score,
                    -best_visit[1],
                    -meal_affinity,
                    -score,
                    -aligned,
                )

            routes.sort(key=route_fit)
        for before, later, cut in routes:
            if not anchors.issubset((before, later)):
                continue
            restricted = [
                [
                    pid
                    for pid in ids
                    if by_id[pid].district == (before if times[i][pid][0] < cut else later)
                ]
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
            if not solve(frozenset()):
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
            return solve(frozenset())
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
    affinity = current_profiles().affinities(request.districts, request.interests)

    def fit(place):
        return (
            request.prefer_indoor and place.is_indoor,
            interest_score(place, request.interests),
            affinity.get(place.place_id, 0),
        )

    preferences = {p.meal: p for p in request.meals}
    used = {item.place_id for item in items}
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

        best, best_km = item, distance(item)
        original_fit = fit(item) if request.interests else None
        for p in places:
            if (
                p.place_id in used
                or p.category != "food"
                or is_dessert(p)
                or p.district != item.district
                or (original_fit is not None and fit(p) < original_fit)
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

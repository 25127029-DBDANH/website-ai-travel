"""District specialties supported by the current catalog of active HCMC venues."""

from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from contextvars import ContextVar
from dataclasses import dataclass
from functools import cache, lru_cache

from app.db.hcmc_data import PLACES
from app.schemas.ai import MatchReason
from app.services.interests import INTEREST_DEFINITIONS, _fold

EDITORIAL_STRENGTHS = {
    # Q1: civic buildings around Đồng Khởi, museums, rooftop bars and Bùi Viện.
    "Quận 1": {
        "french_architecture",
        "history",
        "museums_art",
        "rooftop_night",
        "nightlife_street",
    },
    # Q3: neighborhood cafés, Xá Lợi and street snacks around Hồ Con Rùa / Nguyễn Thượng Hiền.
    "Quận 3": {"cafe_hopping", "temples_churches", "street_food"},
    # Q5: Chợ Lớn's Cantonese restaurants, long-established noodle shops and assembly halls.
    "Quận 5": {"chinatown", "local_classics", "temples_churches"},
    # Q10: Hồ Thị Kỷ food market and the youth-oriented evening venues around Sư Vạn Hạnh.
    "Quận 10": {"street_food", "markets", "nightlife_street"},
    # Q11: Đầm Sen's family attractions and Chợ Lớn's Chinese community.
    "Quận 11": {"family_fun", "chinatown"},
}

_CHAIN = re.compile(
    r"\b(highlands?|katinat|phuc ?long|the coffee house|starbucks|trung nguyen|"
    r"cong (ca phe|caphe|coffee|cafe)|phe la|ong bau|guta|gong cha|tocotoco|"
    r"viva star|go cafe|laha (coffee|cafe)|milano coffee|king coffee|runam|"
    r"passio coffee|thuc coffee|kai coffee|wayne['’]s coffee|la viet coffee|"
    r"chuoi ca phe|ca phe chuoi|coffee chain|chain cafe)\b"
)
_MIN_PLACES = 4
_DATA_ONLY_LIFT = 1.8
_TAGS = {key: {_fold(t) for t in spec["tags"]} for key, spec in INTEREST_DEFINITIONS.items()}


def _venue_interests(category: str, name: str, tags: Sequence[str], description: str) -> set[str]:
    """Require venue evidence because broad categories span unrelated interests."""
    labels = {_fold(t) for t in tags}
    matches = {
        key
        for key, spec in INTEREST_DEFINITIONS.items()
        if category in spec["categories"]
        and any(keyword in label for keyword in _TAGS[key] for label in labels)
    }
    if category == "cafe":
        if _CHAIN.search(" ".join([_fold(name), *labels])):
            matches.discard("cafe_hopping")
        else:
            matches.add("cafe_hopping")
    if category in {"park", "entertainment"} and labels & {
        "amusement park ride",
        "water park",
        "amusement park",
        "theme park",
    }:
        matches.add("family_fun")
    if category == "food" and labels & {"pho restaurant", "banh mi shop", "hawker stall"}:
        matches.add("street_food")
    # Heritage also covers Vietnamese modernist and religious architecture.
    if "french_architecture" in matches:
        text = " ".join([description.casefold(), *(t.casefold() for t in tags)])
        if not any(
            phrase in text
            for phrase in (
                "kiến trúc pháp",
                "nhà pháp",
                "nhà hát pháp",
                "villa pháp",
                "french colonial",
            )
        ):
            matches.remove("french_architecture")
    return matches


@dataclass(frozen=True)
class Strength:
    interest: str
    place_count: int
    lift: float


@dataclass
class DistrictProfiles:
    counts: Counter[str]
    strengths: dict[str, tuple[Strength, ...]]
    venues: dict[str, tuple[str, set[str]]]

    def reason(
        self, place_id: str | None, district: str | None, interests: Sequence[str]
    ) -> MatchReason | None:
        venue = self.venues.get(place_id)
        if interests and venue and (not district or venue[0] == district):
            district = venue[0]
            for strength in self.strengths.get(district, ()):
                if strength.interest in interests and strength.interest in venue[1]:
                    return MatchReason(interest=strength.interest, district=district)
        return None

    def affinities(self, districts: Sequence[str], interests: Sequence[str]) -> dict[str, int]:
        """One vote per supported interest for which this is a strongest selected district."""
        if not interests:
            return {}
        selected = {d.strip().casefold() for d in districts}
        candidates = [
            (d, s)
            for d, strengths in self.strengths.items()
            if d.casefold() in selected
            for s in strengths
            if s.interest in interests
        ]
        best = defaultdict(float)
        for _, strength in candidates:
            best[strength.interest] = max(best[strength.interest], strength.lift)
        winners = defaultdict(set)
        for district, s in candidates:
            if s.lift == best[s.interest]:
                winners[district].add(s.interest)
        return {
            pid: len(winners[d] & keys) for pid, (d, keys) in self.venues.items() if d in winners
        }


# Only columns affecting the profile identify its version. Changes to tags and closures
# invalidate the snapshot even when both the catalog size and the venue IDs stay the same.
def profiles_for(rows: Iterable[Mapping]) -> DistrictProfiles:
    def version_row(row):
        tags = row["tags"]
        if isinstance(tags, str):
            try:
                tags = json.loads(tags)
            except ValueError:
                tags = [tags]
        if isinstance(tags, str):
            tags = [tags]
        return (
            row["id"],
            row["district"],
            row["category"],
            row["name_vi"] or row["name"],
            tuple(tags or ()),
            row["description"] or "",
        )

    return _build_profiles(tuple(sorted(version_row(row) for row in rows if row["district"])))


@lru_cache(maxsize=4)
def _build_profiles(version: tuple) -> DistrictProfiles:
    counts = Counter()
    observed = defaultdict(Counter)
    city = Counter()
    venues = {}
    for pid, district, category, name, tags, description in version:
        keys = _venue_interests(category, name, tags, description)
        venues[pid] = (district, keys)
        counts[district] += 1
        observed[district].update(keys)
        city.update(keys)
    profiles = {}
    for district, frequencies in observed.items():
        strengths = []
        for key, n in frequencies.items():
            lift = (n / counts[district]) / (city[key] / len(version))
            editorial = key in EDITORIAL_STRENGTHS.get(district, ())
            if n >= _MIN_PLACES and ((editorial and lift >= 1) or lift >= _DATA_ONLY_LIFT):
                strengths.append(Strength(key, n, lift))
        profiles[district] = tuple(
            sorted(strengths, key=lambda s: (-s.lift, -s.place_count, s.interest))[:3]
        )
    return DistrictProfiles(counts, profiles, venues)


_active_profiles: ContextVar[DistrictProfiles | None] = ContextVar(
    "active_district_profiles", default=None
)


def remember_profiles(rows: Iterable[Mapping]) -> None:
    _active_profiles.set(profiles_for(rows))


@cache
def _reviewed_profiles() -> DistrictProfiles:
    return profiles_for(row for row in PLACES if row.get("is_active", True))


def current_profiles() -> DistrictProfiles:
    return _active_profiles.get() or _reviewed_profiles()

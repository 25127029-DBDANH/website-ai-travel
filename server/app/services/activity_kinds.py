"""Activity kinds for day-plan slots (T-206): one place maps the form codes to the catalog.

The form asks for one kind per activity slot. The backend turns each kind into catalog
`type_code` values (or display categories for rows without a type) and checks the
session against `best_times`. The client uses the same codes.
"""

from __future__ import annotations

import json
from typing import Any, Literal, get_args

ActivityKind = Literal[
    "any", "food", "sightseeing", "cafe", "dessert", "cinema", "shopping", "park", "fun", "night"
]
Session = Literal["morning", "afternoon", "evening"]

SESSIONS: tuple[Session, ...] = get_args(Session)
# Every kind except `any`, which means "the planner picks any non-meal place".
CONCRETE_KINDS: tuple[str, ...] = tuple(k for k in get_args(ActivityKind) if k != "any")

KIND_TYPE_CODES: dict[str, frozenset[str]] = {
    "food": frozenset({"eatery", "restaurant"}),
    "sightseeing": frozenset({"museum", "heritage", "religious", "attraction"}),
    "cafe": frozenset({"cafe"}),
    "dessert": frozenset({"dessert", "street_food"}),
    "cinema": frozenset({"cinema"}),
    "shopping": frozenset({"mall", "market", "bookstore", "specialty_street"}),
    "park": frozenset({"park"}),
    "fun": frozenset({"amusement", "karaoke"}),
    "night": frozenset({"live_music", "bar_pub", "walking_street", "theater"}),
}
# Rows not labelled with a type_code yet: raw catalog and display categories.
KIND_CATEGORIES: dict[str, frozenset[str]] = {
    "sightseeing": frozenset({"sightseeing", "culture", "attraction"}),
    "cafe": frozenset({"cafe"}),
    "shopping": frozenset({"shopping"}),
    "park": frozenset({"park", "nature"}),
    "night": frozenset({"nightlife"}),
}
KIND_SESSIONS: dict[str, frozenset[str]] = {"night": frozenset({"evening"})}
# best_times codes per session; "night" counts as evening.
SESSION_TIMES: dict[str, frozenset[str]] = {
    "morning": frozenset({"morning"}),
    "afternoon": frozenset({"afternoon"}),
    "evening": frozenset({"evening", "night"}),
}
_TYPE_TO_KIND = {code: kind for kind, codes in KIND_TYPE_CODES.items() for code in codes}
_CATEGORY_TO_KIND = {cat: kind for kind, cats in KIND_CATEGORIES.items() for cat in cats}


def _codes(value: Any) -> list[str]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except json.JSONDecodeError:
            return []
    return [v for v in value or [] if isinstance(v, str)]


def kind_of(place: Any) -> str | None:
    """The activity kind of a place, or None for unknown types."""
    type_code = getattr(place, "type_code", None)
    if type_code:
        return _TYPE_TO_KIND.get(type_code)
    return _CATEGORY_TO_KIND.get(str(getattr(place, "category", "") or "").casefold())


def kind_allows_session(kind: str, session: str) -> bool:
    return session in KIND_SESSIONS.get(kind, SESSIONS)


def session_ok(place: Any, session: str) -> bool:
    """A place suits a session by its best_times; rows without best_times stay eligible."""
    kind = kind_of(place)
    if kind and not kind_allows_session(kind, session):
        return False
    times = _codes(getattr(place, "best_times", None))
    return not times or bool(SESSION_TIMES[session].intersection(times))


def matches_kind(place: Any, kind: str) -> bool:
    """`any` takes every non-meal kind; the others take their own kind only."""
    found = kind_of(place)
    return found not in (None, "food") if kind == "any" else found == kind

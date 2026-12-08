"""Place taxonomy (place types, cuisines, dishes) loaded from `taxonomy.json`.

One source of truth for the codes used by the catalog columns `places.type_code`,
`places.cuisine_code`, `places.meal_roles`, `places.best_times` and `place_dishes`.
`catalog_row_errors()` is the shared check for catalog rows (seed and labelling tools).
`make_group_key()` is the only place that builds `places.group_key`.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from functools import lru_cache
from pathlib import Path
from typing import Any

TAXONOMY_PATH = Path(__file__).with_name("taxonomy.json")
MISSING_PART = "-"
SECTIONS = ("place_types", "cuisines", "dishes")


class TaxonomyError(ValueError):
    """Raised when taxonomy.json or a catalog row uses an unknown or invalid code."""


def _codes(entries: list[dict[str, Any]]) -> set[str]:
    return {entry.get("code") for entry in entries}


def taxonomy_errors(data: Mapping[str, Any]) -> list[str]:
    """Return every integrity problem of a taxonomy document (empty list when valid)."""
    errors: list[str] = []
    for section in SECTIONS:
        seen: set[str] = set()
        for entry in data.get(section) or []:
            code = entry.get("code")
            if not isinstance(code, str) or not code:
                errors.append(f"{section}: entry without code {entry!r}")
            elif code in seen:
                errors.append(f"{section}: duplicate code '{code}'")
            seen.add(code)
            if not entry.get("name_vi") or not entry.get("name_en"):
                errors.append(f"{section}: '{code}' needs name_vi and name_en")

    for section in ("place_types", "cuisines"):
        by_code = {entry.get("code"): entry for entry in data.get(section) or []}
        for code, entry in by_code.items():
            parent = entry.get("parent_code")
            if parent is None:
                continue
            if parent not in by_code:
                errors.append(f"{section}: '{code}' has unknown parent_code '{parent}'")
            elif by_code[parent].get("parent_code") is not None:
                errors.append(f"{section}: '{code}' is nested deeper than two levels")

    for entry in data.get("place_types") or []:
        is_leaf = entry.get("parent_code") is not None
        if is_leaf and not entry.get("legacy_category"):
            errors.append(f"place_types: '{entry.get('code')}' needs legacy_category")

    cuisine_codes = _codes(data.get("cuisines") or [])
    dish_codes = _codes(data.get("dishes") or [])
    meal_roles = set(data.get("meal_roles") or [])
    for entry in data.get("dishes") or []:
        code = entry.get("code")
        cuisine = entry.get("cuisine_code")
        if cuisine is not None and cuisine not in cuisine_codes:
            errors.append(f"dishes: '{code}' has unknown cuisine_code '{cuisine}'")
        roles = entry.get("meal_roles")
        if not isinstance(roles, list) or not roles:
            errors.append(f"dishes: '{code}' needs a non-empty meal_roles list")
        else:
            errors.extend(
                f"dishes: '{code}' has unknown meal_role '{role}'"
                for role in roles
                if role not in meal_roles
            )

    for form_value, target in (data.get("form_cuisine_map") or {}).items():
        errors.extend(
            f"form_cuisine_map: '{form_value}' points to unknown cuisine '{code}'"
            for code in target.get("cuisines") or []
            if code not in cuisine_codes
        )
        errors.extend(
            f"form_cuisine_map: '{form_value}' points to unknown dish '{code}'"
            for code in target.get("dishes") or []
            if code not in dish_codes
        )
        if not (target.get("cuisines") or target.get("dishes")):
            errors.append(f"form_cuisine_map: '{form_value}' maps to nothing")
    return errors


@lru_cache(maxsize=1)
def load_taxonomy() -> dict[str, Any]:
    """Load and validate taxonomy.json once per process. Treat the result as read-only."""
    data = json.loads(TAXONOMY_PATH.read_text(encoding="utf-8"))
    if errors := taxonomy_errors(data):
        raise TaxonomyError("Invalid taxonomy.json: " + "; ".join(errors))
    return data


def leaf_place_type_codes() -> set[str]:
    return {e["code"] for e in load_taxonomy()["place_types"] if e["parent_code"] is not None}


def cuisine_codes() -> set[str]:
    return _codes(load_taxonomy()["cuisines"])


def dish_codes() -> set[str]:
    return _codes(load_taxonomy()["dishes"])


def expand_cuisine(code: str) -> set[str]:
    """A parent cuisine also covers its children, e.g. 'vn' -> {'vn', 'vn_north', ...}."""
    return {code} | {
        entry["code"] for entry in load_taxonomy()["cuisines"] if entry["parent_code"] == code
    }


def make_group_key(
    district: str | None,
    type_code: str | None,
    cuisine_code: str | None,
    price_tier: str | None,
) -> str:
    """Build `district|type_code|cuisine_code|price_tier`; a missing part becomes '-'."""

    def part(value: Any) -> str:
        text = str(value).strip() if value is not None else ""
        return text.replace("|", "/") if text else MISSING_PART

    return "|".join(part(value) for value in (district, type_code, cuisine_code, price_tier))


def _code_list_errors(row: Mapping[str, Any], key: str, allowed: set[str]) -> list[str]:
    value = row.get(key)
    if value is None:
        return []
    if not isinstance(value, list):
        return [f"{key} must be a list, got {type(value).__name__}"]
    return [f"unknown {key} code '{code}'" for code in value if code not in allowed]


def catalog_row_errors(row: Mapping[str, Any]) -> list[str]:
    """Return problems with the taxonomy keys of one catalog row. Absent keys are fine."""
    taxonomy = load_taxonomy()
    errors: list[str] = []
    type_code = row.get("type_code")
    if type_code is not None and type_code not in leaf_place_type_codes():
        groups = {e["code"] for e in taxonomy["place_types"] if e["parent_code"] is None}
        reason = "is a group, use a specific type" if type_code in groups else "is unknown"
        errors.append(f"type_code '{type_code}' {reason}")
    cuisine = row.get("cuisine_code")
    if cuisine is not None and cuisine not in cuisine_codes():
        errors.append(f"cuisine_code '{cuisine}' is unknown")
    errors += _code_list_errors(row, "dishes", dish_codes())
    errors += _code_list_errors(row, "meal_roles", set(taxonomy["meal_roles"]))
    errors += _code_list_errors(row, "best_times", set(taxonomy["best_times"]))
    duration = row.get("duration_min")
    if duration is not None and (
        isinstance(duration, bool) or not isinstance(duration, int) or duration <= 0
    ):
        errors.append(f"duration_min must be a positive integer, got {duration!r}")
    brand = row.get("brand")
    if brand is not None and (not isinstance(brand, str) or not brand.strip()):
        errors.append(f"brand must be a non-empty string, got {brand!r}")
    return errors


def validate_catalog_row(row: Mapping[str, Any]) -> None:
    """Raise TaxonomyError naming the place when a catalog row uses invalid taxonomy codes."""
    if errors := catalog_row_errors(row):
        raise TaxonomyError(f"Catalog row '{row.get('name', '?')}': " + "; ".join(errors))

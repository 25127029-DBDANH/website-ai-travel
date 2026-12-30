"""Offline translations for outgoing API data. Never use this index for search or AI."""

import json
from functools import cache
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "db" / "place_descriptions.json"


@cache
def _descriptions():
    from app.db.hcmc_data import _PREVIOUS_NAMES, catalog_id

    index = json.loads(DATA.read_bytes())
    # Existing installations retain the original id when a catalog venue is renamed.
    for name, old_name in _PREVIOUS_NAMES.items():
        if entry := index.get(catalog_id(name)):
            index[catalog_id(old_name)] = entry
    return index


def lookup(place_id):
    return _descriptions().get(place_id) if isinstance(place_id, str) else None


def with_descriptions(place, language=None, *, id_field="place_id"):
    result = dict(place)
    result.pop("description_i18n", None)
    entry = lookup(result.get(id_field))
    if entry:
        result["description_i18n"] = entry
        if language:
            result["description"] = entry[language]
    return result

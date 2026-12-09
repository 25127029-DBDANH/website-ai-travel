"""T-167: place taxonomy, additive migration, idempotent seed and API compatibility."""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest
from sqlalchemy import func, inspect, select, text
from sqlalchemy.ext.asyncio import create_async_engine

from app.db import hcmc_data
from app.db.migrations import ensure_schema
from app.db.models import Base, Cuisine, Dish, Place, PlaceDish, PlaceType
from app.db.taxonomy import (
    TaxonomyError,
    catalog_row_errors,
    expand_cuisine,
    load_taxonomy,
    make_group_key,
    taxonomy_errors,
    validate_catalog_row,
)

NEW_PLACE_FIELDS = (
    "type_code",
    "cuisine_code",
    "brand",
    "duration_min",
    "group_key",
    "meal_roles",
    "best_times",
)
# client/src/lib/mealPlanning.js CUISINES, without "any".
FORM_CUISINES = {"vietnamese", "chinese", "asian", "western", "vegetarian", "seafood_hotpot"}
APPROVED_TYPES = {
    "food": {"restaurant", "eatery", "street_food", "dessert"},
    "drink": {"cafe", "tea_milk", "bar_pub"},
    "entertainment": {
        "cinema",
        "game_arcade",
        "karaoke",
        "live_music",
        "theater",
        "amusement",
        "walking_street",
    },
    "sightseeing": {"museum", "religious", "heritage", "park"},
    "shopping": {"market", "mall", "specialty_street", "bookstore"},
}
LEGACY_CATEGORIES = {"food", "cafe", "culture", "shopping", "entertainment", "park", "attraction"}


# --- taxonomy.json integrity ------------------------------------------------------------


def test_taxonomy_file_is_consistent():
    data = load_taxonomy()
    assert taxonomy_errors(data) == []

    for section in ("place_types", "cuisines", "dishes"):
        codes = [entry["code"] for entry in data[section]]
        assert len(codes) == len(set(codes)), section

    type_codes = {entry["code"] for entry in data["place_types"]}
    cuisine_codes = {entry["code"] for entry in data["cuisines"]}
    dish_codes = {entry["code"] for entry in data["dishes"]}
    for section, codes in (("place_types", type_codes), ("cuisines", cuisine_codes)):
        for entry in data[section]:
            assert entry["parent_code"] is None or entry["parent_code"] in codes
    for dish in data["dishes"]:
        assert dish["cuisine_code"] is None or dish["cuisine_code"] in cuisine_codes
        assert dish["meal_roles"] and set(dish["meal_roles"]) <= set(data["meal_roles"])

    assert set(data["form_cuisine_map"]) == FORM_CUISINES
    for target in data["form_cuisine_map"].values():
        assert set(target["cuisines"]) <= cuisine_codes
        assert set(target["dishes"]) <= dish_codes


def test_taxonomy_matches_approved_tree_and_enums():
    data = load_taxonomy()
    tree: dict[str, set[str]] = {}
    for entry in data["place_types"]:
        if entry["parent_code"] is None:
            tree.setdefault(entry["code"], set())
        else:
            tree.setdefault(entry["parent_code"], set()).add(entry["code"])
            assert entry["legacy_category"] in LEGACY_CATEGORIES
            assert entry["name_vi"] and entry["name_en"]
    assert tree == APPROVED_TYPES
    legacy = {e["code"]: e["legacy_category"] for e in data["place_types"] if e["parent_code"]}
    assert (legacy["cafe"], legacy["museum"], legacy["park"]) == ("cafe", "culture", "park")

    assert data["meal_roles"] == [
        "breakfast",
        "lunch",
        "dinner",
        "snack",
        "rest_stop",
        "main_activity",
    ]
    assert data["best_times"] == ["morning", "afternoon", "evening", "night"]
    dishes = {dish["code"]: dish for dish in data["dishes"]}
    assert len(dishes) == 13
    assert dishes["pho"]["meal_roles"] == ["breakfast", "lunch"]
    assert dishes["lau"]["meal_roles"] == ["dinner"]
    assert dishes["che_kem"]["meal_roles"] == ["snack"]
    assert data["form_cuisine_map"]["asian"]["cuisines"] == ["japanese", "korean", "thai"]
    assert data["form_cuisine_map"]["seafood_hotpot"] == {
        "cuisines": ["seafood"],
        "dishes": ["lau"],
    }
    assert expand_cuisine("vn") == {"vn", "vn_north", "vn_central", "vn_south"}
    assert expand_cuisine("chinese") == {"chinese", "cantonese", "hakka", "teochew"}


def test_taxonomy_errors_report_broken_references():
    data = copy.deepcopy(load_taxonomy())
    data["place_types"].append(dict(data["place_types"][1]))  # duplicate code
    data["cuisines"].append({"code": "x", "parent_code": "nowhere", "name_vi": "X", "name_en": "X"})
    data["dishes"][0]["meal_roles"] = ["brunch"]
    data["dishes"][1]["cuisine_code"] = "martian"
    data["form_cuisine_map"]["asian"]["cuisines"].append("klingon")
    errors = "\n".join(taxonomy_errors(data))
    for expected in ("duplicate code", "nowhere", "brunch", "martian", "klingon"):
        assert expected in errors


# --- catalog row validation and group_key --------------------------------------------------


def test_validate_catalog_row_accepts_full_and_empty_rows():
    validate_catalog_row({"name": "Bare"})
    validate_catalog_row(
        {
            "name": "Phở Hòa",
            "type_code": "eatery",
            "cuisine_code": "vn_south",
            "brand": "Phở Hòa",
            "duration_min": 45,
            "meal_roles": ["breakfast", "lunch"],
            "best_times": ["morning"],
            "dishes": ["pho"],
        }
    )


@pytest.mark.parametrize(
    ("row", "message"),
    [
        ({"type_code": "spaceport"}, "type_code 'spaceport' is unknown"),
        ({"type_code": "food"}, "is a group"),
        ({"cuisine_code": "martian"}, "cuisine_code 'martian'"),
        ({"dishes": ["pho", "caviar"]}, "unknown dishes code 'caviar'"),
        ({"dishes": "pho"}, "dishes must be a list"),
        ({"meal_roles": ["brunch"]}, "unknown meal_roles code 'brunch'"),
        ({"best_times": ["dawn"]}, "unknown best_times code 'dawn'"),
        ({"duration_min": 0}, "duration_min"),
        ({"duration_min": True}, "duration_min"),
    ],
)
def test_validate_catalog_row_rejects_unknown_codes(row, message):
    assert any(message in error for error in catalog_row_errors(row))
    with pytest.raises(TaxonomyError, match="Catalog row 'Quán thử'"):
        validate_catalog_row({"name": "Quán thử", **row})


def test_group_key_full_and_missing_parts():
    assert make_group_key("Quận 1", "eatery", "vn_south", "re") == "Quận 1|eatery|vn_south|re"
    assert make_group_key("Quận 3", "cafe", None, None) == "Quận 3|cafe|-|-"
    assert make_group_key(" Quận 5 ", "", "  ", "vua") == "Quận 5|-|-|vua"
    assert make_group_key(None, None, None, None) == "-|-|-|-"


def test_real_catalog_rows_have_valid_type_code_and_group_key():
    # T-171b: since T-171 every catalog row is labelled, so group_key names its type.
    leaves = {t["code"] for t in load_taxonomy()["place_types"] if t["parent_code"]}
    assert len(hcmc_data.PLACES) == 1212
    for row in hcmc_data.PLACES:
        assert row["type_code"] in leaves, row["name"]
        assert row["group_key"] == make_group_key(
            row["district"], row["type_code"], row["cuisine_code"], row["price_tier"]
        )
        assert row["group_key"].split("|")[1] != "-", row["name"]


def test_committed_catalog_has_no_unlabelled_rows():
    """Guard (T-171b): a crawl merge must not leave rows without type_code in the catalog."""
    raw = json.loads(hcmc_data.CATALOG_PATH.read_text(encoding="utf-8"))
    missing = [row["name"] for row in raw if not row.get("type_code")]
    assert not missing, f"Chạy classify_places.py để gán nhãn: {missing[:5]}"


def _catalog_row(name: str, **extra) -> dict:
    return {
        "name": name,
        "name_vi": name,
        "district": "Quận 1",
        "category": "food",
        "price_tier": "re",
        "price_text": "₫20–50K",
        "source_url": f"https://www.google.com/maps/place/{name}",
        "address": "1 Test Street",
        "latitude": 10.77,
        "longitude": 106.69,
        "is_indoor": True,
        "open_time": "06:00",
        "close_time": "22:00",
        "opening_hours": ["Monday, 6 AM to 10 PM"],
        "entry_fee_vnd": 50000,
        "average_rating": 4.5,
        "description": "Fixture",
        "tags": ["phở"],
        "photo_urls": ["/images/places/fixture.webp"],
        **extra,
    }


def _write_catalog(path: Path, rows: list[dict]) -> Path:
    path.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
    return path


def test_load_catalog_reads_new_keys_and_defaults_to_none(tmp_path):
    labelled = _catalog_row(
        "Phở Fixture",
        type_code="eatery",
        cuisine_code="vn_north",
        brand="Phở Fixture",
        duration_min=40,
        meal_roles=["breakfast", "lunch"],
        best_times=["morning"],
        dishes=["pho"],
    )
    rows = hcmc_data._load_catalog(
        _write_catalog(tmp_path / "c.json", [labelled, _catalog_row("Quán trống")])
    )
    full, bare = rows
    assert full["type_code"] == "eatery" and full["cuisine_code"] == "vn_north"
    assert full["brand"] == "Phở Fixture" and full["duration_min"] == 40
    assert json.loads(full["meal_roles"]) == ["breakfast", "lunch"]
    assert json.loads(full["best_times"]) == ["morning"]
    assert full["dishes"] == ["pho"]
    assert full["group_key"] == "Quận 1|eatery|vn_north|re"
    assert all(bare[field] is None for field in NEW_PLACE_FIELDS if field != "group_key")
    assert bare["dishes"] is None
    assert bare["group_key"] == "Quận 1|-|-|re"


def test_load_catalog_rejects_unknown_code(tmp_path):
    path = _write_catalog(tmp_path / "c.json", [_catalog_row("Sai mã", type_code="spaceport")])
    with pytest.raises(TaxonomyError, match="Sai mã"):
        hcmc_data._load_catalog(path)


# --- migration on a legacy SQLite database -------------------------------------------------


async def test_migration_adds_columns_to_legacy_sqlite_and_is_idempotent(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'legacy.db'}")
    try:
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    "CREATE TABLE places (id VARCHAR(36) PRIMARY KEY, name VARCHAR(200) NOT NULL,"
                    " name_vi VARCHAR(200), address TEXT NOT NULL, district VARCHAR(60) NOT NULL,"
                    " latitude FLOAT NOT NULL, longitude FLOAT NOT NULL,"
                    " category VARCHAR(60) NOT NULL, is_indoor BOOLEAN NOT NULL,"
                    " open_time VARCHAR(10), close_time VARCHAR(10),"
                    " entry_fee_vnd INTEGER NOT NULL, average_rating FLOAT,"
                    " google_place_id VARCHAR(100), photo_url TEXT, description TEXT,"
                    " tags TEXT NOT NULL, is_active BOOLEAN NOT NULL, created_at DATETIME)"
                )
            )
            await conn.execute(
                text(
                    "INSERT INTO places (id, name, address, district, latitude, longitude,"
                    " category, is_indoor, entry_fee_vnd, tags, is_active) VALUES"
                    " ('legacy-1', 'Legacy', 'Old', 'Quận 1', 10.7, 106.7, 'food', 1, 0, '[]', 1)"
                )
            )

        for _ in range(2):  # second run must be a no-op
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
                await ensure_schema(conn)

        async with engine.connect() as conn:

            def snapshot(sync_conn):
                inspector = inspect(sync_conn)
                return (
                    {column["name"] for column in inspector.get_columns("places")},
                    {index["name"] for index in inspector.get_indexes("places")},
                    set(inspector.get_table_names()),
                )

            columns, indexes, tables = await conn.run_sync(snapshot)
            row = (
                await conn.execute(
                    text("SELECT type_code, group_key, meal_roles FROM places WHERE id='legacy-1'")
                )
            ).one()
        assert set(NEW_PLACE_FIELDS) <= columns
        assert {"ix_places_group_key", "ix_places_type_code"} <= indexes
        assert {"place_types", "cuisines", "dishes", "place_dishes"} <= tables
        assert tuple(row) == (None, None, None)
    finally:
        await engine.dispose()


# --- seed -----------------------------------------------------------------------------------


async def _count(session, model) -> int:
    return await session.scalar(select(func.count()).select_from(model))


async def test_seed_taxonomy_twice_does_not_duplicate(test_database):
    _, sessions = test_database
    data = load_taxonomy()
    async with sessions() as session:
        await hcmc_data.seed_taxonomy(session)
        await session.commit()
        await hcmc_data.seed_taxonomy(session)
        await session.commit()
        assert await _count(session, PlaceType) == len(data["place_types"])
        assert await _count(session, Cuisine) == len(data["cuisines"])
        assert await _count(session, Dish) == len(data["dishes"])

        pho = await session.get(Dish, "pho")
        assert json.loads(pho.meal_roles) == ["breakfast", "lunch"]
        museum = await session.get(PlaceType, "museum")
        assert (museum.parent_code, museum.legacy_category) == ("sightseeing", "culture")

        museum.name_vi = "Đã sửa tay"
        await session.commit()
        await hcmc_data.seed_taxonomy(session)
        await session.commit()
        assert (await session.get(PlaceType, "museum")).name_vi == "Bảo tàng"
        assert await _count(session, PlaceType) == len(data["place_types"])


async def test_seed_places_writes_taxonomy_columns_and_place_dishes(
    test_database, tmp_path, monkeypatch
):
    _, sessions = test_database
    path = tmp_path / "c.json"
    labelled = _catalog_row(
        "Phở Fixture",
        type_code="eatery",
        cuisine_code="vn",
        meal_roles=["breakfast"],
        dishes=["pho", "bun"],
    )
    monkeypatch.setattr(
        hcmc_data, "PLACES", hcmc_data._load_catalog(_write_catalog(path, [labelled]))
    )
    async with sessions() as session:
        await hcmc_data.seed_places(session)
        await hcmc_data.seed_places(session)
        place = (await session.scalars(select(Place))).one()
        assert (place.type_code, place.cuisine_code) == ("eatery", "vn")
        assert place.group_key == "Quận 1|eatery|vn|re"
        assert place.to_dict()["meal_roles"] == ["breakfast"]
        dishes = (await session.scalars(select(PlaceDish.dish_code))).all()
        assert sorted(dishes) == ["bun", "pho"]
        assert await _count(session, PlaceType) == len(load_taxonomy()["place_types"])

    relabelled = {**labelled, "dishes": ["pho", "com"], "type_code": "restaurant"}
    monkeypatch.setattr(
        hcmc_data, "PLACES", hcmc_data._load_catalog(_write_catalog(path, [relabelled]))
    )
    async with sessions() as session:
        await hcmc_data.seed_places(session)
        place = (await session.scalars(select(Place))).one()
        assert place.group_key == "Quận 1|restaurant|vn|re"
        dishes = (await session.scalars(select(PlaceDish.dish_code))).all()
        assert sorted(dishes) == ["com", "pho"]


# --- API compatibility ----------------------------------------------------------------------

OLD_DETAIL_FIELDS = {
    "id",
    "name",
    "name_vi",
    "name_en",
    "address",
    "district",
    "latitude",
    "longitude",
    "category",
    "is_indoor",
    "open_time",
    "close_time",
    "opening_hours",
    "entry_fee_vnd",
    "price_tier",
    "price_text",
    "average_rating",
    "google_place_id",
    "photo_url",
    "photo_is_generic",
    "source_url",
    "verified_at",
    "photo",
    "photos",
    "description",
    "tags",
    "is_active",
}


async def test_place_detail_keeps_old_fields_and_adds_null_taxonomy(client, test_database):
    _, sessions = test_database
    place = Place(
        name="Fixture Museum",
        address="1 Test Street",
        district="Quận 1",
        latitude=10.77,
        longitude=106.69,
        category="culture",
    )
    async with sessions() as session:
        session.add(place)
        await session.commit()

    response = await client.get(f"/api/v1/places/{place.id}")
    assert response.status_code == 200
    body = response.json()
    assert OLD_DETAIL_FIELDS <= body.keys()
    assert body["category"] == "culture"
    assert {field: body[field] for field in NEW_PLACE_FIELDS} == dict.fromkeys(NEW_PLACE_FIELDS)


def test_place_response_keeps_taxonomy_out_of_output_and_schemas():
    from app.api.v1.endpoints.ai import _to_place_response
    from app.schemas.ai import ItineraryPlanResponse, PlaceResponse

    row = {
        "id": "p1",
        "name": "Fixture",
        "category": "food",
        "average_rating": 4.5,
        "type_code": "eatery",
        "group_key": "Quận 1|eatery|-|re",
        "meal_roles": ["lunch"],
    }
    place = _to_place_response(row)
    assert (place.type_code, place.group_key, place.meal_roles) == (
        "eatery",
        "Quận 1|eatery|-|re",
        ["lunch"],
    )
    assert place.cuisine_code is None and place.best_times is None
    dumped = place.model_dump(mode="json")
    schema = json.dumps(
        [PlaceResponse.model_json_schema(), ItineraryPlanResponse.model_json_schema()]
    )
    for field in NEW_PLACE_FIELDS:
        assert field not in dumped
        assert f'"{field}"' not in schema

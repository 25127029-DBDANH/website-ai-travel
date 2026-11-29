"""Tests for multi-photo support (Place.photos JSON), price_tier, migration, and API output."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.db.migrations import ensure_schema
from app.db.models import Place

BASE = "/api/v1/places"


def _make_place(**overrides: Any) -> Place:
    defaults: dict[str, Any] = {
        "name": "Saigon Coffee Spot",
        "name_vi": "Quán Cà Phê Sài Gòn",
        "address": "10 Đồng Khởi, Quận 1",
        "district": "Quận 1",
        "latitude": 10.7765,
        "longitude": 106.7019,
        "category": "cafe",
        "is_indoor": True,
        "entry_fee_vnd": 65000,
    }
    defaults.update(overrides)
    return Place(**defaults)


def test_place_photos_list_and_to_dict_with_multiple_photos() -> None:
    raw_photos = [
        {
            "url": "/images/places/spot-1.webp",
            "source": "Google Maps",
            "source_url": "https://maps.google.com/photo/1",
        },
        {
            "url": "/images/places/spot-2.webp",
            "source_url": "https://maps.google.com/photo/2",
        },
        {
            "url": " /images/places/spot-3.webp ",
            "source": "Wikimedia Commons",
            "source_url": None,
        },
        {
            "url": "/images/places/spot-4.webp",
            "source": "",
            "source_url": "",
        },
    ]
    place = _make_place(
        photo_url="/images/places/legacy.webp",
        photo_source_url="https://maps.google.com/legacy",
        photos=json.dumps(raw_photos),
        price_tier="vua",
    )

    expected = [
        {
            "url": "/images/places/spot-1.webp",
            "source": "Google Maps",
            "source_url": "https://maps.google.com/photo/1",
        },
        {
            "url": "/images/places/spot-2.webp",
            "source": "Google Maps",
            "source_url": "https://maps.google.com/photo/2",
        },
        {
            "url": "/images/places/spot-3.webp",
            "source": "Wikimedia Commons",
            "source_url": None,
        },
        {
            "url": "/images/places/spot-4.webp",
            "source": "Google Maps",
            "source_url": None,
        },
    ]

    assert place.photos_list() == expected
    data = place.to_dict()
    assert data["photos"] == expected
    assert data["photo"] == expected[0]
    assert data["price_tier"] == "vua"


@pytest.mark.parametrize("photos_value", [None, "", "[]"])
def test_place_photos_backward_compatible_with_legacy_single_photo(
    photos_value: str | None,
) -> None:
    place = _make_place(
        photo_url="/images/places/ben-thanh.webp",
        photo_source_url="https://www.google.com/maps/place/ben-thanh",
        photos=photos_value,
    )

    expected_photo = {
        "url": "/images/places/ben-thanh.webp",
        "source": "Google Maps",
        "source_url": "https://www.google.com/maps/place/ben-thanh",
    }
    assert place.photos_list() == [expected_photo]
    data = place.to_dict()
    assert data["photo"] == expected_photo
    assert data["photos"] == [expected_photo]


@pytest.mark.parametrize(
    ("photo_url", "photo_source_url", "photos_value"),
    [
        (None, None, None),
        (None, None, "[]"),
        ("/images/places/only-url.webp", None, "[]"),
        (None, "https://www.google.com/maps/place/only-source", "[]"),
        ("   ", "https://www.google.com/maps/place/blank-url", None),
        ("/images/places/blank-source.webp", "   ", None),
    ],
)
def test_place_without_complete_photo_returns_none_and_empty_list(
    photo_url: str | None,
    photo_source_url: str | None,
    photos_value: str | None,
) -> None:
    place = _make_place(
        photo_url=photo_url,
        photo_source_url=photo_source_url,
        photos=photos_value,
    )
    assert place.photos_list() == []
    data = place.to_dict()
    assert data["photo"] is None
    assert data["photos"] == []


@pytest.mark.parametrize(
    "bad_json",
    [
        "{not-valid-json",
        '{"url": "/images/places/not-a-list.webp"}',
        "123",
        '"plain-string"',
    ],
)
def test_place_photos_handles_corrupt_or_non_list_json_safely(bad_json: str) -> None:
    place = _make_place(photos=bad_json)
    assert place.photos_list() == []
    data = place.to_dict()
    assert data["photo"] is None
    assert data["photos"] == []


def test_place_photos_skips_invalid_entries_and_keeps_valid_ones() -> None:
    mixed_entries = [
        "not-a-dict",
        123,
        None,
        {},
        {"url": ""},
        {"url": "   ", "source_url": "https://maps.google.com/blank"},
        {"url": 42, "source_url": "https://maps.google.com/int"},
        {
            "url": "/images/places/valid-1.webp",
            "source_url": "https://maps.google.com/valid-1",
        },
        {
            "url": "/images/places/valid-2.webp",
            "source": "Editorial",
            "source_url": 999,
        },
    ]
    place = _make_place(photos=json.dumps(mixed_entries))
    expected = [
        {
            "url": "/images/places/valid-1.webp",
            "source": "Google Maps",
            "source_url": "https://maps.google.com/valid-1",
        },
        {
            "url": "/images/places/valid-2.webp",
            "source": "Editorial",
            "source_url": None,
        },
    ]
    assert place.photos_list() == expected
    data = place.to_dict()
    assert data["photos"] == expected
    assert data["photo"] == expected[0]


def test_place_photos_all_invalid_entries_falls_back_to_legacy_photo() -> None:
    place = _make_place(
        photo_url="/images/places/fallback.webp",
        photo_source_url="https://maps.google.com/fallback",
        photos=json.dumps([{"url": ""}, "bad"]),
    )
    expected = {
        "url": "/images/places/fallback.webp",
        "source": "Google Maps",
        "source_url": "https://maps.google.com/fallback",
    }
    assert place.photos_list() == [expected]
    assert place.to_dict()["photo"] == expected


@pytest.mark.parametrize("tier", ["re", "vua", "cao", None])
def test_place_price_tier_in_to_dict(tier: str | None) -> None:
    place = _make_place(price_tier=tier)
    assert place.to_dict()["price_tier"] == tier


@pytest.mark.asyncio
async def test_ensure_schema_migrates_legacy_places_photos_and_price_tier_idempotently(
    tmp_path: Path,
) -> None:
    db_file = tmp_path / "legacy_photos_migration.db"
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{db_file}",
        connect_args={"check_same_thread": False},
    )
    try:
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    """
                    CREATE TABLE places (
                        id VARCHAR(36) PRIMARY KEY,
                        name VARCHAR(200) NOT NULL,
                        name_vi VARCHAR(200),
                        address TEXT NOT NULL,
                        district VARCHAR(60) NOT NULL,
                        latitude FLOAT NOT NULL,
                        longitude FLOAT NOT NULL,
                        category VARCHAR(60) NOT NULL,
                        is_indoor BOOLEAN NOT NULL,
                        open_time VARCHAR(10),
                        close_time VARCHAR(10),
                        entry_fee_vnd INTEGER NOT NULL,
                        average_rating FLOAT,
                        google_place_id VARCHAR(100),
                        photo_url TEXT,
                        photo_is_generic BOOLEAN NOT NULL DEFAULT TRUE,
                        source_url TEXT,
                        photo_source_url TEXT,
                        verified_at VARCHAR(10),
                        description TEXT,
                        tags TEXT NOT NULL,
                        is_active BOOLEAN NOT NULL,
                        created_at DATETIME
                    )
                    """
                )
            )
            await conn.execute(
                text(
                    """
                    INSERT INTO places (
                        id, name, address, district, latitude, longitude,
                        category, is_indoor, entry_fee_vnd, photo_url,
                        photo_source_url, tags, is_active
                    ) VALUES (
                        'legacy-p1', 'Legacy Spot', '1 Lê Lợi', 'Quận 1',
                        10.772, 106.698, 'attraction', 0, 0,
                        '/images/places/legacy.webp',
                        'https://maps.google.com/legacy', '[]', 1
                    )
                    """
                )
            )

        async with engine.begin() as conn:
            before_cols = await conn.run_sync(
                lambda sc: {c["name"] for c in inspect(sc).get_columns("places")}
            )
            assert "photos" not in before_cols
            assert "price_tier" not in before_cols

            await ensure_schema(conn)
            await ensure_schema(conn)  # verify idempotency

            after_cols = await conn.run_sync(
                lambda sc: {c["name"] for c in inspect(sc).get_columns("places")}
            )
            assert {"photos", "price_tier"} <= after_cols

            row = (
                await conn.execute(
                    text("SELECT photos, price_tier FROM places WHERE id = 'legacy-p1'")
                )
            ).one()
            assert row == (None, None)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_places_api_endpoints_return_photos_photo_and_price_tier(
    client: httpx.AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    _, session_factory = test_database

    multi_photos = [
        {
            "url": "/images/places/multi-1.webp",
            "source": "Google Maps",
            "source_url": "https://maps.google.com/multi/1",
        },
        {
            "url": "/images/places/multi-2.webp",
            "source": "Google Maps",
            "source_url": "https://maps.google.com/multi/2",
        },
        {
            "url": "/images/places/multi-3.webp",
            "source": "Google Maps",
            "source_url": "https://maps.google.com/multi/3",
        },
    ]

    multi_place = _make_place(
        name="MultiPhoto Gallery",
        name_vi="Phòng Tranh Nhiều Ảnh",
        latitude=10.7765,
        longitude=106.7019,
        category="culture",
        photo_url="/images/places/multi-1.webp",
        photo_source_url="https://maps.google.com/multi/1",
        photos=json.dumps(multi_photos),
        price_tier="cao",
    )
    legacy_place = _make_place(
        name="MultiPhoto Legacy Cafe",
        name_vi="Cà Phê Một Ảnh",
        latitude=10.7770,
        longitude=106.7022,
        category="cafe",
        photo_url="/images/places/legacy-cafe.webp",
        photo_source_url="https://maps.google.com/legacy-cafe",
        photos=None,
        price_tier="re",
    )
    empty_place = _make_place(
        name="MultiPhoto Empty Park",
        name_vi="Công Viên Chưa Có Ảnh",
        latitude=10.7775,
        longitude=106.7025,
        category="park",
        is_indoor=False,
        entry_fee_vnd=0,
        photo_url=None,
        photo_source_url=None,
        photos="[]",
        price_tier=None,
    )

    async with session_factory() as session:
        session.add_all([multi_place, legacy_place, empty_place])
        await session.commit()

    expected_legacy_photo = {
        "url": "/images/places/legacy-cafe.webp",
        "source": "Google Maps",
        "source_url": "https://maps.google.com/legacy-cafe",
    }

    # 1. GET /api/v1/places/{id}
    resp_multi = await client.get(f"{BASE}/{multi_place.id}")
    assert resp_multi.status_code == 200
    body_multi = resp_multi.json()
    assert body_multi["photos"] == multi_photos
    assert body_multi["photo"] == multi_photos[0]
    assert body_multi["price_tier"] == "cao"

    resp_legacy = await client.get(f"{BASE}/{legacy_place.id}")
    assert resp_legacy.status_code == 200
    body_legacy = resp_legacy.json()
    assert body_legacy["photos"] == [expected_legacy_photo]
    assert body_legacy["photo"] == expected_legacy_photo
    assert body_legacy["price_tier"] == "re"

    resp_empty = await client.get(f"{BASE}/{empty_place.id}")
    assert resp_empty.status_code == 200
    body_empty = resp_empty.json()
    assert body_empty["photos"] == []
    assert body_empty["photo"] is None
    assert body_empty["price_tier"] is None

    # 2. GET /api/v1/places/search & GET /api/v1/places/nearby
    for path in (
        "search?q=MultiPhoto",
        "nearby?lat=10.7768&lng=106.7021&radius_km=2.0",
    ):
        resp = await client.get(f"{BASE}/{path}")
        assert resp.status_code == 200, resp.text
        by_id = {item["id"]: item for item in resp.json()["results"]}
        assert {multi_place.id, legacy_place.id, empty_place.id} <= set(by_id)

        assert by_id[multi_place.id]["photos"] == multi_photos
        assert by_id[multi_place.id]["photo"] == multi_photos[0]
        assert by_id[multi_place.id]["price_tier"] == "cao"

        assert by_id[legacy_place.id]["photos"] == [expected_legacy_photo]
        assert by_id[legacy_place.id]["photo"] == expected_legacy_photo
        assert by_id[legacy_place.id]["price_tier"] == "re"

        assert by_id[empty_place.id]["photos"] == []
        assert by_id[empty_place.id]["photo"] is None
        assert by_id[empty_place.id]["price_tier"] is None

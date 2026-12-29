"""
test_places.py — Automated tests for Places ORM models, dataset & service logic.
Author  : Ngô Tấn Đạt (Member 3 — Places & Interactive Map)
"""

from __future__ import annotations

import json
import re
from collections import Counter
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.hcmc_data import PLACES
from app.utils.time import utc_now


def test_places_count_and_distribution():
    assert len(PLACES) == 1212
    assert Counter(p["district"] for p in PLACES) == {
        "Quận 1": 245,
        "Quận 3": 167,
        "Quận 5": 168,
        "Quận 10": 209,
        "Quận 11": 96,
        "Bình Thạnh": 171,
        "Thủ Đức": 156,
    }


def test_catalog_names_unique():
    """T-199: Place.id = uuid5(name); a repeated name makes seed_places fail (UNIQUE places.id)."""
    names = Counter(p["name"] for p in PLACES)
    assert not [n for n, k in names.items() if k > 1]


def test_places_required_fields():
    """Verify required fields, coordinates, opening hours, and photo URLs."""
    categories = {"attraction", "culture", "food", "cafe", "shopping", "park", "entertainment"}
    seen_urls = set()

    for p in PLACES:
        assert p["name"], "Place name is required"
        assert p["address"], f"Address missing for {p['name']}"
        assert p["district"], f"District missing for {p['name']}"
        assert 10.0 <= p["latitude"] <= 11.5, f"Invalid latitude for {p['name']}: {p['latitude']}"
        assert 106.0 <= p["longitude"] <= 107.5, (
            f"Invalid longitude for {p['name']}: {p['longitude']}"
        )
        assert p["category"] in categories, f"Invalid category for {p['name']}: {p['category']}"
        assert isinstance(p["is_indoor"], bool), f"is_indoor must be bool for {p['name']}"
        assert bool(p["open_time"]) == bool(p["close_time"])
        if p["open_time"]:
            assert p["hours_text"]
            for field in ("open_time", "close_time"):
                assert re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", p[field])
        assert p["name_en"] and p["name_vi"] and p["price_text"]
        assert p["price_tier"] in {"re", "vua", "cao"}
        cost = p["entry_fee_vnd"]
        bounds = {"re": (0, 100_000), "vua": (100_001, 300_000), "cao": (300_001, float("inf"))}
        minimum, maximum = bounds[p["price_tier"]]
        assert minimum <= cost <= maximum
        photos = json.loads(p["photos"])
        assert 0 <= len(photos) <= 6
        assert len({photo["url"] for photo in photos}) == len(photos)
        assert p["photo_url"] == (photos[0]["url"] if photos else None)
        assert p["photo_is_generic"] is False
        assert p["source_url"].startswith("https://www.google.com/maps/place/")
        for photo in photos:
            if photo["url"].startswith("/images/places/"):
                assert photo["source"] == "Wikimedia Commons"
                assert photo["source_url"].startswith("https://commons.wikimedia.org/")
                assert photo.get("author") and photo.get("license")
                assert str(photo.get("license_url") or "").startswith("https://")
            else:
                assert photo["url"].startswith("https://")
                assert photo["source"] == "Google Maps"
                assert photo["source_url"] == p["source_url"]
            assert photo["url"] not in seen_urls
            seen_urls.add(photo["url"])
        assert p["tags"] and p["tags"].startswith("["), f"Tags must be JSON string for {p['name']}"

    names = [p["name"] for p in PLACES]
    assert len(names) == len(set(names)), "Duplicate place names found in PLACES"
    for p in (place for place in PLACES if place["district"] == "Quận 3"):
        assert not re.search(r"(?<!\d)Quận 1(?!\d)", p["address"]), (
            f"Quận 3 entry {p['name']} has Quận 1 address: {p['address']}"
        )


def test_places_food_and_cafe_realistic_data():
    """Ensure all food & cafe spots have realistic non-zero costs and proper indoor flags."""
    outdoor_keywords = (
        "chợ đêm",
        "vỉa hè",
        "xe đẩy",
        "lộ thiên",
        "công viên",
        "bờ kè",
        "lề đường",
    )
    for p in PLACES:
        if p["category"] in ("food", "cafe"):
            assert p["entry_fee_vnd"] > 0, (
                f"{p['name']} ({p['category']}) must have realistic price > 0 VND, not free"
            )
            lower_context = f"{p['name']} {p['name_vi']} {p['description']}".lower()
            if not any(kw in lower_context for kw in outdoor_keywords):
                assert p["is_indoor"] is True, (
                    f"{p['name']} ({p['category']}) is a shop and must have is_indoor=True"
                )


def test_reviewed_catalog_applies_director_decisions():
    by_name = {p["name"]: p for p in PLACES}
    opera = by_name["HCMC Opera House"]
    assert opera["price_text"] == "Ngắm bên ngoài miễn phí · xem show ~700k+"
    assert opera["entry_fee_vnd"] == 0
    assert (opera["latitude"], opera["longitude"]) == (10.7766128, 106.7031715)
    assert by_name["A Little - Cafe And More"]["name_vi"] == "A Little - Cafe And More"
    assert "Moon Maison Cafe" not in by_name
    for name, tier in {
        "HCMC Opera House": "re",
        "Tomatito Saigon": "cao",
        "The Long at Times Square": "cao",
        "Nhà hàng Việt Phố": "cao",
        "YEN Sushi & Sake Pub": "cao",
        "Cafe Central Pasteur": "vua",
        "Nhà hàng Hai Lúa": "vua",
        "Quán Ốc 379": "vua",
        "Đông Giang Quán": "vua",
        "Hào Huê Quán": "vua",
        "Karaoke Rome": "vua",
    }.items():
        assert by_name[name]["price_tier"] == tier
    # Google photo links expire and are refreshed daily, so only their shape is stable.
    for name in ("Hào Huê Quán", "Karaoke Rome"):
        assert all(ph["url"].startswith("https://") for ph in json.loads(by_name[name]["photos"]))
    assert by_name["Pho Hoa Pasteur"]["district"] == "Quận 3"
    assert by_name["Pho Hoa Pasteur"]["open_time"] == "05:30"
    assert by_name["Pho Hoa Pasteur"]["close_time"] == "22:30"
    assert by_name["Banh Xeo 46A"]["district"] == "Quận 1"

    assert opera["photo_url"] == "/images/places/nha-hat-thanh-pho-ho-chi-minh-1.jpg"
    assert not {
        "Vua Bít Tết Tawaza 台灣仔牛排",
        "The August coffee and poshtel",
        "Sân vận động Phú Thọ",
        "Đồng Hồ Hải Triều",
        "Chợ Phùng Hưng",
    }.intersection(by_name)


def test_place_model_to_dict_includes_photo_is_generic():
    """Verify Place ORM model includes photo_is_generic in to_dict() output."""
    from app.db.models import Place

    place = Place(
        name="Test Place",
        name_vi="Địa điểm Test",
        address="123 Test St",
        district="Quận 1",
        latitude=10.77,
        longitude=106.70,
        category="attraction",
        is_indoor=True,
        open_time="08:00",
        close_time="17:00",
        entry_fee_vnd=50000,
        average_rating=4.5,
        photo_url="/images/notre-dame.jpg",
        photo_is_generic=False,
    )
    d = place.to_dict()
    assert d["photo_is_generic"] is False


def test_haversine_distance():
    """Verify Haversine distance calculation and boundary clamping."""
    from app.services.places_service import _haversine_distance_km

    # Distance between Ben Thanh Market (10.7725, 106.6980) and Notre Dame (10.7798, 106.6990)
    d = _haversine_distance_km(10.7725, 106.6980, 10.7798, 106.6990)
    assert 0.7 <= d <= 1.0, f"Expected ~0.8 km, got {d}"

    # Distance to self must be 0.0 without precision error
    d_self = _haversine_distance_km(10.7725, 106.6980, 10.7725, 106.6980)
    assert d_self == 0.0


def test_place_cache_ttl():
    """Verify PlaceCache TTL calculation and expiration check."""
    from app.db.models import PlaceCache

    entry = PlaceCache.create_entry("ChIJ_test123", {"rating": 4.8}, ttl_days=7)
    assert not entry.is_expired()
    assert entry.to_data()["rating"] == 4.8

    # Simulate expired entry
    entry.expires_at = utc_now() - timedelta(minutes=1)
    assert entry.is_expired()


@pytest.mark.asyncio
async def test_legacy_schema_migration_and_seed_upsert(tmp_path: Path) -> None:
    """
    Ensure ensure_schema() adds places.photo_is_generic cleanly on legacy DBs,
    seed_places() updates existing records by name while preserving primary keys,
    and search_places() succeeds without 500 OperationalError.
    """
    from sqlalchemy import inspect, text
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.db.hcmc_data import seed_places
    from app.db.migrations import ensure_schema
    from app.services.places_service import count_places, search_places

    db_file = tmp_path / "legacy_places.db"
    legacy_engine = create_async_engine(
        f"sqlite+aiosqlite:///{db_file}",
        connect_args={"check_same_thread": False},
    )
    session_factory = async_sessionmaker(legacy_engine, expire_on_commit=False)

    try:
        async with legacy_engine.begin() as conn:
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
                        id, name, name_vi, address, district, latitude, longitude,
                        category, is_indoor, open_time, close_time, entry_fee_vnd,
                        average_rating, photo_url, description, tags, is_active
                    ) VALUES
                    (
                        'legacy-opera', 'HCMC Opera House', 'Nhà hát Thành phố',
                        '26 Le Thi Rieng', 'Quận 1', 10.768, 106.6919,
                        'food', 0, '14:30', '23:30', 0,
                        4.5, '/images/old.jpg', 'Old desc', '[]', 1
                    ),
                    (
                        'legacy-bt-old', 'Ben Thanh Market Food Area', 'Khu Ẩm Thực Chợ Bến Thành',
                        'Lê Lợi, Quận 1', 'Quận 1', 10.7726, 106.6982,
                        'food', 1, '06:00', '18:00', 0,
                        4.1, 'https://images.unsplash.com/photo-1626132627393-83f4a9f0dfa8',
                        'Old stall', '[]', 1
                    ),
                    (
                        'legacy-pp-old', 'Pho Pasteur Q3', 'Phở Pasteur',
                        '260C Pasteur, Quận 3', 'Quận 3', 10.7871, 106.6892,
                        'food', 1, '06:00', '22:00', 0,
                        4.4, 'https://images.unsplash.com/photo-1555396273-367ea4eb4db5',
                        'Old pho', '[]', 1
                    )
                    """
                )
            )

        async with legacy_engine.begin() as conn:
            await ensure_schema(conn)
            await ensure_schema(conn)  # verify idempotency
            cols = await conn.run_sync(
                lambda sc: {c["name"] for c in inspect(sc).get_columns("places")}
            )
            assert "photo_is_generic" in cols
            default_flag = (
                await conn.execute(
                    text("SELECT photo_is_generic FROM places WHERE id = 'legacy-opera'")
                )
            ).scalar_one()
            assert bool(default_flag) is True

        async with session_factory() as session:
            await seed_places(session=session)
            # Run a second time to verify idempotency when no rows need updating
            await seed_places(session=session)

        async with legacy_engine.connect() as conn:
            deactivated_rows = (
                await conn.execute(
                    text(
                        "SELECT id, is_active FROM places "
                        "WHERE id IN ('legacy-bt-old', 'legacy-pp-old')"
                    )
                )
            ).fetchall()
            assert len(deactivated_rows) == 2
            for _row_id, active_flag in deactivated_rows:
                assert bool(active_flag) is False

        async with session_factory() as session:
            assert await count_places(session) == len(PLACES)

            results = await search_places(session, q="HCMC Opera House")
            opera = next(item for item in results if item["name"] == "HCMC Opera House")
            assert opera["id"] == "legacy-opera"
            assert opera["photo_is_generic"] is False
            assert len(opera["photos"]) == 2
            assert opera["photo_url"] == opera["photos"][0]["url"]
            assert opera["price_tier"] == "re"
            assert opera["price_text"] == "Ngắm bên ngoài miễn phí · xem show ~700k+"

            ben_thanh_results = await search_places(session, q="Ben Thanh")
            ben_thanh_names = {item["name"] for item in ben_thanh_results}
            assert "Ben Thanh Market Food Area" not in ben_thanh_names
            assert "Ben Thanh Market" in ben_thanh_names

            pasteur_results = await search_places(session, q="Pasteur")
            pasteur_names = {item["name"] for item in pasteur_results}
            assert "Pho Pasteur Q3" not in pasteur_names
            assert "Pho Hoa Pasteur" in pasteur_names
    finally:
        await legacy_engine.dispose()


@pytest.mark.asyncio
async def test_seed_preserves_identity_for_rename_and_retires_rejected_places(test_database):
    from sqlalchemy import select

    from app.db.hcmc_data import seed_places
    from app.db.models import Place

    rejected = [
        "Vua Bít Tết Tawaza 台灣仔牛排",
        "The August coffee and poshtel",
        "Sân vận động Phú Thọ",
        "Lee and Tee",
    ]
    _, factory = test_database
    async with factory() as session:
        for index, name in enumerate(["Moon Maison Cafe", *rejected]):
            session.add(
                Place(
                    id=f"old-{index}",
                    name=name,
                    address="Old address",
                    latitude=10.7,
                    longitude=106.7,
                    category="cafe",
                    district="Quận 10",
                )
            )
        await session.commit()
        await seed_places(session)
        await seed_places(session)
        rows = (await session.scalars(select(Place))).all()

    assert sum(place.is_active for place in rows) == 1212
    assert len(rows) == 1212 + len(rejected)
    old = {place.id: place for place in rows}
    assert old["old-0"].is_active
    assert old["old-0"].name == old["old-0"].name_vi == "A Little - Cafe And More"
    for index, name in enumerate(rejected, start=1):
        assert old[f"old-{index}"].name == name
        assert not old[f"old-{index}"].is_active


@pytest.mark.asyncio
async def test_search_places_pagination_returns_exact_filtered_total(
    client: httpx.AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    """
    Regression test for Issue #36 pagination bug:
    GET /api/v1/places/search?limit=5 must return total matching count via COUNT(*),
    not len(results) truncated by LIMIT, and exclude inactive places.
    """
    from app.db.models import Place

    _, session_factory = test_database
    async with session_factory() as session:
        for i in range(12):
            session.add(
                Place(
                    name=f"Q1 Place {i:02d}",
                    name_vi=f"Địa điểm Q1 {i:02d}",
                    address=f"{i + 1} Nguyễn Huệ, Quận 1",
                    district="Quận 1",
                    latitude=10.774 + i * 0.0001,
                    longitude=106.702,
                    category="attraction",
                    is_indoor=False,
                    entry_fee_vnd=0,
                    average_rating=4.5,
                    photo_url="https://example.com/a.jpg",
                    photo_is_generic=True,
                )
            )
        for i in range(3):
            session.add(
                Place(
                    name=f"Q3 Food {i:02d}",
                    name_vi=f"Quán Q3 {i:02d}",
                    address=f"{i + 1} Pasteur, Quận 3",
                    district="Quận 3",
                    latitude=10.785,
                    longitude=106.690,
                    category="food",
                    is_indoor=True,
                    entry_fee_vnd=60000,
                    average_rating=4.3,
                    photo_url="https://example.com/b.jpg",
                    photo_is_generic=True,
                )
            )
        session.add(
            Place(
                name="Inactive Q1 Spot",
                name_vi="Điểm đóng cửa",
                address="00 Nguyễn Huệ, Quận 1",
                district="Quận 1",
                latitude=10.774,
                longitude=106.702,
                category="attraction",
                is_indoor=False,
                entry_fee_vnd=0,
                is_active=False,
                photo_url="https://example.com/c.jpg",
                photo_is_generic=True,
            )
        )
        await session.commit()

    resp_all = await client.get("/api/v1/places/search?limit=5&offset=0")
    assert resp_all.status_code == 200, resp_all.text
    body_all = resp_all.json()
    assert len(body_all["results"]) == 5
    assert body_all["total"] == 15

    resp_q1 = await client.get("/api/v1/places/search?district=Quận 1&limit=4&offset=8")
    assert resp_q1.status_code == 200, resp_q1.text
    body_q1 = resp_q1.json()
    assert len(body_q1["results"]) == 4
    assert body_q1["total"] == 12

    resp_beyond = await client.get("/api/v1/places/search?limit=5&offset=100")
    assert resp_beyond.status_code == 200, resp_beyond.text
    body_beyond = resp_beyond.json()
    assert body_beyond["results"] == []
    assert body_beyond["total"] == 15

    resp_ready = await client.get("/health/ready")
    assert resp_ready.status_code == 200, resp_ready.text
    assert resp_ready.json()["places"] == 15

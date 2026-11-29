"""Places API contract for local photos, offline lookups and catalog upgrades."""

import sqlite3
from contextlib import closing

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import main
from app.db import hcmc_data
from app.db import session as db_session
from app.db.models import Place

BASE = "/api/v1/places"
SOURCE = "https://www.google.com/maps/place/fixture"
PHOTO_SOURCE = "https://www.google.com/maps/place/fixture/photos"
PHOTO_URL = "/images/places/fixture.webp"
VERIFIED = "2026-11-26"
PHOTO = {"url": PHOTO_URL, "source": "Google Maps", "source_url": PHOTO_SOURCE}


@pytest.fixture
def catalog_place():
    return dict(
        id="fixture-museum",
        is_active=True,
        name="Fixture Museum",
        name_vi="Bảo tàng thử nghiệm",
        address="1 Test Street",
        district="Quận 1",
        latitude=10.77,
        longitude=106.69,
        category="culture",
        is_indoor=True,
        open_time="08:00",
        close_time="17:00",
        entry_fee_vnd=0,
        average_rating=4.0,
        description="Test catalog entry",
        tags="[]",
        photo_url=PHOTO_URL,
        photo_is_generic=False,
        source_url=SOURCE,
        photo_source_url=PHOTO_SOURCE,
        verified_at=VERIFIED,
    )


@pytest.fixture
async def place_ids(test_database, catalog_place):
    _, sessions = test_database
    with_photo = Place(**catalog_place)
    without_photo = Place(
        name="Fixture Park",
        address="2 Test Street",
        district="Quận 1",
        latitude=10.77,
        longitude=106.69,
        category="park",
    )
    async with sessions() as session:
        session.add_all([with_photo, without_photo])
        await session.commit()
    return with_photo.id, without_photo.id


async def test_detail_returns_attributed_photo_or_null(client, place_ids):
    with_photo, without_photo = place_ids
    for place_id, expected_photo in [(with_photo, PHOTO), (without_photo, None)]:
        response = await client.get(f"{BASE}/{place_id}")
        assert response.status_code == 200
        place = response.json()
        assert place["photo"] == expected_photo
        assert place["photo_url"] == (PHOTO_URL if expected_photo else None)
        assert place["photo_is_generic"] is (expected_photo is None)
        assert place["source_url"] == (SOURCE if expected_photo else None)
        assert place["verified_at"] == (VERIFIED if expected_photo else None)
        assert "googleapis" not in response.text.lower()
        assert "unsplash" not in response.text.lower()


@pytest.mark.parametrize("missing_field", ["photo_source_url", "photo_url"])
async def test_detail_requires_both_photo_fields(
    client, test_database, catalog_place, missing_field
):
    catalog_place[missing_field] = None
    _, sessions = test_database
    async with sessions() as session:
        session.add(Place(**catalog_place))
        await session.commit()
    response = await client.get(f"{BASE}/{catalog_place['id']}")
    assert response.status_code == 200
    assert response.json()["photo"] is None
    assert response.json()["photo_url"] == catalog_place["photo_url"]


@pytest.mark.parametrize("path", ["search?q=Fixture", "nearby?lat=10.77&lng=106.69"])
async def test_lists_return_photo_metadata(client, place_ids, path):
    response = await client.get(f"{BASE}/{path}")
    assert response.status_code == 200
    assert "googleapis" not in response.text.lower()
    assert "unsplash" not in response.text.lower()
    places = {place["id"]: place for place in response.json()["results"]}
    with_photo, without_photo = place_ids
    assert set(places) == set(place_ids)
    assert places[with_photo]["photo"] == PHOTO
    assert places[with_photo]["source_url"] == SOURCE
    assert places[with_photo]["verified_at"] == VERIFIED
    assert places[without_photo]["photo"] is None
    assert places[without_photo]["source_url"] is None
    assert places[without_photo]["verified_at"] is None


async def test_removed_photo_endpoint(client):
    assert (await client.get(f"{BASE}/photo?name=x")).status_code == 404
    paths = main.app.openapi()["paths"]
    assert f"{BASE}/photo" not in paths
    params = paths[f"{BASE}/{{place_id}}"]["get"]["parameters"]
    assert "enrich" not in {param["name"] for param in params}


@pytest.fixture
def legacy_api(tmp_path, monkeypatch, catalog_place):
    db_file = tmp_path / "legacy.db"
    with closing(sqlite3.connect(db_file)) as db:
        db.executescript("""
            CREATE TABLE places (
                id VARCHAR(36) PRIMARY KEY, name VARCHAR(200) NOT NULL, name_vi VARCHAR(200),
                address TEXT NOT NULL, district VARCHAR(60) NOT NULL, latitude FLOAT NOT NULL,
                longitude FLOAT NOT NULL, category VARCHAR(60) NOT NULL, is_indoor BOOLEAN NOT NULL,
                open_time VARCHAR(10), close_time VARCHAR(10), entry_fee_vnd INTEGER NOT NULL,
                average_rating FLOAT, google_place_id VARCHAR(100), photo_url TEXT,
                photo_is_generic BOOLEAN NOT NULL DEFAULT TRUE, description TEXT, tags TEXT,
                is_active BOOLEAN NOT NULL, created_at DATETIME
            );
            INSERT INTO places (id, name, address, district, latitude, longitude, category,
                                is_indoor, entry_fee_vnd, google_place_id, photo_url, is_active)
            VALUES ('old-id', 'Fixture Museum', 'Old address', 'Quận 1', 10.7, 106.6, 'culture',
                    1, 0, 'fixture-google-id', '/images/old.jpg', 1);
        """)

    engine = create_async_engine(f"sqlite+aiosqlite:///{db_file}")
    monkeypatch.setattr(main, "engine", engine)
    monkeypatch.setattr(db_session, "engine", engine)
    monkeypatch.setattr(db_session, "AsyncSessionLocal", async_sessionmaker(engine))
    monkeypatch.setattr(hcmc_data, "PLACES", [catalog_place])
    with TestClient(main.app) as api:
        yield api, db_file


def test_startup_migrates_and_updates_existing_place(legacy_api, catalog_place):
    api, db_file = legacy_api
    with closing(sqlite3.connect(db_file)) as db:
        columns = {row[1] for row in db.execute("PRAGMA table_info(places)")}
    assert {"source_url", "photo_source_url", "verified_at"} <= columns

    search = api.get(f"{BASE}/search", params={"q": "Fixture Museum"})
    detail = api.get(f"{BASE}/old-id")
    assert search.status_code == detail.status_code == 200
    place = detail.json()
    assert search.json()["results"] == [place]
    assert place["id"] == "old-id"
    assert place["latitude"] == catalog_place["latitude"]
    assert place["longitude"] == catalog_place["longitude"]
    assert place["photo"] == PHOTO
    assert place["photo_url"] == PHOTO_URL
    assert place["source_url"] == SOURCE
    assert place["verified_at"] == VERIFIED


def test_places_endpoints_work_with_outbound_requests_blocked(legacy_api, monkeypatch):
    api, _ = legacy_api

    async def reject_send(*args, **kwargs):
        pytest.fail("Places attempted an outbound HTTP request")

    monkeypatch.setattr(httpx.AsyncClient, "send", reject_send)
    for path in ("search?q=Fixture", "nearby?lat=10.77&lng=106.69", "old-id"):
        response = api.get(f"{BASE}/{path}")
        assert response.status_code == 200
        assert "old-id" in response.text


async def test_seed_hides_removed_place_from_search(
    client, test_database, place_ids, catalog_place, monkeypatch
):
    _, retired_id = place_ids
    params = {"q": "Fixture Park"}
    before = await client.get(f"{BASE}/search", params=params)
    assert [place["id"] for place in before.json()["results"]] == [retired_id]

    monkeypatch.setattr(hcmc_data, "PLACES", [catalog_place])
    _, sessions = test_database
    async with sessions() as session:
        await hcmc_data.seed_places(session)
    async with sessions() as session:
        assert (await session.get(Place, retired_id)).is_active is False

    after = await client.get(f"{BASE}/search", params=params)
    assert after.status_code == 200
    assert after.json() == {"total": 0, "results": []}

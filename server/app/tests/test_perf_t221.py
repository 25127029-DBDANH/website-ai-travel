"""T-221 regressions: catalog HTTP cache, light trip list, real demo stops, seed skip."""

from __future__ import annotations

import logging

import pytest
from sqlalchemy import event

from app.db import hcmc_data
from app.db.models import AppMeta, Place
from app.services import catalog_cache

BASE = "/api/v1/places"


def _place(**overrides) -> Place:
    values = dict(
        name="Cache Fixture Cafe",
        name_vi="Quán thử cache",
        address="1 Test Street",
        district="Quận 1",
        latitude=10.77,
        longitude=106.69,
        category="cafe",
        is_indoor=True,
        entry_fee_vnd=50_000,
        average_rating=4.5,
        tags="[]",
        is_active=True,
    )
    values.update(overrides)
    return Place(**values)


@pytest.fixture
async def seeded(test_database):
    _, sessions = test_database
    rows = [
        _place(),
        _place(name="Cache Fixture Pho", category="food", entry_fee_vnd=150_000),
        _place(name="Cache Fixture Museum", category="culture", district="Quận 3"),
        _place(name="Retired Fixture", is_active=False),
    ]
    async with sessions() as session:
        session.add_all(rows)
        await session.commit()
    return rows


@pytest.mark.parametrize(
    "path",
    [
        "/search?limit=5",
        "/districts",
        "/activity-availability",
        "/stats",
    ],
)
async def test_catalog_reads_are_cacheable_and_answer_304(client, seeded, path):
    first = await client.get(BASE + path)
    assert first.status_code == 200, first.text
    assert first.headers["cache-control"] == "public, max-age=3600, s-maxage=86400"
    etag = first.headers["etag"]
    assert etag.startswith('W/"')

    again = await client.get(BASE + path, headers={"If-None-Match": etag})
    assert again.status_code == 304
    assert again.content == b""
    assert again.headers["etag"] == etag

    other = await client.get(BASE + path, headers={"If-None-Match": 'W/"stale"'})
    assert other.status_code == 200
    assert other.json() == first.json()


async def test_place_detail_is_cached_but_404_is_not(client, seeded):
    place_id = seeded[0].id
    detail = await client.get(f"{BASE}/{place_id}")
    assert detail.status_code == 200
    assert "etag" in detail.headers and "cache-control" in detail.headers

    missing = await client.get(f"{BASE}/demo-1")
    assert missing.status_code == 404
    assert "etag" not in missing.headers


async def test_cached_search_skips_the_database(client, seeded, test_database):
    engine, _ = test_database
    statements: list[str] = []

    def record(conn, cursor, statement, *args):
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", record)
    try:
        await client.get(f"{BASE}/search?limit=5")
        cold = len(statements)
        await client.get(f"{BASE}/search?limit=5")
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", record)
    assert cold >= 2  # COUNT + SELECT on a miss
    assert len(statements) == cold  # the hit runs no SQL at all
    assert not any(s.strip().upper().startswith("COMMIT") for s in statements)


async def test_stats_matches_landing_snapshot_rules(client, seeded):
    stats = (await client.get(f"{BASE}/stats")).json()
    assert stats == {
        "total": 3,
        "districts": {"Quận 1": 2, "Quận 3": 1},
        "categories": {"cafe": 1, "food": 1, "culture": 1},
        "food_cafe_count": 2,
        "cheap_food_count": 1,
    }


async def test_search_cache_is_bounded():
    catalog_cache.clear_catalog_cache()
    assert catalog_cache.cache_size() == 0
    assert catalog_cache.MAX_ENTRIES <= 1024


async def test_gzip_compresses_large_catalog_pages(client, test_database):
    _, sessions = test_database
    async with sessions() as session:
        session.add_all(_place(name=f"Gzip Fixture {i}") for i in range(40))
        await session.commit()
    response = await client.get(f"{BASE}/search?limit=40", headers={"Accept-Encoding": "gzip"})
    assert response.status_code == 200
    assert response.headers.get("content-encoding") == "gzip"


async def test_trip_list_does_not_load_itinerary_json(
    authenticated_client, trip_payload, test_database
):
    client = authenticated_client
    engine, _ = test_database
    created = await client.post("/api/v1/trips/", json=trip_payload)
    assert created.status_code == 201, created.text
    selects: list[str] = []

    def record(conn, cursor, statement, *args):
        if "FROM trips" in statement:
            selects.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", record)
    try:
        listed = await client.get("/api/v1/trips/me")
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", record)
    assert listed.status_code == 200
    trip = listed.json()["trips"][0]
    assert trip["id"] == created.json()["id"]
    assert trip["total_estimated"] == created.json()["total_estimated"]
    assert selects and all("itinerary_json" not in sql for sql in selects)


async def test_demo_trip_uses_real_catalog_places(client):
    from app.api.v1.endpoints.trips import DEMO_PLACE_NAMES

    names = {row["name"] for row in hcmc_data.PLACES}
    assert [name for name in DEMO_PLACE_NAMES if name not in names] == []

    response = await client.get("/api/v1/trips/demo")
    assert response.status_code == 200
    items = response.json()["itinerary_items"]
    catalog_ids = {row["id"] for row in hcmc_data.PLACES}
    assert len(items) == len(DEMO_PLACE_NAMES) == 12
    assert not any(str(item["place_id"]).startswith("demo-") for item in items)
    assert {item["place_id"] for item in items} <= catalog_ids
    for item in items:
        url = item["photo_url"]
        if url is not None:
            assert url.startswith("/images/places/") or url.endswith("=w480-h360-k-no"), url
    assert sum(1 for item in items if (item["photo_url"] or "").startswith("/images/places/")) >= 6
    lunches = [item for item in items if item["start_time"] == "12:00"]
    assert {item["category"] for item in lunches} == {"food"}


async def test_seed_skips_when_catalog_unchanged(test_database, caplog, monkeypatch):
    _, sessions = test_database
    monkeypatch.setattr(hcmc_data, "PLACES", hcmc_data.PLACES[:3])
    async with sessions() as session:
        await hcmc_data.seed_places(session)
    async with sessions() as session:
        meta = await session.get(AppMeta, hcmc_data.CATALOG_HASH_KEY)
        assert meta is not None and meta.value == hcmc_data.catalog_fingerprint()

    caplog.set_level(logging.INFO, logger="app.db.hcmc_data")
    async with sessions() as session:
        await hcmc_data.seed_places(session)
    assert "skipping the place sync" in caplog.text

    # A changed catalog re-syncs: the fingerprint follows the rows, not the file mtime.
    caplog.clear()
    monkeypatch.setattr(hcmc_data, "PLACES", hcmc_data.PLACES[:2])
    async with sessions() as session:
        await hcmc_data.seed_places(session)
    assert "Catalog synchronized" in caplog.text
    assert "skipping" not in caplog.text


async def test_seed_force_resyncs_and_clears_cache(test_database, monkeypatch):
    _, sessions = test_database
    monkeypatch.setattr(hcmc_data, "PLACES", hcmc_data.PLACES[:2])
    async with sessions() as session:
        await hcmc_data.seed_places(session)
    catalog_cache._cache["stale"] = (b"{}", 'W/"x"')
    async with sessions() as session:
        await hcmc_data.seed_places(session, force=True)
    assert catalog_cache.cache_size() == 0

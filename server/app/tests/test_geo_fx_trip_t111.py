"""Tests for T-111: Photon geo proxy, OSRM routing, FX rates, trip start_lat/lng, and self_drive."""

from __future__ import annotations

from pathlib import Path

import httpx
import pytest
import yaml
from httpx import ASGITransport, AsyncClient
from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import create_async_engine

from app.utils.transit_calculator import haversine_km

ROOT = Path(__file__).resolve().parents[3]
OPENAPI_DOC = ROOT / "docs/openapi.yaml"

EXPECTED_FX_CURRENCIES = ("USD", "EUR", "KRW", "JPY", "CNY", "SGD", "THB", "AUD", "GBP")


def _photon_feature(
    *,
    lng: float = 106.6982,
    lat: float = 10.7726,
    name: str | None = "Chợ Bến Thành",
    housenumber: str | None = "1",
    street: str | None = "Lê Lợi",
    locality: str | None = "Phường Bến Thành",
    district: str | None = "Quận 1",
    city: str | None = "Thành phố Hồ Chí Minh",
) -> dict[str, object]:
    props: dict[str, object] = {}
    if name is not None:
        props["name"] = name
    if housenumber is not None:
        props["housenumber"] = housenumber
    if street is not None:
        props["street"] = street
    if locality is not None:
        props["locality"] = locality
    if district is not None:
        props["district"] = district
    if city is not None:
        props["city"] = city
    return {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [lng, lat]},
        "properties": props,
    }


def _live_fx_payload() -> dict[str, object]:
    return {
        "result": "success",
        "base_code": "VND",
        "time_last_update_unix": 1764720000,
        "rates": {
            "VND": 1.0,
            "USD": 0.0000395,
            "EUR": 0.0000375,
            "KRW": 0.0555,
            "JPY": 0.00592,
            "CNY": 0.000286,
            "SGD": 0.0000531,
            "THB": 0.00136,
            "AUD": 0.0000608,
            "GBP": 0.0000312,
            "CAD": 0.0000550,
        },
    }


@pytest.mark.asyncio
async def test_geo_search_maps_photon_geojson_and_caches() -> None:
    import main
    from app.api.v1.endpoints.geo import get_geo_service
    from app.services.geo_service import GeoService

    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(
            200,
            json={
                "type": "FeatureCollection",
                "features": [_photon_feature()],
            },
        )

    service = GeoService(transport=httpx.MockTransport(handler))
    main.app.dependency_overrides[get_geo_service] = lambda: service
    try:
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as ac:
            r1 = await ac.get(
                "/api/v1/geo/search", params={"q": "Bến Thành", "limit": 5, "lang": "vi"}
            )
            assert r1.status_code == 200, r1.text
            body = r1.json()
            assert len(body["results"]) == 1
            item = body["results"][0]
            assert item == {
                "label": "Chợ Bến Thành, 1 Lê Lợi, Phường Bến Thành, Quận 1, Thành phố Hồ Chí Minh",
                "street": "Lê Lợi",
                "housenumber": "1",
                "ward": "Phường Bến Thành",
                "district": "Quận 1",
                "city": "Thành phố Hồ Chí Minh",
                "lat": pytest.approx(10.7726),
                "lng": pytest.approx(106.6982),
            }

            assert len(calls) == 1
            sent = calls[0]
            assert sent.headers.get("user-agent") == "website-ai-travel/1.0 (student project)"
            assert sent.url.params["q"] == "Bến Thành"
            assert sent.url.params["limit"] == "5"
            assert sent.url.params["lat"] == "10.7769"
            assert sent.url.params["lon"] == "106.7009"
            assert sent.url.params["bbox"] == "106.35,10.35,107.05,11.20"

            # Second identical call must be served from cache without hitting transport
            r2 = await ac.get(
                "/api/v1/geo/search", params={"q": "Bến Thành", "limit": 5, "lang": "vi"}
            )
            assert r2.status_code == 200
            assert r2.json() == body
            assert len(calls) == 1
    finally:
        main.app.dependency_overrides.pop(get_geo_service, None)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "params",
    [
        {"q": "ab"},
        {"q": "  a "},
        {"q": "Bến Thành", "limit": 9},
        {"q": "Bến Thành", "limit": 0},
    ],
)
async def test_geo_search_validation_422(client: AsyncClient, params: dict[str, object]) -> None:
    resp = await client.get("/api/v1/geo/search", params=params)
    assert resp.status_code == 422, resp.text


@pytest.mark.asyncio
async def test_geo_reverse_maps_feature_caches_and_validates_bounds() -> None:
    import main
    from app.api.v1.endpoints.geo import get_geo_service
    from app.services.geo_service import GeoService

    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(
            200,
            json={
                "type": "FeatureCollection",
                "features": [
                    _photon_feature(
                        lng=106.6956,
                        lat=10.7769,
                        name="Dinh Độc Lập",
                        housenumber="135",
                        street="Nam Kỳ Khởi Nghĩa",
                    )
                ],
            },
        )

    service = GeoService(transport=httpx.MockTransport(handler))
    main.app.dependency_overrides[get_geo_service] = lambda: service
    try:
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as ac:
            ok = await ac.get("/api/v1/geo/reverse", params={"lat": 10.7769, "lng": 106.6956})
            assert ok.status_code == 200, ok.text
            data = ok.json()
            assert data["street"] == "Nam Kỳ Khởi Nghĩa"
            assert data["housenumber"] == "135"
            assert data["district"] == "Quận 1"
            assert data["lat"] == pytest.approx(10.7769)
            assert data["lng"] == pytest.approx(106.6956)
            assert calls == 1

            ok2 = await ac.get("/api/v1/geo/reverse", params={"lat": 10.776901, "lng": 106.695602})
            assert ok2.status_code == 200
            assert calls == 1

            for bad_lat, bad_lng in [
                (21.0285, 105.8542),
                (7.5, 106.7),
                (10.7, 109.0),
                (95.0, 106.7),
            ]:
                bad = await ac.get("/api/v1/geo/reverse", params={"lat": bad_lat, "lng": bad_lng})
                assert bad.status_code == 422, bad.text
    finally:
        main.app.dependency_overrides.pop(get_geo_service, None)


@pytest.mark.asyncio
async def test_geo_route_osrm_ok_walk_mode_and_cache() -> None:
    import main
    from app.api.v1.endpoints.geo import get_geo_service
    from app.services.geo_service import GeoService

    osrm_calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal osrm_calls
        osrm_calls += 1
        assert "/route/v1/driving/" in request.url.path
        return httpx.Response(
            200,
            json={
                "code": "Ok",
                "routes": [
                    {
                        "distance": 4500.0,
                        "duration": 540.0,
                        "geometry": {
                            "type": "LineString",
                            "coordinates": [
                                [106.6990, 10.7797],
                                [106.6970, 10.7780],
                                [106.6956, 10.7769],
                                [106.6982, 10.7726],
                            ],
                        },
                        "legs": [
                            {"distance": 2250.0, "duration": 300.0},
                            {"distance": 2250.0, "duration": 240.0},
                        ],
                    }
                ],
                "waypoints": [
                    {"location": [106.6990, 10.7797]},
                    {"location": [106.6956, 10.7769]},
                    {"location": [106.6982, 10.7726]},
                ],
            },
        )

    service = GeoService(transport=httpx.MockTransport(handler))
    main.app.dependency_overrides[get_geo_service] = lambda: service
    points = [
        {"lat": 10.7797, "lng": 106.6990},
        {"lat": 10.7769, "lng": 106.6956},
        {"lat": 10.7726, "lng": 106.6982},
    ]
    try:
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as ac:
            resp = await ac.post("/api/v1/geo/route", json={"points": points, "mode": "grab_bike"})
            assert resp.status_code == 200, resp.text
            data = resp.json()
            assert data["source"] == "osrm"
            assert len(data["legs"]) == 2
            # Geometry must be converted from OSRM [lng, lat] to [lat, lng]
            assert data["legs"][0]["geometry"] == [
                [10.7797, 106.6990],
                [10.7780, 106.6970],
                [10.7769, 106.6956],
            ]
            assert data["legs"][1]["geometry"] == [
                [10.7769, 106.6956],
                [10.7726, 106.6982],
            ]
            assert data["legs"][0]["distance_km"] == pytest.approx(2.25)
            # OSRM says 5 min (27 km/h) but city speed for grab_bike is 20 km/h -> 6.75 min.
            assert data["legs"][0]["duration_min"] == pytest.approx(6.75, abs=0.05)
            assert osrm_calls == 1

            # Walk mode reuses rounded coordinates and recomputes duration at 4.5 km/h.
            walk_points = [
                {"lat": 10.779701, "lng": 106.699002},
                {"lat": 10.776902, "lng": 106.695601},
                {"lat": 10.772601, "lng": 106.698202},
            ]
            walk_resp = await ac.post(
                "/api/v1/geo/route", json={"points": walk_points, "mode": "walk"}
            )
            assert walk_resp.status_code == 200, walk_resp.text
            walk_data = walk_resp.json()
            assert walk_data["source"] == "osrm"
            assert osrm_calls == 1
            # 2.25 km / 4.5 km/h * 60 = 30.0 min
            assert walk_data["legs"][0]["duration_min"] == pytest.approx(30.0)
            assert walk_data["legs"][1]["duration_min"] == pytest.approx(30.0)
    finally:
        main.app.dependency_overrides.pop(get_geo_service, None)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["http_503", "timeout", "bad_waypoint", "missing_distance"])
async def test_geo_route_fallback_straight_on_osrm_failure(failure: str) -> None:
    import main
    from app.api.v1.endpoints.geo import get_geo_service
    from app.services.geo_service import GeoService

    def handler(request: httpx.Request) -> httpx.Response:
        if failure == "timeout":
            raise httpx.ReadTimeout("OSRM timed out", request=request)
        if failure == "http_503":
            return httpx.Response(503, json={"code": "TooManyRequests"})
        coordinates = [[106.699, 10.7797], [106.6982, 10.7726]]
        return httpx.Response(
            200,
            json={
                "code": "Ok",
                "routes": [
                    {
                        "geometry": {"coordinates": coordinates},
                        "legs": [{"duration": 10}]
                        if failure == "missing_distance"
                        else [{"duration": 10, "distance": 1000}],
                    }
                ],
                "waypoints": [
                    {
                        "location": ["invalid", 10.7797]
                        if failure == "bad_waypoint"
                        else coordinates[0]
                    },
                    {"location": coordinates[1]},
                ],
            },
        )

    service = GeoService(transport=httpx.MockTransport(handler))
    main.app.dependency_overrides[get_geo_service] = lambda: service
    p1 = {"lat": 10.7797, "lng": 106.6990}
    p2 = {"lat": 10.7726, "lng": 106.6982}
    try:
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as ac:
            resp = await ac.post(
                "/api/v1/geo/route", json={"points": [p1, p2], "mode": "grab_bike"}
            )
            assert resp.status_code == 200, resp.text
            data = resp.json()
            assert data["source"] == "straight"
            assert len(data["legs"]) == 1
            expected_km = round(haversine_km(p1["lat"], p1["lng"], p2["lat"], p2["lng"]) * 1.3, 2)
            assert data["legs"][0]["distance_km"] == pytest.approx(expected_km)
            assert data["legs"][0]["geometry"] == [[p1["lat"], p1["lng"]], [p2["lat"], p2["lng"]]]
    finally:
        main.app.dependency_overrides.pop(get_geo_service, None)


@pytest.mark.asyncio
@pytest.mark.parametrize("count", [1, 26])
async def test_geo_route_rejects_invalid_point_counts(client: AsyncClient, count: int) -> None:
    points = [{"lat": 10.77 + i * 0.001, "lng": 106.69} for i in range(count)]
    resp = await client.post("/api/v1/geo/route", json={"points": points, "mode": "grab_bike"})
    assert resp.status_code == 422, resp.text


@pytest.mark.asyncio
async def test_geo_osrm_1_rps_and_ip_rate_limit_30_rpm() -> None:
    import main
    from app.api.v1.endpoints.geo import get_geo_service
    from app.services.geo_service import GeoService, reset_geo_rate_limit

    now = 100.0
    slept: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        nonlocal now
        slept.append(seconds)
        now += seconds

    def handler(request: httpx.Request) -> httpx.Response:
        if "/route/" in request.url.path:
            return httpx.Response(
                200,
                json={
                    "code": "Ok",
                    "routes": [
                        {
                            "distance": 1000.0,
                            "duration": 120.0,
                            "geometry": {
                                "type": "LineString",
                                "coordinates": [[106.69, 10.77], [106.70, 10.78]],
                            },
                            "legs": [{"distance": 1000.0, "duration": 120.0}],
                        }
                    ],
                },
            )
        return httpx.Response(200, json={"type": "FeatureCollection", "features": []})

    service = GeoService(
        transport=httpx.MockTransport(handler),
        clock=lambda: now,
        sleep=fake_sleep,
    )
    await service.route([{"lat": 10.77, "lng": 106.69}, {"lat": 10.78, "lng": 106.70}], "grab_bike")
    now += 0.25
    await service.route([{"lat": 10.77, "lng": 106.69}, {"lat": 10.79, "lng": 106.71}], "grab_bike")
    assert len(slept) == 1
    assert slept[0] == pytest.approx(0.75)

    # IP rate limit: 30 req/min allowed, 31st returns 429
    reset_geo_rate_limit()
    main.app.dependency_overrides[get_geo_service] = lambda: service
    try:
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as ac:
            for i in range(30):
                r = await ac.get("/api/v1/geo/search", params={"q": f"Quận {i % 9 + 1}"})
                assert r.status_code == 200
            r_limited = await ac.get("/api/v1/geo/search", params={"q": "Quận 10"})
            assert r_limited.status_code == 429
            assert "Retry-After" in r_limited.headers
    finally:
        main.app.dependency_overrides.pop(get_geo_service, None)
        reset_geo_rate_limit()


@pytest.mark.asyncio
async def test_fx_rates_live_cache_24h_and_fallback() -> None:
    import main
    from app.api.v1.endpoints.fx import get_fx_service
    from app.services.fx_service import FxService

    now = 1_000.0
    live_calls = 0

    def ok_handler(request: httpx.Request) -> httpx.Response:
        nonlocal live_calls
        live_calls += 1
        assert request.headers.get("user-agent") == "website-ai-travel/1.0 (student project)"
        return httpx.Response(200, json=_live_fx_payload())

    live_service = FxService(transport=httpx.MockTransport(ok_handler), clock=lambda: now)
    main.app.dependency_overrides[get_fx_service] = lambda: live_service
    try:
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as ac:
            r1 = await ac.get("/api/v1/fx/rates")
            assert r1.status_code == 200, r1.text
            b1 = r1.json()
            assert b1["base"] == "VND"
            assert b1["source"] == "live"
            assert set(b1["rates"].keys()) == set(EXPECTED_FX_CURRENCIES)
            assert b1["rates"]["USD"] == pytest.approx(0.0000395)
            assert "T" in b1["updated_at"]
            assert live_calls == 1

            # Within 24 hours: must NOT call upstream again
            now += 3600.0 * 23
            r2 = await ac.get("/api/v1/fx/rates")
            assert r2.status_code == 200
            assert r2.json() == b1
            assert live_calls == 1

            # Past 24 hours: refreshes from upstream
            now += 3600.0 * 2
            r3 = await ac.get("/api/v1/fx/rates")
            assert r3.status_code == 200
            assert live_calls == 2
    finally:
        main.app.dependency_overrides.pop(get_fx_service, None)

    fallback_calls = 0

    def fail_handler(request: httpx.Request) -> httpx.Response:
        nonlocal fallback_calls
        fallback_calls += 1
        raise httpx.ConnectError("DNS failure", request=request)

    fallback_service = FxService(transport=httpx.MockTransport(fail_handler))
    main.app.dependency_overrides[get_fx_service] = lambda: fallback_service
    try:
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as ac:
            rf = await ac.get("/api/v1/fx/rates")
            assert rf.status_code == 200, rf.text
            bf = rf.json()
            assert bf["base"] == "VND"
            assert bf["source"] == "fallback"
            assert (await ac.get("/api/v1/fx/rates")).json() == bf
            assert fallback_calls == 1
            assert set(bf["rates"].keys()) == set(EXPECTED_FX_CURRENCIES)
            assert all(isinstance(v, float) and v > 0 for v in bf["rates"].values())
    finally:
        main.app.dependency_overrides.pop(get_fx_service, None)


@pytest.mark.asyncio
async def test_trip_start_lat_lng_crud_clone_share_demo_and_bounds(
    authenticated_client: AsyncClient,
    trip_payload: dict[str, object],
) -> None:
    created_resp = await authenticated_client.post(
        "/api/v1/trips/",
        json={**trip_payload, "start_lat": 10.7726, "start_lng": 106.6982},
    )
    assert created_resp.status_code == 201, created_resp.text
    created = created_resp.json()
    assert created["start_lat"] == pytest.approx(10.7726)
    assert created["start_lng"] == pytest.approx(106.6982)

    detail = await authenticated_client.get(f"/api/v1/trips/{created['id']}")
    assert detail.status_code == 200
    assert detail.json()["trip"]["start_lat"] == pytest.approx(10.7726)
    assert detail.json()["trip"]["start_lng"] == pytest.approx(106.6982)

    cloned = await authenticated_client.post(f"/api/v1/trips/{created['id']}/clone")
    assert cloned.status_code == 200
    assert cloned.json()["trip"]["start_lat"] == pytest.approx(10.7726)
    assert cloned.json()["trip"]["start_lng"] == pytest.approx(106.6982)

    share = await authenticated_client.post(f"/api/v1/trips/{created['id']}/share")
    assert share.status_code == 200
    shared_view = await authenticated_client.get(f"/api/v1/trips/shared/{share.json()['token']}")
    assert shared_view.status_code == 200
    # Shared links must not expose the owner's start address (may be a home).
    assert shared_view.json()["trip"]["start_lat"] is None
    assert shared_view.json()["trip"]["start_lng"] is None

    demo = await authenticated_client.get("/api/v1/trips/demo")
    assert demo.status_code == 200
    assert "start_lat" in demo.json()["trip"]
    assert "start_lng" in demo.json()["trip"]

    for bad_coords in [
        {"start_lat": 7.9, "start_lng": 106.7},
        {"start_lat": 12.1, "start_lng": 106.7},
        {"start_lat": 10.7, "start_lng": 103.9},
        {"start_lat": 10.7, "start_lng": 108.1},
        {"start_lat": 10.77, "start_lng": None},
    ]:
        bad = await authenticated_client.post("/api/v1/trips/", json={**trip_payload, **bad_coords})
        assert bad.status_code == 422, bad.text


@pytest.mark.asyncio
async def test_legacy_trips_table_migration_adds_start_lat_lng(tmp_path: Path) -> None:
    from app.db.migrations import ensure_schema

    db_file = tmp_path / "legacy_trips.db"
    legacy_engine = create_async_engine(f"sqlite+aiosqlite:///{db_file}")
    try:
        async with legacy_engine.begin() as conn:
            await conn.execute(
                text(
                    """
                    CREATE TABLE trips (
                        id VARCHAR(32) PRIMARY KEY,
                        user_id VARCHAR(32),
                        session_id VARCHAR(36),
                        title VARCHAR(200) NOT NULL,
                        days INTEGER NOT NULL DEFAULT 1,
                        budget INTEGER NOT NULL DEFAULT 5000000,
                        total_estimated INTEGER NOT NULL DEFAULT 0,
                        place_count INTEGER NOT NULL DEFAULT 0,
                        places_per_day INTEGER NOT NULL DEFAULT 4,
                        companion VARCHAR(20) NOT NULL DEFAULT 'group',
                        member_count INTEGER NOT NULL DEFAULT 4,
                        transport_mode VARCHAR(20) NOT NULL DEFAULT 'grab_bike',
                        start_time VARCHAR(10) NOT NULL DEFAULT '08:00',
                        end_time VARCHAR(10) NOT NULL DEFAULT '21:30',
                        start_location VARCHAR(200) NOT NULL DEFAULT 'Quận 1',
                        preferences TEXT NOT NULL DEFAULT '[]',
                        special_notes TEXT,
                        status VARCHAR(20) NOT NULL DEFAULT 'completed',
                        share_token VARCHAR(64),
                        cover_photo TEXT,
                        cover_place_name VARCHAR(200),
                        itinerary_json TEXT NOT NULL DEFAULT '[]',
                        created_at TIMESTAMP NOT NULL,
                        updated_at TIMESTAMP NOT NULL
                    )
                    """
                )
            )
            await conn.execute(
                text(
                    """
                    INSERT INTO trips (id, session_id, title, created_at, updated_at)
                    VALUES ('legacy_trip_1', '11111111-1111-1111-1111-111111111111',
                            'Legacy Trip', '2026-01-01 00:00:00', '2026-01-01 00:00:00')
                    """
                )
            )
            await ensure_schema(conn)
            await ensure_schema(conn)  # idempotent

            cols = await conn.run_sync(
                lambda sc: {c["name"] for c in inspect(sc).get_columns("trips")}
            )
            assert "start_lat" in cols
            assert "start_lng" in cols

            row = (
                await conn.execute(
                    text("SELECT start_lat, start_lng FROM trips WHERE id = 'legacy_trip_1'")
                )
            ).one()
            assert row[0] is None and row[1] is None
    finally:
        await legacy_engine.dispose()


@pytest.mark.asyncio
async def test_ai_self_drive_zero_fare_and_start_coords_first_leg() -> None:
    from app.schemas.ai import ConceptResponse, PlaceResponse, TripGenerationRequest
    from app.services.gemini_service import GeminiService

    places = [
        PlaceResponse(
            place_id="p1",
            place_name="Dinh Độc Lập",
            category="sightseeing",
            description="Di tích lịch sử",
            address="135 Nam Kỳ Khởi Nghĩa, Quận 1",
            district="Quận 1",
            latitude=10.7769,
            longitude=106.6956,
            estimated_cost=40_000,
            photo_url="",
            editorial_score=4.7,
            is_indoor=True,
            opening_hours=["08:00 - 17:00"],
            suggested_duration=60,
        ),
        PlaceResponse(
            place_id="p2",
            place_name="Cà Phê Vợt",
            category="cafe",
            description="Cà phê truyền thống",
            address="330 Phan Đình Phùng, Phú Nhuận",
            district="Quận 1",
            latitude=10.7950,
            longitude=106.6800,
            estimated_cost=35_000,
            photo_url="",
            editorial_score=4.5,
            is_indoor=True,
            opening_hours=["07:00 - 21:00"],
            suggested_duration=45,
        ),
        PlaceResponse(
            place_id="p3",
            place_name="Phở Hòa Pasteur",
            category="food",
            description="Phở truyền thống",
            address="260C Pasteur, Quận 3",
            district="Quận 1",
            latitude=10.7868,
            longitude=106.6885,
            estimated_cost=65_000,
            photo_url="",
            editorial_score=4.6,
            is_indoor=True,
            opening_hours=["06:00 - 22:00"],
            suggested_duration=60,
        ),
    ]
    base_req = {
        "start_location": "Bến xe Miền Tây",
        "day_end": "16:30",
        "start_lat": 10.7410,
        "start_lng": 106.6186,
        "budget": 2_000_000,
        "days": 1,
        "districts": ["Quận 1"],
        "places_per_day": 3,
        "companion": "solo",
        "member_count": 1,
        "preferences": ["food", "culture"],
        "pace": "moderate",
        "approved_concept": ConceptResponse(
            source="fallback",
            summary="Chuyến đi 1 ngày",
            highlights=["Dinh Độc Lập"],
            recommended_districts=["Quận 1"],
            route_overview="Quận 1",
            confirmation_question="Đồng ý?",
        ),
    }

    service = GeminiService(api_key=None)
    self_drive_req = TripGenerationRequest.model_validate(
        {**base_req, "transport_mode": "self_drive"}
    )
    bike_req = TripGenerationRequest.model_validate({**base_req, "transport_mode": "grab_bike"})

    self_drive_res = await service.generate_itinerary(self_drive_req, places)
    bike_res = await service.generate_itinerary(bike_req, places)

    first = self_drive_res.itinerary_items[0]
    assert first.transit_info is not None
    expected_first_km = round(
        haversine_km(10.7410, 106.6186, first.latitude, first.longitude),
        2,
    )
    assert first.transit_info.distance_km == pytest.approx(expected_first_km)

    for sd_item, bk_item in zip(
        self_drive_res.itinerary_items, bike_res.itinerary_items, strict=True
    ):
        assert sd_item.transit_info is not None
        assert bk_item.transit_info is not None
        assert sd_item.transit_info.mode == "self_drive"
        assert sd_item.transit_info.estimated_fare_vnd == 0
        assert bk_item.transit_info.estimated_fare_vnd > 0
        assert sd_item.transit_info.duration_min == bk_item.transit_info.duration_min


def test_openapi_contract_for_t111() -> None:
    import main

    spec = yaml.safe_load(OPENAPI_DOC.read_text(encoding="utf-8"))
    runtime = main.app.openapi()
    expected_paths = {
        "/api/v1/geo/search",
        "/api/v1/geo/reverse",
        "/api/v1/geo/route",
        "/api/v1/fx/rates",
    }
    assert expected_paths <= set(spec["paths"].keys())
    for path in expected_paths:
        assert spec["paths"][path] == runtime["paths"][path], path

    schemas = spec["components"]["schemas"]
    for name in ("TripCreate", "TripOut", "TripConceptRequest", "TripGenerationRequest"):
        props = schemas[name]["properties"]
        for coord in ("start_lat", "start_lng"):
            assert props[coord] == runtime["components"]["schemas"][name]["properties"][coord]

    for name, field in (
        ("TripConceptRequest", "transport_mode"),
        ("TripGenerationRequest", "transport_mode"),
        ("TransitInfoResponse", "mode"),
    ):
        assert "self_drive" in schemas[name]["properties"][field]["enum"], name

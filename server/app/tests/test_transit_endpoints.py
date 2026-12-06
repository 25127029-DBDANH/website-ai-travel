"""
test_transit_endpoints.py — Integration tests for /api/v1/transit endpoints.
Author  : Đàng Minh Hạo (Backend Developer — Routing & Adaptive)
"""

from __future__ import annotations

from typing import Any
from unittest.mock import MagicMock

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import Place


@pytest.mark.integration
async def test_estimate_transit_walkable_route(client: AsyncClient) -> None:
    """Short route (<= 0.8 km road distance) returns walk mode with 3 ride providers."""
    response = await client.post(
        "/api/v1/transit/estimate",
        json={
            "origin_lat": 10.7769,
            "origin_lng": 106.6953,
            "dest_lat": 10.7798,
            "dest_lng": 106.6990,
        },
    )
    assert response.status_code == 200
    data = response.json()
    assert data["mode"] == "walk"
    assert 0 < data["distance_km"] <= 0.8
    assert data["estimated_fare_vnd"] == 0
    assert data["duration_min"] >= 2
    assert f"{data['duration_min']} min" in data["label"]
    assert len(data["fares"]) == 6
    assert len(data["providers"]) == 3
    for provider in data["providers"]:
        assert "deep_link" not in provider
        assert provider["duration_min"] > 0


@pytest.mark.integration
async def test_estimate_transit_ride_with_rush_hour_and_rain(client: AsyncClient) -> None:
    """Cross-city route in rush hour & rain syncs duration_min and label (+20 min)."""
    base_resp = await client.post(
        "/api/v1/transit/estimate",
        json={
            "origin_lat": 10.7725,
            "origin_lng": 106.6980,
            "dest_lat": 10.7495,
            "dest_lng": 106.6510,
            "current_time": "14:00",
            "is_raining": False,
        },
    )
    assert base_resp.status_code == 200
    base = base_resp.json()
    assert base["mode"] == "ride"
    assert base["distance_km"] > 6.0
    assert base["estimated_fare_vnd"] == 40_008
    assert base["is_rush_hour"] is False
    assert base["is_rain_mode"] is False
    assert f"{base['duration_min']} min ride" in base["label"]

    rush_rain_resp = await client.post(
        "/api/v1/transit/estimate",
        json={
            "origin_lat": 10.7725,
            "origin_lng": 106.6980,
            "dest_lat": 10.7495,
            "dest_lng": 106.6510,
            "current_time": "17:30",
            "is_raining": True,
        },
    )
    assert rush_rain_resp.status_code == 200
    rush_rain = rush_rain_resp.json()
    assert rush_rain["estimated_fare_vnd"] == 146_280
    assert rush_rain["is_rush_hour"] is True
    assert rush_rain["is_rain_mode"] is True
    assert rush_rain["duration_min"] == base["duration_min"] + 20
    assert f"{rush_rain['duration_min']} min ride" in rush_rain["label"]
    assert "GrabCar" in rush_rain["recommended_vehicles"]


@pytest.mark.integration
async def test_estimate_transit_rejects_outside_hcmc_and_invalid_coords(
    client: AsyncClient,
) -> None:
    """Coordinates outside HCMC bounding box or physical limits return HTTP 422."""
    # Hanoi coordinates — valid GPS, but outside HCMC bounding box
    outside_resp = await client.post(
        "/api/v1/transit/estimate",
        json={
            "origin_lat": 21.0285,
            "origin_lng": 105.8542,
            "dest_lat": 10.7798,
            "dest_lng": 106.6990,
        },
    )
    assert outside_resp.status_code == 422

    # Physically invalid latitude
    invalid_resp = await client.post(
        "/api/v1/transit/estimate",
        json={
            "origin_lat": 120.0,
            "origin_lng": 106.6953,
            "dest_lat": 10.7798,
            "dest_lng": 106.6990,
        },
    )
    assert invalid_resp.status_code == 422


@pytest.mark.integration
async def test_adapt_itinerary_validation_rejects_bad_types_and_too_many_items(
    client: AsyncClient,
) -> None:
    """Malformed transit fields and oversized item lists fail cleanly with HTTP 422."""
    bad_type_resp = await client.post(
        "/api/v1/transit/adapt",
        json={
            "is_traffic": True,
            "items": [
                {
                    "day_number": 1,
                    "place_name": "Dinh Độc Lập",
                    "transit_info": {"duration_min": "abc"},
                }
            ],
        },
    )
    assert bad_type_resp.status_code == 422

    too_many_resp = await client.post(
        "/api/v1/transit/adapt",
        json={
            "items": [{"day_number": 1, "place_name": f"Stop {i}"} for i in range(61)],
        },
    )
    assert too_many_resp.status_code == 422


@pytest.mark.integration
async def test_adapt_itinerary_rain_prefers_same_district_and_category_and_restores_exact_fare(
    client: AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    """
    Rain mode:
    - Prefers same-district + same-category indoor Place.
    - Does NOT jump to another district when target district has no indoor place.
    - Recalculates transit_info for replaced leg and restores exact original fare on off.
    """
    _, session_factory = test_database
    async with session_factory() as session:
        session.add_all(
            [
                Place(
                    id="q1-food-indoor",
                    name="Tiệm Bánh Mì Q1",
                    address="12 Lê Lợi, Quận 1",
                    district="Quận 1",
                    latitude=10.7730,
                    longitude=106.7000,
                    category="food",
                    is_indoor=True,
                    entry_fee_vnd=45000,
                    average_rating=4.9,
                    is_active=True,
                ),
                Place(
                    id="q1-culture-indoor",
                    name="Bảo tàng Mỹ thuật TP.HCM",
                    address="97A Phó Đức Chính, Quận 1",
                    district="Quận 1",
                    latitude=10.7698,
                    longitude=106.6995,
                    category="culture",
                    is_indoor=True,
                    entry_fee_vnd=30000,
                    average_rating=4.7,
                    is_active=True,
                ),
                Place(
                    id="q3-culture-indoor",
                    name="Bảo tàng Chứng tích Chiến tranh",
                    address="28 Võ Văn Tần, Quận 3",
                    district="Quận 3",
                    latitude=10.7795,
                    longitude=106.6921,
                    category="culture",
                    is_indoor=True,
                    entry_fee_vnd=40000,
                    average_rating=4.8,
                    is_active=True,
                ),
            ]
        )
        await session.commit()

    payload = {
        "day_number": 1,
        "is_raining": True,
        "is_traffic": False,
        "replace_outdoor": True,
        "items": [
            {
                "day_number": 1,
                "order_index": 1,
                "place_id": "start-dinh",
                "place_name": "Dinh Độc Lập",
                "district": "Quận 1",
                "latitude": 10.7769,
                "longitude": 106.6953,
                "category": "culture",
                "is_indoor": True,
                "visited": False,
            },
            {
                "day_number": 1,
                "order_index": 2,
                "place_id": "outdoor-street-q1",
                "place_name": "Phố đi bộ Nguyễn Huệ",
                "district": "Quận 1",
                "latitude": 10.7743,
                "longitude": 106.7037,
                "category": "culture",
                "is_indoor": False,
                "visited": False,
                "transit_info": {
                    "mode": "grab_bike",
                    "distance_km": 1.2,
                    "duration_min": 8,
                    "estimated_fare_vnd": 20000,
                    "label": "🚕 8 min ride (~₫20,000)",
                    "is_rain_mode": False,
                    "is_rush_hour": False,
                },
            },
            {
                "day_number": 1,
                "order_index": 3,
                "place_id": "outdoor-cangio",
                "place_name": "Rừng Sác Cần Giờ",
                "district": "Cần Giờ",
                "latitude": 10.4833,
                "longitude": 106.8667,
                "category": "nature",
                "is_indoor": False,
                "visited": False,
                "transit_info": {
                    "mode": "grab_bike",
                    "distance_km": 42.0,
                    "duration_min": 90,
                    "estimated_fare_vnd": 20000,
                    "label": "🚕 90 min ride (~₫20,000)",
                    "is_rain_mode": False,
                    "is_rush_hour": False,
                },
            },
        ],
    }

    resp1 = await client.post("/api/v1/transit/adapt", json=payload)
    assert resp1.status_code == 200
    data1 = resp1.json()
    assert data1["is_raining"] is True

    # Only Q1 stop replaced, and it chose culture (Bảo tàng Mỹ thuật) over higher-rated food
    assert len(data1["replaced_stops"]) == 1
    assert data1["replaced_stops"][0]["replacement_place_name"] == "Bảo tàng Mỹ thuật TP.HCM"

    swapped_stop = data1["items"][1]
    assert swapped_stop["place_name"] == "Bảo tàng Mỹ thuật TP.HCM"
    assert swapped_stop["transit_info"]["mode"] == "grab_car"
    assert swapped_stop["transit_info"]["is_rain_mode"] is True
    assert swapped_stop["transit_info"]["estimated_fare_vnd"] == 48_000

    # Cần Giờ stop kept in Cần Giờ (did NOT jump to Quận 3), leg recalculated & switched to car
    cangio_stop = data1["items"][2]
    assert cangio_stop["place_name"] == "Rừng Sác Cần Giờ"
    assert cangio_stop["district"] == "Cần Giờ"
    assert cangio_stop["transit_info"]["is_rain_mode"] is True
    cangio_original_fare = cangio_stop["transit_info"]["original_fare_vnd"]
    expected_cangio_rain_fare = 871_320  # GrabCar at 47.74 km, including rain surcharge
    assert cangio_original_fare == 233_352
    assert cangio_stop["transit_info"]["estimated_fare_vnd"] == expected_cangio_rain_fare

    # Calling again is idempotent
    resp2 = await client.post("/api/v1/transit/adapt", json={**payload, "items": data1["items"]})
    assert resp2.status_code == 200
    assert (
        resp2.json()["items"][2]["transit_info"]["estimated_fare_vnd"] == expected_cangio_rain_fare
    )

    # Disabling rain restores exact original fare (no / 1.5 rounding drift)
    off_resp = await client.post(
        "/api/v1/transit/adapt",
        json={
            "day_number": 1,
            "is_raining": False,
            "is_traffic": False,
            "items": resp2.json()["items"],
        },
    )
    assert off_resp.status_code == 200
    restored = off_resp.json()["items"][2]["transit_info"]
    assert restored["is_rain_mode"] is False
    assert restored["mode"] == "grab_bike"
    assert restored["estimated_fare_vnd"] == cangio_original_fare


@pytest.mark.integration
async def test_adapt_itinerary_traffic_applies_even_with_offpeak_current_time(
    client: AsyncClient,
) -> None:
    """`is_traffic: true` adds +20 min and syncs label even if `current_time` is '14:00'."""
    base_items = [
        {
            "day_number": 1,
            "order_index": 1,
            "place_name": "Dinh Độc Lập",
            "district": "Quận 1",
            "is_indoor": True,
            "transit_info": {
                "mode": "grab_bike",
                "distance_km": 2.5,
                "duration_min": 15,
                "estimated_fare_vnd": 25000,
                "label": "🚕 15 min ride (~₫25,000)",
                "is_rain_mode": False,
                "is_rush_hour": False,
            },
        }
    ]

    on_resp = await client.post(
        "/api/v1/transit/adapt",
        json={
            "day_number": 1,
            "is_traffic": True,
            "current_time": "14:00",
            "items": base_items,
        },
    )
    assert on_resp.status_code == 200
    on_data = on_resp.json()
    assert on_data["is_rush_hour"] is True
    assert on_data["items"][0]["transit_info"]["duration_min"] == 35
    assert on_data["items"][0]["transit_info"]["is_rush_hour"] is True
    assert "35 min ride" in on_data["items"][0]["transit_info"]["label"]

    # Idempotent second call
    on_again = await client.post(
        "/api/v1/transit/adapt",
        json={
            "day_number": 1,
            "is_traffic": True,
            "current_time": "14:00",
            "items": on_data["items"],
        },
    )
    assert on_again.status_code == 200
    assert on_again.json()["items"][0]["transit_info"]["duration_min"] == 35

    # Turn off traffic mode
    off_resp = await client.post(
        "/api/v1/transit/adapt",
        json={"day_number": 1, "is_traffic": False, "items": on_again.json()["items"]},
    )
    assert off_resp.status_code == 200
    assert off_resp.json()["is_rush_hour"] is False
    assert off_resp.json()["items"][0]["transit_info"]["duration_min"] == 15
    assert "15 min ride" in off_resp.json()["items"][0]["transit_info"]["label"]
    assert off_resp.json()["items"][0]["transit_info"]["is_rush_hour"] is False


@pytest.mark.integration
async def test_adapt_replace_outdoor_false_and_nullable_fields_safe(
    client: AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    """
    - `replace_outdoor: false` keeps outdoor stops unchanged even with indoor DB candidates.
    - `duration_min: None` and `estimated_fare_vnd: None` return 200 (never 500 TypeError).
    """
    _, session_factory = test_database
    async with session_factory() as session:
        session.add(
            Place(
                id="q1-indoor-museum",
                name="Bảo tàng TP.HCM",
                address="65 Lý Tự Trọng, Quận 1",
                district="Quận 1",
                latitude=10.7760,
                longitude=106.6996,
                category="culture",
                is_indoor=True,
                entry_fee_vnd=30000,
                average_rating=4.6,
                is_active=True,
            )
        )
        await session.commit()

    resp = await client.post(
        "/api/v1/transit/adapt",
        json={
            "day_number": 1,
            "is_raining": True,
            "is_traffic": True,
            "replace_outdoor": False,
            "items": [
                {
                    "day_number": 1,
                    "order_index": 1,
                    "place_name": "Nhà thờ Đức Bà",
                    "district": "Quận 1",
                    "category": "culture",
                    "is_indoor": False,
                    "transit_info": {
                        "mode": "grab_bike",
                        "distance_km": 1.0,
                        "duration_min": None,
                        "estimated_fare_vnd": None,
                        "label": "🚕 10 min ride",
                        "is_rain_mode": False,
                        "is_rush_hour": False,
                    },
                }
            ],
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert len(data["replaced_stops"]) == 0
    item = data["items"][0]
    assert item["place_name"] == "Nhà thờ Đức Bà"
    assert item["transit_info"]["is_rain_mode"] is True
    assert item["transit_info"]["is_rush_hour"] is True
    assert item["transit_info"]["duration_min"] == 35
    assert item["transit_info"]["estimated_fare_vnd"] == 48_000


@pytest.mark.integration
async def test_adapt_dedups_normalized_names_and_rejects_incompatible_category(
    client: AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    """
    - Stops already present under slight naming variations (e.g., parenthetical suffix)
      must NOT be picked as rain replacements.
    - An outdoor `park` stop is NOT replaced by an indoor `food` shop when no compatible
      indoor category exists in that district.
    """
    _, session_factory = test_database
    async with session_factory() as session:
        session.add_all(
            [
                Place(
                    id="q1-dinh-doc-lap",
                    name="Dinh Độc Lập",
                    address="135 Nam Kỳ Khởi Nghĩa, Quận 1",
                    district="Quận 1",
                    latitude=10.7770,
                    longitude=106.6953,
                    category="culture",
                    is_indoor=True,
                    entry_fee_vnd=65000,
                    average_rating=4.9,
                    is_active=True,
                ),
                Place(
                    id="q1-food-shop",
                    name="Quán Phở Quận 1",
                    address="10 Pasteur, Quận 1",
                    district="Quận 1",
                    latitude=10.7750,
                    longitude=106.7010,
                    category="food",
                    is_indoor=True,
                    entry_fee_vnd=60000,
                    average_rating=4.8,
                    is_active=True,
                ),
            ]
        )
        await session.commit()

    resp = await client.post(
        "/api/v1/transit/adapt",
        json={
            "day_number": 1,
            "is_raining": True,
            "replace_outdoor": True,
            "items": [
                {
                    "day_number": 1,
                    "order_index": 1,
                    "place_name": "Dinh Độc Lập (Hội trường Thống Nhất)",
                    "district": "Quận 1",
                    "category": "culture",
                    "is_indoor": True,
                },
                {
                    "day_number": 1,
                    "order_index": 2,
                    "place_name": "Công viên Tao Đàn",
                    "district": "Quận 1",
                    "category": "park",
                    "is_indoor": False,
                },
            ],
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    # Neither Dinh Độc Lập (duplicate) nor Quán Phở (food != park) should be picked
    assert len(data["replaced_stops"]) == 0
    assert data["items"][1]["place_name"] == "Công viên Tao Đàn"


@pytest.mark.integration
async def test_adapt_legacy_rain_off_recalculates_fare_without_original_fare(
    client: AsyncClient,
) -> None:
    """Turning off rain on legacy stops without `original_fare_vnd` recalculates fare."""
    resp = await client.post(
        "/api/v1/transit/adapt",
        json={
            "day_number": 1,
            "is_raining": False,
            "default_transport_mode": "grab_bike",
            "items": [
                {
                    "day_number": 1,
                    "order_index": 1,
                    "place_name": "Chợ Bến Thành",
                    "district": "Quận 1",
                    "is_indoor": True,
                    "transit_info": {
                        "mode": "grab_car",
                        "distance_km": 1.5,
                        "duration_min": 8,
                        "estimated_fare_vnd": 35000,
                        "label": "🚕 8 min ride (~₫35,000)",
                        "is_rain_mode": True,
                        "is_rush_hour": False,
                    },
                }
            ],
        },
    )
    assert resp.status_code == 200
    transit = resp.json()["items"][0]["transit_info"]
    assert transit["is_rain_mode"] is False
    assert transit["mode"] == "grab_bike"
    assert transit["estimated_fare_vnd"] == 13800
    assert "13,800" in transit["label"]


@pytest.mark.integration
async def test_transit_endpoints_enforce_rate_limit(client: AsyncClient) -> None:
    """Requests exceeding TRANSIT_MAX_REQUESTS within the sliding window return 429."""
    from app.core.rate_limit import TRANSIT_MAX_REQUESTS, TRANSIT_WINDOW_SECONDS

    payload = {
        "origin_lat": 10.7769,
        "origin_lng": 106.6953,
        "dest_lat": 10.7798,
        "dest_lng": 106.6990,
    }
    for _ in range(TRANSIT_MAX_REQUESTS):
        ok_resp = await client.post("/api/v1/transit/estimate", json=payload)
        assert ok_resp.status_code == 200

    blocked = await client.post("/api/v1/transit/estimate", json=payload)
    assert blocked.status_code == 429
    assert blocked.json()["detail"] == "TRANSIT_RATE_LIMITED"
    assert "retry-after" in blocked.headers
    retry_after = int(blocked.headers["retry-after"])
    assert 1 <= retry_after <= TRANSIT_WINDOW_SECONDS


@pytest.mark.integration
async def test_transit_rate_limit_does_not_clear_login_failures(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Calling /transit/* after 60s must never evict active 15-minute login failure tracking."""
    from app.core import rate_limit

    reg = await client.post(
        "/api/v1/auth/register",
        json={"username": "transit_isolation_user", "password": "SaigonTrip!2026"},
    )
    assert reg.status_code == 201

    now = 1_000.0
    monkeypatch.setattr(rate_limit, "time", MagicMock(monotonic=lambda: now))

    for _ in range(4):
        failed = await client.post(
            "/api/v1/auth/login",
            json={"username": "transit_isolation_user", "password": "WrongPassword99"},
        )
        assert failed.status_code == 401

    now += 61.0
    transit_resp = await client.post(
        "/api/v1/transit/estimate",
        json={
            "origin_lat": 10.7769,
            "origin_lng": 106.6953,
            "dest_lat": 10.7798,
            "dest_lng": 106.6990,
        },
    )
    assert transit_resp.status_code == 200

    fifth_fail = await client.post(
        "/api/v1/auth/login",
        json={"username": "transit_isolation_user", "password": "WrongPassword99"},
    )
    assert fifth_fail.status_code == 401

    blocked = await client.post(
        "/api/v1/auth/login",
        json={"username": "transit_isolation_user", "password": "SaigonTrip!2026"},
    )
    assert blocked.status_code == 429
    assert blocked.json()["detail"] == "AUTH_RATE_LIMITED"


@pytest.mark.integration
async def test_adapt_preserves_visited_stop_and_its_transit_history(
    client: AsyncClient,
) -> None:
    """Visited stops keep exact payload and transit_info under rain/rush without extra keys."""
    original_visited_transit = {
        "mode": "grab_bike",
        "distance_km": 1.2,
        "duration_min": 10,
        "estimated_fare_vnd": 20000,
        "label": "🚕 10 min ride (~₫20,000)",
        "is_rain_mode": False,
        "is_rush_hour": False,
    }
    original_visited_item = {
        "day_number": 1,
        "order_index": 1,
        "place_name": "Công viên Tao Đàn",
        "district": "Quận 1",
        "category": "park",
        "is_indoor": False,
        "visited": True,
        "transit_info": original_visited_transit,
    }
    resp = await client.post(
        "/api/v1/transit/adapt",
        json={
            "day_number": 1,
            "is_raining": True,
            "is_traffic": True,
            "replace_outdoor": True,
            "default_transport_mode": "grab_bike",
            "items": [
                original_visited_item,
                {
                    "day_number": 1,
                    "order_index": 2,
                    "place_name": "Chợ Bến Thành",
                    "district": "Quận 1",
                    "category": "shopping",
                    "is_indoor": True,
                    "visited": False,
                    "transit_info": {
                        "mode": "grab_bike",
                        "distance_km": 1.5,
                        "duration_min": 8,
                        "estimated_fare_vnd": 14000,
                        "label": "🚕 8 min ride (~₫14,000)",
                        "is_rain_mode": False,
                        "is_rush_hour": False,
                    },
                },
            ],
        },
    )
    assert resp.status_code == 200
    items = resp.json()["items"]
    assert items[0] == original_visited_item
    assert items[1]["transit_info"]["is_rain_mode"] is True
    assert items[1]["transit_info"]["is_rush_hour"] is True
    assert items[1]["transit_info"]["mode"] == "grab_car"
    assert items[1]["transit_info"]["duration_min"] == 28


@pytest.mark.integration
async def test_adapt_then_put_trip_preserves_visited_stop_without_extra_fields(
    client: AsyncClient,
) -> None:
    """Adapt followed by PUT /trips/{id} keeps the visited item dict byte-for-byte identical."""
    headers = {"x-session-id": "00000000-0000-4000-8000-000000000035"}
    visited_stop = {
        "match_reason": None,
        "day_number": 1,
        "order_index": 1,
        "place_id": "p-tao-dan",
        "place_name": "Công viên Tao Đàn",
        "district": "Quận 1",
        "category": "park",
        "is_indoor": False,
        "visited": True,
        "transit_info": {
            "mode": "grab_bike",
            "distance_km": 1.2,
            "duration_min": 10,
            "estimated_fare_vnd": 20000,
            "label": "🚕 10 min ride (~₫20,000)",
        },
    }
    unvisited_stop = {
        "day_number": 1,
        "order_index": 2,
        "place_id": "p-ben-thanh",
        "place_name": "Chợ Bến Thành",
        "district": "Quận 1",
        "category": "shopping",
        "is_indoor": True,
        "visited": False,
        "transit_info": {
            "mode": "grab_bike",
            "distance_km": 1.5,
            "duration_min": 8,
            "estimated_fare_vnd": 14000,
            "label": "🚕 8 min ride (~₫14,000)",
        },
    }

    create_resp = await client.post(
        "/api/v1/trips/",
        headers=headers,
        json={
            "title": "Adapt Put Isolation Trip",
            "days": 1,
            "itinerary_items": [visited_stop, unvisited_stop],
        },
    )
    assert create_resp.status_code == 201, create_resp.text
    trip_id = create_resp.json()["id"]

    adapt_resp = await client.post(
        "/api/v1/transit/adapt",
        json={
            "day_number": 1,
            "is_raining": True,
            "is_traffic": True,
            "replace_outdoor": True,
            "default_transport_mode": "grab_bike",
            "items": [visited_stop, unvisited_stop],
        },
    )
    assert adapt_resp.status_code == 200
    adapted_items = adapt_resp.json()["items"]
    assert adapted_items[0] == visited_stop

    put_resp = await client.put(
        f"/api/v1/trips/{trip_id}",
        headers=headers,
        json={"itinerary_items": adapted_items},
    )
    assert put_resp.status_code == 200, put_resp.text

    get_resp = await client.get(f"/api/v1/trips/{trip_id}", headers=headers)
    assert get_resp.status_code == 200
    persisted = get_resp.json()["itinerary_items"]
    assert persisted[0] == visited_stop
    assert persisted[1]["transit_info"]["is_rain_mode"] is True


@pytest.mark.integration
async def test_adapt_then_put_preserves_legacy_types_on_visited_stop(
    client: AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    """Legacy visited records (is_indoor=None, estimated_cost='', day_number='1') work with
    replace_outdoor=True and recalculate next leg from string coordinates without mutation."""
    _, session_factory = test_database
    async with session_factory() as session:
        session.add(
            Place(
                id="q1-legacy-indoor-swap",
                name="Bảo tàng Thành phố",
                address="65 Lý Tự Trọng, Quận 1",
                district="Quận 1",
                latitude=10.7760,
                longitude=106.6997,
                category="culture",
                is_indoor=True,
                entry_fee_vnd=30000,
                average_rating=4.7,
                is_active=True,
            )
        )
        await session.commit()

    headers = {"x-session-id": "00000000-0000-4000-8000-000000000036"}
    legacy_visited_stop = {
        "match_reason": None,
        "day_number": "1",
        "order_index": 1,
        "place_id": "p-legacy-tao-dan",
        "place_name": "Công viên Tao Đàn",
        "district": "Quận 1",
        "category": "park",
        "latitude": "10.7745",
        "longitude": "106.6922",
        "estimated_cost": "",
        "is_indoor": None,
        "visited": True,
        "transit_info": {
            "mode": "grab_bike",
            "distance_km": "1.2",
            "duration_min": "10",
            "estimated_fare_vnd": "20000",
            "label": "🚕 10 min ride (~₫20,000)",
        },
    }
    outdoor_stop_next = {
        "day_number": 1,
        "order_index": 2,
        "place_id": "p-outdoor-239",
        "place_name": "Công viên 23/9",
        "district": "Quận 1",
        "category": "park",
        "latitude": 10.7690,
        "longitude": 106.6930,
        "is_indoor": False,
        "visited": False,
        "transit_info": {
            "mode": "grab_bike",
            "distance_km": 0.6,
            "duration_min": 5,
            "estimated_fare_vnd": 0,
            "label": "🚶 5 min walk (600m)",
        },
    }

    create_resp = await client.post(
        "/api/v1/trips/",
        headers=headers,
        json={
            "title": "Legacy Type Preservation Trip",
            "days": 1,
            "itinerary_items": [legacy_visited_stop, outdoor_stop_next],
        },
    )
    assert create_resp.status_code == 201, create_resp.text
    trip_id = create_resp.json()["id"]

    adapt_resp = await client.post(
        "/api/v1/transit/adapt",
        json={
            "day_number": 1,
            "is_raining": True,
            "is_traffic": True,
            "replace_outdoor": True,
            "default_transport_mode": "grab_bike",
            "items": [legacy_visited_stop, outdoor_stop_next],
        },
    )
    assert adapt_resp.status_code == 200, adapt_resp.text
    adapt_data = adapt_resp.json()
    adapted_items = adapt_data["items"]

    # Visited legacy stop is untouched (including None, '', and string types)
    assert adapted_items[0] == legacy_visited_stop
    assert adapted_items[0]["is_indoor"] is None
    assert adapted_items[0]["estimated_cost"] == ""
    assert adapted_items[0]["day_number"] == "1"
    assert isinstance(adapted_items[0]["latitude"], str)
    assert isinstance(adapted_items[0]["transit_info"]["duration_min"], str)

    # Next outdoor stop walked replace_outdoor=True and recalculated distance from Stop 1
    assert len(adapt_data["replaced_stops"]) == 1
    assert adapted_items[1]["place_id"] == "q1-legacy-indoor-swap"
    assert adapted_items[1]["is_indoor"] is True
    assert adapted_items[1]["transit_info"]["distance_km"] > 0.8
    assert adapted_items[1]["transit_info"]["is_rain_mode"] is True
    assert adapted_items[1]["transit_info"]["is_rush_hour"] is True

    put_resp = await client.put(
        f"/api/v1/trips/{trip_id}",
        headers=headers,
        json={"itinerary_items": adapted_items},
    )
    assert put_resp.status_code == 200, put_resp.text

    get_resp = await client.get(f"/api/v1/trips/{trip_id}", headers=headers)
    assert get_resp.status_code == 200
    persisted = get_resp.json()["itinerary_items"]
    assert persisted[0] == legacy_visited_stop
    assert persisted[0]["is_indoor"] is None
    assert persisted[0]["estimated_cost"] == ""
    assert persisted[0]["day_number"] == "1"
    assert persisted[1]["place_id"] == "q1-legacy-indoor-swap"


@pytest.mark.integration
async def test_adapt_accepts_blank_string_transit_numbers(client: AsyncClient) -> None:
    """Blank numeric strings inside transit_info coerce to None instead of returning 422."""
    visited_with_blank_transit = {
        "day_number": 1,
        "order_index": 1,
        "place_id": "p-blank-visited",
        "place_name": "Nhà thờ Đức Bà",
        "is_indoor": False,
        "visited": True,
        "transit_info": {
            "mode": "grab_bike",
            "distance_km": "",
            "duration_min": "",
            "estimated_fare_vnd": "",
            "original_fare_vnd": "",
        },
    }
    open_with_blank_transit = {
        "day_number": 1,
        "order_index": 2,
        "place_id": "p-blank-open",
        "place_name": "Chợ Bến Thành",
        "is_indoor": True,
        "visited": False,
        "transit_info": {
            "mode": "grab_bike",
            "distance_km": "",
            "duration_min": "",
            "estimated_fare_vnd": "",
        },
    }
    resp = await client.post(
        "/api/v1/transit/adapt",
        json={
            "day_number": 1,
            "is_raining": True,
            "is_traffic": False,
            "replace_outdoor": False,
            "items": [visited_with_blank_transit, open_with_blank_transit],
        },
    )
    assert resp.status_code == 200, resp.text
    items = resp.json()["items"]
    assert items[0] == visited_with_blank_transit
    assert items[1]["transit_info"]["is_rain_mode"] is True
    assert items[1]["transit_info"]["mode"] == "grab_car"

    # Non-empty invalid text still yields 422 validation error
    bad_resp = await client.post(
        "/api/v1/transit/adapt",
        json={
            "day_number": 1,
            "is_raining": False,
            "items": [
                {
                    "day_number": 1,
                    "order_index": 1,
                    "place_name": "Chợ Bến Thành",
                    "transit_info": {"distance_km": "abc"},
                }
            ],
        },
    )
    assert bad_resp.status_code == 422


@pytest.mark.integration
async def test_adapt_self_drive_in_rain_keeps_zero_fare_and_no_ride_suggestions(
    client: AsyncClient,
) -> None:
    response = await client.post(
        "/api/v1/transit/adapt",
        json={
            "is_raining": True,
            "is_traffic": True,
            "replace_outdoor": False,
            "default_transport_mode": "self_drive",
            "member_count": 5,
            "items": [{"transit_info": {"mode": "self_drive", "duration_min": 10}}],
        },
    )
    assert response.status_code == 200
    data = response.json()
    assert data["recommended_vehicles"] == []
    leg = data["items"][0]["transit_info"]
    assert leg["mode"] == "self_drive"
    assert leg["estimated_fare_vnd"] == 0
    assert leg["duration_min"] == 30
    assert leg["is_rain_mode"] is True

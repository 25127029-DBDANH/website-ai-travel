"""T-220: adaptive suggestions come from the catalog, never from hard-coded places.

Regression for T-215 #6 (budget), #7 (rush hour) and #8 (rain): every suggested place_id
exists in the catalog and matches the type, the open hours and the area of the stop it
replaces; rain only offers indoor places; savings are the real price difference.
"""

from __future__ import annotations

import json
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import Place
from app.utils.transit_calculator import haversine_km

Q1 = (10.7769, 106.7009)


def _place(pid: str, type_code: str, category: str, **extra: Any) -> Place:
    lat, lng = extra.pop("at", Q1)
    roles = extra.pop("roles", None)
    return Place(
        id=pid,
        name=extra.pop("name", pid),
        address=f"{pid} street",
        district=extra.pop("district", "Quận 1"),
        latitude=lat,
        longitude=lng,
        category=category,
        type_code=type_code,
        is_indoor=extra.pop("indoor", True),
        open_time=extra.pop("open_time", "08:00"),
        close_time=extra.pop("close_time", "23:00"),
        entry_fee_vnd=extra.pop("fee", 50_000),
        average_rating=extra.pop("rating", 4.5),
        meal_roles=json.dumps(roles) if roles is not None else None,
        is_active=True,
        **extra,
    )


def _stop(order: int, pid: str, category: str, start: str, end: str, **extra: Any) -> dict:
    lat, lng = extra.pop("at", Q1)
    return {
        "day_number": 1,
        "order_index": order,
        "place_id": pid,
        "place_name": extra.pop("name", pid),
        "category": category,
        "district": extra.pop("district", "Quận 1"),
        "latitude": lat,
        "longitude": lng,
        "start_time": start,
        "end_time": end,
        "time_slot": f"{start} - {end}",
        "estimated_cost": extra.pop("cost", 0),
        "is_indoor": extra.pop("indoor", True),
        "visited": False,
        **extra,
    }


async def _seed(session_factory: async_sessionmaker[AsyncSession], places: list[Place]) -> set[str]:
    async with session_factory() as session:
        session.add_all(places)
        await session.commit()
    return {p.id for p in places}


async def _ask(client: AsyncClient, **body: Any) -> dict:
    response = await client.post("/api/v1/transit/alternatives", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def _ids(target: dict) -> list[str]:
    return [alt["place_id"] for alt in target["alternatives"]]


@pytest.mark.integration
async def test_rain_offers_indoor_open_places_of_the_same_kind_not_a_second_dinner(
    client: AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    """T-215 #8: an outdoor evening stop after dinner never becomes a restaurant or cafe."""
    _, session_factory = test_database
    catalog = await _seed(
        session_factory,
        [
            _place("dinner", "restaurant", "food", roles=["dinner"]),
            _place("book-street", "specialty_street", "shopping", indoor=False),
            _place("bookstore", "bookstore", "shopping", at=(10.7790, 106.7000)),
            _place("cinema", "cinema", "entertainment", at=(10.7800, 106.7010)),
            _place("museum-closed", "museum", "culture", close_time="17:00"),
            _place("eatery", "eatery", "food", roles=["lunch", "dinner"]),
            _place("cafe", "cafe", "cafe"),
            _place("park-out", "park", "park", indoor=False),
            _place("far-mall", "mall", "shopping", district="Quận 12", at=(10.8670, 106.6410)),
        ],
    )
    items = [
        _stop(0, "dinner", "food", "18:00", "19:20", meal="dinner", cost=200_000),
        _stop(1, "book-street", "shopping", "19:40", "20:40", indoor=False),
    ]

    data = await _ask(client, mode="rain", day_number=1, target_order_index=1, items=items)

    target = data["targets"][0]
    ids = _ids(target)
    assert ids, "rain must offer at least one indoor catalog place"
    assert set(ids) <= catalog
    assert set(ids).isdisjoint({"eatery", "cafe", "dinner", "museum-closed", "far-mall"})
    for alt in target["alternatives"]:
        assert alt["is_indoor"] is True
        assert alt["category"] != "food"
    first = target["alternatives"][0]
    assert first["place_id"] == "bookstore"  # same kind (shopping) ranks before cinema
    assert first["distance_km"] == pytest.approx(
        haversine_km(Q1[0], Q1[1], 10.7790, 106.7000), abs=0.001
    )


@pytest.mark.integration
async def test_budget_keeps_type_and_meal_role_and_reports_the_real_saving(
    client: AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    """T-215 #6: a bar stays a bar, dinner stays a dinner place; saving = price gap x members."""
    _, session_factory = test_database
    catalog = await _seed(
        session_factory,
        [
            _place("dinner", "restaurant", "food", roles=["dinner"], fee=300_000),
            _place("bar", "bar_pub", "entertainment", fee=200_000),
            _place("cheap-dinner", "eatery", "food", roles=["lunch", "dinner"], fee=60_000),
            _place("lunch-only", "eatery", "food", roles=["lunch"], fee=40_000),
            _place("cheap-bar", "bar_pub", "entertainment", fee=120_000),
            _place("pricey-bar", "bar_pub", "entertainment", fee=250_000),
            _place(
                "far-eatery",
                "eatery",
                "food",
                roles=["dinner"],
                fee=30_000,
                district="Phú Nhuận",
                at=(10.7990, 106.6800),
            ),
        ],
    )
    items = [
        _stop(0, "dinner", "food", "18:00", "19:20", meal="dinner", cost=300_000),
        _stop(1, "bar", "entertainment", "19:40", "21:00", cost=200_000),
    ]

    data = await _ask(client, mode="budget", day_number=1, items=items, member_count=2)

    by_order = {t["order_index"]: t for t in data["targets"]}
    assert set(by_order) == {0, 1}
    assert _ids(by_order[0]) == ["cheap-dinner"]
    assert _ids(by_order[1]) == ["cheap-bar"]
    for target in data["targets"]:
        assert set(_ids(target)) <= catalog
        for alt in target["alternatives"]:
            assert alt["savings_vnd"] == (target["estimated_cost"] - alt["estimated_cost"]) * 2
            assert alt["savings_vnd"] > 0
    assert data["targets"][0]["order_index"] == 0  # biggest saving first


@pytest.mark.integration
async def test_rush_offers_closer_open_places_of_the_same_type(
    client: AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    """T-215 #7: no hard-coded Q1 restaurants; distance is measured from the previous stop."""
    _, session_factory = test_database
    q3 = (10.7840, 106.6860)
    catalog = await _seed(
        session_factory,
        [
            _place("museum", "museum", "culture"),
            _place("q3-dinner", "restaurant", "food", roles=["dinner"], district="Quận 3", at=q3),
            _place("near-dinner", "restaurant", "food", roles=["dinner"], at=(10.7775, 106.7015)),
            _place(
                "near-closed",
                "restaurant",
                "food",
                roles=["dinner"],
                at=(10.7772, 106.7012),
                open_time="06:00",
                close_time="14:00",
            ),
            _place("near-cafe", "cafe", "cafe", at=(10.7770, 106.7010)),
        ],
    )
    items = [
        _stop(0, "museum", "culture", "15:00", "16:30"),
        _stop(1, "q3-dinner", "food", "17:30", "18:40", meal="dinner", district="Quận 3", at=q3),
    ]

    data = await _ask(client, mode="rush", day_number=1, target_order_index=1, items=items)

    target = data["targets"][0]
    assert target["distance_from"] == "previous"
    assert _ids(target) == ["near-dinner"]
    assert set(_ids(target)) <= catalog
    leg_km = haversine_km(Q1[0], Q1[1], q3[0], q3[1])
    assert target["alternatives"][0]["distance_km"] < leg_km


@pytest.mark.integration
async def test_rain_and_rush_require_a_target(client: AsyncClient) -> None:
    response = await client.post(
        "/api/v1/transit/alternatives", json={"mode": "rain", "day_number": 1, "items": []}
    )
    assert response.status_code == 422


@pytest.mark.integration
async def test_traffic_buffer_only_slows_legs_arriving_in_rush_hour(client: AsyncClient) -> None:
    """T-215 #7: "+20 min" belongs to the 17:00-19:00 legs, not to the morning ones."""
    leg = {"mode": "grab_bike", "distance_km": 3.0, "duration_min": 12, "estimated_fare_vnd": 20000}
    items = [
        _stop(0, "a", "culture", "09:00", "10:00", transit_info=dict(leg)),
        _stop(1, "b", "culture", "17:30", "18:30", transit_info=dict(leg)),
    ]
    response = await client.post(
        "/api/v1/transit/adapt", json={"day_number": 1, "is_traffic": True, "items": items}
    )
    assert response.status_code == 200, response.text
    morning, evening = (it["transit_info"] for it in response.json()["items"])
    assert (morning["duration_min"], morning["is_rush_hour"]) == (12, False)
    assert (evening["duration_min"], evening["is_rush_hour"]) == (32, True)

"""T-218: per-trip companion data (expenses, day anchors, packing) persisted on the backend."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from app.tests.conftest import create_trip

ITEMS = [
    {
        "day_number": 1,
        "order_index": 1,
        "place_id": "p-1",
        "place_name": "Dinh Độc Lập",
        "estimated_cost": 40000,
        "latitude": 10.7769,
        "longitude": 106.6956,
    },
    {
        "day_number": 1,
        "order_index": 2,
        "place_id": "p-2",
        "place_name": "Chợ Bến Thành",
        "estimated_cost": 0,
        "latitude": 10.7726,
        "longitude": 106.6982,
        "transit_info": {"mode": "grab_bike", "estimated_fare_vnd": 15000},
    },
]

ANCHORS = {
    "1": {
        "start": {"mode": "custom", "label": "Khách sạn A", "lat": 10.78, "lng": 106.70},
        "end": {"mode": "return_start", "visited": True},
    }
}

EXPENSES = {
    "overrides": {"exp-place-1-1-0": {"actual": 70000}},
    "removed": ["exp-transit-1-2-1"],
    "custom": [
        {
            "id": "custom-1700000000000",
            "name": "Nước suối",
            "amount": 120000,
            "category": "food",
            "day_number": 2,
        }
    ],
}


@pytest.fixture
def payload(trip_payload: dict[str, Any]) -> dict[str, Any]:
    return {**trip_payload, "member_count": 2, "companion": "couple", "itinerary_items": ITEMS}


async def _patch(client: AsyncClient, trip_id: str, body: dict[str, Any], **kwargs: Any):
    return await client.patch(f"/api/v1/trips/{trip_id}/companion", json=body, **kwargs)


@pytest.mark.integration
async def test_companion_round_trips_and_survives_itinerary_put(
    authenticated_client: AsyncClient, payload: dict[str, Any]
) -> None:
    trip = await create_trip(authenticated_client, payload)
    empty = await authenticated_client.get(f"/api/v1/trips/{trip['id']}/companion")
    assert empty.status_code == 200, empty.text
    assert empty.json()["companion"] == {
        "expenses": {"overrides": {}, "removed": [], "custom": []},
        "anchors": {},
        "packing": [],
        "anchor_transit_vnd": 0,
    }

    saved = await _patch(
        authenticated_client,
        trip["id"],
        {"expenses": EXPENSES, "anchors": ANCHORS, "packing": ["2", "5", "2"]},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["companion"]["packing"] == ["2", "5"]

    # A partial PATCH only replaces the section it sends.
    packing_only = await _patch(authenticated_client, trip["id"], {"packing": ["7"]})
    assert packing_only.status_code == 200, packing_only.text

    # A full itinerary PUT (what the trip page does on swap/visit) must not wipe it.
    put = await authenticated_client.put(
        f"/api/v1/trips/{trip['id']}", json={"itinerary_items": ITEMS}
    )
    assert put.status_code == 200, put.text

    detail = await authenticated_client.get(f"/api/v1/trips/{trip['id']}")
    assert detail.status_code == 200, detail.text
    companion = detail.json()["companion"]
    assert companion["packing"] == ["7"]
    assert companion["expenses"]["custom"][0]["name"] == "Nước suối"
    assert companion["expenses"]["custom"][0]["day_number"] == 2
    assert companion["expenses"]["overrides"] == {"exp-place-1-1-0": {"actual": 70000}}
    assert companion["expenses"]["removed"] == ["exp-transit-1-2-1"]
    assert companion["anchors"]["1"]["start"]["label"] == "Khách sạn A"
    assert companion["anchors"]["1"]["end"] == {
        "mode": "return_start",
        "label": None,
        "lat": None,
        "lng": None,
        "visited": True,
    }


@pytest.mark.integration
async def test_companion_is_owner_only(
    client: AsyncClient, authenticated_client: AsyncClient, payload: dict[str, Any]
) -> None:
    trip = await create_trip(authenticated_client, payload)
    other = await client.post(
        "/api/v1/auth/register",
        json={"username": f"qa_{uuid.uuid4().hex[:12]}", "password": "SaigonTrip!2026"},
        headers={"Authorization": ""},
    )
    assert other.status_code == 201, other.text
    other_headers = {"Authorization": f"Bearer {other.json()['token']}"}

    read = await client.get(f"/api/v1/trips/{trip['id']}/companion", headers=other_headers)
    write = await _patch(client, trip["id"], {"packing": ["1"]}, headers=other_headers)
    assert read.status_code == 404
    assert write.status_code == 404

    anonymous = await client.get(
        f"/api/v1/trips/{trip['id']}/companion", headers={"Authorization": ""}
    )
    assert anonymous.status_code == 401


@pytest.mark.integration
async def test_guest_companion_is_bound_to_its_session(
    client: AsyncClient, payload: dict[str, Any]
) -> None:
    session = {"x-session-id": str(uuid.uuid4())}
    created = await client.post("/api/v1/trips/", json=payload, headers=session)
    assert created.status_code == 201, created.text
    trip_id = created.json()["id"]

    own = await _patch(client, trip_id, {"packing": ["3"]}, headers=session)
    assert own.status_code == 200, own.text
    other = await _patch(
        client, trip_id, {"packing": ["4"]}, headers={"x-session-id": str(uuid.uuid4())}
    )
    assert other.status_code == 404


@pytest.mark.integration
@pytest.mark.parametrize(
    "body",
    [
        {"packing": ["x" * 33]},
        {"packing": [str(i) for i in range(31)]},
        {"anchors": {"15": {"start": {"lat": 10.78, "lng": 106.7}}}},
        {"anchors": {"1": {"start": {"lat": 40.0, "lng": 106.7}}}},
        {"anchors": {"1": {"end": {"mode": "custom"}}}},
        {"expenses": {"custom": [{"id": "custom-1", "name": "x" * 121, "amount": 1}]}},
        {"expenses": {"custom": [{"id": "custom-1", "name": "Taxi", "amount": -5}]}},
        {"expenses": {"custom": [{"id": "custom-1", "name": "Taxi", "amount": True}]}},
        {"expenses": {"overrides": {"bad id!": {"actual": 1}}}},
        {
            "expenses": {
                "custom": [{"id": f"custom-{i}", "name": "Taxi", "amount": 1} for i in range(101)]
            }
        },
        {"anchor_transit_vnd": 10**12},
        {"unknown_section": {}},
    ],
)
async def test_companion_rejects_invalid_or_oversized_payloads(
    authenticated_client: AsyncClient, payload: dict[str, Any], body: dict[str, Any]
) -> None:
    trip = await create_trip(authenticated_client, payload)
    response = await _patch(authenticated_client, trip["id"], body)
    assert response.status_code == 422, response.text


@pytest.mark.integration
async def test_shared_view_hides_expenses_anchors_and_packing(
    authenticated_client: AsyncClient, payload: dict[str, Any]
) -> None:
    trip = await create_trip(authenticated_client, payload)
    await _patch(
        authenticated_client,
        trip["id"],
        {"expenses": EXPENSES, "anchors": ANCHORS, "packing": ["1"], "anchor_transit_vnd": 9000},
    )
    link = await authenticated_client.post(f"/api/v1/trips/{trip['id']}/share")
    token = link.json()["token"]

    public = await authenticated_client.get(
        f"/api/v1/trips/shared/{token}", headers={"Authorization": ""}
    )
    assert public.status_code == 200, public.text
    body = public.json()
    assert body["companion"] is None
    assert body["budget_summary"]["total_estimated"] == 0
    assert body["trip"]["total_estimated"] == 0
    text = public.text
    assert body["budget_summary"]["anchor_transit_cost"] == 0
    for secret in ("Nước suối", "120000", "Khách sạn A", "9000"):
        assert secret not in text


@pytest.mark.integration
async def test_list_total_matches_detail_total_including_anchor_legs(
    authenticated_client: AsyncClient, payload: dict[str, Any]
) -> None:
    trip = await create_trip(authenticated_client, payload)
    before = (await authenticated_client.get(f"/api/v1/trips/{trip['id']}")).json()
    base_total = before["budget_summary"]["total_estimated"]

    saved = await _patch(
        authenticated_client, trip["id"], {"anchors": ANCHORS, "anchor_transit_vnd": 27600}
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["budget_summary"]["anchor_transit_cost"] == 27600
    assert saved.json()["budget_summary"]["total_estimated"] == base_total + 27600

    detail = (await authenticated_client.get(f"/api/v1/trips/{trip['id']}")).json()
    listed = (await authenticated_client.get("/api/v1/trips/me")).json()["trips"]
    listed_total = next(t["total_estimated"] for t in listed if t["id"] == trip["id"])
    assert detail["budget_summary"]["total_estimated"] == base_total + 27600
    assert detail["trip"]["total_estimated"] == base_total + 27600
    assert listed_total == detail["budget_summary"]["total_estimated"]


@pytest.mark.integration
async def test_clone_keeps_anchors_and_resets_expenses_and_packing(
    authenticated_client: AsyncClient, payload: dict[str, Any]
) -> None:
    trip = await create_trip(authenticated_client, payload)
    await _patch(
        authenticated_client,
        trip["id"],
        {"expenses": EXPENSES, "anchors": ANCHORS, "packing": ["1", "2"], "anchor_transit_vnd": 5},
    )
    clone = await authenticated_client.post(f"/api/v1/trips/{trip['id']}/clone")
    assert clone.status_code == 200, clone.text

    copied = (await authenticated_client.get(f"/api/v1/trips/{clone.json()['id']}")).json()
    companion = copied["companion"]
    assert companion["anchors"]["1"]["start"]["label"] == "Khách sạn A"
    assert companion["anchor_transit_vnd"] == 5
    assert companion["expenses"] == {"overrides": {}, "removed": [], "custom": []}
    assert companion["packing"] == []


@pytest.mark.integration
async def test_corrupt_companion_json_degrades_to_valid_sections(
    authenticated_client: AsyncClient, payload: dict[str, Any], test_database: Any
) -> None:
    from sqlalchemy import update

    from app.db.models import Trip

    trip = await create_trip(authenticated_client, payload)
    _, session_factory = test_database
    async with session_factory() as session:
        await session.execute(
            update(Trip)
            .where(Trip.id == trip["id"])
            .values(companion_json='{"packing": ["4"], "anchors": {"99": {}}}')
        )
        await session.commit()

    response = await authenticated_client.get(f"/api/v1/trips/{trip['id']}/companion")
    assert response.status_code == 200, response.text
    assert response.json()["companion"]["packing"] == ["4"]
    assert response.json()["companion"]["anchors"] == {}

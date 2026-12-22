"""Trip ownership, validation, clone, and share API tests."""

from __future__ import annotations

import pytest
from httpx import AsyncClient

from app.tests.conftest import create_trip


@pytest.mark.integration
async def test_create_trip_persists_a_valid_trip(
    authenticated_client: AsyncClient, trip_payload: dict[str, object]
) -> None:
    created = await create_trip(authenticated_client, trip_payload)

    assert created.get("id")
    assert created["title"] == trip_payload["title"]
    assert created["budget"] == trip_payload["budget"]
    assert created["days"] == trip_payload["days"]


@pytest.mark.integration
@pytest.mark.parametrize("days", [0, 15])
async def test_create_trip_rejects_days_outside_documented_range(
    authenticated_client: AsyncClient, trip_payload: dict[str, object], days: int
) -> None:
    response = await authenticated_client.post(
        "/api/v1/trips/", json={**trip_payload, "days": days}
    )

    assert response.status_code == 422, response.text


@pytest.mark.integration
async def test_trip_is_hidden_from_another_session(
    authenticated_client: AsyncClient, trip_payload: dict[str, object]
) -> None:
    created = await create_trip(authenticated_client, trip_payload)
    other = await authenticated_client.post(
        "/api/v1/auth/register",
        json={"username": "another_user", "password": "SaigonTrip!2026"},
    )
    assert other.status_code == 201, other.text

    response = await authenticated_client.get(
        f"/api/v1/trips/{created['id']}",
        headers={"Authorization": f"Bearer {other.json()['token']}"},
    )

    assert response.status_code == 404


@pytest.mark.integration
async def test_list_trips_is_limited_to_the_current_session(
    authenticated_client: AsyncClient, trip_payload: dict[str, object]
) -> None:
    own = await create_trip(authenticated_client, trip_payload)
    other = await authenticated_client.post(
        "/api/v1/auth/register",
        json={"username": "second_user", "password": "SaigonTrip!2026"},
    )
    assert other.status_code == 201, other.text
    await create_trip(
        authenticated_client,
        {**trip_payload, "start_location": "Quận 3"},
        auth_token=other.json()["token"],
    )

    response = await authenticated_client.get("/api/v1/trips/me")

    assert response.status_code == 200, response.text
    rows = response.json().get("trips", [])
    assert [row["id"] for row in rows] == [own["id"]]


@pytest.mark.integration
async def test_update_and_delete_trip(
    authenticated_client: AsyncClient, trip_payload: dict[str, object]
) -> None:
    created = await create_trip(authenticated_client, trip_payload)
    updated = await authenticated_client.put(
        f"/api/v1/trips/{created['id']}", json={"title": "Saigon weekend"}
    )

    assert updated.status_code == 200, updated.text
    assert updated.json()["title"] == "Saigon weekend"

    deleted = await authenticated_client.delete(f"/api/v1/trips/{created['id']}")
    missing = await authenticated_client.get(f"/api/v1/trips/{created['id']}")
    assert deleted.status_code == 200
    assert missing.status_code == 404


@pytest.mark.integration
async def test_duplicate_trip_has_a_new_id(
    authenticated_client: AsyncClient, trip_payload: dict[str, object]
) -> None:
    original = await create_trip(authenticated_client, trip_payload)
    response = await authenticated_client.post(f"/api/v1/trips/{original['id']}/clone")

    assert response.status_code == 200, response.text
    duplicate = response.json()
    assert duplicate.get("id")
    assert duplicate["id"] != original["id"]


@pytest.mark.integration
async def test_shared_trip_is_read_only_and_omits_private_fields(
    authenticated_client: AsyncClient, trip_payload: dict[str, object]
) -> None:
    created = await create_trip(authenticated_client, trip_payload)
    created_link = await authenticated_client.post(f"/api/v1/trips/{created['id']}/share")
    assert created_link.status_code == 200, created_link.text
    token = created_link.json()["token"]

    public_view = await authenticated_client.get(f"/api/v1/trips/shared/{token}")
    assert public_view.status_code == 200, public_view.text
    payload = public_view.json()
    assert "session_id" not in payload.get("trip", {})
    assert "user_id" not in payload.get("trip", {})

    revoked = await authenticated_client.delete(f"/api/v1/trips/{created['id']}/share")
    old_link = await authenticated_client.get(f"/api/v1/trips/shared/{token}")
    assert revoked.status_code == 200, revoked.text
    assert old_link.status_code == 404


@pytest.mark.integration
async def test_checked_in_item_is_locked_against_patch_and_put(
    authenticated_client: AsyncClient, trip_payload: dict[str, object]
) -> None:
    items = [
        {
            "day_number": 1,
            "order_index": 1,
            "place_id": "p-1",
            "place_name": "Shin Coffee",
            "category": "cafe",
            "estimated_cost": 45000,
            "visited": False,
            "is_accepted": False,
            "transit_info": {"mode": "grab_car", "distance_km": 0.5, "estimated_fare_vnd": 32000},
        },
        {
            "day_number": 1,
            "order_index": 2,
            "place_id": "p-2",
            "place_name": "Phở Quỳnh",
            "category": "food",
            "estimated_cost": 85000,
            "visited": False,
            "is_accepted": False,
            "transit_info": {"mode": "grab_car", "distance_km": 1.1, "estimated_fare_vnd": 32000},
        },
    ]
    created = await create_trip(authenticated_client, {**trip_payload, "itinerary_items": items})

    checked = await authenticated_client.patch(
        f"/api/v1/trips/{created['id']}/items/1/1", json={"visited": True}
    )
    assert checked.status_code == 200, checked.text

    # Further PATCH on visited item must fail with 409 ITEM_VISITED_LOCKED
    uncheck = await authenticated_client.patch(
        f"/api/v1/trips/{created['id']}/items/1/1", json={"visited": False}
    )
    assert uncheck.status_code == 409
    assert uncheck.json()["detail"] == "ITEM_VISITED_LOCKED"

    accept_locked = await authenticated_client.patch(
        f"/api/v1/trips/{created['id']}/items/1/1", json={"is_accepted": True}
    )
    assert accept_locked.status_code == 409
    assert accept_locked.json()["detail"] == "ITEM_VISITED_LOCKED"

    # PUT attempting to swap/uncheck/mutate transit_info of visited item must also 409
    locked_items = checked.json()["items"]
    mutated_put = await authenticated_client.put(
        f"/api/v1/trips/{created['id']}",
        json={
            "itinerary_items": [
                {**locked_items[0], "place_name": "Hacked Stop"},
                locked_items[1],
            ]
        },
    )
    assert mutated_put.status_code == 409
    assert mutated_put.json()["detail"] == "ITEM_VISITED_LOCKED"

    # PUT attempting to tamper with estimated_cost, times, or coordinates of visited item must 409
    for field, tampered_value in (
        ("estimated_cost", 999999),
        ("start_time", "09:00"),
        ("end_time", "11:00"),
        ("latitude", 10.99),
    ):
        tampered_put = await authenticated_client.put(
            f"/api/v1/trips/{created['id']}",
            json={
                "itinerary_items": [
                    {**locked_items[0], field: tampered_value},
                    locked_items[1],
                ]
            },
        )
        assert tampered_put.status_code == 409
        assert tampered_put.json()["detail"] == "ITEM_VISITED_LOCKED"

    # PUT keeping visited item 1 untouched while swapping unvisited item 2 must succeed
    valid_put = await authenticated_client.put(
        f"/api/v1/trips/{created['id']}",
        json={
            "itinerary_items": [
                locked_items[0],
                {**locked_items[1], "place_name": "Cơm Tấm Ba Ghiền", "estimated_cost": 55000},
            ]
        },
    )
    assert valid_put.status_code == 200, valid_put.text


@pytest.mark.integration
async def test_clone_and_shared_trip_reset_visited_and_strip_checkin(
    authenticated_client: AsyncClient, trip_payload: dict[str, object]
) -> None:
    items = [
        {
            "day_number": 1,
            "order_index": 1,
            "place_id": "p-1",
            "place_name": "Shin Coffee",
            "category": "cafe",
            "estimated_cost": 45000,
            "visited": False,
            "is_accepted": True,
        }
    ]
    created = await create_trip(authenticated_client, {**trip_payload, "itinerary_items": items})

    checked = await authenticated_client.patch(
        f"/api/v1/trips/{created['id']}/items/1/1",
        json={"visited": True, "photo_url": "/media/private.jpg", "note": "Private checkin"},
    )
    assert checked.status_code == 200, checked.text

    shared_link = await authenticated_client.post(f"/api/v1/trips/{created['id']}/share")
    assert shared_link.status_code == 200, shared_link.text
    token = shared_link.json()["token"]

    # Public view resets visited=False and removes check-in metadata
    public_resp = await authenticated_client.get(f"/api/v1/trips/shared/{token}")
    assert public_resp.status_code == 200, public_resp.text
    pub_item = public_resp.json()["itinerary_items"][0]
    assert pub_item["visited"] is False
    assert "checkin_note" not in pub_item
    assert "checkin_photo" not in pub_item

    # Direct clone resets visited=False and allows subsequent PATCH edits
    cloned = await authenticated_client.post(f"/api/v1/trips/{created['id']}/clone")
    assert cloned.status_code == 200, cloned.text
    cloned_id = cloned.json()["id"]
    cloned_detail = await authenticated_client.get(f"/api/v1/trips/{cloned_id}")
    assert cloned_detail.status_code == 200
    cloned_item = cloned_detail.json()["itinerary_items"][0]
    assert cloned_item["visited"] is False
    assert "checkin_note" not in cloned_item
    patch_cloned = await authenticated_client.patch(
        f"/api/v1/trips/{cloned_id}/items/1/1", json={"visited": True}
    )
    assert patch_cloned.status_code == 200, patch_cloned.text

    # Clone from shared link also resets visited=False
    shared_cloned = await authenticated_client.post(f"/api/v1/trips/shared/{token}/clone")
    assert shared_cloned.status_code == 200, shared_cloned.text
    shared_cloned_id = shared_cloned.json()["id"]
    shared_cloned_detail = await authenticated_client.get(f"/api/v1/trips/{shared_cloned_id}")
    assert shared_cloned_detail.json()["itinerary_items"][0]["visited"] is False
    patch_shared = await authenticated_client.patch(
        f"/api/v1/trips/{shared_cloned_id}/items/1/1", json={"visited": True}
    )
    assert patch_shared.status_code == 200, patch_shared.text


@pytest.mark.integration
async def test_update_trip_rejects_duplicate_slots_and_invalid_item_payloads_returns_422(
    authenticated_client: AsyncClient, trip_payload: dict[str, object]
) -> None:
    items = [
        {
            "day_number": 1,
            "order_index": 1,
            "place_id": "p-1",
            "place_name": "Shin Coffee",
            "category": "cafe",
            "estimated_cost": 45000,
            "visited": False,
        },
        {
            "day_number": 1,
            "order_index": 2,
            "place_id": "p-2",
            "place_name": "Phở Quỳnh",
            "category": "food",
            "estimated_cost": 85000,
            "visited": False,
        },
    ]
    created = await create_trip(authenticated_client, {**trip_payload, "itinerary_items": items})

    checked = await authenticated_client.patch(
        f"/api/v1/trips/{created['id']}/items/1/1", json={"visited": True}
    )
    assert checked.status_code == 200, checked.text
    locked_items = checked.json()["items"]

    # Duplicate (day_number, order_index) spoofing a visited item bypass must fail with 422
    dup_resp = await authenticated_client.put(
        f"/api/v1/trips/{created['id']}",
        json={
            "itinerary_items": [
                {**locked_items[0], "place_name": "Hacked", "visited": False},
                locked_items[0],
            ]
        },
    )
    assert dup_resp.status_code == 422, dup_resp.text

    # Non-numeric estimated_cost must fail with 422 (never 500)
    bad_cost = await authenticated_client.put(
        f"/api/v1/trips/{created['id']}",
        json={
            "itinerary_items": [
                locked_items[0],
                {**locked_items[1], "estimated_cost": "abc"},
            ]
        },
    )
    assert bad_cost.status_code == 422, bad_cost.text

    # Unsafe javascript: and SVG data URI schemes must be rejected with 422 on both PUT & PATCH
    for bad_url in ("javascript:alert(1)", "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="):
        bad_put = await authenticated_client.put(
            f"/api/v1/trips/{created['id']}",
            json={
                "itinerary_items": [
                    locked_items[0],
                    {**locked_items[1], "checkin_photo": bad_url},
                ]
            },
        )
        assert bad_put.status_code == 422, bad_put.text

        bad_patch = await authenticated_client.patch(
            f"/api/v1/trips/{created['id']}/items/1/2",
            json={"photo_url": bad_url},
        )
        assert bad_patch.status_code == 422, bad_patch.text

    # Valid base64 raster PNG and PUT visited transition stamping checkin_time
    good_put = await authenticated_client.put(
        f"/api/v1/trips/{created['id']}",
        json={
            "itinerary_items": [
                locked_items[0],
                {
                    **locked_items[1],
                    "visited": True,
                    "checkin_photo": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
                },
            ]
        },
    )
    assert good_put.status_code == 200, good_put.text
    detail_after = await authenticated_client.get(f"/api/v1/trips/{created['id']}")
    assert detail_after.status_code == 200
    assert detail_after.json()["itinerary_items"][1].get("checkin_time")


@pytest.mark.integration
async def test_patch_visited_item_idempotent_retry_returns_200_while_mutation_returns_409(
    authenticated_client: AsyncClient, trip_payload: dict[str, object]
) -> None:
    items = [
        {
            "day_number": 1,
            "order_index": 1,
            "place_id": "p-1",
            "place_name": "Shin Coffee",
            "category": "cafe",
            "estimated_cost": 45000,
            "visited": False,
        }
    ]
    created = await create_trip(authenticated_client, {**trip_payload, "itinerary_items": items})

    first = await authenticated_client.patch(
        f"/api/v1/trips/{created['id']}/items/1/1", json={"visited": True}
    )
    assert first.status_code == 200, first.text
    first_time = first.json()["items"][0]["checkin_time"]

    # Idempotent mobile retry of {"visited": true} returns 200 without modifying checkin_time
    retry = await authenticated_client.patch(
        f"/api/v1/trips/{created['id']}/items/1/1", json={"visited": True}
    )
    assert retry.status_code == 200, retry.text
    assert retry.json()["items"][0]["checkin_time"] == first_time

    # Any actual mutation still returns 409 ITEM_VISITED_LOCKED
    for payload in ({"visited": False}, {"note": "tamper"}, {"is_accepted": False}):
        mut = await authenticated_client.patch(
            f"/api/v1/trips/{created['id']}/items/1/1", json=payload
        )
        assert mut.status_code == 409, mut.text
        assert mut.json()["detail"] == "ITEM_VISITED_LOCKED"


@pytest.mark.integration
async def test_food_activity_in_lunch_window_keeps_non_meal_role_while_legacy_infers_lunch(
    authenticated_client: AsyncClient, trip_payload: dict[str, object]
) -> None:
    items = [
        {
            "day_number": 1,
            "order_index": 1,
            "place_id": "food-act",
            "place_name": "Soul Ben Thanh Restaurant & Bar",
            "category": "food",
            "start_time": "11:00",
            "end_time": "12:00",
            "activity_kind": "food",
            "meal": None,
            "is_lunch": False,
        },
        {
            "day_number": 1,
            "order_index": 2,
            "place_id": "legacy-lunch",
            "place_name": "Cơm Tấm Cũ",
            "category": "food",
            "start_time": "12:15",
            "end_time": "13:15",
        },
    ]
    created = await create_trip(authenticated_client, {**trip_payload, "itinerary_items": items})
    detail = (await authenticated_client.get(f"/api/v1/trips/{created['id']}")).json()
    act, leg = detail["itinerary_items"]
    assert act["activity_kind"] == "food" and act["meal"] is None and act["is_lunch"] is False
    assert leg["meal"] == "lunch" and leg["is_lunch"] is True

    patched = await authenticated_client.patch(
        f"/api/v1/trips/{created['id']}/items/1/1", json={"is_accepted": True}
    )
    assert patched.status_code == 200
    p_act, p_leg = patched.json()["items"]
    assert p_act["activity_kind"] == "food" and p_act["meal"] is None and p_act["is_lunch"] is False
    assert p_leg["meal"] == "lunch" and p_leg["is_lunch"] is True

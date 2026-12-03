"""Regression coverage for privacy-safe shared-trip reads and clones."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

import pytest
from httpx import AsyncClient

from app.tests.conftest import create_trip


@pytest.mark.integration
async def test_shared_read_and_clone_hide_private_data_but_keep_public_prices(
    authenticated_client: AsyncClient,
    trip_payload: dict[str, Any],
) -> None:
    owner_trip = await create_trip(
        authenticated_client,
        {
            **trip_payload,
            "title": "Private owner trip",
            "budget": 7_500_000,
            "special_notes": "Phòng 402 KS Rex; số điện thoại 0900000000",
            "travel_date": "2026-12-20",
            "start_location": "Hẻm 51/25/1 Nguyễn Trãi, Phường 2, Quận 5",
            "start_lat": 10.7559,
            "start_lng": 106.6812,
            "itinerary_items": [
                {
                    "place_name": "Bảo tàng Thành phố",
                    "estimated_cost": 45_000,
                    "expense_amount": 65_000,
                    "checkin_photo": "https://example.com/private-checkin.jpg",
                    "note": "Ghi chú riêng của chủ chuyến",
                    "visited": True,
                    "checkin_time": "2026-12-01T10:30:00",
                }
            ],
        },
    )
    shared = await authenticated_client.post(f"/api/v1/trips/{owner_trip['id']}/share")
    assert shared.status_code == 200, shared.text
    share_token = shared.json()["token"]

    public_view = await authenticated_client.get(f"/api/v1/trips/shared/{share_token}")
    assert public_view.status_code == 200, public_view.text
    public_body = public_view.json()
    public_trip = public_body["trip"]
    public_item = public_body["itinerary_items"][0]
    assert public_trip["budget"] == 0
    assert public_trip["total_estimated"] == 0
    assert public_trip["special_notes"] is None
    assert public_trip["travel_date"] is None
    assert public_trip["start_location"] is None
    assert public_trip["start_lat"] is None and public_trip["start_lng"] is None
    assert public_item["estimated_cost"] == 45_000
    assert "expense_amount" not in public_item
    assert "checkin_photo" not in public_item
    assert "checkin_time" not in public_item
    assert "note" not in public_item
    assert public_item["visited"] is False

    second_account = await authenticated_client.post(
        "/api/v1/auth/register",
        json={
            "username": f"qa_clone_{uuid4().hex[:10]}",
            "password": "SaigonTrip!2026",
        },
    )
    assert second_account.status_code == 201, second_account.text
    clone_headers = {"Authorization": f"Bearer {second_account.json()['token']}"}
    cloned = await authenticated_client.post(
        f"/api/v1/trips/shared/{share_token}/clone",
        headers=clone_headers,
    )
    assert cloned.status_code == 200, cloned.text
    clone_trip = cloned.json()["trip"]
    assert clone_trip["budget"] == 5_000_000
    assert clone_trip["total_estimated"] > 0
    assert clone_trip["special_notes"] is None
    assert clone_trip["travel_date"] is None
    # The clone falls back to the generic default, never the owner's address.
    assert "Hẻm 51/25/1" not in (clone_trip["start_location"] or "")
    assert clone_trip["start_lat"] != 10.7559 and clone_trip["start_lng"] != 106.6812

    clone_detail = await authenticated_client.get(
        f"/api/v1/trips/{cloned.json()['id']}",
        headers=clone_headers,
    )
    assert clone_detail.status_code == 200, clone_detail.text
    clone_item = clone_detail.json()["itinerary_items"][0]
    assert clone_detail.json()["budget_summary"]["total_budget"] == 5_000_000
    assert clone_detail.json()["budget_summary"]["health"] != "over_budget"
    assert (
        clone_detail.json()["trip"]["total_estimated"]
        == clone_detail.json()["budget_summary"]["total_estimated"]
    )
    assert clone_item["estimated_cost"] == 45_000
    assert "expense_amount" not in clone_item
    assert "checkin_photo" not in clone_item
    assert "checkin_time" not in clone_item
    assert "note" not in clone_item
    assert clone_item["visited"] is False

    original_detail = await authenticated_client.get(f"/api/v1/trips/{owner_trip['id']}")
    assert original_detail.status_code == 200, original_detail.text
    assert original_detail.json()["trip"]["travel_date"] == "2026-12-20"
    assert original_detail.json()["itinerary_items"][0]["visited"] is True


@pytest.mark.integration
async def test_clone_of_expensive_trip_gets_budget_above_estimate(
    authenticated_client: AsyncClient,
    trip_payload: dict[str, Any],
) -> None:
    owner_trip = await create_trip(
        authenticated_client,
        {
            **trip_payload,
            "title": "Big group trip",
            "budget": 30_000_000,
            "itinerary_items": [
                {"place_name": "Du thuyền sông Sài Gòn", "estimated_cost": 6_000_000}
            ],
        },
    )
    shared = await authenticated_client.post(f"/api/v1/trips/{owner_trip['id']}/share")
    token = shared.json()["token"]
    other = await authenticated_client.post(
        "/api/v1/auth/register",
        json={"username": f"qa_big_{uuid4().hex[:10]}", "password": "SaigonTrip!2026"},
    )
    headers = {"Authorization": f"Bearer {other.json()['token']}"}
    cloned = await authenticated_client.post(f"/api/v1/trips/shared/{token}/clone", headers=headers)
    assert cloned.status_code == 200, cloned.text
    detail = await authenticated_client.get(f"/api/v1/trips/{cloned.json()['id']}", headers=headers)
    summary = detail.json()["budget_summary"]
    assert summary["total_estimated"] > 5_000_000
    assert summary["total_budget"] > summary["total_estimated"]
    assert summary["health"] == "under_budget"

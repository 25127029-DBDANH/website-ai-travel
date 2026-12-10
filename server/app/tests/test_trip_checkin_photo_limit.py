"""T-213: check-in photo uploads are capped; itineraries saved before the cap still validate."""

from __future__ import annotations

import pytest
from httpx import AsyncClient
from pydantic import ValidationError

from app.schemas.trip import (
    CHECKIN_PHOTO_TOO_LARGE,
    MAX_CHECKIN_DATA_URL_CHARS,
    ItineraryItemIn,
    TripItemUpdate,
)
from app.tests.conftest import create_trip


def _data_url(total_chars: int, mime: str = "image/jpeg") -> str:
    prefix = f"data:{mime};base64,"
    return prefix + "A" * (total_chars - len(prefix))


@pytest.mark.parametrize("mime", ["image/jpeg", "image/webp"])
def test_checkin_upload_at_the_limit_is_accepted(mime: str) -> None:
    url = _data_url(MAX_CHECKIN_DATA_URL_CHARS, mime)
    assert TripItemUpdate(photo_url=url).photo_url == url


@pytest.mark.parametrize("extra", [1, 1_300_000])
def test_checkin_upload_over_the_limit_is_rejected_with_a_clear_message(extra: int) -> None:
    with pytest.raises(ValidationError, match=CHECKIN_PHOTO_TOO_LARGE) as exc_info:
        TripItemUpdate(photo_url=_data_url(MAX_CHECKIN_DATA_URL_CHARS + extra))
    assert "1,500,000" in str(exc_info.value)
    assert exc_info.value.errors()[0]["loc"] == ("photo_url",)


def test_checkin_limit_keeps_other_photo_rules() -> None:
    https_url = "https://example.com/a.jpg"
    assert TripItemUpdate(photo_url=https_url).photo_url == https_url
    assert TripItemUpdate(photo_url=None).photo_url is None
    with pytest.raises(ValidationError, match="unsafe photo URL"):
        TripItemUpdate(photo_url="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")


def test_stored_itinerary_photo_above_the_checkin_limit_still_validates() -> None:
    # PUT /trips re-sends the stored itinerary; photos saved before T-213 could reach ~2.8M chars.
    legacy = _data_url(2_000_000)
    item = ItineraryItemIn(day_number=1, order_index=1, visited=True, checkin_photo=legacy)
    assert item.checkin_photo == legacy


@pytest.mark.integration
async def test_patch_checkin_rejects_an_oversized_photo_and_accepts_a_resized_retry(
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
    url = f"/api/v1/trips/{created['id']}/items/1/1"

    too_big = await authenticated_client.patch(
        url, json={"visited": True, "photo_url": _data_url(MAX_CHECKIN_DATA_URL_CHARS + 1)}
    )
    assert too_big.status_code == 422, too_big.text[:300]
    detail = too_big.json()["detail"]
    assert detail[0]["loc"] == ["body", "photo_url"]
    assert CHECKIN_PHOTO_TOO_LARGE in detail[0]["msg"]

    # The rejected upload did not lock the stop, so the resized photo is saved.
    resized = _data_url(800_000, "image/webp")
    saved = await authenticated_client.patch(url, json={"visited": True, "photo_url": resized})
    assert saved.status_code == 200, saved.text[:300]
    stored = saved.json()["items"][0]
    assert stored["visited"] is True
    assert stored["checkin_photo"] == resized

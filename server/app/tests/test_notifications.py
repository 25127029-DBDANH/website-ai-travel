"""Notification, broadcast and Gemini status API tests (SQLite, no live services)."""

from __future__ import annotations

import importlib
import importlib.util
import json
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import DateTime, func, inspect, select, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.schema import CreateIndex, CreateTable

from app.api.v1.endpoints import auth
from app.core.config import settings
from app.core.trip_migrations import upgrade_trip_ownership_schema
from app.db import session as session_module
from app.db.migrations import ensure_schema
from app.db.models import Notification, NotificationRead, PasswordResetToken, Trip, User
from app.db.session import create_tables
from app.schemas.ai import ConceptResponse
from app.services import notification_service
from app.services.gemini_service import GeminiService
from app.services.notification_service import create_notification, safe_create_notification
from app.tests.conftest import create_trip
from app.utils.time import utc_now

API = "/api/v1/notifications"
PASSWORD = "SaigonTrip!2026"
NEW_PASSWORD = "NewSaigonTrip!2027"
Factory = async_sessionmaker[AsyncSession]


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _guest() -> dict[str, str]:
    return {"x-session-id": str(uuid4())}


async def _register(client: AsyncClient, guest: dict[str, str] | None = None) -> dict[str, Any]:
    response = await client.post(
        "/api/v1/auth/register",
        json={"username": f"qa_{uuid4().hex[:12]}", "password": PASSWORD},
        headers=guest,
    )
    assert response.status_code == 201, response.text
    return response.json()


async def _list(client: AsyncClient, headers: dict[str, str], **params: Any) -> dict[str, Any]:
    response = await client.get(API, headers=headers, params=params)
    assert response.status_code == 200, response.text
    return response.json()


def _types(listing: dict[str, Any]) -> list[str]:
    return [item["type"] for item in listing["items"]]


def _one(listing: dict[str, Any], notif_type: str) -> dict[str, Any]:
    matches = [item for item in listing["items"] if item["type"] == notif_type]
    assert len(matches) == 1, f"expected exactly one {notif_type}, got {_types(listing)}"
    return matches[0]


async def _count(factory: Factory, **filters: Any) -> int:
    async with factory() as db:
        stmt = select(func.count()).select_from(Notification)
        for column, value in filters.items():
            stmt = stmt.where(getattr(Notification, column) == value)
        return int(await db.scalar(stmt) or 0)


def _freeze_vn_clock(monkeypatch: pytest.MonkeyPatch, instant_utc: datetime) -> None:
    class FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> datetime:  # type: ignore[override]
            return instant_utc.astimezone(tz)

    monkeypatch.setattr(notification_service, "datetime", FrozenDatetime)


# ---------------------------------------------------------------------------
# auth, IDOR and isolation
# ---------------------------------------------------------------------------
@pytest.mark.integration
async def test_notifications_require_user_or_guest_session(client: AsyncClient) -> None:
    assert (await client.get(API)).status_code == 401
    assert (await client.post(f"{API}/read-all")).status_code == 401
    assert (await client.post(f"{API}/abc/read")).status_code == 401
    assert (await client.get("/api/v1/system/status")).status_code == 200


@pytest.mark.integration
async def test_idor_user_guest_and_cross_owner_reads_return_404(
    client: AsyncClient, trip_payload: dict[str, Any]
) -> None:
    user_a = _bearer((await _register(client))["token"])
    user_b = _bearer((await _register(client))["token"])
    guest_a, guest_b = _guest(), _guest()
    for headers in (user_a, guest_a):
        created = await client.post("/api/v1/trips/", json=trip_payload, headers=headers)
        assert created.status_code == 201, created.text

    notif_a = _one(await _list(client, user_a), "trip_created")
    notif_guest = _one(await _list(client, guest_a), "trip_created")

    for intruder in (user_b, guest_b, guest_a):
        denied = await client.post(f"{API}/{notif_a['id']}/read", headers=intruder)
        assert denied.status_code == 404
        assert denied.json()["detail"] == "NOTIFICATION_NOT_FOUND"
    for intruder in (user_a, user_b, guest_b):
        denied = await client.post(f"{API}/{notif_guest['id']}/read", headers=intruder)
        assert denied.status_code == 404
    assert (await client.post(f"{API}/does-not-exist/read", headers=user_a)).status_code == 404

    # Intruders must not have changed state or see foreign rows.
    assert (await _list(client, user_a))["unread_count"] == 1
    assert (await _list(client, guest_a))["unread_count"] == 1
    assert (await _list(client, user_b))["items"] == []
    assert (await _list(client, guest_b))["items"] == []

    own = await client.post(f"{API}/{notif_a['id']}/read", headers=user_a)
    assert own.status_code == 200, own.text
    assert own.json()["is_read"] is True
    assert own.json()["unread_count"] == 0


@pytest.mark.integration
async def test_notification_payload_never_exposes_recipient_identifiers(
    client: AsyncClient, trip_payload: dict[str, Any]
) -> None:
    account = await _register(client)
    headers = _bearer(account["token"])
    await client.post("/api/v1/trips/", json=trip_payload, headers=headers)

    listing = await _list(client, headers)
    assert set(listing) == {"items", "total", "unread_count", "limit", "offset", "has_more"}
    assert set(listing["items"][0]) == {
        "id",
        "audience",
        "type",
        "title",
        "body",
        "link",
        "meta",
        "read_at",
        "is_read",
        "created_at",
    }
    raw = json.dumps(listing)
    assert account["user"]["id"] not in raw
    assert "recipient_key" not in raw and "session_id" not in raw and "user_id" not in raw


@pytest.mark.integration
async def test_pagination_unread_filter_and_validation(
    client: AsyncClient, test_database: tuple[Any, Factory]
) -> None:
    _, factory = test_database
    guest = _guest()
    sid = guest["x-session-id"]
    async with factory() as db:
        for index in range(5):
            await create_notification(
                db, session_id=sid, type="demo", title=f"n{index}", body="b", meta={"i": index}
            )
        await db.commit()

    first = await _list(client, guest, limit=2)
    assert (first["total"], first["unread_count"], first["has_more"]) == (5, 5, True)
    assert [item["title"] for item in first["items"]] == ["n4", "n3"]
    last = await _list(client, guest, limit=2, offset=4)
    assert [item["title"] for item in last["items"]] == ["n0"]
    assert last["has_more"] is False

    marked = await client.post(f"{API}/{first['items'][0]['id']}/read", headers=guest)
    assert marked.json()["unread_count"] == 4
    unread = await _list(client, guest, unread_only=True)
    assert unread["total"] == 4 and all(not item["is_read"] for item in unread["items"])

    for bad in ({"limit": 0}, {"limit": 101}, {"offset": -1}):
        assert (await client.get(API, headers=guest, params=bad)).status_code == 422


# ---------------------------------------------------------------------------
# dedupe, broadcast
# ---------------------------------------------------------------------------
@pytest.mark.integration
async def test_dedupe_per_recipient_and_null_keys_allowed(
    test_database: tuple[Any, Factory],
) -> None:
    _, factory = test_database
    async with factory() as db:
        kwargs = {"type": "demo", "title": "t", "body": "b", "dedupe_key": "same"}
        first = await create_notification(db, user_id="u1", **kwargs)
        again = await create_notification(db, user_id="u1", **kwargs)
        other = await create_notification(db, user_id="u2", **kwargs)
        guest = await create_notification(db, session_id=str(uuid4()), **kwargs)
        no_key_1 = await create_notification(db, user_id="u1", type="demo", title="t", body="b")
        no_key_2 = await create_notification(db, user_id="u1", type="demo", title="t", body="b")
        await db.commit()

    assert first is not None and again is None
    assert other is not None and guest is not None
    assert no_key_1 is not None and no_key_2 is not None
    assert await _count(factory, recipient_key="user:u1", dedupe_key="same") == 1
    assert await _count(factory, recipient_key="user:u2", dedupe_key="same") == 1


@pytest.mark.integration
async def test_duplicate_does_not_break_surrounding_transaction(
    test_database: tuple[Any, Factory],
) -> None:
    _, factory = test_database
    async with factory() as db:
        db.add(Trip(user_id="u1", title="kept by outer transaction"))
        await db.flush()
        kwargs = {"user_id": "u1", "type": "demo", "title": "t", "body": "b", "dedupe_key": "k"}
        assert await create_notification(db, **kwargs) is not None
        assert await create_notification(db, **kwargs) is None
        await db.commit()
    async with factory() as db:
        assert await db.scalar(select(func.count()).select_from(Trip)) == 1


@pytest.mark.integration
async def test_outer_rollback_removes_first_notification(
    test_database: tuple[Any, Factory],
) -> None:
    _, factory = test_database
    async with factory() as db:
        assert await create_notification(db, user_id="u1", type="demo", title="t", body="b")
        await db.rollback()
    assert await _count(factory) == 0


@pytest.mark.integration
async def test_broadcast_read_state_is_per_recipient(
    client: AsyncClient, test_database: tuple[Any, Factory], trip_payload: dict[str, Any]
) -> None:
    _, factory = test_database
    user_a = _bearer((await _register(client))["token"])
    user_b = _bearer((await _register(client))["token"])
    guest = _guest()
    async with factory() as db:
        broadcast = await create_notification(
            db, type="system_broadcast", title="Bảo trì", body="22h", audience="broadcast"
        )
        assert broadcast is not None
        await db.commit()
        broadcast_id = broadcast.id

    for headers in (user_a, user_b, guest):
        listing = await _list(client, headers)
        assert listing["unread_count"] == 1
        assert listing["items"][0]["audience"] == "broadcast"

    read = await client.post(f"{API}/{broadcast_id}/read", headers=user_a)
    assert read.status_code == 200 and read.json()["unread_count"] == 0
    again = await client.post(f"{API}/{broadcast_id}/read", headers=user_a)
    assert again.status_code == 200 and again.json()["read_at"] == read.json()["read_at"]
    assert (await _list(client, user_a))["items"][0]["is_read"] is True
    assert (await _list(client, user_b))["unread_count"] == 1
    assert (await _list(client, guest))["unread_count"] == 1

    await client.post("/api/v1/trips/", json=trip_payload, headers=user_b)
    before = await _list(client, user_b)
    assert before["unread_count"] == 2
    done = await client.post(f"{API}/read-all", headers=user_b)
    assert done.status_code == 200
    assert done.json() == {"updated": 2, "unread_count": 0}
    assert (await client.post(f"{API}/read-all", headers=user_b)).json()["updated"] == 0
    assert (await _list(client, guest))["unread_count"] == 1
    async with factory() as db:
        assert await db.scalar(select(func.count()).select_from(NotificationRead)) == 2


# ---------------------------------------------------------------------------
# claim guest data
# ---------------------------------------------------------------------------
@pytest.mark.integration
async def test_claim_moves_guest_notifications_to_account(
    client: AsyncClient, test_database: tuple[Any, Factory], trip_payload: dict[str, Any]
) -> None:
    _, factory = test_database
    guest = _guest()
    other_guest = _guest()
    await client.post("/api/v1/trips/", json=trip_payload, headers=guest)
    await client.post("/api/v1/trips/", json=trip_payload, headers=other_guest)
    async with factory() as db:
        broadcast = await create_notification(
            db, type="system_broadcast", title="b", body="b", audience="broadcast"
        )
        assert broadcast is not None
        await db.commit()
    guest_read = await client.post(f"{API}/{broadcast.id}/read", headers=guest)
    assert guest_read.status_code == 200

    account = await _register(client, guest)
    assert account["claimed_trips"] == 1
    headers = _bearer(account["token"])
    listing = await _list(client, headers)
    assert sorted(_types(listing)) == ["system_broadcast", "trip_claimed", "trip_created"]
    claimed = _one(listing, "trip_claimed")
    assert claimed["link"] == "/trips" and claimed["meta"] == {"claimed_trips": 1}
    assert _one(listing, "system_broadcast")["is_read"] is True  # read receipt moved
    assert listing["unread_count"] == 2

    # Guest session is emptied of personal rows; other guests are untouched.
    emptied = await _list(client, guest)
    assert _types(emptied) == ["system_broadcast"]
    assert emptied["items"][0]["is_read"] is False
    assert _types(await _list(client, other_guest)).count("trip_created") == 1


@pytest.mark.integration
async def test_claim_without_trips_still_transfers_without_claimed_notification(
    client: AsyncClient, test_database: tuple[Any, Factory]
) -> None:
    _, factory = test_database
    guest = _guest()
    async with factory() as db:
        await create_notification(
            db, session_id=guest["x-session-id"], type="demo", title="t", body="b"
        )
        await db.commit()
    account = await _register(client, guest)
    assert account["claimed_trips"] == 0
    assert _types(await _list(client, _bearer(account["token"]))) == ["demo"]


@pytest.mark.integration
async def test_transfer_drops_guest_duplicates_of_user_notification_and_read(
    test_database: tuple[Any, Factory],
) -> None:
    _, factory = test_database
    sid = str(uuid4())
    async with factory() as db:
        await create_notification(db, user_id="u1", type="x", title="t", body="b", dedupe_key="k")
        await create_notification(db, session_id=sid, type="x", title="t", body="b", dedupe_key="k")
        await create_notification(
            db, session_id=sid, type="x", title="t2", body="b", dedupe_key="k2"
        )
        broadcast = await create_notification(
            db, audience="broadcast", type="x", title="b", body="b"
        )
        for key in ("user:u1", f"session:{sid}"):
            db.add(NotificationRead(notification_id=broadcast.id, recipient_key=key))
        await db.commit()
        moved = await notification_service.transfer_guest_notifications(
            db, session_id=sid, user_id="u1"
        )
        await db.commit()
    assert moved == 1
    assert await _count(factory, recipient_key="user:u1") == 2
    assert await _count(factory, recipient_key=f"session:{sid}") == 0
    async with factory() as db:
        assert (await db.scalars(select(NotificationRead.recipient_key))).all() == ["user:u1"]


# ---------------------------------------------------------------------------
# events
# ---------------------------------------------------------------------------
@pytest.mark.integration
async def test_trip_created_and_fallback_notifications(
    client: AsyncClient, trip_payload: dict[str, Any]
) -> None:
    headers = _bearer((await _register(client))["token"])
    normal = await client.post(
        "/api/v1/trips/", json={**trip_payload, "ai_source": "gemini"}, headers=headers
    )
    fallback = await client.post(
        "/api/v1/trips/", json={**trip_payload, "source": "fallback"}, headers=headers
    )
    fallback_ai = await client.post(
        "/api/v1/trips/", json={**trip_payload, "ai_source": "fallback"}, headers=headers
    )
    assert normal.status_code == fallback.status_code == fallback_ai.status_code == 201
    for response, source in ((normal, "gemini"), (fallback, "fallback"), (fallback_ai, "fallback")):
        detail = await client.get(f"/api/v1/trips/{response.json()['id']}", headers=headers)
        assert response.json()["ai_source"] == detail.json()["trip"]["ai_source"] == source

    items = (await _list(client, headers))["items"]
    created = [item for item in items if item["type"] == "trip_created"]
    fallbacks = [item for item in items if item["type"] == "trip_fallback"]
    assert len(created) == 1 and len(fallbacks) == 2
    assert created[0]["link"] == f"/trip/{normal.json()['id']}"
    assert created[0]["meta"] == {"trip_id": normal.json()["id"], "source": "gemini"}
    for item in fallbacks:
        assert "Gemini đang quá tải, đã dùng lịch dự phòng" in item["body"]
        assert item["meta"]["source"] == "fallback"
    assert {item["meta"]["trip_id"] for item in fallbacks} == {
        fallback.json()["id"],
        fallback_ai.json()["id"],
    }


@pytest.mark.integration
async def test_guest_trip_creation_notifies_guest_session_only(
    client: AsyncClient, trip_payload: dict[str, Any]
) -> None:
    guest, other = _guest(), _guest()
    await client.post("/api/v1/trips/", json=trip_payload, headers=guest)
    assert _types(await _list(client, guest)) == ["trip_created"]
    assert (await _list(client, other))["items"] == []


@pytest.mark.integration
async def test_cloning_shared_trip_notifies_owner_without_leaking_cloner(
    client: AsyncClient, trip_payload: dict[str, Any]
) -> None:
    owner = await _register(client)
    cloner = await _register(client)
    owner_h, cloner_h = _bearer(owner["token"]), _bearer(cloner["token"])
    trip = await create_trip(client, trip_payload, auth_token=owner["token"])
    shared = await client.post(f"/api/v1/trips/{trip['id']}/share", headers=owner_h)
    token = shared.json()["token"]

    own_clone = await client.post(f"/api/v1/trips/shared/{token}/clone", headers=owner_h)
    assert own_clone.status_code == 200
    assert "trip_cloned" not in _types(await _list(client, owner_h))

    cloned = await client.post(f"/api/v1/trips/shared/{token}/clone", headers=cloner_h)
    assert cloned.status_code == 200, cloned.text
    listing = await _list(client, owner_h)
    note = _one(listing, "trip_cloned")
    assert note["link"] == f"/trip/{trip['id']}" and note["meta"] == {"trip_id": trip["id"]}
    leaked = json.dumps(note)
    for secret in (
        cloner["user"]["username"],
        cloner["user"]["id"],
        cloned.json()["id"],
        own_clone.json()["id"],
    ):
        assert secret not in leaked
    assert "trip_cloned" not in _types(await _list(client, cloner_h))

    guest = _guest()
    created = await client.post("/api/v1/trips/", json=trip_payload, headers=guest)
    guest_id = created.json()["id"]
    shared = await client.post(f"/api/v1/trips/{guest_id}/share", headers=guest)
    cloned_guest = await client.post(
        f"/api/v1/trips/shared/{shared.json()['token']}/clone", headers=cloner_h
    )
    assert cloned_guest.status_code == 200
    guest_note = _one(await _list(client, guest), "trip_cloned")
    assert guest_note["meta"] == {"trip_id": guest_id} and guest_note["link"] == f"/trip/{guest_id}"
    assert cloned_guest.json()["id"] not in json.dumps(guest_note)


@pytest.mark.integration
async def test_change_password_and_recovery_code_reset_notify_account(
    client: AsyncClient,
) -> None:
    account = await _register(client)
    username = account["user"]["username"]
    changed = await client.post(
        "/api/v1/auth/change-password",
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
        headers=_bearer(account["token"]),
    )
    assert changed.status_code == 200, changed.text
    headers = _bearer(changed.json()["token"])
    assert _one(await _list(client, headers), "security_password_changed")["link"] == "/settings"

    reset = await client.post(
        "/api/v1/auth/reset-password/recovery-code",
        json={
            "username": username,
            "recovery_code": account["recovery_code"],
            "new_password": PASSWORD,
        },
    )
    assert reset.status_code == 200, reset.text
    login = await client.post(
        "/api/v1/auth/login", json={"username": username, "password": PASSWORD}
    )
    listing = await _list(client, _bearer(login.json()["token"]))
    assert _one(listing, "security_password_reset")["link"] == "/settings"
    assert "security_password_changed" in _types(listing)


@pytest.mark.integration
async def test_token_password_reset_notifies_account(
    client: AsyncClient, test_database: tuple[Any, Factory]
) -> None:
    _, factory = test_database
    account = await _register(client)
    plain = "reset-token-for-notification-test"
    async with factory() as db:
        db.add(
            PasswordResetToken(
                user_id=account["user"]["id"],
                token_hash=auth._token_hash(plain),
                purpose="reset",
                expires_at=utc_now() + timedelta(minutes=30),
            )
        )
        await db.commit()
    done = await client.post(
        "/api/v1/auth/reset-password", json={"token": plain, "new_password": NEW_PASSWORD}
    )
    assert done.status_code == 200, done.text
    login = await client.post(
        "/api/v1/auth/login",
        json={"username": account["user"]["username"], "password": NEW_PASSWORD},
    )
    assert _one(await _list(client, _bearer(login.json()["token"])), "security_password_reset")


@pytest.mark.integration
async def test_google_first_login_notifies_once(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    client_id = "test-client-id.apps.googleusercontent.com"
    claims = {
        "iss": "https://accounts.google.com",
        "aud": client_id,
        "sub": "notif-google-sub-1",
        "email": "notif.user@gmail.com",
        "email_verified": True,
        "name": "Notif User",
    }
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", client_id)
    monkeypatch.setattr(
        "google.oauth2.id_token.verify_oauth2_token", lambda token, req, aud: claims
    )

    first = await client.post("/api/v1/auth/google", json={"id_token": "t1"})
    second = await client.post("/api/v1/auth/google", json={"id_token": "t2"})
    assert first.status_code == second.status_code == 200
    assert first.json()["user"]["id"] == second.json()["user"]["id"]

    listing = await _list(client, _bearer(second.json()["token"]))
    assert _one(listing, "security_google_first_login")["link"] == "/settings"
    # Google accounts have no password, so no recovery-code reminder either.
    assert "security_recovery_code_missing" not in _types(listing)


@pytest.mark.integration
async def test_missing_recovery_code_reminder_is_lazy_and_deduped(
    client: AsyncClient, test_database: tuple[Any, Factory]
) -> None:
    _, factory = test_database
    account = await _register(client)
    headers = _bearer(account["token"])
    assert "security_recovery_code_missing" not in _types(await _list(client, headers))

    async with factory() as db:
        user = await db.get(User, account["user"]["id"])
        assert user is not None and user.has_password
        user.recovery_code_hash = None
        await db.commit()

    first = await _list(client, headers)
    second = await _list(client, headers)
    reminder = _one(first, "security_recovery_code_missing")
    assert reminder["link"] == "/settings"
    assert second["total"] == first["total"]
    assert await _count(factory, type="security_recovery_code_missing") == 1


@pytest.mark.integration
async def test_upcoming_trip_reminder_uses_vietnam_time_and_is_deduped(
    client: AsyncClient,
    test_database: tuple[Any, Factory],
    trip_payload: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, factory = test_database
    # 17:30 UTC on 1 Dec is already 00:30 on 2 Dec in Vietnam, so "tomorrow" is 3 Dec.
    _freeze_vn_clock(monkeypatch, datetime(2026, 12, 1, 17, 30, tzinfo=timezone.utc))
    user = await _register(client)
    user_h, guest = _bearer(user["token"]), _guest()
    on_date = await create_trip(
        client, {**trip_payload, "travel_date": "2026-12-03"}, auth_token=user["token"]
    )
    utc_tomorrow = {**trip_payload, "title": "UTC tomorrow", "travel_date": "2026-12-02"}
    await client.post("/api/v1/trips/", json=utc_tomorrow, headers=user_h)
    other = {**trip_payload, "title": "Another user's trip", "travel_date": "2026-12-03"}
    await client.post(
        "/api/v1/trips/", json=other, headers=_bearer((await _register(client))["token"])
    )
    guest_trip = await client.post(
        "/api/v1/trips/", json={**trip_payload, "travel_date": "2026-12-03"}, headers=guest
    )
    assert on_date["travel_date"] == "2026-12-03"

    first = await _list(client, user_h)
    reminder = _one(first, "trip_upcoming")
    assert reminder["link"] == f"/trip/{on_date['id']}"
    assert reminder["meta"] == {"trip_id": on_date["id"], "travel_date": "2026-12-03"}
    await _list(client, user_h)
    assert await _count(factory, user_id=user["user"]["id"], type="trip_upcoming") == 1

    guest_listing = await _list(client, guest)
    assert _one(guest_listing, "trip_upcoming")["meta"]["trip_id"] == guest_trip.json()["id"]
    assert await _count(factory, type="trip_upcoming") == 2


@pytest.mark.integration
async def test_travel_date_validation_and_round_trip(
    client: AsyncClient, trip_payload: dict[str, Any]
) -> None:
    guest = _guest()
    for bad in ("2026-13-01", "01/12/2026", "2026-2-3", 20261201):
        response = await client.post(
            "/api/v1/trips/", json={**trip_payload, "travel_date": bad}, headers=guest
        )
        assert response.status_code == 422, bad
    blank = await client.post(
        "/api/v1/trips/", json={**trip_payload, "travel_date": "  "}, headers=guest
    )
    assert blank.status_code == 201 and blank.json()["travel_date"] is None
    dated = await client.post(
        "/api/v1/trips/", json={**trip_payload, "travel_date": "2026-12-24"}, headers=guest
    )
    detail = await client.get(f"/api/v1/trips/{dated.json()['id']}", headers=guest)
    assert detail.json()["trip"]["travel_date"] == "2026-12-24"
    copy = await client.post(f"/api/v1/trips/{dated.json()['id']}/clone", headers=guest)
    assert copy.json()["trip"]["travel_date"] == "2026-12-24"


@pytest.mark.integration
async def test_delete_account_removes_personal_notifications_and_read_markers(
    client: AsyncClient, test_database: tuple[Any, Factory], trip_payload: dict[str, Any]
) -> None:
    _, factory = test_database
    account = await _register(client)
    headers = _bearer(account["token"])
    survivor = _guest()
    await client.post("/api/v1/trips/", json=trip_payload, headers=headers)
    await client.post("/api/v1/trips/", json=trip_payload, headers=survivor)
    async with factory() as db:
        broadcast = await create_notification(
            db, type="system_broadcast", title="b", body="b", audience="broadcast"
        )
        assert broadcast is not None
        await db.commit()
    await client.post(f"{API}/read-all", headers=headers)

    deleted = await client.request(
        "DELETE", "/api/v1/auth/me", json={"password": PASSWORD}, headers=headers
    )
    assert deleted.status_code == 200, deleted.text
    assert await _count(factory, user_id=account["user"]["id"]) == 0
    async with factory() as db:
        reads = await db.scalar(select(func.count()).select_from(NotificationRead))
        assert reads == 0
    assert await _count(factory, audience="broadcast") == 1
    assert _types(await _list(client, survivor)).count("trip_created") == 1


# ---------------------------------------------------------------------------
# failure isolation
# ---------------------------------------------------------------------------
@pytest.mark.integration
async def test_notification_service_errors_do_not_break_main_requests(
    client: AsyncClient,
    test_database: tuple[Any, Factory],
    trip_payload: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _, factory = test_database
    owner = await _register(client)
    cloner = await _register(client)
    owner_h = _bearer(owner["token"])
    trip = await create_trip(client, trip_payload, auth_token=owner["token"])
    token = (await client.post(f"/api/v1/trips/{trip['id']}/share", headers=owner_h)).json()[
        "token"
    ]

    async def boom(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("postgres://user:db-secret@host/db exploded")

    monkeypatch.setattr(notification_service, "create_notification", boom)
    caplog.set_level(logging.WARNING)

    created = await client.post("/api/v1/trips/", json=trip_payload, headers=owner_h)
    cloned = await client.post(
        f"/api/v1/trips/shared/{token}/clone", headers=_bearer(cloner["token"])
    )
    changed = await client.post(
        "/api/v1/auth/change-password",
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
        headers=owner_h,
    )
    assert created.status_code == 201, created.text
    assert cloned.status_code == 200, cloned.text
    assert changed.status_code == 200, changed.text
    async with factory() as db:
        assert await db.get(Trip, created.json()["id"]) is not None
        assert await db.get(Trip, cloned.json()["id"]) is not None
    relogin = await client.post(
        "/api/v1/auth/login",
        json={"username": owner["user"]["username"], "password": NEW_PASSWORD},
    )
    assert relogin.status_code == 200
    assert "db-secret" not in caplog.text


@pytest.mark.integration
async def test_database_failure_while_notifying_keeps_main_transaction(
    client: AsyncClient,
    test_database: tuple[Any, Factory],
    trip_payload: dict[str, Any],
) -> None:
    engine, factory = test_database
    guest = _guest()
    async with engine.begin() as conn:
        await conn.execute(text("DROP TABLE notification_reads"))
        await conn.execute(text("DROP TABLE notifications"))

    created = await client.post("/api/v1/trips/", json=trip_payload, headers=guest)
    assert created.status_code == 201, created.text
    detail = await client.get(f"/api/v1/trips/{created.json()['id']}", headers=guest)
    assert detail.status_code == 200
    async with factory() as db:
        assert (
            await safe_create_notification(db, session_id="s", type="x", title="t", body="b")
            is None
        )


# ---------------------------------------------------------------------------
# Gemini status
# ---------------------------------------------------------------------------
class _ProviderError(Exception):
    def __init__(self, code: int | None, message: str) -> None:
        super().__init__(message)
        self.code = code


class ResourceExhausted(_ProviderError):  # name mirrors google.api_core's exception
    pass


class _FakeGemini:
    def __init__(self, script: list[Any]) -> None:
        self.script = script
        self.models = SimpleNamespace(generate_content=self._generate)

    def _generate(self, **_: Any) -> SimpleNamespace:
        action = self.script.pop(0)
        if isinstance(action, Exception):
            raise action
        return SimpleNamespace(text=action)


_CONCEPT_JSON = ConceptResponse(
    summary="s",
    highlights=["h"],
    recommended_districts=["Quận 1"],
    route_overview="r",
    confirmation_question="q",
).model_dump_json()
_SECRETS = ("AIzaSyFAKEKEY123", "postgresql://admin:hunter2@db.internal", "Traceback")


async def _status(client: AsyncClient) -> dict[str, Any]:
    response = await client.get("/api/v1/system/status")
    assert response.status_code == 200, response.text
    for secret in _SECRETS:
        assert secret not in response.text
    body = response.json()
    assert set(body) == {"ai"} and set(body["ai"]) == {"state", "since", "last_error_kind"}
    return body["ai"]


@pytest.mark.integration
async def test_system_status_reports_not_configured_without_service(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    application = importlib.import_module("main").app
    with monkeypatch.context() as patch:
        patch.setattr(application.state, "gemini_service", None, raising=False)
        status = await _status(client)
        assert status["state"] == "degraded" and status["last_error_kind"] == "not_configured"

    monkeypatch.setattr(
        application.state, "gemini_service", GeminiService(api_key=None), raising=False
    )
    status = await _status(client)
    assert status["state"] == "degraded" and status["last_error_kind"] == "not_configured"
    assert status["since"] is not None


@pytest.mark.integration
async def test_system_status_transitions_ok_degraded_quota_ok_without_leaks(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setenv("GEMINI_TIMEOUT_SECONDS", _SECRETS[0])
    fake = _FakeGemini([])
    service = GeminiService(api_key=None, client=fake, max_attempts=1, retry_base_seconds=0.001)
    application = importlib.import_module("main").app
    monkeypatch.setattr(application.state, "gemini_service", service, raising=False)
    caplog.set_level(logging.DEBUG)

    initial = await _status(client)
    assert (initial["state"], initial["last_error_kind"]) == ("ok", "none")

    fake.script[:] = [_ProviderError(503, f"unavailable key={_SECRETS[0]} dsn={_SECRETS[1]}")]
    assert await service._generate("prompt", ConceptResponse) is None
    degraded = await _status(client)
    assert (degraded["state"], degraded["last_error_kind"]) == ("degraded", "service_unavailable")

    fake.script[:] = [ConnectionError(f"network failure {_SECRETS[1]}")]
    assert await service._generate("prompt", ConceptResponse) is None
    assert await _status(client) == degraded

    fake.script[:] = [TimeoutError(f"timed out {_SECRETS[0]}")]
    assert await service._generate("prompt", ConceptResponse) is None
    timed_out = await _status(client)
    assert (timed_out["state"], timed_out["last_error_kind"]) == ("degraded", "timeout")
    assert timed_out["since"] == degraded["since"]  # `since` only moves when the state changes

    fake.script[:] = [ResourceExhausted(429, f"Quota exceeded for {_SECRETS[0]} {_SECRETS[1]}")]
    assert await service._generate("prompt", ConceptResponse) is None
    quota = await _status(client)
    assert (quota["state"], quota["last_error_kind"]) == ("quota", "quota_exceeded")
    assert quota["since"] > degraded["since"] > initial["since"]

    assert await service._generate("prompt", ConceptResponse) is None  # circuit open
    assert (await _status(client))["state"] == "quota"

    service._quota_open_until = 0.0
    fake.script[:] = [_ProviderError(429, f"slow down {_SECRETS[0]}")]
    assert await service._generate("prompt", ConceptResponse) is None
    limited = await _status(client)
    assert (limited["state"], limited["last_error_kind"]) == ("quota", "rate_limited")

    fake.script[:] = [_CONCEPT_JSON]
    assert await service._generate("prompt", ConceptResponse) is not None
    recovered = await _status(client)
    assert (recovered["state"], recovered["last_error_kind"]) == ("ok", "none")
    assert service.get_status()["state"] == "ok"
    for secret in _SECRETS[:2]:
        assert secret not in caplog.text


# ---------------------------------------------------------------------------
# migrations and dialect DDL
# ---------------------------------------------------------------------------
_LEGACY_TRIPS = """
    CREATE TABLE trips (
        id VARCHAR(32) PRIMARY KEY,
        user_id VARCHAR(32) NOT NULL,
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
        share_token VARCHAR(64) UNIQUE,
        cover_photo TEXT,
        cover_place_name VARCHAR(200),
        itinerary_json TEXT NOT NULL DEFAULT '[]',
        created_at DATETIME NOT NULL,
        updated_at DATETIME NOT NULL
    )
"""


@pytest.mark.integration
@pytest.mark.parametrize("order", ["create_tables_first", "trip_upgrade_first"])
async def test_legacy_sqlite_database_migrates_trips_and_adds_notification_tables(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, order: str
) -> None:
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'legacy.db'}")
    monkeypatch.setattr(session_module, "engine", engine)
    try:
        async with engine.begin() as conn:
            await conn.execute(text(_LEGACY_TRIPS))
            await conn.execute(
                text(
                    "INSERT INTO trips (id, user_id, title, created_at, updated_at) VALUES "
                    "('legacy-trip', 'legacy-user', 'Chuyến cũ', '2026-01-01 00:00:00', "
                    "'2026-01-01 00:00:00')"
                )
            )
        steps = [create_tables, lambda: upgrade_trip_ownership_schema(engine)]
        for step in steps if order == "create_tables_first" else reversed(steps):
            await step()
        await create_tables()  # idempotent second pass
        await upgrade_trip_ownership_schema(engine)

        async with engine.begin() as conn:
            schema = await conn.run_sync(
                lambda sync: (
                    {c["name"] for c in inspect(sync).get_columns("trips")},
                    set(inspect(sync).get_table_names()),
                    {i["name"] for i in inspect(sync).get_indexes("trips")},
                    {i["name"] for i in inspect(sync).get_indexes("notifications")},
                    {u["name"] for u in inspect(sync).get_unique_constraints("notifications")},
                )
            )
            await ensure_schema(conn)  # idempotent
            row = (
                await conn.execute(
                    text("SELECT title, user_id, session_id, travel_date FROM trips")
                )
            ).one()
        columns, tables, trip_indexes, notif_indexes, uniques = schema
        assert {"travel_date", "session_id"} <= columns
        assert {"notifications", "notification_reads"} <= tables
        assert "ix_trips_travel_date" in trip_indexes
        assert {"ix_notifications_recipient_created", "ix_notifications_audience_created"} <= (
            notif_indexes
        )
        assert "uq_notifications_recipient_dedupe" in uniques
        assert tuple(row) == ("Chuyến cũ", "legacy-user", None, None)

        factory = async_sessionmaker(engine, expire_on_commit=False)
        async with factory() as db:
            db.add(Trip(user_id="legacy-user", title="Mới", travel_date="2026-12-01"))
            assert await create_notification(
                db, user_id="legacy-user", type="x", title="t", body="b"
            )
            await db.commit()
    finally:
        await engine.dispose()


def test_new_tables_compile_for_postgresql_with_naive_timestamps() -> None:
    dialect = postgresql.dialect()
    notifications = str(CreateTable(Notification.__table__).compile(dialect=dialect))
    reads = str(CreateTable(NotificationRead.__table__).compile(dialect=dialect))
    assert "uq_notifications_recipient_dedupe UNIQUE (recipient_key, dedupe_key)" in notifications
    assert "ck_notifications_audience" in notifications
    assert "recipient_key VARCHAR(80) NOT NULL" in notifications
    assert "TIMESTAMP WITHOUT TIME ZONE" in notifications and "WITH TIME ZONE" not in notifications
    assert "REFERENCES notifications (id) ON DELETE CASCADE" in reads
    assert "uq_notification_reads_notif_recipient UNIQUE (notification_id, recipient_key)" in reads
    for index in Notification.__table__.indexes:
        assert "CREATE INDEX" in str(CreateIndex(index).compile(dialect=dialect))
    for table in (Notification.__table__, NotificationRead.__table__, Trip.__table__):
        for column in table.columns:
            if isinstance(column.type, DateTime):
                assert column.type.timezone is False, f"{table.name}.{column.name}"
    assert "travel_date VARCHAR(10)" in str(CreateTable(Trip.__table__).compile(dialect=dialect))


@pytest.mark.integration
async def test_guest_capable_sqlite_can_upgrade_before_create_tables(
    test_database: tuple[Any, Factory],
) -> None:
    engine, _ = test_database
    async with engine.begin() as conn:
        await conn.exec_driver_sql("DROP INDEX ix_trips_travel_date")
        await conn.exec_driver_sql("ALTER TABLE trips DROP COLUMN travel_date")
        await conn.exec_driver_sql("ALTER TABLE trips DROP COLUMN ai_source")
    await upgrade_trip_ownership_schema(engine)
    async with engine.connect() as conn:
        columns = await conn.run_sync(lambda sync: inspect(sync).get_columns("trips"))
        assert {"travel_date", "ai_source"} <= {col["name"] for col in columns if col["nullable"]}


# ---------------------------------------------------------------------------
# scripts/announce.py
# ---------------------------------------------------------------------------
def _load_announce() -> Any:
    path = Path(__file__).resolve().parents[2] / "scripts" / "announce.py"
    spec = importlib.util.spec_from_file_location("announce_script", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.integration
async def test_announce_creates_deduplicated_broadcast_visible_to_everyone(
    client: AsyncClient, test_database: tuple[Any, Factory]
) -> None:
    _, factory = test_database
    announce = _load_announce()
    first = await announce.create_broadcast(
        factory, title="Bảo trì", body="22h tối nay", link="/trips", dedupe_key="maint-1"
    )
    again = await announce.create_broadcast(
        factory, title="Bảo trì", body="22h tối nay", dedupe_key="maint-1"
    )
    assert first and again is None

    for headers in (_guest(), _bearer((await _register(client))["token"])):
        listing = await _list(client, headers)
        item = _one(listing, "system_broadcast")
        assert item["id"] == first and item["audience"] == "broadcast"
        assert item["link"] == "/trips" and listing["unread_count"] == 1


@pytest.mark.integration
async def test_announce_cli_main_prints_id_and_no_connection_details(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    announce = _load_announce()
    url = f"sqlite+aiosqlite:///{tmp_path / 'announce.db'}"
    engine = create_async_engine(url)
    monkeypatch.setattr(session_module, "engine", engine)
    monkeypatch.setattr(
        session_module, "AsyncSessionLocal", async_sessionmaker(engine, expire_on_commit=False)
    )
    argv = ["--title", "Xin chào", "--body", "Nội dung", "--dedupe-key", "cli-1"]
    assert await announce.main(argv) == 0
    created = capsys.readouterr().out
    assert "Broadcast notification created:" in created and str(tmp_path) not in created

    check = create_async_engine(url)
    try:
        async with async_sessionmaker(check)() as db:
            row = await db.scalar(select(Notification).where(Notification.dedupe_key == "cli-1"))
            assert row is not None and row.recipient_key == "broadcast"
            assert row.audience == "broadcast" and row.created_at.tzinfo is None
            assert created.strip().endswith(row.id)
    finally:
        await check.dispose()

    engine = create_async_engine(url)
    monkeypatch.setattr(session_module, "engine", engine)
    monkeypatch.setattr(
        session_module, "AsyncSessionLocal", async_sessionmaker(engine, expire_on_commit=False)
    )
    assert await announce.main(argv) == 0
    assert "already exists" in capsys.readouterr().out


def test_announce_cli_rejects_oversized_arguments() -> None:
    announce = _load_announce()
    with pytest.raises(SystemExit):
        announce._parse_args(["--title", "x" * 201, "--body", "b"])
    with pytest.raises(SystemExit):
        announce._parse_args(["--body", "missing title"])
    assert announce._parse_args(["--title", "t", "--body", "b"]).notification_type == (
        "system_broadcast"
    )


async def test_announce_cli_reports_database_failure_without_credentials(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    async def unavailable() -> None:
        raise RuntimeError(_SECRETS[1])

    monkeypatch.setattr(session_module, "create_tables", unavailable)
    announce = _load_announce()
    assert await announce.main(["--title", "t", "--body", "b"]) == 1
    captured = capsys.readouterr()
    assert "Could not publish" in captured.err
    assert _SECRETS[1] not in captured.err + captured.out

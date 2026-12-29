import codecs
import csv
import io
from datetime import datetime, timedelta

import pytest
from sqlalchemy import insert, select

from app.core.config import settings
from app.core.security import create_access_token
from app.core.session_cookie import session_cookie_name
from app.db.models import (
    AdminAuditLog,
    Notification,
    Payment,
    Subscription,
    Trip,
    UsageCounter,
    User,
)
from app.services import admin_service

ROOT = "/api/v1/admin"


@pytest.mark.parametrize(
    "email,verified,active,pending,allowed",
    [
        (None, False, True, None, False),
        ("ordinary@example.test", True, True, None, False),
        ("admin@example.test", False, True, None, False),
        ("ordinary@example.test", True, True, "admin@example.test", False),
        ("admin@example.test", True, False, None, False),
        ("Admin@example.test", True, True, None, True),
    ],
)
async def test_admin_access_and_auth_me(
    client, test_database, monkeypatch, email, verified, active, pending, allowed
):
    monkeypatch.setattr(settings, "ADMIN_EMAILS", " , other@example.test,  ADMIN@example.test , ")
    user = User(
        username="tester",
        hashed_password="!",
        email=email,
        email_verified=verified,
        is_active=active,
        pending_email=pending,
    )
    async with test_database[1]() as db:
        db.add(user)
        await db.commit()
    headers = {"Authorization": f"Bearer {create_access_token({'sub': user.id})}"}
    response = await client.get(f"{ROOT}/me", headers=headers)
    assert response.status_code == (200 if allowed else 404)
    assert response.json() == (
        {"is_admin": True, "email": email} if allowed else {"detail": "NOT_FOUND"}
    )
    me = await client.get("/api/v1/auth/me", headers=headers)
    if active:
        assert me.json()["user"]["is_admin"] is allowed
    else:
        assert (me.status_code, me.json()["detail"]) == (403, "AUTH_ACCOUNT_BANNED")


NOW = datetime(2026, 12, 12, 12)
OLD = NOW - timedelta(days=45)
FORBIDDEN = {
    "hashed_password",
    "recovery_code_hash",
    "google_sub",
    "pending_email",
    "idempotency_key",
    "provider_ref",
    "share_token",
    "token_hash",
    "itinerary_json",
    "swap_options_json",
}
GET_PATHS = (
    "/me",
    "/overview",
    "/users",
    "/users/member",
    "/trips",
    "/payments",
    "/subscriptions",
    "/notifications",
    "/export/users.csv",
    "/export/payments.csv",
    "/export/trips.csv",
    "/audit-log",
)
PAYLOAD = {"title": "Bảo trì", "body": "Hẹn gặp lại!", "link": "/trips"}


@pytest.fixture
async def crm(client, test_database, monkeypatch):
    monkeypatch.setattr(settings, "ADMIN_EMAILS", "admin@example.test")
    monkeypatch.setattr(admin_service, "utc_now", lambda: NOW)
    admin = User(
        id="admin",
        username="operator",
        email="admin@example.test",
        email_verified=True,
        hashed_password="!",
        created_at=OLD,
    )
    user = User(
        id="member",
        username="member",
        full_name="=cmd",
        email="guest@example.test",
        hashed_password="!",
        google_sub="hidden-google",
        created_at=NOW,
    )
    inactive = User(
        id="inactive", username="closed", is_active=False, hashed_password="!", created_at=OLD
    )
    async with test_database[1]() as db:
        db.add_all([admin, user, inactive])
        await db.flush()
        db.add_all(
            [
                Trip(
                    id="t1", user_id="member", title="Bến Thành", created_at=NOW, ai_source="gemini"
                ),
                Trip(id="t2", session_id="s1", title="Bến xưa", created_at=OLD),
                Trip(
                    id="t3", session_id="s1", title="Bến sông", created_at=NOW - timedelta(days=1)
                ),
                Subscription(
                    id="sub",
                    user_id="member",
                    plan_code="plus",
                    status="active",
                    started_at=OLD,
                    expires_at=NOW + timedelta(days=1),
                ),
                Subscription(
                    id="lapsed",
                    user_id="inactive",
                    plan_code="pro",
                    status="active",
                    started_at=OLD,
                    expires_at=NOW,
                ),
                UsageCounter(owner_key="user:member", metric="ai", period="2026-12", count=2),
                UsageCounter(owner_key="session:member", metric="ai", period="2026-12", count=42),
                Notification(
                    id="private",
                    user_id="admin",
                    recipient_key="user:admin",
                    type="private",
                    title="Private",
                    body="Private",
                ),
            ]
        )
        for key, status, amount, created, paid in [
            ("p1", "paid", 100, OLD, NOW),
            ("p2", "pending", 200, NOW, NOW),
            ("p3", "failed", 300, NOW, None),
            ("p4", "paid", 400, OLD, OLD),
        ]:
            db.add(
                Payment(
                    id=key,
                    user_id="member",
                    plan_code="plus",
                    billing="monthly",
                    status=status,
                    amount_vnd=amount,
                    created_at=created,
                    paid_at=paid,
                    provider="mock",
                    provider_ref="hidden-ref",
                    idempotency_key=key,
                )
            )
        await db.commit()
    token = create_access_token({"sub": "admin"})
    client.headers["Authorization"] = f"Bearer {token}"
    return client


@pytest.mark.parametrize("credential", [None, "invalid"])
async def test_hidden_routes(client, credential):
    headers = {"Authorization": f"Bearer {credential}"} if credential else {}
    for path in GET_PATHS:
        response = await client.get(ROOT + path, headers=headers)
        assert (response.status_code, response.json()) == (404, {"detail": "NOT_FOUND"}), path
    response = await client.post(ROOT + "/notifications/broadcast", json=PAYLOAD, headers=headers)
    assert (response.status_code, response.json()) == (404, {"detail": "NOT_FOUND"})


async def test_removing_allowlist_revokes_existing_session(crm, monkeypatch):
    monkeypatch.setattr(settings, "ADMIN_EMAILS", "")
    for path in GET_PATHS:
        response = await crm.get(ROOT + path)
        assert (response.status_code, response.json()) == (404, {"detail": "NOT_FOUND"}), path
    response = await crm.post(ROOT + "/notifications/broadcast", json=PAYLOAD)
    assert (response.status_code, response.json()) == (404, {"detail": "NOT_FOUND"})


@pytest.mark.parametrize("period,days", [("7d", 7), ("30d", 30), ("90d", 90)])
async def test_overview_utc_series_and_paid_date(crm, period, days):
    result = (await crm.get(ROOT + "/overview", params={"range": period})).json()
    series = result["series"]
    assert result["range"] == period
    assert [r["date"] for r in series] == [
        (NOW.date() - timedelta(days=i)).isoformat() for i in reversed(range(days))
    ]
    assert series[-1] == {"date": "2026-12-12", "new_users": 1, "trips": 1, "revenue_vnd": 100}
    assert series[-3] == {"date": "2026-12-10", "new_users": 0, "trips": 0, "revenue_vnd": 0}
    assert result["totals"] == {
        "users": 3,
        "new_users": 3 if days == 90 else 1,
        "guest_sessions": 1,
        "trips": 3,
        "new_trips": 3 if days == 90 else 2,
        "revenue_vnd": 500 if days == 90 else 100,
        "active_subscriptions": {"plus": 1},
        "trips_by_ai_source": {"unknown": 2, "gemini": 1},
    }


@pytest.mark.parametrize(
    "path,filters,ids",
    [
        ("users", {"q": "OPER"}, ["admin"]),
        ("users", {"q": "guest@example", "plan": "plus", "active": "true"}, ["member"]),
        ("users", {"q": "=cmd"}, ["member"]),
        ("users", {"plan": "free", "active": "false"}, ["inactive"]),
        ("users", {"sort": "-trips"}, ["member", "admin", "inactive"]),
        ("trips", {"q": "Bến", "owner": "guest", "from": "2026-12-11", "to": "2026-12-11"}, ["t3"]),
        ("trips", {"owner": "user", "ai_source": "gemini"}, ["t1"]),
        (
            "payments",
            {
                "status": "pending",
                "plan": "plus",
                "provider": "mock",
                "from": "2026-12-12",
                "to": "2026-12-12",
            },
            ["p2"],
        ),
        ("payments", {"provider": "other"}, []),
        ("subscriptions", {"plan": "plus", "status": "active"}, ["sub"]),
    ],
)
async def test_list_filters(crm, path, filters, ids):
    result = (await crm.get(f"{ROOT}/{path}", params=filters)).json()
    assert [r["id"] for r in result["items"]] == ids
    assert (result["total"], result["page"], result["page_size"]) == (len(ids), 1, 20)


@pytest.mark.parametrize("resource", ["users", "trips", "payments"])
async def test_pagination(crm, resource):
    path = f"{ROOT}/{resource}"
    all_items = (await crm.get(path)).json()["items"]
    page = (await crm.get(path, params={"page": 2, "page_size": 1})).json()
    assert page == {"items": all_items[1:2], "total": len(all_items), "page": 2, "page_size": 1}
    for params in ({"page": 0}, {"page_size": 0}, {"page_size": 101}):
        assert (await crm.get(path, params=params)).status_code == 422


async def test_user_detail_and_recent_trips(crm, test_database):
    async with test_database[1]() as db:
        db.add_all(
            [
                Trip(user_id="member", title=f"Old {i}", created_at=OLD - timedelta(days=i))
                for i in range(51)
            ]
        )
        await db.commit()
    missing = await crm.get(ROOT + "/users/missing")
    assert (missing.status_code, missing.json()) == (404, {"detail": "NOT_FOUND"})
    detail = (await crm.get(ROOT + "/users/member")).json()
    assert detail["user"]["trip_count"] == 52
    assert detail["user"]["last_trip_at"] == "2026-12-12T12:00:00Z"
    assert detail["user"]["has_google"] and not detail["user"]["has_password"]
    assert detail["user"]["plan_code"] == "plus"
    assert detail["usage"] == [{"metric": "ai", "period": "2026-12", "count": 2}]
    assert len(detail["trips"]) == 50
    assert detail["trips"][0]["id"] == "t1" and detail["trips"][-1]["title"] == "Old 48"
    assert {r["id"] for r in detail["payments"]} == {"p1", "p2", "p3", "p4"}
    assert [r["id"] for r in detail["subscriptions"]] == ["sub"]
    timeline = detail["timeline"]
    assert {e["kind"] for e in timeline} == {"signup", "trip", "payment", "subscription"}
    assert timeline == sorted(timeline, key=lambda e: e["at"], reverse=True)
    audit = (await crm.get(ROOT + "/audit-log", params={"action": "view_user"})).json()
    assert audit["total"] == 1
    event = audit["items"][0]
    assert (event["admin_user_id"], event["admin_username"], event["target"]) == (
        "admin",
        "operator",
        "member",
    )


async def test_broadcast_cookie_csrf_atomically_records_audit(crm, test_database):
    token = crm.headers.pop("Authorization").split()[1]
    headers = {"Cookie": f"{session_cookie_name()}={token}"}
    path = ROOT + "/notifications/broadcast"
    rejected = await crm.post(path, json=PAYLOAD, headers=headers)
    assert (rejected.status_code, rejected.json()) == (403, {"detail": "CSRF_REJECTED"})
    headers["X-Requested-With"] = "saigonguide"
    sent = await crm.post(path, json=PAYLOAD, headers=headers)
    assert sent.status_code == 201
    notification = sent.json()
    assert notification["type"] == "admin_broadcast"
    assert {k: notification[k] for k in PAYLOAD} == PAYLOAD
    async with test_database[1]() as db:
        row = await db.get(Notification, notification["id"])
        assert row.audience == row.recipient_key == "broadcast"
        event = (await db.scalars(select(AdminAuditLog))).one()
        assert (event.action, event.target, event.admin_user_id) == ("broadcast", row.id, "admin")
    history = await crm.get(ROOT + "/notifications", headers=headers)
    assert history.json()["items"] == [notification]


@pytest.mark.parametrize(
    "change",
    [
        {"title": ""},
        {"title": "x" * 201},
        {"body": ""},
        {"body": "x" * 2001},
        {"link": "http://example.test"},
        {"link": "//example.test"},
        {"link": "javascript:void(0)"},
    ],
)
async def test_invalid_broadcast(crm, change):
    response = await crm.post(ROOT + "/notifications/broadcast", json={**PAYLOAD, **change})
    assert response.status_code == 422
    assert (await crm.get(ROOT + "/notifications")).json()["total"] == 0
    assert (await crm.get(ROOT + "/audit-log")).json()["total"] == 0


def csv_rows(response):
    assert response.status_code == 200
    assert response.headers["content-type"] == "text/csv; charset=utf-8"
    assert response.content.startswith(codecs.BOM_UTF8)
    return list(csv.DictReader(io.StringIO(response.content.decode("utf-8-sig"), newline="")))


@pytest.mark.parametrize(
    "resource,filters,expected",
    [
        ("users", {"q": "member", "plan": "plus"}, "member"),
        ("trips", {"owner": "guest", "to": "2026-11-01"}, "t2"),
        ("payments", {"provider": "mock", "status": "failed"}, "p3"),
    ],
)
async def test_csv_uses_list_filters_and_audit(crm, resource, filters, expected):
    response = await crm.get(f"{ROOT}/export/{resource}.csv", params=filters)
    assert response.headers["content-disposition"] == f'attachment; filename="{resource}.csv"'
    items = csv_rows(response)
    assert [r["id"] for r in items] == [expected]
    if resource == "users":
        assert items[0]["full_name"] == "'=cmd"
    audit = (await crm.get(ROOT + "/audit-log", params={"action": "export"})).json()
    assert [(e["target"], e["meta"]) for e in audit["items"]] == [(resource, {"rows": 1})]


async def test_csv_limit_and_formula_prefixes(crm, test_database):
    prefixes = ["=cmd", "+cmd", "-cmd", "@cmd", "\tcmd", "\rcmd"]
    async with test_database[1]() as db:
        await db.execute(
            insert(Trip),
            [
                {
                    "title": prefixes[i % len(prefixes)],
                    "session_id": "guest",
                    "created_at": NOW + timedelta(days=1),
                }
                for i in range(10001)
            ],
        )
        await db.commit()
    rows = csv_rows(await crm.get(ROOT + "/export/trips.csv", params={"owner": "guest"}))
    assert len(rows) == 10000
    assert {r["title"] for r in rows} == {"'" + v for v in prefixes}


async def test_all_admin_responses_exclude_secret_fields(crm):
    broadcast = await crm.post(ROOT + "/notifications/broadcast", json=PAYLOAD)
    assert broadcast.status_code == 201
    for response in [broadcast, *[await crm.get(ROOT + path) for path in GET_PATHS]]:
        assert response.is_success, response.text
        assert all(field not in response.text for field in FORBIDDEN), response.request.url


async def test_feedback_crm(crm):
    payload = {
        "kind": "general",
        "comment": "=<b>abc</b>",
        "issues": ["slow"],
        "would_reuse": "yes",
        "rating": 4,
    }
    created = await crm.post("/api/v1/feedback", json=payload)
    assert created.status_code == 200, created.text
    path = ROOT + "/feedback"
    record = (await crm.get(path, params={"issue": "slow", "q": "ABC"})).json()["items"][0]
    assert record["comment"] == payload["comment"]
    assert record["user_id"] == "admin"
    assert (await crm.get(path + "/summary")).json()["average_rating"] == 4
    assert (
        await crm.patch(
            path + "/" + created.json()["id"], json={"status": "reviewed", "admin_note": "ok"}
        )
    ).json()["status"] == "reviewed"
    assert "'=<b>abc</b>" in (await crm.get(ROOT + "/export/feedback.csv")).text
    crm.headers.pop("Authorization")
    assert (await crm.get(path)).status_code == 404


async def test_feedback_guest_trip(client, trip_payload):
    from uuid import uuid4

    guest = {"x-session-id": str(uuid4())}
    trip = (await client.post("/api/v1/trips/", headers=guest, json=trip_payload)).json()
    payload = {"kind": "trip", "trip_id": trip["id"]}
    path = "/api/v1/feedback"
    assert (await client.post(path, json=payload, headers=guest)).status_code == 422
    payload["rating"] = 5
    first = await client.post(path, json=payload, headers=guest)
    assert first.status_code == 200
    assert (
        await client.post(path, json={**payload, "rating": 2}, headers=guest)
    ).json() == first.json()
    other = {"x-session-id": str(uuid4())}
    denied = await client.post(path, json=payload, headers=other)
    missing = await client.post(path, json={**payload, "trip_id": "missing"}, headers=other)
    assert denied.status_code == missing.status_code == 404
    assert denied.json() == missing.json()


async def test_feedback_rate_limit_and_account_deletion(client, trip_payload, test_database):
    from app.db.models import Feedback

    password = "SaigonTrip!2026"
    registered = await client.post(
        "/api/v1/auth/register", json={"username": "feedback_tester", "password": password}
    )
    headers = {
        "Authorization": "Bearer " + registered.json()["token"],
        "X-Requested-With": "saigonguide",
    }
    trip = (await client.post("/api/v1/trips/", headers=headers, json=trip_payload)).json()
    path = "/api/v1/feedback"
    payload = {"kind": "trip", "trip_id": trip["id"], "rating": 3}
    for _ in range(10):
        response = await client.post(path, json=payload, headers=headers)
        assert response.status_code == 200
    denied = await client.post(path, json=payload, headers=headers)
    assert denied.status_code == 429
    assert int(denied.headers["Retry-After"]) > 0
    deleted = await client.request(
        "DELETE", "/api/v1/auth/me", headers=headers, json={"password": password}
    )
    assert deleted.status_code == 200
    async with test_database[1]() as db:
        feedback = await db.get(Feedback, response.json()["id"])
        assert feedback.rating == 3
        assert feedback.user_id is None and feedback.trip_id is None


async def test_feedback_new_session_ids_cannot_bypass_the_limit(client):
    from uuid import uuid4

    from app.core.rate_limit import FEEDBACK_IP_MAX_REQUESTS

    codes = [
        (
            await client.post(
                "/api/v1/feedback",
                json={"kind": "general", "comment": "spam"},
                headers={"x-session-id": str(uuid4())},
            )
        ).status_code
        for _ in range(FEEDBACK_IP_MAX_REQUESTS + 1)
    ]
    assert set(codes[:-1]) == {200}
    assert codes[-1] == 429


@pytest.mark.parametrize(
    "target,count",
    [
        ({"mode": "all"}, 3),
        ({"mode": "selected", "user_ids": ["member", "member", "unknown"]}, 1),
        ({"mode": "search", "q": "GUEST@"}, 1),
    ],
)
async def test_send_history_and_recall(crm, target, count):
    from uuid import uuid4

    path = ROOT + "/notifications"
    bell = "/api/v1/notifications"
    member = {"Authorization": f"Bearer {create_access_token({'sub': 'member'})}"}
    before = (await crm.get(bell, headers=member)).json()["unread_count"]
    preview = await crm.post(path + "/preview", json=target)
    assert preview.json() == {"recipient_count": count}
    if target["mode"] == "search":
        assert (await crm.get(ROOT + "/users", params={"q": target["q"]})).json()["total"] == count
    payload = {**PAYLOAD, "recipients": target, "request_key": str(uuid4())}
    first = await crm.post(path, json=payload)
    assert first.status_code == 201, first.text
    batch = first.json()
    assert (batch["recipient_count"], batch["sender_id"], batch["mode"]) == (
        count,
        "admin",
        target["mode"],
    )
    assert (await crm.post(path, json=payload)).json() == batch
    assert (await crm.post(path, json={**payload, "body": "changed"})).status_code == 409
    inbox = (await crm.get(bell, headers=member)).json()
    assert inbox["unread_count"] == before + 1
    delivered = next(item for item in inbox["items"] if item["type"] == "admin_message")
    # Leave this first message unread to measure the badge after recall.
    second = (await crm.post(path, json={**payload, "request_key": str(uuid4())})).json()
    inbox = (await crm.get(bell, headers=member)).json()
    other = next(
        item
        for item in inbox["items"]
        if item["type"] == "admin_message" and item["id"] != delivered["id"]
    )
    assert (await crm.post(f"{bell}/{other['id']}/read", headers=member)).json()["is_read"]
    history = (await crm.get(path)).json()
    assert history["total"] == 2
    assert {r["id"]: r["read_count"] for r in history["items"]} == {batch["id"]: 0, second["id"]: 1}
    for _ in range(2):
        assert (await crm.delete(f"{path}/{batch['id']}")).status_code == 204
    assert (await crm.post(path, json=payload)).status_code == 409
    inbox = (await crm.get(bell, headers=member)).json()
    assert inbox["unread_count"] == before
    assert delivered["id"] not in {i["id"] for i in inbox["items"]}
    events = (await crm.get(ROOT + "/audit-log")).json()["items"]
    assert sorted(e["action"] for e in events) == [
        "notification.delete",
        "notification.send",
        "notification.send",
    ]
    assert PAYLOAD["title"] not in str(events)


async def test_bulk_and_empty_selection(crm, test_database):
    from uuid import uuid4

    from sqlalchemy import event

    path = ROOT + "/notifications"
    target = {"mode": "search", "q": "bulk_"}
    payload = {**PAYLOAD, "recipients": target, "request_key": str(uuid4())}
    assert (await crm.post(path, json=payload)).json() == {"detail": "ADMIN_NO_RECIPIENTS"}
    async with test_database[1]() as db:
        await db.execute(
            insert(User), [{"username": f"bulk_{i}", "hashed_password": "!"} for i in range(2400)]
        )
        await db.commit()
    calls = []

    def track(conn, cursor, statement, parameters, context, executemany):
        calls.append(statement.split()[0])

    engine = test_database[0].sync_engine
    event.listen(engine, "before_cursor_execute", track)
    try:
        stale = await crm.post(path, json={**payload, "expected_count": 0})
        assert stale.json() == {"detail": "ADMIN_RECIPIENT_COUNT_CHANGED"}
        calls.clear()
        response = await crm.post(path, json={**payload, "expected_count": 2400})
    finally:
        event.remove(engine, "before_cursor_execute", track)
    assert response.json()["recipient_count"] == 2400
    assert len(calls) < 30


async def test_ban_blocks_proven_owner_and_preserves_trips(crm, test_database, monkeypatch):
    from unittest.mock import AsyncMock

    from app.api.v1.endpoints import auth
    from app.core.security import generate_recovery_code, hash_password
    from app.db.models import PasswordResetToken
    from app.utils.time import utc_now

    api = "/api/v1/auth"
    password = "Traveler!2026"
    proof = "test-only-reset-link"
    path = ROOT + "/users/member/ban"
    member = {"Authorization": f"Bearer {create_access_token({'sub': 'member'})}"}
    monkeypatch.setattr(settings, "ADMIN_EMAILS", "admin@example.test,guest@example.test")
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", "test-client")
    monkeypatch.setattr(
        auth,
        "_verify_google_id_token",
        AsyncMock(return_value={"sub": "hidden-google", "email": "guest@example.test"}),
    )
    async with test_database[1]() as db:
        user = await db.get(User, "member")
        user.email_verified = True
        user.hashed_password = hash_password(password)
        code, user.recovery_code_hash = generate_recovery_code()
        db.add(
            PasswordResetToken(
                user_id=user.id,
                purpose="reset",
                token_hash=auth._token_hash(proof),
                expires_at=utc_now() + timedelta(minutes=10),
            )
        )
        await db.commit()
    assert (await crm.get(ROOT + "/me", headers=member)).status_code == 200
    assert (await crm.patch(ROOT + "/users/admin/ban", json={"banned": True})).json() == {
        "detail": "ADMIN_SELF_BAN"
    }
    locked = (await crm.patch(path, json={"banned": True, "reason": "private reason"})).json()
    assert not locked["is_active"] and locked["banned_at"]
    assert (await crm.get(ROOT + "/users/member")).json()["user"]["ban_reason"] == "private reason"
    assert (await crm.get(ROOT + "/me", headers=member)).status_code == 404
    blocked = [
        await crm.get(api + "/me", headers=member),
        await crm.get("/api/v1/billing/me", headers=member),
    ]
    credentials = {"username": "member", "password": password}
    wrong = await crm.post(api + "/login", json={**credentials, "password": "Incorrect!2026"})
    assert wrong.json()["detail"] == "AUTH_INVALID_CREDENTIALS"
    for endpoint, data in [
        ("/login", credentials),
        ("/google", {"id_token": "test-credential"}),
        ("/reset-password", {"token": proof, "new_password": "NewSaigon!2026"}),
        (
            "/reset-password/recovery-code",
            {"username": "member", "new_password": "NewSaigon!2026", "recovery_code": code},
        ),
    ]:
        blocked.append(await crm.post(api + endpoint, json=data))
    for response in blocked:
        assert (response.status_code, response.json()) == (
            403,
            {"detail": "AUTH_ACCOUNT_BANNED", "ban_reason": "private reason"},
        )
    unlocked = (await crm.patch(path, json={"banned": False})).json()
    assert (
        unlocked["is_active"] and unlocked["ban_reason"] is None and unlocked["banned_at"] is None
    )
    assert (await crm.get(api + "/me", headers=member)).json()["user"]["id"] == "member"
    assert (await crm.post(api + "/login", json=credentials)).status_code == 200
    assert unlocked["trip_count"] == 1
    events = (await crm.get(ROOT + "/audit-log")).json()["items"]
    assert {"user.ban", "user.unban"} <= {e["action"] for e in events}
    assert "private reason" not in str(events)


async def test_other_feedback_detail(crm):
    data = {"kind": "general", "other_detail": "Lỗi hiển thị"}
    path = "/api/v1/feedback"
    assert (await crm.post(path, json=data)).status_code == 422
    data["issues"] = ["other"]
    assert (await crm.post(path, json={**data, "other_detail": "x" * 301})).status_code == 422
    assert (await crm.post(path, json=data)).status_code == 200
    assert (await crm.get(ROOT + "/feedback")).json()["items"][0]["other_detail"] == data[
        "other_detail"
    ]
    assert (
        csv_rows(await crm.get(ROOT + "/export/feedback.csv"))[0]["other_detail"]
        == data["other_detail"]
    )


async def test_admin_additive_migration_keeps_old_rows():
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.db.migrations import ensure_schema

    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            for table in ("users", "feedback", "notifications"):
                await conn.exec_driver_sql(f"CREATE TABLE {table}(id VARCHAR(32) PRIMARY KEY)")
                await conn.exec_driver_sql(f"INSERT INTO {table} VALUES ('existing')")
            await ensure_schema(conn)
            await ensure_schema(conn)
            for table, field in [
                ("users", "banned_at"),
                ("users", "ban_reason"),
                ("feedback", "other_detail"),
                ("notifications", "send_id"),
            ]:
                assert (await conn.exec_driver_sql(f"SELECT id,{field} FROM {table}")).one() == (
                    "existing",
                    None,
                )
            assert (
                await conn.exec_driver_sql("SELECT count(*) FROM notification_sends")
            ).scalar_one() == 0
    finally:
        await engine.dispose()


async def test_recall_legacy_broadcast_and_hidden_admin_writes(crm):
    from uuid import uuid4

    path = ROOT + "/notifications"
    member = {"Authorization": f"Bearer {create_access_token({'sub': 'member'})}"}
    legacy = (await crm.post(path + "/broadcast", json=PAYLOAD)).json()
    assert legacy["mode"] == "all" and legacy["recipient_count"] is None
    bell = "/api/v1/notifications"
    read = await crm.post(f"{bell}/{legacy['id']}/read", headers=member)
    assert read.json()["is_read"]
    assert (await crm.get(path)).json()["items"][0]["read_count"] == 1
    for method, route, body in [
        ("POST", path + "/preview", {"mode": "all"}),
        ("POST", path, {**PAYLOAD, "recipients": {"mode": "all"}, "request_key": str(uuid4())}),
        ("DELETE", path + "/" + legacy["id"], None),
        ("PATCH", ROOT + "/users/admin/ban", {"banned": True}),
    ]:
        denied = await crm.request(method, route, json=body, headers=member)
        assert (denied.status_code, denied.json()) == (404, {"detail": "NOT_FOUND"})
    assert (await crm.delete(path + "/" + legacy["id"])).status_code == 204
    assert legacy["id"] not in {
        r["id"] for r in (await crm.get(bell, headers=member)).json()["items"]
    }

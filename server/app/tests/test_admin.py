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
    assert me.json()["user"]["is_admin"] is allowed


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

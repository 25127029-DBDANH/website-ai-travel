"""Cookie session authentication, CSRF enforcement, proxy client IP, and OpenAPI contract tests."""

from __future__ import annotations

import importlib
import logging
from collections.abc import AsyncIterator
from http.cookies import SimpleCookie
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
import pytest_asyncio
import yaml
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from starlette.requests import Request

from app.api.v1.endpoints import auth as auth_endpoint
from app.core.config import settings
from app.core.request_ip import _client_ip

CSRF_HEADER = {"X-Requested-With": "saigonguide"}
PASSWORD = "SaigonTrip!2026"  # gitleaks:allow
NEW_PASSWORD = "SaigonNext!2027"  # gitleaks:allow


def _parse_set_cookie(raw_header: str) -> tuple[str, str, dict[str, Any]]:
    cookie = SimpleCookie()
    cookie.load(raw_header)
    assert len(cookie) == 1, f"Expected 1 cookie in Set-Cookie, got {raw_header!r}"
    name, morsel = next(iter(cookie.items()))
    lower_parts = [part.strip().lower() for part in raw_header.split(";")[1:]]
    attrs = {
        "httponly": "httponly" in lower_parts,
        "secure": "secure" in lower_parts,
        "has_domain": any(part.startswith("domain=") for part in lower_parts),
        "path": morsel["path"],
        "samesite": morsel["samesite"].lower(),
        "max_age": int(morsel["max-age"]),
    }
    return name, morsel.value, attrs


def _make_scope_request(
    *,
    headers: dict[str, str] | None = None,
    client: tuple[str, int] | None = ("198.51.100.10", 12345),
) -> Request:
    raw_headers = [
        (name.lower().encode("latin-1"), value.encode("latin-1"))
        for name, value in (headers or {}).items()
    ]
    scope: dict[str, Any] = {
        "type": "http",
        "method": "POST",
        "path": "/api/v1/auth/login",
        "headers": raw_headers,
        "client": client,
    }
    return Request(scope)


def _patch_google(monkeypatch: pytest.MonkeyPatch, sub: str, email: str) -> None:
    monkeypatch.setattr(
        settings,
        "GOOGLE_CLIENT_ID",
        "test-google-client.apps.googleusercontent.com",
    )
    claims = {
        "iss": "https://accounts.google.com",
        "sub": sub,
        "email": email,
        "email_verified": True,
        "name": "Cookie Traveler",
    }
    monkeypatch.setattr(auth_endpoint, "_verify_google_token_sync", lambda tok, cid: claims)


@pytest_asyncio.fixture
async def cookie_client_factory(
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> AsyncIterator[Any]:
    """Build stateful AsyncClients (with an active cookie jar) over http or https."""
    from app.db.session import get_db, get_db_readonly

    _, session_factory = test_database
    application = importlib.import_module("main").app

    async def override_get_db() -> AsyncIterator[AsyncSession]:
        async with session_factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    application.dependency_overrides[get_db] = override_get_db
    application.dependency_overrides[get_db_readonly] = override_get_db
    created_clients: list[AsyncClient] = []

    def _build(base_url: str = "http://test") -> AsyncClient:
        ac = AsyncClient(transport=ASGITransport(app=application), base_url=base_url)
        created_clients.append(ac)
        return ac

    try:
        yield _build
    finally:
        for ac in created_clients:
            await ac.aclose()
        application.dependency_overrides.pop(get_db, None)
        application.dependency_overrides.pop(get_db_readonly, None)


@pytest.mark.integration
@pytest.mark.parametrize(
    ("app_env", "base_url", "expected_name", "expected_secure"),
    [
        ("development", "http://test", "sg_session", False),
        ("production", "https://test", "__Host-sg_session", True),
    ],
    ids=["dev-cookie", "prod-host-cookie"],
)
async def test_token_issuing_endpoints_set_cookie_with_contract_flags(
    cookie_client_factory: Any,
    monkeypatch: pytest.MonkeyPatch,
    app_env: str,
    base_url: str,
    expected_name: str,
    expected_secure: bool,
) -> None:
    monkeypatch.setattr(settings, "APP_ENV", app_env)
    expected_max_age = settings.JWT_EXPIRE_MINUTES * 60
    username = f"cookie_{uuid4().hex[:10]}"

    # 1. POST /register
    reg_client = cookie_client_factory(base_url)
    reg = await reg_client.post(
        "/api/v1/auth/register",
        json={"username": username, "password": PASSWORD},
    )
    assert reg.status_code == 201, reg.text
    name, value, attrs = _parse_set_cookie(reg.headers["set-cookie"])
    assert name == expected_name
    assert value == reg.json()["token"]
    assert attrs == {
        "httponly": True,
        "secure": expected_secure,
        "has_domain": False,
        "path": "/",
        "samesite": "lax",
        "max_age": expected_max_age,
    }

    # 2. POST /login
    login_client = cookie_client_factory(base_url)
    login = await login_client.post(
        "/api/v1/auth/login",
        json={"username": username, "password": PASSWORD},
    )
    assert login.status_code == 200, login.text
    name, value, attrs = _parse_set_cookie(login.headers["set-cookie"])
    assert name == expected_name
    assert value == login.json()["token"]
    assert attrs["httponly"] is True
    assert attrs["secure"] is expected_secure
    assert attrs["has_domain"] is False
    assert attrs["path"] == "/"
    assert attrs["samesite"] == "lax"
    assert attrs["max_age"] == expected_max_age

    # 3. POST /change-password (authenticated via cookie + CSRF header)
    changed = await login_client.post(
        "/api/v1/auth/change-password",
        headers=CSRF_HEADER,
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert changed.status_code == 200, changed.text
    name, value, attrs = _parse_set_cookie(changed.headers["set-cookie"])
    assert name == expected_name
    assert value == changed.json()["token"]
    assert attrs["httponly"] is True
    assert attrs["secure"] is expected_secure
    assert attrs["has_domain"] is False
    assert attrs["path"] == "/"
    assert attrs["samesite"] == "lax"
    assert attrs["max_age"] == expected_max_age

    # 4. POST /google
    _patch_google(monkeypatch, f"sub-{app_env}-{uuid4().hex[:8]}", f"{username}@gmail.com")
    google_client = cookie_client_factory(base_url)
    google = await google_client.post("/api/v1/auth/google", json={"id_token": "valid-google-id"})
    assert google.status_code == 200, google.text
    name, value, attrs = _parse_set_cookie(google.headers["set-cookie"])
    assert name == expected_name
    assert value == google.json()["token"]
    assert attrs["httponly"] is True
    assert attrs["secure"] is expected_secure
    assert attrs["has_domain"] is False
    assert attrs["path"] == "/"
    assert attrs["samesite"] == "lax"
    assert attrs["max_age"] == expected_max_age


@pytest.mark.integration
async def test_cookie_only_bearer_only_and_cookie_precedence_over_bearer(
    cookie_client_factory: Any,
    trip_payload: dict[str, Any],
) -> None:
    client_a = cookie_client_factory("http://test")
    client_b = cookie_client_factory("http://test")
    stateless = cookie_client_factory("http://test")

    reg_a = await client_a.post(
        "/api/v1/auth/register",
        json={"username": f"user_a_{uuid4().hex[:8]}", "password": PASSWORD},
    )
    reg_b = await client_b.post(
        "/api/v1/auth/register",
        json={"username": f"user_b_{uuid4().hex[:8]}", "password": PASSWORD},
    )
    assert reg_a.status_code == 201 and reg_b.status_code == 201
    user_a = reg_a.json()["user"]["username"]
    user_b = reg_b.json()["user"]["username"]
    token_b = reg_b.json()["token"]

    # Cookie-only works on /auth/me (no Authorization header)
    me_cookie = await client_a.get("/api/v1/auth/me")
    assert me_cookie.status_code == 200, me_cookie.text
    assert me_cookie.json()["user"]["username"] == user_a

    # Legacy Bearer-only still works when no cookie is present
    me_bearer = await stateless.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {token_b}"},
    )
    assert me_bearer.status_code == 200, me_bearer.text
    assert me_bearer.json()["user"]["username"] == user_b

    # When both cookie (user_a) and Bearer (user_b) are present, cookie wins
    me_both = await client_a.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {token_b}"},
    )
    assert me_both.status_code == 200, me_both.text
    assert me_both.json()["user"]["username"] == user_a

    # Calendar endpoints also authenticate via cookie alone
    trip_resp = await client_a.post("/api/v1/trips/", json=trip_payload, headers=CSRF_HEADER)
    assert trip_resp.status_code == 201, trip_resp.text
    trip_id = trip_resp.json()["id"]

    preview = await client_a.get(f"/api/v1/calendar/preview/{trip_id}")
    ics = await client_a.get(f"/api/v1/calendar/ics/{trip_id}")
    assert preview.status_code == 200, preview.text
    assert ics.status_code == 200, ics.text
    assert "BEGIN:VCALENDAR" in ics.text

    # Invalid cookie fails closed with 401 AUTH_TOKEN_EXPIRED even if valid Bearer is attached
    bad_cookie_client = cookie_client_factory("http://test")
    bad_cookie_client.cookies.set("sg_session", "invalid-cookie-jwt")
    bad_cookie = await bad_cookie_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {token_b}"},
    )
    assert bad_cookie.status_code == 401
    assert bad_cookie.json()["detail"] == "AUTH_TOKEN_EXPIRED"

    # Empty cookie is treated as absent, falling back to Bearer or 401 AUTH_REQUIRED
    empty_cookie_client = cookie_client_factory("http://test")
    empty_cookie = await empty_cookie_client.get(
        "/api/v1/auth/me",
        headers={"Cookie": "sg_session=", "Authorization": f"Bearer {token_b}"},
    )
    assert empty_cookie.status_code == 200
    assert empty_cookie.json()["user"]["username"] == user_b

    empty_cookie_anon = await empty_cookie_client.get(
        "/api/v1/auth/me",
        headers={"Cookie": "sg_session="},
    )
    assert empty_cookie_anon.status_code == 401
    assert empty_cookie_anon.json()["detail"] == "AUTH_REQUIRED"

    # DELETE /auth/me via cookie + CSRF header deletes account and clears session cookie
    deleted = await client_a.request(
        "DELETE",
        "/api/v1/auth/me",
        headers=CSRF_HEADER,
        json={"password": PASSWORD},
    )
    assert deleted.status_code == 200, deleted.text
    _, cleared_val, cleared_attrs = _parse_set_cookie(deleted.headers["set-cookie"])
    assert cleared_val == ""
    assert cleared_attrs["max_age"] == 0


@pytest.mark.integration
@pytest.mark.parametrize(
    ("app_env", "base_url", "expected_name", "expected_secure"),
    [
        ("development", "http://test", "sg_session", False),
        ("production", "https://test", "__Host-sg_session", True),
    ],
    ids=["dev-logout-and-session", "prod-logout-and-session"],
)
async def test_logout_clears_cookie_and_session_upgrades_bearer(
    cookie_client_factory: Any,
    monkeypatch: pytest.MonkeyPatch,
    app_env: str,
    base_url: str,
    expected_name: str,
    expected_secure: bool,
) -> None:
    monkeypatch.setattr(settings, "APP_ENV", app_env)

    # Unauthenticated POST /auth/logout returns 204 and Max-Age=0 without requiring auth
    anon = cookie_client_factory(base_url)
    anon_logout = await anon.post("/api/v1/auth/logout")
    assert anon_logout.status_code == 204
    name, value, attrs = _parse_set_cookie(anon_logout.headers["set-cookie"])
    assert name == expected_name
    assert value == ""
    assert attrs == {
        "httponly": True,
        "secure": expected_secure,
        "has_domain": False,
        "path": "/",
        "samesite": "lax",
        "max_age": 0,
    }

    # POST /auth/session without token -> 401 AUTH_REQUIRED
    no_token = await anon.post("/api/v1/auth/session")
    assert no_token.status_code == 401
    assert no_token.json()["detail"] == "AUTH_REQUIRED"

    # POST /auth/session with invalid Bearer -> 401 AUTH_TOKEN_EXPIRED
    bad_token = await anon.post(
        "/api/v1/auth/session",
        headers={"Authorization": "Bearer invalid-jwt"},
    )
    assert bad_token.status_code == 401
    assert bad_token.json()["detail"] == "AUTH_TOKEN_EXPIRED"

    # Register on one client to obtain a Bearer token, then upgrade a fresh client via /auth/session
    issuer = cookie_client_factory(base_url)
    username = f"up_{uuid4().hex[:10]}"
    reg = await issuer.post(
        "/api/v1/auth/register",
        json={"username": username, "password": PASSWORD},
    )
    assert reg.status_code == 201
    bearer_token = reg.json()["token"]

    upgrader = cookie_client_factory(base_url)
    upgraded = await upgrader.post(
        "/api/v1/auth/session",
        headers={"Authorization": f"Bearer {bearer_token}"},
    )
    assert upgraded.status_code == 200, upgraded.text
    assert upgraded.json()["user"]["username"] == username
    name, value, attrs = _parse_set_cookie(upgraded.headers["set-cookie"])
    assert name == expected_name
    assert value == bearer_token
    assert attrs["httponly"] is True
    assert attrs["secure"] is expected_secure
    assert attrs["has_domain"] is False
    assert attrs["max_age"] == settings.JWT_EXPIRE_MINUTES * 60

    # Subsequent request on upgrader succeeds using only the newly set cookie
    me = await upgrader.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json()["user"]["username"] == username

    # Authenticated logout clears cookie from client jar, making /auth/me 401
    logged_out = await upgrader.post("/api/v1/auth/logout", headers=CSRF_HEADER)
    assert logged_out.status_code == 204
    _, cleared_val, cleared_attrs = _parse_set_cookie(logged_out.headers["set-cookie"])
    assert cleared_val == ""
    assert cleared_attrs["max_age"] == 0

    after_logout = await upgrader.get("/api/v1/auth/me")
    assert after_logout.status_code == 401
    assert after_logout.json()["detail"] == "AUTH_REQUIRED"


@pytest.mark.integration
async def test_csrf_enforced_for_cookie_writes_and_skipped_without_cookie(
    cookie_client_factory: Any,
    trip_payload: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # main.py reads CORS_ORIGINS/FRONTEND_ORIGINS from the environment before settings, and
    # load_dotenv() fills them from a developer's server/.env: clear them so settings decide.
    for name in ("CORS_ORIGINS", "FRONTEND_ORIGINS", "CORS_ORIGIN_REGEX"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(settings, "CORS_ORIGINS", "https://saigon-guide.vercel.app")
    monkeypatch.setattr(
        settings,
        "CORS_ORIGIN_REGEX",
        r"^https://website-ai-travel-[a-z0-9-]+-saigon-team\.vercel\.app$",
    )

    cookie_client = cookie_client_factory("http://test")
    reg = await cookie_client.post(
        "/api/v1/auth/register",
        json={"username": f"csrf_{uuid4().hex[:10]}", "password": PASSWORD},
    )
    assert reg.status_code == 201
    bearer_token = reg.json()["token"]

    # 1. Cookie present, missing X-Requested-With -> 403 CSRF_REJECTED
    missing_header = await cookie_client.post("/api/v1/trips/", json=trip_payload)
    assert missing_header.status_code == 403
    assert missing_header.json() == {"detail": "CSRF_REJECTED"}

    # 2. Cookie present, wrong X-Requested-With value -> 403 CSRF_REJECTED
    wrong_header = await cookie_client.post(
        "/api/v1/trips/",
        json=trip_payload,
        headers={"X-Requested-With": "XMLHttpRequest"},
    )
    assert wrong_header.status_code == 403
    assert wrong_header.json() == {"detail": "CSRF_REJECTED"}

    # 3. Cookie present, valid X-Requested-With, foreign or null Origin -> 403 CSRF_REJECTED
    for bad_origin in ("https://evil.example", "null"):
        bad_origin_resp = await cookie_client.post(
            "/api/v1/trips/",
            json=trip_payload,
            headers={**CSRF_HEADER, "Origin": bad_origin},
        )
        assert bad_origin_resp.status_code == 403
        assert bad_origin_resp.json() == {"detail": "CSRF_REJECTED"}

    # 4. Cookie present, valid X-Requested-With, explicit allowed Origin -> 201
    explicit_ok = await cookie_client.post(
        "/api/v1/trips/",
        json=trip_payload,
        headers={**CSRF_HEADER, "Origin": "https://saigon-guide.vercel.app"},
    )
    assert explicit_ok.status_code == 201, explicit_ok.text
    trip_id = explicit_ok.json()["id"]

    # 5. Cookie present, PUT/PATCH/DELETE also enforce CSRF and pass with preview regex Origin
    preview_origin = "https://website-ai-travel-pr42-saigon-team.vercel.app"
    put_missing = await cookie_client.put(
        f"/api/v1/trips/{trip_id}",
        json={"title": "Blocked"},
    )
    assert put_missing.status_code == 403
    assert put_missing.json() == {"detail": "CSRF_REJECTED"}

    put_ok = await cookie_client.put(
        f"/api/v1/trips/{trip_id}",
        json={"title": "Allowed via preview regex"},
        headers={**CSRF_HEADER, "Origin": preview_origin},
    )
    assert put_ok.status_code == 200, put_ok.text

    delete_missing = await cookie_client.delete(f"/api/v1/trips/{trip_id}")
    assert delete_missing.status_code == 403
    assert delete_missing.json() == {"detail": "CSRF_REJECTED"}

    delete_ok = await cookie_client.delete(
        f"/api/v1/trips/{trip_id}",
        headers={**CSRF_HEADER, "Origin": preview_origin},
    )
    assert delete_ok.status_code == 200, delete_ok.text

    # 6. Bearer without cookie -> not affected by CSRF even without X-Requested-With
    bearer_only = cookie_client_factory("http://test")
    bearer_post = await bearer_only.post(
        "/api/v1/trips/",
        json=trip_payload,
        headers={
            "Authorization": f"Bearer {bearer_token}",
            "Origin": "https://evil.example",
        },
    )
    assert bearer_post.status_code == 201, bearer_post.text

    # 7. Guest without cookie -> not affected by CSRF
    guest_post = await bearer_only.post(
        "/api/v1/trips/",
        json=trip_payload,
        headers={"X-Session-ID": str(uuid4())},
    )
    assert guest_post.status_code == 201, guest_post.text

    # 8. CORS preflight permits X-Requested-With
    preflight = await bearer_only.options(
        "/api/v1/trips/",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Content-Type, X-Requested-With",
        },
    )
    assert preflight.status_code == 200
    allow_headers = preflight.headers.get("access-control-allow-headers", "").lower()
    assert "x-requested-with" in allow_headers


def test_client_ip_uses_x_real_ip_only_when_origin_secret_matches_and_never_logs_secret(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    secret_val = "test-vercel-proxy-shared-secret-32b"  # gitleaks:allow
    monkeypatch.setattr(settings, "APP_ENV", "production")
    monkeypatch.setattr(settings, "ORIGIN_SECRET", secret_val)

    with caplog.at_level(logging.DEBUG):
        # Matching secret + valid IPv4 / IPv6 -> uses x-real-ip over CF-Connecting-IP
        matched_v4 = _make_scope_request(
            headers={
                "x-origin-secret": secret_val,
                "x-real-ip": " 203.0.113.77 ",
                "cf-connecting-ip": "198.51.100.99",
            }
        )
        assert _client_ip(matched_v4) == "203.0.113.77"

        matched_v6 = _make_scope_request(
            headers={
                "x-origin-secret": secret_val,
                "x-real-ip": "2001:0db8::0001",
            }
        )
        assert _client_ip(matched_v6) == "2001:db8::1"

        # Matching secret + malformed x-real-ip -> falls back to CF-Connecting-IP / client.host
        malformed_ip = _make_scope_request(
            headers={
                "x-origin-secret": secret_val,
                "x-real-ip": "203.0.113.1, 198.51.100.2",
                "cf-connecting-ip": "198.51.100.99",
            }
        )
        assert _client_ip(malformed_ip) == "198.51.100.99"

        # Wrong secret -> ignores x-real-ip
        wrong_secret = _make_scope_request(
            headers={
                "x-origin-secret": "wrong-secret",
                "x-real-ip": "203.0.113.77",
                "cf-connecting-ip": "198.51.100.99",
            }
        )
        assert _client_ip(wrong_secret) == "198.51.100.99"

        # Missing secret header -> ignores x-real-ip
        missing_secret = _make_scope_request(
            headers={
                "x-real-ip": "203.0.113.77",
                "cf-connecting-ip": "198.51.100.99",
            }
        )
        assert _client_ip(missing_secret) == "198.51.100.99"

        # Empty ORIGIN_SECRET -> ignores x-real-ip even if empty x-origin-secret is sent
        monkeypatch.setattr(settings, "ORIGIN_SECRET", "")
        empty_secret = _make_scope_request(
            headers={
                "x-origin-secret": "",
                "x-real-ip": "203.0.113.77",
                "cf-connecting-ip": "198.51.100.99",
            }
        )
        assert _client_ip(empty_secret) == "198.51.100.99"

    for record in caplog.records:
        assert secret_val not in record.getMessage()
        assert "wrong-secret" not in record.getMessage()


def test_openapi_documents_cookie_auth_new_endpoints_and_csrf_403() -> None:
    doc_path = Path(__file__).resolve().parents[3] / "docs/openapi.yaml"
    spec = yaml.safe_load(doc_path.read_text(encoding="utf-8"))
    runtime = importlib.import_module("main").app.openapi()

    for source in (spec, runtime):
        scheme = source["components"]["securitySchemes"]["cookieAuth"]
        assert scheme["type"] == "apiKey"
        assert scheme["in"] == "cookie"
        assert scheme["name"] == "__Host-sg_session"
        assert "/api/v1/auth/logout" in source["paths"]
        assert "/api/v1/auth/session" in source["paths"]

    csrf_resp = spec["components"]["responses"]["CsrfRejected"]
    assert "CSRF_REJECTED" in csrf_resp["description"]
    assert spec["paths"]["/api/v1/auth/logout"]["post"]["responses"]["204"]
    assert spec["paths"]["/api/v1/auth/session"]["post"]["responses"]["403"] == {
        "$ref": "#/components/responses/CsrfRejected"
    }

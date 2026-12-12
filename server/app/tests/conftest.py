"""Shared fixtures for isolated FastAPI tests.

The test app uses an in-memory SQLite database and never calls live AI or Places
services. The app and ORM models are imported lazily so a missing teammate
module is reported as a test failure instead of breaking pytest collection.
"""

from __future__ import annotations

import importlib
from collections.abc import AsyncIterator
from pathlib import Path
from types import ModuleType
from typing import Any
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient, Response
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool


@pytest.fixture
def excel_tool(monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    pytest.importorskip("openpyxl", reason="The Excel export tests require openpyxl.")
    pytest.importorskip("PIL", reason="The Excel export tests require Pillow for workbook images.")
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "scripts/place_crawl"))
    return importlib.import_module("export_review_excel")


@pytest.fixture
def fake_ai_uses_place_ids(monkeypatch: pytest.MonkeyPatch) -> None:
    """T-176: the AI sees short codes (P1..Pn). Fakes written before that answer with
    place_id values, so translate those to the codes of the same prompt catalog before the
    real decoder runs. A place_id outside the catalog stays as it is and is rejected."""
    from app.services import gemini_service

    real_decode = gemini_service._decode_plan

    def decode(plan: Any, places: Any) -> Any:
        code_of = {pid: code for code, pid in gemini_service._short_codes(places).items()}
        items = [
            item.model_copy(update={"place_id": code_of.get(item.place_id, item.place_id)})
            for item in plan.itinerary_items
        ]
        return real_decode(plan.model_copy(update={"itinerary_items": items}), places)

    monkeypatch.setattr(gemini_service, "_decode_plan", decode)


@pytest.fixture(autouse=True)
def _reset_rate_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core import rate_limit
    from app.core.config import settings
    from app.core.request_ip import reset_request_ip_warnings
    from app.services.geo_service import reset_geo_rate_limit

    rate_limit.reset()
    reset_geo_rate_limit()
    reset_request_ip_warnings()
    test_jwt = "test-only-jwt-secret-minimum-32-bytes"  # gitleaks:allow
    monkeypatch.setattr(settings, "JWT_SECRET", test_jwt)
    monkeypatch.setattr(settings, "ORIGIN_SECRET", "")


@pytest.fixture(autouse=True)
def _reset_catalog_cache() -> None:
    """Each test seeds its own places, so never serve a previous test's cached JSON."""
    from app.services.catalog_cache import clear_catalog_cache

    clear_catalog_cache()


@pytest_asyncio.fixture
async def test_database() -> AsyncIterator[tuple[Any, async_sessionmaker[AsyncSession]]]:
    """Create a fresh SQLite database from all registered ORM models."""
    from app.db.models import Base
    from app.db.session import enable_sqlite_foreign_keys

    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    enable_sqlite_foreign_keys(engine)
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)

    try:
        yield engine, session_factory
    finally:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.drop_all)
        await engine.dispose()


@pytest_asyncio.fixture
async def client(
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> AsyncIterator[AsyncClient]:
    """Run requests in-process with an isolated SQLite database."""
    from app.db.session import get_db, get_db_readonly

    engine, session_factory = test_database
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
    transport = ASGITransport(app=application)

    async def _keep_stateless(_response: Response) -> None:
        test_client.cookies.clear()

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
        event_hooks={"response": [_keep_stateless]},
    ) as test_client:
        try:
            yield test_client
        finally:
            application.dependency_overrides.pop(get_db, None)
            application.dependency_overrides.pop(get_db_readonly, None)


@pytest_asyncio.fixture
async def authenticated_client(client: AsyncClient) -> AsyncIterator[AsyncClient]:
    """Create one isolated account and attach its bearer token to API requests."""
    username = f"qa_{uuid4().hex[:12]}"
    response = await client.post(
        "/api/v1/auth/register",
        json={"username": username, "password": "SaigonTrip!2026"},
    )
    assert response.status_code == 201, response.text
    client.headers["Authorization"] = f"Bearer {response.json()['token']}"
    yield client


@pytest.fixture
def trip_payload() -> dict[str, Any]:
    return {
        "title": "QA Saigon weekend",
        "start_location": "Quận 1, TP. Hồ Chí Minh",
        "budget": 3_000_000,
        "days": 2,
        "preferences": ["ẩm thực", "văn hóa"],
        "source": "form",
    }


async def create_trip(
    client: AsyncClient,
    payload: dict[str, Any],
    *,
    auth_token: str | None = None,
) -> dict[str, Any]:
    headers = {"Authorization": f"Bearer {auth_token}"} if auth_token else None
    response = await client.post("/api/v1/trips/", json=payload, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()

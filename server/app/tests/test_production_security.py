"""Tests for production OpenAPI exposure and SecurityHeadersMiddleware."""

from __future__ import annotations

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.config import settings
from main import create_app


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
async def test_production_hides_docs_and_openapi_endpoints(
    monkeypatch: pytest.MonkeyPatch,
    path: str,
) -> None:
    monkeypatch.setattr(settings, "APP_ENV", "production")
    prod_app = create_app()

    async with AsyncClient(
        transport=ASGITransport(app=prod_app),
        base_url="http://test",
    ) as client:
        response = await client.get(path)

    assert response.status_code == 404
    assert response.headers.get("x-content-type-options") == "nosniff"
    assert response.headers.get("x-frame-options") == "DENY"
    assert (
        response.headers.get("strict-transport-security") == "max-age=31536000; includeSubDomains"
    )


@pytest.mark.asyncio
async def test_production_responses_include_security_headers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "APP_ENV", "production")
    prod_app = create_app()

    async with AsyncClient(
        transport=ASGITransport(app=prod_app),
        base_url="http://test",
    ) as client:
        response = await client.get("/health")

    assert response.status_code == 200
    assert response.headers.get("x-content-type-options") == "nosniff"
    assert response.headers.get("x-frame-options") == "DENY"
    assert (
        response.headers.get("strict-transport-security") == "max-age=31536000; includeSubDomains"
    )


@pytest.mark.asyncio
async def test_development_responses_include_base_security_headers_without_hsts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "APP_ENV", "development")
    dev_app = create_app()

    async with AsyncClient(
        transport=ASGITransport(app=dev_app),
        base_url="http://test",
    ) as client:
        response = await client.get("/health")

    assert response.status_code == 200
    assert response.headers.get("x-content-type-options") == "nosniff"
    assert response.headers.get("x-frame-options") == "DENY"
    assert "strict-transport-security" not in response.headers

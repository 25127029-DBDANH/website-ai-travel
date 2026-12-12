"""Unit tests for client IP resolution in app.core.request_ip."""

from __future__ import annotations

import logging
from typing import Any

import pytest
from starlette.requests import Request

from app.core.config import settings
from app.core.request_ip import _client_ip


def _make_request(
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
        "method": "GET",
        "path": "/",
        "headers": raw_headers,
        "client": client,
    }
    return Request(scope)


@pytest.mark.parametrize(
    ("header_value", "expected_ip"),
    [
        ("203.0.113.42", "203.0.113.42"),
        ("  203.0.113.42  ", "203.0.113.42"),
        ("2001:0db8:0000:0000:0000:0000:0000:0001", "2001:db8::1"),
    ],
    ids=["ipv4", "ipv4-padded", "ipv6-normalized"],
)
def test_client_ip_production_uses_valid_cf_connecting_ip(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    header_value: str,
    expected_ip: str,
) -> None:
    monkeypatch.setattr(settings, "APP_ENV", "production")
    request = _make_request(headers={"CF-Connecting-IP": header_value})

    with caplog.at_level(logging.WARNING, logger="app.core.request_ip"):
        resolved = _client_ip(request)

    assert resolved == expected_ip
    assert caplog.records == []


@pytest.mark.parametrize(
    "bad_header",
    [
        "not-an-ip",
        "203.0.113.1, 198.51.100.2",
        "203.0.113.1:8080",
        "999.999.999.999",
    ],
    ids=["plain-text", "comma-chain", "ip-with-port", "out-of-range"],
)
def test_client_ip_production_ignores_malformed_cf_connecting_ip(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    bad_header: str,
) -> None:
    monkeypatch.setattr(settings, "APP_ENV", "production")
    request = _make_request(headers={"CF-Connecting-IP": bad_header})

    with caplog.at_level(logging.WARNING, logger="app.core.request_ip"):
        resolved = _client_ip(request)

    assert resolved == "198.51.100.10"
    assert caplog.records == []


def test_client_ip_production_missing_header_falls_back_and_warns_once(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(settings, "APP_ENV", "production")
    missing_request = _make_request()
    blank_request = _make_request(headers={"CF-Connecting-IP": "   "})

    with caplog.at_level(logging.WARNING, logger="app.core.request_ip"):
        first = _client_ip(missing_request)
        second = _client_ip(missing_request)
        third = _client_ip(blank_request)

    assert first == "198.51.100.10"
    assert second == "198.51.100.10"
    assert third == "198.51.100.10"
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert "CF-Connecting-IP" in warnings[0].getMessage()


def test_client_ip_production_without_client_host_returns_unknown(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(settings, "APP_ENV", "production")
    request = _make_request(client=None)

    with caplog.at_level(logging.WARNING, logger="app.core.request_ip"):
        resolved = _client_ip(request)

    assert resolved == "unknown"
    assert len(caplog.records) == 1


def test_client_ip_non_production_ignores_cf_connecting_ip_without_warning(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(settings, "APP_ENV", "development")
    with_header = _make_request(headers={"CF-Connecting-IP": "203.0.113.42"})
    without_header = _make_request()

    with caplog.at_level(logging.WARNING, logger="app.core.request_ip"):
        assert _client_ip(with_header) == "198.51.100.10"
        assert _client_ip(without_header) == "198.51.100.10"

    assert caplog.records == []

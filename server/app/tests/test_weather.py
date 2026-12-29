import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest

from app.services import weather as w


def sample():
    return json.loads(Path(__file__).with_name("met_forecast.json").read_text())


def test_local_days():
    _, blocks = w.parse(sample())
    first, coarse = blocks
    day = first["start"].date()
    assert day > first["start"].astimezone(UTC).date()
    assert w.days(day, day, blocks, day)[0]["periods"]["morning"] == [first]
    day = coarse["start"].date()
    periods = w.days(day, day, blocks, day)[0]["periods"]
    assert periods["morning"] == periods["noon"] == [coarse]
    assert coarse["hours"] == 6
    for offset in (-1, 30):
        other = day + timedelta(days=offset)
        assert not w.days(other, other, blocks, day)[0]["available"]


@pytest.mark.parametrize("failure", [429, 500, 200])
async def test_cache(monkeypatch, failure):
    payload = sample()
    payload["properties"]["meta"]["updated_at"] = datetime.now(UTC).isoformat()
    codes = [failure, 200, 304, failure]
    calls = []

    async def fetch(headers):
        calls.append(headers)
        await asyncio.sleep(0)
        return httpx.Response(
            codes.pop(0),
            request=httpx.Request("GET", w.URL),
            json=payload if len(calls) == 2 else {},
            headers={"Last-Modified": "Mon, 28 Dec 2026 00:00:00 GMT"},
        )

    monkeypatch.setattr(w, "fetch", fetch)
    cache = w.ForecastCache()
    assert await cache.read() == (None, False)
    cache.until = datetime.min.replace(tzinfo=UTC)
    results = await asyncio.gather(*(cache.read() for _ in range(8)))
    snapshot, stale = results[0]
    assert snapshot and not stale and len(calls) == 2
    cache.until = datetime.min.replace(tzinfo=UTC)
    assert await cache.read() == (snapshot, False)
    assert calls[-1]["If-Modified-Since"] == cache.modified
    cache.until = datetime.min.replace(tzinfo=UTC)
    assert await cache.read() == (snapshot, True)


async def test_endpoint(monkeypatch):
    from fastapi import FastAPI

    from app.api.v1.api import api_router

    async def read():
        return None, False

    monkeypatch.setattr(w.cache, "read", read)
    app = FastAPI()
    app.include_router(api_router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/api/v1/weather?start_date=9999-12-31&end_date=9999-12-31")
        assert response.json()["days"] == [
            {
                "date": "9999-12-31",
                "available": False,
                "periods": dict(morning=[], noon=[], afternoon=[], evening=[]),
            }
        ]


async def test_expiry_and_stale_limit(monkeypatch):
    from email.utils import format_datetime

    now = datetime.now(UTC)
    expires = (now + timedelta(hours=1)).replace(microsecond=0)
    payload = sample()
    payload["properties"]["meta"]["updated_at"] = now.isoformat()

    async def fetch(headers):
        return httpx.Response(
            200,
            json=payload,
            headers={"Expires": format_datetime(expires)},
            request=httpx.Request("GET", w.URL),
        )

    monkeypatch.setattr(w, "fetch", fetch)
    cache = w.ForecastCache()
    await cache.read()
    assert cache.until == expires

    async def timeout(headers):
        raise httpx.ReadTimeout("timeout")

    monkeypatch.setattr(w, "fetch", timeout)
    cache.until = now
    cache.snapshot = (now - timedelta(hours=25), cache.snapshot[1])
    assert await cache.read() == (None, False)


async def test_slow_source_and_quick_retry(monkeypatch, caplog):
    """The live source took up to 2.7 s, so a 3 s answer must still count."""
    payload = sample()
    payload["properties"]["meta"]["updated_at"] = datetime.now(UTC).isoformat()

    async def broken(headers):
        raise httpx.ConnectTimeout("timeout")

    async def slow(headers):
        await asyncio.sleep(3)
        return httpx.Response(200, json=payload, request=httpx.Request("GET", w.URL))

    monkeypatch.setattr(w, "fetch", broken)
    cache = w.ForecastCache()
    assert await cache.read() == (None, False)
    assert "ConnectTimeout" in caplog.text
    assert cache.until - datetime.now(UTC) <= timedelta(minutes=1)
    monkeypatch.setattr(w, "fetch", slow)
    cache.until = datetime.min.replace(tzinfo=UTC)
    snapshot, stale = await cache.read()
    assert snapshot and not stale

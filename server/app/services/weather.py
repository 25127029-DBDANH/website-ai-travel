"""MET Locationforecast intervals for central HCMC."""

import asyncio
import logging
import math
import os
from datetime import UTC, date, datetime, time, timedelta, timezone
from email.utils import parsedate_to_datetime

import httpx

logger = logging.getLogger(__name__)
VN = timezone(timedelta(hours=7))
URL = "https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=10.7769&lon=106.7009"


def timestamp(value):
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        raise ValueError("Timezone missing")
    return dt


def number(value):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError("Invalid measurement")
    return value


def parse(payload):
    props = payload["properties"]
    updated = timestamp(props["meta"]["updated_at"])
    blocks = []
    for row in props["timeseries"]:
        data = row["data"]
        hours = 1 if "next_1_hours" in data else 6
        period = data.get(f"next_{hours}_hours")
        if period is None:
            continue
        start = timestamp(row["time"]).astimezone(VN)
        amount = number(period["details"]["precipitation_amount"])
        if amount < 0:
            raise ValueError("Negative rainfall")
        temp = data.get("instant", {}).get("details", {}).get("air_temperature")
        blocks.append(
            dict(
                start=start,
                end=start + timedelta(hours=hours),
                hours=hours,
                rain_mm=amount,
                raining=amount > 0,
                temperature_c=None if temp is None else number(temp),
            )
        )
    if not blocks:
        raise ValueError("Empty forecast")
    return updated, blocks


async def fetch(headers):
    async with httpx.AsyncClient(timeout=8) as client:
        return await client.get(URL, headers=headers)


def header_time(headers, key, fallback):
    try:
        return parsedate_to_datetime(headers[key]).astimezone(UTC)
    except (KeyError, ValueError, TypeError, OverflowError):
        return fallback


class ForecastCache:
    def __init__(self):
        self.lock = asyncio.Lock()
        self.snapshot = None
        self.modified = None
        self.until = datetime.min.replace(tzinfo=UTC)
        self.failed = False

    async def read(self):
        async with self.lock:
            now = datetime.now(UTC)
            if now >= self.until:
                headers = {
                    "User-Agent": os.getenv(
                        "MET_USER_AGENT", "SGGuide/1.0 https://website-ai-travel.vercel.app"
                    )
                }
                if self.modified:
                    headers["If-Modified-Since"] = self.modified
                self.until = now + timedelta(minutes=1)  # Retry soon after a network error.
                try:
                    response = await asyncio.wait_for(
                        fetch(headers), timeout=10
                    )  # MET took 0.8-2.7 s when measured.
                    self.until = max(
                        now + timedelta(minutes=5), header_time(response.headers, "Expires", now)
                    )
                    if response.status_code == 429:
                        retry = response.headers.get("Retry-After", "")
                        retry_at = (
                            now + timedelta(seconds=int(retry))
                            if retry.isdecimal()
                            else header_time(response.headers, "Retry-After", now)
                        )
                        self.until = max(self.until, retry_at)
                    if response.status_code != 304 or self.snapshot is None:
                        response.raise_for_status()
                        self.snapshot = parse(response.json())
                        self.modified = response.headers.get("Last-Modified")
                    self.failed = False
                except (
                    httpx.HTTPError,
                    TimeoutError,
                    ValueError,
                    TypeError,
                    KeyError,
                    AttributeError,
                    OverflowError,
                ) as exc:
                    logger.warning("Weather forecast unavailable: %s", type(exc).__name__)
                    self.failed = True
            if self.snapshot and now - self.snapshot[0] <= timedelta(hours=24):
                return self.snapshot, self.failed
            return None, False


cache = ForecastCache()


def days(start: date, end: date, blocks, today):
    result = []
    while start <= end:
        periods = {}
        midnight = datetime.combine(start, time(), VN)
        for name, begin, finish in (
            ("morning", 6, 11),
            ("noon", 11, 14),
            ("afternoon", 14, 18),
            ("evening", 18, 24),
        ):
            lo = midnight + timedelta(hours=begin)
            hi = (
                datetime.max.replace(tzinfo=VN)
                if start == date.max and finish == 24
                else midnight + timedelta(hours=finish)
            )
            periods[name] = (
                [b for b in blocks if b["start"] < hi and b["end"] > lo] if start >= today else []
            )
        result.append(dict(date=start, available=any(periods.values()), periods=periods))
        if start == end:
            break
        start += timedelta(days=1)
    return result

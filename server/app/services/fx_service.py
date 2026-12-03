"""Foreign exchange rate service (VND base) via open.er-api.com with 24h cache and fallback."""

from __future__ import annotations

import asyncio
import logging
import math
import os
import time
from collections.abc import Callable
from datetime import datetime, timezone

import httpx

from app.schemas.fx import FxRatesResponse
from app.services.geo_service import HTTP_TIMEOUT_SECONDS, USER_AGENT, TTLCache

logger = logging.getLogger(__name__)

DEFAULT_FX_API_URL = "https://open.er-api.com/v6/latest/VND"
FX_TTL_SECONDS = 86_400.0

SUPPORTED_CURRENCIES: tuple[str, ...] = (
    "USD",
    "EUR",
    "KRW",
    "JPY",
    "CNY",
    "SGD",
    "THB",
    "AUD",
    "GBP",
)

# Bảng tỷ giá cố định dự phòng (1 VND đổi sang ngoại tệ), lấy số ngày 03/12/2026.
FALLBACK_UPDATED_AT = "2026-12-03T00:00:00Z"
FALLBACK_FX_RATES: dict[str, float] = {
    "USD": 0.00003937,
    "EUR": 0.00003731,
    "KRW": 0.05525,
    "JPY": 0.005917,
    "CNY": 0.0002857,
    "SGD": 0.00005291,
    "THB": 0.001351,
    "AUD": 0.00006061,
    "GBP": 0.00003106,
}


class FxService:
    """Fetch and cache VND foreign-exchange rates for 24 hours with offline fallback."""

    def __init__(
        self,
        *,
        api_url: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout_seconds: float = HTTP_TIMEOUT_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._api_url_override = api_url
        self._transport = transport
        self._timeout = httpx.Timeout(timeout_seconds)
        self._cache: TTLCache[str, FxRatesResponse] = TTLCache(
            maxsize=16, ttl_seconds=FX_TTL_SECONDS, clock=clock
        )
        self._lock = asyncio.Lock()

    def clear_cache(self) -> None:
        self._cache.clear()

    def _api_url(self) -> str:
        raw = (self._api_url_override or os.getenv("FX_API_URL") or "").strip()
        return raw or DEFAULT_FX_API_URL

    async def get_rates(self) -> FxRatesResponse:
        cached = self._cache.get("VND")
        if cached is not None:
            return cached.model_copy(deep=True)

        async with self._lock:
            cached = self._cache.get("VND")
            if cached is not None:
                return cached.model_copy(deep=True)

            rates = await self._fetch_live_rates()
            if rates is None:
                rates = FxRatesResponse(
                    base="VND",
                    rates=dict(FALLBACK_FX_RATES),
                    updated_at=FALLBACK_UPDATED_AT,
                    source="fallback",
                )
            self._cache.set("VND", rates)
            return rates.model_copy(deep=True)

    async def _fetch_live_rates(self) -> FxRatesResponse | None:
        try:
            async with httpx.AsyncClient(
                timeout=self._timeout,
                headers={"User-Agent": USER_AGENT},
                transport=self._transport,
            ) as client:
                response = await client.get(self._api_url())
            if response.status_code != 200:
                logger.warning("FX upstream returned status=%d", response.status_code)
                return None
            payload = response.json()
        except Exception as exc:
            logger.warning("FX upstream request failed (%s)", type(exc).__name__)
            return None

        if not isinstance(payload, dict) or payload.get("base_code") != "VND":
            return None
        result_status = payload.get("result")
        if result_status is not None and result_status != "success":
            return None

        raw_rates = payload.get("rates")
        if not isinstance(raw_rates, dict):
            return None

        extracted: dict[str, float] = {}
        for code in SUPPORTED_CURRENCIES:
            raw_val = raw_rates.get(code)
            if not isinstance(raw_val, (int, float)) or isinstance(raw_val, bool):
                return None
            val = float(raw_val)
            if not math.isfinite(val) or val <= 0:
                return None
            extracted[code] = val

        updated_unix = payload.get("time_last_update_unix")
        if (
            isinstance(updated_unix, (int, float))
            and not isinstance(updated_unix, bool)
            and updated_unix > 0
        ):
            try:
                timestamp = datetime.fromtimestamp(updated_unix, tz=timezone.utc)
            except (ValueError, OverflowError, OSError):
                return None
            updated_at = timestamp.isoformat().replace("+00:00", "Z")
        else:
            updated_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

        return FxRatesResponse(
            base="VND",
            rates=extracted,
            updated_at=updated_at,
            source="live",
        )

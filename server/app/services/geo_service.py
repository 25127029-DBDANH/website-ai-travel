"""Geocoding (Photon/OSM) and road routing (OSRM) proxy service with LRU+TTL cache."""

from __future__ import annotations

import asyncio
import logging
import math
import os
import time
from collections import OrderedDict, deque
from collections.abc import Awaitable, Callable, Sequence
from typing import Any, Generic, TypeVar

import httpx

from app.schemas.geo import (
    GeoLocationOut,
    GeoRouteResponse,
    GeoSearchResponse,
    RouteLegOut,
    RouteMode,
    RoutePointIn,
)
from app.utils.transit_calculator import haversine_km

logger = logging.getLogger(__name__)

USER_AGENT = "website-ai-travel/1.0 (student project)"
DEFAULT_PHOTON_URL = "https://photon.komoot.io"
DEFAULT_OSRM_URL = "https://router.project-osrm.org"
HTTP_TIMEOUT_SECONDS = 4.0

SEARCH_TTL_SECONDS = 86_400.0
REVERSE_TTL_SECONDS = 86_400.0
ROUTE_TTL_SECONDS = 7 * 86_400.0
CACHE_MAX_ITEMS = 2_000

HCMC_CENTER_LAT = "10.7769"
HCMC_CENTER_LON = "106.7009"
HCMC_BBOX = "106.35,10.35,107.05,11.20"
PHOTON_SUPPORTED_LANGS = frozenset({"en", "de", "fr"})

WALK_SPEED_KMH = 4.5
STRAIGHT_DETOUR_FACTOR = 1.3
_FALLBACK_SPEED_KMH: dict[str, float] = {
    "walk": WALK_SPEED_KMH,
    "grab_bike": 20.0,
    "self_drive": 20.0,
    "grab_car": 25.0,
    "public": 15.0,
}

GEO_IP_LIMIT = 30
GEO_IP_WINDOW_SECONDS = 60.0

K = TypeVar("K")
V = TypeVar("V")


class TTLCache(Generic[K, V]):
    """Bounded in-memory LRU cache with per-entry TTL expiration."""

    def __init__(
        self,
        *,
        maxsize: int = CACHE_MAX_ITEMS,
        ttl_seconds: float,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.maxsize = max(1, maxsize)
        self.ttl_seconds = ttl_seconds
        self._clock = clock
        self._data: OrderedDict[K, tuple[V, float]] = OrderedDict()

    def get(self, key: K) -> V | None:
        entry = self._data.get(key)
        if entry is None:
            return None
        value, expires_at = entry
        if self._clock() >= expires_at:
            self._data.pop(key, None)
            return None
        self._data.move_to_end(key)
        return value

    def set(self, key: K, value: V) -> None:
        now = self._clock()
        self._purge_expired(now)
        self._data[key] = (value, now + self.ttl_seconds)
        self._data.move_to_end(key)
        while len(self._data) > self.maxsize:
            self._data.popitem(last=False)

    def clear(self) -> None:
        self._data.clear()

    def _purge_expired(self, now: float) -> None:
        expired_keys = [k for k, (_, exp) in self._data.items() if now >= exp]
        for k in expired_keys:
            self._data.pop(k, None)


_ip_windows: OrderedDict[str, deque[float]] = OrderedDict()


def check_geo_ip_rate_limit(
    client_ip: str,
    *,
    now: float | None = None,
    limit: int = GEO_IP_LIMIT,
    window_seconds: float = GEO_IP_WINDOW_SECONDS,
) -> tuple[bool, int, int]:
    """Sliding-window per-IP rate limiter for /geo/* (default 30 req/min)."""
    current = time.monotonic() if now is None else now
    cutoff = current - window_seconds
    while _ip_windows and next(iter(_ip_windows.values()))[-1] <= cutoff:
        _ip_windows.popitem(last=False)

    bucket = _ip_windows.get(client_ip)
    if bucket is not None:
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()
        if not bucket:
            _ip_windows.pop(client_ip, None)
            bucket = None

    if bucket is not None and len(bucket) >= limit:
        retry_after = max(1, math.ceil(bucket[0] + window_seconds - current))
        return False, 0, retry_after

    active = _ip_windows.setdefault(client_ip, deque())
    active.append(current)
    _ip_windows.move_to_end(client_ip)
    while len(_ip_windows) > CACHE_MAX_ITEMS:
        _ip_windows.popitem(last=False)
    remaining = max(0, limit - len(active))
    return True, remaining, 0


def reset_geo_rate_limit() -> None:
    _ip_windows.clear()


def _resolve_photon_urls(raw_url: str | None) -> tuple[str, str]:
    cleaned = (raw_url or "").strip().rstrip("/") or DEFAULT_PHOTON_URL
    base = cleaned[:-4] if cleaned.endswith("/api") else cleaned
    return f"{base}/api", f"{base}/reverse"


def _resolve_osrm_base(raw_url: str | None) -> str:
    cleaned = (raw_url or "").strip().rstrip("/") or DEFAULT_OSRM_URL
    suffix = "/route/v1/driving"
    return cleaned[: -len(suffix)] if cleaned.endswith(suffix) else cleaned


def _clean_str(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    stripped = value.strip()
    return stripped or None


def _first_str(props: dict[str, Any], *keys: str) -> str | None:
    for key in keys:
        val = _clean_str(props.get(key))
        if val is not None:
            return val
    return None


def _parse_photon_feature(feature: Any) -> GeoLocationOut | None:
    if not isinstance(feature, dict):
        return None
    geom = feature.get("geometry")
    if not isinstance(geom, dict):
        return None
    coords = geom.get("coordinates")
    if not isinstance(coords, list) or len(coords) < 2:
        return None
    try:
        lng = float(coords[0])
        lat = float(coords[1])
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(lat) and math.isfinite(lng)):
        return None
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0):
        return None

    props = feature.get("properties")
    if not isinstance(props, dict):
        props = {}

    name = _clean_str(props.get("name"))
    housenumber = _clean_str(props.get("housenumber"))
    street = _clean_str(props.get("street"))
    if street is None and props.get("osm_key") == "highway":
        street = name

    ward = _first_str(props, "locality", "suburb", "quarter", "neighbourhood", "ward")
    district = _first_str(props, "district", "city_district", "county")
    raw_city = _first_str(props, "city", "town")
    raw_state = _clean_str(props.get("state"))
    if district is None and raw_city and raw_state and raw_city.casefold() != raw_state.casefold():
        district = raw_city
        city = raw_state
    else:
        city = raw_city or raw_state

    street_line = " ".join(part for part in (housenumber, street) if part) or None
    parts: list[str] = []
    seen: set[str] = set()
    for candidate in (name, street_line, ward, district, city):
        if candidate:
            norm = candidate.casefold()
            if norm not in seen:
                seen.add(norm)
                parts.append(candidate)

    label = ", ".join(parts) if parts else f"{lat:.5f}, {lng:.5f}"
    return GeoLocationOut(
        label=label,
        street=street,
        housenumber=housenumber,
        ward=ward,
        district=district,
        city=city,
        lat=lat,
        lng=lng,
    )


def _osrm_position(coordinates: Any) -> tuple[float, float]:
    lng, lat = map(float, coordinates)
    if not (-180 <= lng <= 180 and -90 <= lat <= 90):
        raise ValueError("Invalid OSRM position")
    return lng, lat


def _split_osrm_geometry(
    coords_lng_lat: Sequence[Sequence[float]],
    waypoint_lng_lat: Sequence[tuple[float, float]],
    leg_distances_m: Sequence[float],
) -> list[list[list[float]]]:
    """Split an OSRM full-overview GeoJSON LineString ([lng, lat]) into per-leg [lat, lng] lists."""
    points_lat_lng = [[lat, lng] for lng, lat in map(_osrm_position, coords_lng_lat)]
    num_waypoints = len(waypoint_lng_lat)
    num_legs = num_waypoints - 1
    if num_legs <= 1:
        if len(points_lat_lng) >= 2:
            return [points_lat_lng]
        w0, w1 = waypoint_lng_lat[0], waypoint_lng_lat[1]
        return [[[w0[1], w0[0]], [w1[1], w1[0]]]]

    cum_poly_km: list[float] = [0.0]
    for idx in range(1, len(points_lat_lng)):
        prev_lat, prev_lng = points_lat_lng[idx - 1]
        cur_lat, cur_lng = points_lat_lng[idx]
        cum_poly_km.append(cum_poly_km[-1] + haversine_km(prev_lat, prev_lng, cur_lat, cur_lng))

    expected_cum_km: list[float] = [0.0]
    for dist_m in leg_distances_m:
        expected_cum_km.append(expected_cum_km[-1] + max(0.0, float(dist_m)) / 1000.0)

    split_indices = [0]
    prev_idx = 0
    last_idx = len(points_lat_lng) - 1
    for wp_i in range(1, num_waypoints - 1):
        wp_lng, wp_lat = waypoint_lng_lat[wp_i]
        target_cum = expected_cum_km[wp_i]
        best_idx = prev_idx
        best_score = (float("inf"), float("inf"))
        for idx in range(prev_idx, last_idx + 1):
            v_lat, v_lng = points_lat_lng[idx]
            d_km = haversine_km(wp_lat, wp_lng, v_lat, v_lng)
            score = (d_km, abs(cum_poly_km[idx] - target_cum))
            if score < best_score:
                best_score = score
                best_idx = idx
        split_indices.append(best_idx)
        prev_idx = best_idx
    split_indices.append(last_idx)

    leg_geoms: list[list[list[float]]] = []
    for leg_i in range(num_legs):
        s_idx = split_indices[leg_i]
        e_idx = split_indices[leg_i + 1]
        segment = points_lat_lng[s_idx : e_idx + 1]
        if len(segment) < 2:
            w_start = waypoint_lng_lat[leg_i]
            w_end = waypoint_lng_lat[leg_i + 1]
            segment = [[w_start[1], w_start[0]], [w_end[1], w_end[0]]]
        leg_geoms.append(segment)
    return leg_geoms


CachedOsrmLeg = tuple[float, float, list[list[float]]]


class GeoService:
    """Async proxy for Photon geocoding and OSRM road routing."""

    def __init__(
        self,
        *,
        photon_url: str | None = None,
        osrm_url: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout_seconds: float = HTTP_TIMEOUT_SECONDS,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._photon_url_override = photon_url
        self._osrm_url_override = osrm_url
        self._transport = transport
        self._timeout = httpx.Timeout(timeout_seconds)
        self._clock = clock
        self._sleep = sleep

        self._search_cache: TTLCache[tuple[str, int, str], GeoSearchResponse] = TTLCache(
            maxsize=CACHE_MAX_ITEMS, ttl_seconds=SEARCH_TTL_SECONDS, clock=clock
        )
        self._reverse_cache: TTLCache[tuple[float, float], GeoLocationOut] = TTLCache(
            maxsize=CACHE_MAX_ITEMS, ttl_seconds=REVERSE_TTL_SECONDS, clock=clock
        )
        self._route_cache: TTLCache[tuple[tuple[float, float], ...], list[CachedOsrmLeg]] = (
            TTLCache(maxsize=CACHE_MAX_ITEMS, ttl_seconds=ROUTE_TTL_SECONDS, clock=clock)
        )
        self._osrm_lock = asyncio.Lock()
        self._last_osrm_call: float | None = None
        self._osrm_min_interval = 1.0

    def clear_caches(self) -> None:
        self._search_cache.clear()
        self._reverse_cache.clear()
        self._route_cache.clear()
        self._last_osrm_call = None

    def _photon_urls(self) -> tuple[str, str]:
        return _resolve_photon_urls(self._photon_url_override or os.getenv("GEO_PHOTON_URL"))

    def _osrm_base(self) -> str:
        return _resolve_osrm_base(self._osrm_url_override or os.getenv("GEO_OSRM_URL"))

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            timeout=self._timeout,
            headers={"User-Agent": USER_AGENT},
            transport=self._transport,
        )

    async def search(self, q: str, *, limit: int = 5, lang: str = "vi") -> GeoSearchResponse:
        normalized_q = " ".join(q.strip().split())
        normalized_lang = (lang or "vi").strip().lower()
        cache_key = (normalized_q.casefold(), limit, normalized_lang)
        cached = self._search_cache.get(cache_key)
        if cached is not None:
            return cached.model_copy(deep=True)

        search_url, _ = self._photon_urls()
        params: dict[str, str | int] = {
            "q": normalized_q,
            "limit": limit,
            "lat": HCMC_CENTER_LAT,
            "lon": HCMC_CENTER_LON,
            "bbox": HCMC_BBOX,
        }
        # Komoot Photon supports default/en/de/fr; omitting lang returns OSM local Vietnamese tags.
        if normalized_lang in PHOTON_SUPPORTED_LANGS:
            params["lang"] = normalized_lang

        try:
            async with self._client() as client:
                response = await client.get(search_url, params=params)
            if response.status_code != 200:
                logger.warning("Photon search returned status=%d", response.status_code)
                return GeoSearchResponse(results=[])
            payload = response.json()
        except Exception as exc:
            logger.warning("Photon search failed (%s)", type(exc).__name__)
            return GeoSearchResponse(results=[])

        features = payload.get("features") if isinstance(payload, dict) else []
        results: list[GeoLocationOut] = []
        if isinstance(features, list):
            for feat in features[:limit]:
                parsed = _parse_photon_feature(feat)
                if parsed is not None:
                    results.append(parsed)

        out = GeoSearchResponse(results=results)
        self._search_cache.set(cache_key, out)
        return out.model_copy(deep=True)

    async def reverse(self, lat: float, lng: float) -> GeoLocationOut:
        cache_key = (round(lat, 5), round(lng, 5))
        cached = self._reverse_cache.get(cache_key)
        if cached is not None:
            return cached.model_copy(deep=True)

        _, reverse_url = self._photon_urls()
        try:
            async with self._client() as client:
                response = await client.get(reverse_url, params={"lat": lat, "lon": lng})
            if response.status_code != 200:
                logger.warning("Photon reverse returned status=%d", response.status_code)
                return GeoLocationOut(label=f"{lat:.5f}, {lng:.5f}", lat=lat, lng=lng)
            payload = response.json()
        except Exception as exc:
            logger.warning("Photon reverse failed (%s)", type(exc).__name__)
            return GeoLocationOut(label=f"{lat:.5f}, {lng:.5f}", lat=lat, lng=lng)

        features = payload.get("features") if isinstance(payload, dict) else []
        if isinstance(features, list) and features:
            parsed = _parse_photon_feature(features[0])
            if parsed is not None:
                self._reverse_cache.set(cache_key, parsed)
                return parsed.model_copy(deep=True)

        fallback = GeoLocationOut(label=f"{lat:.5f}, {lng:.5f}", lat=lat, lng=lng)
        self._reverse_cache.set(cache_key, fallback)
        return fallback.model_copy(deep=True)

    async def route(
        self,
        points: Sequence[RoutePointIn | dict[str, float]],
        mode: RouteMode = "grab_bike",
    ) -> GeoRouteResponse:
        normalized_points = [
            pt if isinstance(pt, RoutePointIn) else RoutePointIn.model_validate(pt) for pt in points
        ]
        cache_key = tuple((round(pt.lat, 5), round(pt.lng, 5)) for pt in normalized_points)
        cached_legs = self._route_cache.get(cache_key)
        if cached_legs is None:
            cached_legs = await self._fetch_osrm_legs(normalized_points, cache_key)

        if cached_legs is None:
            return self._straight_route(normalized_points, mode)

        legs_out: list[RouteLegOut] = []
        for dist_m, dur_s, geom in cached_legs:
            dist_km = round(dist_m / 1000.0, 2)
            if mode == "walk":
                duration_min = round((dist_m / 1000.0) / WALK_SPEED_KMH * 60.0, 1)
            else:
                # OSRM demo tính tốc độ đường trống (~45 km/h); TP.HCM thực tế chậm hơn nhiều.
                city_min = (dist_m / 1000.0) / _FALLBACK_SPEED_KMH.get(mode, 20.0) * 60.0
                duration_min = round(max(dur_s / 60.0, city_min), 1)
            legs_out.append(
                RouteLegOut(
                    distance_km=dist_km,
                    duration_min=duration_min,
                    geometry=[list(coord) for coord in geom],
                )
            )
        return GeoRouteResponse(legs=legs_out, source="osrm")

    async def _fetch_osrm_legs(
        self,
        points: Sequence[RoutePointIn],
        cache_key: tuple[tuple[float, float], ...],
    ) -> list[CachedOsrmLeg] | None:
        async with self._osrm_lock:
            cached = self._route_cache.get(cache_key)
            if cached is not None:
                return cached

            if self._last_osrm_call is not None:
                elapsed = self._clock() - self._last_osrm_call
                if elapsed < self._osrm_min_interval:
                    await self._sleep(self._osrm_min_interval - elapsed)
            self._last_osrm_call = self._clock()

            coords_segment = ";".join(f"{pt.lng:.6f},{pt.lat:.6f}" for pt in points)
            url = f"{self._osrm_base()}/route/v1/driving/{coords_segment}"
            params = {
                "overview": "full",
                "geometries": "geojson",
                "steps": "false",
                "annotations": "false",
            }
            try:
                async with self._client() as client:
                    response = await client.get(url, params=params)
                if response.status_code != 200:
                    logger.warning("OSRM returned status=%d", response.status_code)
                    return None
                data = response.json()
            except Exception as exc:
                logger.warning("OSRM request failed (%s)", type(exc).__name__)
                return None

        if not isinstance(data, dict) or data.get("code") != "Ok":
            return None
        routes = data.get("routes")
        if not isinstance(routes, list) or not routes or not isinstance(routes[0], dict):
            return None
        route0 = routes[0]
        raw_legs = route0.get("legs")
        geom_obj = route0.get("geometry")
        if not isinstance(raw_legs, list) or len(raw_legs) != len(points) - 1:
            return None
        if not isinstance(geom_obj, dict):
            return None
        coords = geom_obj.get("coordinates")
        if not isinstance(coords, list) or len(coords) < 2:
            return None

        try:
            raw_waypoints = data.get("waypoints")
            if raw_waypoints is None:
                waypoint_lng_lat = [(pt.lng, pt.lat) for pt in points]
            elif isinstance(raw_waypoints, list) and len(raw_waypoints) == len(points):
                waypoint_lng_lat = [_osrm_position(wp["location"]) for wp in raw_waypoints]
            else:
                return None
            leg_distances_m = [float(leg["distance"]) for leg in raw_legs]
            leg_durations_s = [float(leg["duration"]) for leg in raw_legs]
            if not all(math.isfinite(n) and n >= 0 for n in leg_distances_m + leg_durations_s):
                return None
            leg_geoms = _split_osrm_geometry(coords, waypoint_lng_lat, leg_distances_m)
        except (KeyError, ValueError, TypeError, OverflowError) as exc:
            logger.warning("OSRM payload parse failed (%s)", type(exc).__name__)
            return None

        parsed_legs: list[CachedOsrmLeg] = [
            (leg_distances_m[i], leg_durations_s[i], leg_geoms[i]) for i in range(len(raw_legs))
        ]
        self._route_cache.set(cache_key, parsed_legs)
        return parsed_legs

    @staticmethod
    def _straight_route(points: Sequence[RoutePointIn], mode: RouteMode) -> GeoRouteResponse:
        speed_kmh = _FALLBACK_SPEED_KMH.get(mode, 20.0)
        legs: list[RouteLegOut] = []
        for idx in range(len(points) - 1):
            p1, p2 = points[idx], points[idx + 1]
            dist_km_raw = haversine_km(p1.lat, p1.lng, p2.lat, p2.lng) * STRAIGHT_DETOUR_FACTOR
            dist_km = round(dist_km_raw, 2)
            duration_min = round(dist_km_raw / speed_kmh * 60.0, 1)
            legs.append(
                RouteLegOut(
                    distance_km=dist_km,
                    duration_min=duration_min,
                    geometry=[[p1.lat, p1.lng], [p2.lat, p2.lng]],
                )
            )
        return GeoRouteResponse(legs=legs, source="straight")

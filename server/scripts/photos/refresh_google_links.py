# /// script
# requires-python = ">=3.11"
# dependencies = ["playwright==1.66.1", "httpx>=0.27,<1"]
# ///
"""Refresh expiring or missing Google Maps photo links in places_catalog.json and heroPhotoPool.js.

Stores only remote Google photo URLs (never downloads/saves Google image files to disk).
"""

from __future__ import annotations

import argparse
import asyncio
import copy
import hashlib
import html as html_lib
import json
import os
import random
import sys
import time
import unicodedata
from collections.abc import Callable
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Any
from urllib.parse import urlsplit
from xml.etree.ElementTree import Element

import httpx

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[2]
PLACE_CRAWL_DIR = REPO_ROOT / "server/scripts/place_crawl"
if str(PLACE_CRAWL_DIR) not in sys.path:
    sys.path.insert(0, str(PLACE_CRAWL_DIR))

from capture_fixtures import (  # noqa: E402
    MAX_SLEEP_SECONDS,
    MIN_SLEEP_SECONDS,
    STRIP_TAGS,
    strip_html,
)
from crawl_gmaps import Blocked, open_browser  # noqa: E402
from parse_gmaps import (  # noqa: E402
    BG_IMAGE_URL,
    MENU_OR_ADD_PHOTO,
    RELATED_CARD_CLASSES,
    STREETVIEW_LABEL,
    _classify_photo_candidate,
    _Document,
    _text,
    haversine_m,
    is_blocked,
    is_same_category,
    name_similarity,
    parse_coords_from_url,
    parse_place_page,
    photo_canonical_key,
    upscale_photo_url,
)

USER_AGENT = "Mozilla/5.0 (compatible; CatalogPhotoHealthCheck/1.0)"
DEFAULT_MAX_PLACES = 120
DEFAULT_MIN_AGE_DAYS = 14
DEFAULT_RETRY_COOLDOWN_DAYS = 7
MAX_CONSECUTIVE_ERRORS = 8
DEFAULT_CONCURRENCY = 24
DEFAULT_TIMEOUT_SEC = 8.0
DEFAULT_DEAD_CONFIRM_DELAY_SEC = 2.0
MAX_PHOTOS_PER_PLACE = 4
DEAD_HTTP_CODES = frozenset({403, 404, 410})
HERO_PREFIX = "export const heroPhotoPool ="
ICT_TZ = timezone(timedelta(hours=7))


def today_ict() -> date:
    return datetime.now(ICT_TZ).date()


def parse_iso_date(raw: str | None) -> date | None:
    if not raw or not isinstance(raw, str):
        return None
    text = raw.strip()[:10]
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def url_state_key(url: str) -> str:
    clean = photo_canonical_key(url.strip()) or url.strip()
    return hashlib.sha256(clean.encode("utf-8")).hexdigest()[:16]


def place_state_key(place: dict[str, Any]) -> str:
    name_part = str(place.get("name_vi") or place.get("name") or "").strip()
    district_part = str(place.get("district") or "").strip()
    if name_part:
        return f"{name_part}|{district_part}"
    return str(place.get("source_url") or "").strip()


def _clean_date_map(raw_map: Any) -> dict[str, str]:
    if not isinstance(raw_map, dict):
        return {}
    cleaned: dict[str, str] = {}
    for k, v in raw_map.items():
        if isinstance(k, str) and isinstance(v, str) and parse_iso_date(v) is not None:
            cleaned[k] = v[:10]
    return cleaned


def load_state_data(state_path: Path) -> tuple[dict[str, str], dict[str, str]]:
    if not state_path.is_file():
        return {}, {}
    raw = json.loads(state_path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        return {}, {}
    return _clean_date_map(raw.get("links")), _clean_date_map(raw.get("attempts"))


def load_link_state(state_path: Path) -> dict[str, str]:
    links, _ = load_state_data(state_path)
    return links


def lookup_link_date(
    url: str,
    link_state: dict[str, str],
    fallback_verified_at: str | None,
) -> date:
    for candidate_key in (url_state_key(url), url.strip(), photo_canonical_key(url)):
        if candidate_key and candidate_key in link_state:
            parsed = parse_iso_date(link_state[candidate_key])
            if parsed is not None:
                return parsed
    verified = parse_iso_date(fallback_verified_at)
    return verified if verified is not None else date(1970, 1, 1)


def atomic_write_text(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with NamedTemporaryFile(
            "w",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
            encoding="utf-8",
        ) as stream:
            tmp_path = Path(stream.name)
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp_path, path)
    except BaseException:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)
        raise


def parse_hero_pool_js(raw_js: str) -> tuple[str, list[dict[str, Any]], str]:
    start = raw_js.find("[")
    end = raw_js.rfind("]")
    if start < 0 or end < start or HERO_PREFIX not in raw_js[:start]:
        raise ValueError("Invalid heroPhotoPool.js structure")
    prefix = raw_js[:start]
    suffix = raw_js[end + 1 :]
    pool = json.loads(raw_js[start : end + 1])
    if not isinstance(pool, list):
        raise ValueError("heroPhotoPool must be a JSON array")
    return prefix, pool, suffix


def format_hero_pool_js(prefix: str, pool: list[dict[str, Any]], suffix: str) -> str:
    return f"{prefix}{json.dumps(pool, ensure_ascii=False, indent=2)}{suffix}"


def check_local_photo(url: str, public_dir: Path) -> int:
    rel = url.split("?", 1)[0].split("#", 1)[0].lstrip("/")
    target = (public_dir / rel).resolve()
    try:
        target.relative_to(public_dir.resolve())
    except ValueError:
        return 400
    if target.is_file() and target.stat().st_size > 0:
        return 200
    return 404


async def _probe_single_url(
    client: httpx.AsyncClient,
    semaphore: asyncio.Semaphore,
    url: str,
    *,
    force_get: bool = False,
) -> int:
    async with semaphore:
        try:
            if force_get:
                resp = await client.get(url, headers={"Range": "bytes=0-0"})
            else:
                resp = await client.head(url)
                if resp.status_code in {405, 501}:
                    resp = await client.get(url, headers={"Range": "bytes=0-0"})
            if resp.status_code == 206:
                return 200
            return resp.status_code
        except httpx.HTTPError:
            return 0


async def scan_urls_two_pass(
    urls: list[str],
    public_dir: Path,
    *,
    concurrency: int = DEFAULT_CONCURRENCY,
    timeout_sec: float = DEFAULT_TIMEOUT_SEC,
    dead_confirm_delay_sec: float = DEFAULT_DEAD_CONFIRM_DELAY_SEC,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[dict[str, int], set[str]]:
    """Probe all unique URLs and confirm 403/404/410 on a second spaced attempt.

    Network errors (0), timeouts, 429, and 5xx are NEVER treated as confirmed dead.
    """
    statuses: dict[str, int] = {}
    remote_urls: list[str] = []
    seen_remote: set[str] = set()

    for raw in urls:
        url = raw.strip()
        if not url:
            continue
        if url.startswith("/"):
            if url not in statuses:
                statuses[url] = check_local_photo(url, public_dir)
        elif url.startswith(("http://", "https://")):
            if url not in seen_remote:
                seen_remote.add(url)
                remote_urls.append(url)
        else:
            statuses[url] = 400

    confirmed_dead: set[str] = set()
    if not remote_urls:
        return statuses, confirmed_dead

    sem = asyncio.Semaphore(max(1, concurrency))
    limits = httpx.Limits(
        max_connections=max(4, concurrency),
        max_keepalive_connections=max(4, concurrency),
    )

    async with httpx.AsyncClient(
        headers={"User-Agent": USER_AGENT},
        follow_redirects=True,
        timeout=httpx.Timeout(timeout_sec),
        limits=limits,
        transport=transport,
    ) as client1:
        pass1_codes = await asyncio.gather(
            *(_probe_single_url(client1, sem, u, force_get=False) for u in remote_urls)
        )

    suspect_dead: list[str] = []
    for u, code in zip(remote_urls, pass1_codes, strict=True):
        statuses[u] = code
        if code in DEAD_HTTP_CODES:
            suspect_dead.append(u)

    if suspect_dead:
        if dead_confirm_delay_sec > 0:
            await asyncio.sleep(dead_confirm_delay_sec)
        async with httpx.AsyncClient(
            headers={"User-Agent": USER_AGENT},
            follow_redirects=True,
            timeout=httpx.Timeout(timeout_sec),
            limits=limits,
            transport=transport,
        ) as client2:
            pass2_codes = await asyncio.gather(
                *(_probe_single_url(client2, sem, u, force_get=True) for u in suspect_dead)
            )
        for u, code2 in zip(suspect_dead, pass2_codes, strict=True):
            statuses[u] = code2
            if code2 in DEAD_HTTP_CODES:
                confirmed_dead.add(u)

    return statuses, confirmed_dead


def select_places_to_refresh(
    catalog: list[dict[str, Any]],
    confirmed_dead: set[str],
    link_state: dict[str, Any],
    *,
    today: date,
    max_places: int = DEFAULT_MAX_PLACES,
    min_age_days: int = DEFAULT_MIN_AGE_DAYS,
    retry_cooldown_days: int = DEFAULT_RETRY_COOLDOWN_DAYS,
    hero_keys: set[tuple[str, str]] | None = None,
    attempt_state: dict[str, str] | None = None,
) -> list[int]:
    """Return catalog indices ordered by:
    0: broken_all (all photos dead)
    1: no_photo (photo_urls empty)
    2: broken_partial (some Google photos dead, newest surviving Google photo >= min_age_days)
    3: aging (newest surviving Google photo >= min_age_days, oldest newest-date first)

    Places recorded in `attempts` within `retry_cooldown_days` (default 7 days) are skipped.
    """
    if max_places <= 0:
        return []
    if isinstance(link_state.get("links"), dict) or isinstance(link_state.get("attempts"), dict):
        links_map = _clean_date_map(link_state.get("links"))
        if attempt_state is not None:
            attempts_map = attempt_state
        else:
            attempts_map = _clean_date_map(link_state.get("attempts"))
    else:
        links_map = link_state
        attempts_map = attempt_state or {}

    hero_lookup = hero_keys or set()
    candidates: list[tuple[int, date, int, int]] = []

    for idx, row in enumerate(catalog):
        source_url = str(row.get("source_url") or "").strip()
        if not source_url.startswith("https://www.google.com/maps/"):
            continue

        p_key = place_state_key(row)
        if p_key and p_key in attempts_map:
            attempt_dt = parse_iso_date(attempts_map[p_key])
            if attempt_dt is not None and 0 <= (today - attempt_dt).days < retry_cooldown_days:
                continue

        urls = [
            u.strip() for u in (row.get("photo_urls") or []) if isinstance(u, str) and u.strip()
        ]
        local_urls = [u for u in urls if u.startswith("/images/places/")]
        google_urls = [u for u in urls if not u.startswith("/images/places/")]
        dead_google = [u for u in google_urls if u in confirmed_dead]
        live_google = [u for u in google_urls if u not in confirmed_dead]
        is_hero = 0 if (row.get("name_vi"), row.get("district")) in hero_lookup else 1

        if not urls:
            candidates.append((1, date.min, is_hero, idx))
            continue

        if not local_urls and len(dead_google) == len(urls):
            candidates.append((0, date.min, is_hero, idx))
            continue

        if dead_google:
            if live_google:
                newest_dt = max(
                    lookup_link_date(u, links_map, row.get("verified_at")) for u in live_google
                )
                if (today - newest_dt).days >= min_age_days:
                    candidates.append((2, newest_dt, is_hero, idx))
            else:
                candidates.append((2, date.min, is_hero, idx))
            continue

        if live_google:
            newest_dt = max(
                lookup_link_date(u, links_map, row.get("verified_at")) for u in live_google
            )
            if (today - newest_dt).days >= min_age_days:
                candidates.append((3, newest_dt, is_hero, idx))

    candidates.sort()
    return [idx for _, _, _, idx in candidates[:max_places]]


def extract_valid_place_photos(html: str, limit: int = 8) -> list[str]:
    """Extract non-StreetView, non-menu Google place photo URLs on lh3.googleusercontent.com."""
    if limit <= 0 or not html.strip():
        return []
    root = _Document(html).root
    for parent in root.iter():
        for node in list(parent):
            if (
                node.tag in STRIP_TAGS
                or node.get("role") in {"article", "feed"}
                or bool(RELATED_CARD_CLASSES & set(node.get("class", "").split()))
            ):
                parent.remove(node)

    parents = {child: parent for parent in root.iter() for child in parent}

    def _is_excluded_or_streetview(node: Element) -> bool:
        cur: Element | None = node
        while cur is not None and cur is not root:
            if cur.tag in {"body", "html"}:
                break
            attrs_text = " ".join(
                filter(
                    None,
                    (
                        cur.get("aria-label", ""),
                        cur.get("alt", ""),
                        cur.get("title", ""),
                        cur.get("data-value", ""),
                    ),
                )
            )
            norm_attrs = unicodedata.normalize("NFC", attrs_text)
            if MENU_OR_ADD_PHOTO.search(norm_attrs) or STREETVIEW_LABEL.search(norm_attrs):
                return True
            if cur.tag in {"button", "a"}:
                btn_text = unicodedata.normalize("NFC", _text(cur))
                if len(btn_text) <= 80 and (
                    MENU_OR_ADD_PHOTO.search(btn_text) or STREETVIEW_LABEL.search(btn_text)
                ):
                    return True
            if cur.get("role") == "main":
                break
            cur = parents.get(cur)
        return False

    results: list[str] = []
    seen_keys: set[str] = set()

    for node in root.iter():
        urls_on_node: list[str] = []
        if node.tag == "img" and (src := node.get("src", "").strip()):
            urls_on_node.append(html_lib.unescape(src))
        if style := node.get("style", ""):
            for bg_match in BG_IMAGE_URL.finditer(html_lib.unescape(style)):
                if bg_url := bg_match[2].strip():
                    urls_on_node.append(bg_url)
        if not urls_on_node:
            continue
        if _is_excluded_or_streetview(node):
            continue
        for raw_url in urls_on_node:
            ok, is_sv = _classify_photo_candidate(raw_url)
            if not ok or is_sv:
                continue
            upscaled = upscale_photo_url(raw_url, width=800)
            if not upscaled.startswith("https://lh3.googleusercontent.com/"):
                continue
            key = photo_canonical_key(upscaled)
            if not key or key in seen_keys:
                continue
            seen_keys.add(key)
            results.append(upscaled)
            if len(results) >= limit:
                return results

    return results


def verify_place_match(
    place: dict[str, Any],
    final_url: str,
    parsed_page: dict[str, Any],
) -> tuple[bool, str]:
    """Verify the opened Google Maps page matches the catalog place by name or close coords."""
    path = urlsplit(final_url).path
    if not path.startswith("/maps/place/"):
        return False, f"not_place_url:{path or '/'}"
    gmaps_name = str(parsed_page.get("name") or "").strip()
    if not gmaps_name:
        return False, "missing_place_name"

    place_name = str(place.get("name_vi") or place.get("name") or "").strip()
    aliases = [
        str(a).strip()
        for a in (place.get("name"), place.get("name_en"))
        if a and str(a).strip() != place_name
    ]
    sim = name_similarity(place_name, gmaps_name, aliases=aliases)

    coords = parse_coords_from_url(final_url)
    lat = place.get("latitude")
    lng = place.get("longitude")
    distance_m: float | None = None
    if coords is not None and isinstance(lat, (int, float)) and isinstance(lng, (int, float)):
        distance_m = haversine_m(float(lat), float(lng), coords[0], coords[1])

    if sim >= 0.6:
        if distance_m is not None and distance_m > 250.0:
            return False, f"far_coordinates:{distance_m:.0f}m"
        return True, "matched_by_name"

    if distance_m is not None and distance_m <= 60.0:
        cat = str(place.get("category") or "").strip()
        gmaps_cat = str(parsed_page.get("category") or "").strip()
        if cat and gmaps_cat and not is_same_category(cat, gmaps_cat):
            return False, f"category_mismatch_at_coords:{gmaps_cat}"
        return True, "matched_by_coords"

    dist_info = f"{distance_m:.0f}m" if distance_m is not None else "no_coords"
    return False, f"name_and_coords_mismatch:sim={sim:.2f},dist={dist_info},gmaps={gmaps_name}"


def _looks_like_image_bytes(mime: str, sample: bytes) -> bool:
    clean_mime = mime.lower().split(";", 1)[0].strip()
    if not clean_mime.startswith("image/") or clean_mime == "image/svg+xml":
        return False
    if len(sample) < 4:
        return False
    lower_head = sample[:64].lstrip().lower()
    if lower_head.startswith((b"<!doctype", b"<html")):
        return False
    return True


def verify_candidate_image_urls(
    candidates: list[str],
    *,
    need: int = MAX_PHOTOS_PER_PLACE,
    timeout_sec: float = DEFAULT_TIMEOUT_SEC,
    transport: Any | None = None,
) -> list[str]:
    """Verify candidate photo URLs return HTTP 200 and image bytes in memory (never written).

    Uses synchronous httpx.Client because Playwright sync_playwright() already holds a
    running asyncio event loop on the thread while the browser context is open.
    """
    if not candidates or need <= 0:
        return []
    accepted: list[str] = []
    with httpx.Client(
        headers={"User-Agent": USER_AGENT},
        follow_redirects=True,
        timeout=httpx.Timeout(timeout_sec),
        transport=transport,
    ) as client:
        for url in candidates:
            if len(accepted) >= need:
                break
            try:
                with client.stream("GET", url) as resp:
                    final_u = str(resp.url)
                    if resp.status_code == 429 or "/sorry/" in final_u.lower():
                        raise Blocked
                    if resp.status_code != 200:
                        continue
                    mime = resp.headers.get("content-type", "")
                    buf = bytearray()
                    for chunk in resp.iter_bytes():
                        buf.extend(chunk)
                        if len(buf) >= 2048:
                            break
                    if _looks_like_image_bytes(mime, bytes(buf)):
                        accepted.append(url)
            except Blocked:
                raise
            except httpx.HTTPError:
                continue
    return accepted


def merge_place_photos(
    existing_urls: list[str],
    new_google_urls: list[str],
    confirmed_dead: set[str],
    *,
    max_total: int = MAX_PHOTOS_PER_PLACE,
) -> tuple[list[str], int]:
    """Keep /images/places/ first and untouched; place new Google URLs before surviving old ones.

    Returns `(merged_urls, dropped_dead_count)`.
    """
    cleaned = [u.strip() for u in existing_urls if isinstance(u, str) and u.strip()]
    local_urls = [u for u in cleaned if u.startswith("/images/places/")]
    old_google = [u for u in cleaned if not u.startswith("/images/places/")]

    dropped_dead = sum(1 for u in old_google if u in confirmed_dead)
    if not new_google_urls and dropped_dead == 0:
        return cleaned, 0
    surviving_old = [u for u in old_google if u not in confirmed_dead]

    merged_google: list[str] = []
    seen_keys: set[str] = set()
    for u in [*new_google_urls, *surviving_old]:
        key = photo_canonical_key(u) or u
        if key in seen_keys:
            continue
        seen_keys.add(key)
        merged_google.append(u)

    cap = max(len(local_urls), max_total)
    final_urls = (local_urls + merged_google)[:cap]
    return final_urls, dropped_dead


def sync_hero_photo_pool(
    pool: list[dict[str, Any]],
    catalog: list[dict[str, Any]],
    confirmed_dead: set[str],
) -> tuple[list[dict[str, Any]], int]:
    """Update the 20 Google-backed entries in heroPhotoPool.js from catalog.

    Never substitutes another place's photo when a place has no live link (keeps the
    place's existing link so UI `onError` handles rotation cleanly).
    Returns `(new_pool, updated_count)`.
    """
    by_key: dict[tuple[str, str], dict[str, Any]] = {
        (str(p.get("name_vi") or ""), str(p.get("district") or "")): p for p in catalog
    }
    new_pool = copy.deepcopy(pool)
    updated_count = 0

    for entry in new_pool:
        key = (str(entry.get("name_vi") or ""), str(entry.get("district") or ""))
        original = by_key.get(key)
        if original is None:
            continue
        orig_urls = [
            u.strip()
            for u in (original.get("photo_urls") or [])
            if isinstance(u, str) and u.strip()
        ]
        # Entries whose catalog place uses self-hosted Commons photos (nos 21..50) stay untouched.
        if any(u.startswith("/images/places/") for u in orig_urls):
            continue

        live_google = [
            u
            for u in orig_urls
            if u.startswith("https://lh3.googleusercontent.com/") and u not in confirmed_dead
        ]
        if not live_google:
            continue

        current_url = str(entry.get("photo_url") or "")
        target_url = live_google[0]
        if target_url != current_url:
            entry["photo_url"] = target_url
            updated_count += 1

    return new_pool, updated_count


def find_chromium_executable() -> str | None:
    env_exec = os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE", "").strip()
    if env_exec and Path(env_exec).is_file():
        return env_exec

    cache_roots = [
        Path.home() / "Library/Caches/ms-playwright",
        Path.home() / ".cache/ms-playwright",
    ]
    candidates: list[tuple[int, Path]] = []
    for root in cache_roots:
        if not root.is_dir():
            continue
        for shell_dir in root.glob("chromium_headless_shell-*"):
            _, _, rev_str = shell_dir.name.rpartition("-")
            rev = int(rev_str) if rev_str.isdigit() else 0
            for bin_path in shell_dir.glob("*/chrome-headless-shell"):
                if bin_path.is_file():
                    candidates.append((rev, bin_path))
    if candidates:
        candidates.sort(key=lambda item: item[0], reverse=True)
        return str(candidates[0][1])
    return None


@contextmanager
def default_headless_browser():
    """Launch logged-out headless Chromium (no profile_dir), using cached shell if needed."""
    from playwright.sync_api import BrowserType

    orig_launch = BrowserType.launch
    fallback_exec = find_chromium_executable()

    def _patched_launch(self: Any, **kwargs: Any) -> Any:
        try:
            default_path = Path(self.executable_path)
        except Exception:
            default_path = None
        if (default_path is None or not default_path.is_file()) and fallback_exec:
            kwargs.setdefault("executable_path", fallback_exec)
        return orig_launch(self, **kwargs)

    BrowserType.launch = _patched_launch
    try:
        with open_browser(profile_dir=None, headed=False) as session:
            yield session
    finally:
        BrowserType.launch = orig_launch


def refresh_catalog_links(
    *,
    catalog_path: Path,
    public_dir: Path,
    hero_pool_path: Path,
    state_path: Path,
    json_out_path: Path | None = None,
    max_places: int = DEFAULT_MAX_PLACES,
    min_age_days: int = DEFAULT_MIN_AGE_DAYS,
    today: date | None = None,
    dry_run: bool = False,
    concurrency: int = DEFAULT_CONCURRENCY,
    timeout_sec: float = DEFAULT_TIMEOUT_SEC,
    dead_confirm_delay_sec: float = DEFAULT_DEAD_CONFIRM_DELAY_SEC,
    transport: Any | None = None,
    browser_factory: Callable[[], Any] | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    run_date = today or today_ict()
    run_date_iso = run_date.isoformat()

    raw_catalog_text = catalog_path.read_text(encoding="utf-8")
    catalog: list[dict[str, Any]] = json.loads(raw_catalog_text)
    raw_hero_text = hero_pool_path.read_text(encoding="utf-8")
    hero_prefix, hero_pool, hero_suffix = parse_hero_pool_js(raw_hero_text)
    link_state, attempt_state = load_state_data(state_path)

    total_photos_before = sum(
        len([u for u in (r.get("photo_urls") or []) if isinstance(u, str) and u.strip()])
        for r in catalog
    )

    all_urls: list[str] = []
    for row in catalog:
        for u in row.get("photo_urls") or []:
            if isinstance(u, str) and u.strip():
                all_urls.append(u.strip())
    for entry in hero_pool:
        u = entry.get("photo_url")
        if isinstance(u, str) and u.strip():
            all_urls.append(u.strip())

    statuses, confirmed_dead = asyncio.run(
        scan_urls_two_pass(
            all_urls,
            public_dir,
            concurrency=concurrency,
            timeout_sec=timeout_sec,
            dead_confirm_delay_sec=dead_confirm_delay_sec,
            transport=transport,
        )
    )

    hero_google_keys: set[tuple[str, str]] = set()
    for entry in hero_pool:
        hero_google_keys.add((str(entry.get("name_vi") or ""), str(entry.get("district") or "")))

    selected_indices = select_places_to_refresh(
        catalog,
        confirmed_dead,
        link_state,
        today=run_date,
        max_places=max_places,
        min_age_days=min_age_days,
        hero_keys=hero_google_keys,
        attempt_state=attempt_state,
    )

    new_links_by_idx: dict[int, list[str]] = {}
    mismatches: list[dict[str, str]] = []
    skipped_no_photo: list[dict[str, str]] = []
    errors: list[dict[str, str]] = []
    updated_attempts = dict(attempt_state)
    visited_places = 0
    blocked = False
    aborted_on_errors = False
    consecutive_errors = 0

    if selected_indices:
        factory = browser_factory or default_headless_browser
        try:
            with factory() as session:
                for pos, cat_idx in enumerate(selected_indices):
                    if pos > 0:
                        sleep_fn(random.uniform(MIN_SLEEP_SECONDS, MAX_SLEEP_SECONDS))
                    place = catalog[cat_idx]
                    p_name = str(place.get("name_vi") or place.get("name") or "")
                    p_dist = str(place.get("district") or "")
                    p_key = place_state_key(place)
                    visited_places += 1
                    try:
                        final_url, raw_html, status_code = session.goto(place["source_url"])
                        if is_blocked(final_url, raw_html, status_code):
                            raise Blocked
                        if status_code and status_code >= 400:
                            raise RuntimeError(f"http_{status_code}")
                        cleaned_html = strip_html(raw_html)
                        parsed_page = parse_place_page(cleaned_html)
                        matched, reason = verify_place_match(place, final_url, parsed_page)
                        if not matched:
                            consecutive_errors = 0
                            mismatches.append(
                                {"name_vi": p_name, "district": p_dist, "reason": reason}
                            )
                            if p_key:
                                updated_attempts[p_key] = run_date_iso
                            continue

                        candidates = extract_valid_place_photos(cleaned_html, limit=8)
                        valid_urls = verify_candidate_image_urls(
                            candidates,
                            need=MAX_PHOTOS_PER_PLACE,
                            timeout_sec=timeout_sec,
                            transport=transport,
                        )
                        consecutive_errors = 0
                        if not valid_urls:
                            skipped_no_photo.append(
                                {
                                    "name_vi": p_name,
                                    "district": p_dist,
                                    "reason": "no_valid_200_image",
                                }
                            )
                            if p_key:
                                updated_attempts[p_key] = run_date_iso
                            continue
                        new_links_by_idx[cat_idx] = valid_urls
                        if p_key:
                            updated_attempts.pop(p_key, None)
                    except Blocked:
                        raise
                    except Exception as exc:
                        consecutive_errors += 1
                        msg = str(exc).strip()
                        err_reason = f"{type(exc).__name__}:{msg}" if msg else type(exc).__name__
                        errors.append({"name_vi": p_name, "district": p_dist, "reason": err_reason})
                        if p_key:
                            updated_attempts[p_key] = run_date_iso
                        if consecutive_errors >= MAX_CONSECUTIVE_ERRORS:
                            aborted_on_errors = True
                            break
        except Blocked:
            blocked = True

    updated_catalog = copy.deepcopy(catalog)
    updated_state = dict(link_state)
    dropped_links = 0
    replaced_places = 0
    new_links_added = 0
    rescued_places = 0
    catalog_link_changes = 0
    updated_samples: list[dict[str, Any]] = []

    for idx, row in enumerate(updated_catalog):
        old_urls = [
            u.strip() for u in (row.get("photo_urls") or []) if isinstance(u, str) and u.strip()
        ]
        had_live_before = any(
            u.startswith("/images/places/") or u not in confirmed_dead for u in old_urls
        )
        fresh_urls = new_links_by_idx.get(idx, [])
        merged_urls, dropped_here = merge_place_photos(
            old_urls,
            fresh_urls,
            confirmed_dead,
            max_total=MAX_PHOTOS_PER_PLACE,
        )
        dropped_links += dropped_here
        if fresh_urls:
            replaced_places += 1
            kept_new = [u for u in fresh_urls if u in merged_urls]
            new_links_added += len(kept_new)
            for u in kept_new:
                updated_state[url_state_key(u)] = run_date_iso
            if not had_live_before and merged_urls:
                rescued_places += 1
            if len(updated_samples) < 20 and kept_new:
                updated_samples.append(
                    {
                        "name": str(row.get("name") or ""),
                        "name_vi": str(row.get("name_vi") or row.get("name") or ""),
                        "district": str(row.get("district") or ""),
                        "new_urls": kept_new,
                    }
                )

        if merged_urls != old_urls:
            old_s = set(old_urls)
            new_s = set(merged_urls)
            catalog_link_changes += max(len(new_s - old_s), len(old_s - new_s), 1)
            row["photo_urls"] = merged_urls

    updated_hero_pool, hero_updated = sync_hero_photo_pool(
        hero_pool,
        updated_catalog,
        confirmed_dead,
    )

    # Prune state entries for links/places no longer referenced in catalog or heroPhotoPool.
    active_state_keys: set[str] = set()
    active_place_keys: set[str] = set()
    for row in updated_catalog:
        pk = place_state_key(row)
        if pk:
            active_place_keys.add(pk)
        for u in row.get("photo_urls") or []:
            if isinstance(u, str) and not u.startswith("/images/places/"):
                active_state_keys.add(url_state_key(u))
    for entry in updated_hero_pool:
        u = str(entry.get("photo_url") or "")
        if u and not u.startswith("/images/places/"):
            active_state_keys.add(url_state_key(u))

    pruned_links = {k: updated_state[k] for k in sorted(updated_state) if k in active_state_keys}
    pruned_attempts = {
        k: updated_attempts[k] for k in sorted(updated_attempts) if k in active_place_keys
    }

    total_photos_after = sum(
        len([u for u in (r.get("photo_urls") or []) if isinstance(u, str) and u.strip()])
        for r in updated_catalog
    )

    if not dry_run:
        new_catalog_text = json.dumps(updated_catalog, ensure_ascii=False, indent=2) + "\n"
        if new_catalog_text != raw_catalog_text:
            atomic_write_text(catalog_path, new_catalog_text)

        new_hero_text = format_hero_pool_js(hero_prefix, updated_hero_pool, hero_suffix)
        if new_hero_text != raw_hero_text:
            atomic_write_text(hero_pool_path, new_hero_text)

        state_payload = {"version": 1, "links": pruned_links, "attempts": pruned_attempts}
        new_state_text = json.dumps(state_payload, ensure_ascii=False, indent=2) + "\n"
        old_state_text = state_path.read_text(encoding="utf-8") if state_path.is_file() else ""
        if new_state_text != old_state_text:
            atomic_write_text(state_path, new_state_text)

    summary: dict[str, Any] = {
        "today": run_date_iso,
        "dry_run": dry_run,
        "scanned_places": len(catalog),
        "scanned_urls": len(statuses),
        "selected_places": len(selected_indices),
        "visited_places": visited_places,
        "dead_urls": len(confirmed_dead),
        "replaced_places": replaced_places,
        "new_links_added": new_links_added,
        "dropped_links": dropped_links,
        "changed_links": catalog_link_changes + hero_updated,
        "rescued_places": rescued_places,
        "mismatched_places": len(mismatches),
        "no_valid_photo_places": len(skipped_no_photo),
        "error_places": len(errors),
        "aborted_on_errors": aborted_on_errors,
        "blocked": blocked,
        "hero_updated": hero_updated,
        "total_photos_before": total_photos_before,
        "total_photos_after": total_photos_after,
        "mismatches": mismatches,
        "skipped_places": skipped_no_photo,
        "errors": errors,
        "updated_samples": updated_samples,
    }

    if json_out_path is not None:
        atomic_write_text(json_out_path, json.dumps(summary, ensure_ascii=False, indent=2) + "\n")

    return summary


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--catalog",
        type=Path,
        default=REPO_ROOT / "server/app/db/places_catalog.json",
        help="Path to places_catalog.json",
    )
    parser.add_argument(
        "--public-dir",
        type=Path,
        default=REPO_ROOT / "client/public",
        help="Path to client/public for local /images/ verification",
    )
    parser.add_argument(
        "--hero-pool",
        type=Path,
        default=REPO_ROOT / "client/src/data/heroPhotoPool.js",
        help="Path to client/src/data/heroPhotoPool.js",
    )
    parser.add_argument(
        "--state-file",
        type=Path,
        default=SCRIPT_DIR / "google_links_state.json",
        help="Path to small link fetch-date state file in repo",
    )
    parser.add_argument(
        "--json-out",
        type=Path,
        default=None,
        help="Optional path to write JSON summary atomically",
    )
    parser.add_argument(
        "--max",
        dest="max_places",
        type=int,
        default=DEFAULT_MAX_PLACES,
        help="Maximum places to visit on Google Maps in this run (default: 120)",
    )
    parser.add_argument(
        "--min-age-days",
        type=int,
        default=DEFAULT_MIN_AGE_DAYS,
        help="Minimum link age in days before proactive refresh (default: 14)",
    )
    parser.add_argument(
        "--today",
        type=str,
        default=None,
        help="Override today's YYYY-MM-DD date (for testing)",
    )
    parser.add_argument(
        "--concurrency",
        type=int,
        default=DEFAULT_CONCURRENCY,
        help="Concurrent HTTP probes (default: 24)",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_SEC,
        help="Per-request HTTP timeout in seconds (default: 8.0)",
    )
    parser.add_argument(
        "--dead-confirm-delay",
        type=float,
        default=DEFAULT_DEAD_CONFIRM_DELAY_SEC,
        help="Seconds between pass 1 and pass 2 when confirming 403/404/410 (default: 2.0)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Compute refresh result without modifying catalog, heroPhotoPool.js, or state file",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    override_today = parse_iso_date(args.today) if args.today else None
    if args.today and override_today is None:
        raise SystemExit(f"Invalid --today date (expected YYYY-MM-DD): {args.today}")

    summary = refresh_catalog_links(
        catalog_path=args.catalog,
        public_dir=args.public_dir,
        hero_pool_path=args.hero_pool,
        state_path=args.state_file,
        json_out_path=args.json_out,
        max_places=args.max_places,
        min_age_days=args.min_age_days,
        today=override_today,
        dry_run=args.dry_run,
        concurrency=args.concurrency,
        timeout_sec=args.timeout,
        dead_confirm_delay_sec=args.dead_confirm_delay,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

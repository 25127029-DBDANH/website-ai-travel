# /// script
# requires-python = ">=3.11"
# dependencies = ["playwright>=1.48", "pillow>=10"]
# ///
"""Verify catalog places sequentially. Run with uv, use --dry-run for cache only."""

import argparse
import csv
import hashlib
import importlib.util
import io
import json
import os
import random
import re
import shutil
import time
import unicodedata
from collections import Counter
from contextlib import ExitStack, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.parse import urlsplit

from capture_fixtures import (
    BLOCKED_EXIT_CODE,
    LOCALE,
    MAX_SLEEP_SECONDS,
    MIN_SLEEP_SECONDS,
    TIMEZONE_ID,
    VIEWPORT,
    _safe_page_content,
    build_search_url,
    open_maps_page,
    strip_html,
)
from parse_gmaps import (
    classify,
    haversine_m,
    is_blocked,
    name_similarity,
    parse_coords_from_url,
    parse_gallery_photos,
    parse_place_page,
    parse_price,
    parse_result_list,
    upscale_photo_url,
)

SERVER = Path(__file__).resolve().parents[2]
CACHE = SERVER / "scripts/.cache/gmaps"
CSV_PATH = SERVER / "app/db/places_verification.csv"
COLUMNS = (
    "name",
    "name_vi",
    "district",
    "status",
    "gmaps_name",
    "review_count",
    "distance_m",
    "new_lat",
    "new_lng",
    "closed_status",
    "source_url",
    "photo_found",
    "ai_screen",
    "ai_note",
    "human_checked",
    "photo_approved",
    "note",
    "checked_at",
)
MAX_PLACES = 400
CONSENT = re.compile(r"^(?:Chấp nhận(?: tất cả)?|Accept all)$", re.I)
REVIEW_COLUMNS = ("ai_screen", "ai_note", "human_checked", "photo_approved", "note")
STATUS_DISPLAY_ORDER = (
    "VERIFIED",
    "VERIFIED_BY_LOCATION",
    "MOVED",
    "TEMP_CLOSED",
    "CLOSED",
    "NOT_FOUND",
)


def slugify(name: str) -> str:
    decomposed = unicodedata.normalize("NFKD", name.casefold().replace("đ", "d"))
    plain = "".join(c for c in decomposed if not unicodedata.combining(c))
    return "-".join(re.findall(r"[^\W_]+", plain))


class Blocked(Exception):
    """End this run immediately, including on a block during a photo download."""


class BrowserSession:
    def __init__(self, page, timeout_error):
        self.page = page
        self.timeout_error = timeout_error
        self.first = True
        self.blocked_response = False
        page.on("response", self._check_response)

    def _check_response(self, response):
        if response.status == 429 or "/sorry/" in response.url.lower():
            self.blocked_response = True

    def _blocked(self, url, html, status):
        return self.blocked_response or is_blocked(url, html, status)

    def goto(self, url):
        if self.blocked_response:
            raise Blocked
        final, html, status = open_maps_page(
            self.page,
            url,
            url,
            self.timeout_error,
            first=self.first,
            blocked=self._blocked,
            consent_name=CONSENT,
        )
        self.first = False
        return final, html, 429 if self.blocked_response else status

    def screenshot(self, path):
        self.page.screenshot(path=str(path))
        if self.blocked_response:
            raise Blocked

    def scroll_feed(self) -> bool:
        if self.blocked_response:
            raise Blocked
        scrolled = bool(
            self.page.evaluate(
                r"""() => {
                    const feed = document.querySelector('div[role="feed"]');
                    if (!feed) return false;
                    feed.scrollTop = feed.scrollHeight;
                    feed.dispatchEvent(new Event('scroll', { bubbles: true }));
                    return true;
                }"""
            )
        )
        if self.blocked_response:
            raise Blocked
        return scrolled

    def snapshot(self) -> tuple[str, str, int | None]:
        raw = _safe_page_content(self.page)
        return self.page.url, raw, 429 if self.blocked_response else None

    def download(self, url):
        if self.blocked_response:
            raise Blocked
        response = self.page.request.get(url, timeout=30_000)
        try:
            mime = response.headers.get("content-type", "")
            if self._blocked(response.url, "", response.status):
                raise Blocked
            if not mime.lower().startswith("image/"):
                if is_blocked(response.url, response.body().decode("utf-8", errors="replace")):
                    raise Blocked
                return mime, b""
            return mime, response.body() if response.ok else b""
        finally:
            response.dispose()

    def open_photo_gallery(self, timeout_ms: int = 8000, *, min_photos: int = 4) -> str:
        if self.blocked_response:
            raise Blocked
        selectors = (
            'button[jsaction*="heroHeaderImage"]',
            'button[role="tab"][aria-label*="Ảnh"], button[role="tab"][aria-label*="Photos"]',
            (
                'button[aria-label*="Ảnh"]:not([aria-label*="Thêm"]), '
                'button[aria-label*="Photos"]:not([aria-label*="Add"])'
            ),
            'button:has-text("Xem ảnh"), button:has-text("See photos")',
        )
        click_timeout = max(1_000, min(3_000, timeout_ms // 2))
        clicked = False
        for selector in selectors:
            try:
                loc = self.page.locator(selector).first
                if loc.count() > 0:
                    loc.click(timeout=click_timeout)
                    clicked = True
                    break
            except Exception:
                continue
        if not clicked:
            if self.blocked_response:
                raise Blocked
            return ""

        wait_ms = max(1_000, min(5_000, timeout_ms))
        count_photos_js = r"""() => {
            const urls = new Set();
            for (const el of document.querySelectorAll('img[src], [style*="background-image"]')) {
                const s = el.getAttribute('src') || el.getAttribute('style') || '';
                const isUser = s.includes('/a/') || s.includes('/a-/');
                if (s.includes('googleusercontent.com') && !isUser) {
                    urls.add(s);
                }
            }
            return urls.size;
        }"""
        try:
            self.page.wait_for_function(f"({count_photos_js})() >= 2", timeout=wait_ms)
        except Exception:
            pass

        if self.blocked_response:
            raise Blocked

        target_photos = max(4, min_photos)
        try:
            for _ in range(2 if target_photos > 4 else 1):
                current_count = self.page.evaluate(count_photos_js)
                if not isinstance(current_count, (int, float)) or current_count >= target_photos:
                    break
                self.page.evaluate(
                    r"""() => {
                        const scroller = document.querySelector('[role="main"] .m6QErb.DxyBCb')
                            || document.querySelector('.m6QErb.DxyBCb')
                            || document.querySelector('[role="main"]');
                        if (scroller) scroller.scrollBy(0, 900);
                    }"""
                )
                try:
                    self.page.wait_for_function(
                        f"({count_photos_js})() >= {target_photos}",
                        timeout=max(500, min(2_000, timeout_ms // 3)),
                    )
                except Exception:
                    pass
        except Exception:
            pass

        raw_html = _safe_page_content(self.page)
        if self._blocked(self.page.url, raw_html, None):
            raise Blocked
        return strip_html(raw_html)


@contextmanager
def open_browser(profile_dir: Path | None = None, *, headed: bool = False):
    from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
    from playwright.sync_api import sync_playwright

    headless = not headed
    with sync_playwright() as driver:
        if profile_dir is not None:
            resolved = Path(profile_dir).expanduser()
            if resolved.exists() and not resolved.is_dir():
                raise ValueError(f"--profile-dir không phải thư mục: {resolved}")
            resolved.mkdir(parents=True, exist_ok=True)
            context = driver.chromium.launch_persistent_context(
                user_data_dir=str(resolved),
                headless=headless,
                locale=LOCALE,
                timezone_id=TIMEZONE_ID,
                viewport=VIEWPORT,
            )
            try:
                page = context.pages[0] if context.pages else context.new_page()
                yield BrowserSession(page, PlaywrightTimeoutError)
            finally:
                context.close()
            return

        browser = driver.chromium.launch(headless=headless)
        try:
            context = browser.new_context(locale=LOCALE, timezone_id=TIMEZONE_ID, viewport=VIEWPORT)
            try:
                yield BrowserSession(context.new_page(), PlaywrightTimeoutError)
            finally:
                context.close()
        finally:
            browser.close()


def read_places(input_csv):
    if input_csv is not None:
        with input_csv.open(encoding="utf-8-sig", newline="") as stream:
            places = csv.DictReader(stream)
            required = {"name", "name_vi", "address", "district", "category", "lat", "lng"}
            if missing := required.difference(places.fieldnames or ()):
                raise ValueError(f"CSV thiếu cột: {', '.join(sorted(missing))}")
            return [dict(p, latitude=float(p["lat"]), longitude=float(p["lng"])) for p in places]

    spec = importlib.util.spec_from_file_location("hcmc_data", SERVER / "app/db/hcmc_data.py")
    catalog = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(catalog)
    return catalog.PLACES


def save_photo_file(
    mime: str, data: bytes, directory: Path, stem: str = "photo"
) -> tuple[bool, bytes | None]:
    """Validate width >= 400px, save <stem>.jpg and <=150KB 800px <stem>.webp, and return digest."""
    if not mime.lower().startswith("image/") or not data:
        return False, None
    from PIL import Image

    try:
        with Image.open(io.BytesIO(data)) as source:
            if source.width < 400:
                return False, None
            rgb = source.convert("RGB")
            digest = hashlib.sha256(
                rgb.resize((64, 64), Image.Resampling.BILINEAR).tobytes()
            ).digest()
            resized = rgb.resize(
                (800, max(1, round(800 * rgb.height / rgb.width))), Image.Resampling.LANCZOS
            )
            for quality in (85, 70, 55, 40, 25, 10, 1):
                output = io.BytesIO()
                resized.save(output, format="WEBP", quality=quality)
                if output.tell() <= 150 * 1024:
                    break
            else:
                return False, None
            if source.format != "JPEG":
                original = io.BytesIO()
                rgb.save(original, format="JPEG", quality=95)
                data = original.getvalue()
    except (OSError, ValueError, Image.DecompressionBombError):
        return False, None
    (directory / f"{stem}.jpg").write_bytes(data)
    (directory / f"{stem}.webp").write_bytes(output.getvalue())
    return True, digest


def save_photo(mime: str, data: bytes, directory: Path) -> bool:
    """Save the review JPEG and an 800px WebP only after validating both outputs."""
    ok, _ = save_photo_file(mime, data, directory, stem="photo")
    return ok


def search_place(query, name, goto, aliases=()):
    def rank(result):
        similarity = name_similarity(name, result["name"], aliases=aliases)
        if similarity >= 0.6:
            return similarity >= 0.99, True, result.get("review_count") or -1, similarity
        return False, False, -1, similarity

    url, html = goto(build_search_url(query))
    confirmed = False
    if not urlsplit(url).path.startswith("/maps/place/"):
        results = parse_result_list(html)
        if results:
            ordered = sorted(results, key=rank, reverse=True)
            best = ordered[0]
            url, html = goto(best["url"])
            detail = urlsplit(url).path.startswith("/maps/place/")
            page = parse_place_page(html if detail else "")
            confirmed = (best.get("review_count") or 0) >= 10
            if best.get("review_count") is None and is_stub(page):
                for cand in ordered[1:]:
                    if name_similarity(name, cand["name"], aliases=aliases) < 0.6:
                        continue
                    time.sleep(random.uniform(MIN_SLEEP_SECONDS, MAX_SLEEP_SECONDS))
                    cand_url, cand_html = goto(cand["url"])
                    cand_detail = urlsplit(cand_url).path.startswith("/maps/place/")
                    cand_page = parse_place_page(cand_html if cand_detail else "")
                    if name_similarity(
                        name, cand_page["name"], aliases=aliases
                    ) >= 0.6 and better_detail(cand_page, page):
                        url, html, page = cand_url, cand_html, cand_page
                        confirmed = (cand.get("review_count") or 0) >= 10
                    break
            return url, html, page, confirmed
    detail = urlsplit(url).path.startswith("/maps/place/")
    return url, html, parse_place_page(html if detail else ""), confirmed


def is_stub(page):
    return page["rating"] is not None and (
        (page["review_count"] is not None and page["review_count"] < 10)
        or (not page["photo_url"] and not page["hours_text"])
    )


def better_detail(candidate, current):
    count = candidate["review_count"]
    return (
        (count is not None and (current["review_count"] is None or count > current["review_count"]))
        or (bool(candidate["photo_url"]) and not current["photo_url"])
        or (bool(candidate["hours_text"]) and not current["hours_text"])
    )


def collect_place(place, session, goto, stage, *, photos: int = 1):
    name = place["name_vi"]
    aliases = (place["name"],) if place.get("name") else ()
    city = "Thành phố Hồ Chí Minh"
    query = f"{name}, {place['address']}, {city}"
    url, html, page, confirmed = search_place(query, name, goto, aliases=aliases)
    shot = stage / "shot.png"
    session.screenshot(shot)
    for retry in (f"{name}, {place['district']}, {city}", f"{name}, {city}"):
        if confirmed or not is_stub(page):
            break
        time.sleep(random.uniform(MIN_SLEEP_SECONDS, MAX_SLEEP_SECONDS))
        new_url, new_html, candidate, new_confirmed = search_place(
            retry, name, goto, aliases=aliases
        )
        if name_similarity(name, candidate["name"], aliases=aliases) >= 0.6 and better_detail(
            candidate, page
        ):
            url, html, page, confirmed = new_url, new_html, candidate, new_confirmed
            session.screenshot(shot)

    (stage / "page.html").write_text(html, encoding="utf-8")
    (stage / "url.txt").write_text(url + "\n", encoding="utf-8")

    detail = urlsplit(url).path.startswith("/maps/place/")
    coords = parse_coords_from_url(url) if detail else None
    distance = (
        None if coords is None else haversine_m(place["latitude"], place["longitude"], *coords)
    )
    similarity = name_similarity(place["name_vi"], page["name"], aliases=aliases)
    saved_urls: list[str] = []
    if photos == 1:
        if page["photo_url"]:
            target_url = upscale_photo_url(page["photo_url"])
            mime, data = session.download(target_url)
            ok, _ = save_photo_file(mime, data, stage, stem="photo_1")
            if ok:
                shutil.copyfile(stage / "photo_1.jpg", stage / "photo.jpg")
                shutil.copyfile(stage / "photo_1.webp", stage / "photo.webp")
                saved_urls.append(target_url)
    else:
        gallery_html = ""
        if detail and hasattr(session, "open_photo_gallery"):
            try:
                gallery_html = session.open_photo_gallery(min_photos=photos)
            except TypeError:
                gallery_html = session.open_photo_gallery()
        combined_html = f"{html}\n{gallery_html}" if gallery_html else html
        candidates = (
            parse_gallery_photos(combined_html, limit=photos + 4, primary_url=page["photo_url"])
            if detail
            else []
        )
        seen_raw: set[bytes] = set()
        seen_img: set[bytes] = set()
        for target_url in candidates:
            if len(saved_urls) >= photos:
                break
            mime, data = session.download(target_url)
            if not data:
                continue
            raw_digest = hashlib.sha256(data).digest()
            if raw_digest in seen_raw:
                continue
            stem = f"photo_{len(saved_urls) + 1}"
            ok, img_digest = save_photo_file(mime, data, stage, stem=stem)
            if not ok:
                continue
            if img_digest is not None and img_digest in seen_img:
                (stage / f"{stem}.jpg").unlink(missing_ok=True)
                (stage / f"{stem}.webp").unlink(missing_ok=True)
                continue
            seen_raw.add(raw_digest)
            if img_digest is not None:
                seen_img.add(img_digest)
            if not saved_urls:
                shutil.copyfile(stage / "photo_1.jpg", stage / "photo.jpg")
                shutil.copyfile(stage / "photo_1.webp", stage / "photo.webp")
            saved_urls.append(target_url)

    photo_found = bool(saved_urls)
    category = place.get("category", "")
    return {
        "name": place["name"],
        "name_vi": place["name_vi"],
        "district": place["district"],
        "address": place["address"],
        "category": category,
        "gmaps_name": page["name"],
        "review_count": page["review_count"] if page["review_count"] is not None else "",
        "gmaps_address": page["address"],
        "gmaps_category": page["category"],
        "rating": page["rating"],
        "hours_text": page["hours_text"],
        "closed_status": page["closed_status"],
        "price_text": page["price_text"],
        "price_min_vnd": page["price_min_vnd"],
        "price_max_vnd": page["price_max_vnd"],
        "price_tier": page["price_tier"],
        "photo_url": page["photo_url"],
        "photo_urls": saved_urls,
        "photo_count": len(saved_urls),
        "photos_requested": photos,
        "source_url": url if detail else "",
        "new_lat": coords[0] if coords else "",
        "new_lng": coords[1] if coords else "",
        "distance_m": round(distance, 2) if coords else "",
        "status": classify(similarity, distance, page["closed_status"], category, page["category"]),
        "photo_found": "yes" if photo_found else "no",
        "checked_at": datetime.now(timezone.utc).isoformat(),
    }


def publish_cache(directory, stage, result):
    marker = directory / "result.json"
    (stage / marker.name).write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    directory.mkdir(exist_ok=True)
    # The marker is written last. An interrupted refresh must never mix old and new evidence.
    marker.unlink(missing_ok=True)
    for stale in directory.glob("photo_*.*"):
        if stale.suffix in {".jpg", ".webp"}:
            stale.unlink(missing_ok=True)
    for name in ("page.html", "url.txt", "shot.png", "photo.jpg", "photo.webp"):
        source, target = stage / name, directory / name
        if source.exists():
            source.replace(target)
        else:
            target.unlink(missing_ok=True)
    for source in sorted(stage.glob("photo_*.*")):
        if source.suffix in {".jpg", ".webp"}:
            source.replace(directory / source.name)
    (stage / marker.name).replace(marker)


def write_csv(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(
        "w",
        dir=path.parent,
        prefix=f".{path.name}.",
        suffix=".tmp",
        delete=False,
        newline="",
        encoding="utf-8",
    ) as stream:
        tmp = Path(stream.name)
        try:
            writer = csv.DictWriter(stream, fieldnames=COLUMNS, extrasaction="ignore")
            writer.writeheader()
            writer.writerows(rows.values())
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    os.replace(tmp, path)


def _read_existing_csv(csv_path: Path) -> dict[str, dict]:
    if not csv_path.exists():
        return {}
    with csv_path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        legacy_columns = tuple(col for col in COLUMNS if col != "review_count")
        screened_columns = (*COLUMNS, "ai_tier")
        if tuple(reader.fieldnames or ()) not in (COLUMNS, legacy_columns, screened_columns):
            raise ValueError(f"Sai cột trong {csv_path}")
        return {row["name"]: {"review_count": "", **row} for row in reader}


def reclassify(places=(), *, cache_dir=CACHE, csv_path=CSV_PATH) -> Counter:
    existing = _read_existing_csv(csv_path)
    places_by_name = {place["name"]: place for place in places}
    cached: dict[str, tuple[Path, dict]] = {}
    if cache_dir.is_dir():
        for entry in sorted(cache_dir.iterdir()):
            if not entry.is_dir():
                continue
            marker = entry / "result.json"
            try:
                result = json.loads(marker.read_text(encoding="utf-8"))
            except FileNotFoundError:
                continue
            name = result.get("name", "")
            if not name or (entry.name.startswith("tmp") and slugify(name) != entry.name):
                continue
            if name in cached:
                raise ValueError(f"Hai thư mục cache trùng địa điểm {name!r}")
            cached[name] = (marker, result)

    for name, (marker, result) in cached.items():
        place = places_by_name.get(name, {})
        name_vi = result.get("name_vi") or place.get("name_vi", "")
        aliases = [alias for alias in dict.fromkeys((name, place.get("name", ""))) if alias]
        raw_distance = result.get("distance_m")
        distance = None if raw_distance in ("", None) else float(raw_distance)
        category = result.get("category") or place.get("category", "")
        gmaps_category = result.get("gmaps_category", "")
        similarity = name_similarity(name_vi, result.get("gmaps_name", ""), aliases=aliases)
        new_status = classify(
            similarity,
            distance,
            result.get("closed_status", ""),
            category,
            gmaps_category,
        )
        page_html_path = marker.parent / "page.html"
        price_keys = ("price_text", "price_min_vnd", "price_max_vnd", "price_tier")
        backfilled_price: dict[str, str | int | None] = {}
        if (
            any(k not in result for k in price_keys) or not result.get("price_tier")
        ) and page_html_path.is_file():
            parsed_price = parse_price(page_html_path.read_text(encoding="utf-8", errors="replace"))
            if any(result.get(k) != parsed_price[k] or k not in result for k in price_keys):
                backfilled_price = parsed_price

        if (
            result.get("status") != new_status
            or (category and not result.get("category"))
            or backfilled_price
        ):
            updated = dict(result, status=new_status, **backfilled_price)
            if category and not updated.get("category"):
                updated["category"] = category
            try:
                with NamedTemporaryFile(
                    "w",
                    dir=marker.parent,
                    prefix=".result.",
                    suffix=".tmp",
                    delete=False,
                    encoding="utf-8",
                ) as stream:
                    tmp_marker = Path(stream.name)
                    try:
                        json.dump(updated, stream, ensure_ascii=False, indent=2)
                    except BaseException:
                        tmp_marker.unlink(missing_ok=True)
                        raise
                os.replace(tmp_marker, marker)
            except OSError:
                pass
            result = updated
        cached[name] = (marker, result)

    ordered_names = list(
        dict.fromkeys(
            [
                *(p["name"] for p in places if p["name"] in cached or p["name"] in existing),
                *existing.keys(),
                *cached.keys(),
            ]
        )
    )
    rows: dict[str, dict] = {}
    for name in ordered_names:
        prev = existing.get(name, {})
        if name in cached:
            base = {"review_count": "", **cached[name][1]}
            for col in REVIEW_COLUMNS:
                base[col] = prev.get(col, "")
            rows[name] = base
        else:
            rows[name] = prev

    write_csv(csv_path, rows)
    counts = Counter(row["status"] for row in rows.values())
    for status in STATUS_DISPLAY_ORDER:
        print(f"{status}: {counts[status]}", flush=True)
    for status, count in sorted(counts.items()):
        if status not in STATUS_DISPLAY_ORDER:
            print(f"{status}: {count}", flush=True)
    print(f"Tổng cộng: {len(rows)}", flush=True)
    return counts


def parse_photo_overrides(specs: list[str] | None) -> dict[str, int]:
    overrides: dict[str, int] = {}
    for item in specs or ():
        key, sep, raw = item.partition("=")
        key = key.strip()
        if not sep or not key:
            raise ValueError(f"Định dạng phải là KEY=N: {item!r}")
        try:
            count = int(raw.strip())
        except ValueError as exc:
            raise ValueError(f"Số ảnh không hợp lệ trong {item!r}") from exc
        if not 1 <= count <= 8:
            raise ValueError(f"Số ảnh phải từ 1 đến 8 trong {item!r}")
        overrides[key] = count
    return overrides


def resolve_photo_target(
    place: dict,
    default_photos: int,
    *,
    photos_by_category: dict[str, int] | None = None,
    photos_by_group: dict[str, int] | None = None,
) -> int:
    group = (place.get("group") or "").strip()
    if photos_by_group and group in photos_by_group:
        return photos_by_group[group]
    category = (place.get("category") or "").strip()
    if photos_by_category and category in photos_by_category:
        return photos_by_category[category]
    return default_photos


def crawl(
    places,
    *,
    cache_dir,
    csv_path,
    limit=MAX_PLACES,
    only=None,
    refresh=None,
    dry_run=False,
    photos: int = 1,
    photos_by_category: dict[str, int] | None = None,
    photos_by_group: dict[str, int] | None = None,
    profile_dir: Path | None = None,
    headed: bool = False,
    browser_factory=None,
):
    if not 1 <= photos <= 8:
        raise ValueError("--photos phải từ 1 đến 8")
    for mapping in (photos_by_category or {}, photos_by_group or {}):
        for key, count in mapping.items():
            if not 1 <= count <= 8:
                raise ValueError(f"Số ảnh cho {key!r} phải từ 1 đến 8")
    rows = _read_existing_csv(csv_path)

    pages_opened = 0
    visited = 0
    session = None

    def goto(url):
        nonlocal pages_opened
        pages_opened += 1
        final, raw, status = session.goto(url)
        if is_blocked(final, raw, status):
            raise Blocked
        if status and status >= 400:
            raise RuntimeError(f"HTTP {status} khi mở {final}")
        if not urlsplit(final).path.startswith("/maps/"):
            raise RuntimeError(f"Chưa đến trang Google Maps sau chuyển hướng: {final}")
        return final, strip_html(raw)

    try:
        with ExitStack() as stack:
            for place in places:
                slug = slugify(place["name"])
                if (only and slug != only) or (refresh and slug != refresh):
                    continue
                if not slug:
                    raise ValueError(f"Tên không tạo được slug: {place['name']!r}")
                target_photos = resolve_photo_target(
                    place,
                    photos,
                    photos_by_category=photos_by_category,
                    photos_by_group=photos_by_group,
                )
                if dry_run:
                    if visited >= min(limit, MAX_PLACES):
                        break
                    visited += 1
                directory = cache_dir / slug
                marker = directory / "result.json"
                if marker.exists():
                    result = json.loads(marker.read_text(encoding="utf-8"))
                    if result["name"] != place["name"]:
                        raise ValueError(f"Hai địa điểm dùng chung slug {slug}")
                    cached_photos = int(result.get("photos_requested") or 1)
                    if dry_run or (slug != refresh and cached_photos >= target_photos):
                        # Preserve human decisions only for the exact observation reviewed.
                        if rows.get(place["name"], {}).get("checked_at") != result["checked_at"]:
                            rows[place["name"]] = result
                        continue
                if dry_run:
                    continue
                if visited >= min(limit, MAX_PLACES):
                    break
                if session is None:
                    if browser_factory is None:
                        session = stack.enter_context(
                            open_browser(profile_dir=profile_dir, headed=headed)
                        )
                    else:
                        session = stack.enter_context(browser_factory())
                else:
                    time.sleep(random.uniform(MIN_SLEEP_SECONDS, MAX_SLEEP_SECONDS))
                visited += 1
                cache_dir.mkdir(parents=True, exist_ok=True)
                with TemporaryDirectory(dir=cache_dir) as temporary:
                    stage = Path(temporary)
                    result = collect_place(place, session, goto, stage, photos=target_photos)
                    publish_cache(directory, stage, result)
                rows[place["name"]] = result
                write_csv(csv_path, rows)
    except Blocked:
        write_csv(csv_path, rows)
        print(f"BỊ CHẶN – dừng tại {slug}, chạy lại sau ≥ 1 giờ", flush=True)
        return BLOCKED_EXIT_CODE
    finally:
        print(f"Tổng số trang đã mở: {pages_opened}", flush=True)
    write_csv(csv_path, rows)
    return 0


def _non_empty_path(raw: str) -> Path:
    cleaned = raw.strip()
    if not cleaned:
        raise argparse.ArgumentTypeError("đường dẫn không được rỗng")
    return Path(cleaned)


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=MAX_PLACES, help="Số địa điểm mới, tối đa 400")
    parser.add_argument(
        "--photos",
        type=int,
        default=1,
        metavar="N",
        help="Số ảnh tối đa mỗi địa điểm (1..8, mặc định 1)",
    )
    parser.add_argument(
        "--photos-by-category",
        nargs="+",
        metavar="CATEGORY=N",
        help="Ghi đè số ảnh theo danh mục (vd entertainment=6 shopping=6)",
    )
    parser.add_argument(
        "--photos-by-group",
        nargs="+",
        metavar="GROUP=N",
        help="Ghi đè số ảnh theo nhóm (vd karaoke=6 game_center=6)",
    )
    parser.add_argument("--only", metavar="SLUG")
    parser.add_argument("--refresh", metavar="SLUG")
    parser.add_argument("--dry-run", action="store_true", help="Chỉ đọc cache và xuất CSV")
    parser.add_argument(
        "--reclassify",
        action="store_true",
        help="Chấm lại tất cả result.json trong cache mà không mở trình duyệt",
    )
    parser.add_argument("--input", type=Path, metavar="CSV")
    parser.add_argument("--cache-dir", type=Path, default=CACHE, metavar="DIR")
    parser.add_argument(
        "--output",
        type=Path,
        default=CSV_PATH,
        metavar="CSV",
        help="File CSV lưu kết quả kiểm chứng",
    )
    parser.add_argument(
        "--profile-dir",
        type=_non_empty_path,
        default=None,
        metavar="DIR",
        help="Thư mục hồ sơ Chromium persistent context (đã đăng nhập Google)",
    )
    parser.add_argument(
        "--headed",
        action="store_true",
        help="Mở Chromium có cửa sổ giao diện (mặc định chạy ẩn headless)",
    )
    args = parser.parse_args(argv)
    if args.limit < 0:
        parser.error("--limit phải không âm")
    if not 1 <= args.photos <= 8:
        parser.error("--photos phải từ 1 đến 8")
    try:
        args.photos_by_category_map = parse_photo_overrides(args.photos_by_category)
        args.photos_by_group_map = parse_photo_overrides(args.photos_by_group)
    except ValueError as exc:
        parser.error(str(exc))
    if args.only and args.refresh and args.only != args.refresh:
        parser.error("--only và --refresh phải cùng slug")
    return args


def main(argv=None):
    args = parse_args(argv)
    places = read_places(args.input)
    if args.reclassify:
        reclassify(places, cache_dir=args.cache_dir, csv_path=args.output)
        return 0
    return crawl(
        places,
        cache_dir=args.cache_dir,
        csv_path=args.output,
        limit=args.limit,
        only=args.only,
        refresh=args.refresh,
        dry_run=args.dry_run,
        photos=args.photos,
        photos_by_category=args.photos_by_category_map,
        photos_by_group=args.photos_by_group_map,
        profile_dir=args.profile_dir,
        headed=args.headed,
    )


if __name__ == "__main__":
    raise SystemExit(main())

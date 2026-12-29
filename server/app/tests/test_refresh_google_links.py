"""T-259 tests for server/scripts/photos/refresh_google_links.py (A1–A6) using fake HTML & HTTP."""

from __future__ import annotations

import json
import sys
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from typing import Any
from unittest.mock import patch

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[3]
PHOTOS_DIR = ROOT / "server/scripts/photos"
CRAWL_DIR = ROOT / "server/scripts/place_crawl"
for _p in (str(PHOTOS_DIR), str(CRAWL_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import refresh_google_links as rgl  # noqa: E402
from crawl_gmaps import Blocked  # noqa: E402

JPEG_BYTES = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


def _make_gmaps_html(
    title: str,
    *,
    category: str = "Quán cà phê",
    photos: list[str] | None = None,
    extra_body: str = "",
) -> str:
    imgs = "\n".join(f'<img src="{u}">' for u in (photos or []))
    cat_btn = f'<button jsaction="pane.rating.category">{category}</button>' if category else ""
    return f"""
    <html><body>
      <div role="main">
        <h1>{title}</h1>
        {cat_btn}
        <div class="photos">{imgs}</div>
        {extra_body}
      </div>
    </body></html>
    """


def _write_hero_js(path: Path, entries: list[dict[str, Any]]) -> None:
    content = (
        "// Approved hero photos in review-hero-photos/INDEX.md order. "
        "Each record doubles as a drawer seed.\n"
        f"export const heroPhotoPool = {json.dumps(entries, ensure_ascii=False, indent=2)};\n"
    )
    path.write_text(content, encoding="utf-8")


class FakeSession:
    def __init__(self, responses: dict[str, Any]) -> None:
        self.responses = responses
        self.visited_urls: list[str] = []

    def goto(self, url: str) -> tuple[str, str, int]:
        self.visited_urls.append(url)
        item = self.responses[url]
        if item is Blocked or (isinstance(item, type) and issubclass(item, BaseException)):
            raise item()
        if isinstance(item, BaseException):
            raise item
        return item


@pytest.fixture
def sandbox_env(tmp_path: Path) -> dict[str, Path]:
    public_dir = tmp_path / "public"
    (public_dir / "images/places").mkdir(parents=True)
    (public_dir / "images/places/landmark-1.jpg").write_bytes(JPEG_BYTES)
    (public_dir / "images/places/landmark-2.jpg").write_bytes(JPEG_BYTES)

    catalog_path = tmp_path / "places_catalog.json"
    hero_path = tmp_path / "heroPhotoPool.js"
    state_path = tmp_path / "google_links_state.json"
    json_out = tmp_path / "summary.json"
    state_path.write_text('{"version": 1, "links": {}}\n', encoding="utf-8")
    return {
        "tmp": tmp_path,
        "public": public_dir,
        "catalog": catalog_path,
        "hero": hero_path,
        "state": state_path,
        "json_out": json_out,
    }


def test_a1_priority_ordering_and_link_age_fallback_to_verified_at(
    sandbox_env: dict[str, Path],
) -> None:
    today = date(2026, 12, 29)
    u_dead_all = "https://lh3.googleusercontent.com/gps-cs-s/DEAD_ALL=w800-h600-k-no"
    u_dead_part = "https://lh3.googleusercontent.com/gps-cs-s/DEAD_PART=w800-h600-k-no"
    u_live_part = "https://lh3.googleusercontent.com/gps-cs-s/LIVE_PART=w800-h600-k-no"
    u_old_verified = "https://lh3.googleusercontent.com/gps-cs-s/OLD_VERIFIED=w800-h600-k-no"
    u_old_state = "https://lh3.googleusercontent.com/gps-cs-s/OLD_STATE=w800-h600-k-no"
    u_fresh_state = "https://lh3.googleusercontent.com/gps-cs-s/FRESH_STATE=w800-h600-k-no"

    catalog = [
        {
            "name": "Fresh Google Cafe",
            "name_vi": "Fresh Google Cafe",
            "district": "Quận 1",
            "category": "cafe",
            "latitude": 10.77,
            "longitude": 106.69,
            "source_url": "https://www.google.com/maps/place/Fresh/@10.77,106.69,17z/!3d10.77!4d106.69",
            "photo_urls": [u_fresh_state],
            "verified_at": "2026-11-01",
        },
        {
            "name": "Aging 15d State",
            "name_vi": "Aging 15d State",
            "district": "Quận 1",
            "category": "cafe",
            "latitude": 10.77,
            "longitude": 106.69,
            "source_url": "https://www.google.com/maps/place/Age15/@10.77,106.69,17z/!3d10.77!4d106.69",
            "photo_urls": [u_old_state],
            "verified_at": "2026-12-25",
        },
        {
            "name": "Aging 30d VerifiedFallback",
            "name_vi": "Aging 30d VerifiedFallback",
            "district": "Quận 3",
            "category": "food",
            "latitude": 10.78,
            "longitude": 106.68,
            "source_url": "https://www.google.com/maps/place/Age30/@10.78,106.68,17z/!3d10.78!4d106.68",
            "photo_urls": [u_old_verified],
            "verified_at": "2026-11-29",
        },
        {
            "name": "Broken Partial",
            "name_vi": "Broken Partial",
            "district": "Quận 5",
            "category": "food",
            "latitude": 10.75,
            "longitude": 106.66,
            "source_url": "https://www.google.com/maps/place/Partial/@10.75,106.66,17z/!3d10.75!4d106.66",
            "photo_urls": [u_dead_part, u_live_part],
            "verified_at": "2026-12-10",
        },
        {
            "name": "No Photo Place",
            "name_vi": "No Photo Place",
            "district": "Quận 10",
            "category": "cafe",
            "latitude": 10.76,
            "longitude": 106.67,
            "source_url": "https://www.google.com/maps/place/Empty/@10.76,106.67,17z/!3d10.76!4d106.67",
            "photo_urls": [],
            "verified_at": "2026-12-28",
        },
        {
            "name": "Broken All Place",
            "name_vi": "Broken All Place",
            "district": "Quận 1",
            "category": "food",
            "latitude": 10.77,
            "longitude": 106.70,
            "source_url": "https://www.google.com/maps/place/DeadAll/@10.77,106.70,17z/!3d10.77!4d106.70",
            "photo_urls": [u_dead_all],
            "verified_at": "2026-12-28",
        },
        {
            "name": "Commons Only Landmark",
            "name_vi": "Commons Only Landmark",
            "district": "Quận 1",
            "category": "culture",
            "latitude": 10.77,
            "longitude": 106.70,
            "source_url": "https://www.google.com/maps/place/Commons/@10.77,106.70,17z/!3d10.77!4d106.70",
            "photo_urls": ["/images/places/landmark-1.jpg"],
            "verified_at": "2026-10-01",
        },
    ]

    link_state = {
        rgl.url_state_key(u_fresh_state): "2026-12-25",  # 4 days old -> skip
        rgl.url_state_key(u_old_state): "2026-12-14",  # 15 days old -> eligible
    }
    confirmed_dead = {u_dead_all, u_dead_part}

    selected = rgl.select_places_to_refresh(
        catalog,
        confirmed_dead,
        link_state,
        today=today,
        max_places=10,
        min_age_days=14,
    )
    selected_names = [catalog[i]["name_vi"] for i in selected]
    assert selected_names == [
        "Broken All Place",
        "No Photo Place",
        "Broken Partial",
        "Aging 30d VerifiedFallback",
        "Aging 15d State",
    ]

    limited = rgl.select_places_to_refresh(
        catalog,
        confirmed_dead,
        link_state,
        today=today,
        max_places=3,
        min_age_days=14,
    )
    assert [catalog[i]["name_vi"] for i in limited] == [
        "Broken All Place",
        "No Photo Place",
        "Broken Partial",
    ]


def test_a2_sequential_sleep_and_immediate_stop_on_google_block_keeps_partial_progress(
    sandbox_env: dict[str, Path],
) -> None:
    p1_src = "https://www.google.com/maps/place/Cafe1/@10.77,106.69,17z/!3d10.77!4d106.69"
    p2_src = "https://www.google.com/maps/place/Cafe2/@10.78,106.68,17z/!3d10.78!4d106.68"
    p3_src = "https://www.google.com/maps/place/Cafe3/@10.79,106.67,17z/!3d10.79!4d106.67"
    new_u1 = "https://lh3.googleusercontent.com/gps-cs-s/NEW_CAFE_1=w800-h600-k-no"

    catalog = [
        {
            "name": "Cà Phê Một",
            "name_vi": "Cà Phê Một",
            "district": "Quận 1",
            "category": "cafe",
            "latitude": 10.77,
            "longitude": 106.69,
            "source_url": p1_src,
            "photo_urls": [],
            "verified_at": "2026-12-01",
        },
        {
            "name": "Cà Phê Hai",
            "name_vi": "Cà Phê Hai",
            "district": "Quận 3",
            "category": "cafe",
            "latitude": 10.78,
            "longitude": 106.68,
            "source_url": p2_src,
            "photo_urls": [],
            "verified_at": "2026-12-01",
        },
        {
            "name": "Cà Phê Ba",
            "name_vi": "Cà Phê Ba",
            "district": "Quận 5",
            "category": "cafe",
            "latitude": 10.79,
            "longitude": 106.67,
            "source_url": p3_src,
            "photo_urls": [],
            "verified_at": "2026-12-01",
        },
        {
            "name": "Landmark Hero",
            "name_vi": "Landmark Hero",
            "district": "Quận 1",
            "category": "culture",
            "latitude": 10.77,
            "longitude": 106.70,
            "source_url": "https://www.google.com/maps/place/LM/@10.77,106.70,17z/!3d10.77!4d106.70",
            "photo_urls": ["/images/places/landmark-1.jpg"],
            "verified_at": "2026-12-01",
        },
    ]
    sandbox_env["catalog"].write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    _write_hero_js(
        sandbox_env["hero"],
        [
            {
                "no": 1,
                "group": "checkin",
                "name_vi": "Landmark Hero",
                "name_en": "Landmark Hero",
                "district": "Quận 1",
                "photo_url": "/images/places/landmark-1.jpg",
            }
        ],
    )

    session = FakeSession(
        {
            p1_src: (
                p1_src,
                _make_gmaps_html(
                    "Cà Phê Một",
                    photos=["https://lh3.googleusercontent.com/gps-cs-s/NEW_CAFE_1=w408-h306-k-no"],
                ),
                200,
            ),
            p2_src: (
                "https://www.google.com/sorry/index?continue=maps",
                "<html><body>Unusual traffic from your computer network</body></html>",
                429,
            ),
            p3_src: (p3_src, _make_gmaps_html("Cà Phê Ba"), 200),
        }
    )

    @contextmanager
    def fake_browser():
        yield session

    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if "NEW_CAFE_1" in str(request.url):
            return httpx.Response(200, headers={"content-type": "image/jpeg"}, content=JPEG_BYTES)
        return httpx.Response(200)

    summary = rgl.refresh_catalog_links(
        catalog_path=sandbox_env["catalog"],
        public_dir=sandbox_env["public"],
        hero_pool_path=sandbox_env["hero"],
        state_path=sandbox_env["state"],
        json_out_path=sandbox_env["json_out"],
        max_places=10,
        today=date(2026, 12, 29),
        dead_confirm_delay_sec=0.0,
        transport=httpx.MockTransport(handler),
        browser_factory=fake_browser,
        sleep_fn=sleeps.append,
    )

    assert summary["blocked"] is True
    assert summary["visited_places"] == 2
    assert summary["replaced_places"] == 1
    assert summary["rescued_places"] == 1
    # Place 3 must NEVER be visited after place 2 hit /sorry/ 429
    assert session.visited_urls == [p1_src, p2_src]
    assert len(sleeps) == 1 and 4.0 <= sleeps[0] <= 8.0

    saved_cat = json.loads(sandbox_env["catalog"].read_text(encoding="utf-8"))
    assert saved_cat[0]["photo_urls"] == [new_u1]
    assert saved_cat[1]["photo_urls"] == []
    assert saved_cat[2]["photo_urls"] == []

    saved_state = json.loads(sandbox_env["state"].read_text(encoding="utf-8"))
    assert saved_state["links"][rgl.url_state_key(new_u1)] == "2026-12-29"


def test_a3_matching_streetview_menu_rejection_and_candidate_image_validation(
    sandbox_env: dict[str, Path],
) -> None:
    src_coords_match = (
        "https://www.google.com/maps/place/Renamed/@10.7710,106.6939,17z/!3d10.77102!4d106.69392"
    )
    src_mismatch = (
        "https://www.google.com/maps/place/Wrong/@10.8000,106.7500,17z/!3d10.8000!4d106.7500"
    )
    src_sv_menu_only = (
        "https://www.google.com/maps/place/SvMenu/@10.7600,106.6800,17z/!3d10.7600!4d106.6800"
    )
    old_surviving = "https://lh3.googleusercontent.com/gps-cs-s/KEEP_ME=w800-h600-k-no"

    catalog = [
        {
            "name": "Quán Ăn Hẻm Nhỏ",
            "name_vi": "Quán Ăn Hẻm Nhỏ",
            "district": "Quận 1",
            "category": "food",
            "latitude": 10.7710,
            "longitude": 106.6939,
            "source_url": src_coords_match,
            "photo_urls": [],
            "verified_at": "2026-12-01",
        },
        {
            "name": "Cà Phê Cũ Còn Sống",
            "name_vi": "Cà Phê Cũ Còn Sống",
            "district": "Quận 3",
            "category": "cafe",
            "latitude": 10.7700,
            "longitude": 106.6800,
            "source_url": src_mismatch,
            "photo_urls": [old_surviving],
            "verified_at": "2026-11-28",
        },
        {
            "name": "Quán Chỉ Có StreetView Và Thực Đơn",
            "name_vi": "Quán Chỉ Có StreetView Và Thực Đơn",
            "district": "Quận 5",
            "category": "food",
            "latitude": 10.7600,
            "longitude": 106.6800,
            "source_url": src_sv_menu_only,
            "photo_urls": [],
            "verified_at": "2026-12-01",
        },
        {
            "name": "Landmark Hero",
            "name_vi": "Landmark Hero",
            "district": "Quận 1",
            "category": "culture",
            "latitude": 10.77,
            "longitude": 106.70,
            "source_url": "https://www.google.com/maps/place/LM/@10.77,106.70,17z/!3d10.77!4d106.70",
            "photo_urls": ["/images/places/landmark-1.jpg"],
            "verified_at": "2026-12-01",
        },
    ]
    sandbox_env["catalog"].write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    _write_hero_js(
        sandbox_env["hero"],
        [
            {
                "no": 1,
                "group": "checkin",
                "name_vi": "Landmark Hero",
                "name_en": "Landmark Hero",
                "district": "Quận 1",
                "photo_url": "/images/places/landmark-1.jpg",
            }
        ],
    )

    sv_menu_html = """
    <html><body><div role="main">
      <h1>Quán Chỉ Có StreetView Và Thực Đơn</h1>
      <button aria-label="Thực đơn">
        <img src="https://lh3.googleusercontent.com/gps-cs-s/MENU_IMG=w600-h400-k-no">
      </button>
      <button aria-label="Chế độ xem đường phố">
        <img src="https://lh3.googleusercontent.com/gps-cs-s/SV_LABEL_IMG=w600-h400-k-no">
      </button>
      <img src="https://lh3.googleusercontent.com/gps-proxy/SV_PROXY_IMG=w600-h400-k-no">
      <img src="https://streetviewpixels-pa.googleapis.com/v1/thumbnail?panoid=1">
    </div></body></html>
    """

    coords_match_html = _make_gmaps_html(
        "Alley Kitchen Saigon",  # different name, <5m away & same category
        category="Nhà hàng",
        photos=[
            "https://lh3.googleusercontent.com/gps-cs-s/HTML_NOT_IMAGE=w500-h400-k-no",
            "https://lh3.googleusercontent.com/gps-cs-s/DEAD_CAND=w500-h400-k-no",
            "https://lh3.googleusercontent.com/gps-cs-s/GOOD_FOOD=w500-h400-k-no",
        ],
    )

    session = FakeSession(
        {
            src_coords_match: (src_coords_match, coords_match_html, 200),
            src_mismatch: (
                src_mismatch,
                _make_gmaps_html(
                    "Tiệm Sửa Xe Hoàn Toàn Khác",
                    category="Cửa hàng sửa xe",
                    photos=[
                        "https://lh3.googleusercontent.com/gps-cs-s/WRONG_PLACE=w600-h400-k-no"
                    ],
                ),
                200,
            ),
            src_sv_menu_only: (src_sv_menu_only, sv_menu_html, 200),
        }
    )

    @contextmanager
    def fake_browser():
        import asyncio

        # Simulate sync_playwright() holding a running asyncio event loop on the thread
        loop = asyncio.new_event_loop()
        asyncio._set_running_loop(loop)
        try:
            yield session
        finally:
            asyncio._set_running_loop(None)
            loop.close()

    def handler(request: httpx.Request) -> httpx.Response:
        u = str(request.url)
        if "KEEP_ME" in u:
            return httpx.Response(200, headers={"content-type": "image/jpeg"}, content=JPEG_BYTES)
        if "HTML_NOT_IMAGE" in u:
            return httpx.Response(
                200, headers={"content-type": "text/html"}, content=b"<html>not an image</html>"
            )
        if "DEAD_CAND" in u:
            return httpx.Response(404)
        if "GOOD_FOOD" in u:
            return httpx.Response(200, headers={"content-type": "image/jpeg"}, content=JPEG_BYTES)
        return httpx.Response(404)

    summary = rgl.refresh_catalog_links(
        catalog_path=sandbox_env["catalog"],
        public_dir=sandbox_env["public"],
        hero_pool_path=sandbox_env["hero"],
        state_path=sandbox_env["state"],
        max_places=10,
        today=date(2026, 12, 29),
        dead_confirm_delay_sec=0.0,
        transport=httpx.MockTransport(handler),
        browser_factory=fake_browser,
        sleep_fn=lambda _: None,
    )

    assert summary["replaced_places"] == 1
    assert summary["mismatched_places"] == 1
    assert summary["no_valid_photo_places"] == 1
    assert summary["mismatches"][0]["name_vi"] == "Cà Phê Cũ Còn Sống"
    reason = summary["mismatches"][0]["reason"]
    assert "mismatch" in reason or "far" in reason

    saved_cat = json.loads(sandbox_env["catalog"].read_text(encoding="utf-8"))
    # Matched by close coords + accepted only HTTP-200 image/jpeg candidate
    assert saved_cat[0]["photo_urls"] == [
        "https://lh3.googleusercontent.com/gps-cs-s/GOOD_FOOD=w800-h600-k-no"
    ]
    # Mismatched place kept its existing link untouched
    assert saved_cat[1]["photo_urls"] == [old_surviving]
    # StreetView + Menu only place rejected all candidates
    assert saved_cat[2]["photo_urls"] == []
    # Verify NO Google image files were saved to disk anywhere in tmp_path
    saved_files = [p.name for p in sandbox_env["tmp"].rglob("*") if p.is_file()]
    assert sorted(saved_files) == [
        "google_links_state.json",
        "heroPhotoPool.js",
        "landmark-1.jpg",
        "landmark-2.jpg",
        "places_catalog.json",
    ]


def test_a4_self_hosted_first_max_4_cap_and_two_attempt_dead_confirmation(
    sandbox_env: dict[str, Path],
) -> None:
    u_404_twice = "https://lh3.googleusercontent.com/gps-cs-s/DEAD_404_TWICE=w800-h600-k-no"
    u_404_then_200 = "https://lh3.googleusercontent.com/gps-cs-s/FLAKY_404_200=w800-h600-k-no"
    u_503 = "https://lh3.googleusercontent.com/gps-cs-s/ERR_503=w800-h600-k-no"
    u_429 = "https://lh3.googleusercontent.com/gps-cs-s/ERR_429=w800-h600-k-no"
    u_timeout = "https://lh3.googleusercontent.com/gps-cs-s/ERR_TIMEOUT=w800-h600-k-no"
    u_old_live = "https://lh3.googleusercontent.com/gps-cs-s/OLD_LIVE=w800-h600-k-no"

    src_mixed = "https://www.google.com/maps/place/Mixed/@10.77,106.70,17z/!3d10.77!4d106.70"
    src_transient = "https://www.google.com/maps/place/Trans/@10.78,106.69,17z/!3d10.78!4d106.69"

    catalog = [
        {
            "name": "Bảo Tàng Có Ảnh Tự Lưu",
            "name_vi": "Bảo Tàng Có Ảnh Tự Lưu",
            "district": "Quận 1",
            "category": "culture",
            "latitude": 10.77,
            "longitude": 106.70,
            "source_url": src_mixed,
            "photo_urls": [
                "/images/places/landmark-1.jpg",
                u_404_twice,
                u_old_live,
            ],
            "verified_at": "2026-11-25",
        },
        {
            "name": "Quán Mạng Chập Chờn",
            "name_vi": "Quán Mạng Chập Chờn",
            "district": "Quận 3",
            "category": "cafe",
            "latitude": 10.78,
            "longitude": 106.69,
            "source_url": src_transient,
            "photo_urls": [u_404_then_200, u_503, u_429, u_timeout],
            "verified_at": "2026-12-25",  # < 14 days old, so NOT crawled unless considered broken!
        },
    ]
    sandbox_env["catalog"].write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    _write_hero_js(
        sandbox_env["hero"],
        [
            {
                "no": 1,
                "group": "checkin",
                "name_vi": "Bảo Tàng Có Ảnh Tự Lưu",
                "name_en": "Museum",
                "district": "Quận 1",
                "photo_url": "/images/places/landmark-1.jpg",
            }
        ],
    )

    flaky_calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal flaky_calls
        u = str(request.url)
        if "DEAD_404_TWICE" in u:
            return httpx.Response(404)
        if "FLAKY_404_200" in u:
            flaky_calls += 1
            return httpx.Response(404 if flaky_calls == 1 else 200)
        if "ERR_503" in u:
            return httpx.Response(503)
        if "ERR_429" in u:
            return httpx.Response(429)
        if "ERR_TIMEOUT" in u:
            raise httpx.ReadTimeout("simulated timeout")
        if any(tag in u for tag in ("OLD_LIVE", "NEW_1", "NEW_2", "NEW_3")):
            return httpx.Response(200, headers={"content-type": "image/jpeg"}, content=JPEG_BYTES)
        return httpx.Response(200, headers={"content-type": "image/jpeg"}, content=JPEG_BYTES)

    session = FakeSession(
        {
            src_mixed: (
                src_mixed,
                _make_gmaps_html(
                    "Bảo Tàng Có Ảnh Tự Lưu",
                    category="Bảo tàng",
                    photos=[
                        "https://lh3.googleusercontent.com/gps-cs-s/NEW_1=w500-h400-k-no",
                        "https://lh3.googleusercontent.com/gps-cs-s/NEW_2=w500-h400-k-no",
                        "https://lh3.googleusercontent.com/gps-cs-s/NEW_3=w500-h400-k-no",
                    ],
                ),
                200,
            ),
        }
    )

    @contextmanager
    def fake_browser():
        yield session

    summary = rgl.refresh_catalog_links(
        catalog_path=sandbox_env["catalog"],
        public_dir=sandbox_env["public"],
        hero_pool_path=sandbox_env["hero"],
        state_path=sandbox_env["state"],
        max_places=10,
        today=date(2026, 12, 29),
        dead_confirm_delay_sec=0.0,
        transport=httpx.MockTransport(handler),
        browser_factory=fake_browser,
        sleep_fn=lambda _: None,
    )

    assert flaky_calls == 2
    assert summary["dead_urls"] == 1
    assert summary["dropped_links"] == 1
    # Place 2 had only flaky 404->200, 503, 429, timeout (not dead) and <14d -> never visited
    assert session.visited_urls == [src_mixed]

    saved_cat = json.loads(sandbox_env["catalog"].read_text(encoding="utf-8"))
    # Place 1: self-hosted /images/places/ stays first, then new links, capped at 4 total
    assert saved_cat[0]["photo_urls"] == [
        "/images/places/landmark-1.jpg",
        "https://lh3.googleusercontent.com/gps-cs-s/NEW_1=w800-h600-k-no",
        "https://lh3.googleusercontent.com/gps-cs-s/NEW_2=w800-h600-k-no",
        "https://lh3.googleusercontent.com/gps-cs-s/NEW_3=w800-h600-k-no",
    ]
    # Place 2: none of 404-once / 503 / 429 / timeout were dropped!
    assert saved_cat[1]["photo_urls"] == [u_404_then_200, u_503, u_429, u_timeout]
    # Unvisited place with >4 surviving Commons+Google photos and 0 dead links stays untouched
    untouched, dropped = rgl.merge_place_photos(
        [
            "/images/places/landmark-1.jpg",
            "/images/places/landmark-2.jpg",
            "https://lh3.googleusercontent.com/gps-cs-s/A1=w800",
            "https://lh3.googleusercontent.com/gps-cs-s/A2=w800",
            "https://lh3.googleusercontent.com/gps-cs-s/A3=w800",
        ],
        [],
        set(),
    )
    assert len(untouched) == 5 and dropped == 0


def test_a5_and_a6_hero_pool_update_fallback_dry_run_and_atomic_write(
    sandbox_env: dict[str, Path],
) -> None:
    u_hero1_old = "https://lh3.googleusercontent.com/gps-cs-s/HERO1_OLD=w800-h600-k-no"
    u_hero2_dead = "https://lh3.googleusercontent.com/gps-cs-s/HERO2_DEAD=w800-h600-k-no"
    src_hero1 = "https://www.google.com/maps/place/Hero1/@10.77,106.70,17z/!3d10.77!4d106.70"
    src_hero2 = "https://www.google.com/maps/place/Hero2/@10.76,106.66,17z/!3d10.76!4d106.66"

    catalog = [
        {
            "name": "Hero Food One",
            "name_vi": "Hero Food One",
            "district": "Quận 1",
            "category": "food",
            "latitude": 10.77,
            "longitude": 106.70,
            "source_url": src_hero1,
            "photo_urls": [u_hero1_old],
            "verified_at": "2026-11-27",
        },
        {
            "name": "Hero Food Two Dead",
            "name_vi": "Hero Food Two Dead",
            "district": "Quận 10",
            "category": "food",
            "latitude": 10.76,
            "longitude": 106.66,
            "source_url": src_hero2,
            "photo_urls": [u_hero2_dead],
            "verified_at": "2026-11-27",
        },
        {
            "name": "Hero Landmark",
            "name_vi": "Hero Landmark",
            "district": "Quận 1",
            "category": "culture",
            "latitude": 10.776,
            "longitude": 106.703,
            "source_url": "https://www.google.com/maps/place/LM/@10.776,106.703,17z/!3d10.776!4d106.703",
            "photo_urls": ["/images/places/landmark-1.jpg"],
            "verified_at": "2026-11-27",
        },
    ]
    sandbox_env["catalog"].write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    _write_hero_js(
        sandbox_env["hero"],
        [
            {
                "no": 1,
                "group": "food",
                "name_vi": "Hero Food One",
                "name_en": "Hero Food One",
                "district": "Quận 1",
                "photo_url": u_hero1_old,
            },
            {
                "no": 2,
                "group": "food",
                "name_vi": "Hero Food Two Dead",
                "name_en": "Hero Food Two Dead",
                "district": "Quận 10",
                "photo_url": u_hero2_dead,
            },
            {
                "no": 3,
                "group": "checkin",
                "name_vi": "Hero Landmark",
                "name_en": "Hero Landmark",
                "district": "Quận 1",
                "photo_url": "/images/places/landmark-1.jpg",
            },
        ],
    )

    orig_cat_bytes = sandbox_env["catalog"].read_bytes()
    orig_hero_bytes = sandbox_env["hero"].read_bytes()
    orig_state_bytes = sandbox_env["state"].read_bytes()

    def make_session() -> FakeSession:
        return FakeSession(
            {
                src_hero1: (
                    src_hero1,
                    _make_gmaps_html(
                        "Hero Food One",
                        category="Nhà hàng",
                        photos=[
                            "https://lh3.googleusercontent.com/gps-cs-s/HERO1_FRESH=w600-h450-k-no"
                        ],
                    ),
                    200,
                ),
                src_hero2: (
                    src_hero2,
                    _make_gmaps_html("Hero Food Two Dead", category="Nhà hàng", photos=[]),
                    200,
                ),
            }
        )

    def handler(request: httpx.Request) -> httpx.Response:
        u = str(request.url)
        if "HERO2_DEAD" in u:
            return httpx.Response(410)
        return httpx.Response(200, headers={"content-type": "image/jpeg"}, content=JPEG_BYTES)

    @contextmanager
    def fake_browser_dry():
        yield make_session()

    # 1. --dry-run leaves all repo files untouched while writing --json-out
    dry_summary = rgl.refresh_catalog_links(
        catalog_path=sandbox_env["catalog"],
        public_dir=sandbox_env["public"],
        hero_pool_path=sandbox_env["hero"],
        state_path=sandbox_env["state"],
        json_out_path=sandbox_env["json_out"],
        max_places=10,
        today=date(2026, 12, 29),
        dry_run=True,
        dead_confirm_delay_sec=0.0,
        transport=httpx.MockTransport(handler),
        browser_factory=fake_browser_dry,
        sleep_fn=lambda _: None,
    )
    assert dry_summary["dry_run"] is True
    assert dry_summary["hero_updated"] == 1
    assert "hero_fallbacks" not in dry_summary
    assert sandbox_env["catalog"].read_bytes() == orig_cat_bytes
    assert sandbox_env["hero"].read_bytes() == orig_hero_bytes
    assert sandbox_env["state"].read_bytes() == orig_state_bytes
    assert json.loads(sandbox_env["json_out"].read_text(encoding="utf-8"))["hero_updated"] == 1

    # 2. Atomic write failure leaves original file intact and removes .tmp file
    target_file = sandbox_env["catalog"]
    with patch("refresh_google_links.os.replace", side_effect=OSError("simulated crash")):
        with pytest.raises(OSError, match="simulated crash"):
            rgl.atomic_write_text(target_file, "corrupted partial content")
    assert target_file.read_bytes() == orig_cat_bytes
    assert list(sandbox_env["tmp"].glob(".*.tmp")) == []

    # 3. Real write updates catalog, heroPhotoPool.js (keeping old link for Hero 2), and state
    @contextmanager
    def fake_browser_real():
        yield make_session()

    real_summary = rgl.refresh_catalog_links(
        catalog_path=sandbox_env["catalog"],
        public_dir=sandbox_env["public"],
        hero_pool_path=sandbox_env["hero"],
        state_path=sandbox_env["state"],
        max_places=10,
        today=date(2026, 12, 29),
        dry_run=False,
        dead_confirm_delay_sec=0.0,
        transport=httpx.MockTransport(handler),
        browser_factory=fake_browser_real,
        sleep_fn=lambda _: None,
    )
    assert real_summary["dry_run"] is False
    assert "hero_fallbacks" not in real_summary
    _, updated_pool, _ = rgl.parse_hero_pool_js(sandbox_env["hero"].read_text(encoding="utf-8"))
    assert updated_pool[0]["photo_url"] == (
        "https://lh3.googleusercontent.com/gps-cs-s/HERO1_FRESH=w800-h600-k-no"
    )
    # Vòng 2 mục 4: Hero 2 has no live link -> keep its own old Google link (UI has onError)
    assert updated_pool[1]["photo_url"] == u_hero2_dead
    assert updated_pool[2]["photo_url"] == "/images/places/landmark-1.jpg"


def test_a2_image_download_429_stops_run_and_a5_hero_recovers_after_fallback(
    sandbox_env: dict[str, Path],
) -> None:
    src1 = "https://www.google.com/maps/place/H1/@10.77,106.70,17z/!3d10.77!4d106.70"
    src2 = "https://www.google.com/maps/place/H2/@10.76,106.66,17z/!3d10.76!4d106.66"
    catalog = [
        {
            "name": "Hero Recover",
            "name_vi": "Hero Recover",
            "district": "Quận 1",
            "category": "food",
            "latitude": 10.77,
            "longitude": 106.70,
            "source_url": src1,
            "photo_urls": [],
            "verified_at": "2026-11-27",
        },
        {
            "name": "Blocked On Photo",
            "name_vi": "Blocked On Photo",
            "district": "Quận 3",
            "category": "cafe",
            "latitude": 10.76,
            "longitude": 106.66,
            "source_url": src2,
            "photo_urls": [],
            "verified_at": "2026-11-27",
        },
        {
            "name": "Hero Landmark",
            "name_vi": "Hero Landmark",
            "district": "Quận 1",
            "category": "culture",
            "latitude": 10.776,
            "longitude": 106.703,
            "source_url": "https://www.google.com/maps/place/LM/@10.776,106.703,17z/!3d10.776!4d106.703",
            "photo_urls": ["/images/places/landmark-1.jpg"],
            "verified_at": "2026-11-27",
        },
    ]
    sandbox_env["catalog"].write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    # Hero 1 previously fell back to self-hosted /images/places/landmark-1.jpg
    _write_hero_js(
        sandbox_env["hero"],
        [
            {
                "no": 1,
                "group": "food",
                "name_vi": "Hero Recover",
                "name_en": "Hero Recover",
                "district": "Quận 1",
                "photo_url": "/images/places/landmark-1.jpg",
            },
            {
                "no": 2,
                "group": "checkin",
                "name_vi": "Hero Landmark",
                "name_en": "Hero Landmark",
                "district": "Quận 1",
                "photo_url": "/images/places/landmark-1.jpg",
            },
        ],
    )

    session = FakeSession(
        {
            src1: (
                src1,
                _make_gmaps_html(
                    "Hero Recover",
                    category="Nhà hàng",
                    photos=["https://lh3.googleusercontent.com/gps-cs-s/RECOVERED=w600-h450-k-no"],
                ),
                200,
            ),
            src2: (
                src2,
                _make_gmaps_html(
                    "Blocked On Photo",
                    category="Quán cà phê",
                    photos=["https://lh3.googleusercontent.com/gps-cs-s/PHOTO_429=w600-h450-k-no"],
                ),
                200,
            ),
        }
    )

    @contextmanager
    def fake_browser():
        import asyncio

        # Simulate sync_playwright() holding a running asyncio event loop on the thread
        loop = asyncio.new_event_loop()
        asyncio._set_running_loop(loop)
        try:
            yield session
        finally:
            asyncio._set_running_loop(None)
            loop.close()

    def handler(request: httpx.Request) -> httpx.Response:
        u = str(request.url)
        if "PHOTO_429" in u:
            return httpx.Response(429)
        return httpx.Response(200, headers={"content-type": "image/jpeg"}, content=JPEG_BYTES)

    summary = rgl.refresh_catalog_links(
        catalog_path=sandbox_env["catalog"],
        public_dir=sandbox_env["public"],
        hero_pool_path=sandbox_env["hero"],
        state_path=sandbox_env["state"],
        max_places=10,
        today=date(2026, 12, 29),
        dead_confirm_delay_sec=0.0,
        transport=httpx.MockTransport(handler),
        browser_factory=fake_browser,
        sleep_fn=lambda _: None,
    )
    assert summary["blocked"] is True
    assert summary["replaced_places"] == 1
    _, updated_pool, _ = rgl.parse_hero_pool_js(sandbox_env["hero"].read_text(encoding="utf-8"))
    assert updated_pool[0]["photo_url"] == (
        "https://lh3.googleusercontent.com/gps-cs-s/RECOVERED=w800-h600-k-no"
    )


class FakePlaywrightTimeoutError(Exception):
    """Simulates playwright.sync_api.TimeoutError (inherits from Exception, not TimeoutError)."""


def test_v2_1_single_timeout_continues_and_8_consecutive_errors_stops_preserving_progress(
    sandbox_env: dict[str, Path],
) -> None:
    # Part A: Single timeouts/errors record reason and continue to subsequent places
    urls = [
        f"https://www.google.com/maps/place/P{i}/@10.77,106.69,17z/!3d10.77!4d106.69"
        for i in range(4)
    ]
    catalog = [
        {
            "name": f"Quán {i}",
            "name_vi": f"Quán {i}",
            "district": "Quận 1",
            "category": "cafe",
            "latitude": 10.77,
            "longitude": 106.69,
            "source_url": urls[i],
            "photo_urls": [],
            "verified_at": "2026-12-01",
        }
        for i in range(4)
    ]
    sandbox_env["catalog"].write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    _write_hero_js(
        sandbox_env["hero"],
        [
            {
                "no": 1,
                "group": "checkin",
                "name_vi": "Landmark",
                "name_en": "Landmark",
                "district": "Quận 1",
                "photo_url": "/images/places/landmark-1.jpg",
            }
        ],
    )

    session_a = FakeSession(
        {
            urls[0]: (
                urls[0],
                _make_gmaps_html(
                    "Quán 0",
                    photos=["https://lh3.googleusercontent.com/gps-cs-s/OK0=w600-h400-k-no"],
                ),
                200,
            ),
            urls[1]: TimeoutError("trang quá giờ"),
            urls[2]: FakePlaywrightTimeoutError("Navigation timeout of 30000 ms exceeded"),
            urls[3]: (
                urls[3],
                _make_gmaps_html(
                    "Quán 3",
                    photos=["https://lh3.googleusercontent.com/gps-cs-s/OK3=w600-h400-k-no"],
                ),
                200,
            ),
        }
    )

    @contextmanager
    def fac_a():
        yield session_a

    summary_a = rgl.refresh_catalog_links(
        catalog_path=sandbox_env["catalog"],
        public_dir=sandbox_env["public"],
        hero_pool_path=sandbox_env["hero"],
        state_path=sandbox_env["state"],
        max_places=10,
        today=date(2026, 12, 29),
        dead_confirm_delay_sec=0.0,
        transport=httpx.MockTransport(
            lambda r: httpx.Response(
                200, headers={"content-type": "image/jpeg"}, content=JPEG_BYTES
            )
        ),
        browser_factory=fac_a,
        sleep_fn=lambda _: None,
    )
    assert summary_a["visited_places"] == 4
    assert summary_a["replaced_places"] == 2
    assert summary_a["error_places"] == 2
    assert len(summary_a["errors"]) == 2
    saved_a = json.loads(sandbox_env["catalog"].read_text(encoding="utf-8"))
    assert saved_a[0]["photo_urls"] == [
        "https://lh3.googleusercontent.com/gps-cs-s/OK0=w800-h600-k-no"
    ]
    assert saved_a[3]["photo_urls"] == [
        "https://lh3.googleusercontent.com/gps-cs-s/OK3=w800-h600-k-no"
    ]

    # Part B: 8 consecutive errors stops the run early AND still writes progress from place 0
    urls_b = [
        f"https://www.google.com/maps/place/B{i}/@10.77,106.69,17z/!3d10.77!4d106.69"
        for i in range(11)
    ]
    catalog_b = [
        {
            "name": f"Điểm B{i}",
            "name_vi": f"Điểm B{i}",
            "district": "Quận 3",
            "category": "cafe",
            "latitude": 10.77,
            "longitude": 106.69,
            "source_url": urls_b[i],
            "photo_urls": [],
            "verified_at": "2026-12-01",
        }
        for i in range(11)
    ]
    sandbox_env["catalog"].write_text(
        json.dumps(catalog_b, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    sandbox_env["state"].write_text('{"version": 1, "links": {}}\n', encoding="utf-8")

    responses_b: dict[str, Any] = {
        urls_b[0]: (
            urls_b[0],
            _make_gmaps_html(
                "Điểm B0",
                photos=["https://lh3.googleusercontent.com/gps-cs-s/SAVED_B0=w600-h400-k-no"],
            ),
            200,
        ),
        urls_b[9]: (
            urls_b[9],
            _make_gmaps_html(
                "Điểm B9",
                photos=["https://lh3.googleusercontent.com/gps-cs-s/UNREACHED_B9=w600-h400-k-no"],
            ),
            200,
        ),
        urls_b[10]: (urls_b[10], _make_gmaps_html("Điểm B10"), 200),
    }
    for i in range(1, 9):
        responses_b[urls_b[i]] = TimeoutError(f"timeout #{i}")

    session_b = FakeSession(responses_b)

    @contextmanager
    def fac_b():
        yield session_b

    summary_b = rgl.refresh_catalog_links(
        catalog_path=sandbox_env["catalog"],
        public_dir=sandbox_env["public"],
        hero_pool_path=sandbox_env["hero"],
        state_path=sandbox_env["state"],
        max_places=20,
        today=date(2026, 12, 29),
        dead_confirm_delay_sec=0.0,
        transport=httpx.MockTransport(
            lambda r: httpx.Response(
                200, headers={"content-type": "image/jpeg"}, content=JPEG_BYTES
            )
        ),
        browser_factory=fac_b,
        sleep_fn=lambda _: None,
    )
    assert summary_b["visited_places"] == 9
    assert summary_b["error_places"] == 8
    assert summary_b["aborted_on_errors"] is True
    assert session_b.visited_urls == urls_b[:9]
    saved_b = json.loads(sandbox_env["catalog"].read_text(encoding="utf-8"))
    assert saved_b[0]["photo_urls"] == [
        "https://lh3.googleusercontent.com/gps-cs-s/SAVED_B0=w800-h600-k-no"
    ]
    assert saved_b[9]["photo_urls"] == []


def test_v2_2_place_age_uses_newest_google_link_and_young_partial_dead_skips_browser(
    sandbox_env: dict[str, Path],
) -> None:
    g = "https://lh3.googleusercontent.com/gps-cs-s/"
    src = "https://www.google.com/maps/place/A/@10.77,106.69,17z/!3d10.77!4d106.69"

    # 1. Exact reproduction of Claude's check #2:
    # Refreshed yesterday (G+"moi" = 2026-12-29), still keeping surviving old link (2026-12-08).
    cat_single = [
        {
            "name_vi": "A",
            "district": "1",
            "source_url": src,
            "verified_at": "2026-12-08",
            "photo_urls": [g + "moi=w800-h600-k-no", g + "cu=w800-h600-k-no"],
        }
    ]
    st = {rgl.url_state_key(g + "moi=w800-h600-k-no"): "2026-12-29"}
    assert rgl.select_places_to_refresh(cat_single, set(), st, today=date(2026, 12, 30)) == []
    # 14 days after newest link (2027-01-12), it becomes eligible again
    assert rgl.select_places_to_refresh(cat_single, set(), st, today=date(2027, 1, 12)) == [0]

    # 2. Broken partial where newest surviving Google link is young (<14d):
    # Only drop the dead link, do NOT open the browser!
    u_fresh = g + "FRESH_SURVIVING=w800-h600-k-no"
    u_dead_old = g + "DEAD_OLD=w800-h600-k-no"
    cat_partial = [
        {
            "name": "Quán Hỏng Phần Nhỏ",
            "name_vi": "Quán Hỏng Phần Nhỏ",
            "district": "Quận 1",
            "category": "cafe",
            "source_url": src,
            "verified_at": "2026-12-01",
            "photo_urls": [u_fresh, u_dead_old],
        }
    ]
    sandbox_env["catalog"].write_text(
        json.dumps(cat_partial, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    sandbox_env["state"].write_text(
        json.dumps({"version": 1, "links": {rgl.url_state_key(u_fresh): "2026-12-28"}}) + "\n",
        encoding="utf-8",
    )
    _write_hero_js(
        sandbox_env["hero"],
        [
            {
                "no": 1,
                "group": "checkin",
                "name_vi": "Landmark",
                "name_en": "Landmark",
                "district": "Quận 1",
                "photo_url": "/images/places/landmark-1.jpg",
            }
        ],
    )

    browser_opened = False

    @contextmanager
    def forbid_browser():
        nonlocal browser_opened
        browser_opened = True
        yield FakeSession({})

    def handler(request: httpx.Request) -> httpx.Response:
        if "DEAD_OLD" in str(request.url):
            return httpx.Response(404)
        return httpx.Response(200, headers={"content-type": "image/jpeg"}, content=JPEG_BYTES)

    summary = rgl.refresh_catalog_links(
        catalog_path=sandbox_env["catalog"],
        public_dir=sandbox_env["public"],
        hero_pool_path=sandbox_env["hero"],
        state_path=sandbox_env["state"],
        max_places=10,
        today=date(2026, 12, 30),
        dead_confirm_delay_sec=0.0,
        transport=httpx.MockTransport(handler),
        browser_factory=forbid_browser,
        sleep_fn=lambda _: None,
    )
    assert browser_opened is False
    assert summary["selected_places"] == 0
    assert summary["visited_places"] == 0
    assert summary["dropped_links"] == 1
    saved_cat = json.loads(sandbox_env["catalog"].read_text(encoding="utf-8"))
    assert saved_cat[0]["photo_urls"] == [u_fresh]


def test_v2_3_failed_places_recorded_in_state_and_retried_after_7_days(
    sandbox_env: dict[str, Path],
) -> None:
    g = "https://lh3.googleusercontent.com/gps-cs-s/"
    no_photo_places = [
        {
            "name_vi": f"N{i}",
            "district": "1",
            "category": "cafe",
            "source_url": f"https://www.google.com/maps/place/N{i}/@10.77,106.69,17z",
            "photo_urls": [],
        }
        for i in range(129)
    ]
    mismatch_place = {
        "name_vi": "MismatchQuán",
        "district": "1",
        "category": "cafe",
        "latitude": 10.77,
        "longitude": 106.69,
        "source_url": "https://www.google.com/maps/place/Mismatch/@10.85,106.80,17z/!3d10.85!4d106.80",
        "photo_urls": [],
    }
    aging_place = {
        "name_vi": "Quán Link Già",
        "district": "1",
        "category": "cafe",
        "latitude": 10.77,
        "longitude": 106.69,
        "source_url": "https://www.google.com/maps/place/Gia/@10.77,106.69,17z/!3d10.77!4d106.69",
        "verified_at": "2026-12-01",
        "photo_urls": [g + "OLD_GIA=w800-h600-k-no"],
    }
    catalog = [*no_photo_places, mismatch_place, aging_place]
    sandbox_env["catalog"].write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    _write_hero_js(
        sandbox_env["hero"],
        [
            {
                "no": 1,
                "group": "checkin",
                "name_vi": "Landmark",
                "name_en": "Landmark",
                "district": "1",
                "photo_url": "/images/places/landmark-1.jpg",
            }
        ],
    )

    responses: dict[str, Any] = {}
    for i in range(129):
        u = no_photo_places[i]["source_url"]
        responses[u] = (u, _make_gmaps_html(f"N{i}", photos=[]), 200)
    responses[mismatch_place["source_url"]] = (
        mismatch_place["source_url"],
        _make_gmaps_html("Tiệm Khác Hẳn", category="Sửa xe", photos=[g + "X=w600-h400-k-no"]),
        200,
    )
    responses[aging_place["source_url"]] = (
        aging_place["source_url"],
        _make_gmaps_html("Quán Link Già", photos=[g + "FRESH_GIA=w600-h400-k-no"]),
        200,
    )

    # Day 1 (2026-12-29): max_places=130 tries the 130 higher-priority empty/failing places
    @contextmanager
    def fac_day1():
        yield FakeSession(responses)

    sum1 = rgl.refresh_catalog_links(
        catalog_path=sandbox_env["catalog"],
        public_dir=sandbox_env["public"],
        hero_pool_path=sandbox_env["hero"],
        state_path=sandbox_env["state"],
        max_places=130,
        today=date(2026, 12, 29),
        dead_confirm_delay_sec=0.0,
        transport=httpx.MockTransport(
            lambda r: httpx.Response(
                200, headers={"content-type": "image/jpeg"}, content=JPEG_BYTES
            )
        ),
        browser_factory=fac_day1,
        sleep_fn=lambda _: None,
    )
    assert sum1["visited_places"] == 130
    assert sum1["replaced_places"] == 0
    saved_state_1 = json.loads(sandbox_env["state"].read_text(encoding="utf-8"))
    assert len(saved_state_1["attempts"]) == 130

    # Day 2 (2026-12-30): all 130 failed places are skipped (7d), so aging_place (#130) runs!
    session_day2 = FakeSession(responses)

    @contextmanager
    def fac_day2():
        yield session_day2

    sum2 = rgl.refresh_catalog_links(
        catalog_path=sandbox_env["catalog"],
        public_dir=sandbox_env["public"],
        hero_pool_path=sandbox_env["hero"],
        state_path=sandbox_env["state"],
        max_places=120,
        today=date(2026, 12, 30),
        dead_confirm_delay_sec=0.0,
        transport=httpx.MockTransport(
            lambda r: httpx.Response(
                200, headers={"content-type": "image/jpeg"}, content=JPEG_BYTES
            )
        ),
        browser_factory=fac_day2,
        sleep_fn=lambda _: None,
    )
    assert session_day2.visited_urls == [aging_place["source_url"]]
    assert sum2["replaced_places"] == 1

    # Day +6 (2027-01-04): still within 7-day cooldown -> 0 selected
    cat_after_d2 = json.loads(sandbox_env["catalog"].read_text(encoding="utf-8"))
    st_after_d2 = json.loads(sandbox_env["state"].read_text(encoding="utf-8"))
    assert (
        rgl.select_places_to_refresh(
            cat_after_d2, set(), st_after_d2, today=date(2027, 1, 4), max_places=120
        )
        == []
    )
    # Day +7 (2027-01-05): 7 days elapsed -> all 130 failed places eligible for retry!
    retried = rgl.select_places_to_refresh(
        cat_after_d2, set(), st_after_d2, today=date(2027, 1, 5), max_places=200
    )
    assert len(retried) == 130


def test_v2_4_hero_pool_keeps_existing_link_without_cross_place_fallback() -> None:
    u_dead = "https://lh3.googleusercontent.com/gps-cs-s/DEAD_HERO_CAFE=w800-h600-k-no"
    u_live_new = "https://lh3.googleusercontent.com/gps-cs-s/NEW_HERO_FOOD=w800-h600-k-no"
    u_live_old = "https://lh3.googleusercontent.com/gps-cs-s/OLD_HERO_FOOD=w800-h600-k-no"

    pool = [
        {
            "no": 1,
            "group": "cafe",
            "name_vi": "Quán Cà Phê Hết Ảnh",
            "district": "Quận 1",
            "photo_url": u_dead,
        },
        {
            "no": 2,
            "group": "food",
            "name_vi": "Quán Ăn Có Ảnh Mới",
            "district": "Quận 3",
            "photo_url": u_live_old,
        },
        {
            "no": 3,
            "group": "checkin",
            "name_vi": "Nhà Hát Thành Phố",
            "district": "Quận 1",
            "photo_url": "/images/places/landmark-1.jpg",
        },
    ]
    catalog = [
        {"name_vi": "Quán Cà Phê Hết Ảnh", "district": "Quận 1", "photo_urls": []},
        {
            "name_vi": "Quán Ăn Có Ảnh Mới",
            "district": "Quận 3",
            "photo_urls": [u_live_new, u_live_old],
        },
        {
            "name_vi": "Nhà Hát Thành Phố",
            "district": "Quận 1",
            "photo_urls": ["/images/places/landmark-1.jpg"],
        },
    ]

    result = rgl.sync_hero_photo_pool(pool, catalog, {u_dead})
    assert len(result) == 2
    new_pool, updated_count = result
    assert updated_count == 1
    assert new_pool[0]["photo_url"] == u_dead
    assert new_pool[1]["photo_url"] == u_live_new
    assert new_pool[2]["photo_url"] == "/images/places/landmark-1.jpg"

"""Offline unit tests for T-059a: multi-photo crawling and Google Maps price parsing."""

from __future__ import annotations

import csv
import io
import json
import os
import subprocess
import sys
import types
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import Mock

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts/place_crawl"
sys.path.insert(0, str(SCRIPTS))
import capture_fixtures as capture  # noqa: E402
import crawl_gmaps as crawl  # noqa: E402
import parse_gmaps as maps  # noqa: E402

sys.path.pop(0)

FIXTURES = Path(__file__).with_name("fixtures") / "gmaps"
PHOTO_HOST = "https://lh3.googleusercontent.com/p/"
CSV_COLUMNS = list(crawl.COLUMNS)


def fixture(name: str, extension: str = "html") -> str:
    return (FIXTURES / f"{name}.{extension}").read_text(encoding="utf-8").strip()


def _make_fake_pil_module() -> types.ModuleType:
    """Pure-Python PIL stand-in for offline venvs without Pillow installed."""
    pil_mod = types.ModuleType("PIL")
    img_mod = types.ModuleType("PIL.Image")

    class DecompressionBombError(Exception):
        pass

    class Resampling:
        BILINEAR = 2
        LANCZOS = 1

    class _FakeImage:
        def __init__(self, width: int, height: int, fmt: str, seed: bytes) -> None:
            self.width = width
            self.height = height
            self.size = (width, height)
            self.format = fmt
            self._seed = seed

        def __enter__(self) -> _FakeImage:
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def convert(self, mode: str) -> _FakeImage:
            return _FakeImage(self.width, self.height, self.format, self._seed)

        def resize(self, size: tuple[int, int], resample: int = 0) -> _FakeImage:
            return _FakeImage(size[0], size[1], self.format, self._seed)

        def tobytes(self) -> bytes:
            # Deterministic pixel buffer from visual seed (independent of container format).
            unit = self._seed or b"\x00"
            needed = self.width * self.height * 3
            repeats = (needed // len(unit)) + 1
            return (unit * repeats)[:needed]

        def save(self, fp: io.BytesIO, format: str, quality: int = 85) -> None:
            payload = f"FAKEIMG|{format}|{self.width}x{self.height}|".encode() + self._seed
            fp.write(payload)

    def _open(stream: io.BytesIO) -> _FakeImage:
        raw = stream.read()
        if not raw.startswith(b"SYNTHIMG|"):
            raise OSError("Invalid synthetic image")
        parts = raw.split(b"|", 4)
        if len(parts) != 5:
            raise OSError("Malformed synthetic image")
        _, fmt_b, width_b, height_b, seed = parts
        return _FakeImage(int(width_b), int(height_b), fmt_b.decode("ascii"), seed)

    img_mod.open = _open  # type: ignore[attr-defined]
    img_mod.Resampling = Resampling  # type: ignore[attr-defined]
    img_mod.DecompressionBombError = DecompressionBombError  # type: ignore[attr-defined]
    pil_mod.Image = img_mod  # type: ignore[attr-defined]
    return pil_mod


def _make_synth_image(
    seed: str, *, width: int = 640, height: int = 480, fmt: str = "JPEG"
) -> bytes:
    return f"SYNTHIMG|{fmt}|{width}|{height}|{seed}".encode("utf-8")


@pytest.fixture
def ensure_pil(monkeypatch: pytest.MonkeyPatch):
    """Install lightweight PIL stand-in in sys.modules when .venv lacks Pillow."""
    pil_mod = _make_fake_pil_module()
    monkeypatch.setitem(sys.modules, "PIL", pil_mod)
    monkeypatch.setitem(sys.modules, "PIL.Image", pil_mod.Image)
    return _make_synth_image


# ---------------------------------------------------------------------------
# 1. Price parsing tests
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("snippet", "expected_text", "expected_min", "expected_max", "expected_tier"),
    [
        ("<span>1–100.000 ₫</span>", "1–100.000 ₫", 1, 100_000, "re"),
        ("<span>100–200.000&nbsp;₫</span>", "100–200.000 ₫", 100_000, 200_000, "vua"),
        ("<span>100.000–200.000 ₫</span>", "100.000–200.000 ₫", 100_000, 200_000, "vua"),
        ("<span>200–300.000 ₫</span>", "200–300.000 ₫", 200_000, 300_000, "vua"),
        ("<span>200.000–300.000 ₫</span>", "200.000–300.000 ₫", 200_000, 300_000, "vua"),
        ("<span>300–400.000 ₫</span>", "300–400.000 ₫", 300_000, 400_000, "cao"),
        ("<span>300.000 ₫+</span>", "300.000 ₫+", 300_000, None, "cao"),
        ("<span>500.000 ₫+</span>", "500.000 ₫+", 500_000, None, "cao"),
        ("<span>1.000.000 ₫+</span>", "1.000.000 ₫+", 1_000_000, None, "cao"),
        ("<span>Trên 1.000.000 ₫</span>", "Trên 1.000.000 ₫", 1_000_000, None, "cao"),
        ("<span>1–100 N ₫</span>", "1–100 N ₫", 1, 100_000, "re"),
        ("<span>100–200 N ₫</span>", "100–200 N ₫", 100_000, 200_000, "vua"),
        ("<span>₫1–100.000</span>", "₫1–100.000", 1, 100_000, "re"),
        (
            "<div><span>₫1–100,000</span><span>Korean restaurant</span></div>",
            "₫1–100,000",
            1,
            100_000,
            "re",
        ),
        (
            "<div><span>₫1–100,000</span><span>Noodle shop</span></div>",
            "₫1–100,000",
            1,
            100_000,
            "re",
        ),
        (
            "<div>50.000–100.000 ₫ mỗi người</div>",
            "50.000–100.000 ₫",
            50_000,
            100_000,
            "re",
        ),
        ('<span aria-label="Rẻ" role="img">₫</span>', "₫", None, None, "re"),
        ('<span aria-label="Giá vừa phải" role="img">₫₫</span>', "₫₫", None, None, "vua"),
        ('<span aria-label="Đắt" role="img">₫₫₫</span>', "₫₫₫", None, None, "cao"),
        ('<span aria-label="Rất đắt" role="img">₫₫₫₫</span>', "₫₫₫₫", None, None, "cao"),
        ("<span>$</span>", "$", None, None, "re"),
        ("<span>$$</span>", "$$", None, None, "vua"),
        ("<span>$$$</span>", "$$$", None, None, "cao"),
        ("<span>$$$$</span>", "$$$$", None, None, "cao"),
        ('<span aria-label="Rẻ"></span>', "Rẻ", None, None, "re"),
        ('<span aria-label="Giá vừa phải"></span>', "Giá vừa phải", None, None, "vua"),
        ('<span aria-label="Đắt"></span>', "Đắt", None, None, "cao"),
        ('<span aria-label="Inexpensive"></span>', "Inexpensive", None, None, "re"),
        ('<span aria-label="Moderate"></span>', "Moderate", None, None, "vua"),
        ('<span aria-label="Price: Expensive"></span>', "Expensive", None, None, "cao"),
        ('<span aria-label="Very expensive"></span>', "Very expensive", None, None, "cao"),
        ("", "", None, None, ""),
    ],
)
def test_parse_price_all_formats(
    snippet: str,
    expected_text: str,
    expected_min: int | None,
    expected_max: int | None,
    expected_tier: str,
) -> None:
    html = f'<div role="main"><h1>Quán Thử</h1>{snippet}</div>' if snippet else ""
    parsed = maps.parse_price(html)
    assert parsed == {
        "price_text": expected_text,
        "price_min_vnd": expected_min,
        "price_max_vnd": expected_max,
        "price_tier": expected_tier,
    }
    if snippet:
        page = maps.parse_place_page(html)
        for k, v in parsed.items():
            assert page[k] == v


@pytest.mark.parametrize(
    "noise_html",
    [
        # Tour / 3rd-party ticket blocks
        '<div class="LSg1b"><div class="w7hJoc">231.051&nbsp;₫</div></div>',
        '<div class="LSg1b"><div class="w7hJoc">100–200.000 ₫</div></div>',
        "<div><div>Tour Dinh Độc Lập</div><div>100–200.000 ₫</div><div>Hủy miễn phí</div></div>",
        (
            "<div><div>Vé tham quan</div><div>200–300.000 ₫</div>"
            "<div>Bao gồm phi\u0301 va\u0300o cư\u0309a</div></div>"
        ),
        '<div class="NFP9ae">46 US$</div>',
        # Hotel nightly rates
        '<button aria-label="Từ 4.809.216 ₫ mỗi đêm"><span>4.809.216 ₫</span></button>',
        '<div><span class="Cbys4b">4.809.216&nbsp;₫</span><div>6 – 7 thg 12</div></div>',
        "<div>100–200.000 ₫ mỗi đêm</div>",
        "<div>200–300.000 ₫ per night</div>",
        '<div class="AtDwDd"><div class="dYIbuf">5.600.000 ₫</div></div>',
        # Related places / reviews in article or feed
        '<div role="article"><span aria-label="Giá vừa phải" role="img">₫₫</span></div>',
        '<div role="feed"><span>100–200.000 ₫</span></div>',
        # Review button containing "giá"
        '<button aria-label="Viết bài đánh giá">Viết bài đánh giá</button>',
    ],
)
def test_parse_price_excludes_hotel_tour_and_related_blocks(noise_html: str) -> None:
    html = f'<div role="main"><h1>Địa Điểm</h1>{noise_html}</div>'
    assert maps.parse_price(html) == {
        "price_text": "",
        "price_min_vnd": None,
        "price_max_vnd": None,
        "price_tier": "",
    }


def test_parse_price_keeps_real_price_alongside_tour_noise_and_real_fixtures() -> None:
    for key in ("place_food", "place_cafe", "place_attraction"):
        page = maps.parse_place_page(fixture(key))
        assert set(page) >= {
            "name",
            "address",
            "category",
            "closed_status",
            "photo_url",
            "rating",
            "review_count",
            "hours_text",
            "price_text",
            "price_min_vnd",
            "price_max_vnd",
            "price_tier",
        }
        assert page["price_tier"] == "" and page["price_min_vnd"] is None

    injected = fixture("place_food").replace(
        "</h1>",
        "</h1><div><span>100–200.000&nbsp;₫</span></div>"
        '<div class="LSg1b"><div class="w7hJoc">500.000 ₫+</div><div>Hủy miễn phí</div></div>',
        1,
    )
    parsed = maps.parse_place_page(injected)
    assert parsed["name"] == "Phở Hòa Pasteur"
    assert (
        parsed["price_text"],
        parsed["price_min_vnd"],
        parsed["price_max_vnd"],
        parsed["price_tier"],
    ) == ("100–200.000 ₫", 100_000, 200_000, "vua")


# ---------------------------------------------------------------------------
# 2. Gallery photo parsing & canonical key tests
# ---------------------------------------------------------------------------


def test_photo_canonical_key_and_s_suffix_upscale() -> None:
    u_w = f"{PHOTO_HOST}AF1QipAbc=w408-h306-k-no"
    u_w_small = f"{PHOTO_HOST}AF1QipAbc=w203-h152-k-no"
    u_s = f"{PHOTO_HOST}AF1QipAbc=s680-k-no"
    u_h = f"{PHOTO_HOST}AF1QipAbc=h320"
    expected_key = f"{PHOTO_HOST}AF1QipAbc"
    assert (
        maps.photo_canonical_key(u_w)
        == maps.photo_canonical_key(u_w_small)
        == maps.photo_canonical_key(u_s)
        == maps.photo_canonical_key(u_h)
        == expected_key
    )
    assert maps.upscale_photo_url(u_s) == f"{PHOTO_HOST}AF1QipAbc=w800"
    assert maps.upscale_photo_url(u_w) == f"{PHOTO_HOST}AF1QipAbc=w800-h600-k-no"
    assert (
        maps.photo_canonical_key("https://example.com/a=w400.jpg")
        == "https://example.com/a=w400.jpg"
    )


def test_parse_gallery_photos_dedup_filters_and_primary_priority() -> None:
    hero = f"{PHOTO_HOST}AF1QipHero=w408-h306-k-no"
    dup_hero = f"{PHOTO_HOST}AF1QipHero=w203-h152-k-no"
    img2 = f"{PHOTO_HOST}AF1QipTwo=s680-k-no"
    bg3 = f"{PHOTO_HOST}AF1QipThree=w408-h272-k-no"
    img4 = f"{PHOTO_HOST}AF1QipFour=w512-h384-k-no"
    img5 = f"{PHOTO_HOST}AF1QipFive=w600-h400-k-no"
    avatar1 = "https://lh3.googleusercontent.com/a/ACg8ocUser=s120-c-rp"
    avatar2 = "https://lh3.googleusercontent.com/a-/ALV-UjUser=w200-h200"
    tiny_s32 = f"{PHOTO_HOST}AF1QipTiny1=s32"
    tiny_w48 = f"{PHOTO_HOST}AF1QipTiny2=w48-h48"
    tiny_w80 = f"{PHOTO_HOST}AF1QipTiny3=w80-h92-p-k-no"
    menu_img = f"{PHOTO_HOST}AF1QipMenu1=w408-h306-k-no"
    menu_en = f"{PHOTO_HOST}AF1QipMenu2=w408-h306-k-no"
    add_btn = f"{PHOTO_HOST}AF1QipAdd=w408-h306-k-no"
    streetview = "https://lh3.googleusercontent.com/gps-proxy/streetviewpixels_1=w408-h240"

    # role="main" aria-label contains "Menu" to verify place names aren't rejected.
    gallery_html = f"""
    <div role="main" aria-label="The Menu Bistro">
      <img src="{tiny_s32}">
      <img src="{tiny_w48}">
      <img src="{tiny_w80}">
      <img src="{avatar1}">
      <img src="{avatar2}">
      <img src="https://maps.gstatic.com/tactile/pane/spinner.gif">
      <button aria-label="Thực đơn"><img src="{menu_img}"></button>
      <div aria-label="Menu photos"><img src="{menu_en}"></div>
      <button aria-label="Thêm ảnh và video"><img src="{add_btn}"></button>
      <img src="{img2}">
      <img src="{dup_hero}">
      <div style="background-image: url(&quot;{bg3}&quot;);"></div>
      <img src="{streetview}">
      <div style="background-image: url('{img4}')"></div>
      <img src="{img5}">
      <div role="article"><img src="{PHOTO_HOST}AF1QipRelated=w408-h306-k-no"></div>
    </div>
    """
    photos = maps.parse_gallery_photos(gallery_html, limit=4, primary_url=hero)
    assert photos == [
        f"{PHOTO_HOST}AF1QipHero=w800-h600-k-no",
        f"{PHOTO_HOST}AF1QipTwo=w800",
        f"{PHOTO_HOST}AF1QipThree=w800-h600-k-no",
        f"{PHOTO_HOST}AF1QipFour=w800-h600-k-no",
    ]

    # Fallback to streetviewpixels only when no better photos exist.
    only_sv = f'<div role="main"><img src="{streetview}"></div>'
    assert maps.parse_gallery_photos(only_sv, limit=4) == [
        "https://lh3.googleusercontent.com/gps-proxy/streetviewpixels_1=w800-h600-k-no"
    ]


# ---------------------------------------------------------------------------
# 3. BrowserSession.open_photo_gallery tests (with mock Playwright Page)
# ---------------------------------------------------------------------------


def test_open_photo_gallery_clicks_scrolls_and_checks_block() -> None:
    page = Mock(url="https://www.google.com/maps/place/Test/@10.77,106.69,17z")
    hero_btn = Mock()
    hero_btn.count.return_value = 1
    loc = Mock()
    loc.first = hero_btn
    page.locator.return_value = loc
    page.evaluate.side_effect = [2, None]
    sample_img = f"{PHOTO_HOST}AF1QipA=w408-h306-k-no"
    page.content.return_value = (
        f'<div role="main"><script>bad()</script><img src="{sample_img}"></div>'
    )

    session = crawl.BrowserSession(page, TimeoutError)
    cleaned = session.open_photo_gallery(timeout_ms=4000)
    hero_btn.click.assert_called_once()
    assert "<script>" not in cleaned and "AF1QipA" in cleaned

    # Blocked HTML in gallery raises Blocked immediately.
    page.content.return_value = (
        "<html><body>Unusual traffic from your computer network</body></html>"
    )
    with pytest.raises(crawl.Blocked):
        session.open_photo_gallery(timeout_ms=2000)


def test_open_photo_gallery_returns_empty_when_no_button() -> None:
    page = Mock(url="https://www.google.com/maps/place/Test/@10.77,106.69,17z")
    empty_btn = Mock()
    empty_btn.count.return_value = 0
    loc = Mock()
    loc.first = empty_btn
    page.locator.return_value = loc
    session = crawl.BrowserSession(page, TimeoutError)
    assert session.open_photo_gallery() == ""


# ---------------------------------------------------------------------------
# 4. Multi-photo crawl, dedup, cache skip/upgrade, Blocked & reclassify tests
# ---------------------------------------------------------------------------


class MultiPhotoFakeBrowser:
    def __init__(
        self,
        pages: list[tuple[str, str, int]],
        gallery_html: str | Exception = "",
        downloads: dict[str, tuple[str, bytes] | Exception] | None = None,
    ) -> None:
        self._pages = iter(pages)
        self.gallery_html = gallery_html
        self.downloads_map = downloads or {}
        self.urls: list[str] = []
        self.downloaded_urls: list[str] = []
        self.gallery_calls = 0
        self.starts = 0

    @contextmanager
    def open(self):
        self.starts += 1
        yield self

    def goto(self, url: str) -> tuple[str, str, int]:
        self.urls.append(url)
        return next(self._pages)

    def screenshot(self, path: Path) -> None:
        path.write_bytes(b"fake-png")

    def open_photo_gallery(self, timeout_ms: int = 8000) -> str:
        self.gallery_calls += 1
        if isinstance(self.gallery_html, Exception):
            raise self.gallery_html
        return self.gallery_html

    def download(self, url: str) -> tuple[str, bytes]:
        self.downloaded_urls.append(url)
        item = self.downloads_map.get(url, ("text/html", b""))
        if isinstance(item, Exception):
            raise item
        return item


@pytest.fixture
def sample_place() -> dict:
    return {
        "name": "Pho Hoa",
        "name_vi": "Phở Hòa Pasteur",
        "latitude": 10.7866905,
        "longitude": 106.6892627,
        "category": "food",
        "district": "Quận 3",
        "address": "260C Pasteur",
    }


def _read_csv(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream))


def test_crawl_photos_4_saves_distinct_photos_skips_second_run_and_upgrades_old_cache(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    ensure_pil,
    sample_place: dict,
) -> None:
    monkeypatch.setattr(crawl.time, "sleep", Mock())
    cache_dir = tmp_path / "cache"
    csv_path = tmp_path / "places_verification.csv"

    detail_url = fixture("place_food", "url.txt")
    detail_html = fixture("place_food").replace("</h1>", "</h1><span>100–200.000&nbsp;₫</span>", 1)
    hero_upscaled = maps.upscale_photo_url(maps.parse_place_page(detail_html)["photo_url"])

    u_dup = f"{PHOTO_HOST}AF1QipDupContent=w408-h306-k-no"
    u_narrow = f"{PHOTO_HOST}AF1QipNarrow=w408-h306-k-no"
    u_2 = f"{PHOTO_HOST}AF1QipTwo=w408-h306-k-no"
    u_3 = f"{PHOTO_HOST}AF1QipThree=s680-k-no"
    u_4 = f"{PHOTO_HOST}AF1QipFour=w408-h306-k-no"
    u_extra = f"{PHOTO_HOST}AF1QipExtra=w408-h306-k-no"

    gallery_html = "".join(
        [
            f'<img src="{u_dup}">',
            f'<img src="{u_narrow}">',
            f'<div style="background-image: url(&quot;{u_2}&quot;)"></div>',
            f'<img src="{u_3}">',
            f'<img src="{u_4}">',
            f'<img src="{u_extra}">',
        ]
    )

    img1 = ensure_pil("photo-one-pixels", fmt="JPEG")
    # Different container format (PNG vs JPEG) with identical visual seed -> caught by RGB digest!
    img1_reencoded = ensure_pil("photo-one-pixels", fmt="PNG")
    img_narrow = ensure_pil("narrow-pixels", width=320, height=240)
    img2 = ensure_pil("photo-two-pixels")
    img3 = ensure_pil("photo-three-pixels")
    img4 = ensure_pil("photo-four-pixels")
    img5 = ensure_pil("photo-five-pixels")

    downloads = {
        hero_upscaled: ("image/jpeg", img1),
        maps.upscale_photo_url(u_dup): ("image/png", img1_reencoded),
        maps.upscale_photo_url(u_narrow): ("image/jpeg", img_narrow),
        maps.upscale_photo_url(u_2): ("image/jpeg", img2),
        maps.upscale_photo_url(u_3): ("image/jpeg", img3),
        maps.upscale_photo_url(u_4): ("image/jpeg", img4),
        maps.upscale_photo_url(u_extra): ("image/jpeg", img5),
    }

    # Step A: First create a legacy 1-photo cache (missing photos_requested) to test auto-upgrade.
    legacy_dir = cache_dir / "pho-hoa"
    legacy_dir.mkdir(parents=True)
    (legacy_dir / "photo_9.jpg").write_bytes(b"stale")
    (legacy_dir / "result.json").write_text(
        json.dumps(
            {
                "name": "Pho Hoa",
                "name_vi": "Phở Hòa Pasteur",
                "district": "Quận 3",
                "status": "VERIFIED",
                "checked_at": "2026-11-20T00:00:00+00:00",
            }
        ),
        encoding="utf-8",
    )

    browser = MultiPhotoFakeBrowser(
        [(detail_url, detail_html, 200)],
        gallery_html=gallery_html,
        downloads=downloads,
    )
    rc = crawl.crawl(
        [sample_place],
        cache_dir=cache_dir,
        csv_path=csv_path,
        photos=4,
        browser_factory=browser.open,
    )
    assert rc == 0
    assert browser.starts == 1 and browser.gallery_calls == 1
    # Stopped right after collecting 4 valid distinct photos (did not download u_extra).
    assert maps.upscale_photo_url(u_extra) not in browser.downloaded_urls
    assert not (legacy_dir / "photo_9.jpg").exists()

    for idx in range(1, 5):
        assert (legacy_dir / f"photo_{idx}.jpg").is_file()
        assert (legacy_dir / f"photo_{idx}.webp").is_file()
    assert (legacy_dir / "photo.jpg").read_bytes() == (legacy_dir / "photo_1.jpg").read_bytes()
    assert (legacy_dir / "photo.webp").read_bytes() == (legacy_dir / "photo_1.webp").read_bytes()

    result = json.loads((legacy_dir / "result.json").read_text(encoding="utf-8"))
    assert result["photo_count"] == 4
    assert result["photos_requested"] == 4
    assert result["photo_urls"] == [
        hero_upscaled,
        maps.upscale_photo_url(u_2),
        maps.upscale_photo_url(u_3),
        maps.upscale_photo_url(u_4),
    ]
    assert (
        result["price_text"],
        result["price_min_vnd"],
        result["price_max_vnd"],
        result["price_tier"],
    ) == ("100–200.000 ₫", 100_000, 200_000, "vua")

    rows = _read_csv(csv_path)
    assert list(rows[0].keys()) == CSV_COLUMNS
    assert rows[0]["photo_found"] == "yes"

    # Step B: Second run with photos=4 skips completely (0 pages opened).
    second_browser = MultiPhotoFakeBrowser([])
    rc2 = crawl.crawl(
        [sample_place],
        cache_dir=cache_dir,
        csv_path=csv_path,
        photos=4,
        browser_factory=second_browser.open,
    )
    assert rc2 == 0
    assert second_browser.starts == 0 and second_browser.urls == []


@pytest.mark.parametrize("block_stage", ["gallery", "download"])
def test_crawl_photos_4_stops_immediately_on_block(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    ensure_pil,
    sample_place: dict,
    block_stage: str,
) -> None:
    monkeypatch.setattr(crawl.time, "sleep", Mock())
    cache_dir = tmp_path / "cache"
    csv_path = tmp_path / "places_verification.csv"
    detail_url = fixture("place_food", "url.txt")
    detail_html = fixture("place_food")
    hero_upscaled = maps.upscale_photo_url(maps.parse_place_page(detail_html)["photo_url"])
    u_2 = f"{PHOTO_HOST}AF1QipSecond=w408-h306-k-no"

    if block_stage == "gallery":
        browser = MultiPhotoFakeBrowser(
            [(detail_url, detail_html, 200)],
            gallery_html=crawl.Blocked(),
        )
    else:
        browser = MultiPhotoFakeBrowser(
            [(detail_url, detail_html, 200)],
            gallery_html=f'<img src="{u_2}">',
            downloads={
                hero_upscaled: ("image/jpeg", ensure_pil("first-ok")),
                maps.upscale_photo_url(u_2): crawl.Blocked(),
            },
        )

    rc = crawl.crawl(
        [sample_place],
        cache_dir=cache_dir,
        csv_path=csv_path,
        photos=4,
        browser_factory=browser.open,
    )
    assert rc == capture.BLOCKED_EXIT_CODE
    assert not (cache_dir / "pho-hoa" / "result.json").exists()


def test_reclassify_backfills_price_from_cached_html_and_cli_photos_validation(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    ensure_pil,
) -> None:
    cache_dir = tmp_path / "cache"
    csv_path = tmp_path / "places_verification.csv"
    input_csv = tmp_path / "input.csv"
    input_csv.write_text(
        "name,name_vi,address,district,category,lat,lng\n"
        "Pho Hoa,Phở Hòa Pasteur,260C Pasteur,Quận 3,food,10.7866905,106.6892627\n",
        encoding="utf-8",
    )

    folder = cache_dir / "pho-hoa"
    folder.mkdir(parents=True)
    html_with_price = fixture("place_food").replace("</h1>", "</h1><span>200–300.000 ₫</span>", 1)
    (folder / "page.html").write_text(html_with_price, encoding="utf-8")
    (folder / "result.json").write_text(
        json.dumps(
            {
                "name": "Pho Hoa",
                "name_vi": "Phở Hòa Pasteur",
                "district": "Quận 3",
                "gmaps_name": "Phở Hòa Pasteur",
                "gmaps_category": "Nhà hàng phở",
                "closed_status": "",
                "distance_m": 5.0,
                "new_lat": 10.78669,
                "new_lng": 106.68926,
                "source_url": fixture("place_food", "url.txt"),
                "status": "VERIFIED",
                "photo_found": "yes",
                "checked_at": "2026-11-26T00:00:00+00:00",
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    monkeypatch.setattr(crawl, "CACHE", cache_dir)
    monkeypatch.setattr(crawl, "CSV_PATH", csv_path)
    monkeypatch.setitem(sys.modules, "playwright.sync_api", None)
    assert crawl.main(["--reclassify", "--input", str(input_csv)]) == 0

    updated = json.loads((folder / "result.json").read_text(encoding="utf-8"))
    assert (
        updated["price_text"],
        updated["price_min_vnd"],
        updated["price_max_vnd"],
        updated["price_tier"],
    ) == ("200–300.000 ₫", 200_000, 300_000, "vua")

    # CLI --photos 4 dry-run works; --photos 0 and --photos 9 exit with error code 2.
    assert crawl.main(["--dry-run", "--photos", "4", "--input", str(input_csv)]) == 0
    for bad_val in ("0", "-1", "9"):
        with pytest.raises(SystemExit) as exc_info:
            crawl.main(["--dry-run", "--photos", bad_val, "--input", str(input_csv)])
        assert exc_info.value.code == 2


def test_save_photo_file_real_pillow_codec(tmp_path: Path) -> None:
    """Verify real JPEG/WEBP output with an installed Python carrying Pillow."""
    program = """
import io, sys
from pathlib import Path
try:
    from PIL import Image
except ModuleNotFoundError as exc:
    if exc.name == "PIL":
        sys.exit(77)
    raise
from crawl_gmaps import save_photo_file
directory = Path(sys.argv[1])
buf1, buf2 = io.BytesIO(), io.BytesIO()
img1 = Image.effect_noise((640, 480), 60).convert("RGB")
img2 = Image.effect_noise((640, 480), 120).convert("RGB")
img1.save(buf1, "JPEG", quality=92)
img2.save(buf2, "PNG")
ok1, d1 = save_photo_file("image/jpeg", buf1.getvalue(), directory, stem="photo_1")
ok2, d2 = save_photo_file("image/png", buf2.getvalue(), directory, stem="photo_2")
ok_bad, d_bad = save_photo_file("image/jpeg", b"not-an-image", directory, stem="photo_3")
assert ok1 and ok2 and not ok_bad and d_bad is None
assert isinstance(d1, bytes) and isinstance(d2, bytes) and d1 != d2
for stem in ("photo_1", "photo_2"):
    webp = directory / f"{stem}.webp"
    jpg = directory / f"{stem}.jpg"
    assert jpg.is_file() and 0 < webp.stat().st_size <= 150 * 1024
    with Image.open(webp) as decoded:
        decoded.load()
        assert decoded.format == "WEBP" and decoded.size == (800, 600)
"""
    interpreters = [Path(sys.executable), *(Path(p) / "python3" for p in os.get_exec_path())]
    for python in dict.fromkeys(interpreters):
        try:
            if not python.is_file():
                continue
        except OSError:
            continue
        res = subprocess.run(
            [python, "-c", program, tmp_path], cwd=SCRIPTS, text=True, capture_output=True
        )
        if res.returncode != 77:
            assert res.returncode == 0, res.stderr
            break
    else:
        pytest.skip("Không tìm thấy Python có Pillow trong môi trường hiện tại.")

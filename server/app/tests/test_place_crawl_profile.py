"""Offline unit tests for T-059 Phase 1: --profile-dir persistent context and login_gmaps."""

from __future__ import annotations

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
import login_gmaps as login  # noqa: E402

sys.path.pop(0)

FIXTURES = Path(__file__).with_name("fixtures") / "gmaps"
PHOTO_HOST = "https://lh3.googleusercontent.com/p/"


class _FakePlaywrightTimeoutError(Exception):
    pass


def _install_fake_playwright(
    monkeypatch: pytest.MonkeyPatch,
    *,
    persistent_pages: list[Mock] | None = None,
):
    """Install a mock playwright.sync_api module into sys.modules (no browser/network)."""
    persistent_context = Mock()
    persistent_context.pages = list(persistent_pages) if persistent_pages is not None else []
    created_persistent_pages: list[Mock] = []

    def _new_persistent_page():
        page = Mock()
        created_persistent_pages.append(page)
        persistent_context.pages.append(page)
        return page

    persistent_context.new_page.side_effect = _new_persistent_page

    standard_context = Mock()
    standard_page = Mock()
    standard_context.new_page.return_value = standard_page

    browser = Mock()
    browser.new_context.return_value = standard_context

    chromium = Mock()
    chromium.launch.return_value = browser
    chromium.launch_persistent_context.return_value = persistent_context

    driver = Mock()
    driver.chromium = chromium

    @contextmanager
    def _sync_playwright():
        yield driver

    pkg = types.ModuleType("playwright")
    sync_mod = types.ModuleType("playwright.sync_api")
    sync_mod.sync_playwright = _sync_playwright  # type: ignore[attr-defined]
    sync_mod.TimeoutError = _FakePlaywrightTimeoutError  # type: ignore[attr-defined]
    pkg.sync_api = sync_mod  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "playwright", pkg)
    monkeypatch.setitem(sys.modules, "playwright.sync_api", sync_mod)

    return types.SimpleNamespace(
        chromium=chromium,
        browser=browser,
        standard_context=standard_context,
        standard_page=standard_page,
        persistent_context=persistent_context,
        created_persistent_pages=created_persistent_pages,
    )


# ---------------------------------------------------------------------------
# 1. CLI parsing for --profile-dir (crawl_gmaps & login_gmaps)
# ---------------------------------------------------------------------------


def test_crawl_gmaps_parse_args_profile_dir(tmp_path: Path) -> None:
    default_args = crawl.parse_args([])
    assert default_args.profile_dir is None
    assert default_args.headed is False

    profile_path = tmp_path / "my-profile"
    parsed = crawl.parse_args(["--photos", "4", "--profile-dir", str(profile_path), "--headed"])
    assert parsed.photos == 4
    assert parsed.profile_dir == profile_path
    assert parsed.headed is True

    for empty_val in ("", "   "):
        with pytest.raises(SystemExit) as exc_info:
            crawl.parse_args(["--profile-dir", empty_val])
        assert exc_info.value.code == 2


def test_login_gmaps_parse_args_profile_dir(tmp_path: Path) -> None:
    default_args = login.parse_args([])
    assert default_args.profile_dir == login.DEFAULT_PROFILE_DIR
    assert default_args.profile_dir.parts[-3:] == ("scripts", ".cache", "gmaps-profile")
    assert default_args.verify_only is False
    assert default_args.headed is False
    assert default_args.place_name == login.VERIFY_PLACE_NAME
    assert default_args.place_query is None

    custom = tmp_path / "custom-profile"
    parsed = login.parse_args(
        [
            "--profile-dir",
            str(custom),
            "--verify-only",
            "--headed",
            "--place-name",
            "Highlands Coffee",
            "--place-query",
            "Highlands Coffee, Quận 1, Thành phố Hồ Chí Minh",
        ]
    )
    assert parsed.profile_dir == custom
    assert parsed.verify_only is True
    assert parsed.headed is True
    assert parsed.place_name == "Highlands Coffee"
    assert parsed.place_query == "Highlands Coffee, Quận 1, Thành phố Hồ Chí Minh"

    with pytest.raises(SystemExit) as exc_info:
        login.parse_args(["--profile-dir", "   "])
    assert exc_info.value.code == 2


# ---------------------------------------------------------------------------
# 2. crawl_gmaps.open_browser with and without --profile-dir (mocked launch)
# ---------------------------------------------------------------------------


def test_open_browser_default_uses_standard_launch_not_persistent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = _install_fake_playwright(monkeypatch)

    with crawl.open_browser() as session:
        assert isinstance(session, crawl.BrowserSession)
        assert session.page is fake.standard_page

    fake.chromium.launch.assert_called_once_with(headless=True)
    fake.chromium.launch_persistent_context.assert_not_called()
    fake.browser.new_context.assert_called_once_with(
        locale=capture.LOCALE,
        timezone_id=capture.TIMEZONE_ID,
        viewport=capture.VIEWPORT,
    )
    fake.standard_context.close.assert_called_once()
    fake.browser.close.assert_called_once()


def test_open_browser_with_profile_dir_uses_persistent_context_and_reuses_first_page(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    existing_page = Mock()
    fake = _install_fake_playwright(monkeypatch, persistent_pages=[existing_page])
    profile_dir = tmp_path / "gmaps-profile"

    with crawl.open_browser(profile_dir=profile_dir) as session:
        assert isinstance(session, crawl.BrowserSession)
        assert session.page is existing_page

    assert profile_dir.is_dir()
    fake.chromium.launch.assert_not_called()
    fake.chromium.launch_persistent_context.assert_called_once_with(
        user_data_dir=str(profile_dir),
        headless=True,
        locale=capture.LOCALE,
        timezone_id=capture.TIMEZONE_ID,
        viewport=capture.VIEWPORT,
    )
    fake.persistent_context.new_page.assert_not_called()
    fake.persistent_context.close.assert_called_once()


def test_open_browser_with_profile_dir_creates_page_when_pages_empty_and_rejects_file(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    fake = _install_fake_playwright(monkeypatch, persistent_pages=[])
    profile_dir = tmp_path / "empty-pages-profile"

    with crawl.open_browser(profile_dir=profile_dir) as session:
        assert session.page is fake.created_persistent_pages[0]

    fake.persistent_context.new_page.assert_called_once()
    fake.persistent_context.close.assert_called_once()

    not_a_dir = tmp_path / "plain-file"
    not_a_dir.write_text("x", encoding="utf-8")
    with pytest.raises(ValueError, match="không phải thư mục"):
        with crawl.open_browser(profile_dir=not_a_dir):
            pass


def test_open_browser_headed_sets_headless_false_for_both_modes(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    fake_standard = _install_fake_playwright(monkeypatch)
    with crawl.open_browser(headed=True) as session:
        assert session.page is fake_standard.standard_page
    fake_standard.chromium.launch.assert_called_once_with(headless=False)
    fake_standard.chromium.launch_persistent_context.assert_not_called()

    existing_page = Mock()
    fake_persistent = _install_fake_playwright(monkeypatch, persistent_pages=[existing_page])
    profile_dir = tmp_path / "headed-profile"
    with crawl.open_browser(profile_dir=profile_dir, headed=True) as session:
        assert session.page is existing_page
    fake_persistent.chromium.launch.assert_not_called()
    fake_persistent.chromium.launch_persistent_context.assert_called_once_with(
        user_data_dir=str(profile_dir),
        headless=False,
        locale=capture.LOCALE,
        timezone_id=capture.TIMEZONE_ID,
        viewport=capture.VIEWPORT,
    )


def test_crawl_main_forwards_profile_dir_to_open_browser(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    input_csv = tmp_path / "places.csv"
    input_csv.write_text(
        "name,name_vi,address,district,category,lat,lng\n"
        "Pho Hoa,Phở Hòa Pasteur,260C Pasteur,Quận 3,food,10.7866905,106.6892627\n",
        encoding="utf-8",
    )
    cache_dir = tmp_path / "cache"
    csv_path = tmp_path / "out.csv"
    profile_dir = tmp_path / "gmaps-profile"

    seen_calls: list[tuple[Path | None, bool]] = []
    detail_url = (FIXTURES / "place_food.url.txt").read_text(encoding="utf-8").strip()
    detail_html = (FIXTURES / "place_food.html").read_text(encoding="utf-8")

    class _StubSession:
        def goto(self, _url: str):
            return detail_url, detail_html, 200

        def screenshot(self, path: Path) -> None:
            path.write_bytes(b"png")

        def download(self, _url: str):
            return "text/html", b""

    @contextmanager
    def _fake_open_browser(profile_dir: Path | None = None, *, headed: bool = False):
        seen_calls.append((profile_dir, headed))
        yield _StubSession()

    monkeypatch.setattr(crawl, "CACHE", cache_dir)
    monkeypatch.setattr(crawl, "CSV_PATH", csv_path)
    monkeypatch.setattr(crawl, "open_browser", _fake_open_browser)
    monkeypatch.setattr(crawl.time, "sleep", Mock())

    rc = crawl.main(["--input", str(input_csv), "--profile-dir", str(profile_dir)])
    assert rc == 0
    assert seen_calls == [(profile_dir, False)]

    rc_headed = crawl.main(
        [
            "--input",
            str(input_csv),
            "--profile-dir",
            str(profile_dir),
            "--refresh",
            "pho-hoa",
            "--headed",
        ]
    )
    assert rc_headed == 0
    assert seen_calls == [(profile_dir, False), (profile_dir, True)]


# ---------------------------------------------------------------------------
# 3. login_gmaps: headed persistent login, HTML analysis, and verification
# ---------------------------------------------------------------------------


def test_open_login_window_launches_headed_persistent_context_and_waits_for_close(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    first_page = Mock()
    fake = _install_fake_playwright(monkeypatch, persistent_pages=[first_page])

    # Simulate user closing both tabs when waiting on the first page.
    def _close_all(*_args, **_kwargs):
        fake.persistent_context.pages.clear()

    first_page.wait_for_event.side_effect = _close_all
    profile_dir = tmp_path / "gmaps-profile"

    login.open_login_window(profile_dir)

    assert profile_dir.is_dir()
    fake.chromium.launch.assert_not_called()
    fake.chromium.launch_persistent_context.assert_called_once_with(
        user_data_dir=str(profile_dir),
        headless=False,
        locale=capture.LOCALE,
        timezone_id=capture.TIMEZONE_ID,
        viewport=capture.VIEWPORT,
    )
    first_page.goto.assert_called_once_with(
        login.ACCOUNTS_URL,
        wait_until="domcontentloaded",
        timeout=capture.GOTO_TIMEOUT_MS,
    )
    maps_page = fake.created_persistent_pages[0]
    maps_page.goto.assert_called_once_with(
        login.MAPS_URL,
        wait_until="domcontentloaded",
        timeout=capture.GOTO_TIMEOUT_MS,
    )
    first_page.bring_to_front.assert_called_once()
    first_page.wait_for_event.assert_called_once_with("close", timeout=0)
    fake.persistent_context.close.assert_called_once()

    # Security: never read cookies or storage_state.
    fake.persistent_context.cookies.assert_not_called()
    fake.persistent_context.storage_state.assert_not_called()

    out = capsys.readouterr().out
    assert login.LOGIN_INSTRUCTION in out


def test_analyze_verification_html_limited_vs_full_view() -> None:
    limited_html = (FIXTURES / "place_food.html").read_text(encoding="utf-8")
    limited = login.analyze_verification_html(limited_html)
    assert limited["is_limited_view"] is True
    assert limited["photo_count"] == 1
    assert limited["has_vnd_symbol"] is False

    full_html = (
        '<div role="main">'
        "<h1>Manwah An Dương Vương</h1>"
        "<span>300–400.000 ₫</span>"
        f'<img src="{PHOTO_HOST}AF1QipOne=w408-h306-k-no">'
        "</div>"
    )
    gallery_html = (
        f'<img src="{PHOTO_HOST}AF1QipTwo=w408-h306-k-no">'
        f'<img src="{PHOTO_HOST}AF1QipThree=w408-h306-k-no">'
        f'<img src="{PHOTO_HOST}AF1QipFour=w408-h306-k-no">'
    )
    full = login.analyze_verification_html(full_html, gallery_html)
    assert full == {
        "gmaps_name": "Manwah An Dương Vương",
        "is_limited_view": False,
        "photo_count": 4,
        "has_vnd_symbol": True,
        "price_text": "300–400.000 ₫",
        "price_tier": "cao",
    }


def test_login_main_runs_window_then_verifies_manwah_and_handles_block(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    profile_dir = tmp_path / "gmaps-profile"
    events: list[tuple[str, object]] = []

    def _fake_login_window(path: Path) -> None:
        events.append(("login", path))

    manwah_url = (
        "https://www.google.com/maps/place/Manwah+An+D%C6%B0%C6%A1ng+V%C6%B0%C6%A1ng/"
        "@10.756839,106.6716,17z/data=!3d10.756839!4d106.6716"
    )
    manwah_html = (
        '<div role="main">'
        "<h1>Manwah An Dương Vương</h1>"
        "<span>300–400.000 ₫</span>"
        f'<img src="{PHOTO_HOST}AF1QipM1=w408-h306-k-no">'
        "</div>"
    )
    gallery_html = (
        f'<img src="{PHOTO_HOST}AF1QipM2=w408-h306-k-no">'
        f'<img src="{PHOTO_HOST}AF1QipM3=w408-h306-k-no">'
        f'<img src="{PHOTO_HOST}AF1QipM4=w408-h306-k-no">'
    )

    class _VerifySession:
        def goto(self, url: str):
            events.append(("goto", url))
            return manwah_url, manwah_html, 200

        def open_photo_gallery(self) -> str:
            events.append(("gallery", True))
            return gallery_html

    @contextmanager
    def _fake_open_browser(profile_dir: Path | None = None, *, headed: bool = False):
        events.append(("verify_open", profile_dir, headed))
        yield _VerifySession()

    monkeypatch.setattr(login, "open_login_window", _fake_login_window)
    monkeypatch.setattr(login, "open_browser", _fake_open_browser)

    rc = login.main(["--profile-dir", str(profile_dir)])
    assert rc == 0
    assert events[0] == ("login", profile_dir)
    assert events[1] == ("verify_open", profile_dir, False)
    assert events[2][0] == "goto" and "Manwah" in str(events[2][1])
    assert events[3] == ("gallery", True)

    out = capsys.readouterr().out
    assert "KHÔNG (Full View)" in out
    assert "Số ảnh tìm thấy: 4" in out
    assert "Có chuỗi '₫': CÓ" in out

    # --verify-only --headed skips open_login_window and forwards headed=True.
    events.clear()
    rc_headed = login.main(["--profile-dir", str(profile_dir), "--verify-only", "--headed"])
    assert rc_headed == 0
    assert events[0] == ("verify_open", profile_dir, True)
    assert all(ev[0] != "login" for ev in events)

    # Blocked response during verification returns BLOCKED_EXIT_CODE (2).
    class _BlockedSession:
        def goto(self, _url: str):
            return "https://www.google.com/sorry/index", "Unusual traffic", 429

    @contextmanager
    def _blocked_open_browser(profile_dir: Path | None = None, *, headed: bool = False):
        yield _BlockedSession()

    rc_blocked, summary_blocked = login.verify_logged_in_session(
        profile_dir,
        browser_factory=lambda: _blocked_open_browser(profile_dir),
    )
    assert rc_blocked == capture.BLOCKED_EXIT_CODE
    assert summary_blocked is None

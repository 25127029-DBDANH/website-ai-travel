# /// script
# requires-python = ">=3.11"
# dependencies = ["playwright>=1.48"]
# ///
"""Mở Chromium có giao diện để Giám đốc tự đăng nhập Google rồi kiểm tra Full View Maps.

Chạy script:
    uv run server/scripts/place_crawl/login_gmaps.py
    uv run server/scripts/place_crawl/login_gmaps.py --profile-dir <dir>

Lưu ý bảo mật:
- Script KHÔNG đọc, in hay lưu mật khẩu, cookie hay token ra log hoặc báo cáo.
- Hồ sơ trình duyệt được lưu cục bộ trong --profile-dir (mặc định nằm trong .gitignore).
"""

from __future__ import annotations

import argparse
import sys
import unicodedata
from collections.abc import Sequence
from pathlib import Path
from urllib.parse import urlsplit

from capture_fixtures import (
    BLOCKED_EXIT_CODE,
    GOTO_TIMEOUT_MS,
    LOCALE,
    TIMEZONE_ID,
    VIEWPORT,
    strip_html,
)
from crawl_gmaps import Blocked, open_browser, search_place
from parse_gmaps import is_blocked, parse_gallery_photos, parse_place_page

SERVER = Path(__file__).resolve().parents[2]
DEFAULT_PROFILE_DIR = SERVER / "scripts/.cache/gmaps-profile"

ACCOUNTS_URL = "https://accounts.google.com/"
MAPS_URL = "https://www.google.com/maps"
VERIFY_PLACE_NAME = "Manwah An Dương Vương"
VERIFY_PLACE_QUERY = "Manwah An Dương Vương, 65 An Dương Vương, Quận 5, Thành phố Hồ Chí Minh"
LIMITED_VIEW_MARKERS: tuple[str, ...] = (
    "chế độ bị hạn chế",
    "limited view",
)
LOGIN_INSTRUCTION = "Hãy tự đăng nhập trong cửa sổ vừa mở, rồi đóng cửa sổ"


def _non_empty_path(raw: str) -> Path:
    cleaned = raw.strip()
    if not cleaned:
        raise argparse.ArgumentTypeError("đường dẫn không được rỗng")
    return Path(cleaned)


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Mở Chromium để tự đăng nhập Google và kiểm tra Google Maps Full View."
    )
    parser.add_argument(
        "--profile-dir",
        type=_non_empty_path,
        default=DEFAULT_PROFILE_DIR,
        metavar="DIR",
        help=f"Thư mục hồ sơ Chromium (mặc định: {DEFAULT_PROFILE_DIR})",
    )
    parser.add_argument(
        "--verify-only",
        action="store_true",
        help="Bỏ qua bước mở cửa sổ đăng nhập, chỉ kiểm tra phiên hiện có trên 1 quán mẫu",
    )
    parser.add_argument(
        "--headed",
        action="store_true",
        help="Mở Chromium có cửa sổ giao diện khi chạy bước kiểm tra phiên (mặc định chạy ẩn)",
    )
    parser.add_argument(
        "--place-name",
        default=VERIFY_PLACE_NAME,
        metavar="NAME",
        help=f"Tên quán kiểm tra (mặc định: {VERIFY_PLACE_NAME})",
    )
    parser.add_argument(
        "--place-query",
        default=None,
        metavar="QUERY",
        help="Chuỗi tìm kiếm Google Maps cho quán kiểm tra (mặc định theo --place-name)",
    )
    return parser.parse_args(argv)


def _wait_until_closed(context) -> None:
    closed = False

    def _on_close(*_args) -> None:
        nonlocal closed
        closed = True

    context.on("close", _on_close)
    while not closed:
        pages = list(context.pages)
        if not pages:
            break
        try:
            pages[0].wait_for_event("close", timeout=0)
        except Exception:
            break


def open_login_window(profile_dir: Path) -> None:
    """Mở Chromium có giao diện với persistent context để người dùng tự đăng nhập rồi đóng."""
    try:
        from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
        from playwright.sync_api import sync_playwright
    except ImportError as exc:
        print(
            "Thiếu playwright. Chạy bằng:\n"
            "  uv run --with playwright playwright install chromium\n"
            "  uv run server/scripts/place_crawl/login_gmaps.py",
            file=sys.stderr,
        )
        raise SystemExit(1) from exc

    resolved = Path(profile_dir).expanduser()
    if resolved.exists() and not resolved.is_dir():
        raise ValueError(f"--profile-dir không phải thư mục: {resolved}")
    resolved.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as driver:
        context = driver.chromium.launch_persistent_context(
            user_data_dir=str(resolved),
            headless=False,
            locale=LOCALE,
            timezone_id=TIMEZONE_ID,
            viewport=VIEWPORT,
        )
        try:
            accounts_page = context.pages[0] if context.pages else context.new_page()
            try:
                accounts_page.goto(
                    ACCOUNTS_URL,
                    wait_until="domcontentloaded",
                    timeout=GOTO_TIMEOUT_MS,
                )
            except PlaywrightTimeoutError:
                pass

            maps_page = context.new_page()
            try:
                maps_page.goto(
                    MAPS_URL,
                    wait_until="domcontentloaded",
                    timeout=GOTO_TIMEOUT_MS,
                )
            except PlaywrightTimeoutError:
                pass

            if hasattr(accounts_page, "bring_to_front"):
                accounts_page.bring_to_front()

            print(LOGIN_INSTRUCTION, flush=True)
            print(
                f"Hồ sơ được lưu cục bộ tại: {resolved}",
                flush=True,
            )
            _wait_until_closed(context)
        finally:
            try:
                context.close()
            except Exception:
                pass


def analyze_verification_html(page_html: str, gallery_html: str = "") -> dict[str, object]:
    """Phân tích HTML đã lọc của trang quán: Limited View, số ảnh, và dấu hiệu mức giá ₫."""
    combined = f"{page_html}\n{gallery_html}" if gallery_html else page_html
    norm_page = unicodedata.normalize("NFC", page_html).casefold()
    norm_combined = unicodedata.normalize("NFC", combined).casefold()
    is_limited = any(
        marker in norm_page or marker in norm_combined for marker in LIMITED_VIEW_MARKERS
    )
    parsed = parse_place_page(page_html)
    photos = parse_gallery_photos(combined, limit=20, primary_url=parsed["photo_url"])
    has_vnd = "₫" in page_html or "₫" in parsed["price_text"]
    return {
        "gmaps_name": parsed["name"],
        "is_limited_view": is_limited,
        "photo_count": len(photos),
        "has_vnd_symbol": has_vnd,
        "price_text": parsed["price_text"],
        "price_tier": parsed["price_tier"],
    }


def verify_logged_in_session(
    profile_dir: Path,
    *,
    headed: bool = False,
    place_name: str = VERIFY_PLACE_NAME,
    place_query: str | None = None,
    browser_factory=None,
) -> tuple[int, dict[str, object] | None]:
    """Mở 1 trang quán bằng profile đã đăng nhập và in kết quả."""
    query = (
        place_query
        if place_query
        else (
            VERIFY_PLACE_QUERY
            if place_name == VERIFY_PLACE_NAME
            else f"{place_name}, Thành phố Hồ Chí Minh"
        )
    )
    factory = (
        (lambda: open_browser(profile_dir=profile_dir, headed=headed))
        if browser_factory is None
        else browser_factory
    )

    try:
        with factory() as session:

            def goto(url: str) -> tuple[str, str]:
                final, raw, status = session.goto(url)
                if is_blocked(final, raw, status):
                    raise Blocked
                if status and status >= 400:
                    raise RuntimeError(f"HTTP {status} khi mở trang kiểm tra")
                if not urlsplit(final).path.startswith("/maps/"):
                    raise RuntimeError("Chưa đến trang Google Maps khi kiểm tra phiên đăng nhập")
                return final, strip_html(raw)

            url, html, _page, _confirmed = search_place(
                query,
                place_name,
                goto,
            )
            gallery_html = ""
            if urlsplit(url).path.startswith("/maps/place/") and hasattr(
                session, "open_photo_gallery"
            ):
                gallery_html = session.open_photo_gallery()
    except Blocked:
        print("BỊ CHẶN – dừng kiểm tra, chạy lại sau ≥ 1 giờ", flush=True)
        return BLOCKED_EXIT_CODE, None

    summary = analyze_verification_html(html, gallery_html)
    limited_text = (
        "CÓ (vẫn ở chế độ bị hạn chế)" if summary["is_limited_view"] else "KHÔNG (Full View)"
    )
    vnd_detail = (
        f" (giá parse được: {summary['price_text']}, tier={summary['price_tier']})"
        if summary["price_text"]
        else ""
    )
    vnd_text = f"CÓ{vnd_detail}" if summary["has_vnd_symbol"] else "KHÔNG"

    print(f"\nKết quả kiểm tra trang quán ({place_name}):", flush=True)
    print(f'- Còn chữ "chế độ bị hạn chế": {limited_text}', flush=True)
    print(f"- Số ảnh tìm thấy: {summary['photo_count']}", flush=True)
    print(f"- Có chuỗi '₫': {vnd_text}", flush=True)
    return 0, summary


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    if not args.verify_only:
        open_login_window(args.profile_dir)
    rc, _summary = verify_logged_in_session(
        args.profile_dir,
        headed=args.headed,
        place_name=args.place_name,
        place_query=args.place_query,
    )
    return rc


if __name__ == "__main__":
    raise SystemExit(main())

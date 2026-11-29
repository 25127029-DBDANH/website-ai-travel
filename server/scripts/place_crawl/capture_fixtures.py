# /// script
# requires-python = ">=3.11"
# dependencies = ["playwright>=1.48"]
# ///
"""Chụp tối đa 5 trang Google Maps thật làm HTML fixture cho test parser crawler.

Cài trình duyệt Chromium lần đầu:
    uv run --with playwright playwright install chromium

Chạy script:
    uv run server/scripts/place_crawl/capture_fixtures.py
    uv run server/scripts/place_crawl/capture_fixtures.py --closed-query "<tên quán đã đóng cửa>"
"""

from __future__ import annotations

import argparse
import random
import re
import sys
import time
from html.parser import HTMLParser
from pathlib import Path
from typing import TYPE_CHECKING, Callable, Sequence
from urllib.parse import urlencode

if TYPE_CHECKING:
    from playwright.sync_api import Page

REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURES_DIR = REPO_ROOT / "server" / "app" / "tests" / "fixtures" / "gmaps"
SCREENSHOT_DIR = REPO_ROOT / "server" / "scripts" / ".cache" / "fixtures_png"

FIXTURE_QUERIES: dict[str, str | None] = {
    "place_attraction": "Chợ Bến Thành, Lê Lợi, Quận 1, Thành phố Hồ Chí Minh",
    "place_food": "Phở Hòa Pasteur, 260C Pasteur, Quận 3, Thành phố Hồ Chí Minh",
    "place_cafe": "Cộng Cà Phê, 26 Lý Tự Trọng, Quận 1, Thành phố Hồ Chí Minh",
    "result_list": "bánh xèo Quận 1 Thành phố Hồ Chí Minh",
    "place_closed": None,
}

VIEWPORT = {"width": 1280, "height": 900}
LOCALE = "vi-VN"
TIMEZONE_ID = "Asia/Ho_Chi_Minh"

GOTO_TIMEOUT_MS = 30_000
CONTENT_WAIT_TIMEOUT_MS = 20_000
DETAIL_WAIT_TIMEOUT_MS = 6_000
MIN_SLEEP_SECONDS = 4.0
MAX_SLEEP_SECONDS = 8.0
MAX_FIXTURE_BYTES = 200 * 1024
BLOCKED_EXIT_CODE = 2

STRIP_TAGS = frozenset({"script", "style", "svg", "noscript"})
CONSENT_BUTTON_RE = re.compile(
    r"(Chấp nhận tất cả|Accept all|Tôi đồng ý)",
    re.IGNORECASE,
)
BLOCKED_HTML_MARKERS: tuple[str, ...] = (
    "unusual traffic",
    "lưu lượng truy cập bất thường",
)


class _HtmlStripper(HTMLParser):
    """Lọc bỏ script, style, svg, noscript và comment, giữ nguyên thuộc tính các thẻ còn lại."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self._parts: list[str] = []
        self._skip_stack: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag_lower = tag.lower()
        if self._skip_stack:
            if tag_lower in STRIP_TAGS:
                self._skip_stack.append(tag_lower)
            return
        if tag_lower in STRIP_TAGS:
            self._skip_stack.append(tag_lower)
            return
        raw = self.get_starttag_text()
        if raw is not None:
            self._parts.append(raw)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag_lower = tag.lower()
        if self._skip_stack or tag_lower in STRIP_TAGS:
            return
        raw = self.get_starttag_text()
        if raw is not None:
            self._parts.append(raw)

    def handle_endtag(self, tag: str) -> None:
        tag_lower = tag.lower()
        if self._skip_stack:
            if tag_lower in self._skip_stack:
                while self._skip_stack:
                    if self._skip_stack.pop() == tag_lower:
                        break
            return
        if tag_lower in STRIP_TAGS:
            return
        self._parts.append(f"</{tag}>")

    def handle_data(self, data: str) -> None:
        if not self._skip_stack:
            self._parts.append(data)

    def handle_entityref(self, name: str) -> None:
        if not self._skip_stack:
            self._parts.append(f"&{name};")

    def handle_charref(self, name: str) -> None:
        if not self._skip_stack:
            self._parts.append(f"&#{name};")

    def handle_comment(self, data: str) -> None:
        return

    def handle_decl(self, decl: str) -> None:
        if not self._skip_stack:
            self._parts.append(f"<!{decl}>")

    def handle_pi(self, data: str) -> None:
        if not self._skip_stack:
            self._parts.append(f"<?{data}>")

    def unknown_decl(self, data: str) -> None:
        if not self._skip_stack:
            self._parts.append(f"<![{data}]>")

    def get_html(self) -> str:
        return "".join(self._parts)


def strip_html(html: str) -> str:
    """Bỏ toàn bộ thẻ <script>, <style>, <svg>, <noscript> và comment HTML.

    Giữ nguyên các thuộc tính của các thẻ còn lại (src, aria-label, href, class, data-*).
    """
    stripper = _HtmlStripper()
    stripper.feed(html)
    stripper.close()
    # Trang Maps nhúng key API công khai của Google; che đi để gitleaks không chặn fixture.
    return _GOOGLE_KEY_RE.sub("AIza_REDACTED_PUBLIC_MAPS_KEY", stripper.get_html())


_GOOGLE_KEY_RE = re.compile(r"AIza[0-9A-Za-z_\-]{35}")


def build_search_url(query: str) -> str:
    """Tạo URL tìm kiếm Google Maps cho một truy vấn địa điểm."""
    params = urlencode({"api": "1", "query": query})
    return f"https://www.google.com/maps/search/?{params}"


def is_blocked(url: str, html: str, status_code: int | None = None) -> bool:
    """Kiểm tra trang có bị Google chặn (/sorry/, HTTP 429, thông báo lưu lượng bất thường)."""
    if status_code == 429:
        return True
    if "/sorry/" in url.lower():
        return True
    html_lower = html.lower()
    return any(marker in html_lower for marker in BLOCKED_HTML_MARKERS)


def build_query_plan(
    closed_query: str | None = None,
    only_keys: Sequence[str] | None = None,
) -> list[tuple[str, str]]:
    """Tạo danh sách (key, query) cần chụp từ hằng FIXTURE_QUERIES và tham số CLI."""
    selected = set(only_keys) if only_keys else None
    plan: list[tuple[str, str]] = []
    cleaned_closed = (closed_query or "").strip()

    for key, default_query in FIXTURE_QUERIES.items():
        if selected is not None and key not in selected:
            continue
        query = cleaned_closed if key == "place_closed" else default_query
        if not query:
            continue
        plan.append((key, query))
    return plan


def _safe_page_content(page: Page) -> str:
    """Đọc HTML trang an toàn nếu SPA đang giữa bước chuyển hướng."""
    for attempt in range(3):
        try:
            return page.content()
        except Exception:
            if attempt == 2:
                raise
            page.wait_for_load_state("domcontentloaded", timeout=5_000)
    return ""


def _dismiss_cookie_consent(
    page: Page,
    timeout_error_cls: type[Exception],
    timeout_ms: int,
    button_name: re.Pattern[str] = CONSENT_BUTTON_RE,
) -> bool:
    """Bấm nút đồng ý cookie nếu hộp thoại xuất hiện; không có thì bỏ qua."""
    button = page.get_by_role("button", name=button_name).first
    try:
        button.wait_for(state="visible", timeout=timeout_ms)
    except timeout_error_cls:
        return False

    was_consent_page = "consent.google" in page.url.lower()
    button.click(timeout=5_000)
    if was_consent_page:
        try:
            page.wait_for_url(
                lambda u: "consent.google" not in u.lower(),
                timeout=15_000,
            )
        except timeout_error_cls:
            pass
    return True


def _get_h1_info(page: Page) -> tuple[bool, str]:
    """Trả về (có thẻ h1 hay không, text của h1 đầu tiên nếu có)."""
    visible_h1 = page.locator("h1 >> visible=true")
    if visible_h1.count() > 0:
        return True, visible_h1.first.inner_text().strip()
    any_h1 = page.locator("h1")
    if any_h1.count() > 0:
        return True, (any_h1.first.text_content() or "").strip()
    return False, ""


def _print_blocked(key: str, url: str) -> None:
    print(f"BỊ CHẶN – dừng tại {key} (url={url}), chạy lại sau ≥ 1 giờ", flush=True)


def open_maps_page(
    page: Page,
    search_url: str,
    key: str,
    timeout_error_cls: type[Exception],
    *,
    first: bool,
    consent_name: re.Pattern[str] = CONSENT_BUTTON_RE,
    blocked: Callable[[str, str, int | None], bool] = is_blocked,
) -> tuple[str, str, int | None]:
    """Mở trang, xử lý consent, rồi chờ DOM và ảnh trên cùng một tab."""
    response = page.goto(
        search_url,
        wait_until="domcontentloaded",
        timeout=GOTO_TIMEOUT_MS,
    )
    status_code = response.status if response is not None else None

    initial_html = _safe_page_content(page)
    if blocked(page.url, initial_html, status_code):
        return page.url, initial_html, status_code

    consent_timeout = 3_000 if (first or "consent.google" in page.url.lower()) else 1_000
    if _dismiss_cookie_consent(page, timeout_error_cls, consent_timeout, consent_name):
        post_consent_html = _safe_page_content(page)
        if blocked(page.url, post_consent_html, None):
            return page.url, post_consent_html, status_code

    heading = page.locator("h1 >> visible=true")
    feed = page.locator('div[role="feed"] >> visible=true')
    ready_locator = heading.or_(feed)
    try:
        ready_locator.first.wait_for(
            state="visible",
            timeout=CONTENT_WAIT_TIMEOUT_MS,
        )
    except timeout_error_cls:
        print(
            f'  Cảnh báo: [{key}] quá 20s chưa thấy h1 hoặc div[role="feed"].',
            flush=True,
        )

    if heading.count() and not feed.count():
        try:
            page.wait_for_function(
                r"""() => {
                    const path = location.pathname;
                    if (!path.startsWith('/maps/place/') || !/(?:!3d|@)-?\d/.test(path)) {
                        return false;
                    }
                    const main = document.querySelector('[role="main"]') ?? document;
                    return Array.from(main.querySelectorAll('img[src]')).some(img => {
                        if (img.closest('[role="feed"], [role="article"]')) return false;
                        if (!URL.canParse(img.src)) return false;
                        const url = new URL(img.src);
                        return /(^|\.)googleusercontent\.com$/.test(url.hostname)
                            && (Number(url.pathname.match(/=w(\d+)/)?.[1]) > 100
                                || img.naturalWidth > 100);
                    });
                }""",
                timeout=DETAIL_WAIT_TIMEOUT_MS,
            )
        except timeout_error_cls:
            pass

    final_url = page.url
    raw_html = _safe_page_content(page)
    return final_url, raw_html, status_code


def capture_queries(
    queries: Sequence[tuple[str, str]],
    fixtures_dir: Path = FIXTURES_DIR,
    screenshot_dir: Path = SCREENSHOT_DIR,
) -> int:
    """Mở 1 trình duyệt Chromium headless, chụp tuần tự từng truy vấn và lưu fixture."""
    try:
        from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
        from playwright.sync_api import sync_playwright
    except ImportError as exc:
        print(
            "Thiếu playwright. Chạy bằng:\n"
            "  uv run --with playwright playwright install chromium\n"
            "  uv run server/scripts/place_crawl/capture_fixtures.py",
            file=sys.stderr,
        )
        raise SystemExit(1) from exc

    fixtures_dir.mkdir(parents=True, exist_ok=True)
    screenshot_dir.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = None
        try:
            context = browser.new_context(
                locale=LOCALE,
                timezone_id=TIMEZONE_ID,
                viewport=VIEWPORT,
            )
            page = context.new_page()

            for idx, (key, query) in enumerate(queries):
                search_url = build_search_url(query)
                final_url, raw_html, status_code = open_maps_page(
                    page, search_url, key, PlaywrightTimeoutError, first=idx == 0
                )
                if is_blocked(final_url, raw_html, status_code):
                    _print_blocked(key, final_url)
                    return BLOCKED_EXIT_CODE

                cleaned_html = strip_html(raw_html)
                html_bytes = cleaned_html.encode("utf-8")
                size_kb = len(html_bytes) / 1024

                html_path = fixtures_dir / f"{key}.html"
                url_path = fixtures_dir / f"{key}.url.txt"
                png_path = screenshot_dir / f"{key}.png"

                html_path.write_text(cleaned_html, encoding="utf-8")
                url_path.write_text(f"{final_url}\n", encoding="utf-8")
                page.screenshot(path=str(png_path))

                has_h1, h1_text = _get_h1_info(page)
                h1_display = (
                    f'có ("{h1_text}")' if (has_h1 and h1_text) else ("có" if has_h1 else "không")
                )
                print(
                    f"[{key}] url={final_url} | html={size_kb:.1f} KB | h1={h1_display}",
                    flush=True,
                )

                if len(html_bytes) > MAX_FIXTURE_BYTES:
                    print(
                        f"  CẢNH BÁO: {html_path.name} nặng {size_kb:.1f} KB (> 200 KB), "
                        "không cắt thêm.",
                        flush=True,
                    )

                if idx < len(queries) - 1:
                    delay = random.uniform(MIN_SLEEP_SECONDS, MAX_SLEEP_SECONDS)
                    print(f"  Nghỉ {delay:.1f}s trước truy vấn tiếp theo...", flush=True)
                    time.sleep(delay)
        finally:
            if context is not None:
                context.close()
            browser.close()

    return 0


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    """Phân tích tham số dòng lệnh."""
    parser = argparse.ArgumentParser(
        description="Chụp trang Google Maps thật làm HTML fixture cho test parser crawler.",
    )
    parser.add_argument(
        "--closed-query",
        default=None,
        help="Truy vấn cho fixture place_closed (bỏ qua nếu không truyền).",
    )
    parser.add_argument(
        "--only",
        nargs="+",
        choices=list(FIXTURE_QUERIES.keys()),
        default=None,
        help="Chỉ chụp các key chỉ định (mặc định chụp tất cả truy vấn có sẵn).",
    )
    args = parser.parse_args(argv)
    if args.only and "place_closed" in args.only and not (args.closed_query or "").strip():
        parser.error("--only place_closed cần truyền kèm --closed-query")
    return args


def main(argv: Sequence[str] | None = None) -> int:
    """Điểm vào chính của script chụp fixture Google Maps."""
    args = parse_args(argv)
    queries = build_query_plan(closed_query=args.closed_query, only_keys=args.only)
    if not queries:
        print("Không có truy vấn nào để chụp.", file=sys.stderr)
        return 1
    if not (args.closed_query or "").strip() and (args.only is None):
        print("Bỏ qua place_closed (không truyền --closed-query).", flush=True)
    return capture_queries(queries)


if __name__ == "__main__":
    raise SystemExit(main())

"""Parse saved Google Maps pages without a browser or third-party packages."""

import html as html_lib
import math
import re
import unicodedata
from collections.abc import Iterable
from html.parser import HTMLParser
from urllib.parse import unquote, urljoin, urlsplit
from xml.etree.ElementTree import Element, TreeBuilder

from capture_fixtures import STRIP_TAGS, strip_html
from capture_fixtures import is_blocked as traffic_blocked

VOID = set("area base br col embed hr img input link meta param source track wbr".split())
NUMBER = r"([0-9]+(?:\.[0-9]+)?)"
PIN = re.compile(r"!3d" + NUMBER + r"!4d" + NUMBER + r"(?=[!/?#]|$)")
CAMERA = re.compile(r"@" + NUMBER + "," + NUMBER + r"(?=[,/?#]|$)")
SIZE = re.compile(r"=(?:w|s)(\d+)(?:-h(\d+))?(?:-[\w-]+)?$")
PHOTO_PARAM = re.compile(r"=(?:w|s|h)(\d+)(?:-h(\d+))?(?:-[\w-]+)?$")
BG_IMAGE_URL = re.compile(r"""background-image\s*:\s*url\(\s*(['"]?)(.*?)\1\s*\)""", re.I)
AVATAR_PATH = re.compile(r"/(?:a|a-)/")
MENU_OR_ADD_PHOTO = re.compile(r"\b(?:thực\s*đơn|menu|thêm\s*ảnh|add\s*photos?)\b", re.I)
STREETVIEW_LABEL = re.compile(r"\b(?:chế\s*độ\s*xem\s*đường\s*phố|street\s*view)\b", re.I)
RELATED_CARD_CLASSES = frozenset({"Lnaw4c", "Nv2PK"})
EXCLUDED_PRICE_CLASSES = frozenset(
    {
        "LSg1b",
        "w7hJoc",
        "NFP9ae",
        "dgtrF",
        "Cbys4b",
        "OXYjof",
        "QqtZTe",
        "dYIbuf",
        "AtDwDd",
        "fT414d",
        "plVN2c",
        "HgKUEe",
        "Lnaw4c",
        "Nv2PK",
        "VpMB0",
    }
)
NIGHTLY_PRICE = re.compile(r"\b(?:mỗi\s+đêm|per\s+night)\b|/\s*(?:đêm|night)\b", re.I)
TOUR_TICKET_TEXT = re.compile(
    r"h(?:ủy|uỷ)\s+miễn\s+phí|free\s+cancellation|bao\s+gồm\s+phí\s+vào\s+cửa|"
    r"vé\s+vào\s+cửa|admission\s+included|các\s+mức\s+giá\s+khác\s+từ",
    re.I,
)
_VND_NUM = r"(?:\d{1,3}(?:[.,]\d{3})+|\d+)"
_MULT = r"(?:\s*([NnKk])(?![A-Za-zÀ-ỹ]))?"
PRICE_RANGE_SUFFIX = re.compile(rf"(?<!\d)({_VND_NUM}){_MULT}\s*([–—−-])\s*({_VND_NUM}){_MULT}\s*₫")
PRICE_RANGE_PREFIX = re.compile(
    rf"(?<!\d)(?<!\d )₫\s*({_VND_NUM}){_MULT}\s*([–—−-])\s*({_VND_NUM}){_MULT}(?![\d.,])"
)
PRICE_PLUS = re.compile(
    rf"(?:₫\s*({_VND_NUM}){_MULT}\s*\+|"
    rf"(?<!\d)({_VND_NUM}){_MULT}\s*(?:₫\s*\+|\+\s*₫))"
)
PRICE_ABOVE = re.compile(
    rf"\b(?:trên|hơn|over)\s+(?:₫\s*({_VND_NUM}){_MULT}|({_VND_NUM}){_MULT}\s*₫)",
    re.I,
)
PRICE_BELOW = re.compile(
    rf"\b(?:dưới|under)\s+(?:₫\s*({_VND_NUM}){_MULT}|({_VND_NUM}){_MULT}\s*₫)",
    re.I,
)
PRICE_PER_PERSON = re.compile(
    rf"(?<!\d)({_VND_NUM}){_MULT}\s*₫\s*(?:mỗi\s+người|/\s*người|per\s+person)\b",
    re.I,
)
PRICE_SYMBOL = re.compile(r"(?:^|[\s·•|:()])(₫{1,4}|\${1,4})(?=$|[\s·•|)])")
PRICE_LABEL_PREFIX = re.compile(r"^(?:mức\s+giá|giá|price(?:\s+level|\s+range)?)\s*:\s*", re.I)
PRICE_LABEL_TIERS: dict[str, str] = {
    "rẻ": "re",
    "giá rẻ": "re",
    "bình dân": "re",
    "inexpensive": "re",
    "cheap": "re",
    "giá vừa phải": "vua",
    "vừa phải": "vua",
    "trung bình": "vua",
    "moderate": "vua",
    "moderately priced": "vua",
    "đắt": "cao",
    "rất đắt": "cao",
    "expensive": "cao",
    "very expensive": "cao",
    "pricey": "cao",
}
SCORE = r"[0-5](?:[.,]\d+)?"
STARS = re.compile(rf"({SCORE})\s+(?:sao|stars?)\b", re.I)
TOTAL = r"(\d{1,3}(?:[.,]\d{3})+|\d+)"
LABELED_COUNT = re.compile(r"(?<![\w.,])" + TOTAL + r"\s+(?:bài đánh giá|reviews?)\b", re.I)
PAREN_COUNT = re.compile(r"(?<!rgb)\(\s*" + TOTAL + r"\s*\)", re.I)
RATED_COUNT = re.compile(rf"{SCORE}(?:\s+(?:sao|stars?))?\s*{PAREN_COUNT.pattern}", re.I)
PERMANENT_CLOSURE = re.compile(
    r"\b(?:(?:đã\s+)?đóng cửa vĩnh viễn|permanently closed)\b",
    re.IGNORECASE,
)
TEMP_CLOSURE = re.compile(
    r"\b(?:tạm thời đóng cửa|temporarily closed)\b",
    re.IGNORECASE,
)
CLOSURE = re.compile(
    rf"{PERMANENT_CLOSURE.pattern}|{TEMP_CLOSURE.pattern}",
    re.IGNORECASE,
)
CITY_SYNONYMS = re.compile(
    r"\btp\.\s*hcm\b|\btp\s+hcm\b|\btphcm\b|\bhcmc\b|\bhcm\b|"
    r"\btp\.\s*hồ\s+chí\s+minh\b|\btp\s+hồ\s+chí\s+minh\b|"
    r"\btp\.\s*ho\s+chi\s+minh\b|\btp\s+ho\s+chi\s+minh\b|"
    r"\bthành\s+phố\s+hồ\s+chí\s+minh\b|\bthanh\s+pho\s+ho\s+chi\s+minh\b|"
    r"\bsài\s+gòn\b|\bsai\s+gon\b|\bsaigon\b",
    re.IGNORECASE,
)
STOP_PATTERNS = re.compile(
    r"\bthành\s+phố\b|\bthanh\s+pho\b|\bhồ\s+chí\s+minh\b|\bho\s+chi\s+minh\b|"
    r"\btp\.|\btp\b|"
    r"\bquận(?:\s+\d{1,2}\b)?|\bquan\s+\d{1,2}\b|"
    r"\bq\.\s*\d{1,2}\b|\bq\.|\bq\d{1,2}\b|"
    r"\bđường\b|\bđ\.|\bd\.(?=\s*[a-zà-ỹ])",
    re.IGNORECASE,
)
CATEGORY_KEYWORDS: dict[str, tuple[str, ...]] = {
    "food": (
        "nha hang",
        "quan an",
        "quan pho",
        "quan mi",
        "quan sup",
        "quan chao",
        "quan bun",
        "quan com",
        "quan oc",
        "quan nuong",
        "quan lau",
        "quan chay",
        "tiem banh",
        "cua hang banh",
        "cua hang sandwich",
        "banh mi",
        "banh ngot",
        "trang mieng",
        "cua hang kem",
        "am thuc",
        "do an",
        "restaurant",
        "eatery",
        "diner",
        "bistro",
        "bakery",
        "noodle",
        "seafood",
        "buffet",
        "bbq",
        "grill",
        "pizza",
        "sushi",
        "ramen",
        "steak",
        "food",
    ),
    "cafe": (
        "ca phe",
        "cafe",
        "coffee",
        "espresso",
        "quan tra",
        "tra sua",
        "tra tran chau",
        "phong tra",
        "tea",
        "do uong",
        "thuc uong",
        "nuoc ep",
        "sinh to",
        "tiem banh",
        "bakery",
        "rooftop",
        "lounge",
        "bar",
    ),
    "attraction": (
        "diem thu hut",
        "du lich",
        "tham quan",
        "di tich",
        "di san",
        "lich su",
        "bieu tuong",
        "cong trinh",
        "dai quan sat",
        "toa nha",
        "thap",
        "cau",
        "quang truong",
        "pho di bo",
        "cong vien",
        "ho",
        "ben du thuyen",
        "ben pha",
        "ben tau",
        "kenh",
        "channel",
        "cho",
        "trung tam thuong mai",
        "bao tang",
        "nha tho",
        "chua",
        "den",
        "dinh",
        "attraction",
        "tourist",
        "landmark",
        "monument",
        "observation",
        "park",
        "market",
        "museum",
    ),
    "culture": (
        "bao tang",
        "museum",
        "nghe thuat",
        "art",
        "phong trung bay",
        "gallery",
        "nha tho",
        "church",
        "cathedral",
        "chua",
        "pagoda",
        "temple",
        "den",
        "mieu",
        "hoi quan",
        "thanh that",
        "ton giao",
        "di tich",
        "di san",
        "lich su",
        "historic",
        "heritage",
        "van hoa",
        "culture",
        "cultural",
        "nha hat",
        "opera",
        "theater",
        "theatre",
        "hieu sach",
        "nha sach",
        "thu vien",
        "buu dien",
        "dinh",
        "diem thu hut",
        "du lich",
        "tourist",
    ),
    "park": (
        "cong vien",
        "park",
        "vuon",
        "garden",
        "thao cam vien",
        "so thu",
        "zoo",
        "sinh thai",
        "khu du lich",
        "ho",
        "kenh",
        "quang truong",
        "diem thu hut",
    ),
    "shopping": (
        "trung tam thuong mai",
        "trung tam mua sam",
        "shopping",
        "mall",
        "plaza",
        "cho",
        "market",
        "sieu thi",
        "supermarket",
        "cua hang",
        "store",
        "shop",
        "bach hoa",
        "hieu sach",
        "nha sach",
    ),
    "entertainment": (
        "giai tri",
        "entertainment",
        "vui choi",
        "amusement",
        "rap chieu phim",
        "cinema",
        "bar",
        "pub",
        "club",
        "hop dem",
        "nightclub",
        "lounge",
        "karaoke",
        "bowling",
        "arcade",
        "san khau",
        "nha hat",
        "bieu dien",
        "so thu",
        "zoo",
        "diem thu hut",
    ),
}


class _Document(HTMLParser):
    """Build a searchable tree from HTML (including unclosed HTML void elements)."""

    def __init__(self, html: str):
        super().__init__()
        self.tree = TreeBuilder()
        self.root = self.tree.start("document", {})
        self.tags: list[str] = []
        self.feed(html)
        self.close()
        while self.tags:
            self.tree.end(self.tags.pop())
        self.tree.end("document")

    def handle_starttag(self, tag, attrs):
        self.tree.start(tag, {k: v or "" for k, v in attrs})
        if tag in VOID:
            self.tree.end(tag)
        else:
            self.tags.append(tag)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if tag in self.tags:
            while self.tags:
                closed = self.tags.pop()
                self.tree.end(closed)
                if closed == tag:
                    break

    def handle_data(self, data):
        self.tree.data(data)


def _text(node: Element | None) -> str:
    return " ".join(" ".join(node.itertext()).split()) if node is not None else ""


def parse_coords_from_url(url: str) -> tuple[float, float] | None:
    path = unquote(url.partition("?")[0].partition("#")[0])
    match = PIN.search(path) if "!3d" in path else CAMERA.search(path)
    if match:
        lat, lng = map(float, match.groups())
        if 0 <= lat <= 90 and 0 <= lng <= 180:
            return lat, lng
    return None


def _is_googleusercontent_host(host: str) -> bool:
    return host == "googleusercontent.com" or host.endswith(".googleusercontent.com")


def _photo_size(url: str) -> re.Match | None:
    parts = urlsplit(url)
    host = parts.hostname or ""
    if parts.scheme == "https" and _is_googleusercontent_host(host):
        return SIZE.search(parts.path)
    return None


def photo_canonical_key(url: str) -> str:
    raw = url.strip()
    if not raw:
        return ""
    parts = urlsplit(raw)
    if parts.scheme in {"http", "https"} and _is_googleusercontent_host(parts.hostname or ""):
        clean_path = PHOTO_PARAM.sub("", parts.path)
        return parts._replace(path=clean_path, query="", fragment="").geturl()
    return raw


def upscale_photo_url(url: str, width: int = 800) -> str:
    match = _photo_size(url)
    if not match:
        return url
    parts = urlsplit(url)
    size = f"=w{width}-h{width * 3 // 4}-k-no" if match[2] else f"=w{width}"
    return parts._replace(path=parts.path[: match.start()] + size).geturl()


def _classify_photo_candidate(url: str) -> tuple[bool, bool]:
    """Return (accepted, is_streetview_fallback) for a candidate photo URL."""
    raw = url.strip()
    if not raw:
        return False, False
    parts = urlsplit(raw)
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or not _is_googleusercontent_host(host):
        return False, False
    if AVATAR_PATH.search(parts.path):
        return False, False
    if (param := PHOTO_PARAM.search(parts.path)) and int(param[1]) <= 100:
        return False, False
    is_streetview = "streetviewpixels" in raw.lower() or "/gps-proxy/" in parts.path.lower()
    return True, is_streetview


def parse_gallery_photos(html: str, limit: int = 4, *, primary_url: str = "") -> list[str]:
    if limit <= 0:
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

    def _ancestor_flags(node: Element) -> tuple[bool, bool]:
        cur: Element | None = node
        streetview = False
        while cur is not None and cur is not root and cur.get("role") != "main":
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
            if MENU_OR_ADD_PHOTO.search(norm_attrs):
                return True, False
            if STREETVIEW_LABEL.search(norm_attrs):
                streetview = True
            if cur.tag in {"button", "a"}:
                btn_text = unicodedata.normalize("NFC", _text(cur))
                if len(btn_text) <= 80 and MENU_OR_ADD_PHOTO.search(btn_text):
                    return True, False
                if len(btn_text) <= 80 and STREETVIEW_LABEL.search(btn_text):
                    streetview = True
            cur = parents.get(cur)
        return False, streetview

    preferred: list[str] = []
    fallbacks: list[str] = []
    seen_preferred: set[str] = set()
    seen_fallbacks: set[str] = set()

    def _add(raw_url: str, *, extra_streetview: bool = False) -> None:
        ok, is_sv = _classify_photo_candidate(raw_url)
        if not ok:
            return
        key = photo_canonical_key(raw_url)
        if not key:
            return
        upscaled = upscale_photo_url(raw_url, width=800)
        if is_sv or extra_streetview:
            if key not in seen_fallbacks:
                seen_fallbacks.add(key)
                fallbacks.append(upscaled)
        elif key not in seen_preferred:
            seen_preferred.add(key)
            preferred.append(upscaled)

    if primary_url:
        _add(primary_url)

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
        excluded, is_sv = _ancestor_flags(node)
        if excluded:
            continue
        for candidate in urls_on_node:
            _add(candidate, extra_streetview=is_sv)

    chosen = preferred if preferred else fallbacks
    return chosen[:limit]


def _parse_vnd_int(raw: str, mult: str | None = None) -> int:
    val = int(raw.replace(".", "").replace(",", ""))
    if mult and mult.lower() in {"n", "k"} and val < 10_000:
        val *= 1_000
    return val


def _tier_from_vnd(min_vnd: int | None, max_vnd: int | None) -> str:
    if min_vnd is not None and min_vnd >= 300_000:
        return "cao"
    rep = max_vnd if max_vnd is not None else min_vnd
    if rep is None:
        return ""
    if rep <= 100_000:
        return "re"
    if rep <= 300_000:
        return "vua"
    return "cao"


def _tier_from_symbol(sym: str) -> str:
    count = len(sym)
    if count == 1:
        return "re"
    if count == 2:
        return "vua"
    return "cao"


def _extract_numeric_price(text: str) -> dict[str, str | int | None] | None:
    clean = " ".join(unicodedata.normalize("NFC", text).split())
    if not clean or NIGHTLY_PRICE.search(clean) or TOUR_TICKET_TEXT.search(clean):
        return None

    for pattern in (PRICE_RANGE_SUFFIX, PRICE_RANGE_PREFIX):
        if match := pattern.search(clean):
            raw_min, mult_min, _dash, raw_max, mult_max = match.groups()
            max_vnd = _parse_vnd_int(raw_max, mult_max)
            if max_vnd < 1_000:
                continue
            min_vnd = _parse_vnd_int(raw_min, mult_min)
            if not mult_min and 1 < min_vnd < 1_000 and max_vnd >= 10_000:
                min_vnd *= 1_000
            return {
                "price_text": " ".join(match[0].split()),
                "price_min_vnd": min_vnd,
                "price_max_vnd": max_vnd,
                "price_tier": _tier_from_vnd(min_vnd, max_vnd),
            }

    if match := PRICE_PLUS.search(clean):
        raw_num = match[1] or match[3]
        mult = match[2] or match[4]
        min_vnd = _parse_vnd_int(raw_num, mult)
        return {
            "price_text": " ".join(match[0].split()),
            "price_min_vnd": min_vnd,
            "price_max_vnd": None,
            "price_tier": _tier_from_vnd(min_vnd, None),
        }

    if match := PRICE_ABOVE.search(clean):
        raw_num = match[1] or match[3]
        mult = match[2] or match[4]
        min_vnd = _parse_vnd_int(raw_num, mult)
        return {
            "price_text": " ".join(match[0].split()),
            "price_min_vnd": min_vnd,
            "price_max_vnd": None,
            "price_tier": _tier_from_vnd(min_vnd, None),
        }

    if match := PRICE_BELOW.search(clean):
        raw_num = match[1] or match[3]
        mult = match[2] or match[4]
        max_vnd = _parse_vnd_int(raw_num, mult)
        return {
            "price_text": " ".join(match[0].split()),
            "price_min_vnd": None,
            "price_max_vnd": max_vnd,
            "price_tier": _tier_from_vnd(None, max_vnd),
        }

    if match := PRICE_PER_PERSON.search(clean):
        val = _parse_vnd_int(match[1], match[2])
        price_str = f"{match[1]}{' ' + match[2] if match[2] else ''} ₫"
        return {
            "price_text": " ".join(price_str.split()),
            "price_min_vnd": val,
            "price_max_vnd": val,
            "price_tier": _tier_from_vnd(val, val),
        }

    return None


def _extract_symbol_or_label_price(label: str, text: str) -> dict[str, str | int | None] | None:
    norm_label = " ".join(unicodedata.normalize("NFC", label).split()).strip(" .·")
    norm_text = " ".join(unicodedata.normalize("NFC", text).split())
    if NIGHTLY_PRICE.search(norm_label) or NIGHTLY_PRICE.search(norm_text):
        return None
    if TOUR_TICKET_TEXT.search(norm_label) or TOUR_TICKET_TEXT.search(norm_text):
        return None

    label_core = PRICE_LABEL_PREFIX.sub("", norm_label).strip().casefold()
    label_tier = PRICE_LABEL_TIERS.get(label_core)

    sym_match = PRICE_SYMBOL.search(norm_text) or PRICE_SYMBOL.search(norm_label)
    if label_tier:
        display = sym_match[1] if sym_match else PRICE_LABEL_PREFIX.sub("", norm_label).strip()
        return {
            "price_text": display,
            "price_min_vnd": None,
            "price_max_vnd": None,
            "price_tier": label_tier,
        }

    if sym_match:
        symbol = sym_match[1]
        return {
            "price_text": symbol,
            "price_min_vnd": None,
            "price_max_vnd": None,
            "price_tier": _tier_from_symbol(symbol),
        }

    return None


def parse_price(main_or_html: Element | str) -> dict[str, str | int | None]:
    empty: dict[str, str | int | None] = {
        "price_text": "",
        "price_min_vnd": None,
        "price_max_vnd": None,
        "price_tier": "",
    }
    if isinstance(main_or_html, str):
        if not main_or_html.strip():
            return empty
        root = _Document(main_or_html).root
        main = root.find(".//*[@role='main']")
        if main is None:
            main = root
        for parent in main.iter():
            for node in list(parent):
                if node.tag in STRIP_TAGS or node.get("role") in {"article", "feed"}:
                    parent.remove(node)
    else:
        main = main_or_html

    parents = {child: parent for parent in main.iter() for child in parent}
    ancestors_with_h1: set[Element] = set()
    for h1 in main.iter("h1"):
        anc: Element | None = parents.get(h1)
        while anc is not None:
            ancestors_with_h1.add(anc)
            if anc is main:
                break
            anc = parents.get(anc)

    def _card_text_without_excluded(elem: Element) -> str:
        parts: list[str] = [elem.text or ""]
        for child in elem:
            if not (
                EXCLUDED_PRICE_CLASSES & set(child.get("class", "").split())
                or child.get("role") in {"article", "feed"}
            ):
                parts.append(_card_text_without_excluded(child))
            parts.append(child.tail or "")
        return " ".join(" ".join(parts).split())

    def _is_excluded(node: Element) -> bool:
        cur: Element | None = node
        while cur is not None:
            classes = set(cur.get("class", "").split())
            if EXCLUDED_PRICE_CLASSES & classes:
                return True
            if cur.get("role") in {"article", "feed"}:
                return True
            lbl = unicodedata.normalize("NFC", cur.get("aria-label", ""))
            if lbl and (NIGHTLY_PRICE.search(lbl) or TOUR_TICKET_TEXT.search(lbl)):
                return True
            if cur is not main and cur.tag != "document" and cur not in ancestors_with_h1:
                sub_text = unicodedata.normalize("NFC", _card_text_without_excluded(cur))
                if len(sub_text) <= 400 and (
                    NIGHTLY_PRICE.search(sub_text) or TOUR_TICKET_TEXT.search(sub_text)
                ):
                    return True
            if cur is main:
                break
            cur = parents.get(cur)
        return False

    # Pass 1: numeric VND price ranges or open-ended amounts on leaf/small nodes first.
    for node in main.iter():
        if _is_excluded(node):
            continue
        lbl = node.get("aria-label", "").strip()
        if lbl and node.get("role") != "main":
            if parsed := _extract_numeric_price(lbl):
                return parsed
        direct_parts = [node.text or "", *(c.tail or "" for c in node)]
        direct_text = " ".join(" ".join(direct_parts).split())
        if direct_text and (parsed := _extract_numeric_price(direct_text)):
            return parsed
        if node is not main and node.tag != "document":
            full_text = _card_text_without_excluded(node)
            if len(full_text) <= 200 and (parsed := _extract_numeric_price(full_text)):
                return parsed

    # Pass 2: symbol (₫..₫₫₫₫ / $..$$$$) or aria-label tier (Rẻ / Giá vừa phải / Đắt).
    for node in main.iter():
        if _is_excluded(node):
            continue
        lbl = node.get("aria-label", "").strip() if node.get("role") != "main" else ""
        direct_text = (node.text or "").strip() if len(node) == 0 else ""
        if not lbl and not direct_text:
            continue
        if parsed := _extract_symbol_or_label_price(lbl, direct_text):
            return parsed

    return empty


def _adjacent_count(parent: Element) -> re.Match | None:
    # An accessible star icon can be empty, with the count in its tail or next span.
    for index, child in enumerate(parent):
        score = (child.get("aria-label") or child.text or "").strip()
        if not (STARS.fullmatch(score) or re.fullmatch(SCORE, score)):
            continue
        if match := PAREN_COUNT.match((child.tail or "").strip()):
            return match
        if index + 1 < len(parent) and (match := PAREN_COUNT.fullmatch(_text(parent[index + 1]))):
            return match
    return None


def _review_count(root: Element, *, card: bool = False) -> int | None:
    match = None
    for node in root.iter():
        label = node.get("aria-label", "").strip()
        text = _text(node) if node.tag == "button" else (node.text or "").strip()
        match = LABELED_COUNT.search(label) or LABELED_COUNT.fullmatch(text)
        if not match and (
            "F7nice" in node.get("class", "").split() or STARS.match(label) or STARS.match(text)
        ):
            content = _text(node)
            match = LABELED_COUNT.search(content) or PAREN_COUNT.search(content)
        if not match:
            match = (
                RATED_COUNT.fullmatch(label) or RATED_COUNT.fullmatch(text) or _adjacent_count(node)
            )
        if match:
            break
    if not match and card:
        # A count displayed without a star label is meaningful only inside the selected card.
        content = _text(root)
        match = LABELED_COUNT.search(content) or PAREN_COUNT.search(content)
    return int(match[1].replace(".", "").replace(",", "")) if match else None


def parse_place_page(html: str) -> dict:
    root = _Document(html).root
    main = root.find(".//*[@role='main']")
    if main is None:
        main = root

    # Related places and review cards may have their own stars and closure notices.
    for parent in main.iter():
        for node in list(parent):
            if node.tag in STRIP_TAGS or node.get("role") in {"article", "feed"}:
                parent.remove(node)

    name = _text(main.find(".//h1"))
    address = category = photo_url = ""
    rating = None
    hours = []
    photo_width = 100
    labels = []
    for node in main.iter():
        label = node.get("aria-label", "").strip()
        action = node.get("jsaction", "")
        if label:
            labels.append(label)
        if node.get("data-item-id") == "address":
            address = re.sub(r"^(?:địa chỉ|address)\s*:\s*", "", label, flags=re.I) or _text(node)
        if node.tag == "button" and action.endswith(".category"):
            category = _text(node)
        if rating is None and (stars := STARS.match(label)):
            rating = float(stars[1].replace(",", "."))
        if "openhours" in action and ".dropdown" in action:
            hours.append(_text(node))
        if "openhours" in action and ".copy" in action and label:
            hours.append(label)
        if node.tag == "img":
            url = node.get("src", "")
            match = _photo_size(url)
            if match and int(match[1]) > photo_width:
                photo_width, photo_url = int(match[1]), url

    closed = CLOSURE.search(_text(main)) or CLOSURE.search("\n".join(labels))
    price = parse_price(main)
    return dict(
        name=name,
        address=address,
        category=category,
        closed_status=closed[0] if closed else "",
        photo_url=photo_url,
        rating=rating,
        review_count=_review_count(main),
        hours_text="\n".join(hours),
        **price,
    )


def parse_result_list(html: str) -> list[dict[str, str | int | None]]:
    root = _Document(html).root
    feed = root.find(".//*[@role='feed']")
    results = []
    seen = set()
    container = feed if feed is not None else root
    parents = {child: parent for parent in container.iter() for child in parent}
    for link in container.iter("a"):
        url = urljoin("https://www.google.com", link.get("href", ""))
        parts = urlsplit(url)
        name = link.get("aria-label", "").strip() or _text(link)
        if (
            parts.scheme == "https"
            and parts.netloc in {"www.google.com", "google.com"}
            and parts.path.startswith("/maps/place/")
            and name
            and url not in seen
        ):
            card = link
            while card.get("role") != "article" and (parent := parents[card]) is not container:
                # Some lists omit role=article. Stop before including a neighbouring place.
                if any(
                    a.get("href") != link.get("href") and "/maps/place/" in a.get("href", "")
                    for a in parent.iter("a")
                ):
                    break
                card = parent
            results.append(
                {"name": name, "url": url, "review_count": _review_count(card, card=True)}
            )
            seen.add(url)
            if len(results) == 3:
                break
    return results


def is_blocked(url: str, html: str, status_code: int | None = None) -> bool:
    if traffic_blocked(url, html, status_code):
        return True
    if "captcha" in url.casefold():
        return True
    return "captcha" in html.casefold() and "captcha" in strip_html(html).casefold()


def _ascii_tokens(text: str) -> list[str]:
    decomposed = unicodedata.normalize("NFKD", text.replace("đ", "d"))
    plain = "".join(c for c in decomposed if not unicodedata.combining(c))
    return re.findall(r"[^\W_]+", plain)


def normalize_name(s: str) -> str:
    head = re.split(r"\s+(?:-|\|)\s+", s, maxsplit=1)[0].strip()
    if head:
        s = head
    lowered = unicodedata.normalize("NFC", s).casefold()
    expanded = CITY_SYNONYMS.sub(" ho chi minh ", lowered)
    stripped = STOP_PATTERNS.sub(" ", expanded)
    tokens = _ascii_tokens(stripped)
    if not tokens:
        tokens = _ascii_tokens(expanded)
    return " ".join(tokens)


def _pair_similarity(a: str, b: str) -> float:
    left, right = set(normalize_name(a).split()), set(normalize_name(b).split())
    if not left or not right:
        return 0.0
    common = len(left & right)
    jaccard = common / len(left | right)
    coverage = common / min(len(left), len(right))
    return max(jaccard, coverage)


def name_similarity(a: str, b: str, aliases: Iterable[str] | str | None = None) -> float:
    extra = [aliases] if isinstance(aliases, str) else list(aliases or ())
    candidates = [cand for cand in (a, *extra) if cand]
    return max((_pair_similarity(cand, b) for cand in candidates), default=0.0)


def _category_buckets(label: str) -> set[str]:
    tokens = _ascii_tokens(label.casefold())
    if not tokens:
        return set()
    plain = " ".join(tokens)
    padded = f" {plain} "
    buckets = {key for key in CATEGORY_KEYWORDS if key == plain}
    for key, keywords in CATEGORY_KEYWORDS.items():
        if any(f" {kw} " in padded for kw in keywords):
            buckets.add(key)
    return buckets


def is_same_category(category: str, gmaps_category: str) -> bool:
    left_tokens = _ascii_tokens(category.casefold())
    right_tokens = _ascii_tokens(gmaps_category.casefold())
    if not left_tokens or not right_tokens:
        return False
    if left_tokens == right_tokens:
        return True
    left_key, right_key = category.strip().casefold(), gmaps_category.strip().casefold()
    if left_key in CATEGORY_KEYWORDS:
        padded = f" {' '.join(right_tokens)} "
        return any(f" {kw} " in padded for kw in CATEGORY_KEYWORDS[left_key])
    if right_key in CATEGORY_KEYWORDS:
        padded = f" {' '.join(left_tokens)} "
        return any(f" {kw} " in padded for kw in CATEGORY_KEYWORDS[right_key])
    return bool(_category_buckets(category) & _category_buckets(gmaps_category))


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    dlat, dlng = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dlat / 2) ** 2 + (
        math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlng / 2) ** 2
    )
    return 2 * 6_371_000 * math.asin(math.sqrt(min(1.0, a)))


def classify(
    similarity: float,
    distance_m: float | None,
    closed_status: str,
    category: str = "",
    gmaps_category: str = "",
    *,
    same_category: bool | None = None,
) -> str:
    if PERMANENT_CLOSURE.search(closed_status or ""):
        return "CLOSED"
    if TEMP_CLOSURE.search(closed_status or ""):
        return "TEMP_CLOSED"
    if distance_m is None:
        return "NOT_FOUND"
    if similarity < 0.6:
        matched_category = (
            is_same_category(category, gmaps_category) if same_category is None else same_category
        )
        if distance_m <= 60 and matched_category:
            return "VERIFIED_BY_LOCATION"
        return "NOT_FOUND"
    return "VERIFIED" if distance_m <= 150 else "MOVED"


CARD_NON_CATEGORY = re.compile(
    r"^(?:\d[.,]\d|no reviews|chưa có (?:bài )?đánh giá|open|closed|mở(?: cửa)?|đóng(?: cửa)?|"
    r"temporarily|permanently|tạm thời|tạm đóng|\+?\d[\d\s\-().]{5,}|[₫$]|"
    r"dine-in|takeout|delivery|in-store|curbside|ăn tại chỗ|mang đi|giao hàng|mua sắm tại|"
    r"[\"\u201c\u201d\u2018\u2019]|website|directions|chỉ đường|trang web|save|lưu)",
    re.I,
)
FEED_END_OF_LIST = re.compile(
    r"(?:you['’]ve reached the end of the list|end of the list|"
    r"bạn đã đến cuối danh sách|đã đến cuối danh sách|hết kết quả|"
    r"không còn kết quả|no more results)",
    re.I,
)


def feed_state(html: str) -> tuple[bool, int, bool]:
    """Inspect a Google Maps search page: (has_feed, unique_place_cards, reached_end)."""
    root = _Document(html).root
    feed = root.find(".//*[@role='feed']")
    if feed is None:
        return False, 0, False
    hrefs = {a.get("href", "") for a in feed.iter("a") if "/maps/place/" in a.get("href", "")}
    reached_end = bool(FEED_END_OF_LIST.search(_text(feed)))
    return True, len(hrefs), reached_end


def _card_category(text: str) -> str:
    first = text.split("·")[0].strip()
    if not first or len(first) > 60:
        return ""
    if CARD_NON_CATEGORY.match(first) or re.match(r"^\d+[\w /.-]*\s+[^\W\d_]", first):
        return ""
    return first


def parse_discovery_cards(html: str) -> list[dict]:
    """Parse all visible cards independently; keep the verification parser's top-three contract."""
    from xml.etree.ElementTree import tostring

    root = _Document(html).root
    feed = root.find(".//*[@role='feed']")
    container = feed if feed is not None else root
    parents = {child: parent for parent in container.iter() for child in parent}
    cards = []
    seen = set()
    for link in container.iter("a"):
        href = link.get("href", "")
        if "/maps/place/" not in href or href in seen:
            continue
        card = link
        while card.get("role") != "article" and (parent := parents.get(card)) is not None:
            if parent is container or any(
                a.get("href") != href and "/maps/place/" in a.get("href", "")
                for a in parent.iter("a")
            ):
                break
            card = parent
        parsed = parse_result_list(tostring(card, encoding="unicode", method="html"))
        if not parsed:
            continue
        seen.add(href)
        result = parsed[0]
        labels = [n.get("aria-label", "") for n in card.iter()]
        text = _text(card)
        stars = STARS.search(" ".join(labels)) or STARS.search(text)
        address = ""
        gmaps_category = ""
        for node in card.iter():
            if node.get("data-item-id") == "address" and not address:
                address = re.sub(
                    r"^(?:địa chỉ|address)\s*:\s*",
                    "",
                    node.get("aria-label") or _text(node),
                    flags=re.I,
                )
                continue
            if "W4Efsd" in node.get("class", "").split() and not any(
                "W4Efsd" in child.get("class", "").split() for child in node
            ):
                line = _text(node)
                if not gmaps_category:
                    gmaps_category = _card_category(line)
                if not address:
                    # Use the innermost category · street line, excluding hours and ratings.
                    for part in line.split("·")[1:]:
                        if re.match(r"\s*\d+[\w /.-]*\s+[^\W\d_]", part):
                            address = part.strip()
                            break
        closed = PERMANENT_CLOSURE.search(" ".join([text, *labels]))
        cards.append(
            dict(
                result,
                address=address,
                gmaps_category=gmaps_category,
                rating=float(stars[1].replace(",", ".")) if stars else None,
                closed_status=closed[0] if closed else "",
            )
        )
    return cards

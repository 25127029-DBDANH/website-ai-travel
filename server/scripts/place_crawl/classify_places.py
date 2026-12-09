"""Gán nhãn danh mục (T-171) cho places_catalog.json: luật trước, AI cho điểm luật chưa chắc.

Chạy từ thư mục server/ (để settings đọc được .env):
    .venv/bin/python scripts/place_crawl/classify_places.py --dry-run
    .venv/bin/python scripts/place_crawl/classify_places.py
    uv run --no-project --with openpyxl python scripts/place_crawl/classify_places.py \\
        --excel-only --excel ../kiem-tra-nhan-dia-diem.xlsx

Mặc định chỉ gán cho điểm còn thiếu nhãn, nên chạy lại không đổi gì (idempotent).
Nguồn nhãn và độ tin cậy nằm ở file làm việc (--work), không ghi vào catalog.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import random
import re
import sys
import unicodedata
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

SERVER = Path(__file__).resolve().parents[2]
if str(SERVER) not in sys.path:
    sys.path.insert(0, str(SERVER))

from app.db.taxonomy import (  # noqa: E402  (stdlib only, safe for --excel-only)
    catalog_row_errors,
    load_taxonomy,
    make_group_key,
)

CATALOG = SERVER / "app/db/places_catalog.json"
WORK = SERVER / "scripts/.cache/classify/labels.json"
LABEL_KEYS = (
    "type_code",
    "cuisine_code",
    "dishes",
    "brand",
    "meal_roles",
    "best_times",
    "duration_min",
)
CONFIDENT = 0.8  # rule labels below this go to the AI layer
AI_UNSURE = 0.7  # AI labels below this are flagged for review
AI_BATCH = 25
BUDGET_USD = 0.30
# gpt-6-luna list price (USD per token): 0.10 per 1M input, 0.50 per 1M output.
PRICE_IN = 0.10 / 1_000_000
PRICE_OUT = 0.50 / 1_000_000
SAMPLE_SEED = 171
SAMPLE_SHARE = 0.10
# Codes a rule once used as a stand-in. A row still holding the stand-in is relabelled
# (rules only, no AI) when the rule now gives the proper code: T-171b split theater out.
STAND_INS = {"theater": "live_music"}

FOOD_TYPES = {"restaurant", "eatery", "street_food", "dessert"}
MEAL_TYPES = {"restaurant", "eatery", "street_food"}
DRINK_TYPES = {"cafe", "tea_milk", "bar_pub"}
DURATION_MIN = {
    "restaurant": 75,
    "eatery": 45,
    "street_food": 30,
    "dessert": 30,
    "cafe": 60,
    "tea_milk": 30,
    "bar_pub": 90,
    "cinema": 150,
    "game_arcade": 90,
    "karaoke": 120,
    "live_music": 120,
    "theater": 120,
    "amusement": 120,
    "walking_street": 60,
    "museum": 90,
    "religious": 40,
    "heritage": 60,
    "park": 45,
    "market": 60,
    "mall": 90,
    "specialty_street": 45,
    "bookstore": 45,
}
# Used when a place has no opening hours.
DEFAULT_TIMES = {
    "restaurant": ["afternoon", "evening"],
    "eatery": ["morning", "afternoon"],
    "street_food": ["afternoon", "evening"],
    "dessert": ["afternoon", "evening"],
    "cafe": ["morning", "afternoon"],
    "tea_milk": ["afternoon", "evening"],
    "bar_pub": ["evening", "night"],
    "cinema": ["afternoon", "evening"],
    "game_arcade": ["afternoon", "evening"],
    "karaoke": ["evening", "night"],
    "live_music": ["evening", "night"],
    "theater": ["evening"],
    "amusement": ["morning", "afternoon"],
    "walking_street": ["evening", "night"],
    "museum": ["morning", "afternoon"],
    "religious": ["morning"],
    "heritage": ["morning", "afternoon"],
    "park": ["morning", "evening"],
    "market": ["morning"],
    "mall": ["afternoon", "evening"],
    "specialty_street": ["afternoon"],
    "bookstore": ["afternoon"],
}
# best_times windows in minutes after midnight; a place qualifies with >= 60 min open.
TIME_WINDOWS = {
    "morning": [(300, 660)],
    "afternoon": [(660, 1020)],
    "evening": [(1020, 1260)],
    "night": [(1260, 1440), (0, 180)],
}
# Breakfast/lunch/dinner need >= 30 min of overlap with the app's meal window.
MEAL_OVERLAP_MIN = 30

# Sit-down venue types from Google. Generic "<cuisine> restaurant" tags are neutral.
RESTAURANT_TAGS = (
    "fine dining restaurant",
    "steak house",
    "hot pot restaurant",
    "sukiyaki restaurant",
    "brewpub",
    "tapas bar",
    "asian fusion restaurant",
    "latin american restaurant",
    "american restaurant",
    "traditional american restaurant",
    "pizza restaurant",
    "sushi restaurant",
    "thai restaurant",
    "japanese restaurant",
)
EATERY_TAGS = (
    "noodle shop",
    "pho restaurant",
    "rice restaurant",
    "porridge restaurant",
    "bistro",
    "fast food restaurant",
    "food court",
    "tiffin center",
    "breakfast restaurant",
    "chicken restaurant",
    "chophouse restaurant",
    "hong kong style fast food restaurant",
    "ramen restaurant",
    "chinese noodle restaurant",
)
# (code, tag phrases, name phrases); a later family never overrides an earlier one.
CUISINE_RULES = (
    ("hakka", ("hakka restaurant", "hakka"), ("khách gia", "người hẹ")),
    ("teochew", ("tiều", "teochew", "triều châu"), ("triều châu",)),
    (
        "cantonese",
        ("cantonese restaurant", "dim sum restaurant", "hong kong style fast food restaurant"),
        ("dimsum", "dim sum", "hồng kông", "hongkong", "hong kong", "kowloon", "điểm tâm"),
    ),
    (
        "chinese",
        (
            "chinese restaurant",
            "chinese noodle restaurant",
            "taiwanese restaurant",
            "ẩm thực người hoa",
            "người hoa",
        ),
        ("mì gia", "sủi cảo", "vằn thắn", "vịt tiềm", "đài loan"),
    ),
    (
        "japanese",
        (
            "japanese restaurant",
            "japanese curry restaurant",
            "sushi restaurant",
            "ramen restaurant",
            "sukiyaki restaurant",
        ),
        ("sushi", "ramen", "izakaya", "omakase"),
    ),
    ("korean", ("korean restaurant",), ("mì cay", "tokbokki", "tteokbokki", "kimchi", "seoul")),
    ("thai", ("thai restaurant", "泰國餐廳"), ("thái lan", "thai")),
    (
        "western",
        (
            "american restaurant",
            "traditional american restaurant",
            "latin american restaurant",
            "italian restaurant",
            "french restaurant",
            "tapas bar",
            "pizza restaurant",
            "steak house",
            "hamburger restaurant",
        ),
        ("pizza", "burger", "steak", "pasta", "deli"),
    ),
    ("vegetarian", ("vegan restaurant", "vegetarian restaurant"), ("chay",)),
)
FOREIGN = {"hakka", "teochew", "cantonese", "chinese", "japanese", "korean", "thai", "western"}
# Regional Vietnamese hints, matched with diacritics (folded "hue" would hit "Huê Ký").
# Descriptions only count for the explicit style words in DESC_HINTS.
REGION_HINTS = (
    ("vn_central", ("huế", "nha trang", "quảng", "đà nẵng", "miền trung")),
    ("vn_north", ("hà nội", "kiểu bắc", "bún đậu", "bún chả", "miến lươn")),
    ("vn_south", ("bạc liêu", "miền nam", "miền tây", "phú quốc", "bún quậy")),
)
DESC_HINTS = ("kiểu bắc", "miền trung", "kiểu huế", "hà nội")
VN_TAGS = ("vietnamese restaurant", "pho restaurant", "việt nam")
SEAFOOD_TAGS = ("seafood restaurant", "hải sản", "ốc")
# dish code -> (name/tag phrases, Google type tags)
DISH_RULES = (
    ("pho", ("phở",), ("pho restaurant",)),
    ("bun", ("bún", "miến"), ()),
    ("com", ("cơm",), ("rice restaurant",)),
    ("hu_tieu_mi", ("hủ tiếu", "hu tieu", "bánh canh"), ()),
    ("banh_mi", ("bánh mì", "banh mi"), ()),
    (
        "lau",
        ("lẩu", "hotpot", "hot pot", "sukiyaki"),
        ("hot pot restaurant", "sukiyaki restaurant"),
    ),
    ("nuong", ("nướng", "bbq", "grill"), ()),
    ("oc_hai_san", ("ốc", "hải sản", "seafood", "sò huyết", "seashell"), ("seafood restaurant",)),
    ("dim_sum", ("dimsum", "dim sum", "điểm tâm", "há cảo"), ("dim sum restaurant",)),
    ("sushi_ramen", ("sushi", "ramen", "omakase"), ("sushi restaurant", "ramen restaurant")),
    ("pizza_burger", ("pizza", "burger"), ("pizza restaurant",)),
    (
        "che_kem",
        ("chè", "kem", "tào phớ", "tàu hủ", "tàu hũ", "gelato", "ice cream", "甜品"),
        ("ice cream shop",),
    ),
    ("banh_trang_mieng", ("bánh ngọt", "bakery", "pastry", "cake"), ("bakery", "cake shop")),
)
# "nem nướng", "bún thịt nướng" are dishes, not a grill restaurant.
NOT_GRILL = ("nem nướng", "thịt nướng")
NOT_BRAND_TAGS = {"chợ lớn", "việt nam", "tiều", "đạo giáo", "nơi thờ cúng", "nhà thờ công giáo"}


class BudgetExceeded(RuntimeError):
    """The AI layer would spend more than the allowed USD budget."""


@dataclass
class Label:
    type_code: str
    confidence: float
    cuisine_code: str | None = None
    dishes: list[str] = field(default_factory=list)
    brand: str | None = None
    notes: list[str] = field(default_factory=list)


# ---------------------------------------------------------------------------
# Text helpers
# ---------------------------------------------------------------------------
def nfc(text: str) -> str:
    return unicodedata.normalize("NFC", (text or "").casefold())


def fold(text: str) -> str:
    """Lowercase without diacritics, words padded by spaces (same idea as meal_planning)."""
    folded = unicodedata.normalize("NFD", (text or "").casefold().replace("đ", "d"))
    letters = "".join(ch for ch in folded if not unicodedata.combining(ch))
    return " " + " ".join(re.findall(r"\w+", letters)) + " "


def has_word(text: str, phrase: str) -> bool:
    """Whole-word phrase match on NFC lowercase text (keeps diacritics)."""
    phrase = nfc(phrase)
    if not phrase[:1].isalnum():
        return phrase in text
    return re.search(rf"(?<!\w){re.escape(phrase)}(?!\w)", text) is not None


def any_word(text: str, phrases) -> bool:
    return any(has_word(text, p) for p in phrases)


@dataclass(frozen=True)
class Facts:
    names: str  # NFC lowercase name + name_vi
    tags: tuple[str, ...]  # NFC lowercase tags
    desc: str
    category: str

    def tag(self, *phrases: str) -> bool:
        return any(nfc(p) in self.tags for p in phrases)

    def tag_word(self, *phrases: str) -> bool:
        return any(any_word(t, phrases) for t in self.tags)

    def name(self, *phrases: str) -> bool:
        return any_word(self.names, phrases)


def facts(row: dict[str, Any]) -> Facts:
    names = " | ".join(dict.fromkeys(n for n in (row.get("name"), row.get("name_vi")) if n))
    return Facts(
        names=nfc(names),
        tags=tuple(nfc(t) for t in row.get("tags") or [] if isinstance(t, str)),
        desc=nfc(row.get("description") or ""),
        category=row.get("category") or "",
    )


# ---------------------------------------------------------------------------
# Rule layer
# ---------------------------------------------------------------------------
def _meal_planning():
    from app.services import meal_planning  # pydantic app import, only for the rule layer

    return meal_planning


def is_dessert_place(row: dict[str, Any], f: Facts) -> bool:
    mp = _meal_planning()
    tags = tuple(row.get("tags") or [])
    if any(mp._dessert(n, tags) for n in {row.get("name") or "", row.get("name_vi") or ""}):
        return True
    return f.tag("chè", "kem", "tráng miệng", "dessert shop", "dessert restaurant", "甜品餐廳")


def place_type(row: dict[str, Any], f: Facts) -> tuple[str, float, list[str]]:
    cat = f.category
    if f.tag_word("karaoke") or f.name("karaoke"):
        return "karaoke", 0.95, []
    if f.tag("movie theater", "rạp phim") or f.name("cgv", "cinema", "cineplex", "dcine"):
        return "cinema", 0.95, []
    if f.tag("live music bar", "sân khấu ca nhạc") or f.name("phòng trà", "acoustic"):
        return "live_music", 0.9, []
    if f.tag("performing arts theater", "opera house", "sân khấu kịch") or (
        cat in ("culture", "entertainment") and f.name("nhà hát", "sân khấu", "theater")
    ):
        if f.tag("di sản"):
            return "heritage", 0.85, []
        return "theater", 0.85, []
    if f.tag("walking street", "phố đi bộ") or f.name("walking street", "book street"):
        return "walking_street", 0.9, []
    if f.tag("water park", "amusement park", "amusement park ride", "khu vui chơi"):
        return "amusement", 0.9, []
    if f.tag("fairground"):
        return "amusement", 0.7, []
    if f.tag("vui chơi") and cat == "entertainment":
        return "amusement", 0.8, []
    if f.tag_word("arcade", "game center"):
        return "game_arcade", 0.85, []
    if cat in ("entertainment", "attraction") and f.tag(
        "bar", "cocktail bar", "brewpub", "pub", "wine bar"
    ):
        return "bar_pub", 0.9, []
    if cat in ("entertainment", "attraction") and f.name("quán bia", "rooftop bar"):
        return "bar_pub", 0.85, []

    if f.tag_word("museum", "bảo tàng") or f.name("bảo tàng", "museum"):
        return "museum", 0.95, []
    if f.tag("art gallery"):
        return "museum", 0.8, []
    religious_tags = (
        "tôn giáo",
        "buddhist temple",
        "pagoda",
        "taoist temple",
        "catholic church",
        "place of worship",
        "nơi thờ cúng",
        "convent",
        "nhà thờ công giáo",
    )
    if f.tag(*religious_tags):
        return "religious", 0.95, []
    if cat in ("culture", "attraction") and f.name(
        "chùa", "nhà thờ", "tịnh xá", "miếu", "thiền viện", "pagoda", "temple", "church"
    ):
        return "religious", 0.9, []
    if f.tag("di sản", "historical landmark", "memorial", "memorial estate"):
        return "heritage", 0.9, []
    if f.tag("village hall"):
        return "heritage", 0.7, []
    if cat == "park" or f.tag("park", "city park", "công viên"):
        return "park", 0.95, []

    if f.tag(
        "book store", "nhà sách", "used book store", "christian book store", "stationery store"
    ) or (cat == "shopping" and f.name("nhà sách", "bookstore", "book city", "book center")):
        return "bookstore", 0.95, []
    if f.tag("market", "chợ", "flower market", "wholesale market", "chợ truyền thống"):
        return "market", 0.95, []
    if f.tag("shopping mall", "mall", "department store"):
        return "mall", 0.9, []
    if f.tag("supermarket", "hypermarket"):
        return "mall", 0.8, []

    if cat == "cafe" or f.tag("coffee shop", "cafe", "espresso bar", "coffee roastery", "art cafe"):
        tea = f.name("trà sữa", "milk tea", "bubble tea") or f.tag("bubble tea shop", "tea house")
        coffee = f.name("coffee", "cà phê", "cafe", "café") or f.tag("coffee shop", "cafe")
        if tea and not coffee:
            return "tea_milk", 0.85, []
        return "cafe", 0.9 if cat == "cafe" else 0.7, []

    if cat == "food" or f.tag_word("restaurant"):
        return food_type(row, f)
    fallback = {"culture": "heritage", "shopping": "mall", "entertainment": "amusement"}
    return fallback.get(cat, "heritage"), 0.5, []


def food_type(row: dict[str, Any], f: Facts) -> tuple[str, float, list[str]]:
    if is_dessert_place(row, f):
        return "dessert", 0.9, []
    named_restaurant = f.name("nhà hàng", "nha hang", "restaurant")
    if f.tag("vỉa hè") or f.name("food street", "phố ẩm thực"):
        return "street_food", 0.9, []
    if f.tag("ăn vặt") and not (named_restaurant or f.tag("nhà hàng")):
        return "street_food", 0.7, []
    sit_down = named_restaurant or f.tag("nhà hàng") or f.tag(*RESTAURANT_TAGS)
    cheap = f.tag("bình dân")
    casual = cheap or f.tag(*EATERY_TAGS) or f.tag("nhậu") or f.name("quán", "tiệm")
    if sit_down and not casual:
        return "restaurant", 0.9, []
    if casual and not sit_down:
        return "eatery", 0.9, []
    if sit_down and casual:
        if named_restaurant or f.tag("nhà hàng"):
            return "restaurant", 0.8, []
        return "eatery", 0.7, []
    if any(f.name(*phrases) for _, phrases, _ in DISH_RULES):
        return "eatery", 0.7, []
    return "restaurant", 0.6, []


def dishes_of(row: dict[str, Any], f: Facts, cuisine: str | None) -> list[str]:
    found = []
    for code, phrases, google in DISH_RULES:
        if code == "hu_tieu_mi":
            hit = f.name(*phrases) or f.tag(*phrases)
            # Plain "mì" is a Vietnamese noodle only outside Chinese/Korean/Japanese kitchens.
            if not hit and cuisine not in FOREIGN and cuisine != "korean":
                hit = f.name("mì") and not f.name("mì cay", "bánh mì")
        elif code == "nuong":
            hit = (f.name(*phrases) or f.tag(*phrases)) and not f.name(*NOT_GRILL)
        else:
            hit = f.name(*phrases) or f.tag(*phrases) or f.tag(*google)
        if code == "bun" and hit and f.name("bánh mì") and not f.name("bún"):
            hit = False
        if code == "pho" and hit and not (f.name("phở") or f.tag(*google, "phở")):
            hit = False
        if hit:
            found.append(code)
    return found


def cuisine_of(f: Facts, dishes: list[str]) -> tuple[str | None, float]:
    taxonomy = load_taxonomy()
    dish_cuisine = {d["code"]: d["cuisine_code"] for d in taxonomy["dishes"]}
    families = []
    for code, tag_phrases, name_phrases in CUISINE_RULES:
        tag_hit = f.tag(*tag_phrases) or any(nfc(p) in t for t in f.tags for p in tag_phrases)
        name_hit = f.name(*name_phrases)
        if code == "thai" and f.name("chè thái"):
            name_hit = False
        if tag_hit or name_hit:
            families.append((code, 0.9 if tag_hit else 0.85))
    vn_tag = f.tag(*VN_TAGS)
    region = next(
        (
            code
            for code, hints in REGION_HINTS
            if any_word(f.names, hints)
            or f.tag(*hints)
            or any_word(f.desc, [h for h in hints if h in DESC_HINTS])
        ),
        None,
    )
    foreign = [(c, conf) for c, conf in families if c in FOREIGN]
    if foreign:
        # Children (cantonese, hakka, teochew) are listed before their parent "chinese".
        code, conf = foreign[0]
        if vn_tag:
            conf = min(conf, 0.7)  # Vietnamese and foreign kitchens both claimed
        return code, conf
    if any(c == "vegetarian" for c, _ in families):
        return "vegetarian", 0.7 if vn_tag else 0.9
    if region:
        return region, 0.85
    seafood = f.tag(*SEAFOOD_TAGS) or "oc_hai_san" in dishes
    if vn_tag:
        return "vn", 0.9
    if seafood:
        return "seafood", 0.85
    from_dishes = [dish_cuisine[d] for d in dishes if dish_cuisine.get(d)]
    if from_dishes:
        return from_dishes[0], 0.85
    return None, 0.5


def chain_brands(rows: list[dict[str, Any]]) -> dict[str, str]:
    """Name part before " - " shared by two or more places -> brand."""
    prefixes = Counter()
    for row in rows:
        name = row.get("name") or ""
        if " - " in name:
            prefixes[name.split(" - ", 1)[0].strip().casefold()] += 1
    for row in rows:
        name = (row.get("name") or "").strip().casefold()
        if " - " not in name and name in prefixes:
            prefixes[name] += 1
    canonical = {}  # first dashed spelling, so "Gờ Cafe" and "Gờ cafe" share one brand
    for row in rows:
        name = (row.get("name") or "").strip()
        if " - " in name:
            prefix = name.split(" - ", 1)[0].strip()
            canonical.setdefault(prefix.casefold(), prefix)
    brands = {}
    for row in rows:
        name = (row.get("name") or "").strip()
        key = name.split(" - ", 1)[0].strip().casefold()
        if prefixes.get(key, 0) >= 2:
            brands[name] = canonical[key]
    return brands


GOOGLE_TYPE = re.compile(r"(restaurant|shop|store|cafe|bar|market|park|house|museum|office)$")


def brand_tag_candidates(row: dict[str, Any]) -> list[str]:
    """Capitalised, non-type tags of food and cafe places (e.g. "Highlands Coffee")."""
    if row.get("category") not in ("food", "cafe"):
        return []
    return [
        tag
        for tag in row.get("tags") or []
        if isinstance(tag, str)
        and tag[:1].isupper()
        and nfc(tag) not in NOT_BRAND_TAGS
        and not GOOGLE_TYPE.search(nfc(tag))
    ]


def brand_tags(rows: list[dict[str, Any]]) -> set[str]:
    """Tags that name a brand: written in at least one place's name."""
    found = set()
    for row in rows:
        names = fold(" ".join(n for n in (row.get("name"), row.get("name_vi")) if n))
        for tag in brand_tag_candidates(row):
            parts = [p.strip() for p in tag.split("/") if p.strip()]
            if any(fold(p) in names for p in parts):
                found.add(tag)
    return found


def brand_of(row: dict[str, Any], brands: set[str], chains: dict[str, str]) -> str | None:
    name = (row.get("name") or "").strip()
    tag = next((t for t in brand_tag_candidates(row) if t in brands), None)
    if tag or name in chains or row.get("category") not in ("food", "cafe"):
        return tag or chains.get(name)
    # A branch without the brand tag, e.g. "The Coffee House Lữ Gia".
    known = sorted({*brands, *chains.values()}, key=len, reverse=True)
    return next((b for b in known if fold(name).startswith(fold(b.split("/")[0]))), None)


def open_intervals(row: dict[str, Any]) -> list[tuple[int, int]]:
    start, end = row.get("open_time"), row.get("close_time")
    if not (isinstance(start, str) and isinstance(end, str)):
        return []
    return _meal_planning().opening_intervals([f"{start} - {end}"])


def overlap(intervals, windows) -> int:
    return sum(max(0, min(b, d) - max(a, c)) for a, b in intervals for c, d in windows)


def meal_roles_of(type_code: str, dishes: list[str], hours) -> list[str]:
    taxonomy = load_taxonomy()
    order = taxonomy["meal_roles"]
    if type_code in FOOD_TYPES:
        roles = {r for d in taxonomy["dishes"] if d["code"] in dishes for r in d["meal_roles"]}
        # A restaurant serves full meals and street food is a snack whatever the dish;
        # an eatery is known for its dishes, so only an eatery without one gets the default.
        if type_code == "restaurant" or (type_code == "eatery" and not roles):
            roles |= {"lunch", "dinner"}
        elif type_code in ("street_food", "dessert"):
            roles |= {"snack"}
        if type_code == "dessert":
            roles -= {"breakfast", "lunch", "dinner"}
            roles = roles or {"snack"}
        if hours:
            windows = _meal_planning().MEAL_WINDOWS
            meals = {m for m in ("breakfast", "lunch", "dinner") if m in roles}
            kept = {m for m in meals if overlap(hours, [windows[m]]) >= MEAL_OVERLAP_MIN}
            roles -= meals - kept
            if type_code in MEAL_TYPES and not roles & {"breakfast", "lunch", "dinner", "snack"}:
                roles |= {
                    m for m in windows if overlap(hours, [windows[m]]) >= MEAL_OVERLAP_MIN
                } or {"snack"}
    elif type_code in DRINK_TYPES:
        roles = {"rest_stop"}
    else:
        roles = {"main_activity"}
    return [r for r in order if r in roles]


def best_times_of(type_code: str, hours, f: Facts) -> list[str]:
    if hours:
        times = {t for t, w in TIME_WINDOWS.items() if overlap(hours, w) >= 60}
    else:
        times = set(DEFAULT_TIMES[type_code])
        if f.tag("buổi tối"):
            times.add("evening")
        if f.tag("sáng sớm"):
            times.add("morning")
    order = load_taxonomy()["best_times"]
    return [t for t in order if t in times] or list(DEFAULT_TIMES[type_code])


def rule_label(row: dict[str, Any], chains: dict[str, str], brands: set[str]) -> Label:
    f = facts(row)
    type_code, confidence, notes = place_type(row, f)
    cuisine, dishes = None, []
    if type_code in FOOD_TYPES:
        first, _ = cuisine_of(f, [])
        dishes = dishes_of(row, f, first)
        cuisine, cuisine_conf = cuisine_of(f, dishes)
        if type_code == "dessert":
            # Desserts keep a cuisine only when a tag names the kitchen (e.g. người Hoa).
            cuisine = cuisine if cuisine in FOREIGN else None
        elif type_code in ("restaurant", "eatery"):
            if cuisine is None and not dishes:
                confidence = min(confidence, 0.6)  # a meal place with no cuisine evidence
            else:
                confidence = min(confidence, cuisine_conf)
    return Label(type_code, confidence, cuisine, dishes, brand_of(row, brands, chains), notes)


def finish(row: dict[str, Any], label: Label) -> dict[str, Any]:
    """Full catalog values for one place from its (rule or AI) type/cuisine/dishes."""
    hours = open_intervals(row)
    food = label.type_code in FOOD_TYPES
    return {
        "type_code": label.type_code,
        "cuisine_code": label.cuisine_code if food else None,
        "dishes": list(label.dishes) if food else [],
        "brand": label.brand,
        "meal_roles": meal_roles_of(label.type_code, label.dishes if food else [], hours),
        "best_times": best_times_of(label.type_code, hours, facts(row)),
        "duration_min": DURATION_MIN[label.type_code],
    }


# ---------------------------------------------------------------------------
# AI layer
# ---------------------------------------------------------------------------
class UsageMeter:
    """Counts chat-completion calls, tokens and USD from the provider's responses."""

    def __init__(self) -> None:
        self.models: Counter = Counter()
        self.calls = 0
        self.prompt_tokens = 0
        self.completion_tokens = 0

    def add(self, prompt_tokens: int, completion_tokens: int) -> None:
        self.calls += 1
        self.prompt_tokens += int(prompt_tokens or 0)
        self.completion_tokens += int(completion_tokens or 0)

    @property
    def cost(self) -> float:
        return self.prompt_tokens * PRICE_IN + self.completion_tokens * PRICE_OUT

    async def on_response(self, response) -> None:  # httpx response hook
        if not response.url.path.endswith("/chat/completions") or response.status_code != 200:
            return
        await response.aread()
        try:
            payload = response.json()
        except ValueError:
            payload = {}
        usage = payload.get("usage") or {}
        self.models[str(payload.get("model") or "-")[:40]] += 1
        self.add(usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0))


def ai_schema() -> dict[str, Any]:
    taxonomy = load_taxonomy()
    leaves = [t["code"] for t in taxonomy["place_types"] if t["parent_code"]]
    cuisines = [c["code"] for c in taxonomy["cuisines"]]
    dishes = [d["code"] for d in taxonomy["dishes"]]
    item = {
        "type": "object",
        "properties": {
            "id": {"type": "integer"},
            "type_code": {"type": "string", "enum": leaves},
            "cuisine_code": {"type": ["string", "null"], "enum": [*cuisines, None]},
            "dishes": {"type": "array", "items": {"type": "string", "enum": dishes}},
            "confidence": {"type": "number"},
        },
        "required": ["id", "type_code", "cuisine_code", "dishes", "confidence"],
    }
    return {
        "type": "object",
        "properties": {"places": {"type": "array", "items": item}},
        "required": ["places"],
    }


def ai_system() -> str:
    taxonomy = load_taxonomy()

    def lines(section: str) -> str:
        return "\n".join(
            f"- {e['code']}: {e['name_vi']}"
            + (f" (thuộc {e['parent_code']})" if e.get("parent_code") else "")
            for e in taxonomy[section]
            if section != "place_types" or e["parent_code"]
        )

    return (
        "Bạn gán nhãn danh mục cho địa điểm du lịch ở TP.HCM. Chỉ dùng mã trong danh sách.\n"
        "Loại hình (type_code):\n" + lines("place_types") + "\n"
        "Ẩm thực (cuisine_code, chọn mã cụ thể nhất; null nếu không phải nơi ăn hoặc không rõ):\n"
        + lines("cuisines")
        + "\nMón (dishes, chỉ món quán thật sự chuyên; có thể rỗng):\n"
        + lines("dishes")
        + "\nQuy ước: restaurant = nhà hàng ngồi phục vụ; eatery = quán ăn bình dân chuyên vài "
        "món; street_food = xe đẩy, vỉa hè, ăn vặt; dessert = chè, kem, bánh ngọt. "
        "Nơi không bán đồ ăn thì cuisine_code null và dishes rỗng. "
        "confidence từ 0 đến 1, dưới 0.7 nếu bạn đoán. Trả về đúng một mục cho mỗi id."
    )


def ai_payload(row: dict[str, Any], ident: int) -> dict[str, Any]:
    """Only name, tags, category, opening hours and district: no photos, URLs or address."""
    hours = (
        f"{row['open_time']}-{row['close_time']}"
        if row.get("open_time") and row.get("close_time")
        else None
    )
    item = {"id": ident, "name": row.get("name"), "category": row.get("category")}
    if row.get("name_vi") and row.get("name_vi") != row.get("name"):
        item["name_vi"] = row["name_vi"]
    item.update(tags=row.get("tags") or [], hours=hours, district=row.get("district"))
    return item


async def ai_labels(
    rows: list[tuple[int, dict[str, Any]]],
    provider,
    meter: UsageMeter,
    *,
    budget: float = BUDGET_USD,
    batch_size: int = AI_BATCH,
    max_output_tokens: int = 6000,
) -> dict[int, dict[str, Any]]:
    """Ask the AI in batches; raise BudgetExceeded before the budget can be passed."""
    schema, system = ai_schema(), ai_system()
    leaves = {t["code"] for t in load_taxonomy()["place_types"] if t["parent_code"]}
    out: dict[int, dict[str, Any]] = {}
    try:
        await _ask_batches(
            rows,
            provider,
            meter,
            out,
            schema,
            system,
            leaves,
            budget,
            batch_size,
            max_output_tokens,
        )
    finally:
        # Close in this event loop: httpx connections cannot be closed from a new loop.
        if hasattr(provider, "aclose"):
            await provider.aclose()
    return out


async def _ask_batches(
    rows, provider, meter, out, schema, system, leaves, budget, batch_size, max_output_tokens
):
    for start in range(0, len(rows), batch_size):
        batch = rows[start : start + batch_size]
        prompt = "Gán nhãn các địa điểm sau (JSON):\n" + json.dumps(
            [ai_payload(row, i) for i, row in batch], ensure_ascii=False
        )
        worst = (len(prompt) + len(system) + 4000) / 3 * PRICE_IN + max_output_tokens * PRICE_OUT
        if meter.cost >= budget or meter.cost + worst > budget:
            raise BudgetExceeded(
                f"AI đã tiêu {meter.cost:.4f} USD; lô tiếp theo có thể vượt {budget:.2f} USD"
            )
        result = None
        for _attempt in range(2):
            try:
                result = await provider.generate_json(prompt, system, schema, "place_labels")
                break
            except BudgetExceeded:
                raise
            except Exception as exc:  # noqa: BLE001 - one retry, then keep rule labels
                print(f"AI lỗi ở lô {start // batch_size + 1}: {type(exc).__name__}")
            finally:
                if meter.cost > budget:
                    raise BudgetExceeded(f"AI đã tiêu {meter.cost:.4f} USD > {budget:.2f} USD")
        wanted = {i for i, _ in batch}
        for item in (result or {}).get("places") or []:
            ident = item.get("id")
            if ident in wanted and item.get("type_code") in leaves:
                out[ident] = item


def build_provider(meter: UsageMeter, model: str):
    from app.core.config import settings
    from app.services.llm_provider import build_ai_provider

    if not (settings.AI_MODEL or "").strip():
        # .env may leave AI_MODEL empty; the labelling run names its model explicitly.
        settings = settings.model_copy(update={"AI_MODEL": model})
    provider = build_ai_provider(settings)
    if provider is None:
        raise SystemExit("Chưa cấu hình AI_API_KEY/AI_MODEL nên không chạy được lớp AI.")
    # A 25-place batch with reasoning takes longer than one itinerary call.
    provider.timeout_seconds = max(provider.timeout_seconds, 120.0)
    provider._client.event_hooks = {"request": [], "response": [meter.on_response]}
    return provider


# ---------------------------------------------------------------------------
# Labelling run
# ---------------------------------------------------------------------------
def needs_label(row: dict[str, Any]) -> bool:
    return any(key not in row for key in LABEL_KEYS) or not row.get("type_code")


def legacy_of(type_code: str) -> str | None:
    return next(
        (t["legacy_category"] for t in load_taxonomy()["place_types"] if t["code"] == type_code),
        None,
    )


def label_rows(
    catalog: list[dict[str, Any]],
    *,
    provider=None,
    meter: UsageMeter | None = None,
    relabel: bool = False,
    use_ai: bool = True,
    budget: float = BUDGET_USD,
    previous: dict[str, dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Return (new catalog, work records). The input catalog is not modified."""
    meter = meter or UsageMeter()
    previous = previous or {}
    chains, brands = chain_brands(catalog), brand_tags(catalog)
    todo = [i for i, row in enumerate(catalog) if relabel or needs_label(row)]
    labels = {i: rule_label(catalog[i], chains, brands) for i in todo}
    retype = set()
    for i, row in enumerate(catalog):
        if i not in labels and row.get("type_code") in STAND_INS.values():
            label = rule_label(row, chains, brands)
            if STAND_INS.get(label.type_code) == row["type_code"]:
                labels[i] = label
                retype.add(i)
    # Retyped rows come from a confident rule, so they never reach the AI layer.
    unsure = [(i, catalog[i]) for i in todo if labels[i].confidence < CONFIDENT]
    sources = {i: "rule" for i in labels}
    flags: dict[int, list[str]] = {i: list(labels[i].notes) for i in labels}
    if unsure and use_ai:
        if provider is None:
            raise ValueError("provider is required when use_ai is True")
        answers = asyncio.run(ai_labels(unsure, provider, meter, budget=budget))
        for i, _ in unsure:
            answer = answers.get(i)
            if answer is None:
                flags[i].append("AI không trả lời, giữ nhãn luật")
                continue
            rule = labels[i]
            dishes = list(dict.fromkeys([*(answer.get("dishes") or []), *rule.dishes]))
            labels[i] = Label(
                answer["type_code"],
                float(answer.get("confidence") or 0),
                answer.get("cuisine_code"),
                dishes,
                rule.brand,
                [n for n in rule.notes if answer["type_code"] == rule.type_code],
            )
            flags[i] = list(labels[i].notes)
            sources[i] = "ai"
            if labels[i].confidence < AI_UNSURE:
                flags[i].append("AI không chắc")
    elif unsure:
        for i, _ in unsure:
            flags[i].append("luật không chắc, chưa chạy AI")

    new_catalog, records = [], []
    for i, row in enumerate(catalog):
        row = dict(row)
        if i in labels:
            values = finish(row, labels[i])
            for key in LABEL_KEYS:
                if (
                    relabel
                    or i in retype
                    or key not in row
                    or (key == "type_code" and not row.get(key))
                ):
                    row[key] = values[key]
            source, confidence, notes = sources[i], round(labels[i].confidence, 2), flags[i]
        else:
            old = previous.get(row["name"], {})
            source, confidence = old.get("source", "catalog"), old.get("confidence")
            notes = [n for n in old.get("notes", []) if n != "lệch category cũ"]
        errors = catalog_row_errors(row)
        if errors:
            raise ValueError(f"{row['name']}: " + "; ".join(errors))
        legacy = legacy_of(row["type_code"])
        if legacy != row.get("category"):
            notes = [*notes, "lệch category cũ"]
        new_catalog.append(row)
        records.append(
            {
                "name": row["name"],
                "district": row.get("district"),
                "category": row.get("category"),
                **{key: row.get(key) for key in LABEL_KEYS},
                "legacy_category": legacy,
                "group_key": make_group_key(
                    row.get("district"),
                    row.get("type_code"),
                    row.get("cuisine_code"),
                    row.get("price_tier"),
                ),
                "source": source,
                "confidence": confidence,
                "notes": notes,
            }
        )
    empty = [r["name"] for r in new_catalog if not r.get("type_code")]
    if empty:
        raise ValueError(f"{len(empty)} điểm còn type_code rỗng: {empty[:5]}")
    return new_catalog, records


def summary(records: list[dict[str, Any]], meter: UsageMeter | None = None) -> dict[str, Any]:
    groups = Counter(r["group_key"] for r in records)
    ranked = sorted(groups.items(), key=lambda kv: (-kv[1], kv[0]))
    return {
        "places": len(records),
        "by_source": dict(Counter(r["source"] for r in records)),
        "needs_review": sum(1 for r in records if r["notes"]),
        "category_mismatch": sum(1 for r in records if "lệch category cũ" in r["notes"]),
        "ai_unsure": sum(1 for r in records if "AI không chắc" in r["notes"]),
        "by_type": dict(Counter(r["type_code"] for r in records).most_common()),
        "group_keys": len(groups),
        "largest_groups": ranked[:5],
        "smallest_groups": ranked[-5:],
        "ai": None
        if meter is None
        else {
            "calls": meter.calls,
            "prompt_tokens": meter.prompt_tokens,
            "completion_tokens": meter.completion_tokens,
            "usd": round(meter.cost, 6),
            "returned_models": dict(meter.models),
        },
    }


def write_json(path: Path, value: Any) -> None:
    """Same serialization as merge_new_places.py (atomic replace, indent 2, UTF-8)."""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        from discover import atomic_text
    finally:
        sys.path.pop(0)
    with atomic_text(path) as stream:
        json.dump(value, stream, indent=2, ensure_ascii=False, allow_nan=False)
        stream.write("\n")


# ---------------------------------------------------------------------------
# Excel review sheet
# ---------------------------------------------------------------------------
EXCEL_HEADERS = [
    "STT",
    "Tên",
    "Quận",
    "Category cũ",
    "Type",
    "Cuisine",
    "Dishes",
    "Brand",
    "Roles",
    "Nguồn",
    "Độ tin cậy",
    "Cờ cần xem",
]
FILLS = {
    "lệch category cũ": "F8CBAD",
    "AI không chắc": "FFE699",
    "mẫu ngẫu nhiên 10%": "DDEBF7",
}


def review_flags(records: list[dict[str, Any]], seed: int = SAMPLE_SEED) -> list[list[str]]:
    count = max(1, round(len(records) * SAMPLE_SHARE)) if records else 0
    sample = set(random.Random(seed).sample(range(len(records)), count))
    flags = []
    for i, record in enumerate(records):
        notes = list(record.get("notes") or [])
        if i in sample:
            notes.append("mẫu ngẫu nhiên 10%")
        flags.append(notes)
    return flags


def write_excel(records: list[dict[str, Any]], path: Path, seed: int = SAMPLE_SEED) -> int:
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    from openpyxl.utils import get_column_letter

    flags = review_flags(records, seed)
    book = Workbook()
    sheet = book.active
    sheet.title = "Nhãn địa điểm"
    sheet.append(EXCEL_HEADERS)
    for cell in sheet[1]:
        cell.font = Font(bold=True)
    marked = 0
    for n, (record, notes) in enumerate(zip(records, flags, strict=True), start=1):
        sheet.append(
            [
                n,
                record["name"],
                record.get("district"),
                record.get("category"),
                record.get("type_code"),
                record.get("cuisine_code"),
                ", ".join(record.get("dishes") or []),
                record.get("brand"),
                ", ".join(record.get("meal_roles") or []),
                record.get("source"),
                record.get("confidence"),
                "; ".join(notes),
            ]
        )
        color = next((FILLS[k] for k in FILLS if k in notes), None)
        if notes:
            marked += 1
        if color:
            for cell in sheet[sheet.max_row]:
                cell.fill = PatternFill("solid", start_color=color, end_color=color)
    widths = [6, 42, 10, 14, 16, 12, 24, 22, 30, 9, 11, 48]
    for i, width in enumerate(widths, start=1):
        sheet.column_dimensions[get_column_letter(i)].width = width
    sheet.freeze_panes = "B2"
    sheet.auto_filter.ref = sheet.dimensions

    stats = book.create_sheet("Thống kê group_key")
    stats.append(["group_key (quận|type|cuisine|giá)", "Số điểm"])
    for cell in stats[1]:
        cell.font = Font(bold=True)
    for key, count in sorted(
        Counter(r["group_key"] for r in records).items(), key=lambda kv: (-kv[1], kv[0])
    ):
        stats.append([key, count])
    stats.column_dimensions["A"].width = 44
    stats.column_dimensions["B"].width = 10
    stats.append([])
    stats.append(["Chú thích màu (sheet Nhãn địa điểm)"])
    for label, color in FILLS.items():
        stats.append([label])
        stats.cell(stats.max_row, 1).fill = PatternFill("solid", start_color=color, end_color=color)
    path.parent.mkdir(parents=True, exist_ok=True)
    book.save(path)
    return marked


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--catalog", type=Path, default=CATALOG)
    parser.add_argument("--work", type=Path, default=WORK)
    parser.add_argument("--excel", type=Path, help="Ghi file Excel duyệt (cần openpyxl)")
    parser.add_argument("--excel-only", action="store_true", help="Chỉ xuất Excel từ --work")
    parser.add_argument("--dry-run", action="store_true", help="Chỉ chạy luật, không ghi file")
    parser.add_argument("--relabel", action="store_true", help="Gán lại cả điểm đã có nhãn")
    parser.add_argument("--no-ai", action="store_true", help="Không gọi AI")
    parser.add_argument("--budget", type=float, default=BUDGET_USD)
    parser.add_argument("--model", default="gpt-6-luna", help="Dùng khi .env để trống AI_MODEL")
    args = parser.parse_args(argv)

    if args.excel_only:
        if not args.excel:
            parser.error("--excel-only cần --excel <đường dẫn .xlsx>")
        work = json.loads(args.work.read_text(encoding="utf-8"))
        marked = write_excel(work["records"], args.excel)
        print(f"Excel: {args.excel} ({len(work['records'])} dòng, {marked} dòng có cờ)")
        return 0

    catalog = json.loads(args.catalog.read_text(encoding="utf-8"))
    previous = {}
    if args.work.exists():
        previous = {r["name"]: r for r in json.loads(args.work.read_text("utf-8"))["records"]}
    meter = UsageMeter()
    use_ai = not (args.dry_run or args.no_ai)
    provider = None
    todo = sum(1 for row in catalog if args.relabel or needs_label(row))
    if use_ai and todo:
        provider = build_provider(meter, args.model)
    try:
        new_catalog, records = label_rows(
            catalog,
            provider=provider,
            meter=meter,
            relabel=args.relabel,
            use_ai=use_ai,
            budget=args.budget,
            previous=previous,
        )
    except BudgetExceeded as exc:
        print(f"DỪNG: {exc}. Không ghi file nào.")
        return 2
    finally:
        if provider is not None and meter.calls == 0:
            asyncio.run(provider.aclose())  # no request was sent, so no connection to close
    stats = summary(records, meter)
    if args.dry_run:
        unsure = sum(1 for r in records if "luật không chắc, chưa chạy AI" in r["notes"])
        stats["would_ask_ai"] = unsure
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    if args.dry_run:
        return 0
    if new_catalog != catalog:
        write_json(args.catalog, new_catalog)
        print(f"Đã ghi nhãn vào {args.catalog}")
    else:
        print("Catalog không đổi.")
    write_json(args.work, {"summary": stats, "records": records})
    if args.excel:
        marked = write_excel(records, args.excel)
        print(f"Excel: {args.excel} ({marked} dòng có cờ)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

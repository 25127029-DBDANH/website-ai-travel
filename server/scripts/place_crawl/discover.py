# /// script
# requires-python = ">=3.11"
# dependencies = ["playwright>=1.48"]
# ///
"""Discover Maps places, then filter one or more candidate CSVs for crawl_gmaps --input."""

import argparse
import csv
import hashlib
import html
import json
import math
import random
import re
import sys
import time
import unicodedata
from collections import Counter
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from itertools import islice
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import NamedTuple
from urllib.parse import quote_plus, unquote, urlsplit

from capture_fixtures import (
    BLOCKED_EXIT_CODE,
    MAX_SLEEP_SECONDS,
    MIN_SLEEP_SECONDS,
    build_search_url,
    strip_html,
)
from crawl_gmaps import SERVER, Blocked, open_browser, slugify
from overture import district_of
from parse_gmaps import (
    PERMANENT_CLOSURE,
    feed_state,
    haversine_m,
    is_blocked,
    parse_coords_from_url,
    parse_discovery_cards,
    parse_place_page,
)

CACHE = SERVER / "scripts/.cache/discover"
CATALOG = SERVER / "app/db/places_catalog.json"
# Simplified Nominatim geometries (OSM relation IDs and ODbL attribution in each file).
BOUNDARIES = SERVER / "app/tests/fixtures/boundaries"
DISTRICTS = (*tuple(f"Quận {n}" for n in (1, 3, 5, 10, 11)), "Bình Thạnh", "Thủ Đức")
FOOD_DRINK_CATEGORIES = frozenset({"food", "cafe"})
DUP_NAME_SIMILARITY = 0.85
DUP_NAME_MAX_METERS = 300.0
DUP_CLOSE_METERS = 80.0
DUP_CLOSE_SIMILARITY = 0.5
FIELDS = tuple(
    "name name_vi address district category lat lng group tags source source_url "
    "evidence rating review_count gmaps_category".split()
)
SOURCES = {"gmaps_search", "youtube", "overture"}
MEASURES = ("lat", "lng", "rating", "review_count")
OPTIONAL_FIELDS = (*MEASURES, "gmaps_category")
FEED_TARGET_CARDS = 50
FEED_MAX_STALE_SCROLLS = 3
FEED_MAX_SCROLLS = 20
FOOD_CATEGORY = "food"
# Food streets with anchor points every ~300 m, built by build_food_streets.py from OSM (ODbL).
STREETS_FILE = Path(__file__).with_name("food_streets.json")
STREET_ZOOM = 17
STREET_QUERY_BUDGET = 1500  # Truy vấn tối đa mỗi quận GĐ đặt (T-188).


@dataclass(frozen=True)
class Group:
    category: str
    terms: tuple[str, ...]
    tags: tuple[str, ...]
    reviews: int = 300
    gmaps_allow: tuple[str, ...] = ()
    gmaps_deny: tuple[str, ...] = ()


# "Meat", "Grill", "Chicken" are Maps labels of famous eateries (vịt quay, lẩu dê), so food groups
# allow them. These deny terms keep the raw-meat trade out ("Butcher shop", "Meat wholesaler").
MEAT_TRADE_DENY = ("butcher", "wholesaler", "supplier", "processor", "packer", "market")

GROUPS = {
    "khu_vui_choi": Group(
        "entertainment",
        (
            "khu vui chơi",
            "khu trò chơi trong nhà",
            "bowling",
            "trượt patin",
            "trượt băng",
            "escape room",
            "công viên nước",
        ),
        ("vui chơi", "gia đình"),
        gmaps_allow=(
            "playground",
            "escape room",
            "water park",
            "theme park",
            "amusement",
            "bowling",
            "skating",
            "recreation center",
            "children hall",
            "fairground",
            "go-kart",
            "laser tag",
            "trampoline",
            "billiard",
            "billard",
            "khu vui chơi",
            "công viên nước",
            "công viên giải trí",
            "trò chơi",
            "trượt băng",
            "trượt patin",
        ),
        gmaps_deny=(
            "rv park",
            "city park",
            "parking",
            "store",
            "shop",
            "restaurant",
            "bistro",
            "cafe",
            "coffee",
            "bar",
            "pub",
            "hotel",
            "office",
            "school",
            "clinic",
            "hospital",
            "supply",
            "market",
        ),
    ),
    "giai_tri": Group(
        "entertainment",
        ("rạp phim", "sân khấu kịch", "sân khấu ca nhạc", "phố đi bộ", "phố đêm"),
        ("giải trí", "giới trẻ"),
        gmaps_allow=(
            "movie theater",
            "cinema",
            "performing arts",
            "theater",
            "theatre",
            "concert hall",
            "stage",
            "live music",
            "pedestrian",
            "night market",
            "tourist attraction",
            "cultural center",
            "opera house",
            "amphitheater",
            "comedy club",
            "rạp chiếu phim",
            "rạp phim",
            "sân khấu",
            "nhà hát",
            "phố đi bộ",
            "phố đêm",
            "nhạc sống",
            "điểm thu hút khách du lịch",
        ),
        gmaps_deny=(
            "musical instrument store",
            "music store",
            "store",
            "shop",
            "restaurant",
            "bistro",
            "vietnamese",
            "chinese",
            "japanese",
            "korean",
            "thai",
            "cafe",
            "coffee",
            "office",
            "school",
            "clinic",
            "hotel",
            "repair",
            "flower market",
        ),
    ),
    "an_vat": Group(
        "food",
        (
            "ăn vặt",
            "bánh tráng trộn",
            "ốc",
            "chè",
            "phá lấu",
            "bột chiên",
            "xiên nướng",
            "khu ẩm thực đường phố",
        ),
        ("ăn vặt",),
        150,
        gmaps_allow=(
            "bistro",
            "snack",
            "dessert",
            "street food",
            "food court",
            "fast food",
            "vietnamese",
            "seafood",
            "restaurant",
            "bakery",
            "ice cream",
            "juice",
            "sweet",
            "fruit",
            "cafeteria",
            "barbecue",
            "grill",
            "noodle",
            "tiffin",
            "eatery",
            "deli",
            "takeout",
            "quán",
            "ăn vặt",
            "chè",
            "ốc",
            "bánh",
            "ẩm thực",
        ),
        gmaps_deny=(
            "coffee shop",
            "coffee store",
            "cafe",
            "grocery store",
            "convenience store",
            "clothing store",
            "electronics store",
            "gift shop",
            "book store",
            "hotel",
            "office",
            "school",
            "clinic",
            "hospital",
            "park",
            "temple",
            "church",
            "night club",
            "karaoke",
            "shopping mall",
            "supermarket",
        ),
    ),
    "tttm": Group(
        "shopping",
        ("trung tâm thương mại", "mall"),
        ("mua sắm",),
        gmaps_allow=(
            "shopping mall",
            "shopping center",
            "shopping centre",
            "mall",
            "department store",
            "outlet",
            "trung tâm thương mại",
            "siêu thị",
        ),
        gmaps_deny=(
            "business center",
            "office",
            "restaurant",
            "cafe",
            "coffee",
            "hotel",
            "school",
            "clinic",
            "hospital",
            "parking",
            "convenience store",
            "grocery",
        ),
    ),
    "cho_dem": Group(
        "shopping",
        ("chợ đêm",),
        ("chợ", "buổi tối"),
        gmaps_allow=(
            "night market",
            "market",
            "bazaar",
            "food court",
            "pedestrian",
            "chợ đêm",
            "chợ",
            "phố đêm",
        ),
        gmaps_deny=(
            "supermarket",
            "hypermarket",
            "hiking",
            "restaurant",
            "cafe",
            "coffee",
            "hotel",
            "office",
            "school",
            "clinic",
            "parking",
        ),
    ),
    "nha_sach": Group(
        "shopping",
        ("đường sách", "nhà sách lớn"),
        ("nhà sách", "mua sắm"),
        gmaps_allow=(
            "book store",
            "bookstore",
            "books",
            "bookshop",
            "book shop",
            "stationery",
            "comic",
            "nhà sách",
            "hiệu sách",
            "đường sách",
        ),
        gmaps_deny=(
            "coffee shop",
            "cafe",
            "office supply",
            "grocery",
            "supermarket",
            "restaurant",
            "hotel",
            "school",
            "clinic",
            "library",
        ),
    ),
    # Ẩm thực mở rộng (không thêm cà phê)
    "mon_hoa": Group(
        "food",
        ("quán ăn người hoa", "dim sum", "hủ tiếu mì"),
        ("người Hoa", "hủ tiếu", "đặc sản"),
        150,
        gmaps_allow=(
            "chinese",
            "dim sum",
            "cantonese",
            "hakka",
            "mandarin",
            "taiwanese",
            "hong kong",
            "sichuan",
            "teochew",
            "noodle",
            "dumpling",
            "bistro",
            "restaurant",
            "asian",
            "hot pot",
            "congee",
            "soup",
            "grill",
            "meat",
            "chicken",
            "nhà hàng hoa",
            "món hoa",
            "hủ tiếu",
            "mì",
            "sủi cảo",
            "há cảo",
            "quán ăn",
        ),
        gmaps_deny=(
            "vietnamese",
            "pho",
            "korean",
            "japanese",
            "thai",
            "italian",
            "french",
            "indian",
            "american",
            "mexican",
            "pizza",
            "sushi",
            "hamburger",
            "steak",
            "bakery",
            "cafe",
            "coffee",
            "tea house",
            "beer garden",
            "bar",
            "pub",
            "karaoke",
            "store",
            "hotel",
            "office",
            "school",
            "clinic",
            *MEAT_TRADE_DENY,
        ),
    ),
    "mon_viet": Group(
        "food",
        ("phở", "cơm tấm", "bún bò", "bánh mì", "bún riêu"),
        ("bình dân", "đặc sản", "phở", "bánh mì"),
        150,
        gmaps_allow=(
            "vietnamese",
            "pho",
            "phở",
            "noodle",
            "rice",
            "sandwich",
            "bánh mì",
            "bistro",
            "restaurant",
            "bakery",
            "eatery",
            "soup",
            "seafood",
            "chicken",
            "meat",
            "asian",
            "breakfast",
            "lunch",
            "deli",
            "fast food",
            "quán ăn",
            "nhà hàng việt",
            "cơm",
            "bún",
        ),
        gmaps_deny=(
            "japanese",
            "korean",
            "thai",
            "chinese",
            "italian",
            "french",
            "indian",
            "mexican",
            "sushi",
            "pizza",
            "cafe",
            "coffee",
            "bar",
            "pub",
            "karaoke",
            "store",
            "hotel",
            "office",
            "school",
            "clinic",
            "grocery",
            "supermarket",
            *MEAT_TRADE_DENY,
        ),
    ),
    "nha_hang_chau_a": Group(
        "food",
        ("nhà hàng nhật", "nhà hàng hàn quốc", "nhà hàng thái"),
        ("nổi tiếng", "ẩm thực châu Á"),
        150,
        gmaps_allow=(
            "japanese",
            "korean",
            "thai",
            "sushi",
            "ramen",
            "udon",
            "izakaya",
            "yakiniku",
            "teppanyaki",
            "shabu",
            "asian",
            "fusion",
            "noodle",
            "barbecue",
            "bbq",
            "hot pot",
            "buffet",
            "restaurant",
            "bistro",
            "nhật",
            "hàn quốc",
            "thái",
            "châu á",
        ),
        gmaps_deny=(
            "vietnamese",
            "pho",
            "italian",
            "french",
            "american",
            "mexican",
            "pizza",
            "cafe",
            "coffee",
            "tea house",
            "beer garden",
            "bar",
            "pub",
            "karaoke",
            "store",
            "grocery",
            "supermarket",
            "hotel",
            "office",
            "school",
            "clinic",
        ),
    ),
    "lau": Group(
        "food",
        ("quán lẩu", "lẩu hải sản"),
        ("lẩu", "nhậu", "nổi tiếng"),
        150,
        gmaps_allow=(
            "hot pot",
            "hotpot",
            "shabu",
            "sukiyaki",
            "seafood",
            "crab",
            "fish",
            "restaurant",
            "bistro",
            "buffet",
            "vietnamese",
            "chinese",
            "thai",
            "japanese",
            "korean",
            "asian",
            "chicken",
            "beef",
            "meat",
            "grill",
            "barbecue",
            "lẩu",
            "hải sản",
            "nhà hàng",
            "quán ăn",
        ),
        gmaps_deny=(
            "cafe",
            "coffee",
            "tea house",
            "bakery",
            "dessert",
            "ice cream",
            "pizza",
            "sandwich",
            "store",
            "grocery",
            "supermarket",
            "hotel",
            "office",
            "school",
            "clinic",
            "karaoke",
            "bar",
            "pub",
            *MEAT_TRADE_DENY,
        ),
    ),
    "nuong": Group(
        "food",
        ("quán nướng", "bbq"),
        ("nướng", "nhậu"),
        150,
        gmaps_allow=(
            "barbecue",
            "bbq",
            "grill",
            "yakiniku",
            "yakitori",
            "steak",
            "buffet",
            "restaurant",
            "bistro",
            "korean",
            "japanese",
            "vietnamese",
            "seafood",
            "izakaya",
            "meat",
            "chicken",
            "nướng",
            "nhà hàng",
            "quán ăn",
        ),
        gmaps_deny=(
            "cafe",
            "coffee",
            "tea house",
            "bakery",
            "dessert",
            "ice cream",
            "pizza",
            "sandwich",
            "store",
            "grocery",
            "supermarket",
            "hotel",
            "office",
            "school",
            "clinic",
            "karaoke",
            "bar",
            "pub",
            *MEAT_TRADE_DENY,
        ),
    ),
    "quan_chay": Group(
        "food",
        ("quán chay", "nhà hàng chay"),
        ("chay", "bình dân", "địa phương"),
        100,
        gmaps_allow=(
            "vegetarian",
            "vegan",
            "health food",
            "organic",
            "salad",
            "macrobiotic",
            "chay",
            "thực dưỡng",
        ),
        gmaps_deny=(
            "rice restaurant",
            "seafood",
            "barbecue",
            "bbq",
            "grill",
            "steak",
            "chicken",
            "beef",
            "pork",
            "pho",
            "cafe",
            "coffee",
            "bar",
            "pub",
            "store",
            "grocery",
            "supermarket",
            "hotel",
            "office",
            "school",
            "clinic",
        ),
    ),
    # Tham quan
    "bao_tang_di_tich": Group(
        "culture",
        ("bảo tàng", "di tích lịch sử"),
        ("bảo tàng", "lịch sử", "di sản"),
        50,
        gmaps_allow=(
            "museum",
            "historical",
            "history",
            "heritage",
            "monument",
            "memorial",
            "landmark",
            "art gallery",
            "gallery",
            "exhibition",
            "cultural",
            "palace",
            "fortress",
            "bảo tàng",
            "di tích",
            "lịch sử",
            "di sản",
            "triển lãm",
            "phòng trưng bày",
        ),
        gmaps_deny=(
            "restaurant",
            "bistro",
            "cafe",
            "coffee",
            "bar",
            "pub",
            "store",
            "shop",
            "hotel",
            "office",
            "school",
            "clinic",
            "hospital",
            "park",
            "village hall",
            "market",
            "mall",
        ),
    ),
    "chua_nha_tho": Group(
        "culture",
        ("chùa", "nhà thờ", "hội quán"),
        ("tôn giáo", "di sản", "người Hoa"),
        50,
        gmaps_allow=(
            "temple",
            "church",
            "pagoda",
            "place of worship",
            "religious",
            "shrine",
            "cathedral",
            "chapel",
            "mosque",
            "monastery",
            "abbey",
            "basilica",
            "synagogue",
            "assembly hall",
            "chùa",
            "nhà thờ",
            "hội quán",
            "đền",
            "miếu",
            "thánh đường",
            "tôn giáo",
            "thờ tự",
        ),
        gmaps_deny=(
            "restaurant",
            "bistro",
            "cafe",
            "coffee",
            "bar",
            "pub",
            "vietnamese",
            "chinese",
            "store",
            "shop",
            "office",
            "government",
            "social security",
            "clinic",
            "hospital",
            "repair",
            "hotel",
            "school",
            "market",
            "mall",
        ),
    ),
    "cong_vien": Group(
        "park",
        ("công viên",),
        ("công viên", "cây xanh"),
        50,
        gmaps_allow=(
            "park",
            "garden",
            "botanical",
            "plaza",
            "square",
            "green space",
            "nature",
            "công viên",
            "vườn",
            "quảng trường",
        ),
        gmaps_deny=(
            "water park",
            "theme park",
            "amusement park",
            "rv park",
            "car park",
            "parking",
            "industrial park",
            "business park",
            "restaurant",
            "bistro",
            "cafe",
            "coffee",
            "store",
            "shop",
            "hotel",
            "office",
            "school",
            "clinic",
        ),
    ),
    # Giải trí mở rộng
    "karaoke": Group(
        "entertainment",
        ("karaoke",),
        ("giải trí", "buổi tối", "giới trẻ"),
        100,
        gmaps_allow=("karaoke",),
        gmaps_deny=(
            "store",
            "shop",
            "restaurant",
            "cafe",
            "coffee",
            "hotel",
            "office",
            "school",
            "repair",
            "audio",
        ),
    ),
    "phong_tra": Group(
        "entertainment",
        ("phòng trà", "nhạc sống"),
        ("buổi tối", "nhạc sống", "giới trẻ"),
        80,
        gmaps_allow=(
            "live music",
            "music venue",
            "concert",
            "lounge",
            "tea house",
            "cafe",
            "bar",
            "night club",
            "jazz club",
            "acoustic",
            "phòng trà",
            "nhạc sống",
            "quán trà",
            "quán cà phê",
        ),
        gmaps_deny=(
            "musical instrument store",
            "music store",
            "music school",
            "recording studio",
            "store",
            "shop",
            "restaurant",
            "bistro",
            "hotel",
            "office",
            "school",
            "clinic",
            "repair",
        ),
    ),
    "bar_pub": Group(
        "entertainment",
        ("bar", "pub"),
        ("buổi tối", "giới trẻ", "nhậu"),
        100,
        gmaps_allow=(
            "bar",
            "pub",
            "brewpub",
            "beer",
            "cocktail",
            "wine",
            "lounge",
            "night club",
            "taproom",
            "izakaya",
            "gastropub",
            "club",
            "quán bar",
            "quán rượu",
            "quán bia",
        ),
        gmaps_deny=(
            "karaoke",
            "snack bar",
            "juice bar",
            "salad bar",
            "espresso bar",
            "coffee",
            "cafe",
            "store",
            "shop",
            "restaurant",
            "hotel",
            "office",
            "school",
            "clinic",
            "billard",
            "billiard",
        ),
    ),
    "game_center": Group(
        "entertainment",
        ("game center", "khu trò chơi điện tử"),
        ("vui chơi", "giới trẻ"),
        80,
        gmaps_allow=(
            "arcade",
            "game",
            "gaming",
            "recreation center",
            "internet cafe",
            "amusement",
            "bowling",
            "escape room",
            "indoor playground",
            "billard",
            "billiard",
            "cyber",
            "esports",
            "trò chơi",
            "giải trí",
            "bida",
            "quán net",
            "phòng máy",
        ),
        gmaps_deny=(
            "trading card store",
            "coffee store",
            "coffee shop",
            "tea house",
            "store",
            "shop",
            "restaurant",
            "hotel",
            "office",
            "school",
            "clinic",
            "park",
        ),
    ),
    # Mua sắm mở rộng
    "cho": Group(
        "shopping",
        ("chợ",),
        ("chợ", "mua sắm"),
        150,
        gmaps_allow=(
            "market",
            "bazaar",
            "flea market",
            "farmers",
            "produce market",
            "seafood market",
            "wet market",
            "chợ",
        ),
        gmaps_deny=(
            "supermarket",
            "hypermarket",
            "mini market",
            "minimarket",
            "convenience",
            "restaurant",
            "cafe",
            "coffee",
            "hotel",
            "office",
            "school",
            "clinic",
            "parking",
        ),
    ),
    "pho_chuyen_doanh": Group(
        "shopping",
        ("phố chuyên doanh", "phố mua sắm"),
        ("mua sắm", "địa phương"),
        80,
        gmaps_allow=(
            "shopping mall",
            "shopping center",
            "shopping centre",
            "market",
            "bazaar",
            "pedestrian",
            "boutique",
            "clothing",
            "fashion",
            "fabric",
            "textile",
            "antique",
            "craft",
            "art",
            "flower",
            "gift",
            "souvenir",
            "phố",
            "chợ",
            "mua sắm",
            "thời trang",
        ),
        gmaps_deny=(
            "tax",
            "government",
            "office",
            "department",
            "supermarket",
            "hypermarket",
            "grocery",
            "convenience",
            "electronics",
            "gold dealer",
            "repair",
            "clinic",
            "hospital",
            "school",
            "hotel",
            "restaurant",
            "cafe",
            "coffee",
            "fruit and vegetable",
            "toy store",
        ),
    ),
    "luu_niem": Group(
        "shopping",
        ("cửa hàng lưu niệm", "quà lưu niệm"),
        ("mua sắm", "lưu niệm"),
        50,
        gmaps_allow=(
            "gift",
            "souvenir",
            "craft",
            "handicraft",
            "novelty",
            "collectible",
            "pottery",
            "ceramic",
            "silk",
            "antique",
            "art",
            "curio",
            "lưu niệm",
            "quà tặng",
            "thủ công",
            "mỹ nghệ",
        ),
        gmaps_deny=(
            "grocery",
            "supermarket",
            "convenience",
            "electronics",
            "restaurant",
            "cafe",
            "coffee",
            "hotel",
            "office",
            "school",
            "clinic",
            "hospital",
            "repair",
            "clothing store",
            "shoe store",
            "jewelry",
        ),
    ),
}
# Excel's _is_chain_cafe needs a pre-labelled café/chain column; search results have neither.
CHAIN = re.compile(
    r"\b(highlands?|katinat|phuc ?long|the coffee house|starbucks|trung nguyen|"
    r"cong (?:ca phe|caphe|coffee|cafe)|phe la|ong bau|guta|gong cha|tocotoco)\b"
)
# Terms for `streets` only. Each runs once per anchor point, so adding these dishes to `run`
# would cost 12 × 7 more district-wide queries that the 50-card feed already truncates.
# Two generic terms catch every eatery on the street; the dishes reach Chợ Lớn's long tail.
STREET_TERMS = (
    ("mon_viet", "quán ăn"),
    ("an_vat", "ăn vặt"),
    ("mon_hoa", "sủi cảo"),
    ("mon_hoa", "há cảo"),
    ("mon_hoa", "mì vịt tiềm"),
    ("mon_hoa", "vịt quay"),
    ("mon_viet", "cháo"),
    ("lau", "lẩu dê"),
)
# T-190 pilot: these found 0 places the terms above had not. Only --all-food-terms adds them.
STREET_EXTRA_TERMS = (
    ("mon_viet", "cơm gà"),
    ("mon_viet", "bánh cuốn"),
    ("an_vat", "bò bía"),
    ("mon_viet", "hủ tiếu Nam Vang"),
    ("mon_viet", "bánh xèo"),
    ("mon_viet", "bò kho"),
)
# Anchors 300 m apart shared 93-96% of their cards in T-190, so streets keeps one per 900 m.
STREET_ANCHOR_SPACING = 900.0


@dataclass(frozen=True)
class ReviewThresholds:
    """CLI overrides of Group.reviews for food groups. Unset values keep each group's own."""

    food: int | None = None
    by_district: dict[str, int] = field(default_factory=dict)

    def minimum(self, group, district):
        spec = GROUPS[group]
        if spec.category == FOOD_CATEGORY:
            if district in self.by_district:
                return self.by_district[district]
            if self.food is not None:
                return self.food
        return spec.reviews


DEFAULT_THRESHOLDS = ReviewThresholds()


class StreetQuery(NamedTuple):
    group: str
    district: str
    street: str
    query: str
    lat: float
    lng: float


def resolve_districts(districts=None):
    if not districts:
        return DISTRICTS
    selected = tuple(dict.fromkeys(districts))
    invalid = [d for d in selected if d not in DISTRICTS]
    if invalid:
        raise ValueError(f"Quận không hợp lệ: {', '.join(invalid)}")
    return selected


def parse_district_reviews(text):
    """Parse "Quận 5=100,Quận 10=100" into {district: minimum reviews}."""
    result = {}
    for part in filter(None, (p.strip() for p in text.split(","))):
        district, sep, value = part.rpartition("=")
        district, value = district.strip(), value.strip()
        if not sep or not district or not value.isdigit():
            raise ValueError(f"Sai cú pháp ngưỡng quận: {part!r} (dạng 'Quận 5=100')")
        resolve_districts([district])
        result[district] = int(value)
    return result


def query_plan(districts=None):
    target_districts = resolve_districts(districts)
    for group, spec in GROUPS.items():
        for term in spec.terms:
            for district in target_districts:
                yield group, district, f"{term}, {district}, Thành phố Hồ Chí Minh"


@contextmanager
def atomic_text(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile("w", dir=path.parent, delete=False, encoding="utf-8", newline="") as f:
        temp = Path(f.name)
        try:
            yield f
            f.close()
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)


def write_candidates(path, rows):
    with atomic_text(path) as f:
        writer = csv.DictWriter(f, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows)


def read_candidates(paths):
    for path in paths:
        with path.open(encoding="utf-8-sig", newline="") as f:
            reader = csv.DictReader(f)
            if missing := set(FIELDS).difference(OPTIONAL_FIELDS, reader.fieldnames or ()):
                raise ValueError(f"{path}: thiếu cột {', '.join(sorted(missing))}")
            for row in reader:
                yield {k: (row.get(k) or "").strip() for k in FIELDS}


def maps_url(url, prefix="/maps/"):
    try:
        parts = urlsplit(url)
    except ValueError:
        return False
    return (
        parts.scheme == "https"
        and parts.netloc in {"www.google.com", "google.com"}
        and parts.path.startswith(prefix)
    )


def place_pin(url):
    # The @lat,lng part sets the camera, even on a detail page. Only !3d/!4d identifies a pin.
    path = unquote(urlsplit(url).path)
    return parse_coords_from_url(path) if "!3d" in path else None


def _norm_category(text: str) -> str:
    return " ".join(unicodedata.normalize("NFC", text or "").casefold().split())


def _label_has_term(label: str, term: str) -> bool:
    return bool(re.search(rf"(?<!\w){re.escape(term)}(?!\w)", label))


def matches_gmaps_category(group: str, gmaps_category: str) -> bool:
    label = _norm_category(gmaps_category)
    if not label:
        return True
    spec = GROUPS.get(group)
    if spec is None:
        return False
    if any(_label_has_term(label, _norm_category(term)) for term in spec.gmaps_deny):
        return False
    if spec.gmaps_allow:
        return any(_label_has_term(label, _norm_category(term)) for term in spec.gmaps_allow)
    return True


def scroll_feed_results(
    session,
    url: str,
    raw: str,
    *,
    target_cards: int = FEED_TARGET_CARDS,
    max_stale: int = FEED_MAX_STALE_SCROLLS,
    max_scrolls: int = FEED_MAX_SCROLLS,
    sleep_fn=None,
) -> tuple[str, str, int | None]:
    """Scroll Google Maps div[role='feed'] until target cards, end-of-list, or stale limit."""
    if not hasattr(session, "scroll_feed") or maps_url(url, "/maps/place/"):
        return url, raw, None
    has_feed, count, reached_end = feed_state(raw)
    if not has_feed or count >= target_cards or reached_end:
        return url, raw, None
    sleeper = sleep_fn if sleep_fn is not None else time.sleep
    stale = 0
    status = None
    for _ in range(max_scrolls):
        if count >= target_cards or reached_end or stale >= max_stale:
            break
        if not session.scroll_feed():
            break
        sleeper(random.uniform(MIN_SLEEP_SECONDS, MAX_SLEEP_SECONDS))
        url, raw, status = session.snapshot()
        if is_blocked(url, raw, status):
            raise Blocked
        has_feed, next_count, reached_end = feed_state(raw)
        if not has_feed:
            break
        if next_count > count:
            count = next_count
            stale = 0
        else:
            stale += 1
    return url, raw, status


class MapsCache:
    """Store the final URL and stripped DOM together so a redirect replays as a detail page."""

    def __init__(self, args, stack):
        self.directory = args.cache_dir
        self.offline = args.dry_run
        self.profile = args.profile_dir
        self.headed = getattr(args, "headed", False)
        self.stack = stack
        self.session = None
        self.misses = 0

    def page(self, url, *, scroll=False):
        if not maps_url(url):
            raise ValueError("URL tra cứu không thuộc Google Maps")
        path = self.directory / (hashlib.sha256(url.encode()).hexdigest() + ".html")
        if path.is_file():
            header, _, body = path.read_text(encoding="utf-8").partition("\n")
            match = re.fullmatch(r'<base href="([^"]+)">', header)
            if not match:
                raise ValueError(f"Cache thiếu URL cuối: {path}")
            final = html.unescape(match[1])
            if is_blocked(final, body):
                raise Blocked
            if not maps_url(final):
                raise ValueError(f"Cache sai nguồn: {path}")
            return final, body
        if self.offline:
            self.misses += 1
            return url, ""
        if self.session is None:
            self.session = self.stack.enter_context(
                open_browser(profile_dir=self.profile, headed=self.headed)
            )
        else:
            time.sleep(random.uniform(MIN_SLEEP_SECONDS, MAX_SLEEP_SECONDS))
        final, raw, status = self.session.goto(url)
        if is_blocked(final, raw, status):
            raise Blocked
        if (status and status >= 400) or not maps_url(final):
            raise ValueError(f"Trang Maps không khả dụng (HTTP {status}, url={final})")
        if scroll:
            final, raw, scroll_status = scroll_feed_results(self.session, final, raw)
            if is_blocked(final, raw, scroll_status):
                raise Blocked
            if (scroll_status and scroll_status >= 400) or not maps_url(final):
                raise ValueError(f"Trang Maps không khả dụng (HTTP {scroll_status}, url={final})")
        body = strip_html(raw)
        with atomic_text(path) as f:
            f.write(f'<base href="{html.escape(final, quote=True)}">\n{body}')
        return final, body

    def results(self, url, *, scroll=False):
        final, body = self.page(url, scroll=True) if scroll else self.page(url)
        if maps_url(final, "/maps/place/"):
            details = parse_place_page(body)
            cards = (
                [dict(details, url=final, gmaps_category=details.get("category", ""))]
                if details["name"]
                else []
            )
        else:
            cards = parse_discovery_cards(body)
        for card in cards:
            coords = place_pin(card["url"])
            yield dict(card, lat=coords[0] if coords else "", lng=coords[1] if coords else "")


def _search_row(hit, group, district, *evidence):
    spec = GROUPS[group]
    return dict(
        name=hit["name"],
        name_vi=hit["name"],
        address=hit["address"],
        district=district,
        category=spec.category,
        group=group,
        tags="|".join(spec.tags),
        source="gmaps_search",
        source_url=hit["url"],
        evidence=" · ".join(filter(None, (*evidence, hit["closed_status"]))),
        gmaps_category=hit.get("gmaps_category", ""),
        **{k: hit.get(k) for k in MEASURES},
    )


def search_rows(plan, maps):
    items = list(plan)
    total = len(items)
    for idx, (group, district, query) in enumerate(items, 1):
        hits = list(maps.results(build_search_url(query), scroll=True))
        print(f"[{idx}/{total}] {group} | {district} | {query} → {len(hits)}", flush=True)
        for hit in hits:
            yield _search_row(hit, group, district, query)


def street_search_url(query, lat, lng, zoom=STREET_ZOOM):
    """Maps search with the camera pinned at (lat, lng), so results stay near that street."""
    lat, lng = float(lat), float(lng)
    if not (math.isfinite(lat) and math.isfinite(lng) and -90 <= lat <= 90 and -180 <= lng <= 180):
        raise ValueError(f"Toạ độ neo không hợp lệ: {lat},{lng}")
    return f"https://www.google.com/maps/search/{quote_plus(query)}/@{lat:.6f},{lng:.6f},{zoom}z"


def _point(value, where):
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        raise ValueError(f"{where}: điểm neo phải là [lat, lng]")
    lat, lng = (number(v) if not isinstance(v, bool) else None for v in value)
    if lat is None or lng is None or not (-90 <= lat <= 90 and -180 <= lng <= 180):
        raise ValueError(f"{where}: toạ độ không hợp lệ {value!r}")
    return lat, lng


def load_streets(path, districts=None):
    """Read [{district, street, points: [[lat, lng], ...]}], bare or under an object's "streets"."""
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    items = raw.get("streets") if isinstance(raw, dict) else raw
    if not isinstance(items, list):
        raise ValueError(f"{path}: cần danh sách đường")
    allowed = set(resolve_districts(districts))
    streets = []
    for idx, item in enumerate(items):
        where = f"{path}[{idx}]"
        if not isinstance(item, dict):
            raise ValueError(f"{where}: mỗi đường phải là object")
        district, street, points = item.get("district"), item.get("street"), item.get("points")
        if not isinstance(district, str) or district not in DISTRICTS:
            raise ValueError(f"{where}: quận không hợp lệ {district!r}")
        if not isinstance(street, str) or not street.strip():
            raise ValueError(f"{where}: thiếu tên đường")
        if not isinstance(points, list) or not points:
            raise ValueError(f"{where}: thiếu điểm neo")
        anchors = tuple(_point(p, where) for p in points)
        if district in allowed:
            streets.append((district, street.strip(), anchors))
    return streets


def thin_anchors(streets, spacing=STREET_ANCHOR_SPACING):
    """Keep a street's first anchor, then each one at least `spacing` metres from the last kept."""
    if spacing <= 0:
        return list(streets)
    thinned = []
    for district, street, points in streets:
        kept = [points[0]]
        for point in points[1:]:
            if haversine_m(*kept[-1], *point) >= spacing:
                kept.append(point)
        thinned.append((district, street, tuple(kept)))
    return thinned


def street_terms(all_food_terms=False):
    terms = list(STREET_TERMS)
    if all_food_terms:
        terms += STREET_EXTRA_TERMS
        terms += [(g, t) for g, s in GROUPS.items() if s.category == FOOD_CATEGORY for t in s.terms]
    return tuple(dict.fromkeys(terms))


def street_plan(streets, terms):
    for district, street, points in streets:
        for lat, lng in points:
            for group, term in terms:
                yield StreetQuery(group, district, street, f"{term} {street}", lat, lng)


def street_estimate(streets, terms):
    """Lines describing queries per district, plus districts over STREET_QUERY_BUDGET."""
    per = {}
    for district, _, points in streets:
        names, anchors = per.get(district, (0, 0))
        per[district] = (names + 1, anchors + len(points))
    lines, over = [], []
    for district in (d for d in DISTRICTS if d in per):
        names, anchors = per[district]
        queries = anchors * len(terms)
        lines.append(
            f"{district}: {names} đường · {anchors} điểm neo × {len(terms)} từ khoá"
            f" = {queries} truy vấn"
        )
        if queries > STREET_QUERY_BUDGET:
            over.append(district)
    total = sum(anchors for _, anchors in per.values()) * len(terms)
    hours = total * (MIN_SLEEP_SECONDS + MAX_SLEEP_SECONDS) / 2 / 3600
    lines.append(f"Tổng: {total} truy vấn (chờ ≥ {hours:.1f} giờ, chưa tính cuộn danh sách)")
    if over:
        lines.append(
            f"Vượt {STREET_QUERY_BUDGET} truy vấn/quận: {', '.join(over)}. Giảm bằng cách bỏ"
            " --all-food-terms, bớt đường trong food_streets.json hoặc chạy từng quận."
        )
    return total, lines


def street_rows(plan, maps):
    items = list(plan)
    total = len(items)
    seen = set()
    for idx, q in enumerate(items, 1):
        hits = list(maps.results(street_search_url(q.query, q.lat, q.lng), scroll=True))
        anchor = f"neo {q.lat:.6f},{q.lng:.6f}"
        print(f"[{idx}/{total}] {q.group} | {q.district} | {q.query} @ {anchor} → {len(hits)}")
        for hit in hits:
            # Neighbouring anchors (300 m apart) return many of the same cards.
            pin = (hit["name"], hit["lat"], hit["lng"]) if hit["lat"] != "" else (hit["url"],)
            # The district is part of the key: a card leaking into the previous district's run
            # must still count for its own district later in the same process.
            key = (q.district, q.group, *pin)
            if key in seen:
                continue
            seen.add(key)
            yield _search_row(hit, q.group, q.district, q.query, f"đường {q.street}", anchor)


def number(value):
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    return n if math.isfinite(n) else None


def in_district(lat, lng, district):
    y, x = number(lat), number(lng)
    return (
        district in DISTRICTS
        and y is not None
        and x is not None
        and district_of(y, x, boundaries_dir=BOUNDARIES) == district
    )


def eligible(row, *, allow_missing=False, thresholds=None):
    minimum = (thresholds or DEFAULT_THRESHOLDS).minimum(row["group"], row["district"])
    rating, count = number(row["rating"]), number(row["review_count"])
    if not (allow_missing and row["rating"] in (None, "")):
        if rating is None or not 4 <= rating <= 5:
            return False
    if not (allow_missing and row["review_count"] in (None, "")):
        if count is None or not count.is_integer() or count < minimum:
            return False
    if allow_missing and any(row[key] in (None, "") for key in ("lat", "lng")):
        return True
    return in_district(row["lat"], row["lng"], row["district"])


def similarity(left, right):
    return SequenceMatcher(None, slugify(left), slugify(right), autojunk=False).ratio()


def _is_food_or_drink(item):
    return (item.get("category") or "").strip().casefold() in FOOD_DRINK_CATEGORIES


def duplicate(row, existing):
    names = {row.get("name"), row.get("name_vi")} - {None, ""}
    lat = number(row.get("latitude", row.get("lat")))
    lng = number(row.get("longitude", row.get("lng")))
    row_food = _is_food_or_drink(row)
    for old in existing:
        aliases = {old.get("name_vi"), old.get("name")} - {None, ""}
        max_sim = max((similarity(a, b) for a in names for b in aliases), default=0.0)
        y = number(old.get("latitude", old.get("lat")))
        x = number(old.get("longitude", old.get("lng")))
        if lat is None or lng is None or y is None or x is None:
            if max_sim >= DUP_NAME_SIMILARITY:
                return True
            continue
        dist = haversine_m(lat, lng, y, x)
        if max_sim >= DUP_NAME_SIMILARITY and dist < DUP_NAME_MAX_METERS:
            return True
        if dist < DUP_CLOSE_METERS:
            if max_sim >= DUP_CLOSE_SIMILARITY:
                return True
            if not row_food and not _is_food_or_drink(old):
                return True
    return False


def chain_name(name):
    return CHAIN.search(slugify(name).replace("-", " "))


def enrich(row, maps):
    district, name = row["district"], row["name_vi"]
    query = build_search_url(f"{name}, {district}, Thành phố Hồ Chí Minh")
    url = row["source_url"]
    direct = row["source"] == "gmaps_search" and maps_url(url, "/maps/place/")
    hits = []
    for hit in maps.results(url if direct else query):
        score = similarity(name, hit["name"])
        if score < 0.85 or (hit["lat"] != "" and not in_district(hit["lat"], hit["lng"], district)):
            continue
        hits.append((score, hit))
    hits.sort(key=lambda pair: pair[0], reverse=True)
    if not hits or (len(hits) > 1 and hits[0][0] == hits[1][0]):
        return None
    hit = hits[0][1]
    if not direct and not hit["closed_status"] and any(hit.get(k) in (None, "") for k in MEASURES):
        # A card can omit reviews or the pin. Follow only the already matched Maps link.
        detail = next(maps.results(hit["url"]), None)
        if not detail or similarity(name, detail["name"]) < 0.85:
            return None
        hit.update({k: v for k, v in detail.items() if v not in (None, "")})
    if hit["closed_status"] or chain_name(hit["name"]):
        return None
    # Retain observed card measurements if a matched detail page omits them.
    measures = {k: hit[k] for k in MEASURES if hit[k] not in (None, "")}
    return dict(
        row,
        address=hit["address"] or row["address"],
        gmaps_category=hit.get("gmaps_category") or row.get("gmaps_category", ""),
        **measures,
    )


def filter_rows(rows, catalog, maps, cap=12, districts=None, thresholds=None):
    allowed_districts = set(resolve_districts(districts))
    selected = []
    counts = Counter()
    for row in rows:
        spec = GROUPS.get(row["group"])
        key = (row["district"], row["group"])
        if (
            not spec
            or row["district"] not in allowed_districts
            or row["category"] != spec.category
            or row["source"] not in SOURCES
            or counts[key] >= cap
            or not all(slugify(row[k]) and len(row[k]) <= 200 for k in ("name", "name_vi"))
            or any(chain_name(row[k]) for k in ("name", "name_vi"))
            or PERMANENT_CLOSURE.search(row["evidence"])
            or not matches_gmaps_category(row["group"], row.get("gmaps_category", ""))
        ):
            continue
        if any(row[k] in (None, "") for k in MEASURES):
            if row["source"] == "gmaps_search" and (
                not eligible(row, allow_missing=True, thresholds=thresholds)
                or duplicate(row, catalog)
                or duplicate(row, selected)
            ):
                continue
            row = enrich(row, maps) if maps is not None else None
        if (
            row is None
            or not matches_gmaps_category(row["group"], row.get("gmaps_category", ""))
            or not eligible(row, thresholds=thresholds)
            or duplicate(row, catalog)
            or duplicate(row, selected)
        ):
            continue
        tags = dict.fromkeys((*spec.tags, *filter(None, row["tags"].split("|"))))
        selected.append(dict(row, tags="|".join(tags)))
        counts[key] += 1
    return selected


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="cmd", required=True)
    plan_cmd = commands.add_parser("plan")
    run = commands.add_parser("run")
    filt = commands.add_parser("filter")
    streets = commands.add_parser("streets", help="Tìm quán ăn quanh điểm neo dọc từng con đường")
    for command in (plan_cmd, run, filt, streets):
        command.add_argument(
            "--districts",
            nargs="+",
            metavar="DISTRICT",
            help="Giới hạn quận (mặc định cả 7 quận)",
        )
    for command in (run, filt, streets):
        command.add_argument("--cache-dir", type=Path, default=CACHE)
        command.add_argument("--profile-dir", type=Path)
        command.add_argument("--dry-run", action="store_true", help="Chỉ đọc cache Maps")
        command.add_argument("--output", type=Path)
        command.add_argument("--headed", action="store_true", help="Hiện cửa sổ Chromium")
    for command in (run, streets):
        command.add_argument("--limit-queries", type=int)
    streets.add_argument("--streets-file", type=Path, default=STREETS_FILE)
    streets.add_argument(
        "--all-food-terms",
        action="store_true",
        help="Thêm mọi từ khoá nhóm ăn uống vào STREET_TERMS (tốn truy vấn hơn nhiều)",
    )
    streets.add_argument(
        "--anchor-spacing",
        type=float,
        default=STREET_ANCHOR_SPACING,
        metavar="M",
        help="Bỏ điểm neo cách điểm giữ trước đó dưới M mét (0 = giữ hết; mặc định 900)",
    )
    streets.add_argument(
        "--max-queries",
        type=int,
        help="Dừng trước khi gọi Maps nếu tổng truy vấn vượt số này",
    )
    filt.add_argument("--input", type=Path, nargs="+", required=True)
    filt.add_argument("--catalog", type=Path, default=CATALOG)
    filt.add_argument("--cap", type=int, default=12, help="Trần mỗi nhóm trong một quận")
    filt.add_argument(
        "--min-reviews",
        type=int,
        help="Ngưỡng lượt đánh giá cho mọi nhóm ăn uống (mặc định: ngưỡng riêng của từng nhóm)",
    )
    filt.add_argument(
        "--min-reviews-by-district",
        default="",
        metavar='"Quận 5=100,Quận 10=100"',
        help="Ngưỡng nhóm ăn uống theo quận, ưu tiên hơn --min-reviews",
    )
    args = parser.parse_args(argv)
    try:
        districts = resolve_districts(args.districts)
    except ValueError as exc:
        parser.error(str(exc))
    if args.cmd == "plan":
        for group, district, query in query_plan(districts):
            print(group, district, query, sep="\t")
        return 0
    limits = ("limit_queries", "cap", "min_reviews", "max_queries", "anchor_spacing")
    if any((getattr(args, name, None) or 0) < 0 for name in limits):
        parser.error("Giới hạn phải không âm")
    thresholds = DEFAULT_THRESHOLDS
    if args.cmd == "filter":
        try:
            by_district = parse_district_reviews(args.min_reviews_by_district)
        except ValueError as exc:
            parser.error(str(exc))
        thresholds = ReviewThresholds(args.min_reviews, by_district)
    plan = None
    if args.cmd == "streets":
        try:
            loaded = load_streets(args.streets_file, districts)
        except (OSError, ValueError) as exc:
            parser.error(str(exc))
        selected = thin_anchors(loaded, args.anchor_spacing)
        before, after = (sum(len(p) for _, _, p in x) for x in (loaded, selected))
        print(f"Điểm neo: {before} → {after} (cách nhau ≥ {args.anchor_spacing:g} m)", flush=True)
        terms = street_terms(args.all_food_terms)
        total, lines = street_estimate(selected, terms)
        print("\n".join(lines), flush=True)
        if args.max_queries is not None and total > args.max_queries:
            print(f"Dừng: {total} truy vấn vượt --max-queries {args.max_queries}.", file=sys.stderr)
            return 1
        plan = islice(street_plan(selected, terms), args.limit_queries)
    try:
        with ExitStack() as stack:
            maps = MapsCache(args, stack)
            if args.cmd == "run":
                rows = list(search_rows(islice(query_plan(districts), args.limit_queries), maps))
                output = args.output or args.cache_dir / "candidates_gmaps.csv"
            elif args.cmd == "streets":
                rows = list(street_rows(plan, maps))
                output = args.output or args.cache_dir / "candidates_streets.csv"
            else:
                catalog = json.loads(args.catalog.read_text(encoding="utf-8"))
                rows = filter_rows(
                    read_candidates(args.input), catalog, maps, args.cap, districts, thresholds
                )
                output = args.output or args.cache_dir / "filtered.csv"
            write_candidates(output, rows)
            print(f"{len(rows)} ứng viên → {output}. Cache thiếu {maps.misses} trang.")
    except Blocked:
        print("Google Maps chặn truy cập. Đã dừng.", file=sys.stderr)
        return BLOCKED_EXIT_CODE
    return 0


if __name__ == "__main__":
    sys.exit(main())

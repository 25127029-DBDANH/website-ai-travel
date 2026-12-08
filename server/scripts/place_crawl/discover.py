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
from collections import Counter
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from difflib import SequenceMatcher
from itertools import islice
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import unquote, urlsplit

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
DISTRICTS = tuple(f"Quận {n}" for n in (1, 3, 5, 10, 11))
FIELDS = tuple(
    "name name_vi address district category lat lng group tags source source_url "
    "evidence rating review_count".split()
)
SOURCES = {"gmaps_search", "youtube", "overture"}
MEASURES = ("lat", "lng", "rating", "review_count")


@dataclass(frozen=True)
class Group:
    category: str
    terms: tuple[str, ...]
    tags: tuple[str, ...]
    reviews: int = 300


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
    ),
    "giai_tri": Group(
        "entertainment",
        ("rạp phim", "sân khấu kịch", "sân khấu ca nhạc", "phố đi bộ", "phố đêm"),
        ("giải trí", "giới trẻ"),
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
    ),
    "tttm": Group("shopping", ("trung tâm thương mại", "mall"), ("mua sắm",)),
    "cho_dem": Group("shopping", ("chợ đêm",), ("chợ", "buổi tối")),
    "nha_sach": Group("shopping", ("đường sách", "nhà sách lớn"), ("nhà sách", "mua sắm")),
    # Ẩm thực mở rộng (không thêm cà phê)
    "mon_hoa": Group(
        "food",
        ("quán ăn người hoa", "dim sum", "hủ tiếu mì"),
        ("người Hoa", "hủ tiếu", "đặc sản"),
        150,
    ),
    "mon_viet": Group(
        "food",
        ("phở", "cơm tấm", "bún bò", "bánh mì", "bún riêu"),
        ("bình dân", "đặc sản", "phở", "bánh mì"),
        150,
    ),
    "nha_hang_chau_a": Group(
        "food",
        ("nhà hàng nhật", "nhà hàng hàn quốc", "nhà hàng thái"),
        ("nổi tiếng", "ẩm thực châu Á"),
        150,
    ),
    "lau": Group("food", ("quán lẩu", "lẩu hải sản"), ("lẩu", "nhậu", "nổi tiếng"), 150),
    "nuong": Group("food", ("quán nướng", "bbq"), ("nướng", "nhậu"), 150),
    "quan_chay": Group(
        "food",
        ("quán chay", "nhà hàng chay"),
        ("chay", "bình dân", "địa phương"),
        100,
    ),
    # Tham quan
    "bao_tang_di_tich": Group(
        "culture",
        ("bảo tàng", "di tích lịch sử"),
        ("bảo tàng", "lịch sử", "di sản"),
        50,
    ),
    "chua_nha_tho": Group(
        "culture",
        ("chùa", "nhà thờ", "hội quán"),
        ("tôn giáo", "di sản", "người Hoa"),
        50,
    ),
    "cong_vien": Group("park", ("công viên",), ("công viên", "cây xanh"), 50),
    # Giải trí mở rộng
    "karaoke": Group("entertainment", ("karaoke",), ("giải trí", "buổi tối", "giới trẻ"), 100),
    "phong_tra": Group(
        "entertainment",
        ("phòng trà", "nhạc sống"),
        ("buổi tối", "nhạc sống", "giới trẻ"),
        80,
    ),
    "bar_pub": Group("entertainment", ("bar", "pub"), ("buổi tối", "giới trẻ", "nhậu"), 100),
    "game_center": Group(
        "entertainment",
        ("game center", "khu trò chơi điện tử"),
        ("vui chơi", "giới trẻ"),
        80,
    ),
    # Mua sắm mở rộng
    "cho": Group("shopping", ("chợ",), ("chợ", "mua sắm"), 150),
    "pho_chuyen_doanh": Group(
        "shopping",
        ("phố chuyên doanh", "phố mua sắm"),
        ("mua sắm", "địa phương"),
        80,
    ),
    "luu_niem": Group(
        "shopping",
        ("cửa hàng lưu niệm", "quà lưu niệm"),
        ("mua sắm", "lưu niệm"),
        50,
    ),
}
# Excel's _is_chain_cafe needs a pre-labelled café/chain column; search results have neither.
CHAIN = re.compile(
    r"\b(highlands?|katinat|phuc ?long|the coffee house|starbucks|trung nguyen|"
    r"cong (?:ca phe|caphe|coffee|cafe)|phe la|ong bau|guta|gong cha|tocotoco)\b"
)


def resolve_districts(districts=None):
    if not districts:
        return DISTRICTS
    selected = tuple(dict.fromkeys(districts))
    invalid = [d for d in selected if d not in DISTRICTS]
    if invalid:
        raise ValueError(f"Quận không hợp lệ: {', '.join(invalid)}")
    return selected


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
            if missing := set(FIELDS).difference(MEASURES, reader.fieldnames or ()):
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

    def page(self, url):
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
        body = strip_html(raw)
        with atomic_text(path) as f:
            f.write(f'<base href="{html.escape(final, quote=True)}">\n{body}')
        return final, body

    def results(self, url):
        final, body = self.page(url)
        if maps_url(final, "/maps/place/"):
            details = parse_place_page(body)
            cards = [dict(details, url=final)] if details["name"] else []
        else:
            cards = parse_discovery_cards(body)
        for card in cards:
            coords = place_pin(card["url"])
            yield dict(card, lat=coords[0] if coords else "", lng=coords[1] if coords else "")


def search_rows(plan, maps):
    items = list(plan)
    total = len(items)
    for idx, (group, district, query) in enumerate(items, 1):
        spec = GROUPS[group]
        hits = list(maps.results(build_search_url(query)))
        print(f"[{idx}/{total}] {group} | {district} | {query} → {len(hits)}", flush=True)
        for hit in hits:
            yield dict(
                name=hit["name"],
                name_vi=hit["name"],
                address=hit["address"],
                district=district,
                category=spec.category,
                group=group,
                tags="|".join(spec.tags),
                source="gmaps_search",
                source_url=hit["url"],
                evidence=" · ".join(filter(None, (query, hit["closed_status"]))),
                **{k: hit.get(k) for k in MEASURES},
            )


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


def eligible(row, *, allow_missing=False):
    rating, count = number(row["rating"]), number(row["review_count"])
    if not (allow_missing and row["rating"] in (None, "")):
        if rating is None or not 4 <= rating <= 5:
            return False
    if not (allow_missing and row["review_count"] in (None, "")):
        if count is None or not count.is_integer() or count < GROUPS[row["group"]].reviews:
            return False
    if allow_missing and any(row[key] in (None, "") for key in ("lat", "lng")):
        return True
    return in_district(row["lat"], row["lng"], row["district"])


def similarity(left, right):
    return SequenceMatcher(None, slugify(left), slugify(right), autojunk=False).ratio()


def duplicate(row, existing):
    names = {row["name"], row["name_vi"]}
    lat = number(row.get("latitude", row.get("lat")))
    lng = number(row.get("longitude", row.get("lng")))
    for old in existing:
        aliases = {old.get("name_vi"), old["name"]} - {None, ""}
        if any(similarity(a, b) >= 0.85 for a in names for b in aliases):
            return True
        if lat is not None and lng is not None:
            y = number(old.get("latitude", old.get("lat")))
            x = number(old.get("longitude", old.get("lng")))
            if y is not None and x is not None and haversine_m(lat, lng, y, x) < 80:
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
    return dict(row, address=hit["address"] or row["address"], **measures)


def filter_rows(rows, catalog, maps, cap=12, districts=None):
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
        ):
            continue
        if any(row[k] in (None, "") for k in MEASURES):
            if row["source"] == "gmaps_search" and (
                not eligible(row, allow_missing=True)
                or duplicate(row, catalog)
                or duplicate(row, selected)
            ):
                continue
            row = enrich(row, maps) if maps is not None else None
        if row is None or not eligible(row) or duplicate(row, catalog) or duplicate(row, selected):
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
    for command in (plan_cmd, run, filt):
        command.add_argument(
            "--districts",
            nargs="+",
            metavar="DISTRICT",
            help="Giới hạn quận (mặc định cả 5 quận)",
        )
    for command in (run, filt):
        command.add_argument("--cache-dir", type=Path, default=CACHE)
        command.add_argument("--profile-dir", type=Path)
        command.add_argument("--dry-run", action="store_true", help="Chỉ đọc cache Maps")
        command.add_argument("--output", type=Path)
        command.add_argument("--headed", action="store_true", help="Hiện cửa sổ Chromium")
    run.add_argument("--limit-queries", type=int)
    filt.add_argument("--input", type=Path, nargs="+", required=True)
    filt.add_argument("--catalog", type=Path, default=CATALOG)
    filt.add_argument("--cap", type=int, default=12, help="Trần mỗi nhóm trong một quận")
    args = parser.parse_args(argv)
    try:
        districts = resolve_districts(args.districts)
    except ValueError as exc:
        parser.error(str(exc))
    if args.cmd == "plan":
        for group, district, query in query_plan(districts):
            print(group, district, query, sep="\t")
        return 0
    if (getattr(args, "limit_queries", 0) or 0) < 0 or getattr(args, "cap", 0) < 0:
        parser.error("Giới hạn phải không âm")
    try:
        with ExitStack() as stack:
            maps = MapsCache(args, stack)
            if args.cmd == "run":
                rows = list(search_rows(islice(query_plan(districts), args.limit_queries), maps))
                output = args.output or args.cache_dir / "candidates_gmaps.csv"
            else:
                catalog = json.loads(args.catalog.read_text(encoding="utf-8"))
                rows = filter_rows(read_candidates(args.input), catalog, maps, args.cap, districts)
                output = args.output or args.cache_dir / "filtered.csv"
            write_candidates(output, rows)
            print(f"{len(rows)} ứng viên → {output}. Cache thiếu {maps.misses} trang.")
    except Blocked:
        print("Google Maps chặn truy cập. Đã dừng.", file=sys.stderr)
        return BLOCKED_EXIT_CODE
    return 0


if __name__ == "__main__":
    sys.exit(main())

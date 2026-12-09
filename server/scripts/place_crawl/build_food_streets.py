# /// script
# requires-python = ">=3.11"
# ///
"""Build food_streets.json: anchor points ~300 m apart along food streets, from OSM via Overpass.

Data © OpenStreetMap contributors, ODbL 1.0. Each proposed street is looked up inside its
district polygon; a name OSM does not have there is reported as missing, never guessed.
"""

import argparse
import hashlib
import json
import math
import sys
import time
import unicodedata
from datetime import UTC, datetime
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from crawl_gmaps import SERVER, slugify
from discover import BOUNDARIES, DISTRICTS, STREETS_FILE, atomic_text, in_district
from parse_gmaps import haversine_m

# overpass-api.de bans this machine; kumi/private.coffee had a broken database on 09/12.
ENDPOINT = "https://maps.mail.ru/osm/tools/overpass/api/interpreter"
USER_AGENT = "place-crawl/1.0"
LICENCE = "Data © OpenStreetMap contributors, ODbL 1.0. https://www.openstreetmap.org/copyright"
CACHE = SERVER / "scripts/.cache/overpass"
SPACING_M = 300.0
SAMPLE_M = 25.0
REQUEST_GAP_S = 1.5  # Overpass etiquette: at most one request per second.
ATTEMPTS = 5
HIGHWAYS = "trunk|primary|secondary|tertiary|unclassified|residential|living_street|pedestrian"

# GĐ's proposal (T-188, 09/12). Names the brief marked "(?)" are checked like the others.
PROPOSED = {
    "Quận 5": (
        "Hà Tôn Quyền",
        "Nguyễn Tri Phương",
        "Phùng Hưng",
        "Châu Văn Liêm",
        "Hải Thượng Lãn Ông",
        "Lương Nhữ Học",
        "Trần Hưng Đạo",
        "Nguyễn Trãi",
        "Học Lạc",
    ),
    "Quận 10": (
        "Hồ Thị Kỷ",
        "Sư Vạn Hạnh",
        "Thành Thái",
        "Bà Hạt",
        "Nguyễn Tri Phương",
        "Tô Hiến Thành",
        "Ngô Gia Tự",
        "Vĩnh Viễn",
    ),
    "Quận 1": (
        "Nguyễn Thượng Hiền",
        "Bùi Viện",
        "Đề Thám",
        "Nguyễn Trãi",
        "Lê Thánh Tôn",
        "Cô Giang",
        "Calmette",
    ),
    "Quận 3": (
        "Nguyễn Thượng Hiền",
        "Lý Chính Thắng",
        "Trần Quang Diệu",
        "Nguyễn Đình Chiểu",
        "Kỳ Đồng",
    ),
    "Quận 11": ("Lạc Long Quân", "Hà Tôn Quyền", "Lê Đại Hành", "Ông Ích Khiêm"),
    "Bình Thạnh": ("Phan Xích Long", "Bạch Đằng", "Nguyễn Gia Trí", "Vũ Tùng", "Chu Văn An"),
    "Thủ Đức": ("Thảo Điền", "Quốc Hương", "Xuân Thuỷ", "Võ Văn Ngân", "Đặng Văn Bi"),
}
# Older OSM names that refer to the same street.
ALIASES = {"Nguyễn Gia Trí": ("D2",)}
# Vietnamese has two accepted tone placements ("Thuỷ" / "Thủy"); OSM uses either.
_TONE_PAIRS = {
    old: new
    for olds, news in (("oà oá oả oã oạ", "òa óa ỏa õa ọa"), ("uỳ uý uỷ uỹ uỵ", "ùy úy ủy ũy ụy"))
    for old, new in zip(olds.split(), news.split(), strict=True)
}


def _nfc(text):
    return unicodedata.normalize("NFC", text)


def spellings(name):
    """The name in both tone placements, so the Overpass regex matches either."""
    old = new = _nfc(name)
    for o, n in _TONE_PAIRS.items():
        new = new.replace(o, n).replace(o.capitalize(), n.capitalize())
        old = old.replace(n, o).replace(n.capitalize(), o.capitalize())
    return tuple(dict.fromkeys((_nfc(name), new, old)))


def name_key(name):
    text = " ".join(_nfc(name).casefold().split())
    text = text.removeprefix("đường ")
    for old, new in _TONE_PAIRS.items():
        text = text.replace(old, new)
    return text


def boundary_bbox(district):
    path = BOUNDARIES / f"{slugify(district)}.json"
    raw = json.loads(path.read_text(encoding="utf-8"))
    entry = raw[0] if isinstance(raw, list) else raw
    coords = []

    def walk(node):
        if node and isinstance(node[0], (int, float)):
            coords.append(node)
        else:
            for child in node:
                walk(child)

    walk(entry["geojson"]["coordinates"])
    lngs, lats = [c[0] for c in coords], [c[1] for c in coords]
    return min(lats), min(lngs), max(lats), max(lngs)


def overpass_query(district, streets):
    names = [n for s in streets for name in (s, *ALIASES.get(s, ())) for n in spellings(name)]
    pattern = "|".join(names)  # Street names hold no regex metacharacters.
    s, w, n, e = boundary_bbox(district)
    return (
        "[out:json][timeout:90];\n"
        f'way["highway"~"^({HIGHWAYS})$"]["name"~"^(Đường )?({pattern})$",i]'
        f"({s:.5f},{w:.5f},{n:.5f},{e:.5f});\nout geom;"
    )


class Overpass:
    def __init__(self, endpoint, cache_dir, refresh=False):
        self.endpoint, self.cache_dir, self.refresh = endpoint, cache_dir, refresh
        self.last = 0.0

    def __call__(self, query):
        path = self.cache_dir / (hashlib.sha256(query.encode()).hexdigest() + ".json")
        if path.is_file() and not self.refresh:
            return json.loads(path.read_text(encoding="utf-8"))
        for attempt in range(ATTEMPTS):
            time.sleep(max(0.0, self.last + REQUEST_GAP_S - time.monotonic()))
            self.last = time.monotonic()
            body = urlencode({"data": query}).encode()
            request = Request(self.endpoint, body, {"User-Agent": USER_AGENT})
            try:
                with urlopen(request, timeout=120) as response:
                    data = json.load(response)  # An overloaded mirror answers 200 with HTML.
                if isinstance(data, dict) and isinstance(data.get("elements"), list):
                    break
                raise ValueError("Overpass không trả JSON có elements")
            except (OSError, ValueError) as exc:  # URLError and HTTPError are OSError.
                retryable = not isinstance(exc, HTTPError) or exc.code in (429, 502, 503, 504)
                if not retryable or attempt == ATTEMPTS - 1:
                    raise
                print(f"Overpass lỗi ({exc}), thử lại…", file=sys.stderr)
                time.sleep(10 * (attempt + 1))
        with atomic_text(path) as f:
            json.dump(data, f, ensure_ascii=False)
        return data


def densify(geometry, step=SAMPLE_M):
    points = [(float(p["lat"]), float(p["lon"])) for p in geometry]
    yield from points[:1]
    for (y1, x1), (y2, x2) in zip(points, points[1:], strict=False):
        parts = max(1, math.ceil(haversine_m(y1, x1, y2, x2) / step))
        for i in range(1, parts + 1):
            t = i / parts
            yield y1 + (y2 - y1) * t, x1 + (x2 - x1) * t


def thin(points, spacing=SPACING_M):
    """Greedy pick along the street's main axis: kept points are >= spacing apart and every
    sampled point lies within spacing of one of them."""
    if not points:
        return []
    my = sum(p[0] for p in points) / len(points)
    mx = sum(p[1] for p in points) / len(points)
    sxx = sum((p[1] - mx) ** 2 for p in points)
    syy = sum((p[0] - my) ** 2 for p in points)
    sxy = sum((p[1] - mx) * (p[0] - my) for p in points)
    angle = 0.5 * math.atan2(2 * sxy, sxx - syy)
    ordered = sorted(
        points, key=lambda p: (p[1] - mx) * math.cos(angle) + (p[0] - my) * math.sin(angle)
    )
    kept = []
    for lat, lng in ordered:
        if all(haversine_m(lat, lng, y, x) >= spacing for y, x in kept):
            kept.append((lat, lng))
    return kept


def build(fetch, districts=DISTRICTS, spacing=SPACING_M):
    streets, stats = [], {}
    for district in districts:
        proposed = PROPOSED.get(district, ())
        if not proposed:
            continue
        data = fetch(overpass_query(district, proposed))
        wanted = {
            name_key(n): street for street in proposed for n in (street, *ALIASES.get(street, ()))
        }
        samples = {street: [] for street in proposed}
        osm_names = {street: set() for street in proposed}
        for element in data.get("elements", ()):
            street = wanted.get(name_key(element.get("tags", {}).get("name", "")))
            if street is None or not element.get("geometry"):
                continue
            inside = [p for p in densify(element["geometry"]) if in_district(*p, district)]
            if inside:
                samples[street].extend(inside)
                osm_names[street].add(element["tags"]["name"])
        found, missing = [], []
        for street in proposed:
            anchors = thin(samples[street], spacing)
            if not anchors:
                missing.append(street)
                continue
            found.append(street)
            streets.append(
                dict(
                    district=district,
                    street=street,
                    osm_names=sorted(osm_names[street]),
                    points=[[round(y, 6), round(x, 6)] for y, x in anchors],
                )
            )
        stats[district] = dict(
            streets=len(found),
            points=sum(len(s["points"]) for s in streets if s["district"] == district),
            missing=missing,
        )
    return streets, stats


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--districts", nargs="+", default=list(DISTRICTS))
    parser.add_argument("--endpoint", default=ENDPOINT)
    parser.add_argument("--cache-dir", type=Path, default=CACHE)
    parser.add_argument("--refresh", action="store_true", help="Bỏ qua cache Overpass")
    parser.add_argument("--spacing", type=float, default=SPACING_M, help="Mét giữa 2 điểm neo")
    parser.add_argument("--output", type=Path, default=STREETS_FILE)
    args = parser.parse_args(argv)
    if invalid := [d for d in args.districts if d not in DISTRICTS]:
        parser.error(f"Quận không hợp lệ: {', '.join(invalid)}")
    if not args.spacing > 0:
        parser.error("--spacing phải dương")
    fetch = Overpass(args.endpoint, args.cache_dir, args.refresh)
    try:
        streets, stats = build(fetch, args.districts, args.spacing)
    except (HTTPError, URLError, TimeoutError, ValueError) as exc:
        print(f"Overpass lỗi: {exc}", file=sys.stderr)
        return 1
    document = dict(
        licence=LICENCE,
        source=f"OpenStreetMap qua Overpass API ({args.endpoint})",
        generated_at=datetime.now(UTC).replace(microsecond=0).isoformat(),
        spacing_m=args.spacing,
        stats=stats,
        streets=streets,
    )
    with atomic_text(args.output) as f:
        json.dump(document, f, ensure_ascii=False, indent=1)
        f.write("\n")
    for district, s in stats.items():
        missing = f" · không thấy: {', '.join(s['missing'])}" if s["missing"] else ""
        print(f"{district}: {s['streets']} đường · {s['points']} điểm neo{missing}")
    print(f"→ {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Append verified crawl results and rebuild the landing snapshot. Preview with --dry-run."""

import argparse
import csv
import json
import re
import sys
from collections import Counter
from contextlib import ExitStack
from datetime import datetime
from pathlib import Path
from statistics import median
from uuid import NAMESPACE_URL, uuid5

from crawl_gmaps import CACHE as CRAWL_CACHE
from crawl_gmaps import CSV_PATH, SERVER, slugify
from discover import (
    CACHE,
    CATALOG,
    GROUPS,
    atomic_text,
    chain_name,
    duplicate,
    eligible,
    maps_url,
    number,
    place_pin,
    read_candidates,
)
from parse_gmaps import _classify_photo_candidate, photo_canonical_key

SNAPSHOT = SERVER.parent / "client/src/lib/catalogSnapshot.json"
CLOCK = r"(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s*(?:[ap]m)?"
TIME_RANGE = re.compile(rf"(?<![\d:])({CLOCK})\s*(?:đến|to|[-–—])\s*({CLOCK})(?![:\d])", re.I)


def opening_hours(text):
    lines = list(dict.fromkeys(line.strip() for line in text.splitlines() if line.strip()))
    if not lines:
        return ["Chưa có thông tin giờ mở cửa trên Google Maps."], None, None

    def hhmm(raw):
        match = re.fullmatch(r"(\d{1,2})(?::(\d{2}))?\s*([ap]m)?", raw.strip(), re.I)
        hour = int(match[1])
        if match[3]:
            if not 1 <= hour <= 12:
                return None
            hour = hour % 12 + (12 if match[3].lower() == "pm" else 0)
        return f"{hour:02d}:{match[2] or '00'}"

    intervals = []
    for line in lines:
        for match in TIME_RANGE.finditer(line):
            left, right = (part.strip().lower() for part in match.groups())
            # Maps elides the first AM/PM when both endpoints use the same period.
            if right.endswith(("am", "pm")) and not left.endswith(("am", "pm")):
                left += right[-2:]
            start, end = hhmm(left), hhmm(right)
            if start and end:
                intervals.append((start, end))
        if re.search(r"\b(?:24\s*(?:giờ|hours)|24/7)\b", line, re.I):
            intervals.append(("00:00", "23:59"))
    # The catalog holds a representative daily interval plus the original weekly schedule.
    if not intervals:
        return [*lines, "Chưa xác định được khung giờ mở và đóng."], None, None
    start, end = Counter(intervals).most_common(1)[0][0]
    return lines, start, end


def price_fields(result, category, catalog):
    values = [
        v
        for k in ("price_min_vnd", "price_max_vnd")
        if (v := number(result.get(k))) is not None and 0 <= v <= 2_147_483_647
    ]
    tier = result.get("price_tier")
    text = result.get("price_text") or ""
    if values:
        cost = round(sum(values) / len(values))
    else:
        # The seed requires a budget. Use the reviewed catalog median, explicitly labelled.
        peers = [r for r in catalog if r["category"] == category]
        priced = [r for r in peers if r["price_tier"] == tier]
        if tier in ("re", "vua", "cao") and not priced:
            priced = [r for r in catalog if r["price_tier"] == tier]
        cost = round(median(r["entry_fee_vnd"] for r in (priced or peers or catalog)))
        text = " · ".join(filter(None, [text, f"Ước tính theo catalog: {cost:,} ₫"]))
    return dict(
        entry_fee_vnd=cost,
        price_tier="re" if cost <= 100000 else "vua" if cost <= 300000 else "cao",
        price_text=text or f"{cost:,} ₫",
    )


def _snapshot_value(place, key):
    if key == "id":  # the stable id seed_places() gives the row (hcmc_data._load_catalog)
        return str(uuid5(NAMESPACE_URL, f"hcmc-places/{place['name']}"))
    if key == "photo_url":  # bundled into the client: never a Google link, those expire
        urls = place.get("photo_urls") or []
        return next((u for u in urls if "googleusercontent.com" not in u), None)
    return place[key]


def snapshot_for(places, prior):
    def counts(key):
        return dict(Counter(p[key] for p in places))

    by_name = {p["name_vi"]: p for p in places}
    return dict(
        total=len(places),
        districts=counts("district"),
        categories=counts("category"),
        priceTiers=counts("price_tier"),
        openAfter22=sum(
            1
            for p in places
            if p["open_time"]
            and p["close_time"]
            and (p["close_time"] > "22:00" or p["close_time"] < p["open_time"])
        ),
        cheapFoodCount=sum(
            p["category"] in ("food", "cafe") and p["entry_fee_vnd"] <= 100000 for p in places
        ),
        sampleDayPlaces=[
            {k: _snapshot_value(by_name[s["name_vi"]], k) for k in s}
            for s in prior["sampleDayPlaces"]
        ],
    )


def verified_result(candidate, review, cache):
    # A location-only match or a move needs the reviewer's confirmation of venue identity.
    status = review.get("status")
    confirmed = review.get("human_checked") == "yes"
    if (
        status != "VERIFIED"
        and not (confirmed and status in ("MOVED", "VERIFIED_BY_LOCATION"))
        or review.get("human_checked") == "no"
        or review.get("photo_approved") == "no"
        or review.get("photo_found") == "no"
        or review.get("closed_status")
        or review.get("district") != candidate["district"]
    ):
        return None
    slug = slugify(candidate["name"])
    if not slug:
        return None
    marker = cache / slug / "result.json"
    if not marker.is_file():
        return None
    result = json.loads(marker.read_text(encoding="utf-8"))
    # Keep the CSV decision tied to the exact observation and to this candidate.
    if (
        any(result.get(k) != review.get(k) for k in ("name", "checked_at", "source_url", "status"))
        or result.get("category") != candidate["category"]
        or result.get("closed_status")
        or result.get("district") != candidate["district"]
        or not maps_url(result.get("source_url") or "", "/maps/place/")
        or not place_pin(result["source_url"])
        or chain_name(result.get("gmaps_name") or "")
    ):
        return None
    return result


def clean_name(name):
    name = name.partition(" | ")[0]
    name = re.sub(r"\s*\(\s*đặc sản\b.*$", "", name, flags=re.I)
    return name.strip().rstrip(". \t\n")


# Outdoor words the food/cafe catalog contract accepts (test_places_food_and_cafe_realistic_data).
FOOD_OUTDOOR = re.compile(r"\b(chợ đêm|vỉa hè|xe đẩy|lộ thiên|công viên|bờ kè|lề đường)\b")


def indoor_status(name, maps_label, group):
    label = f"{name} {maps_label}".casefold()
    if group in GROUPS and GROUPS[group].category in ("food", "cafe"):
        # T-177/T-199: eateries and cafes are roofed shops unless the name says otherwise.
        # "Phố", "Chợ", "Ốc", "Chè" in a shop name (Phở Gà Phố Cổ, Hủ tiếu mì Chợ Lớn) are not.
        return not FOOD_OUTDOOR.search(name.casefold()), False
    if group == "cho_dem" or re.search(
        r"\b(phố|street|walking|market|chợ|vỉa hè|ốc|bánh tráng|chè|đường sách|"
        r"xe đẩy|lộ thiên|công viên|bờ kè|lề đường)\b",
        label,
    ):
        return False, False
    if re.search(
        r"\b(rạp (?:chiếu )?phim|cinema|movie theater|tttm|trung tâm thương mại|"
        r"mall|shopping cent(?:er|re)|nhà sách|book ?store|sân khấu|theat(?:er|re)|"
        r"opera house)\b",
        label,
    ):
        return True, False
    return False, True


def catalog_entry(candidate, result, catalog, used_photos):
    candidate = candidate | {k: clean_name(candidate[k]) for k in ("name", "name_vi")}
    group = candidate["group"]
    spec = GROUPS.get(group)
    if (
        not spec
        or spec.category != candidate["category"]
        or not all(slugify(candidate[k]) and len(candidate[k]) <= 200 for k in ("name", "name_vi"))
    ):
        return None
    verified = dict(candidate, lat=result.get("new_lat"), lng=result.get("new_lng"))
    for k in ("rating", "review_count"):
        if result.get(k) not in (None, ""):
            verified[k] = result[k]
    if not eligible(verified) or any(chain_name(candidate[k]) for k in ("name", "name_vi")):
        return None
    urls = {}
    for url in result.get("photo_urls") or []:
        if isinstance(url, str) and _classify_photo_candidate(url)[0]:
            key = photo_canonical_key(url)
            if key not in used_photos:
                urls.setdefault(key, url)
    if len(urls) < 3:
        return None
    try:
        date = datetime.fromisoformat(result["checked_at"]).date().isoformat()
    except (ValueError, TypeError, KeyError):
        return None
    address = result.get("gmaps_address") or candidate["address"]
    if not address:
        return None
    hours, start, end = opening_hours(result.get("hours_text") or "")
    name = candidate["name_vi"]
    label = f"{name} {result.get('gmaps_category') or ''}".casefold()
    inferred = [term for term in spec.terms if re.search(rf"\b{re.escape(term)}\b", label)]
    tags = list(
        dict.fromkeys(
            t for t in (*spec.tags, *candidate["tags"].split("|"), *inferred) if t.strip()
        )
    )
    price = price_fields(result, spec.category, catalog)
    maps_label = (result.get("gmaps_category") or "").casefold()
    if (
        group == "an_vat"
        and price["entry_fee_vnd"] > 150000
        and not re.search(
            r"\b(ăn vặt|snack(?: bar)?|street food|dessert shop|chè|bánh tráng)\b", maps_label
        )
    ):
        tags = [tag for tag in tags if tag.strip().casefold() != "ăn vặt"]
        for tag, pattern in (
            ("nướng", r"bbq|barbecue|grill|nướng"),
            ("lẩu", r"hot ?pot|lẩu"),
            ("hải sản", r"seafood|hải sản"),
            ("nhậu", r"izakaya|pub|nhậu"),
            ("nhà hàng", r"restaurant|nhà hàng"),
        ):
            if re.search(pattern, maps_label) and tag not in tags:
                tags.append(tag)
    return dict(
        name=candidate["name"],
        name_vi=name,
        name_en=name,
        district=candidate["district"],
        category=spec.category,
        address=address,
        source_url=result["source_url"],
        latitude=float(verified["lat"]),
        longitude=float(verified["lng"]),
        average_rating=float(verified["rating"]),
        verified_at=date,
        photo_urls=list(urls.values())[:4],
        tags=tags,
        description="",
        opening_hours=hours,
        open_time=start,
        close_time=end,
        is_indoor=indoor_status(name, maps_label, group)[0],
        **price,
    )


def unique_name(new, places):
    """T-199: Place.id is uuid5(name), so another branch with the same name gets its district."""
    if any(p["name"] == new["name"] for p in places):
        new["name"] = f"{new['name']} ({new['district']})"
    return new


def label_new_rows(places, old_count):
    """T-171b: new rows get rule labels (no AI) so the catalog never holds unlabelled rows."""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        from classify_places import label_rows
    finally:
        sys.path.pop(0)
    # The whole list feeds brand detection; only rows after old_count are taken.
    labelled, records = label_rows(places, use_ai=False)
    for record in records[old_count:]:
        if "luật không chắc, chưa chạy AI" in record["notes"]:
            print(f"review\ttype_code\t{record['name']}\t{record['type_code']}")
    return places[:old_count] + labelled[old_count:]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=CACHE / "filtered.csv")
    parser.add_argument("--verification", type=Path, default=CSV_PATH)
    parser.add_argument("--cache-dir", type=Path, default=CRAWL_CACHE)
    parser.add_argument("--catalog", type=Path, default=CATALOG)
    parser.add_argument("--snapshot", type=Path, default=SNAPSHOT)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--snapshot-only", action="store_true")
    args = parser.parse_args(argv)
    catalog = json.loads(args.catalog.read_text(encoding="utf-8"))
    prior = json.loads(args.snapshot.read_text(encoding="utf-8"))
    if args.snapshot_only:
        snapshot = snapshot_for(catalog, prior)
        if snapshot != prior and not args.dry_run:
            with atomic_text(args.snapshot) as stream:
                json.dump(snapshot, stream, indent=2, ensure_ascii=False, allow_nan=False)
                stream.write("\n")
        print(f"Snapshot: {len(catalog)} địa điểm")
        return 0
    candidates = list(read_candidates([args.input]))
    with args.verification.open(encoding="utf-8-sig", newline="") as f:
        reviews = {r["name"]: r for r in csv.DictReader(f)}
    places = catalog.copy()
    used_photos = {photo_canonical_key(u) for p in catalog for u in p["photo_urls"]}
    groups = {clean_name(r["name"]): r["group"] for r in candidates}
    for row in candidates:
        result = verified_result(row, reviews.get(row["name"], {}), args.cache_dir)
        if result is None:
            continue
        new = catalog_entry(row, result, catalog, used_photos)
        if new and not duplicate(new, places):
            if (
                args.dry_run
                and indoor_status(new["name_vi"], result.get("gmaps_category") or "", row["group"])[
                    1
                ]
            ):
                print(f"review\tis_indoor\t{new['name_vi']}")
            places.append(unique_name(new, places))
            used_photos.update(map(photo_canonical_key, new["photo_urls"]))

    def stats(items):
        return Counter(
            (p["district"], p["category"], groups.get(p["name"], "chưa phân nhóm")) for p in items
        )

    before, after = stats(catalog), stats(places)
    print("Quận\tDanh mục\tNhóm\tTrước\tSau\tThêm")
    for key in sorted(after):
        print(*key, before[key], after[key], after[key] - before[key], sep="\t")
    print(f"Tổng: {len(catalog)} → {len(places)}")
    if args.dry_run:
        if len(places) > len(catalog):
            print(f"Nhãn: {len(places) - len(catalog)} điểm mới gán bằng luật khi ghi thật")
    else:
        places = label_new_rows(places, len(catalog))
    snapshot = snapshot_for(places, prior)
    if not args.dry_run:
        # Stage both serializations before replacing either file, catalog first.
        # A retry also repairs the snapshot if interrupted between the two renames.
        with ExitStack() as stack:
            for path, value, previous in (
                (args.snapshot, snapshot, prior),
                (args.catalog, places, catalog),
            ):
                if value != previous:
                    stream = stack.enter_context(atomic_text(path))
                    json.dump(value, stream, indent=2, ensure_ascii=False, allow_nan=False)
                    stream.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

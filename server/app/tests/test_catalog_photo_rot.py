"""T-254 tests: catalog photo licenses, local Commons files, Place.photos_list, and check_photos."""

from __future__ import annotations

import csv
import json
import re
from pathlib import Path

import httpx
import pytest

from app.db import hcmc_data
from app.db.models import Place

ROOT = Path(__file__).resolve().parents[3]
CLIENT_PUBLIC = ROOT / "client/public"
PLACES_IMAGES_DIR = CLIENT_PUBLIC / "images/places"
ALLOWED_NON_FOOD_CATEGORIES = {"culture", "park", "attraction", "shopping", "entertainment"}
APPROVED_LICENSE_RE = re.compile(
    r"^(?:CC0(?:\s+1\.0)?|Public domain|CC BY(?:-SA)?\s+(?:1\.0|2\.0|2\.5|3\.0|4\.0))$",
    re.IGNORECASE,
)


def _import_photo_scripts():
    import sys

    scripts_dir = str(ROOT / "server/scripts/photos")
    sys.path.insert(0, scripts_dir)
    try:
        import check_photos
        import fetch_commons
    finally:
        sys.path.pop(0)
    return check_photos, fetch_commons


def test_catalog_photos_have_licenses_and_local_files_exist() -> None:
    """Every photo in places_catalog.json has valid attribution/license and local files exist."""
    raw_catalog = json.loads(hcmc_data.CATALOG_PATH.read_text(encoding="utf-8"))
    assert len(raw_catalog) == 1212

    total_local_bytes = 0
    seen_local_files: set[Path] = set()
    commons_places = 0

    for row in raw_catalog:
        name = row["name_vi"]
        urls = row.get("photo_urls")
        assert isinstance(urls, list), f"{name}: photo_urls must be a list"

        licensed_list = row.get("photos") or []
        licensed_by_url = {entry["url"]: entry for entry in licensed_list}

        local_urls = [u for u in urls if u.startswith("/images/places/")]
        remote_urls = [u for u in urls if not u.startswith("/images/places/")]

        if local_urls:
            commons_places += 1
            assert row["category"] in ALLOWED_NON_FOOD_CATEGORIES, (
                f"{name}: food/cafe places must not be assigned Commons photos"
            )
            assert len(local_urls) <= 2, f"{name}: at most 2 self-hosted photos per place"
            # Self-hosted photos must come before surviving Google URLs.
            assert urls[: len(local_urls)] == local_urls, (
                f"{name}: self-hosted photos must be ordered before remote Google URLs"
            )

        for local_url in local_urls:
            file_path = CLIENT_PUBLIC / local_url.lstrip("/")
            assert file_path.is_file(), f"{name}: missing self-hosted photo {file_path}"
            size = file_path.stat().st_size
            assert 0 < size <= 120 * 1024, f"{file_path} exceeds 120 KB ({size} bytes)"
            if file_path not in seen_local_files:
                seen_local_files.add(file_path)
                total_local_bytes += size

            assert local_url in licensed_by_url, f"{name}: missing license metadata for {local_url}"
            meta = licensed_by_url[local_url]
            assert meta.get("source") == "Wikimedia Commons", f"{name}: unexpected source {meta}"
            assert isinstance(meta.get("author"), str) and meta["author"].strip(), (
                f"{name}: missing author for {local_url}"
            )
            lic = str(meta.get("license") or "").strip()
            assert APPROVED_LICENSE_RE.match(lic), f"{name}: unapproved license '{lic}'"
            assert "nc" not in lic.lower() and "nd" not in lic.lower()
            lic_url = str(meta.get("license_url") or "").strip()
            assert lic_url.startswith("https://"), f"{name}: invalid license_url '{lic_url}'"
            src_url = str(meta.get("source_url") or "").strip()
            assert src_url.startswith("https://commons.wikimedia.org/"), (
                f"{name}: invalid Commons source_url '{src_url}'"
            )

        for remote_url in remote_urls:
            assert remote_url.startswith("https://lh3.googleusercontent.com/"), (
                f"{name}: unexpected remote photo host '{remote_url}'"
            )
            assert str(row.get("source_url") or "").startswith("https://www.google.com/maps/"), (
                f"{name}: Google photo missing Google Maps source_url"
            )

    assert commons_places >= 20, (
        f"Expected self-hosted Commons photos in catalog, got {commons_places}"
    )
    assert total_local_bytes <= 15 * 1024 * 1024, (
        f"Total self-hosted place photos exceed 15 MB ({total_local_bytes} bytes)"
    )


def test_hcmc_data_and_place_model_preserve_license_and_handle_empty_photos(tmp_path: Path) -> None:
    sample_rows = [
        {
            "name": "Independence Palace",
            "name_vi": "Dinh Độc Lập",
            "name_en": "Reunification Palace",
            "district": "Quận 1",
            "category": "culture",
            "type_code": "heritage",
            "price_tier": "re",
            "price_text": "65.000 ₫",
            "source_url": "https://www.google.com/maps/place/Independence+Palace",
            "address": "135 Nam Kỳ Khởi Nghĩa, Quận 1",
            "latitude": 10.777,
            "longitude": 106.695,
            "is_indoor": True,
            "open_time": "07:30",
            "close_time": "17:00",
            "opening_hours": ["Monday, 7:30 AM to 5 PM"],
            "entry_fee_vnd": 65000,
            "average_rating": 4.7,
            "description": "Historic landmark",
            "tags": ["heritage"],
            "photo_urls": [
                "/images/places/dinh-doc-lap-1.jpg",
                "https://lh3.googleusercontent.com/p/surviving=w800-h600-k-no",
            ],
            "photos": [
                {
                    "url": "/images/places/dinh-doc-lap-1.jpg",
                    "source": "Wikimedia Commons",
                    "author": "Test Photographer",
                    "license": "CC BY-SA 4.0",
                    "license_url": "https://creativecommons.org/licenses/by-sa/4.0/",
                    "source_url": "https://commons.wikimedia.org/wiki/File:Test.jpg",
                }
            ],
        },
        {
            "name": "No Photo Cafe",
            "name_vi": "Quán Cà Phê Không Ảnh",
            "district": "Quận 3",
            "category": "cafe",
            "type_code": "cafe",
            "price_tier": "re",
            "price_text": "45.000 ₫",
            "source_url": "https://www.google.com/maps/place/No+Photo+Cafe",
            "address": "12 Tú Xương, Quận 3",
            "latitude": 10.778,
            "longitude": 106.684,
            "is_indoor": True,
            "open_time": "07:00",
            "close_time": "22:00",
            "opening_hours": [],
            "entry_fee_vnd": 45000,
            "average_rating": 4.4,
            "description": "Cafe",
            "tags": ["cafe"],
            "photo_urls": [],
        },
    ]
    cat_file = tmp_path / "catalog.json"
    cat_file.write_text(json.dumps(sample_rows, ensure_ascii=False), encoding="utf-8")

    loaded = hcmc_data._load_catalog(cat_file)
    palace_row, empty_row = loaded

    assert palace_row["photo_url"] == "/images/places/dinh-doc-lap-1.jpg"
    assert palace_row["photo_source_url"] == "https://commons.wikimedia.org/wiki/File:Test.jpg"
    palace = Place(**{k: v for k, v in palace_row.items() if k != "dishes"})
    photos = palace.photos_list()
    assert len(photos) == 2
    assert photos[0] == {
        "url": "/images/places/dinh-doc-lap-1.jpg",
        "source": "Wikimedia Commons",
        "source_url": "https://commons.wikimedia.org/wiki/File:Test.jpg",
        "author": "Test Photographer",
        "license": "CC BY-SA 4.0",
        "license_url": "https://creativecommons.org/licenses/by-sa/4.0/",
    }
    assert photos[1] == {
        "url": "https://lh3.googleusercontent.com/p/surviving=w800-h600-k-no",
        "source": "Google Maps",
        "source_url": "https://www.google.com/maps/place/Independence+Palace",
    }
    assert palace.to_dict()["photo"] == photos[0]

    assert empty_row["photo_url"] is None
    assert empty_row["photo_source_url"] is None
    empty_place = Place(**{k: v for k, v in empty_row.items() if k != "dishes"})
    assert empty_place.photos_list() == []
    assert empty_place.to_dict()["photo"] is None


@pytest.mark.asyncio
async def test_check_photos_detects_dead_links_and_enforces_threshold(tmp_path: Path) -> None:
    check_photos, fetch_commons = _import_photo_scripts()

    # License normalizer rejects NC/ND and accepts CC0, PD, CC BY, CC BY-SA.
    assert fetch_commons.normalize_license({"LicenseShortName": {"value": "CC BY-NC 4.0"}}) is None
    assert fetch_commons.normalize_license({"LicenseShortName": {"value": "CC BY-ND 3.0"}}) is None
    assert (
        fetch_commons.normalize_license({"LicenseShortName": {"value": "All rights reserved"}})
        is None
    )
    assert fetch_commons.normalize_license({"LicenseShortName": {"value": "CC0"}})[0] == "CC0 1.0"
    assert (
        fetch_commons.normalize_license({"LicenseShortName": {"value": "Public domain"}})[0]
        == "Public domain"
    )
    assert (
        fetch_commons.normalize_license({"LicenseShortName": {"value": "CC BY 4.0"}})[0]
        == "CC BY 4.0"
    )
    assert (
        fetch_commons.normalize_license({"LicenseShortName": {"value": "CC BY-SA 4.0"}})[0]
        == "CC BY-SA 4.0"
    )

    public_dir = tmp_path / "public"
    (public_dir / "images/places").mkdir(parents=True)
    (public_dir / "images/places/ok.jpg").write_bytes(b"\xff\xd8\xff\xd9")

    catalog = [
        {
            "name_vi": "Dinh Độc Lập",
            "district": "Quận 1",
            "category": "culture",
            "photo_urls": ["/images/places/ok.jpg", "https://img.example/good.jpg"],
        },
        {
            "name_vi": "Quán Hỏng Hết",
            "district": "Quận 3",
            "category": "food",
            "photo_urls": ["https://img.example/dead-403.jpg"],
        },
        {
            "name_vi": "Quán Hỏng 1 Phần",
            "district": "Quận 1",
            "category": "cafe",
            "photo_urls": ["https://img.example/head-405.jpg", "/images/places/missing.jpg"],
        },
        {
            "name_vi": "Quán Không Ảnh",
            "district": "Quận 5",
            "category": "food",
            "photo_urls": [],
        },
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/good.jpg":
            return httpx.Response(200)
        if request.url.path == "/dead-403.jpg":
            return httpx.Response(403)
        if request.url.path == "/head-405.jpg":
            if request.method == "HEAD":
                return httpx.Response(405)
            return httpx.Response(206)
        return httpx.Response(404)

    statuses = await check_photos.scan_catalog_urls(
        catalog,
        public_dir,
        concurrency=4,
        transport=httpx.MockTransport(handler),
    )
    assert statuses["/images/places/ok.jpg"] == 200
    assert statuses["/images/places/missing.jpg"] == 404
    assert statuses["https://img.example/good.jpg"] == 200
    assert statuses["https://img.example/dead-403.jpg"] == 403
    assert statuses["https://img.example/head-405.jpg"] == 200

    summary = check_photos.summarize_scan(catalog, statuses)
    assert summary["total_places"] == 4
    assert summary["broken_places"] == 2
    assert summary["broken_all"] == 1
    assert summary["broken_partial"] == 1
    assert summary["by_district"]["Quận 1"]["broken_places"] == 1
    assert summary["by_district"]["Quận 3"]["broken_places"] == 1
    assert summary["by_category"]["food"]["no_photo_places"] == 1
    assert summary["by_category"]["culture"]["commons_places"] == 1

    report = check_photos.format_report(summary, 0.4, max_broken_places=0)
    assert "Theo quận:" in report and "Theo loại:" in report

    csv_out = tmp_path / "scan.csv"
    check_photos.write_scan_csv(csv_out, catalog, statuses)
    rows = list(csv.DictReader(csv_out.open(encoding="utf-8")))
    assert len(rows) == 5

"""Exercise the real catalog and snapshot on temporary copies only."""

import json
import shutil
import sys
from pathlib import Path

import pytest

from app.db.taxonomy import catalog_row_errors
from app.services.interests import interest_score

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "server/scripts/place_crawl"))
import crawl_gmaps  # noqa: E402
import discover  # noqa: E402
import merge_new_places as merge  # noqa: E402

sys.path.pop(0)


@pytest.fixture
def batch(tmp_path):
    catalog = tmp_path / "catalog.json"
    snapshot = tmp_path / "snapshot.json"
    shutil.copy(merge.CATALOG, catalog)
    shutil.copy(merge.SNAPSHOT, snapshot)
    name = "Đấu trường Sao Băng thử nghiệm"
    source = "https://www.google.com/maps/place/Test/data=!3d10.7758!4d106.6980"
    row = dict(
        name=name,
        name_vi=name,
        group="khu_vui_choi",
        category="entertainment",
        district="Quận 1",
        address="12 Lê Lợi",
        tags="bowling",
        source="gmaps_search",
        source_url=source,
        evidence="bowling",
        lat=10.7758,
        lng=106.698,
        rating=4.7,
        review_count=410,
    )
    candidates = tmp_path / "candidates.csv"
    discover.write_candidates(candidates, [row, row])
    record = dict(
        name=name,
        name_vi=name,
        district=row["district"],
        category=row["category"],
        gmaps_name=name,
        gmaps_category="Bowling",
        gmaps_address=row["address"],
        status="VERIFIED",
        closed_status="",
        checked_at="2026-12-06T02:30:00+00:00",
        new_lat=row["lat"],
        new_lng=row["lng"],
        rating=4.7,
        review_count=410,
        source_url=source,
        photo_found="yes",
        hours_text="Thứ Hai, 08:00–22:30",
        price_text="50.000 ₫",
        price_tier="re",
        price_min_vnd=50000,
        price_max_vnd=50000,
        photo_urls=[f"https://lh3.googleusercontent.com/p/img{i}=w800" for i in range(3)],
    )
    verification = tmp_path / "verify.csv"
    crawl_gmaps.write_csv(verification, {name: record})
    folder = tmp_path / crawl_gmaps.slugify(name)
    folder.mkdir()
    marker = folder / "result.json"
    marker.write_text(json.dumps(record))
    args = [
        "--input",
        str(candidates),
        "--verification",
        str(verification),
        "--cache-dir",
        str(tmp_path),
        "--catalog",
        str(catalog),
        "--snapshot",
        str(snapshot),
    ]
    return args, catalog, snapshot, marker


def test_merge_dry_run_schema_snapshot_and_retry(batch, capsys):
    args, catalog, snapshot, marker = batch
    original = json.loads(catalog.read_text())
    prior = json.loads(snapshot.read_text())
    assert len(original) >= 443 and merge.snapshot_for(original, prior) == prior
    assert merge.main(args + ["--dry-run"]) == 0
    output = capsys.readouterr().out
    assert "khu_vui_choi" in output
    assert "review\tis_indoor\tĐấu trường Sao Băng thử nghiệm" in output
    # T-171b: a dry run previews the new row unlabelled; the real write labels it by rules.
    assert "Nhãn: 1 điểm mới gán bằng luật khi ghi thật" in output
    assert json.loads(catalog.read_text()) == original and json.loads(snapshot.read_text()) == prior
    assert merge.main(args) == 0
    merged = json.loads(catalog.read_text())
    new = merged[-1]
    assert merged[:-1] == original and len(set(p["name"] for p in merged)) == len(original) + 1
    assert new["is_indoor"] is False
    assert set(new) == set(original[0])
    assert new["type_code"] and not catalog_row_errors(new)
    assert interest_score(new, ["family_fun"]) == 1.5 and "bowling" in new["tags"]
    assert (new["open_time"], new["close_time"]) == ("08:00", "22:30")
    assert new["verified_at"] == "2026-12-06" and len(new["photo_urls"]) == 3
    after = json.loads(snapshot.read_text())
    assert after["total"] == len(original) + 1 and after["openAfter22"] == prior["openAfter22"] + 1
    assert after["sampleDayPlaces"] == prior["sampleDayPlaces"]
    assert after["categories"]["entertainment"] == prior["categories"]["entertainment"] + 1
    assert merge.main(args) == 0 and json.loads(catalog.read_text()) == merged


@pytest.mark.parametrize(
    "change",
    [
        {"status": "CLOSED"},
        {"new_lat": "NaN"},
        {"new_lat": 10.8},
        {"photo_urls": ["https://lh3.googleusercontent.com/p/one"] * 3},
        {"photo_urls": ["javascript:void(0)"] * 3},
        {"checked_at": "2026-12-01"},
        {"name": "stale marker"},
        {"rating": 3.9},
    ],
)
def test_invalid_crawl_result_skipped(batch, change):
    args, catalog, _, marker = batch
    original = catalog.read_bytes()
    marker.write_text(json.dumps(json.loads(marker.read_text()) | change))
    assert merge.main(args) == 0
    assert catalog.read_bytes() == original


def test_missing_hours_are_explicit(batch):
    args, catalog, _, marker = batch
    marker.write_text(json.dumps(json.loads(marker.read_text()) | {"hours_text": ""}))
    assert merge.main(args) == 0
    new = json.loads(catalog.read_text())[-1]
    assert new["open_time"] is None and new["close_time"] is None
    assert "chưa" in " ".join(new["opening_hours"]).casefold()


@pytest.mark.parametrize(
    ("name", "label", "expected"),
    [
        ("Đường sách Nguyễn Văn Bình", "Book store", False),
        ("Ốc vỉa hè", "Restaurant", False),
        ("Saigon Opera House", "Sân khấu", True),
        ("Fahasa", "Nhà sách", True),
    ],
)
def test_indoor_signals(name, label, expected):
    assert merge.indoor_status(name, label, "nha_sach") == (expected, False)


def test_new_eateries_are_indoor_unless_outdoor_signal():
    # T-177: 27 new eateries were saved as outdoor and broke the catalog contract.
    assert merge.indoor_status("Hủ Tiếu Vĩnh Viễn", "Restaurant", "mon_viet") == (True, False)
    assert merge.indoor_status("Ốc vỉa hè", "Restaurant", "mon_viet") == (False, False)
    # T-199: "Phố", "Chợ", "Ốc", "Chè", "Street" in a shop name do not make it outdoor.
    for name in ("Phở Gà Phố Cổ", "Hủ tiếu mì Chợ Lớn", "Ốc Ghe", "Ben Nghe Street Food"):
        assert merge.indoor_status(name, "Restaurant", "mon_viet") == (True, False), name
    assert merge.indoor_status("Chè Tâm Tâm", "Dessert shop", "an_vat") == (True, False)


def test_clean_name_preserves_branch():
    assert merge.clean_name("Ngọc Thạch Quán Q1 ( đặc sản chè Hà Nội )") == "Ngọc Thạch Quán Q1"
    assert merge.clean_name("Trạm Ốc | Ốc Ngon Quận 3") == "Trạm Ốc"
    assert merge.clean_name("Chè (Quận 1)... ( đặc sản Sài Gòn ) | Review") == "Chè (Quận 1)"


def test_same_name_branch_gets_district():
    """T-199: Place.id = uuid5(name), so two branches must not share a catalog name."""
    places = [dict(name="GoGi House", district="Quận 5")]
    new = merge.unique_name(dict(name="GoGi House", district="Quận 10"), places)
    assert new["name"] == "GoGi House (Quận 10)"
    assert merge.unique_name(dict(name="Khác", district="Quận 1"), places)["name"] == "Khác"


@pytest.mark.parametrize(
    ("label", "cost", "tag"),
    [
        ("Izakaya", 400000, "nhậu"),
        ("BBQ restaurant", 400000, "nướng"),
        ("Hot pot restaurant", 400000, "lẩu"),
        ("Restaurant", 150000, "ăn vặt"),
        ("Snack bar", 400000, "ăn vặt"),
    ],
)
def test_food_tags_use_price_and_maps(batch, label, cost, tag):
    args, _, _, marker = batch
    row = next(iter(discover.read_candidates([Path(args[1])])))
    row.update(group="an_vat", category="food", tags="ăn vặt", name_vi="Quán Sen | SEO")
    result = json.loads(marker.read_text()) | dict(
        gmaps_category=label, price_min_vnd=cost, price_max_vnd=cost
    )
    entry = merge.catalog_entry(row, result, [], set())
    assert entry["name_vi"] == "Quán Sen"
    assert tag in entry["tags"]
    assert ("ăn vặt" in entry["tags"]) == (tag == "ăn vặt")


def test_snapshot_only_without_csv(batch):
    args, catalog, snapshot, _ = batch
    original = catalog.read_bytes()
    prior = json.loads(snapshot.read_text())
    snapshot.write_text(json.dumps(prior | {"total": 0}))
    assert (
        merge.main(args + ["--snapshot-only", "--input", "/missing", "--verification", "/missing"])
        == 0
    )
    assert json.loads(snapshot.read_text()) == merge.snapshot_for(json.loads(original), prior)
    assert catalog.read_bytes() == original


def test_snapshot_photo_is_never_an_expiring_google_link():
    """The sample day is bundled into the client, so a dead link there cannot be refreshed."""
    google = "https://lh3.googleusercontent.com/p/x"
    own = "/images/places/x.webp"
    assert merge._snapshot_value({"photo_urls": [google, own]}, "photo_url") == own
    assert merge._snapshot_value({"photo_urls": [google]}, "photo_url") is None
    assert merge._snapshot_value({"photo_urls": []}, "photo_url") is None

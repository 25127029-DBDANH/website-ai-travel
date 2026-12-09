"""T-171: rule/AI place labelling, idempotent catalog writes and code-based cuisine matching."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from app.db.hcmc_data import CATALOG_PATH
from app.db.taxonomy import catalog_row_errors, validate_catalog_row
from app.schemas.ai import PlaceResponse
from app.services.meal_planning import is_dessert, matches_cuisine

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "server/scripts/place_crawl"))
import classify_places as cp  # noqa: E402

sys.path.pop(0)


def row(name, category, tags, open_time=None, close_time=None, **extra):
    return {
        "name": name,
        "name_vi": extra.pop("name_vi", name),
        "district": extra.pop("district", "Quận 5"),
        "category": category,
        "price_tier": "re",
        "open_time": open_time,
        "close_time": close_time,
        "tags": tags,
        "description": extra.pop("description", ""),
        **extra,
    }


def label(place, catalog=None):
    catalog = catalog or [place]
    result = cp.rule_label(place, cp.chain_brands(catalog), cp.brand_tags(catalog))
    return result, cp.finish(place, result)


# Real tag sets from places_catalog.json (names shortened where irrelevant).
RULE_CASES = [
    (
        row(
            "Highlands Coffee - 187 Phạm Ngũ Lão", "cafe", ["Cafe", "Highlands Coffee", "bình dân"]
        ),
        {"type_code": "cafe", "brand": "Highlands Coffee", "meal_roles": ["rest_stop"]},
    ),
    (
        row("Chada Thai", "food", ["Thai restaurant"], "10:00", "22:00"),
        {"type_code": "restaurant", "cuisine_code": "thai"},
    ),
    (
        row("Cơm Gà Hào Phong", "food", ["Family restaurant", "bình dân"], "09:00", "19:00"),
        {"type_code": "eatery", "cuisine_code": "vn", "dishes": ["com"]},
    ),
    (
        row("Chè Kỳ Đồng", "food", ["ăn vặt", "chè", "bình dân", "Dessert restaurant"]),
        {"type_code": "dessert", "dishes": ["che_kem"], "meal_roles": ["snack"]},
    ),
    (
        row("Beta Cinemas", "entertainment", ["giải trí", "rạp phim", "trong nhà", "giới trẻ"]),
        {"type_code": "cinema", "meal_roles": ["main_activity"], "cuisine_code": None},
    ),
    (
        row("Hào Huê Quán", "food", ["Asian restaurant", "Chợ Lớn", "ẩm thực người Hoa"]),
        {"type_code": "eatery", "cuisine_code": "chinese", "brand": None},
    ),
    (
        row("Phở Hạnh", "food", ["Pho restaurant", "bình dân"], "06:30", "21:00"),
        {"type_code": "eatery", "cuisine_code": "vn", "dishes": ["pho"]},
    ),
    (
        row(
            "Nhà Hàng Hải Sản Hào Phong",
            "food",
            ["Cantonese restaurant", "Chợ Lớn", "ẩm thực người Hoa"],
            "06:30",
            "22:00",
        ),
        {"type_code": "restaurant", "cuisine_code": "cantonese", "dishes": ["oc_hai_san"]},
    ),
    (
        row("Ốc Ti", "food", ["ốc", "hải sản", "nhậu", "buổi tối"], "15:00", "03:00"),
        {"type_code": "eatery", "cuisine_code": "seafood", "meal_roles": ["dinner", "snack"]},
    ),
    (
        row("Chùa Giác Ngộ", "culture", ["Buddhist temple", "tôn giáo"]),
        {"type_code": "religious", "meal_roles": ["main_activity"]},
    ),
    (
        row("Manwah", "food", ["Hot pot restaurant", "Chợ Lớn", "ẩm thực người Hoa"]),
        {"type_code": "restaurant", "cuisine_code": "chinese", "dishes": ["lau"]},
    ),
    (row("Saigon Centre", "shopping", ["Shopping mall"]), {"type_code": "mall"}),
    (row("Tri Van Bookstore", "shopping", ["Book store"]), {"type_code": "bookstore"}),
    (row("Chợ Xã Tây", "shopping", ["Market", "chợ"]), {"type_code": "market"}),
]


@pytest.mark.parametrize("place, expected", RULE_CASES, ids=lambda v: v.get("name", ""))
def test_rule_layer_labels_real_tag_samples(place, expected):
    result, values = label(place)
    assert result.confidence >= cp.CONFIDENT
    for key, value in expected.items():
        assert values[key] == value, key
    assert catalog_row_errors(values) == []


def test_rule_layer_hours_drive_meal_roles_and_best_times():
    _, morning_only = label(row("Hủ tiếu dê", "food", ["Bistro", "bình dân"], "06:00", "11:00"))
    assert morning_only["meal_roles"] == ["breakfast"]
    assert morning_only["best_times"] == ["morning"]
    _, late = label(row("Ốc Ti", "food", ["ốc", "nhậu"], "15:00", "03:00"))
    assert {"evening", "night"} <= set(late["best_times"])


def test_rule_layer_splits_theaters_and_flags_unsure_places():
    theater, values = label(row("Sân khấu Xóm Kịch", "culture", ["Performing arts theater"]))
    assert (theater.type_code, theater.notes) == ("theater", [])
    assert theater.confidence >= cp.CONFIDENT and values["meal_roles"] == ["main_activity"]
    drama, _ = label(row("Nhà hát Kịch IDECAF", "entertainment", ["sân khấu kịch"]))
    assert drama.type_code == "theater"
    # Music stages and phòng trà keep live_music (T-171b).
    for name, tags in (
        ("Sân khấu C30 Hòa Bình", ["sân khấu ca nhạc"]),
        ("Phòng trà Vừng ơi mở ra", ["giải trí"]),
        ("Acoustic Bar", ["Live music bar"]),
    ):
        assert label(row(name, "entertainment", tags))[0].type_code == "live_music", name
    unsure, _ = label(row("Cheer House Restaurant", "food", ["Fine dining restaurant"]))
    assert unsure.confidence < cp.CONFIDENT  # no cuisine evidence: goes to the AI layer


def test_chain_brand_needs_two_branches():
    catalog = [
        row("Gờ cafe - Bà Huyện Thanh Quan", "cafe", ["Cafe"]),
        row("Gờ cafe - Trần Bình Trọng", "cafe", ["Cafe"]),
        row("Gờ Cafe", "cafe", ["Cafe"]),
        row("Milano Coffee - Cà Phê Pha Máy", "cafe", ["Coffee shop"]),
    ]
    brands = [label(place, catalog)[0].brand for place in catalog]
    assert brands == ["Gờ cafe", "Gờ cafe", "Gờ cafe", None]


def test_catalog_rows_with_roles_build_place_responses():
    """Regression (T-171): PLACES keeps meal_roles/best_times as JSON strings for the DB."""
    from app.api.v1.endpoints.ai import _to_place_response
    from app.db.hcmc_data import PLACES

    labelled = [p for p in PLACES if p.get("meal_roles")]
    assert labelled
    for row in labelled:
        response = _to_place_response(row)
        assert isinstance(response.meal_roles, list) and isinstance(response.best_times, list)


class FakeProvider:
    """Answers every id in the prompt; records each call as paid tokens on the meter."""

    def __init__(self, meter, completion_tokens=500):
        self.meter = meter
        self.calls = 0
        self.completion_tokens = completion_tokens

    async def generate_json(self, prompt, system, schema, name):
        self.calls += 1
        self.meter.add(1000, self.completion_tokens)
        places = json.loads(prompt.split("\n", 1)[1])
        assert all(
            set(p) <= {"id", "name", "name_vi", "category", "tags", "hours", "district"}
            for p in places
        )
        return {
            "places": [
                {
                    "id": p["id"],
                    "type_code": "restaurant",
                    "cuisine_code": "vn",
                    "dishes": [],
                    "confidence": 0.9,
                }
                for p in places
            ]
        }

    async def aclose(self):
        self.closed_in_loop = cp.asyncio.get_running_loop() is not None


def unsure_catalog(n=3):
    return [row(f"Nhà Hàng Thử {i}", "food", ["Restaurant"]) for i in range(n)]


def test_ai_layer_labels_only_unsure_rows_and_records_source():
    catalog = [*unsure_catalog(2), row("Chùa Giác Ngộ", "culture", ["Buddhist temple"])]
    meter = cp.UsageMeter()
    provider = FakeProvider(meter)
    new, records = cp.label_rows(catalog, provider=provider, meter=meter)
    assert provider.calls == 1
    # Regression (T-171): the provider is closed inside the loop that used it.
    assert provider.closed_in_loop
    assert [r["source"] for r in records] == ["ai", "ai", "rule"]
    assert new[0]["cuisine_code"] == "vn"
    # Source and confidence stay in the work records, never in the catalog.
    assert all("source" not in r and "confidence" not in r for r in new)


def test_ai_layer_stops_when_budget_is_exceeded():
    meter = cp.UsageMeter()
    # 1M output tokens cost 0.50 USD, so the first batch already passes 0.30 USD.
    provider = FakeProvider(meter, completion_tokens=1_000_000)
    rows = [(i, r) for i, r in enumerate(unsure_catalog(60))]
    with pytest.raises(cp.BudgetExceeded):
        cp.asyncio.run(cp.ai_labels(rows, provider, meter, budget=0.30))
    assert provider.calls == 1

    spent = cp.UsageMeter()
    spent.add(0, 598_000)  # 0.299 USD: the next batch could pass the budget
    idle = FakeProvider(spent)
    with pytest.raises(cp.BudgetExceeded):
        cp.label_rows(unsure_catalog(), provider=idle, meter=spent, budget=0.30)
    assert idle.calls == 0


def test_script_is_idempotent(tmp_path):
    catalog_path, work = tmp_path / "catalog.json", tmp_path / "work/labels.json"
    catalog = [r for r, _ in RULE_CASES]
    catalog_path.write_text(
        json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    args = ["--catalog", str(catalog_path), "--work", str(work), "--no-ai"]
    assert cp.main(args) == 0
    first = catalog_path.read_bytes()
    labelled = json.loads(first)
    assert all(not cp.needs_label(r) for r in labelled)
    # Only keys were appended: old keys keep their order and values.
    for before, after in zip(catalog, labelled, strict=True):
        assert list(after)[: len(before)] == list(before)
        assert {k: after[k] for k in before} == before
    assert cp.main(args) == 0
    assert catalog_path.read_bytes() == first

    meter = cp.UsageMeter()
    provider = FakeProvider(meter)
    again, _ = cp.label_rows(labelled, provider=provider, meter=meter)
    assert again == labelled and provider.calls == 0


def test_stand_in_live_music_moves_to_theater_without_ai():
    # T-171b: rows labelled before the theater code existed are relabelled by rules only.
    theater = row("Hoa Binh Theater", "culture", ["Performing arts theater"])
    bar = row("Acoustic Bar", "entertainment", ["Live music bar"])
    old, _ = cp.label_rows([theater, bar], use_ai=False)
    old[0] |= {"type_code": "live_music", "best_times": ["night"], "duration_min": 90}
    meter = cp.UsageMeter()
    provider = FakeProvider(meter)
    new, records = cp.label_rows(old, provider=provider, meter=meter)
    assert provider.calls == 0
    assert [r["type_code"] for r in new] == ["theater", "live_music"]
    assert new[0]["duration_min"] == cp.DURATION_MIN["theater"]
    assert new[0]["best_times"] == cp.DEFAULT_TIMES["theater"]
    assert new[1] == old[1] and records[0]["source"] == "rule"
    again, _ = cp.label_rows(new, provider=provider, meter=meter)
    assert again == new and provider.calls == 0


def test_dry_run_writes_nothing(tmp_path):
    catalog_path, work = tmp_path / "catalog.json", tmp_path / "labels.json"
    catalog_path.write_text(json.dumps(unsure_catalog(), ensure_ascii=False), encoding="utf-8")
    before = catalog_path.read_bytes()
    assert cp.main(["--catalog", str(catalog_path), "--work", str(work), "--dry-run"]) == 0
    assert catalog_path.read_bytes() == before and not work.exists()


def test_labelled_catalog_passes_taxonomy_validation():
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    for place in catalog:
        validate_catalog_row(place)
        assert place["type_code"], place["name"]
        assert all(key in place for key in cp.LABEL_KEYS), place["name"]
    relabelled, _ = cp.label_rows(catalog, relabel=True, use_ai=False)
    for place in relabelled:
        validate_catalog_row(place)


def test_review_flags_mark_a_fixed_random_sample():
    records = [{"notes": []} for _ in range(50)]
    flags = cp.review_flags(records)
    assert sum("mẫu ngẫu nhiên 10%" in f for f in flags) == 5
    assert flags == cp.review_flags(records)


def place(name, tags=(), **codes):
    return PlaceResponse(
        place_id=name,
        place_name=name,
        category="food",
        tags=list(tags),
        description="",
        address="",
        district="Quận 5",
        latitude=10.75,
        longitude=106.66,
        estimated_cost=0,
        photo_url="",
        editorial_score=0,
        is_indoor=True,
        opening_hours=[],
        suggested_duration=60,
        **codes,
    )


def test_matches_cuisine_uses_codes_for_labelled_places():
    dimsum = place("Quán thử dimsum", type_code="eatery", cuisine_code="cantonese")
    assert matches_cuisine(dimsum, "chinese") and not matches_cuisine(dimsum, "vietnamese")
    south = place("Quán thử", type_code="eatery", cuisine_code="vn_south")
    assert matches_cuisine(south, "vietnamese")
    # A labelled place ignores misleading words in its name or tags.
    misleading = place(
        "Phở Pizza", ["Vietnamese restaurant"], type_code="eatery", cuisine_code="thai"
    )
    assert matches_cuisine(misleading, "asian") and not matches_cuisine(misleading, "vietnamese")
    # Unlabelled places keep the regex guess.
    assert matches_cuisine(place("Phở Hạnh", ["Pho restaurant"]), "vietnamese")


def test_matches_cuisine_reads_catalog_dishes_for_hotpot():
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    hotpot = next(p for p in catalog if "lau" in (p.get("dishes") or []) and not p["cuisine_code"])
    labelled = place(
        hotpot["name_vi"] or hotpot["name"],
        type_code=hotpot["type_code"],
        cuisine_code=hotpot["cuisine_code"],
    )
    assert matches_cuisine(labelled, "seafood_hotpot")


def test_is_dessert_uses_type_code_when_labelled():
    assert is_dessert(place("Quán thử", type_code="dessert"))
    assert not is_dessert(place("Chè Thử", ["Dessert shop"], type_code="eatery"))
    assert is_dessert(place("Chè Thử", ["Dessert shop"]))

"""Offline unit tests for server/scripts/place_crawl/youtube_candidates.py (T-133)."""

from __future__ import annotations

import csv
import json
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import pytest

from app.services.interests import interest_score

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts" / "place_crawl"
sys.path.insert(0, str(SCRIPTS))
import youtube_candidates as yt  # noqa: E402

sys.path.pop(0)

FIXTURES_DIR = Path(__file__).with_name("fixtures") / "youtube"
FIXED_NOW = datetime(2026, 12, 6, tzinfo=timezone.utc)


def load_fixture(name: str) -> dict:
    return json.loads((FIXTURES_DIR / name).read_text(encoding="utf-8"))


@pytest.fixture
def populated_cache(tmp_path: Path) -> Path:
    cache_dir = tmp_path / "cache"
    cache_dir.mkdir()
    for fixture_file in sorted(FIXTURES_DIR.glob("*.json")):
        shutil.copy2(fixture_file, cache_dir / fixture_file.name)
    return cache_dir


@pytest.mark.parametrize(
    ("address", "name", "context_district", "expected"),
    [
        ("242B Sư Vạn Hạnh, Quận 10", "Chè Mâm Khánh Vy", None, "Quận 10"),
        ("212B/C79 Nguyễn Trãi, Q.1", "Ốc Đào", None, "Quận 1"),
        ("3 Hòa Bình, Q11", "Công Viên Nước Đầm Sen", None, "Quận 11"),
        ("277 Võ Văn Tần, P.5", "Bột Chiên Đạt Thành", None, "Quận 3"),
        ("57 Hồ Thị Kỷ", "Bánh Bèo Huế", None, "Quận 10"),
        ("195 Hà Tôn Quyền", "Sủi Cảo Thiên Thiên", None, "Quận 11"),
        ("120 Đường 3 Tháng 2", "Quán Ăn Vặt", "Quận 10", "Quận 10"),
        ("120 Đường 3 Tháng 2", "Quán Ăn Vặt", None, None),
        ("534 Vĩnh Khánh, Quận 4", "Ốc Oanh", "Quận 1", None),
        ("53 Cao Thắng, Bình Thạnh", "Bánh Mì Chảo", "Quận 3", None),
        ("242 Phạm Văn Đồng, Thủ Đức", "Giga Mall", "Quận 11", None),
        ("99 Đường Lạ Không Tên", "Quán Bí Ẩn", "Quận 10", None),
    ],
)
def test_resolve_district_rules(address, name, context_district, expected):
    assert yt.resolve_district(address, name, context_district) == expected


def test_q10_and_q11_do_not_match_district_1():
    assert yt.extract_explicit_allowed_district("123 Sư Vạn Hạnh, Q.10") == "Quận 10"
    assert yt.extract_explicit_allowed_district("3 Hòa Bình, Q11") == "Quận 11"
    assert yt.extract_explicit_allowed_district("10 Nguyễn Văn Linh, Q.12") is None


def test_parse_vtt_strips_headers_tags_and_rolling_duplicates():
    doc = load_fixture("ytQ10AnVat1.json")
    plain = yt.parse_vtt_to_text(doc["subtitles_vtt"])
    assert "WEBVTT" not in plain
    assert "<c>" not in plain
    assert plain.count("Xin chào mọi người") == 1
    assert "57 Hồ Thị Kỷ" in plain


def test_extract_from_description_and_subtitles_filters_outside_5_districts():
    doc = load_fixture("ytQ10AnVat1.json")
    candidates = yt.extract_candidates_from_video(doc)
    by_name = {c.name: c for c in candidates}

    assert "Chè Mâm Khánh Vy" in by_name
    assert by_name["Chè Mâm Khánh Vy"].district == "Quận 10"

    assert "Bột Chiên Đạt Thành" in by_name
    assert by_name["Bột Chiên Đạt Thành"].district == "Quận 3"

    assert any("Bánh Bèo Huế" in c.name and c.district == "Quận 10" for c in candidates)

    # Ngoài 5 quận (Quận 4) và không chắc quận (Đường Lạ Không Tên) phải bị bỏ
    assert all("Ốc Oanh" not in c.name for c in candidates)
    assert all("Bí Ẩn" not in c.name for c in candidates)


def test_extract_video_2_and_3_handles_parentheses_pin_and_subtitles():
    doc2 = load_fixture("ytFoodTour2.json")
    cands2 = yt.extract_candidates_from_video(doc2)
    names2 = {c.name: c for c in cands2}

    assert "Ốc Đào" in names2
    assert names2["Ốc Đào"].district == "Quận 1"
    assert "ốc" in names2["Ốc Đào"].tags

    assert "Sủi Cảo Thiên Thiên" in names2
    assert names2["Sủi Cảo Thiên Thiên"].district == "Quận 11"
    assert "Chợ Lớn" in names2["Sủi Cảo Thiên Thiên"].tags

    # Bình Thạnh bị loại dù tên đường nằm trong bảng thô Quận 3
    assert all("Lạc Lối" not in c.name for c in cands2)

    doc3 = load_fixture("ytQ11VuiCh3.json")
    cands3 = yt.extract_candidates_from_video(doc3)
    names3 = {c.name: c for c in cands3}

    assert "Công Viên Nước Đầm Sen" in names3
    assert names3["Công Viên Nước Đầm Sen"].district == "Quận 11"
    assert names3["Công Viên Nước Đầm Sen"].category == "entertainment"

    assert "Vạn Hạnh Mall" in names3
    assert names3["Vạn Hạnh Mall"].district == "Quận 10"
    assert names3["Vạn Hạnh Mall"].category == "shopping"
    assert names3["Vạn Hạnh Mall"].group == "tttm"

    assert any("Thỏ Trắng" in c.name and c.district == "Quận 10" for c in cands3)
    assert all("Giga Mall" not in c.name for c in cands3)


def test_offline_pipeline_deduplicates_and_writes_contract_csv(
    populated_cache: Path, tmp_path: Path
):
    output_csv = tmp_path / "candidates_youtube.csv"
    videos, merged = yt.run_pipeline(
        tasks=[],
        cache_dir=populated_cache,
        output_csv=output_csv,
        offline=True,
        now=FIXED_NOW,
    )

    assert len(videos) == 3
    assert output_csv.exists()

    with output_csv.open(encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        assert tuple(reader.fieldnames or ()) == yt.CANDIDATE_CSV_COLUMNS
        rows = list(reader)

    assert len(rows) == len(merged)
    assert len(rows) >= 6

    # Chè Mâm Khánh Vy xuất hiện ở cả ytQ10AnVat1 và ytFoodTour2 -> gộp thành 1 dòng
    che_rows = [r for r in rows if "Khánh Vy" in r["name"]]
    assert len(che_rows) == 1
    che = che_rows[0]
    assert che["district"] == "Quận 10"
    assert che["evidence"].startswith("2 video: ")
    assert len(che["evidence"]) <= yt.MAX_EVIDENCE_CHARS
    # Video có lượt xem cao hơn (ytFoodTour2) được chọn làm source_url đại diện
    assert che["source_url"] == "https://www.youtube.com/watch?v=ytFoodTour2"
    assert "P.2" in che["address"]

    # Kiểm tra hợp đồng chung cho từng dòng CSV và khả năng khớp INTEREST_DEFINITIONS
    all_interest_keys = ("street_food", "seafood_nhau", "family_fun", "markets", "nightlife_street")
    for row in rows:
        assert row["district"] in yt.ALLOWED_DISTRICTS
        assert row["source"] == "youtube"
        assert row["source_url"].startswith("https://www.youtube.com/watch?v=")
        assert row["lat"] == ""
        assert row["lng"] == ""
        assert row["rating"] == ""
        assert row["review_count"] == ""
        assert len(row["evidence"]) <= yt.MAX_EVIDENCE_CHARS
        tags = [t for t in row["tags"].split("|") if t]
        assert tags
        score = interest_score({"category": row["category"], "tags": tags}, all_interest_keys)
        assert score > 0, f"Row {row['name']} does not match any interest in interests.py"


@pytest.mark.parametrize(
    ("metadata", "expected"),
    [
        ({"upload_date": "20260601", "view_count": 10_000}, True),
        ({"upload_date": "20260601", "view_count": 9_999}, False),
        ({"upload_date": "20240101", "view_count": 500_000}, False),
        ({"upload_date": "invalid", "view_count": 50_000}, False),
        ({"upload_date": "20250601", "view_count": None}, False),
    ],
)
def test_passes_video_filter(metadata, expected):
    assert yt.passes_video_filter(metadata, now=FIXED_NOW) is expected


@pytest.mark.parametrize(
    ("url", "fallback_id", "expected"),
    [
        (
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=12s",
            None,
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        ),
        (
            "https://youtu.be/dQw4w9WgXcQ",
            None,
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        ),
        (
            "https://m.youtube.com/shorts/dQw4w9WgXcQ",
            None,
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        ),
        ("https://evil.com/watch?v=dQw4w9WgXcQ", "dQw4w9WgXcQ", None),
        ("http://www.youtube.com/watch?v=dQw4w9WgXcQ", None, None),
        ("javascript:alert(1)", "dQw4w9WgXcQ", None),
        ("https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ", None, None),
        ("", "../etc/passwd", None),
    ],
)
def test_validate_youtube_url_security(url, fallback_id, expected):
    assert yt.validate_youtube_url(url, fallback_video_id=fallback_id) == expected


def test_security_rejects_traversal_and_sanitizes_csv_cells(tmp_path: Path):
    with pytest.raises(ValueError):
        yt.save_video_cache(tmp_path, {"id": "../evil"})

    assert yt.sanitize_csv_cell('=HYPERLINK("http://evil")', 50).startswith("HYPERLINK")
    assert yt.sanitize_csv_cell("+cmd|' /C calc'!A0", 50).startswith("cmd")

    huge_doc = {
        "id": "ytSafeVid99",
        "webpage_url": "https://evil.example/watch?v=ytSafeVid99",
        "title": "A" * 5000,
        "description": "Quán Ngon - 10 Sư Vạn Hạnh, Quận 10\n" + ("X" * 100_000),
        "view_count": 50_000,
        "upload_date": "20261101",
    }
    # URL không phải youtube.com phải bị chặn hoàn toàn
    assert yt.extract_candidates_from_video(huge_doc) == []


def test_block_detection_and_cli_exit_code(tmp_path: Path):
    assert yt.is_block_error("ERROR: HTTP Error 429: Too Many Requests")
    assert yt.is_block_error("Sign in to confirm you're not a bot")
    assert not yt.is_block_error("Video unavailable")

    with patch.object(
        yt,
        "run_pipeline",
        side_effect=yt.BlockedError("HTTP Error 429: Too Many Requests"),
    ):
        exit_code = yt.main(
            [
                "--query",
                "ăn vặt quận 10",
                "--cache-dir",
                str(tmp_path / "cache"),
                "--output",
                str(tmp_path / "out.csv"),
            ]
        )
    assert exit_code == yt.BLOCKED_EXIT_CODE


def test_build_query_matrix_covers_all_5_districts():
    matrix = yt.build_query_matrix()
    districts_seen = {t.district_hint for t in matrix}
    groups_seen = {t.group for t in matrix}
    assert districts_seen == set(yt.ALLOWED_DISTRICTS)
    assert groups_seen == set(yt.GROUP_SPECS.keys())

    with pytest.raises(ValueError):
        yt.build_query_matrix(districts=["Quận 7"])


def test_redos_regression_and_trailing_hours_cleanup():
    doc = {
        "id": "ytReDosTest",
        "webpage_url": "https://www.youtube.com/watch?v=ytReDosTest",
        "title": "Top 30 món ăn vặt Sài Gòn 2025",
        "description": (
            "1. CACAO ĐÁ BÀ TÁM (11H – 21H) 01:25:16\n"
            "ĐỊA CHỈ: 14 Trần Bình Trọng, Phường 1, Quận 5\n"
            + ("-" * 120)
            + "\n"
            + ("=" * 120)
            + "\n"
            "ÔI SAO MÀ THÊ THẢM ! | KHU VUI CHƠI ĐẦM SEN QUẬN 11 SÀI GÒN\n"
        ),
        "view_count": 20_000,
        "upload_date": "20261101",
        "group": "an_vat",
    }
    candidates = yt.extract_candidates_from_video(doc)
    assert len(candidates) == 1
    assert candidates[0].name == "CACAO ĐÁ BÀ TÁM"
    assert candidates[0].district == "Quận 5"

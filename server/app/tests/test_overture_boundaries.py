"""Unit tests cho hỗ trợ ranh giới polygon Nominatim trong `overture.py`."""

from __future__ import annotations

import importlib.util
import json
import math
import sys
from pathlib import Path
from types import ModuleType

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPTS_DIR = REPO_ROOT / "server" / "scripts" / "place_crawl"
BOUNDARIES_DIR = Path(__file__).with_name("fixtures") / "boundaries"


def _load_overture() -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "place_crawl_overture_boundaries",
        SCRIPTS_DIR / "overture.py",
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


overture = _load_overture()


def test_import_without_duckdb(monkeypatch: pytest.MonkeyPatch) -> None:
    """Không import duckdb ở top-level."""
    monkeypatch.setitem(sys.modules, "duckdb", None)
    reloaded = _load_overture()
    assert callable(reloaded.load_boundary_polygons)
    assert callable(reloaded.district_of)


def test_load_boundary_polygons_reads_seven_districts() -> None:
    polygons = overture.load_boundary_polygons(BOUNDARIES_DIR)
    assert set(polygons.keys()) == {
        "Quận 1",
        "Quận 3",
        "Quận 5",
        "Quận 10",
        "Quận 11",
        "Bình Thạnh",
        "Thủ Đức",
    }
    for district, geom in polygons.items():
        assert len(geom) >= 1, f"{district} phải có ít nhất 1 polygon"
        outer_ring = geom[0][0]
        assert len(outer_ring) >= 3
        # Đã đảo từ GeoJSON [lng, lat] sang (lat, lng) cho TP.HCM
        lat0, lng0 = outer_ring[0]
        assert 10.0 <= lat0 <= 11.5
        assert 106.0 <= lng0 <= 107.5


def test_load_boundary_polygons_missing_or_empty_dir(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        overture.load_boundary_polygons(tmp_path / "does-not-exist")

    empty_dir = tmp_path / "empty"
    empty_dir.mkdir()
    with pytest.raises(FileNotFoundError):
        overture.load_boundary_polygons(empty_dir)


@pytest.mark.parametrize(
    ("lat", "lng", "expected"),
    [
        # 6 điểm chuẩn + điểm ranh đã kiểm chứng trên 5 file JSON Nominatim
        (10.7725, 106.6980, "Quận 1"),  # Chợ Bến Thành
        (10.7887, 106.6908, "Quận 3"),  # Nhà thờ Tân Định
        (10.7534, 106.6612, "Quận 5"),  # Chùa Bà Thiên Hậu
        (10.7731, 106.6708, "Quận 10"),  # Việt Nam Quốc Tự (244 Đường 3/2)
        (10.7676, 106.6366, "Quận 11"),  # Đầm Sen
        (10.7950, 106.7219, "Bình Thạnh"),  # Landmark 81
        (10.8030, 106.6990, "Bình Thạnh"),  # Lăng Ông Bà Chiểu
        (10.8022, 106.7404, "Thủ Đức"),  # Vincom Mega Mall Thảo Điền
        (10.8665, 106.8030, "Thủ Đức"),  # Suối Tiên
        (10.7520, 106.6500, None),  # Chợ Lớn / Bình Tây cũ (Quận 6, ngoài 7 quận)
        (10.7700, 106.6775, "Quận 3"),  # Điểm ranh phía đông Lý Thái Tổ -> Quận 3
        # Giá trị không hữu hạn -> None
        (math.nan, 106.6980, None),
        (10.7725, math.nan, None),
        (math.inf, 106.6980, None),
        (10.7725, -math.inf, None),
    ],
)
def test_district_of_with_boundaries_dir(
    lat: float,
    lng: float,
    expected: str | None,
) -> None:
    assert overture.district_of(lat, lng, boundaries_dir=BOUNDARIES_DIR) == expected


def test_district_of_defaults_to_builtin_polygons() -> None:
    assert overture.district_of(10.7725, 106.6980) == "Quận 1"
    assert overture.district_of(10.7950, 106.7218) == "Bình Thạnh"
    assert overture.district_of(math.nan, 106.6980) is None


def test_district_of_polygon_with_hole_and_multipolygon(tmp_path: Path) -> None:
    # Polygon hình vuông [0..10] x [0..10] có lỗ [3..7] x [3..7] (GeoJSON: [lng, lat])
    poly_with_hole = [
        {
            "name": "Quan 1",
            "geojson": {
                "type": "Polygon",
                "coordinates": [
                    [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]],
                    [[3.0, 3.0], [7.0, 3.0], [7.0, 7.0], [3.0, 7.0], [3.0, 3.0]],
                ],
            },
        }
    ]
    # MultiPolygon gồm 2 đảo rời nhau: đảo A [20..30]x[20..30] (có lỗ [23..27]x[23..27])
    # và đảo B [40..50]x[20..30]
    multipolygon = [
        {
            "name": "Quan 10",
            "geojson": {
                "type": "MultiPolygon",
                "coordinates": [
                    [
                        [[20.0, 20.0], [30.0, 20.0], [30.0, 30.0], [20.0, 30.0], [20.0, 20.0]],
                        [[23.0, 23.0], [27.0, 23.0], [27.0, 27.0], [23.0, 27.0], [23.0, 23.0]],
                    ],
                    [
                        [[40.0, 20.0], [50.0, 20.0], [50.0, 30.0], [40.0, 30.0], [40.0, 20.0]],
                    ],
                ],
            },
        }
    ]
    (tmp_path / "q1.json").write_text(json.dumps(poly_with_hole), encoding="utf-8")
    (tmp_path / "q10.json").write_text(json.dumps(multipolygon), encoding="utf-8")

    loaded = overture.load_boundary_polygons(tmp_path)
    assert set(loaded.keys()) == {"Quận 1", "Quận 10"}

    # Polygon có lỗ (lat, lng)
    assert overture.district_of(1.5, 1.5, polygons=loaded) == "Quận 1"
    assert overture.district_of(5.0, 5.0, polygons=loaded) is None  # nằm trong lỗ
    assert overture.district_of(12.0, 5.0, polygons=loaded) is None  # ngoài vòng ngoài

    # MultiPolygon: đảo A (lng 20..30, lat 20..30) và đảo B (lng 40..50, lat 20..30)
    assert overture.district_of(21.0, 21.0, boundaries_dir=tmp_path) == "Quận 10"
    assert overture.district_of(25.0, 25.0, boundaries_dir=tmp_path) is None  # lỗ đảo A
    assert overture.district_of(25.0, 35.0, boundaries_dir=tmp_path) is None  # khoảng trống
    assert overture.district_of(25.0, 45.0, boundaries_dir=tmp_path) == "Quận 10"  # đảo B


def test_filter_candidates_with_boundaries_dir_ignores_address_district() -> None:
    raw_rows = [
        # Địa chỉ ghi "Quận 1" nhưng tọa độ nằm trong Quận 10 (Việt Nam Quốc Tự)
        {
            "id": "ov-q10-mislabelled-q1",
            "name": "Quán Ăn 3 Tháng 2",
            "basic_category": "restaurant",
            "confidence": 0.96,
            "lat": 10.7731,
            "lng": 106.6708,
            "address": "244 Đường 3/2, Quận 1",
            "operating_status": "open",
        },
        # Địa chỉ ghi "Quận 10" nhưng tọa độ nằm trong Quận 1 (Chợ Bến Thành) -> phải bị loại
        {
            "id": "ov-q1-mislabelled-q10",
            "name": "Quán Bến Thành",
            "basic_category": "restaurant",
            "confidence": 0.99,
            "lat": 10.7725,
            "lng": 106.6980,
            "address": "10 Lê Lợi, Quận 10",
            "operating_status": "open",
        },
        # Địa chỉ hậu 7/2025 không có tên quận, tọa độ ở Quận 10 -> được gán Quận 10
        {
            "id": "ov-q10-no-district-text",
            "name": "Bánh Mì Sư Vạn Hạnh",
            "basic_category": "bakery",
            "confidence": 0.93,
            "lat": 10.7731,
            "lng": 106.6708,
            "address": "100 Sư Vạn Hạnh, Phường 12, TP.HCM",
            "operating_status": "open",
        },
        # Ngoài 5 quận (Bình Tây / Q6) dù địa chỉ ghi "Quận 10" -> phải bị loại
        {
            "id": "ov-outside-five-districts",
            "name": "Quán Chợ Lớn",
            "basic_category": "restaurant",
            "confidence": 0.98,
            "lat": 10.7520,
            "lng": 106.6500,
            "address": "57 Tháp Mười, Quận 10",
            "operating_status": "open",
        },
    ]

    q10 = overture.filter_candidates(
        raw_rows,
        district="Quận 10",
        category="food",
        existing_places=[],
        limit=10,
        boundaries_dir=BOUNDARIES_DIR,
    )
    assert [c["overture_id"] for c in q10] == ["ov-q10-mislabelled-q1", "ov-q10-no-district-text"]
    assert all(c["district"] == "Quận 10" for c in q10)

    # Kiểm tra truyền trực tiếp polygons=...
    loaded = overture.load_boundary_polygons(BOUNDARIES_DIR)
    q1 = overture.filter_candidates(
        raw_rows,
        district="Quận 1",
        category="food",
        existing_places=[],
        limit=10,
        polygons=loaded,
    )
    assert [c["overture_id"] for c in q1] == ["ov-q1-mislabelled-q10"]
    assert q1[0]["district"] == "Quận 1"


def test_parse_args_accepts_boundaries_dir() -> None:
    default_args = overture.parse_args(
        ["candidates", "--district", "Quận 10", "--category", "food"]
    )
    assert default_args.boundaries_dir is None

    with_dir = overture.parse_args(
        [
            "candidates",
            "--district",
            "Quận 10",
            "--category",
            "food",
            "--boundaries-dir",
            str(BOUNDARIES_DIR),
        ]
    )
    assert with_dir.boundaries_dir == BOUNDARIES_DIR

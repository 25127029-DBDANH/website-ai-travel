"""Unit tests cho công cụ Overture (`overture.py`) và trang duyệt (`review_page.py`).

Toàn bộ test chạy offline trong `server/.venv`: không gọi mạng, không cần DuckDB thật.
"""

from __future__ import annotations

import csv
import importlib.util
import io
import json
import subprocess
import sys
from pathlib import Path
from types import ModuleType

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPTS_DIR = REPO_ROOT / "server" / "scripts" / "place_crawl"

VERIFICATION_HEADERS = [
    "name",
    "name_vi",
    "district",
    "status",
    "gmaps_name",
    "distance_m",
    "new_lat",
    "new_lng",
    "closed_status",
    "source_url",
    "photo_found",
    "ai_screen",
    "ai_note",
    "human_checked",
    "photo_approved",
    "note",
    "checked_at",
]


def _load_script_module(module_name: str, file_path: Path) -> ModuleType:
    spec = importlib.util.spec_from_file_location(module_name, file_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


overture = _load_script_module("place_crawl_overture", SCRIPTS_DIR / "overture.py")
review_page = _load_script_module("place_crawl_review_page", SCRIPTS_DIR / "review_page.py")


# ---------------------------------------------------------------------------
# Overture: import an toàn không có DuckDB, chuẩn hóa tên, gán quận, lọc ứng viên
# ---------------------------------------------------------------------------


def test_overture_can_import_without_duckdb(monkeypatch: pytest.MonkeyPatch) -> None:
    """Module overture.py không được import duckdb ở top-level."""
    monkeypatch.setitem(sys.modules, "duckdb", None)
    reloaded = _load_script_module("place_crawl_overture_no_duckdb", SCRIPTS_DIR / "overture.py")
    assert "food" in reloaded.CATEGORY_TO_OVERTURE
    assert reloaded.extract_district("200 Nguyễn Thị Minh Khai, Quận 3") == "Quận 3"


@pytest.mark.parametrize(
    ("address", "expected"),
    [
        ("200 Nguyễn Thị Minh Khai, Quận 3", "Quận 3"),
        ("Phường Thảo Điền, Thủ Đức", "Thủ Đức"),
        ("Quan 7", "Quận 7"),
        ("123 Nguyen Van Linh, Quan 7, TP Ho Chi Minh", "Quận 7"),
        ("720A Điện Biên Phủ, Phường 22, Bình Thạnh", "Bình Thạnh"),
        ("100 Phan Xich Long, Phu Nhuan", "Phú Nhuận"),
        ("Phường An Phú, TP. Thủ Đức, TP.HCM", "Thủ Đức"),
        ("100 Le Loi, District 1, Ho Chi Minh City", "Quận 1"),
        ("45 Lê Lợi, Q.1, TP.HCM", "Quận 1"),
        ("Đường Bình Thạnh, Quận 1", "Quận 1"),
        ("123 Đường Nguyễn Huệ, TP.HCM", None),
        ("Quận 15, TP.HCM", None),
        ("", None),
        (None, None),
    ],
)
def test_extract_district(address: str | None, expected: str | None) -> None:
    assert overture.extract_district(address) == expected


@pytest.mark.parametrize(
    ("lat", "lng", "expected"),
    [
        # 8 quận mục tiêu TP.HCM (các điểm biểu tượng đại diện)
        (10.7725, 106.6980, "Quận 1"),  # Chợ Bến Thành
        (10.7827, 106.6957, "Quận 3"),  # Hồ Con Rùa
        (10.7580, 106.7010, "Quận 4"),  # Đường Vĩnh Khánh / Bến Vân Đồn
        (10.7530, 106.6620, "Quận 5"),  # Chợ Lớn / Hải Thượng Lãn Ông
        (10.7295, 106.7185, "Quận 7"),  # Crescent Mall / Phú Mỹ Hưng
        (10.7950, 106.7218, "Bình Thạnh"),  # Landmark 81
        (10.7985, 106.6850, "Phú Nhuận"),  # Phan Xích Long
        (10.8065, 106.7330, "Thủ Đức"),  # Thảo Điền
        # Điểm ngoài TP.HCM -> None
        (21.0285, 105.8542, None),  # Hà Nội
        (16.0544, 108.2022, None),  # Đà Nẵng
        # Ngoài 8 quận mục tiêu trong TP.HCM -> None
        (10.8188, 106.6519, None),  # Sân bay Tân Sơn Nhất (Tân Bình)
    ],
)
def test_detect_district_from_coords(lat: float, lng: float, expected: str | None) -> None:
    assert overture.detect_district_from_coords(lat, lng) == expected


def test_filter_candidates_coords_fallback_and_address_precedence() -> None:
    raw_rows = [
        # Không có tên quận trong address, tọa độ nằm trong Quận 4 -> được chọn và nối ", Quận 4"
        {
            "id": "ov-q4-no-dist",
            "name": "Ốc Oanh Vĩnh Khánh",
            "basic_category": "restaurant",
            "confidence": 0.97,
            "lat": 10.7582,
            "lng": 106.7012,
            "address": "38 Nguyễn Khoái",
            "operating_status": "open",
        },
        # Address rỗng, tọa độ nằm trong Quận 4 -> được chọn và address đầu ra là "Quận 4"
        {
            "id": "ov-q4-empty-addr",
            "name": "Bún Đậu Bến Vân Đồn",
            "basic_category": "casual_eatery",
            "confidence": 0.95,
            "lat": 10.7610,
            "lng": 106.6995,
            "address": "",
            "operating_status": "open",
        },
        # Address ghi rõ Quận 1 nhưng tọa độ sát/trong Quận 3 -> giữ Quận 1, loại khi lọc Quận 3
        {
            "id": "ov-q1-addr-in-q3-coords",
            "name": "Phở Biên Giới",
            "basic_category": "restaurant",
            "confidence": 0.99,
            "lat": 10.7827,
            "lng": 106.6957,
            "address": "12 Lê Lợi, Quận 1",
            "operating_status": "open",
        },
        # Không có tên quận trong address, tọa độ nằm trong Quận 3 -> được chọn khi lọc Quận 3
        {
            "id": "ov-q3-no-dist",
            "name": "Bánh Mì Võ Văn Tần",
            "basic_category": "bakery",
            "confidence": 0.94,
            "lat": 10.7795,
            "lng": 106.6880,
            "address": "120 Võ Văn Tần",
            "operating_status": "open",
        },
    ]

    q4_candidates = overture.filter_candidates(
        raw_rows,
        district="Quận 4",
        category="food",
        existing_places=[],
        limit=10,
    )
    assert [c["overture_id"] for c in q4_candidates] == ["ov-q4-no-dist", "ov-q4-empty-addr"]
    assert q4_candidates[0]["address"] == "38 Nguyễn Khoái, Quận 4"
    assert q4_candidates[1]["address"] == "Quận 4"

    q3_candidates = overture.filter_candidates(
        raw_rows,
        district="Quận 3",
        category="food",
        existing_places=[],
        limit=10,
    )
    assert [c["overture_id"] for c in q3_candidates] == ["ov-q3-no-dist"]
    assert q3_candidates[0]["address"] == "120 Võ Văn Tần, Quận 3"


def test_normalize_name_and_slugify() -> None:
    assert overture.normalize_name("Phở Hòa Pasteur") == "pho hoa pasteur"
    assert overture.normalize_name("pho hoa  pasteur") == "pho hoa pasteur"
    assert overture.normalize_name("Phường Thảo Điền, Thủ Đức") == "phuong thao dien thu duc"
    assert overture.slugify("Nhà thờ Đức Bà Sài Gòn") == "nha-tho-duc-ba-sai-gon"


def test_filter_candidates_dedup_sort_and_csv_format() -> None:
    existing_places = [
        {"name": "Pho Hoa Pasteur", "name_vi": "Phở Hòa Pasteur"},
        {"name": "Banh Xeo 46A", "name_vi": "Bánh Xèo 46A"},
    ]
    raw_rows = [
        # Trùng tên tiếng Việt sau normalize_name -> phải bị loại
        {
            "id": "ov-dup-vi",
            "name": "Phở Hòa   Pasteur!",
            "basic_category": "restaurant",
            "confidence": 0.99,
            "lat": 10.7867,
            "lng": 106.6893,
            "address": "260C Pasteur, Quận 3",
            "operating_status": "open",
        },
        # Trùng tên không dấu -> phải bị loại
        {
            "id": "ov-dup-en",
            "name": "banh xeo 46a",
            "basic_category": "restaurant",
            "confidence": 0.98,
            "lat": 10.7891,
            "lng": 106.6881,
            "address": "46A Đinh Công Tráng, Quận 3",
            "operating_status": "open",
        },
        # Confidence < 0.9 -> bị loại
        {
            "id": "ov-low-conf",
            "name": "Quán Ăn Confidence Thấp",
            "basic_category": "restaurant",
            "confidence": 0.89,
            "lat": 10.7801,
            "lng": 106.6901,
            "address": "10 Võ Văn Tần, Quận 3",
            "operating_status": "open",
        },
        # Khác quận -> bị loại
        {
            "id": "ov-other-dist",
            "name": "Bún Bò Quận 1",
            "basic_category": "restaurant",
            "confidence": 0.97,
            "lat": 10.7751,
            "lng": 106.7001,
            "address": "12 Lê Lợi, Quận 1",
            "operating_status": "open",
        },
        # Khác category -> bị loại
        {
            "id": "ov-other-cat",
            "name": "Cà Phê Quận 3",
            "basic_category": "coffee_shop",
            "confidence": 0.97,
            "lat": 10.7811,
            "lng": 106.6911,
            "address": "15 Tú Xương, Quận 3",
            "operating_status": "open",
        },
        # Đóng cửa vĩnh viễn -> bị loại
        {
            "id": "ov-closed",
            "name": "Quán Đã Đóng",
            "basic_category": "restaurant",
            "confidence": 0.96,
            "lat": 10.7812,
            "lng": 106.6912,
            "address": "22 Tú Xương, Quận 3",
            "operating_status": "permanently_closed",
        },
        # Hợp lệ 1 (trùng tên với ov-ok-2 nhưng confidence thấp hơn -> chỉ giữ ov-ok-2)
        {
            "id": "ov-ok-dup-low",
            "name": "Cơm Tấm Ba Ghiền",
            "basic_category": "restaurant",
            "confidence": 0.91,
            "lat": 10.7830,
            "lng": 106.6850,
            "address": "84 Đặng Văn Ngữ, Quan 3",
            "operating_status": "open",
        },
        # Hợp lệ 2 (cao nhất)
        {
            "id": "ov-ok-1",
            "name": "Bún Chả Hà Nội Q3",
            "basic_category": "restaurant",
            "confidence": 0.965,
            "lat": 10.7823456,
            "lng": 106.6876543,
            "address": "50 Võ Văn Tần, Quận 3",
            "operating_status": "open",
        },
        # Hợp lệ 3 (cùng tên với ov-ok-dup-low nhưng confidence cao hơn -> giữ bản này)
        {
            "id": "ov-ok-2",
            "name": "Cơm Tấm Ba Ghiền",
            "basic_category": "bakery",
            "confidence": 0.94,
            "lat": 10.7831,
            "lng": 106.6851,
            "address": "84 Đặng Văn Ngữ, Quan 3",
            "operating_status": None,
        },
    ]

    candidates = overture.filter_candidates(
        raw_rows,
        district="Quan 3",
        category="food",
        existing_places=existing_places,
        limit=5,
    )

    assert [c["overture_id"] for c in candidates] == ["ov-ok-1", "ov-ok-2"]
    assert candidates[0]["name"] == "Bún Chả Hà Nội Q3"
    assert candidates[0]["name_vi"] == "Bún Chả Hà Nội Q3"
    assert candidates[0]["district"] == "Quận 3"
    assert candidates[0]["category"] == "food"
    assert candidates[0]["lat"] == "10.782346"
    assert candidates[0]["lng"] == "106.687654"

    buf = io.StringIO()
    overture.write_candidates_csv(candidates, buf)
    parsed = list(csv.DictReader(io.StringIO(buf.getvalue())))
    assert list(parsed[0].keys()) == list(overture.CANDIDATE_CSV_COLUMNS)
    assert len(parsed) == 2
    assert parsed[0]["name_vi"] == parsed[0]["name"]


def test_load_existing_places_reads_hcmc_data() -> None:
    places = overture.load_existing_places()
    assert len(places) >= 300
    assert all("name" in p and "district" in p for p in places[:5])


def test_download_overture_skips_existing_cache_without_force(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cached_parquet = tmp_path / "overture_hcmc.parquet"
    cached_parquet.write_bytes(b"PAR1")
    monkeypatch.setitem(sys.modules, "duckdb", None)
    result = overture.download_overture(output_path=cached_parquet, force=False)
    assert result == cached_parquet


# ---------------------------------------------------------------------------
# Review page: tạo HTML tĩnh, xử lý thiếu ảnh, chống XSS, merge CSV
# ---------------------------------------------------------------------------


def _write_csv(path: Path, headers: list[str], rows: list[dict[str, str]]) -> None:
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=headers)
        writer.writeheader()
        writer.writerows(rows)


def _sample_verification_rows() -> list[dict[str, str]]:
    return [
        {
            "name": "Cho Ben Thanh",
            "name_vi": "Chợ Bến Thành",
            "district": "Quận 1",
            "status": "VERIFIED",
            "gmaps_name": "Chợ Bến Thành",
            "distance_m": "18.5",
            "new_lat": "10.772517",
            "new_lng": "106.698021",
            "closed_status": "",
            "source_url": "https://www.google.com/maps/place/Cho+Ben+Thanh",
            "photo_found": "yes",
            "ai_screen": "OK",
            "ai_note": "Tên, địa chỉ và ảnh mặt tiền khớp.",
            "human_checked": "",
            "photo_approved": "",
            "note": "",
            "checked_at": "2026-11-26",
        },
        {
            "name": "Pho Hoa Pasteur",
            "name_vi": "Phở Hòa Pasteur",
            "district": "Quận 3",
            "status": "MOVED",
            "gmaps_name": "Phở Hòa Pasteur",
            "distance_m": "210",
            "new_lat": "10.786691",
            "new_lng": "106.689263",
            "closed_status": "",
            "source_url": "https://www.google.com/maps/place/Pho+Hoa+Pasteur",
            "photo_found": "no",
            "ai_screen": "NGHI_VAN",
            "ai_note": "Lệch toạ độ > 150m, thiếu ảnh photo.jpg.",
            "human_checked": "",
            "photo_approved": "",
            "note": "",
            "checked_at": "2026-11-26",
        },
        {
            "name": 'Quán <script>alert("xss")</script> & Test',
            "name_vi": 'Quán <script>alert("xss")</script>',
            "district": "Quận 7",
            "status": "NOT_FOUND",
            "gmaps_name": "<img src=x onerror=alert(1)>",
            "distance_m": "",
            "new_lat": "",
            "new_lng": "",
            "closed_status": "",
            "source_url": "javascript:alert(1)",
            "photo_found": "no",
            "ai_screen": "NGHI_VAN",
            "ai_note": "Không tìm thấy <b>địa điểm</b>",
            "human_checked": "",
            "photo_approved": "",
            "note": "",
            "checked_at": "2026-11-26",
        },
    ]


def test_review_page_generates_html_handles_missing_photos_and_escapes_xss(
    tmp_path: Path,
) -> None:
    csv_path = tmp_path / "places_verification.csv"
    cache_dir = tmp_path / ".cache" / "gmaps"
    output_html = tmp_path / ".cache" / "review.html"

    rows = _sample_verification_rows()
    _write_csv(csv_path, VERIFICATION_HEADERS, rows)

    # Thẻ 1: đủ cả shot.png, photo.jpg và result.json
    ben_thanh_dir = cache_dir / "cho-ben-thanh"
    ben_thanh_dir.mkdir(parents=True)
    (ben_thanh_dir / "shot.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    (ben_thanh_dir / "photo.jpg").write_bytes(b"\xff\xd8\xff\xe0")
    (ben_thanh_dir / "result.json").write_text(
        json.dumps(
            {
                "old_address": "Lê Lợi, Bến Thành, Quận 1",
                "gmaps_address": "Chợ Bến Thành, Quận 1, TP.HCM",
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    # Thẻ 2: chỉ có shot.png, thiếu photo.jpg (không được lỗi)
    pho_hoa_dir = cache_dir / "pho-hoa-pasteur"
    pho_hoa_dir.mkdir(parents=True)
    (pho_hoa_dir / "shot.png").write_bytes(b"\x89PNG\r\n\x1a\n")

    # Thẻ 3: không có thư mục cache nào + chứa chuỗi XSS trong tên & URL độc hại
    generated = review_page.generate_review_page(
        csv_path=csv_path,
        cache_dir=cache_dir,
        output_html=output_html,
        hcmc_data_path=None,
    )
    assert generated == output_html
    content = output_html.read_text(encoding="utf-8")

    # Đủ 3 thẻ <article class="place-card...">
    assert content.count('<article class="place-card') == 3

    # Đường dẫn tương đối tới ảnh cache của thẻ 1 và thẻ 2
    assert 'src="gmaps/cho-ben-thanh/shot.png"' in content
    assert 'src="gmaps/cho-ben-thanh/photo.jpg"' in content
    assert 'src="gmaps/pho-hoa-pasteur/shot.png"' in content

    # Thẻ thiếu ảnh hiển thị fallback an toàn
    assert "Không có ảnh địa điểm (photo.jpg)" in content
    assert "Không có ảnh chụp màn hình (shot.png)" in content

    # Chống XSS: không chèn thô thẻ script, img onerror, hay javascript: href
    assert '<script>alert("xss")</script>' not in content
    assert "<img src=x onerror=alert(1)>" not in content
    assert 'href="javascript:alert(1)"' not in content
    assert "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;" in content
    assert "&lt;img src=x onerror=alert(1)&gt;" in content

    # Có đủ bộ lọc, nút duyệt, xuất CSV và localStorage
    for expected_text in (
        "Chỉ NGHI_VAN",
        "Chỉ chưa duyệt",
        "Đúng chỗ",
        "Sai chỗ",
        "Ảnh đúng",
        "Ảnh sai",
        "Tải CSV kết quả",
        "localStorage",
        "review_decisions.csv",
        r'/[",\r\n]/',
    ):
        assert expected_text in content


def test_merge_decisions_updates_only_target_columns(tmp_path: Path) -> None:
    ver_csv = tmp_path / "places_verification.csv"
    dec_csv = tmp_path / "review_decisions.csv"
    original_rows = _sample_verification_rows()
    _write_csv(ver_csv, VERIFICATION_HEADERS, original_rows)

    _write_csv(
        dec_csv,
        ["name", "human_checked", "photo_approved", "note"],
        [
            {
                "name": "Cho Ben Thanh",
                "human_checked": "yes",
                "photo_approved": "yes",
                "note": "Ảnh chuẩn",
            },
            {
                "name": "Pho Hoa Pasteur",
                "human_checked": "yes",
                "photo_approved": "no",
                "note": "Ảnh bị mờ",
            },
        ],
    )

    exit_code = review_page.main(["merge", str(dec_csv), "--csv", str(ver_csv)])
    assert exit_code == 0

    with ver_csv.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        assert reader.fieldnames == VERIFICATION_HEADERS
        merged_rows = list(reader)

    assert len(merged_rows) == 3

    # Dòng 1 & 2 được cập nhật đúng 3 cột duyệt
    assert merged_rows[0]["human_checked"] == "yes"
    assert merged_rows[0]["photo_approved"] == "yes"
    assert merged_rows[0]["note"] == "Ảnh chuẩn"

    assert merged_rows[1]["human_checked"] == "yes"
    assert merged_rows[1]["photo_approved"] == "no"
    assert merged_rows[1]["note"] == "Ảnh bị mờ"

    # Dòng 3 không có trong decisions -> giữ nguyên hoàn toàn
    assert merged_rows[2] == original_rows[2]

    # Mọi cột khác của dòng 1 & 2 không bị đụng vào
    untouched_cols = [
        c for c in VERIFICATION_HEADERS if c not in ("human_checked", "photo_approved", "note")
    ]
    for idx in (0, 1):
        for col in untouched_cols:
            assert merged_rows[idx][col] == original_rows[idx][col]


def test_merge_decisions_unknown_name_raises_without_modifying_file(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    ver_csv = tmp_path / "places_verification.csv"
    dec_csv = tmp_path / "review_decisions.csv"
    _write_csv(ver_csv, VERIFICATION_HEADERS, _sample_verification_rows())
    before_bytes = ver_csv.read_bytes()

    _write_csv(
        dec_csv,
        ["name", "human_checked", "photo_approved", "note"],
        [
            {
                "name": "Cho Ben Thanh",
                "human_checked": "yes",
                "photo_approved": "yes",
                "note": "",
            },
            {
                "name": "Dia Diem Khong Ton Tai",
                "human_checked": "no",
                "photo_approved": "no",
                "note": "Sai tên",
            },
        ],
    )

    with pytest.raises(ValueError, match="Dia Diem Khong Ton Tai"):
        review_page.merge_decisions(dec_csv, ver_csv)

    # File đích không bị thay đổi nửa chừng
    assert ver_csv.read_bytes() == before_bytes

    # Qua CLI trả exit code khác 0 và in lỗi rõ ra stderr
    exit_code = review_page.main(["merge", str(dec_csv), "--csv", str(ver_csv)])
    captured = capsys.readouterr()
    assert exit_code == 1
    assert "Dia Diem Khong Ton Tai" in captured.err
    assert ver_csv.read_bytes() == before_bytes


def test_review_page_cli_default_build_without_subcommand(tmp_path: Path) -> None:
    ver_csv = tmp_path / "places_verification.csv"
    cache_dir = tmp_path / "cache" / "gmaps"
    out_html = tmp_path / "cache" / "review.html"
    _write_csv(ver_csv, VERIFICATION_HEADERS, _sample_verification_rows()[:1])

    rc = review_page.main(
        [
            "--csv",
            str(ver_csv),
            "--cache-dir",
            str(cache_dir),
            "--output",
            str(out_html),
            "--hcmc-data",
            str(tmp_path / "missing.py"),
        ]
    )
    assert rc == 0
    assert out_html.is_file()
    assert out_html.read_text(encoding="utf-8").count('<article class="place-card') == 1


@pytest.fixture
def screening(monkeypatch):
    monkeypatch.syspath_prepend(str(SCRIPTS_DIR))
    return _load_script_module("rescreen", SCRIPTS_DIR / "rescreen.py")


@pytest.mark.parametrize(
    ("changes", "expected"),
    [
        ({"status": "CLOSED", "ai_note": "logo"}, ("LOAI", "loại/thay thế")),
        ({"status": "NOT_FOUND"}, ("LOAI", "loại/thay thế")),
        ({"status": "TEMP_CLOSED", "ai_note": "menu"}, ("CAN_XEM", "TEMP_CLOSED")),
        ({"status": "VERIFIED_BY_LOCATION"}, ("CAN_XEM", "VERIFIED_BY_LOCATION")),
        ({"ai_note": "Ảnh NHẦM", "photo_found": "no"}, ("CAN_XEM", "ghi chú có vấn đề")),
        ({"status": "MOVED", "distance_m": "501", "gmaps_name": "XYZ"}, ("CAN_XEM", "lệch xa")),
        (
            {"status": "MOVED", "distance_m": "501", "name_vi": "KFC", "gmaps_name": "KFC"},
            ("CAN_XEM", "lệch xa"),
        ),
        ({"status": "MOVED", "distance_m": "500", "gmaps_name": "XYZ"}, ("OK_AUTO", "OK tự động")),
        ({"status": "MOVED", "distance_m": "501"}, ("OK_AUTO", "OK tự động")),
        ({"photo_found": "no"}, ("CAN_XEM", "thiếu ảnh")),
        ({}, ("OK_AUTO", "OK tự động")),
    ],
)
def test_rescreen_rule_priority(screening, changes, expected):
    row = _sample_verification_rows()[0] | {"ai_note": ""} | changes
    assert screening.classify(row) == expected


def test_rescreen_preserves_columns_and_renders_tiers(tmp_path, screening):
    path = tmp_path / "places.csv"
    rows = _sample_verification_rows()
    rows[0].update(human_checked="no", photo_approved="yes", note="Ghi chú, giữ nguyên")
    _write_csv(path, VERIFICATION_HEADERS, rows)
    for _ in range(2):
        screening.rescreen(path)
        with path.open(encoding="utf-8", newline="") as source:
            reader = csv.DictReader(source)
            assert reader.fieldnames == [*VERIFICATION_HEADERS, "ai_tier"]
            updated = list(reader)
        assert [row.pop("ai_tier") for row in updated] == ["OK_AUTO", "CAN_XEM", "LOAI"]
        assert updated == rows
    page = review_page.generate_review_page(path, tmp_path, tmp_path / "review.html", None)
    content = page.read_text()
    assert 'class="filter-btn active" data-filter="CAN_XEM"' in content
    assert content.count("<details><summary>") == 1
    assert "Chấp nhận tất cả OK_AUTO" in content
    for tier in ("OK_AUTO", "CAN_XEM", "LOAI"):
        assert f'data-ai-tier="{tier}"\n' in content
        assert f'tier-badge">{tier}</span>' in content


@pytest.fixture
def excel_tool(monkeypatch):
    """Load optional Excel packages from uv's offline cache for this interpreter."""
    if not all(importlib.util.find_spec(name) for name in ("openpyxl", "PIL")):
        package_dir = subprocess.check_output(
            [
                "uv",
                "run",
                "--offline",
                "--python",
                sys.executable,
                "--with",
                "openpyxl",
                "--with",
                "pillow",
                "python",
                "-c",
                "from pathlib import Path; import openpyxl; "
                "print(Path(openpyxl.__file__).parents[1])",
            ],
            text=True,
        ).strip()
        monkeypatch.syspath_prepend(package_dir)
    monkeypatch.syspath_prepend(str(SCRIPTS_DIR))
    return _load_script_module("export_review_excel", SCRIPTS_DIR / "export_review_excel.py")


def test_excel_labels_and_matching(excel_tool):
    tool = excel_tool
    assert [
        tool.status_label(s)
        for s in ("VERIFIED", "MOVED", "VERIFIED_BY_LOCATION", "TEMP_CLOSED", "CLOSED", "NOT_FOUND")
    ] == [
        "Khớp",
        "Có thật – toạ độ cũ lệch",
        "Khớp theo vị trí (tên khác)",
        "Tạm đóng cửa",
        "Đã đóng cửa",
        "Không tìm thấy trên Google Maps",
    ]
    assert [tool.decision(v, tool.PLACE_CHOICES) for v in ("Đúng", "Sai", "Chưa rõ", None)] == [
        "yes",
        "no",
        "",
        "",
    ]
    assert tool.decision("Không có ảnh", tool.PHOTO_CHOICES) == "no"
    pair = {"old_name": "Old", "new_name": "New"}
    assert tool.replacements_by_name([pair]) == {"Old": pair}
    with pytest.raises(ValueError):
        tool.replacements_by_name([pair, pair])


def test_excel_export_import_round_trip(tmp_path, excel_tool):
    from openpyxl import load_workbook
    from PIL import Image

    tool = excel_tool
    base = dict.fromkeys([*VERIFICATION_HEADERS, "review_count"], "")
    rows = [
        dict(base, name=name, name_vi=label, district="Quận 1", ai_tier=tier, status=status)
        for name, label, tier, status in [
            ("Cafe A", "Cà phê A", "CAN_XEM", "MOVED"),
            ("Park", "Công viên", "OK_AUTO", "VERIFIED"),
            ("Old", "Quán cũ", "LOAI", "CLOSED"),
            ("Candidate", "Ứng viên", "LOAI", "NOT_FOUND"),
        ]
    ]
    rows[0]["source_url"] = "https://www.google.com/maps/place/Cafe+A"
    cache = tmp_path / "cache"
    for name, filename in [("Cafe A", "shot.png"), ("New", "photo.webp")]:
        folder = cache / tool.slugify(name)
        folder.mkdir(parents=True)
        Image.new("RGB", (400, 200), "green").save(folder / filename)
    rep = dict(
        old_name="Old", new_name="New", district="Quận 1", source_url="https://maps.google.com"
    )
    book = tool.export_book(rows, rows[:3], [rep], cache, tmp_path)
    wb = load_workbook(book)
    pending, auto, removed = (wb[t] for t in tool.SHEETS.values())
    assert list(wb.active.values)[-1] == ("Tổng số nơi hoạt động", 3, 3)
    assert len(pending._images) == len(removed._images) == 1
    assert pending["B2"].value == "Không có ảnh"
    assert pending["K2"].hyperlink.target == rows[0]["source_url"]
    assert pending["L2"].value is pending["M2"].value is None
    assert auto["L2"].value == auto["M2"].value == "Đúng"
    assert removed["F2"].value == "New" and removed["I2"].value == "Đồng ý"
    assert removed["F3"].value == tool.NO_REPLACEMENT and removed["I3"].value is None
    for ws in (pending, auto, removed):
        assert ws.freeze_panes == "A2"
        assert ws.auto_filter.ref == ws.dimensions
    pending["L2"], pending["M2"], pending["N2"] = "Chưa rõ", "Không có ảnh", 'Xem lại, "ảnh cũ"'
    auto["L2"] = "Sai"
    removed["I2"] = "Không"
    wb.save(book)
    wb.close()
    review_csv, replacement_csv = tmp_path / "review.csv", tmp_path / "replace.csv"
    tool.import_book(book, review_csv, replacement_csv)
    assert tool.read_csv(review_csv) == [
        dict(name="Cafe A", human_checked="", photo_approved="no", note='Xem lại, "ảnh cũ"'),
        dict(name="Park", human_checked="no", photo_approved="yes", note=""),
    ]
    assert tool.read_csv(replacement_csv) == [dict(old_name="Old", new_name="New", decision="no")]
    verification = tmp_path / "verification.csv"
    _write_csv(verification, list(rows[0]), rows)
    review_page.merge_decisions(review_csv, verification)
    assert tool.read_csv(verification)[0]["photo_approved"] == "no"

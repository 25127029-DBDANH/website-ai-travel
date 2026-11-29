"""Unit tests cho chế độ xuất Excel theo quận và import thư mục trong export_review_excel.py."""

from __future__ import annotations

import csv
import importlib.util
import subprocess
import sys
from pathlib import Path
from types import ModuleType

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPTS_DIR = REPO_ROOT / "server" / "scripts" / "place_crawl"

SELECTED_HEADERS = [
    "name",
    "name_vi",
    "district",
    "category",
    "status",
    "gmaps_name",
    "review_count",
    "new_lat",
    "new_lng",
    "source_url",
    "ai_tier",
    "ai_note",
    "origin",
]


def _load_script_module(module_name: str, file_path: Path) -> ModuleType:
    spec = importlib.util.spec_from_file_location(module_name, file_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _write_csv(path: Path, fieldnames: list[str], rows: list[dict[str, str]]) -> None:
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


@pytest.fixture
def excel_tool(monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    """Nạp openpyxl & Pillow từ cache offline của uv để chạy trong server/.venv."""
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


def _make_row(**overrides: str) -> dict[str, str]:
    base = dict.fromkeys(SELECTED_HEADERS, "")
    base.update(
        status="VERIFIED",
        ai_tier="OK_AUTO",
        origin="catalog",
        new_lat="10.77",
        new_lng="106.70",
    )
    base.update(overrides)
    return base


def _sample_selected_rows() -> list[dict[str, str]]:
    return [
        # Quận 1: 3 dòng Ăn uống kiểm tra sắp xếp review_count giảm dần, rỗng cuối và formula
        _make_row(
            name="Pho Hoa Q1",
            name_vi="Phở Hoà Q1",
            district="Quận 1",
            category="food",
            status="VERIFIED",
            gmaps_name="Pho Hoa Pasteur",
            review_count="1200",
            source_url="https://maps.google.com/?cid=101",
            ai_tier="OK_AUTO",
            ai_note="Khớp tên và vị trí",
            origin="catalog",
        ),
        _make_row(
            name="Banh Mi Q1",
            name_vi="Bánh mì Q1",
            district="Quận 1",
            category="food",
            status="MOVED",
            gmaps_name="Banh Mi Huynh Hoa",
            review_count="3500",
            source_url="https://maps.google.com/?cid=102",
            ai_tier="CAN_XEM",
            ai_note="=HYPERLINK('http://evil.example','click')",
            origin="overture",
        ),
        _make_row(
            name="Com Tam Q1",
            name_vi="Cơm tấm Q1",
            district="Quận 1",
            category="food",
            status="CUSTOM_STATUS",
            gmaps_name="Com Tam Ba Ghien",
            review_count="",
            source_url="https://maps.google.com/?cid=103",
            ai_tier="CAN_XEM",
            ai_note="Thiếu số đánh giá",
            origin="overture",
        ),
        # Quận 1: Cà phê
        _make_row(
            name="Cafe Q1",
            name_vi="Cà phê Q1",
            district="Quận 1",
            category="cafe",
            review_count="420",
            source_url="https://maps.google.com/?cid=104",
            ai_tier="OK_AUTO",
        ),
        # Quận 3: Tham quan & văn hoá (cả attraction và culture)
        _make_row(
            name="Museum Q3",
            name_vi="Bảo tàng Q3",
            district="Quận 3",
            category="culture",
            review_count="800",
            source_url="https://maps.google.com/?cid=301",
            ai_tier="OK_AUTO",
        ),
        _make_row(
            name="Landmark Q3",
            name_vi="Địa danh Q3",
            district="Quận 3",
            category="attraction",
            review_count="800",
            source_url="https://maps.google.com/?cid=302",
            ai_tier="CAN_XEM",
        ),
        # Quận 5: Mua sắm & chợ
        _make_row(
            name="Cho Binh Tay Q5",
            name_vi="Chợ Lớn Q5",
            district="Quận 5",
            category="shopping",
            review_count="2100",
            source_url="https://maps.google.com/?cid=501",
            ai_tier="OK_AUTO",
        ),
        # Quận 10: Vui chơi & công viên (park)
        _make_row(
            name="Park Q10",
            name_vi="Công viên Lê Thị Riêng",
            district="Quận 10",
            category="park",
            review_count="950",
            source_url="https://maps.google.com/?cid=1001",
            ai_tier="OK_AUTO",
        ),
        # Quận 11: Vui chơi & công viên (entertainment)
        _make_row(
            name="Dam Sen Q11",
            name_vi="Đầm Sen",
            district="Quận 11",
            category="entertainment",
            review_count="5000",
            source_url="https://maps.google.com/?cid=1101",
            ai_tier="CAN_XEM",
        ),
    ]


def test_export_by_district_creates_books_images_styles_and_summary(
    tmp_path: Path, excel_tool: ModuleType
) -> None:
    from openpyxl import load_workbook
    from PIL import Image

    tool = excel_tool
    rows = _sample_selected_rows()
    cache = tmp_path / "cache"
    # Tạo ảnh thật trong cache: cả photo.jpg, photo.webp và shot.png
    for name, files in [
        ("Banh Mi Q1", ("photo.jpg", "shot.png")),
        ("Pho Hoa Q1", ("photo.webp",)),
        ("Museum Q3", ("photo.jpg",)),
        ("Dam Sen Q11", ("shot.png",)),  # Chỉ có shot.png -> không tính là Đủ ảnh
    ]:
        folder = cache / tool.slugify(name)
        folder.mkdir(parents=True)
        for filename in files:
            Image.new("RGB", (320, 180), "teal").save(folder / filename)

    out_dir = tmp_path / "excel_out"
    exported = tool.export_by_district(rows, cache, out_dir)
    assert len(exported) == 6

    expected_files = [
        "00-TONG-HOP.xlsx",
        "Q01.xlsx",
        "Q03.xlsx",
        "Q05.xlsx",
        "Q10.xlsx",
        "Q11.xlsx",
    ]
    for filename in expected_files:
        assert (out_dir / filename).is_file()

    expected_sheets = [
        "Ăn uống",
        "Cà phê",
        "Tham quan & văn hoá",
        "Mua sắm & chợ",
        "Vui chơi & công viên",
    ]
    for filename in expected_files[1:]:
        wb = load_workbook(out_dir / filename)
        assert wb.sheetnames == expected_sheets
        for ws in wb.worksheets:
            assert ws.freeze_panes == "A2"
            assert ws.auto_filter.ref == ws.dimensions
            assert ws.column_dimensions["O"].hidden is True
            assert len(ws.data_validations.dataValidation) == 2
        wb.close()

    # Kiểm tra chi tiết Q01.xlsx / sheet Ăn uống
    q01 = load_workbook(out_dir / "Q01.xlsx")
    food_ws = q01["Ăn uống"]
    assert [cell.value for cell in food_ws[1]] == tool.DISTRICT_HEADERS
    # Thứ tự sắp xếp: Banh Mi Q1 (3500) -> Pho Hoa Q1 (1200) -> Com Tam Q1 (rỗng)
    assert [food_ws[f"O{r}"].value for r in (2, 3, 4)] == [
        "Banh Mi Q1",
        "Pho Hoa Q1",
        "Com Tam Q1",
    ]
    assert [food_ws[f"I{r}"].value for r in (2, 3, 4)] == [3500, 1200, None]
    # Trạng thái: STATUS.get(status, status)
    assert food_ws["H2"].value == "Có thật – toạ độ cũ lệch"
    assert food_ws["H3"].value == "Khớp"
    assert food_ws["H4"].value == "CUSTOM_STATUS"
    # Chống formula injection
    assert food_ws["J2"].data_type == "s"
    assert food_ws["J2"].value == "=HYPERLINK('http://evil.example','click')"
    # Hyperlink Google Maps cột K
    assert food_ws["K2"].value == "Mở Google Maps"
    assert food_ws["K2"].hyperlink.target == "https://maps.google.com/?cid=102"
    # OK_AUTO (dòng 3) điền sẵn Đúng + xanh nhạt; CAN_XEM (dòng 2, 4) để trống + vàng nhạt
    assert food_ws["L2"].value is None and food_ws["M2"].value is None
    assert food_ws["L2"].fill.fgColor.rgb.endswith("FFF3C9")
    assert food_ws["L3"].value == "Đúng" and food_ws["M3"].value == "Đúng"
    assert food_ws["L3"].fill.fgColor.rgb.endswith("E0F2E4")
    # Ảnh nhúng: Banh Mi Q1 (2 ảnh), Pho Hoa Q1 (1 ảnh), Com Tam Q1 (0 ảnh) => 3 ảnh
    assert len(food_ws._images) == 3
    assert food_ws["B4"].value == "Không có ảnh"
    assert food_ws["C4"].value == "Không có ảnh"
    assert food_ws.row_dimensions[2].height == 85
    assert (out_dir / "thumbs").is_dir()
    q01.close()

    # Kiểm tra tie-break ở Q03.xlsx (review_count cùng = 800 -> "Bảo tàng Q3" trước "Địa danh Q3")
    q03 = load_workbook(out_dir / "Q03.xlsx")
    tour_ws = q03["Tham quan & văn hoá"]
    assert [tour_ws["D2"].value, tour_ws["D3"].value] == ["Bảo tàng Q3", "Địa danh Q3"]
    q03.close()

    # Kiểm tra 00-TONG-HOP.xlsx
    summary = load_workbook(out_dir / "00-TONG-HOP.xlsx")
    assert summary.sheetnames == ["Tổng hợp"]
    ws = summary["Tổng hợp"]
    all_rows = [list(r) for r in ws.iter_rows(values_only=True)]

    table_header = [
        "Quận",
        "Ăn uống (20)",
        "Cà phê (12)",
        "Tham quan & văn hoá (15)",
        "Mua sắm & chợ (8)",
        "Vui chơi & công viên (5)",
        "Tổng đạt",
        "Chỉ tiêu",
        "Đủ ảnh",
        "OK tự động",
        "Cần xem",
    ]
    header_idx = all_rows.index(table_header)
    q1_row = all_rows[header_idx + 1]
    assert q1_row == ["Quận 1", 3, 1, 0, 0, 0, 4, 60, 2, 2, 2]
    q3_row = all_rows[header_idx + 2]
    assert q3_row == ["Quận 3", 0, 0, 2, 0, 0, 2, 60, 1, 1, 1]
    q11_row = all_rows[header_idx + 5]
    assert q11_row == ["Quận 11", 0, 0, 0, 0, 1, 1, 60, 0, 0, 1]
    total_row = all_rows[header_idx + 6]
    assert total_row == ["Tổng cộng", 3, 1, 2, 1, 2, 9, 300, 3, 5, 4]

    deficit_header = ["Quận", "Nhóm", "Đạt", "Chỉ tiêu", "Thiếu"]
    def_idx = next(i for i, r in enumerate(all_rows) if r[:5] == deficit_header)
    deficit_rows = [r[:5] for r in all_rows[def_idx + 1 :] if any(r)]
    # Tất cả 25 cặp (5 quận × 5 nhóm) đều thiếu
    assert len(deficit_rows) == 25
    assert ["Quận 1", "Ăn uống", 3, 20, 17] in deficit_rows
    assert ["Quận 11", "Vui chơi & công viên", 1, 5, 4] in deficit_rows
    summary.close()


def test_export_summary_reports_no_deficits_when_all_targets_met(
    tmp_path: Path, excel_tool: ModuleType
) -> None:
    from openpyxl import load_workbook

    tool = excel_tool
    rows: list[dict[str, str]] = []
    idx = 0
    for district in tool.DISTRICT_FILES:
        for _title, cats, target in tool.CATEGORY_GROUPS:
            for i in range(target):
                idx += 1
                rows.append(
                    _make_row(
                        name=f"Place {idx}",
                        name_vi=f"Địa điểm {idx}",
                        district=district,
                        category=cats[i % len(cats)],
                        review_count=str(100 + i),
                    )
                )

    out_dir = tmp_path / "full_out"
    tool.export_by_district(rows, tmp_path / "empty_cache", out_dir)
    summary = load_workbook(out_dir / "00-TONG-HOP.xlsx")
    ws = summary["Tổng hợp"]
    all_rows = [list(r) for r in ws.iter_rows(values_only=True)]
    total_row = next(r for r in all_rows if r[0] == "Tổng cộng")
    assert total_row == ["Tổng cộng", 100, 60, 75, 40, 25, 300, 300, 0, 300, 0]
    assert any(r[0] == "Không có nhóm nào thiếu" for r in all_rows)
    summary.close()


def test_import_directory_and_cli_round_trip(tmp_path: Path, excel_tool: ModuleType) -> None:
    from openpyxl import load_workbook

    tool = excel_tool
    selected_csv = tmp_path / "selected.csv"
    rows = _sample_selected_rows()
    _write_csv(selected_csv, SELECTED_HEADERS, rows)

    out_dir = tmp_path / "district_excels"
    tool.main(
        [
            "export",
            "--selected",
            str(selected_csv),
            "--output-dir",
            str(out_dir),
            "--cache-dir",
            str(tmp_path / "cache"),
        ]
    )

    # Tạo file tạm Excel ~$Q01.xlsx chứa dữ liệu rác để kiểm tra bị bỏ qua
    (out_dir / "~$Q01.xlsx").write_text("temporary lock file", encoding="utf-8")

    # Chấm một vài dòng ở Q01.xlsx và Q03.xlsx
    q01 = load_workbook(out_dir / "Q01.xlsx")
    food_ws = q01["Ăn uống"]
    # Dòng 2: Banh Mi Q1 (CAN_XEM) -> Sai, Không có ảnh, có ghi chú chứa dấu phẩy
    food_ws["L2"] = "Sai"
    food_ws["M2"] = "Không có ảnh"
    food_ws["N2"] = 'Đổi vị trí, "cần kiểm tra"'
    # Dòng 4: Com Tam Q1 (CAN_XEM) -> Chưa rõ, Đúng
    food_ws["L4"] = "Chưa rõ"
    food_ws["M4"] = "Đúng"
    q01.save(out_dir / "Q01.xlsx")
    q01.close()

    q03 = load_workbook(out_dir / "Q03.xlsx")
    tour_ws = q03["Tham quan & văn hoá"]
    # Dòng 3: Landmark Q3 -> Đúng, Sai
    tour_ws["L3"] = "Đúng"
    tour_ws["M3"] = "Sai"
    tour_ws["N3"] = "Ảnh cũ"
    q03.save(out_dir / "Q03.xlsx")
    q03.close()

    # Chạy CLI import thư mục với đường dẫn mặc định (<dir>/review_decisions.csv)
    tool.main(["import", str(out_dir)])
    default_csv = out_dir / "review_decisions.csv"
    assert default_csv.is_file()

    imported = {r["name"]: r for r in tool.read_csv(default_csv)}
    assert len(imported) == len(rows)
    assert imported["Banh Mi Q1"] == {
        "name": "Banh Mi Q1",
        "human_checked": "no",
        "photo_approved": "no",
        "note": 'Đổi vị trí, "cần kiểm tra"',
    }
    assert imported["Pho Hoa Q1"] == {
        "name": "Pho Hoa Q1",
        "human_checked": "yes",
        "photo_approved": "yes",
        "note": "",
    }
    assert imported["Com Tam Q1"] == {
        "name": "Com Tam Q1",
        "human_checked": "",
        "photo_approved": "yes",
        "note": "",
    }
    assert imported["Landmark Q3"] == {
        "name": "Landmark Q3",
        "human_checked": "yes",
        "photo_approved": "no",
        "note": "Ảnh cũ",
    }
    assert imported["Dam Sen Q11"] == {
        "name": "Dam Sen Q11",
        "human_checked": "",
        "photo_approved": "",
        "note": "",
    }

    # Chạy CLI import 1 file quận đơn lẻ với --review-csv tùy chọn
    single_csv = tmp_path / "q01_only.csv"
    tool.main(["import", str(out_dir / "Q01.xlsx"), "--review-csv", str(single_csv)])
    q01_rows = tool.read_csv(single_csv)
    assert len(q01_rows) == 4
    assert {r["name"] for r in q01_rows} == {"Banh Mi Q1", "Pho Hoa Q1", "Com Tam Q1", "Cafe Q1"}


def test_import_directory_rejects_duplicate_names_and_invalid_choices(
    tmp_path: Path, excel_tool: ModuleType
) -> None:
    from openpyxl import load_workbook

    tool = excel_tool
    out_dir = tmp_path / "err_excels"
    tool.export_by_district(_sample_selected_rows(), tmp_path / "cache", out_dir)

    # 1. Giá trị dropdown không hợp lệ
    q05 = load_workbook(out_dir / "Q05.xlsx")
    q05["Mua sắm & chợ"]["L2"] = "Hên xui"
    q05.save(out_dir / "Q05.xlsx")
    q05.close()

    with pytest.raises(ValueError, match="Lựa chọn không hợp lệ"):
        tool.import_directory(out_dir, tmp_path / "bad_choice.csv")

    # Khôi phục giá trị hợp lệ
    q05 = load_workbook(out_dir / "Q05.xlsx")
    q05["Mua sắm & chợ"]["L2"] = "Đúng"
    q05.save(out_dir / "Q05.xlsx")
    q05.close()

    # 2. Trùng Tên gốc giữa Q01.xlsx và Q03.xlsx
    q03 = load_workbook(out_dir / "Q03.xlsx")
    q03["Tham quan & văn hoá"]["O2"] = "Pho Hoa Q1"
    q03.save(out_dir / "Q03.xlsx")
    q03.close()

    with pytest.raises(ValueError, match="Trùng tên gốc"):
        tool.import_directory(out_dir, tmp_path / "dup.csv")


T059_SELECTED_HEADERS = [
    *SELECTED_HEADERS,
    "chain",
    "price_text",
    "price_tier",
    "photos_ok",
    "is_hoa",
    "ok_photo_files",
]


def _make_t059_row(**overrides: str) -> dict[str, str]:
    base = dict.fromkeys(T059_SELECTED_HEADERS, "")
    base.update(
        status="VERIFIED",
        ai_tier="OK_AUTO",
        origin="catalog",
        new_lat="10.77",
        new_lng="106.70",
    )
    base.update(overrides)
    return base


def _sample_t059_rows() -> list[dict[str, str]]:
    return [
        # Quận 1: Ăn uống (4 ảnh photo_1..4, formula injection)
        _make_t059_row(
            name="Pho Hoa Q1 T59",
            name_vi="Phở Hoà Q1",
            district="Quận 1",
            category="food",
            gmaps_name="Pho Hoa Pasteur",
            review_count="1800",
            source_url="https://maps.google.com/?cid=5901",
            ai_tier="OK_AUTO",
            ai_note="Đạt chuẩn",
            price_text="50k-90k",
            price_tier="re",
            photos_ok="4",
        ),
        _make_t059_row(
            name="Banh Mi Q1 T59",
            name_vi="Bánh mì Q1",
            district="Quận 1",
            category="food",
            status="MOVED",
            gmaps_name="Banh Mi Huynh Hoa",
            review_count="2500",
            source_url="https://maps.google.com/?cid=5902",
            ai_tier="CAN_XEM",
            ai_note="=HYPERLINK('http://evil.example','click')",
            price_text="=100k",
            price_tier="vua",
            photos_ok="",
            ok_photo_files="photo_2.webp;photo_5.webp;photo_4.jpg",
        ),
        # Quận 1: Cà phê thường (fallback photo.webp) + 2 chi nhánh chuỗi
        _make_t059_row(
            name="Cafe Thuong Q1",
            name_vi="Cà phê Thường Q1",
            district="Quận 1",
            category="cafe",
            review_count="600",
            source_url="https://maps.google.com/?cid=5903",
            ai_tier="OK_AUTO",
            price_text="45k-75k",
            price_tier="re",
            photos_ok="1",
        ),
        _make_t059_row(
            name="Highlands Le Loi Q1",
            name_vi="Highlands Coffee Lê Lợi",
            district="Quận 1",
            category="cafe",
            chain="Highlands Coffee",
            review_count="1200",
            source_url="https://maps.google.com/?cid=5904",
            ai_tier="OK_AUTO",
            price_text="40k-80k",
            price_tier="re",
            photos_ok="3",
        ),
        _make_t059_row(
            name="Phuc Long Dong Khoi Q1",
            name_vi="Phúc Long Đồng Khởi",
            district="Quận 1",
            category="cafe",
            chain="Phúc Long",
            review_count="900",
            source_url="https://maps.google.com/?cid=5905",
            ai_tier="CAN_XEM",
            price_text="50k-90k",
            price_tier="re",
            photos_ok="2",
        ),
        # Quận 3: 1 chuỗi Starbucks + 1 tham quan
        _make_t059_row(
            name="Starbucks Han Thuyen Q3",
            name_vi="Starbucks Q3",
            district="Quận 3",
            category="cafe",
            chain="Starbucks",
            review_count="1500",
            source_url="https://maps.google.com/?cid=5906",
            ai_tier="OK_AUTO",
            price_text="80k-150k",
            price_tier="vua",
            photos_ok="4",
        ),
        _make_t059_row(
            name="Bao Tang Q3 T59",
            name_vi="Bảo tàng Q3",
            district="Quận 3",
            category="culture",
            review_count="800",
            source_url="https://maps.google.com/?cid=5907",
            ai_tier="OK_AUTO",
            photos_ok="3",
        ),
        # Quận 5: 4 quán người Hoa ở 4 mức giá (re, vua, cao, trống) + 1 chuỗi Highlands
        _make_t059_row(
            name="Hu Tieu Hoa Q5",
            name_vi="Hủ tiếu Sa tế Q5",
            district="Quận 5",
            category="food",
            review_count="1100",
            source_url="https://maps.google.com/?cid=5908",
            ai_tier="OK_AUTO",
            price_text="45k-70k",
            price_tier="re",
            photos_ok="3",
            is_hoa="yes",
        ),
        _make_t059_row(
            name="Dimsum Hoa Q5",
            name_vi="Dimsum Tiến Phát Q5",
            district="Quận 5",
            category="food",
            review_count="2200",
            source_url="https://maps.google.com/?cid=5909",
            ai_tier="OK_AUTO",
            price_text="120k-250k",
            price_tier="vua",
            photos_ok="4",
            is_hoa="1",
        ),
        _make_t059_row(
            name="Nha Hang Hoa Cao Cap Q5",
            name_vi="Nhà hàng Hoa Cao cấp Q5",
            district="Quận 5",
            category="food",
            review_count="1600",
            source_url="https://maps.google.com/?cid=5910",
            ai_tier="CAN_XEM",
            price_text="400k-800k",
            price_tier="cao",
            photos_ok="3",
            is_hoa="true",
        ),
        _make_t059_row(
            name="Che Hoa Q5",
            name_vi="Chè Hà Ký Q5",
            district="Quận 5",
            category="food",
            review_count="1900",
            source_url="https://maps.google.com/?cid=5911",
            ai_tier="OK_AUTO",
            price_text="",
            price_tier="",
            photos_ok="",
            is_hoa="Có",
        ),
        _make_t059_row(
            name="Highlands Nguyen Trai Q5",
            name_vi="Highlands Nguyễn Trãi Q5",
            district="Quận 5",
            category="cafe",
            chain="Highlands Coffee",
            review_count="700",
            source_url="https://maps.google.com/?cid=5912",
            ai_tier="OK_AUTO",
            photos_ok="3",
        ),
        # Quận 10: 1 quán ăn + 1 chuỗi Phúc Long
        _make_t059_row(
            name="Bun Bo Q10 T59",
            name_vi="Bún bò Q10",
            district="Quận 10",
            category="food",
            review_count="500",
            source_url="https://maps.google.com/?cid=5913",
            ai_tier="OK_AUTO",
            price_text="55k-75k",
            price_tier="re",
            photos_ok="3",
        ),
        _make_t059_row(
            name="Phuc Long Su Van Hanh Q10",
            name_vi="Phúc Long Sư Vạn Hạnh",
            district="Quận 10",
            category="cafe",
            chain="Phúc Long",
            review_count="1300",
            source_url="https://maps.google.com/?cid=5914",
            ai_tier="OK_AUTO",
            photos_ok="4",
        ),
        # Quận 11: 1 quán người Hoa ở Q11 (không tính vào bảng Hoa Q5!) + 1 chuỗi Highlands
        _make_t059_row(
            name="Mi Vit Tiem Q11",
            name_vi="Mì vịt tiềm Q11",
            district="Quận 11",
            category="food",
            review_count="950",
            source_url="https://maps.google.com/?cid=5915",
            ai_tier="OK_AUTO",
            price_text="110k-180k",
            price_tier="vua",
            photos_ok="3",
            is_hoa="yes",
        ),
        _make_t059_row(
            name="Highlands Lanh Binh Thang Q11",
            name_vi="Highlands Lãnh Binh Thăng",
            district="Quận 11",
            category="cafe",
            chain="Highlands Coffee",
            review_count="400",
            source_url="https://maps.google.com/?cid=5916",
            ai_tier="CAN_XEM",
            photos_ok="2",
        ),
    ]


def test_export_t059_multi_photo_sheets_columns_and_summary(
    tmp_path: Path, excel_tool: ModuleType
) -> None:
    from openpyxl import load_workbook
    from PIL import Image

    tool = excel_tool
    rows = _sample_t059_rows()
    cache = tmp_path / "cache"
    # Tạo ảnh thật:
    # - Pho Hoa Q1 T59: 4 ảnh photo_1..4
    # - Banh Mi Q1 T59: 3 ảnh trong ok_photo_files (photo_2.webp, photo_5.webp, photo_4.jpg)
    # - Cafe Thuong Q1: fallback photo.webp cho Ảnh 1
    # - Che Hoa Q5: 3 ảnh photo_1..3 trong cache (photos_ok trống -> vẫn tính Đủ >= 3 ảnh)
    for name, files in [
        ("Pho Hoa Q1 T59", ("photo_1.jpg", "photo_2.webp", "photo_3.jpg", "photo_4.webp")),
        ("Banh Mi Q1 T59", ("photo_2.webp", "photo_5.webp", "photo_4.jpg")),
        ("Cafe Thuong Q1", ("photo.webp",)),
        ("Che Hoa Q5", ("photo_1.webp", "photo_2.webp", "photo_3.webp")),
    ]:
        folder = cache / tool.slugify(name)
        folder.mkdir(parents=True)
        for filename in files:
            Image.new("RGB", (320, 220), "coral").save(folder / filename)

    out_dir = tmp_path / "t059_out"
    # Tự động bật chế độ T-059 vì rows chứa cột chain/price_tier/photos_ok/is_hoa
    exported = tool.export_by_district(rows, cache, out_dir)
    assert len(exported) == 6

    expected_sheets = [
        "Ăn uống",
        "Cà phê",
        "Cà phê chuỗi",
        "Tham quan & văn hoá",
        "Mua sắm & chợ",
        "Vui chơi & công viên",
    ]
    for filename in ("Q01.xlsx", "Q03.xlsx", "Q05.xlsx", "Q10.xlsx", "Q11.xlsx"):
        wb = load_workbook(out_dir / filename)
        assert wb.sheetnames == expected_sheets
        for ws in wb.worksheets:
            assert [cell.value for cell in ws[1]] == tool.DISTRICT_HEADERS_T059
            assert ws.freeze_panes == "A2"
            assert ws.auto_filter.ref == ws.dimensions
            assert ws.column_dimensions["U"].hidden is True
            assert len(ws.data_validations.dataValidation) == 2
        wb.close()

    # Kiểm tra chi tiết Q01.xlsx
    q01 = load_workbook(out_dir / "Q01.xlsx")
    food_ws = q01["Ăn uống"]
    # Thứ tự: Banh Mi Q1 T59 (2500) -> Pho Hoa Q1 T59 (1800)
    assert [food_ws["U2"].value, food_ws["U3"].value] == ["Banh Mi Q1 T59", "Pho Hoa Q1 T59"]
    # Ảnh nhúng: Banh Mi Q1 T59 (3 ảnh từ ok_photo_files) + Pho Hoa Q1 T59 (4 ảnh photo_1..4) = 7
    assert len(food_ws._images) == 7
    # Ảnh 4 của Banh Mi Q1 T59 không có -> để trống (không ghi "Không có ảnh")
    assert food_ws["E2"].value is None
    # Chống formula injection + mức giá / phân khúc giá
    assert food_ws["J2"].data_type == "s" and food_ws["J2"].value == "=100k"
    assert food_ws["K2"].value == "Vừa (100–300k)"
    assert food_ws["P2"].data_type == "s"
    assert food_ws["P2"].value == "=HYPERLINK('http://evil.example','click')"
    assert food_ws["J3"].value == "50k-90k"
    assert food_ws["K3"].value == "Rẻ (≤100k)"
    assert food_ws["L3"].value is None
    # Hyperlink cột Q, trạng thái chấm R & S, màu nền xanh/vàng
    assert food_ws["Q2"].value == "Mở Google Maps"
    assert food_ws["Q2"].hyperlink.target == "https://maps.google.com/?cid=5902"
    assert food_ws["R2"].value is None and food_ws["S2"].value is None
    assert food_ws["R2"].fill.fgColor.rgb.endswith("FFF3C9")
    assert food_ws["R3"].value == "Đúng" and food_ws["S3"].value == "Đúng"
    assert food_ws["R3"].fill.fgColor.rgb.endswith("E0F2E4")
    assert food_ws.row_dimensions[2].height == 85

    # Sheet Cà phê thường chỉ có Cafe Thuong Q1 (fallback photo.webp ở B2; C2/D2 thiếu; E2 trống)
    cafe_ws = q01["Cà phê"]
    assert cafe_ws.max_row == 2
    assert cafe_ws["U2"].value == "Cafe Thuong Q1"
    assert len(cafe_ws._images) == 1
    assert cafe_ws["C2"].value == "Không có ảnh"
    assert cafe_ws["D2"].value == "Không có ảnh"
    assert cafe_ws["E2"].value is None

    # Sheet Cà phê chuỗi tách riêng 2 chi nhánh chuỗi ở Q1
    chain_ws = q01["Cà phê chuỗi"]
    assert chain_ws.max_row == 3
    assert [chain_ws["U2"].value, chain_ws["U3"].value] == [
        "Highlands Le Loi Q1",
        "Phuc Long Dong Khoi Q1",
    ]
    assert [chain_ws["I2"].value, chain_ws["I3"].value] == ["Highlands Coffee", "Phúc Long"]
    q01.close()

    # Thumbnail tách riêng theo slug + tên file ảnh (không ghi đè nhau)
    thumbs = {p.name for p in (out_dir / "thumbs").glob("*.jpg")}
    slug_pho = tool.slugify("Pho Hoa Q1 T59")
    for fname in ("photo_1.jpg", "photo_2.webp", "photo_3.jpg", "photo_4.webp"):
        assert f"{slug_pho}-{fname}.jpg" in thumbs

    # Kiểm tra cột Quán Hoa và Phân khúc giá ở Q05.xlsx
    q05 = load_workbook(out_dir / "Q05.xlsx")
    q05_food = q05["Ăn uống"]
    # Thứ tự: Dimsum Hoa Q5 (2200) -> Che Hoa Q5 (1900) -> Nha Hang Hoa Cao Cap Q5 (1600)
    # -> Hu Tieu Hoa Q5 (1100)
    assert [q05_food[f"L{r}"].value for r in (2, 3, 4, 5)] == ["Có", "Có", "Có", "Có"]
    assert [q05_food[f"K{r}"].value for r in (2, 3, 4, 5)] == [
        "Vừa (100–300k)",
        None,
        "Cao (>300k)",
        "Rẻ (≤100k)",
    ]
    q05.close()

    # Kiểm tra 4 bảng trong 00-TONG-HOP.xlsx
    summary = load_workbook(out_dir / "00-TONG-HOP.xlsx")
    assert summary.sheetnames == ["Tổng hợp"]
    all_rows = [list(r) for r in summary["Tổng hợp"].iter_rows(values_only=True)]

    # Bảng 1: Số nơi theo quận × nhóm (so với chỉ tiêu mới)
    t1_header = [
        "Quận",
        "Ăn uống",
        "Cà phê (12)",
        "Tham quan & văn hoá (15)",
        "Mua sắm & chợ (8)",
        "Vui chơi & công viên (5)",
        "Tổng chính",
        "Chỉ tiêu",
        "Cà phê chuỗi",
        "Đủ ≥ 3 ảnh",
        "OK tự động",
        "Cần xem",
    ]
    t1_idx = all_rows.index(t1_header)
    # Q1: 2 ăn uống, 1 cà phê thường, tổng chính 3, chỉ tiêu 60, 2 chuỗi, 3 đủ >=3 ảnh
    # (Pho Hoa 4, Banh Mi 3 từ cache, Highlands 3), 3 OK_AUTO, 2 CAN_XEM
    assert all_rows[t1_idx + 1] == ["Quận 1", 2, 1, 0, 0, 0, 3, 60, 2, 3, 3, 2]
    assert all_rows[t1_idx + 2] == ["Quận 3", 0, 0, 1, 0, 0, 1, 60, 1, 2, 2, 0]
    # Q5: 4 ăn uống, tổng chính 4, chỉ tiêu 80, 1 chuỗi, 5 đủ >=3 ảnh (Che Hoa đếm từ cache = 3)
    assert all_rows[t1_idx + 3] == ["Quận 5", 4, 0, 0, 0, 0, 4, 80, 1, 5, 4, 1]
    assert all_rows[t1_idx + 4] == ["Quận 10", 1, 0, 0, 0, 0, 1, 80, 1, 2, 2, 0]
    assert all_rows[t1_idx + 5] == ["Quận 11", 1, 0, 0, 0, 0, 1, 60, 1, 1, 1, 1]
    assert all_rows[t1_idx + 6] == ["Tổng cộng", 8, 1, 1, 0, 0, 10, 340, 6, 13, 12, 4]

    # Bảng 2: Nhóm còn thiếu so với chỉ tiêu mới (Q5/Q10 Ăn uống = 40; Q1/Q3/Q11 = 20)
    t2_header = ["Quận", "Nhóm", "Đạt", "Chỉ tiêu", "Thiếu"]
    t2_idx = next(i for i, r in enumerate(all_rows) if r[:5] == t2_header)
    t2_rows = []
    for r in all_rows[t2_idx + 1 :]:
        if not any(r):
            break
        t2_rows.append(r[:5])
    assert ["Quận 1", "Ăn uống", 2, 20, 18] in t2_rows
    assert ["Quận 5", "Ăn uống", 4, 40, 36] in t2_rows
    assert ["Quận 10", "Ăn uống", 1, 40, 39] in t2_rows
    assert ["Quận 11", "Ăn uống", 1, 20, 19] in t2_rows

    # Bảng 3: Quán người Hoa ở Quận 5 theo mức giá (không tính quán Hoa Q11)
    t3_idx = next(i for i, r in enumerate(all_rows) if r[:2] == ["Phân khúc giá", "Số quán"])
    assert [r[:2] for r in all_rows[t3_idx + 1 : t3_idx + 6]] == [
        ["Rẻ (≤100k)", 1],
        ["Vừa (100–300k)", 1],
        ["Cao (>300k)", 1],
        ["Chưa rõ mức giá", 1],
        ["Tổng cộng", 4],
    ]

    # Bảng 4: Chi nhánh cà phê chuỗi theo Chuỗi × Quận (giảm dần tổng, rồi tên)
    t4_header = ["Chuỗi", "Quận 1", "Quận 3", "Quận 5", "Quận 10", "Quận 11", "Tổng cộng"]
    t4_idx = next(i for i, r in enumerate(all_rows) if r[:7] == t4_header)
    assert [r[:7] for r in all_rows[t4_idx + 1 : t4_idx + 5]] == [
        ["Highlands Coffee", 1, 0, 1, 0, 1, 3],
        ["Phúc Long", 1, 0, 0, 1, 0, 2],
        ["Starbucks", 0, 1, 0, 0, 0, 1],
        ["Tổng cộng", 2, 1, 1, 1, 1, 6],
    ]
    summary.close()


def test_export_t059_all_targets_met_and_cli_import_round_trip(
    tmp_path: Path, excel_tool: ModuleType
) -> None:
    from openpyxl import load_workbook

    tool = excel_tool
    # 1. Đủ chỉ tiêu mới (340 nơi chính: Q1/Q3/Q11 = 60, Q5/Q10 = 80) -> không thiếu nhóm nào
    full_rows: list[dict[str, str]] = []
    idx = 0
    for district in tool.DISTRICT_FILES:
        targets = tool.T059_DISTRICT_GROUP_TARGETS[district]
        for title, cats, _ in tool.CATEGORY_GROUPS:
            for i in range(targets[title]):
                idx += 1
                full_rows.append(
                    _make_t059_row(
                        name=f"T59 Place {idx}",
                        name_vi=f"Địa điểm T59 {idx}",
                        district=district,
                        category=cats[i % len(cats)],
                        review_count=str(100 + i),
                        photos_ok="3",
                    )
                )
    full_out = tmp_path / "t059_full"
    tool.export_by_district(full_rows, tmp_path / "empty_cache", full_out, multi_photo=True)
    summary = load_workbook(full_out / "00-TONG-HOP.xlsx")
    all_rows = [list(r) for r in summary["Tổng hợp"].iter_rows(values_only=True)]
    total_row = next(r for r in all_rows if r[0] == "Tổng cộng")
    assert total_row == ["Tổng cộng", 140, 60, 75, 40, 25, 340, 340, 0, 340, 340, 0]
    assert any(r[0] == "Không có nhóm nào thiếu" for r in all_rows)
    summary.close()

    # 2. Round-trip CLI --multi-photo export + import_directory đọc đủ cả sheet Cà phê chuỗi
    rows = _sample_t059_rows()
    selected_csv = tmp_path / "selected_t059.csv"
    _write_csv(selected_csv, T059_SELECTED_HEADERS, rows)
    out_dir = tmp_path / "t059_cli"
    tool.main(
        [
            "export",
            "--selected",
            str(selected_csv),
            "--output-dir",
            str(out_dir),
            "--cache-dir",
            str(tmp_path / "cache"),
            "--multi-photo",
        ]
    )

    q01 = load_workbook(out_dir / "Q01.xlsx")
    # Chấm 1 dòng ở sheet thường (Ăn uống) và 1 dòng ở sheet Cà phê chuỗi
    q01["Ăn uống"]["R2"] = "Sai"
    q01["Ăn uống"]["S2"] = "Không có ảnh"
    q01["Ăn uống"]["T2"] = "Sai địa chỉ"
    q01["Cà phê chuỗi"]["R3"] = "Đúng"
    q01["Cà phê chuỗi"]["S3"] = "Sai"
    q01["Cà phê chuỗi"]["T3"] = "Thiếu ảnh mặt tiền"
    q01.save(out_dir / "Q01.xlsx")
    q01.close()

    tool.main(["import", str(out_dir)])
    imported = {r["name"]: r for r in tool.read_csv(out_dir / "review_decisions.csv")}
    assert len(imported) == len(rows)
    assert imported["Banh Mi Q1 T59"] == {
        "name": "Banh Mi Q1 T59",
        "human_checked": "no",
        "photo_approved": "no",
        "note": "Sai địa chỉ",
    }
    assert imported["Phuc Long Dong Khoi Q1"] == {
        "name": "Phuc Long Dong Khoi Q1",
        "human_checked": "yes",
        "photo_approved": "no",
        "note": "Thiếu ảnh mặt tiền",
    }
    assert imported["Highlands Le Loi Q1"] == {
        "name": "Highlands Le Loi Q1",
        "human_checked": "yes",
        "photo_approved": "yes",
        "note": "",
    }
    assert imported["Starbucks Han Thuyen Q3"] == {
        "name": "Starbucks Han Thuyen Q3",
        "human_checked": "yes",
        "photo_approved": "yes",
        "note": "",
    }


def test_export_t059_price_dropdown_and_price_source_round_trip(
    tmp_path: Path, excel_tool: ModuleType
) -> None:
    from openpyxl import load_workbook

    tool = excel_tool
    headers = [*T059_SELECTED_HEADERS, "price_source"]
    rows = [
        {
            **_make_t059_row(
                name="Manwah Q5",
                name_vi="Manwah Q5",
                district="Quận 5",
                category="food",
                price_text="₫400–500K",
                price_tier="cao",
                photos_ok="4",
                is_hoa="yes",
            ),
            "price_source": "gmaps",
        },
        {
            **_make_t059_row(
                name="Hu Tieu Doan Q5",
                name_vi="Hủ tiếu đoán Q5",
                district="Quận 5",
                category="food",
                price_text="",
                price_tier="re",
                photos_ok="3",
                is_hoa="yes",
            ),
            "price_source": "đoán",
        },
    ]
    selected_csv = tmp_path / "selected_price.csv"
    _write_csv(selected_csv, headers, rows)

    out_dir = tmp_path / "excel_price"
    tool.main(
        [
            "export",
            "--selected",
            str(selected_csv),
            "--output-dir",
            str(out_dir),
            "--cache-dir",
            str(tmp_path / "cache"),
            "--multi-photo",
        ]
    )

    q05 = load_workbook(out_dir / "Q05.xlsx")
    food_ws = q05["Ăn uống"]
    assert [cell.value for cell in food_ws[1]] == tool.DISTRICT_HEADERS_T059_PRICE
    assert food_ws.column_dimensions["V"].hidden is True
    assert len(food_ws.data_validations.dataValidation) == 3
    price_dv = next(dv for dv in food_ws.data_validations.dataValidation if "K2" in str(dv.sqref))
    assert price_dv.formula1 == '"rẻ,vừa,cao"'
    assert price_dv.allow_blank is True

    # Sort tie-break: "Hủ tiếu đoán Q5" before "Manwah Q5"
    assert [food_ws["V2"].value, food_ws["V3"].value] == ["Hu Tieu Doan Q5", "Manwah Q5"]
    assert [food_ws["J2"].value, food_ws["K2"].value, food_ws["L2"].value] == [None, "rẻ", "đoán"]
    assert [food_ws["J3"].value, food_ws["K3"].value, food_ws["L3"].value] == [
        "₫400–500K",
        "cao",
        "gmaps",
    ]

    # Giám đốc chỉnh lại mức giá dropdown cho Hu Tieu Doan Q5 -> "vừa"
    food_ws["K2"] = "vừa"
    q05.save(out_dir / "Q05.xlsx")
    q05.close()

    tool.main(["import", str(out_dir)])
    imported = {r["name"]: r for r in tool.read_csv(out_dir / "review_decisions.csv")}
    assert imported["Hu Tieu Doan Q5"] == {
        "name": "Hu Tieu Doan Q5",
        "human_checked": "yes",
        "photo_approved": "yes",
        "note": "",
        "price_tier": "vua",
        "price_source": "đoán",
    }
    assert imported["Manwah Q5"]["price_tier"] == "cao"
    assert imported["Manwah Q5"]["price_source"] == "gmaps"

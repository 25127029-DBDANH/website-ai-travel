"""Xuất bảng chấm địa điểm và nhập lại các quyết định bằng tệp CSV."""

import argparse
import csv
import re
from collections import Counter, defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory

from crawl_gmaps import CACHE, CSV_PATH, read_places, slugify
from openpyxl import Workbook, load_workbook
from openpyxl.drawing.image import Image as ExcelImage
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from PIL import Image, ImageOps

WORK = Path(__file__).resolve().parents[3] / ".orchestra/work"
OUTPUT = WORK / "T-049"
REPLACEMENTS = WORK / "T-059/replacements.csv"
STATUS = {
    "VERIFIED": "Khớp",
    "MOVED": "Có thật – toạ độ cũ lệch",
    "VERIFIED_BY_LOCATION": "Khớp theo vị trí (tên khác)",
    "TEMP_CLOSED": "Tạm đóng cửa",
    "CLOSED": "Đã đóng cửa",
    "NOT_FOUND": "Không tìm thấy trên Google Maps",
}
SHEETS = {"CAN_XEM": "1. Cần xem", "OK_AUTO": "2. OK tự động", "LOAI": "3. Bị loại & thay thế"}
PLACE_CHOICES = {"Đúng": "yes", "Sai": "no", "Chưa rõ": ""}
PHOTO_CHOICES = {"Đúng": "yes", "Sai": "no", "Không có ảnh": "no"}
REPLACE_CHOICES = {"Đồng ý": "yes", "Không": "no"}
HEADERS = [
    "STT",
    "Ảnh Google Maps",
    "Ảnh chụp trang Maps",
    "Tên trong dữ liệu",
    "Tên trên Google Maps",
    "Quận",
    "Trạng thái",
    "Lệch vị trí (m)",
    "Số đánh giá",
    "AI nhận xét",
    "Mở Google Maps",
    "Đúng chỗ?",
    "Ảnh đúng?",
    "Ghi chú",
    "Tên gốc",
]
REMOVED = [
    "Ảnh Google Maps",
    "Tên trong dữ liệu",
    "Quận",
    "Trạng thái",
    "AI nhận xét",
    "Nơi thay thế",
    "Ảnh nơi thay thế",
    "Mở Google Maps nơi thay thế",
    "Đồng ý thay?",
    "Tên gốc",
]
NO_REPLACEMENT = "Chưa có nơi thay thế"
SUMMARY_FILE = "00-TONG-HOP.xlsx"
DISTRICT_FILES = {
    "Quận 1": "Q01.xlsx",
    "Quận 3": "Q03.xlsx",
    "Quận 5": "Q05.xlsx",
    "Quận 10": "Q10.xlsx",
    "Quận 11": "Q11.xlsx",
}
CATEGORY_GROUPS = [
    ("Ăn uống", ("food",), 20),
    ("Cà phê", ("cafe",), 12),
    ("Tham quan & văn hoá", ("attraction", "culture"), 15),
    ("Mua sắm & chợ", ("shopping",), 8),
    ("Vui chơi & công viên", ("entertainment", "park"), 5),
]
CATEGORY_TO_GROUP = {cat: title for title, cats, _ in CATEGORY_GROUPS for cat in cats}
DISTRICT_TARGET = sum(target for _, _, target in CATEGORY_GROUPS)
DISTRICT_HEADERS = [
    "STT",
    "Ảnh Google Maps",
    "Ảnh chụp trang Maps",
    "Tên trong dữ liệu",
    "Tên trên Google Maps",
    "Loại",
    "Nguồn",
    "Trạng thái",
    "Số đánh giá",
    "AI nhận xét",
    "Mở Google Maps",
    "Đúng chỗ?",
    "Ảnh đúng?",
    "Ghi chú",
    "Tên gốc",
]
DISTRICT_WIDTHS = [7, 24, 33, 32, 32, 16, 14, 30, 15, 50, 18, 16, 17, 32, 16]
REVIEW_REQUIRED_COLS = {"Tên gốc", "Đúng chỗ?", "Ảnh đúng?", "Ghi chú"}
CHAIN_CAFE_SHEET = "Cà phê chuỗi"
T059_DETECT_KEYS = {"chain", "price_tier", "photos_ok", "is_hoa"}
T059_DISTRICT_SHEETS = [
    "Ăn uống",
    "Cà phê",
    CHAIN_CAFE_SHEET,
    "Tham quan & văn hoá",
    "Mua sắm & chợ",
    "Vui chơi & công viên",
]
T059_HIGH_FOOD_DISTRICTS = {"Quận 5", "Quận 10"}
T059_DISTRICT_GROUP_TARGETS = {
    district: {
        title: (40 if title == "Ăn uống" and district in T059_HIGH_FOOD_DISTRICTS else target)
        for title, _, target in CATEGORY_GROUPS
    }
    for district in DISTRICT_FILES
}
PRICE_TIER_LABELS = {
    "re": "Rẻ (≤100k)",
    "rẻ": "Rẻ (≤100k)",
    "vua": "Vừa (100–300k)",
    "vừa": "Vừa (100–300k)",
    "cao": "Cao (>300k)",
}
PRICE_TIER_ORDER = [
    "Rẻ (≤100k)",
    "Vừa (100–300k)",
    "Cao (>300k)",
    "Chưa rõ mức giá",
]
PRICE_DROPDOWN_CHOICES = {"rẻ": "re", "vừa": "vua", "cao": "cao", "re": "re", "vua": "vua"}
PRICE_TIER_TO_DROPDOWN = {"re": "rẻ", "rẻ": "rẻ", "vua": "vừa", "vừa": "vừa", "cao": "cao"}
PRICE_DROPDOWN_OPTIONS = ("rẻ", "vừa", "cao")
DISTRICT_HEADERS_T059 = [
    "STT",
    "Ảnh 1",
    "Ảnh 2",
    "Ảnh 3",
    "Ảnh 4",
    "Tên trong dữ liệu",
    "Tên trên Google Maps",
    "Loại",
    "Chuỗi",
    "Mức giá",
    "Phân khúc giá",
    "Quán Hoa",
    "Nguồn",
    "Trạng thái",
    "Số đánh giá",
    "AI nhận xét",
    "Mở Google Maps",
    "Đúng chỗ?",
    "Ảnh đúng?",
    "Ghi chú",
    "Tên gốc",
]
DISTRICT_WIDTHS_T059 = [
    7,
    24,
    24,
    24,
    24,
    32,
    32,
    14,
    18,
    18,
    18,
    11,
    14,
    28,
    15,
    48,
    18,
    16,
    17,
    32,
    16,
]
DISTRICT_HEADERS_T059_PRICE = [
    "STT",
    "Ảnh 1",
    "Ảnh 2",
    "Ảnh 3",
    "Ảnh 4",
    "Tên trong dữ liệu",
    "Tên trên Google Maps",
    "Loại",
    "Chuỗi",
    "Giá Google Maps",
    "Mức giá",
    "price_source",
    "Quán Hoa",
    "Nguồn",
    "Trạng thái",
    "Số đánh giá",
    "AI nhận xét",
    "Mở Google Maps",
    "Đúng chỗ?",
    "Ảnh đúng?",
    "Ghi chú",
    "Tên gốc",
]
DISTRICT_WIDTHS_T059_PRICE = [
    7,
    24,
    24,
    24,
    24,
    32,
    32,
    14,
    18,
    18,
    13,
    13,
    11,
    14,
    28,
    15,
    48,
    18,
    16,
    17,
    32,
    16,
]


def read_csv(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def status_label(status):
    return STATUS[status]


def decision(value, choices):
    if value is None or value == "":
        return ""
    if value not in choices:
        raise ValueError(f"Lựa chọn không hợp lệ: {value!r}")
    return choices[value]


def replacements_by_name(rows):
    by_name = {}
    for row in rows:
        name = row["old_name"]
        if name in by_name:
            raise ValueError(f"Có hai đề xuất cho {name}")
        by_name[name] = row
    return by_name


def style_head(cells):
    for cell in cells:
        cell.fill = PatternFill("solid", fgColor="22534F")
        cell.font = Font(color="FFFFFF", bold=True)
        cell.alignment = Alignment(vertical="center", wrap_text=True)


def overview(ws, rows, catalog, replacements):
    ws.append(["Đánh giá địa điểm TP.HCM"])
    style_head(ws[1])
    for instruction in (
        "Chỉ cần xem sheet 1",
        "Chọn Đúng/Sai ở 2 cột cuối",
        "Lưu file rồi báo Claude",
    ):
        ws.append([instruction])
    for title, field, labels in [
        (
            "Nhóm đánh giá",
            "ai_tier",
            {"CAN_XEM": "Cần xem", "OK_AUTO": "Đúng tự động", "LOAI": "Bị loại"},
        ),
        ("Trạng thái", "status", STATUS),
    ]:
        ws.append([title, "Số nơi"])
        style_head(ws[ws.max_row])
        counts = Counter(row[field] for row in rows)
        for key, label in labels.items():
            ws.append([label, counts[key]])
    excluded = {row["name"] for row in rows if row["ai_tier"] == "LOAI"}
    active = [p for p in catalog if p.get("is_active", True)]
    before = Counter(p["district"] for p in active)
    after = Counter(p["district"] for p in active if p["name"] not in excluded)
    after.update(p["district"] for p in replacements.values())
    ws.append(["Quận", "Trước thay thế", "Sau thay thế (dự kiến)"])
    header = ws.max_row
    style_head(ws[header])
    for district in sorted(before.keys() | after.keys()):
        ws.append([district, before[district], after[district]])
    ws.auto_filter.ref = f"A{header}:C{ws.max_row}"
    ws.append(["Tổng số nơi hoạt động", before.total(), after.total()])
    ws.freeze_panes = "A2"
    for col, width in zip("ABC", [38, 19, 27], strict=True):
        ws.column_dimensions[col].width = width


def add_picture(cell, directory, kind, thumbs):
    filenames = ("shot.png",) if kind == "shot" else ("photo.jpg", "photo.webp")
    for filename in filenames:
        source = directory / filename
        if not source.is_file():
            continue
        thumb = thumbs / f"{directory.name}-{filename}.jpg"
        if not thumb.exists() or source.stat().st_mtime_ns > thumb.stat().st_mtime_ns:
            try:
                with Image.open(source) as picture:
                    small = ImageOps.exif_transpose(picture)
                    small.thumbnail((220 if kind == "shot" else 160, 110), Image.Resampling.LANCZOS)
                    small.convert("RGB").save(thumb, quality=82)
            except (OSError, ValueError):
                continue
        cell.parent.add_image(ExcelImage(thumb), cell.coordinate)
        return 1
    cell.value = "Không có ảnh"
    return 0


def dropdown(ws, col, choices):
    rule = DataValidation(type="list", formula1='"' + ",".join(choices) + '"', allow_blank=True)
    rule.showErrorMessage = True
    rule.error = "Vui lòng chọn một giá trị trong danh sách."
    ws.add_data_validation(rule)
    rule.add(f"{col}2:{col}{max(2, ws.max_row)}")


def details(ws, tier, rows, replacements, cache, thumbs):
    removed = tier == "LOAI"
    headers = REMOVED if removed else HEADERS
    widths = (
        [24, 32, 16, 32, 50, 32, 24, 24, 17, 16]
        if removed
        else [7, 24, 33, 32, 32, 16, 32, 15, 15, 50, 18, 16, 17, 32, 16]
    )
    ws.append(headers)
    style_head(ws[1])
    ws.row_dimensions[1].height = 32
    for n, width in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(n)].width = width
    ws.column_dimensions[get_column_letter(len(headers))].hidden = True
    total_images = 0
    for n, r in enumerate(rows, 1):
        name = r["name"]
        display = r["name_vi"] or name
        folder = cache / slugify(name)
        status = status_label(r["status"])
        if removed:
            rep = replacements.get(name, {})
            new = rep.get("new_name")
            ws.append(
                [
                    None,
                    display,
                    r["district"],
                    status,
                    r["ai_note"],
                    new or NO_REPLACEMENT,
                    None,
                    None,
                    "Đồng ý" if new else None,
                    name,
                ]
            )
            pictures = [("A", folder, "photo")]
            if new:
                pictures.append(("G", cache / slugify(new), "photo"))
            else:
                ws[f"G{n + 1}"] = "Không có ảnh"
            link_col, url = "H", rep.get("source_url")
            color = "F1F4F4" if new else "FCE1DD"
        else:
            rating = "Đúng" if tier == "OK_AUTO" else None
            ws.append(
                [
                    n,
                    None,
                    None,
                    display,
                    r["gmaps_name"],
                    r["district"],
                    status,
                    float(r["distance_m"]) if r["distance_m"] else None,
                    int(r["review_count"]) if r["review_count"] else None,
                    r["ai_note"],
                    None,
                    rating,
                    rating,
                    r["note"],
                    name,
                ]
            )
            pictures = [("B", folder, "photo"), ("C", folder, "shot")]
            link_col, url = "K", r["source_url"]
            color = "E0F2E4" if rating else "FFF3C9"
        line = n + 1
        for cell in ws[line]:
            if cell.data_type == "f":
                cell.data_type = "s"
            cell.fill = PatternFill("solid", fgColor=color)
            cell.alignment = Alignment(vertical="center", wrap_text=True)
        if url:
            link = ws[f"{link_col}{line}"]
            link.value = "Mở Google Maps"
            link.hyperlink = url
            link.font = Font(color="145A86", underline="single")
        for col, directory, kind in pictures:
            total_images += add_picture(ws[f"{col}{line}"], directory, kind, thumbs)
        ws.row_dimensions[line].height = 85
    for col, choices in (
        [("I", REPLACE_CHOICES)] if removed else [("L", PLACE_CHOICES), ("M", PHOTO_CHOICES)]
    ):
        dropdown(ws, col, choices)
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{ws.max_row}"
    missing = 2 * len(rows) - total_images
    print(f"{ws.title}: {len(rows)} dòng, {total_images} ảnh, thiếu {missing} ảnh")


def _save_atomic(wb, path):
    with TemporaryDirectory(dir=path.parent) as tmp:
        staged = Path(tmp) / path.name
        wb.save(staged)
        staged.replace(path)


def _parse_review_count(value):
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        return int(text)
    except ValueError:
        try:
            return int(float(text))
        except ValueError:
            return None


def _review_sort_key(row):
    count = _parse_review_count(row.get("review_count"))
    display = (row.get("name_vi") or row.get("name") or "").casefold()
    return (count is None, -(count or 0), display)


def _has_photo(cache, name):
    folder = cache / slugify(name)
    return any((folder / filename).is_file() for filename in ("photo.jpg", "photo.webp"))


def _group_for_category(category):
    key = (category or "").strip().lower()
    if key in CATEGORY_TO_GROUP:
        return CATEGORY_TO_GROUP[key]
    raise ValueError(f"Danh mục không hỗ trợ: {category!r}")


def _is_multi_photo_rows(rows):
    return any(key in row for row in rows for key in T059_DETECT_KEYS)


def _is_hoa(value):
    return str(value or "").strip().casefold() in {"yes", "1", "true", "có"}


def _is_chain_cafe(row):
    return (row.get("category") or "").strip().lower() == "cafe" and bool(
        (row.get("chain") or "").strip()
    )


def _price_tier_label(value):
    raw = (value or "").strip()
    if not raw:
        return ""
    return PRICE_TIER_LABELS.get(raw.lower(), raw)


def _price_tier_bucket(value):
    raw = (value or "").strip()
    if not raw:
        return "Chưa rõ mức giá"
    lowered = raw.lower()
    if lowered in PRICE_TIER_LABELS:
        return PRICE_TIER_LABELS[lowered]
    for label in PRICE_TIER_LABELS.values():
        if raw.casefold() == label.casefold():
            return label
    return "Chưa rõ mức giá"


def _resolve_photo_slots(row, folder):
    raw_files = (row.get("ok_photo_files") or "").strip()
    if raw_files:
        tokens = [item.strip() for item in re.split(r"[;,]", raw_files) if item.strip()]
        found = []
        for filename in tokens:
            candidate = folder / filename
            if candidate.is_file():
                found.append(candidate)
                if len(found) == 4:
                    break
        return found + [None] * (4 - len(found))

    slot_candidates = [
        ("photo_1.jpg", "photo_1.webp", "photo.jpg", "photo.webp"),
        ("photo_2.jpg", "photo_2.webp"),
        ("photo_3.jpg", "photo_3.webp"),
        ("photo_4.jpg", "photo_4.webp"),
    ]
    return [
        next((folder / fname for fname in candidates if (folder / fname).is_file()), None)
        for candidates in slot_candidates
    ]


def _embed_photo_file(cell, source, folder, thumbs, required=True):
    if source is not None and source.is_file():
        try:
            rel = str(source.relative_to(folder)).replace("/", "_").replace("\\", "_")
        except ValueError:
            rel = source.name
        thumb = thumbs / f"{folder.name}-{rel}.jpg"
        if not thumb.exists() or source.stat().st_mtime_ns > thumb.stat().st_mtime_ns:
            try:
                with Image.open(source) as picture:
                    small = ImageOps.exif_transpose(picture)
                    small.thumbnail((160, 110), Image.Resampling.LANCZOS)
                    small.convert("RGB").save(thumb, quality=82)
            except (OSError, ValueError):
                if required:
                    cell.value = "Không có ảnh"
                return 0
        cell.parent.add_image(ExcelImage(thumb), cell.coordinate)
        return 1
    if required:
        cell.value = "Không có ảnh"
    return 0


def _has_enough_photos(row, cache):
    count = _parse_review_count(row.get("photos_ok"))
    if count is not None:
        return count >= 3
    folder = cache / slugify(row["name"])
    return sum(1 for slot in _resolve_photo_slots(row, folder) if slot is not None) >= 3


def _fill_district_sheet(ws, rows, cache, thumbs):
    ws.append(DISTRICT_HEADERS)
    style_head(ws[1])
    ws.row_dimensions[1].height = 32
    for n, width in enumerate(DISTRICT_WIDTHS, 1):
        ws.column_dimensions[get_column_letter(n)].width = width
    ws.column_dimensions[get_column_letter(len(DISTRICT_HEADERS))].hidden = True
    total_images = 0
    for n, r in enumerate(rows, 1):
        name = r["name"]
        display = r.get("name_vi") or name
        folder = cache / slugify(name)
        raw_status = r.get("status", "")
        status = STATUS.get(raw_status, raw_status)
        rating = "Đúng" if r.get("ai_tier") == "OK_AUTO" else None
        ws.append(
            [
                n,
                None,
                None,
                display,
                r.get("gmaps_name", ""),
                r.get("category", ""),
                r.get("origin", ""),
                status,
                _parse_review_count(r.get("review_count")),
                r.get("ai_note", ""),
                None,
                rating,
                rating,
                r.get("note", ""),
                name,
            ]
        )
        line = n + 1
        color = "E0F2E4" if rating else "FFF3C9"
        for cell in ws[line]:
            if cell.data_type == "f":
                cell.data_type = "s"
            cell.fill = PatternFill("solid", fgColor=color)
            cell.alignment = Alignment(vertical="center", wrap_text=True)
        url = r.get("source_url", "")
        if url:
            link = ws[f"K{line}"]
            link.value = "Mở Google Maps"
            link.hyperlink = url
            link.font = Font(color="145A86", underline="single")
        for col, kind in (("B", "photo"), ("C", "shot")):
            total_images += add_picture(ws[f"{col}{line}"], folder, kind, thumbs)
        ws.row_dimensions[line].height = 85
    for col, choices in (("L", PLACE_CHOICES), ("M", PHOTO_CHOICES)):
        dropdown(ws, col, choices)
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(DISTRICT_HEADERS))}{ws.max_row}"
    missing = 2 * len(rows) - total_images
    print(f"{ws.title}: {len(rows)} dòng, {total_images} ảnh, thiếu {missing} ảnh")


def _build_summary_workbook(district_stats):
    wb = Workbook()
    ws = wb.active
    ws.title = "Tổng hợp"
    ws.append(["Tổng hợp đánh giá địa điểm TP.HCM theo quận"])
    style_head(ws[1])
    for instruction in (
        "Hướng dẫn: Mở 5 file Q01.xlsx – Q11.xlsx, chấm 2 cột 'Đúng chỗ?' và 'Ảnh đúng?'.",
        "Lưu lại các file sau khi chấm rồi báo hoàn tất để chạy lệnh import thư mục.",
    ):
        ws.append([instruction])
    ws.append([])
    ws.append(["Số nơi theo quận × nhóm (so với chỉ tiêu)"])
    ws[ws.max_row][0].font = Font(bold=True)
    header = [
        "Quận",
        *(f"{title} ({target})" for title, _, target in CATEGORY_GROUPS),
        "Tổng đạt",
        "Chỉ tiêu",
        "Đủ ảnh",
        "OK tự động",
        "Cần xem",
    ]
    ws.append(header)
    style_head(ws[ws.max_row])
    ws.row_dimensions[ws.max_row].height = 28

    group_totals = [0] * len(CATEGORY_GROUPS)
    sum_total = sum_target = sum_photo = sum_ok = sum_need = 0
    deficits = []
    for district, stats in district_stats:
        counts = [stats["groups"][title] for title, _, _ in CATEGORY_GROUPS]
        total = sum(counts)
        with_photo = stats["with_photo"]
        ok_auto = stats["ok_auto"]
        need_review = stats["need_review"]
        ws.append([district, *counts, total, DISTRICT_TARGET, with_photo, ok_auto, need_review])
        for idx, count in enumerate(counts):
            group_totals[idx] += count
            title, _, target = CATEGORY_GROUPS[idx]
            if count < target:
                deficits.append((district, title, count, target, target - count))
        sum_total += total
        sum_target += DISTRICT_TARGET
        sum_photo += with_photo
        sum_ok += ok_auto
        sum_need += need_review

    ws.append(["Tổng cộng", *group_totals, sum_total, sum_target, sum_photo, sum_ok, sum_need])
    for cell in ws[ws.max_row]:
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor="E8F1F0")

    ws.append([])
    ws.append(["Nhóm còn thiếu so với chỉ tiêu"])
    ws[ws.max_row][0].font = Font(bold=True)
    ws.append(["Quận", "Nhóm", "Đạt", "Chỉ tiêu", "Thiếu"])
    style_head(ws[ws.max_row])
    if deficits:
        for row in deficits:
            ws.append(list(row))
    else:
        ws.append(["Không có nhóm nào thiếu"])

    ws.freeze_panes = "A2"
    widths = [18, 16, 14, 24, 18, 22, 12, 12, 12, 14, 12]
    for col_idx, width in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(col_idx)].width = width
    return wb


def _has_price_source_rows(rows):
    return any("price_source" in row for row in rows)


def _price_dropdown_label(value):
    raw = (value or "").strip().lower()
    if not raw:
        return None
    return PRICE_TIER_TO_DROPDOWN.get(raw)


def _fill_district_sheet_t059(ws, rows, cache, thumbs, with_price_source=False):
    headers = DISTRICT_HEADERS_T059_PRICE if with_price_source else DISTRICT_HEADERS_T059
    widths = DISTRICT_WIDTHS_T059_PRICE if with_price_source else DISTRICT_WIDTHS_T059
    ws.append(headers)
    style_head(ws[1])
    ws.row_dimensions[1].height = 32
    for n, width in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(n)].width = width
    ws.column_dimensions[get_column_letter(len(headers))].hidden = True
    total_images = 0
    missing_required = 0
    for n, r in enumerate(rows, 1):
        name = r["name"]
        display = r.get("name_vi") or name
        folder = cache / slugify(name)
        raw_status = r.get("status", "")
        status = STATUS.get(raw_status, raw_status)
        rating = "Đúng" if r.get("ai_tier") == "OK_AUTO" else None
        price_cols = (
            [
                (r.get("price_text") or "").strip(),
                _price_dropdown_label(r.get("price_tier")),
                (r.get("price_source") or "").strip(),
            ]
            if with_price_source
            else [
                (r.get("price_text") or "").strip(),
                _price_tier_label(r.get("price_tier")),
            ]
        )
        ws.append(
            [
                n,
                None,
                None,
                None,
                None,
                display,
                r.get("gmaps_name", ""),
                r.get("category", ""),
                (r.get("chain") or "").strip(),
                *price_cols,
                "Có" if _is_hoa(r.get("is_hoa")) else "",
                r.get("origin", ""),
                status,
                _parse_review_count(r.get("review_count")),
                r.get("ai_note", ""),
                None,
                rating,
                rating,
                r.get("note", ""),
                name,
            ]
        )
        line = n + 1
        color = "E0F2E4" if rating else "FFF3C9"
        for cell in ws[line]:
            if cell.data_type == "f":
                cell.data_type = "s"
            cell.fill = PatternFill("solid", fgColor=color)
            cell.alignment = Alignment(vertical="center", wrap_text=True)
        link_col = "R" if with_price_source else "Q"
        url = r.get("source_url", "")
        if url:
            link = ws[f"{link_col}{line}"]
            link.value = "Mở Google Maps"
            link.hyperlink = url
            link.font = Font(color="145A86", underline="single")
        slots = _resolve_photo_slots(r, folder)
        for idx, (col, source) in enumerate(zip(("B", "C", "D", "E"), slots, strict=True)):
            required = idx < 3
            added = _embed_photo_file(ws[f"{col}{line}"], source, folder, thumbs, required=required)
            total_images += added
            if required and not added:
                missing_required += 1
        ws.row_dimensions[line].height = 85
    if with_price_source:
        dropdown(ws, "K", PRICE_DROPDOWN_OPTIONS)
        dropdown(ws, "S", PLACE_CHOICES)
        dropdown(ws, "T", PHOTO_CHOICES)
    else:
        for col, choices in (("R", PLACE_CHOICES), ("S", PHOTO_CHOICES)):
            dropdown(ws, col, choices)
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{ws.max_row}"
    print(f"{ws.title}: {len(rows)} dòng, {total_images} ảnh, thiếu {missing_required} ảnh")


def _build_summary_workbook_t059(district_stats, hoa_q5_counts, chain_matrix):
    wb = Workbook()
    ws = wb.active
    ws.title = "Tổng hợp"
    ws.append(["Tổng hợp đánh giá địa điểm TP.HCM theo quận"])
    style_head(ws[1])
    for instruction in (
        "Hướng dẫn: Mở 5 file Q01.xlsx – Q11.xlsx, chấm 2 cột 'Đúng chỗ?' và 'Ảnh đúng?'.",
        "Lưu lại các file sau khi chấm rồi báo hoàn tất để chạy lệnh import thư mục.",
    ):
        ws.append([instruction])

    ws.append([])
    ws.append(["Số nơi theo quận × nhóm (so với chỉ tiêu mới)"])
    ws[ws.max_row][0].font = Font(bold=True)
    header = [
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
    ws.append(header)
    style_head(ws[ws.max_row])
    ws.row_dimensions[ws.max_row].height = 28

    group_totals = [0] * len(CATEGORY_GROUPS)
    sum_main = sum_target = sum_chain = sum_enough = sum_ok = sum_need = 0
    deficits = []
    for district, stats in district_stats:
        targets = T059_DISTRICT_GROUP_TARGETS[district]
        counts = [stats["groups"][title] for title, _, _ in CATEGORY_GROUPS]
        main_total = sum(counts)
        district_target = sum(targets.values())
        chain_cafe = stats["chain_cafe"]
        enough_photos = stats["enough_photos"]
        ok_auto = stats["ok_auto"]
        need_review = stats["need_review"]
        ws.append(
            [
                district,
                *counts,
                main_total,
                district_target,
                chain_cafe,
                enough_photos,
                ok_auto,
                need_review,
            ]
        )
        for idx, count in enumerate(counts):
            group_totals[idx] += count
            title = CATEGORY_GROUPS[idx][0]
            target = targets[title]
            if count < target:
                deficits.append((district, title, count, target, target - count))
        sum_main += main_total
        sum_target += district_target
        sum_chain += chain_cafe
        sum_enough += enough_photos
        sum_ok += ok_auto
        sum_need += need_review

    ws.append(
        [
            "Tổng cộng",
            *group_totals,
            sum_main,
            sum_target,
            sum_chain,
            sum_enough,
            sum_ok,
            sum_need,
        ]
    )
    for cell in ws[ws.max_row]:
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor="E8F1F0")

    ws.append([])
    ws.append(["Nhóm còn thiếu so với chỉ tiêu mới"])
    ws[ws.max_row][0].font = Font(bold=True)
    ws.append(["Quận", "Nhóm", "Đạt", "Chỉ tiêu", "Thiếu"])
    style_head(ws[ws.max_row])
    if deficits:
        for row in deficits:
            ws.append(list(row))
    else:
        ws.append(["Không có nhóm nào thiếu"])

    ws.append([])
    ws.append(["Quán người Hoa ở Quận 5 theo mức giá"])
    ws[ws.max_row][0].font = Font(bold=True)
    ws.append(["Phân khúc giá", "Số quán"])
    style_head(ws[ws.max_row])
    hoa_total = 0
    for tier_label in PRICE_TIER_ORDER:
        count = hoa_q5_counts.get(tier_label, 0)
        hoa_total += count
        ws.append([tier_label, count])
    ws.append(["Tổng cộng", hoa_total])
    for cell in ws[ws.max_row]:
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor="E8F1F0")

    districts = list(DISTRICT_FILES.keys())
    ws.append([])
    ws.append(["Chi nhánh cà phê chuỗi theo Chuỗi × Quận"])
    ws[ws.max_row][0].font = Font(bold=True)
    ws.append(["Chuỗi", *districts, "Tổng cộng"])
    style_head(ws[ws.max_row])
    sorted_chains = sorted(
        chain_matrix.items(),
        key=lambda item: (-sum(item[1].values()), item[0].casefold()),
    )
    chain_col_totals = [0] * len(districts)
    chain_grand_total = 0
    for chain_name, dist_counts in sorted_chains:
        per_dist = [dist_counts.get(d, 0) for d in districts]
        row_total = sum(per_dist)
        ws.append([chain_name, *per_dist, row_total])
        for idx, val in enumerate(per_dist):
            chain_col_totals[idx] += val
        chain_grand_total += row_total
    ws.append(["Tổng cộng", *chain_col_totals, chain_grand_total])
    for cell in ws[ws.max_row]:
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor="E8F1F0")

    ws.freeze_panes = "A2"
    widths = [24, 14, 14, 24, 18, 22, 13, 12, 15, 14, 14, 12]
    for col_idx, width in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(col_idx)].width = width
    return wb


def export_by_district(rows, cache, output_dir, multi_photo=None):
    cache = Path(cache)
    output_dir = Path(output_dir)
    thumbs = output_dir / "thumbs"
    thumbs.mkdir(parents=True, exist_ok=True)

    use_t059 = _is_multi_photo_rows(rows) if multi_photo is None else bool(multi_photo)
    with_price_source = use_t059 and _has_price_source_rows(rows)

    by_district = {district: [] for district in DISTRICT_FILES}
    for row in rows:
        district = (row.get("district") or "").strip()
        if district in by_district:
            by_district[district].append(row)

    district_stats = []
    district_paths = []
    hoa_q5_counts = Counter()
    chain_matrix = defaultdict(Counter)

    for district, filename in DISTRICT_FILES.items():
        district_rows = by_district[district]
        if use_t059:
            grouped = {title: [] for title in T059_DISTRICT_SHEETS}
            for row in district_rows:
                if _is_chain_cafe(row):
                    grouped[CHAIN_CAFE_SHEET].append(row)
                    chain_matrix[(row.get("chain") or "").strip()][district] += 1
                else:
                    grouped[_group_for_category(row.get("category", ""))].append(row)
                if district == "Quận 5" and _is_hoa(row.get("is_hoa")):
                    hoa_q5_counts[_price_tier_bucket(row.get("price_tier"))] += 1

            wb = Workbook()
            for idx, title in enumerate(T059_DISTRICT_SHEETS):
                ws = wb.active if idx == 0 else wb.create_sheet(title)
                ws.title = title
                sorted_rows = sorted(grouped[title], key=_review_sort_key)
                _fill_district_sheet_t059(
                    ws, sorted_rows, cache, thumbs, with_price_source=with_price_source
                )

            path = output_dir / filename
            _save_atomic(wb, path)
            print(f"{path.name}: {path.stat().st_size:,} byte")
            district_paths.append(path)

            enough_photos = sum(1 for row in district_rows if _has_enough_photos(row, cache))
            ok_auto = sum(1 for row in district_rows if row.get("ai_tier") == "OK_AUTO")
            district_stats.append(
                (
                    district,
                    {
                        "groups": {title: len(grouped[title]) for title, _, _ in CATEGORY_GROUPS},
                        "chain_cafe": len(grouped[CHAIN_CAFE_SHEET]),
                        "enough_photos": enough_photos,
                        "ok_auto": ok_auto,
                        "need_review": len(district_rows) - ok_auto,
                    },
                )
            )
        else:
            grouped = {title: [] for title, _, _ in CATEGORY_GROUPS}
            for row in district_rows:
                grouped[_group_for_category(row.get("category", ""))].append(row)

            wb = Workbook()
            for idx, (title, _, _) in enumerate(CATEGORY_GROUPS):
                ws = wb.active if idx == 0 else wb.create_sheet(title)
                ws.title = title
                sorted_rows = sorted(grouped[title], key=_review_sort_key)
                _fill_district_sheet(ws, sorted_rows, cache, thumbs)

            path = output_dir / filename
            _save_atomic(wb, path)
            print(f"{path.name}: {path.stat().st_size:,} byte")
            district_paths.append(path)

            with_photo = sum(1 for row in district_rows if _has_photo(cache, row["name"]))
            ok_auto = sum(1 for row in district_rows if row.get("ai_tier") == "OK_AUTO")
            district_stats.append(
                (
                    district,
                    {
                        "groups": {title: len(grouped[title]) for title, _, _ in CATEGORY_GROUPS},
                        "with_photo": with_photo,
                        "ok_auto": ok_auto,
                        "need_review": len(district_rows) - ok_auto,
                    },
                )
            )

    if use_t059:
        summary_wb = _build_summary_workbook_t059(district_stats, hoa_q5_counts, chain_matrix)
    else:
        summary_wb = _build_summary_workbook(district_stats)
    summary_path = output_dir / SUMMARY_FILE
    _save_atomic(summary_wb, summary_path)
    print(f"{summary_path.name}: {summary_path.stat().st_size:,} byte")
    return [summary_path, *district_paths]


def export_book(rows, catalog, replacement_rows, cache, output):
    thumbs = output / "thumbs"
    thumbs.mkdir(parents=True, exist_ok=True)
    replacements = replacements_by_name(replacement_rows)
    wb = Workbook()
    wb.active.title = "Tổng quan"
    overview(wb.active, rows, catalog, replacements)
    print(f"Tổng quan: {wb.active.max_row} dòng, 0 ảnh")
    for tier, title in SHEETS.items():
        group = sorted(
            (r for r in rows if r["ai_tier"] == tier),
            key=lambda r: (r["district"], (r["name_vi"] or r["name"]).casefold()),
        )
        details(wb.create_sheet(title), tier, group, replacements, cache, thumbs)
    path = output / "danh-gia-dia-diem.xlsx"
    _save_atomic(wb, path)
    print(f"{path.name}: {path.stat().st_size:,} byte")
    return path


def write_csv(path, fields, rows):
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(fields)
        writer.writerows(rows)


def _read_review_sheet(ws, label, seen):
    records = ws.values
    headers = next(records, None)
    if not headers or not REVIEW_REQUIRED_COLS.issubset(headers):
        return None
    has_price_cols = "price_source" in headers and "Mức giá" in headers
    reviews = []
    graded = 0
    for values in records:
        r = dict(zip(headers, values, strict=False))
        name = r.get("Tên gốc")
        if not name:
            if any(v is not None and v != "" for v in values):
                raise ValueError(f"Thiếu tên gốc trong trang {label}")
            continue
        if name in seen:
            raise ValueError(f"Trùng tên gốc {name!r} (đã có ở {seen[name]}, gặp lại ở {label})")
        seen[name] = label
        place_raw = r.get("Đúng chỗ?")
        photo_raw = r.get("Ảnh đúng?")
        note = r.get("Ghi chú")
        place = decision(place_raw, PLACE_CHOICES)
        photo = decision(photo_raw, PHOTO_CHOICES)
        if has_price_cols:
            price_raw = r.get("Mức giá")
            price_tier = decision(
                price_raw.strip().lower() if isinstance(price_raw, str) else price_raw,
                PRICE_DROPDOWN_CHOICES,
            )
            price_source = r.get("price_source") or ""
            reviews.append(
                (name, place, photo, "" if note is None else note, price_tier, price_source)
            )
        else:
            reviews.append((name, place, photo, "" if note is None else note))
        graded += bool(place_raw or photo_raw or note)
    return reviews, graded, has_price_cols


def _read_district_workbook(path, seen):
    wb = load_workbook(path, read_only=True)
    reviews = []
    total_graded = 0
    matched_sheets = 0
    has_price_cols = False
    try:
        for title in wb.sheetnames:
            result = _read_review_sheet(wb[title], f"{path.name}/{title}", seen)
            if result is None:
                continue
            matched_sheets += 1
            sheet_rows, graded, sheet_has_price = result
            has_price_cols = has_price_cols or sheet_has_price
            reviews.extend(sheet_rows)
            total_graded += graded
            print(f"{path.name} / {title}: đọc {len(sheet_rows)} dòng, đã chấm {graded} dòng")
    finally:
        wb.close()
    return reviews, total_graded, matched_sheets, has_price_cols


def import_book(path, review_csv, replacement_csv=None):
    path = Path(path)
    review_csv = Path(review_csv)
    wb = load_workbook(path, read_only=True)
    has_legacy = set(SHEETS.values()).issubset(wb.sheetnames)
    if not has_legacy:
        wb.close()
        reviews, total_graded, matched, has_price_cols = _read_district_workbook(path, {})
        if matched == 0:
            raise ValueError(f"Không tìm thấy trang chấm điểm hợp lệ trong {path.name}")
        review_csv.parent.mkdir(parents=True, exist_ok=True)
        fields = (
            ("name", "human_checked", "photo_approved", "note", "price_tier", "price_source")
            if has_price_cols
            else ("name", "human_checked", "photo_approved", "note")
        )
        write_csv(review_csv, fields, reviews)
        print(f"Tổng kết: 1 file, {len(reviews)} dòng, đã chấm {total_graded} dòng")
        return

    reviews, replacements = [], []
    try:
        for tier, title in SHEETS.items():
            records = wb[title].values
            headers = next(records)
            expected = REMOVED if tier == "LOAI" else HEADERS
            if set(expected) - set(headers):
                raise ValueError(f"Thiếu cột trong trang {title}")
            graded = 0
            for values in records:
                r = dict(zip(headers, values, strict=True))
                name = r["Tên gốc"]
                if not name:
                    if any(values):
                        raise ValueError(f"Thiếu tên gốc trong trang {title}")
                    continue
                if tier == "LOAI":
                    new = r["Nơi thay thế"]
                    if new and new != NO_REPLACEMENT:
                        choice = decision(r["Đồng ý thay?"], REPLACE_CHOICES)
                        replacements.append((name, new, choice))
                        graded += bool(choice)
                else:
                    place = decision(r["Đúng chỗ?"], PLACE_CHOICES)
                    photo = decision(r["Ảnh đúng?"], PHOTO_CHOICES)
                    reviews.append((name, place, photo, r["Ghi chú"]))
                    graded += bool(r["Đúng chỗ?"] or r["Ảnh đúng?"] or r["Ghi chú"])
            print(f"{title}: đã chấm {graded} dòng")
    finally:
        wb.close()
    write_csv(review_csv, ("name", "human_checked", "photo_approved", "note"), reviews)
    write_csv(replacement_csv, ("old_name", "new_name", "decision"), replacements)


def import_directory(directory, review_csv):
    directory = Path(directory)
    review_csv = Path(review_csv)
    files = sorted(
        p
        for p in directory.glob("*.xlsx")
        if p.is_file() and p.name != SUMMARY_FILE and not p.name.startswith("~$")
    )
    seen = {}
    reviews = []
    total_graded = 0
    has_price_cols = False
    for file_path in files:
        file_rows, graded, _, file_has_price = _read_district_workbook(file_path, seen)
        has_price_cols = has_price_cols or file_has_price
        reviews.extend(file_rows)
        total_graded += graded
    review_csv.parent.mkdir(parents=True, exist_ok=True)
    fields = (
        ("name", "human_checked", "photo_approved", "note", "price_tier", "price_source")
        if has_price_cols
        else ("name", "human_checked", "photo_approved", "note")
    )
    write_csv(review_csv, fields, reviews)
    print(f"Tổng kết: {len(files)} file, {len(reviews)} dòng, đã chấm {total_graded} dòng")
    return review_csv


def main(argv=None):
    commands = argparse.ArgumentParser()
    sub = commands.add_subparsers(dest="command", required=True)

    export_cmd = sub.add_parser("export")
    export_cmd.add_argument("--selected", type=Path, default=None)
    export_cmd.add_argument("--output-dir", type=Path, default=None)
    export_cmd.add_argument("--cache-dir", type=Path, default=CACHE)
    export_cmd.add_argument("--multi-photo", action="store_true", default=False)

    import_cmd = sub.add_parser("import")
    import_cmd.add_argument("file", metavar="FILE_OR_DIR", type=Path)
    import_cmd.add_argument("--review-csv", type=Path, default=None)

    args = commands.parse_args(argv)
    if args.command == "export":
        if args.selected is not None:
            if args.output_dir is None:
                commands.error("--output-dir là bắt buộc khi dùng --selected")
            export_by_district(
                read_csv(args.selected),
                args.cache_dir,
                args.output_dir,
                multi_photo=True if args.multi_photo else None,
            )
        else:
            export_book(
                read_csv(CSV_PATH), read_places(None), read_csv(REPLACEMENTS), CACHE, OUTPUT
            )
    elif args.file.is_dir():
        review_csv = args.review_csv or (args.file / "review_decisions.csv")
        import_directory(args.file, review_csv)
    else:
        if args.review_csv is not None:
            args.review_csv.parent.mkdir(parents=True, exist_ok=True)
            review_csv = args.review_csv
        else:
            OUTPUT.mkdir(parents=True, exist_ok=True)
            review_csv = OUTPUT / "review_decisions.csv"
        import_book(
            args.file,
            review_csv,
            REPLACEMENTS.with_name("replacement_decisions.csv"),
        )


if __name__ == "__main__":
    main()

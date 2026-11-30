# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb>=1.2"]
# ///
"""Tải dữ liệu địa điểm TP.HCM từ Overture Maps và lọc ứng viên thay thế.

Lưu ý quan trọng về danh sách ``basic_category``:
    Các hằng ``DOWNLOAD_BASIC_CATEGORIES`` và ``CATEGORY_TO_OVERTURE`` bên dưới là
    **giả định** ban đầu dựa trên schema Overture 2026 (cột ``basic_category``).
    Trước khi lọc và lưu Parquet, lệnh ``download`` luôn in ra 40 ``basic_category``
    phổ biến nhất trong khung TP.HCM để Claude kiểm tra và điều chỉnh khi cần.

Cách chạy (dùng ``uv run``, không cài vào ``requirements*.txt``):
    uv run server/scripts/place_crawl/overture.py download
    uv run server/scripts/place_crawl/overture.py download --force
    uv run server/scripts/place_crawl/overture.py candidates \\
        --district "Quận 3" --category food --n 10 --output candidates.csv
"""

from __future__ import annotations

import argparse
import csv
import importlib.util
import json
import math
import re
import sys
import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from functools import lru_cache
from pathlib import Path
from typing import Any, TextIO
from urllib.request import urlopen

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_PARQUET_PATH = REPO_ROOT / "server" / "scripts" / ".cache" / "overture_hcmc.parquet"
HCMC_DATA_PATH = REPO_ROOT / "server" / "app" / "db" / "hcmc_data.py"

STAC_CATALOG_URL = "https://stac.overturemaps.org/catalog.json"
OVERTURE_S3_TEMPLATE = "s3://overturemaps-us-west-2/release/{release}/theme=places/type=place/*"
RELEASE_PATTERN = re.compile(r"^[A-Za-z0-9._-]+$")

# Khung tọa độ TP.HCM (khớp với issue #59)
HCMC_LAT_MIN = 10.35
HCMC_LAT_MAX = 11.17
HCMC_LNG_MIN = 106.35
HCMC_LNG_MAX = 107.03

DOWNLOAD_MIN_CONFIDENCE = 0.8
CANDIDATE_MIN_CONFIDENCE = 0.9
TOP_CATEGORIES_LIMIT = 40

# Bản đồ category của dự án -> tập basic_category tương ứng trong Overture Maps.
# Đã đối chiếu top 40 basic_category thật (release 2026-11-18.0, 26/11): thêm casual_eatery,
# non_alcoholic_beverage_venue; tên đúng là historic_site
# (không có landmark_and_historical_building).
CATEGORY_TO_OVERTURE: dict[str, tuple[str, ...]] = {
    # Ẩm thực: nhà hàng, đồ ăn nhanh, tiệm bánh
    "food": ("restaurant", "casual_eatery", "fast_food_restaurant", "bakery"),
    # Cà phê & đồ uống: quán cà phê, cafe, quán bar/rooftop
    "cafe": ("coffee_shop", "cafe", "non_alcoholic_beverage_venue"),
    # Điểm tham quan nổi bật: điểm du lịch, di tích/công trình biểu tượng, sở thú
    "attraction": (
        "tourist_attraction",
        "historic_site",
        "zoo",
    ),
    # Văn hóa & di sản: bảo tàng, phòng trưng bày nghệ thuật, cơ sở tôn giáo, công trình lịch sử
    "culture": (
        "museum",
        "art_gallery",
        "religious_organization",
        "historic_site",
    ),
    # Công viên & không gian xanh
    "park": ("park", "zoo"),
    # Mua sắm: trung tâm thương mại, chợ truyền thống
    "shopping": ("shopping_mall", "market"),
    # Giải trí: công viên giải trí, bar/nightlife, sở thú
    "entertainment": ("amusement_park", "bar", "zoo"),
}

# Danh sách 16 basic_category giả định dùng khi tải file Parquet TP.HCM
DOWNLOAD_BASIC_CATEGORIES: tuple[str, ...] = (
    "restaurant",
    "casual_eatery",
    "non_alcoholic_beverage_venue",
    "coffee_shop",
    "cafe",
    "fast_food_restaurant",
    "bakery",
    "bar",
    "museum",
    "park",
    "shopping_mall",
    "market",
    "historic_site",
    "religious_organization",
    "art_gallery",
    "amusement_park",
    "zoo",
    "tourist_attraction",
)

# Cột CSV xuất cho `crawl_gmaps.py --input` kèm metadata nguồn Overture
CANDIDATE_CSV_COLUMNS: tuple[str, ...] = (
    "name",
    "name_vi",
    "address",
    "district",
    "category",
    "lat",
    "lng",
    "overture_id",
    "confidence",
)

CLOSED_OPERATING_STATUSES = frozenset({"permanently_closed", "temporarily_closed", "closed"})

# Bản đồ tên quận/huyện/TP thuộc TP.HCM (dạng không dấu, chữ thường -> tên chuẩn có dấu)
_NAMED_DISTRICTS: dict[str, str] = {
    "binh thanh": "Bình Thạnh",
    "phu nhuan": "Phú Nhuận",
    "thu duc": "Thủ Đức",
    "tan binh": "Tân Bình",
    "tan phu": "Tân Phú",
    "go vap": "Gò Vấp",
    "binh tan": "Bình Tân",
    "binh chanh": "Bình Chánh",
    "nha be": "Nhà Bè",
    "hoc mon": "Hóc Môn",
    "cu chi": "Củ Chi",
    "can gio": "Cần Giờ",
}

_NAMED_DISTRICT_RE = re.compile(
    r"(?<![a-z0-9])("
    + "|".join(re.escape(k) for k in sorted(_NAMED_DISTRICTS, key=len, reverse=True))
    + r")(?![a-z0-9])"
)
_NUMBERED_DISTRICT_PATTERNS: tuple[re.Pattern[str], ...] = (
    # "Quận 3", "Quan 7", "District 1"
    re.compile(r"(?<![a-z0-9])(?:quan|district)\s*0?(1[0-2]|[1-9])(?![0-9a-z])"),
    # "Q.1", "Q. 3"
    re.compile(r"(?<![a-z0-9])q\.\s*0?(1[0-2]|[1-9])(?![0-9a-z])"),
    # ", Q7," hoặc "Q7" đứng riêng theo phân đoạn dấu phẩy
    re.compile(r"(?:^|,)\s*q\s*0?(1[0-2]|[1-9])(?=\s*(?:,|$))"),
)

# Đa giác ranh giới không chồng lấn (lat, lng) cho 8 quận/TP mục tiêu TP.HCM.
# Các cặp quận giáp ranh dùng chung đúng chuỗi đỉnh biên (sông Sài Gòn, kênh Nhiêu Lộc -
# Thị Nghè, kênh Bến Nghé - Tàu Hủ, kênh Tẻ, Nguyễn Thị Minh Khai, Hai Bà Trưng,
# Nguyễn Văn Cừ, rạch Cầu Bông) để bảo đảm không chồng lấn.
DISTRICT_POLYGONS: dict[str, tuple[tuple[float, float], ...]] = {
    "Quận 1": (
        (10.7932, 106.6884),  # Cầu Kiệu (Nhiêu Lộc / Hai Bà Trưng)
        (10.7950, 106.6960),  # Cầu Bông (kênh Thị Nghè)
        (10.7935, 106.6998),  # Cầu Điện Biên Phủ
        (10.7896, 106.7058),  # Cầu Thị Nghè
        (10.7863, 106.7102),  # Cửa rạch Thị Nghè / Sông Sài Gòn
        (10.7795, 106.7072),  # Cầu Ba Son
        (10.7734, 106.7072),  # Bến Bạch Đằng
        (10.7681, 106.7065),  # Cầu Khánh Hội / Kênh Bến Nghé
        (10.7654, 106.7010),  # Cầu Mống / Calmette
        (10.7618, 106.6970),  # Cầu Ông Lãnh
        (10.7546, 106.6883),  # Cầu Nguyễn Văn Cừ
        (10.7644, 106.6820),  # Ngã 6 Cộng Hòa
        (10.7695, 106.6852),  # Nguyễn Thị Minh Khai x Cống Quỳnh
        (10.7747, 106.6897),  # Nguyễn Thị Minh Khai x CMT8
        (10.7785, 106.6938),  # Nguyễn Thị Minh Khai x Nam Kỳ Khởi Nghĩa
        (10.7826, 106.6985),  # Nguyễn Thị Minh Khai x Hai Bà Trưng
        (10.7869, 106.6948),  # Hai Bà Trưng x Điện Biên Phủ
        (10.7895, 106.6908),  # Hai Bà Trưng x Võ Thị Sáu
    ),
    "Quận 3": (
        (10.7932, 106.6884),  # Cầu Kiệu
        (10.7895, 106.6908),  # Hai Bà Trưng x Võ Thị Sáu
        (10.7869, 106.6948),  # Hai Bà Trưng x Điện Biên Phủ
        (10.7826, 106.6985),  # Nguyễn Thị Minh Khai x Hai Bà Trưng
        (10.7785, 106.6938),  # Nguyễn Thị Minh Khai x Nam Kỳ Khởi Nghĩa
        (10.7747, 106.6897),  # Nguyễn Thị Minh Khai x CMT8
        (10.7695, 106.6852),  # Nguyễn Thị Minh Khai x Cống Quỳnh
        (10.7644, 106.6820),  # Ngã 6 Cộng Hòa
        (10.7667, 106.6756),  # Ngã 7 Lý Thái Tổ
        (10.7720, 106.6755),  # Điện Biên Phủ / Lý Thái Tổ
        (10.7773, 106.6815),  # Công trường Dân Chủ
        (10.7825, 106.6750),  # CMT8 / Ga Sài Gòn
        (10.7865, 106.6695),  # CMT8 / Lê Văn Sỹ
        (10.7895, 106.6710),  # Kênh Nhiêu Lộc (tây)
        (10.7895, 106.6780),  # Cầu Lê Văn Sỹ
        (10.7922, 106.6833),  # Cầu Công Lý
    ),
    "Quận 4": (
        (10.7546, 106.6883),  # Cầu Nguyễn Văn Cừ
        (10.7618, 106.6970),  # Cầu Ông Lãnh
        (10.7654, 106.7010),  # Cầu Mống / Calmette
        (10.7681, 106.7065),  # Cầu Khánh Hội / Sông Sài Gòn
        (10.7510, 106.7155),  # Cửa kênh Tẻ / Cảng Tân Thuận
        (10.7525, 106.7120),  # Cầu Tân Thuận
        (10.7515, 106.7008),  # Cầu Kênh Tẻ
        (10.7518, 106.6935),  # Kênh Tẻ (tây)
        (10.7520, 106.6870),  # Ngã ba kênh Tẻ / Bến Nghé
    ),
    "Quận 5": (
        (10.7546, 106.6883),  # Cầu Nguyễn Văn Cừ
        (10.7538, 106.6805),  # Cầu Chữ Y
        (10.7505, 106.6708),  # Cầu Nguyễn Tri Phương
        (10.7465, 106.6598),  # Cầu Chà Và
        (10.7445, 106.6515),  # Kênh Tàu Hủ / Học Lạc
        (10.7545, 106.6512),  # Hồng Bàng / Nguyễn Thị Nhỏ
        (10.7575, 106.6632),  # Nguyễn Chí Thanh / Lý Thường Kiệt
        (10.7610, 106.6725),  # Hùng Vương / Ngô Gia Tự
        (10.7644, 106.6820),  # Ngã 6 Cộng Hòa
    ),
    "Quận 7": (
        (10.7518, 106.6935),  # Kênh Tẻ (tây)
        (10.7515, 106.7008),  # Cầu Kênh Tẻ
        (10.7525, 106.7120),  # Cầu Tân Thuận
        (10.7510, 106.7155),  # Cửa kênh Tẻ / Sông Sài Gòn
        (10.7565, 106.7310),  # Sông Sài Gòn (Tân Thuận Đông)
        (10.7485, 106.7430),  # Cầu Phú Mỹ
        (10.7350, 106.7510),  # Sông Sài Gòn (Phú Thuận)
        (10.7170, 106.7535),  # Mũi Đèn Đỏ
        (10.6980, 106.7480),  # Sông Nhà Bè (nam Phú Mỹ)
        (10.7010, 106.7380),  # Cầu Phú Xuân
        (10.7115, 106.7260),  # Rạch Đỉa (đông)
        (10.7175, 106.7060),  # Rạch Đỉa (Phú Mỹ Hưng nam)
        (10.7205, 106.6935),  # Rạch Ông Lớn (nam)
        (10.7315, 106.6925),  # Cầu Ông Lớn / Nguyễn Văn Linh
        (10.7450, 106.6925),  # Rạch Ông Lớn (bắc)
    ),
    "Bình Thạnh": (
        (10.7950, 106.6960),  # Cầu Bông
        (10.7985, 106.6935),  # Rạch Cầu Bông
        (10.8025, 106.6915),  # Phan Đăng Lưu x Phan Xích Long
        (10.8085, 106.6885),  # Nguyễn Văn Đậu
        (10.8125, 106.6875),  # Phạm Văn Đồng
        (10.8160, 106.6885),  # Rạch Lăng (tây)
        (10.8225, 106.6915),  # Rạch Lăng (bắc)
        (10.8325, 106.6960),  # Vàm Thuật / Sông Sài Gòn
        (10.8320, 106.7015),  # Sông Sài Gòn (bắc Bình Lợi)
        (10.8275, 106.7080),  # Cầu Bình Triệu
        (10.8300, 106.7145),  # Bán đảo Thanh Đa (bắc)
        (10.8315, 106.7240),  # Bình Quới (đông bắc)
        (10.8285, 106.7335),  # Mũi Bình Quới
        (10.8220, 106.7375),  # Thanh Đa (đông)
        (10.8135, 106.7350),  # Thanh Đa (đông nam)
        (10.8050, 106.7275),  # Sông Sài Gòn (Tân Cảng bắc)
        (10.7958, 106.7262),  # Cầu Sài Gòn
        (10.7918, 106.7205),  # Vinhomes Central Park
        (10.7863, 106.7102),  # Cửa rạch Thị Nghè
        (10.7896, 106.7058),  # Cầu Thị Nghè
        (10.7935, 106.6998),  # Cầu Điện Biên Phủ
    ),
    "Phú Nhuận": (
        (10.7932, 106.6884),  # Cầu Kiệu
        (10.7922, 106.6833),  # Cầu Công Lý
        (10.7895, 106.6780),  # Cầu Lê Văn Sỹ
        (10.7895, 106.6710),  # Kênh Nhiêu Lộc (tây)
        (10.7955, 106.6695),  # Phạm Văn Hai / Nguyễn Trọng Tuyển
        (10.8010, 106.6705),  # Hoàng Văn Thụ
        (10.8095, 106.6745),  # Hoàng Minh Giám
        (10.8120, 106.6780),  # Công viên Gia Định (nam)
        (10.8125, 106.6875),  # Phạm Văn Đồng
        (10.8085, 106.6885),  # Nguyễn Văn Đậu
        (10.8025, 106.6915),  # Phan Đăng Lưu x Phan Xích Long
        (10.7985, 106.6935),  # Rạch Cầu Bông
        (10.7950, 106.6960),  # Cầu Bông
    ),
    "Thủ Đức": (
        (10.7170, 106.7535),  # Mũi Đèn Đỏ / hợp lưu Sài Gòn - Đồng Nai
        (10.7350, 106.7510),  # Sông Sài Gòn (Cát Lái tây)
        (10.7485, 106.7430),  # Cầu Phú Mỹ
        (10.7565, 106.7310),  # Thạnh Mỹ Lợi
        (10.7510, 106.7155),  # Đối diện cửa kênh Tẻ
        (10.7681, 106.7065),  # Thủ Thiêm (nam)
        (10.7734, 106.7072),  # Thủ Thiêm (tây)
        (10.7795, 106.7072),  # Cầu Ba Son
        (10.7863, 106.7102),  # Thủ Thiêm (bắc)
        (10.7918, 106.7205),  # An Khánh / Thảo Điền tây
        (10.7958, 106.7262),  # Cầu Sài Gòn
        (10.8050, 106.7275),  # Thảo Điền (bắc)
        (10.8135, 106.7350),  # Thảo Điền (đông bắc)
        (10.8220, 106.7375),  # Trường Thọ / đối diện Thanh Đa
        (10.8285, 106.7335),  # Linh Đông / đối diện Bình Quới
        (10.8315, 106.7240),  # Hiệp Bình Chánh (đông)
        (10.8300, 106.7145),  # Hiệp Bình Chánh (nam)
        (10.8275, 106.7080),  # Cầu Bình Triệu
        (10.8420, 106.7085),  # Hiệp Bình Phước (tây)
        (10.8580, 106.7120),  # Sông Sài Gòn (Vĩnh Phú)
        (10.8750, 106.7150),  # Bình Chiểu (tây bắc)
        (10.8880, 106.7220),  # Giáp Bình Dương (tây bắc)
        (10.8880, 106.7650),  # Giáp Dĩ An (bắc)
        (10.8800, 106.8050),  # Khu ĐHQG / Suối Tiên
        (10.8920, 106.8350),  # Long Bình (đông bắc)
        (10.8650, 106.8550),  # Sông Đồng Nai (đông bắc)
        (10.8250, 106.8580),  # Long Phước (đông)
        (10.7850, 106.8500),  # Long Trường / Phú Hữu (đông nam)
        (10.7550, 106.8150),  # Sông Đồng Nai (Cát Lái đông)
        (10.7450, 106.7850),  # Cát Lái (nam)
    ),
}


def _strip_vietnamese_accents(text: str) -> str:
    """Bỏ dấu tiếng Việt (gồm cả đ/Đ) và chuyển về chữ thường."""
    replaced = text.replace("đ", "d").replace("Đ", "D")
    decomposed = unicodedata.normalize("NFKD", replaced)
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch)).lower()


def normalize_name(text: str | None) -> str:
    """Chuẩn hóa tên: bỏ dấu, chữ thường, bỏ ký tự đặc biệt, gộp khoảng trắng."""
    if not text:
        return ""
    no_accents = _strip_vietnamese_accents(str(text))
    cleaned = re.sub(r"[^a-z0-9\s]", " ", no_accents)
    return re.sub(r"\s+", " ", cleaned).strip()


def slugify(name: str) -> str:
    """Chuyển tên địa điểm thành slug dùng chung cho thư mục cache."""
    return normalize_name(name).replace(" ", "-")


def extract_district(address: str | None) -> str | None:
    """Gán tên quận chuẩn TP.HCM từ chuỗi địa chỉ (hỗ trợ có dấu và không dấu).

    Ví dụ:
        - "200 Nguyễn Thị Minh Khai, Quận 3" -> "Quận 3"
        - "Phường Thảo Điền, Thủ Đức" -> "Thủ Đức"
        - "Quan 7" -> "Quận 7"
        - Không khớp quận nào -> None

    Khi chuỗi có nhiều khớp (ví dụ tên đường trùng tên quận khác), ưu tiên khớp nằm
    gần cuối địa chỉ nhất vì tên quận/TP thường đứng sau số nhà và phường.
    """
    if not address:
        return None

    normalized = _strip_vietnamese_accents(str(address))
    # Gom khoảng trắng quanh phân cách để regex ổn định
    normalized = re.sub(r"[\t\r\n]+", " ", normalized)

    matches: list[tuple[int, str]] = []
    for m in _NAMED_DISTRICT_RE.finditer(normalized):
        matches.append((m.start(), _NAMED_DISTRICTS[m.group(1)]))

    for pattern in _NUMBERED_DISTRICT_PATTERNS:
        for m in pattern.finditer(normalized):
            num = int(m.group(1))
            matches.append((m.start(), f"Quận {num}"))

    if not matches:
        return None
    matches.sort(key=lambda item: item[0])
    return matches[-1][1]


Point = tuple[float, float]
Ring = tuple[Point, ...]
PolygonRings = tuple[Ring, ...]
MultiPolygonRings = tuple[PolygonRings, ...]


def _point_in_polygon(
    lat: float,
    lng: float,
    polygon: Sequence[tuple[float, float]],
) -> bool:
    """Kiểm tra điểm ``(lat, lng)`` có nằm trong đa giác bằng thuật toán ray-casting."""
    n = len(polygon)
    if n < 3:
        return False
    inside = False
    j = n - 1
    for i in range(n):
        yi, xi = polygon[i]
        yj, xj = polygon[j]
        if ((yi > lat) != (yj > lat)) and (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi):
            inside = not inside
        j = i
    return inside


def _point_in_polygon_with_holes(
    lat: float,
    lng: float,
    rings: Sequence[Sequence[tuple[float, float]]],
) -> bool:
    """Kiểm tra điểm nằm trong vòng ngoài (``rings[0]``) và ngoài mọi vòng lỗ (``rings[1:]``)."""
    if not rings or not _point_in_polygon(lat, lng, rings[0]):
        return False
    return not any(_point_in_polygon(lat, lng, hole) for hole in rings[1:])


def _point_in_geometry(lat: float, lng: float, geometry: Any) -> bool:
    """Kiểm tra điểm thuộc 1 trong 3 dạng: Ring, Polygon (kèm lỗ), hoặc MultiPolygon."""
    if not geometry:
        return False
    first = geometry[0]
    if not first:
        return False
    if isinstance(first[0], (int, float)):
        return _point_in_polygon(lat, lng, geometry)
    first_inner = first[0]
    if first_inner and isinstance(first_inner[0], (int, float)):
        return _point_in_polygon_with_holes(lat, lng, geometry)
    return any(_point_in_polygon_with_holes(lat, lng, poly) for poly in geometry)


def _parse_geojson_ring(coords: Sequence[Sequence[float]], source: Path) -> Ring:
    """Chuyển vòng tọa độ GeoJSON ``[lng, lat]`` sang tuple ``(lat, lng)``."""
    ring = tuple((float(point[1]), float(point[0])) for point in coords)
    if len(ring) < 3:
        raise ValueError(f"Vòng polygon có ít hơn 3 đỉnh trong {source}")
    return ring


def _parse_geojson_polygon(
    polygon_coords: Sequence[Sequence[Sequence[float]]],
    source: Path,
) -> PolygonRings:
    """Chuyển tọa độ một GeoJSON Polygon ``[outer, *holes]`` sang ``PolygonRings``."""
    if not polygon_coords:
        raise ValueError(f"Polygon rỗng trong {source}")
    return tuple(_parse_geojson_ring(ring, source) for ring in polygon_coords)


def load_boundary_polygons(boundaries_dir: Path) -> dict[str, MultiPolygonRings]:
    """Đọc ranh giới polygon từ tất cả file ``*.json`` Nominatim trong ``boundaries_dir``.

    Hỗ trợ GeoJSON ``Polygon`` (gồm vòng ngoài và các vòng lỗ tùy chọn) và ``MultiPolygon``.
    Mỗi đỉnh GeoJSON ``[lng, lat]`` được đảo về ``(lat, lng)`` khớp với ``_point_in_polygon``.
    """
    directory = Path(boundaries_dir)
    if not directory.exists() or not directory.is_dir():
        raise FileNotFoundError(f"Không tìm thấy thư mục ranh giới: {directory}")

    json_files = sorted(directory.glob("*.json"))
    if not json_files:
        raise FileNotFoundError(f"Không có file *.json trong thư mục ranh giới: {directory}")

    boundaries: dict[str, MultiPolygonRings] = {}
    for json_file in json_files:
        raw = json.loads(json_file.read_text(encoding="utf-8"))
        if isinstance(raw, list):
            if not raw:
                raise ValueError(f"File ranh giới rỗng: {json_file}")
            entry = raw[0]
        elif isinstance(raw, Mapping):
            entry = raw
        else:
            raise ValueError(f"Định dạng JSON ranh giới không hợp lệ trong {json_file}")

        if not isinstance(entry, Mapping):
            raise ValueError(f"Phần tử ranh giới không phải object trong {json_file}")

        raw_name = str(entry.get("name") or "").strip()
        if not raw_name:
            raise ValueError(f"Thiếu trường 'name' trong {json_file}")
        district_name = canonicalize_district(raw_name)

        geojson = entry.get("geojson")
        if not isinstance(geojson, Mapping):
            raise ValueError(f"Thiếu trường 'geojson' hợp lệ trong {json_file}")

        geom_type = geojson.get("type")
        coordinates = geojson.get("coordinates")
        if not isinstance(coordinates, Sequence) or isinstance(coordinates, (str, bytes)):
            raise ValueError(f"Thiếu trường 'coordinates' hợp lệ trong {json_file}")

        if geom_type == "Polygon":
            parsed: MultiPolygonRings = (_parse_geojson_polygon(coordinates, json_file),)
        elif geom_type == "MultiPolygon":
            if not coordinates:
                raise ValueError(f"MultiPolygon rỗng trong {json_file}")
            parsed = tuple(_parse_geojson_polygon(poly, json_file) for poly in coordinates)
        else:
            raise ValueError(f"Kiểu GeoJSON không được hỗ trợ trong {json_file}: {geom_type!r}")

        if district_name in boundaries:
            boundaries[district_name] = (*boundaries[district_name], *parsed)
        else:
            boundaries[district_name] = parsed

    return boundaries


@lru_cache(maxsize=32)
def _load_boundary_polygons_cached(resolved_dir: Path) -> dict[str, MultiPolygonRings]:
    """Cache ranh giới polygon theo đường dẫn resolved để tra cứu nhanh hàng chục nghìn dòng."""
    return load_boundary_polygons(resolved_dir)


def district_of(
    lat: float,
    lng: float,
    *,
    polygons: Mapping[str, Any] | None = None,
    boundaries_dir: Path | None = None,
) -> str | None:
    """Trả về tên quận chứa tọa độ ``(lat, lng)`` bằng thuật toán ray-casting.

    Thứ tự ưu tiên nguồn đa giác: ``polygons`` -> ``boundaries_dir`` (có cache theo đường dẫn
    resolved) -> ``DISTRICT_POLYGONS`` mặc định. Trả ``None`` nếu tọa độ không hữu hạn hoặc
    không nằm trong đa giác nào (kể cả khi rơi vào vùng lỗ của polygon).
    """
    if not (math.isfinite(lat) and math.isfinite(lng)):
        return None

    if polygons is not None:
        active_polygons: Mapping[str, Any] = polygons
    elif boundaries_dir is not None:
        active_polygons = _load_boundary_polygons_cached(Path(boundaries_dir).resolve())
    else:
        active_polygons = DISTRICT_POLYGONS

    for district_name, geometry in active_polygons.items():
        if _point_in_geometry(lat, lng, geometry):
            return district_name
    return None


def detect_district_from_coords(lat: float, lng: float) -> str | None:
    """Nhận diện quận/TP mục tiêu TP.HCM từ tọa độ ``(lat, lng)`` bằng point-in-polygon.

    Trả về tên quận chuẩn trong ``DISTRICT_POLYGONS`` hoặc ``None`` nếu điểm nằm ngoài
    8 quận mục tiêu (hoặc tọa độ không hữu hạn).
    """
    return district_of(lat, lng)


def canonicalize_district(district: str) -> str:
    """Chuẩn hóa tên quận đầu vào CLI (vd 'Quan 7' -> 'Quận 7', 'TP. Thủ Đức' -> 'Thủ Đức')."""
    extracted = extract_district(district)
    return extracted if extracted is not None else district.strip()


def load_existing_places(hcmc_data_path: Path = HCMC_DATA_PATH) -> list[dict[str, Any]]:
    """Nạp danh sách ``PLACES`` từ ``server/app/db/hcmc_data.py`` bằng importlib (không cần DB)."""
    if not hcmc_data_path.exists():
        raise FileNotFoundError(f"Không tìm thấy dataset địa điểm: {hcmc_data_path}")
    spec = importlib.util.spec_from_file_location("hcmc_data_overture", hcmc_data_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Không thể nạp module từ {hcmc_data_path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    places = getattr(module, "PLACES", None)
    if places is None:
        raise RuntimeError(f"Module {hcmc_data_path} không có biến PLACES")
    return list(places)


def build_existing_name_set(places: Iterable[Mapping[str, Any]]) -> set[str]:
    """Tập tên đã chuẩn hóa (cả ``name`` lẫn ``name_vi``) để loại ứng viên trùng."""
    names: set[str] = set()
    for place in places:
        for key in ("name", "name_vi"):
            norm = normalize_name(place.get(key))
            if norm:
                names.add(norm)
    return names


def fetch_latest_release(
    catalog_url: str = STAC_CATALOG_URL,
    timeout: float = 30.0,
) -> str:
    """Đọc trường ``latest`` từ STAC catalog của Overture Maps."""
    with urlopen(catalog_url, timeout=timeout) as resp:  # noqa: S310
        payload = json.loads(resp.read().decode("utf-8"))
    release = str(payload.get("latest", "")).strip()
    if not release or not RELEASE_PATTERN.match(release):
        raise ValueError(f"Giá trị 'latest' không hợp lệ từ {catalog_url}: {release!r}")
    return release


def download_overture(
    output_path: Path = DEFAULT_PARQUET_PATH,
    *,
    force: bool = False,
    release: str | None = None,
    catalog_url: str = STAC_CATALOG_URL,
) -> Path:
    """Tải địa điểm Overture khung TP.HCM, in top 40 basic_category rồi lưu Parquet đã lọc."""
    if output_path.exists() and not force:
        print(
            f"Đã có file cache {output_path} — bỏ qua (dùng --force để tải lại).",
            flush=True,
        )
        return output_path

    try:
        import duckdb
    except ImportError as exc:
        raise RuntimeError(
            "Thiếu thư viện duckdb. Chạy bằng: uv run server/scripts/place_crawl/overture.py ..."
        ) from exc

    resolved_release = (release or "").strip() or fetch_latest_release(catalog_url)
    if not RELEASE_PATTERN.match(resolved_release):
        raise ValueError(f"Tên bản phát hành Overture không hợp lệ: {resolved_release!r}")

    s3_glob = OVERTURE_S3_TEMPLATE.format(release=resolved_release)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_suffix(".parquet.tmp")

    print(f"Đang đọc Overture release {resolved_release} từ S3 ({s3_glob})...", flush=True)
    con = duckdb.connect()
    try:
        con.execute("INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2';")
        con.execute(
            f"""
            CREATE TEMP TABLE hcmc_raw AS
            SELECT
                id,
                names.primary AS name,
                basic_category,
                confidence,
                bbox.ymin AS lat,
                bbox.xmin AS lng,
                addresses[1].freeform AS address,
                operating_status
            FROM read_parquet('{s3_glob}', hive_partitioning=1)
            WHERE bbox.xmin BETWEEN ? AND ?
              AND bbox.ymin BETWEEN ? AND ?
            """,
            [HCMC_LNG_MIN, HCMC_LNG_MAX, HCMC_LAT_MIN, HCMC_LAT_MAX],
        )

        total_raw = con.execute("SELECT COUNT(*) FROM hcmc_raw").fetchone()[0]
        top_rows = con.execute(
            """
            SELECT COALESCE(basic_category, '<NULL>') AS category, COUNT(*) AS cnt
            FROM hcmc_raw
            GROUP BY 1
            ORDER BY cnt DESC, category ASC
            LIMIT ?
            """,
            [TOP_CATEGORIES_LIMIT],
        ).fetchall()

        print(
            f"\nTổng địa điểm trong khung TP.HCM (trước khi lọc): {total_raw:,}",
            flush=True,
        )
        print(f"Top {TOP_CATEGORIES_LIMIT} basic_category phổ biến nhất:", flush=True)
        for rank, (cat_name, count) in enumerate(top_rows, start=1):
            marker = "*" if cat_name in DOWNLOAD_BASIC_CATEGORIES else " "
            print(f"  {rank:2d}. [{marker}] {cat_name:<38} {count:>8,}", flush=True)
        print("  (* = nằm trong danh sách lọc giả định DOWNLOAD_BASIC_CATEGORIES)\n", flush=True)

        placeholders = ", ".join("?" for _ in DOWNLOAD_BASIC_CATEGORIES)
        params: list[Any] = [*DOWNLOAD_BASIC_CATEGORIES, DOWNLOAD_MIN_CONFIDENCE]
        filtered_count = con.execute(
            f"""
            SELECT COUNT(*)
            FROM hcmc_raw
            WHERE basic_category IN ({placeholders})
              AND confidence >= ?
            """,
            params,
        ).fetchone()[0]

        escaped_tmp = str(tmp_path).replace("'", "''")
        con.execute(
            f"""
            COPY (
                SELECT id, name, basic_category, confidence, lat, lng, address, operating_status
                FROM hcmc_raw
                WHERE basic_category IN ({placeholders})
                  AND confidence >= ?
            ) TO '{escaped_tmp}' (FORMAT PARQUET)
            """,
            params,
        )
    finally:
        con.close()

    tmp_path.replace(output_path)
    print(
        f"Đã lưu {filtered_count:,} địa điểm (confidence >= {DOWNLOAD_MIN_CONFIDENCE}) "
        f"vào {output_path}.",
        flush=True,
    )
    return output_path


def read_parquet_rows(
    parquet_path: Path,
    *,
    basic_categories: Sequence[str],
    min_confidence: float = CANDIDATE_MIN_CONFIDENCE,
) -> list[dict[str, Any]]:
    """Đọc các dòng khớp category và confidence từ Parquet cache (chỉ import DuckDB tại đây)."""
    if not parquet_path.exists():
        raise FileNotFoundError(
            f"Không tìm thấy file cache Overture: {parquet_path}. "
            "Chạy lệnh `overture.py download` trước."
        )
    try:
        import duckdb
    except ImportError as exc:
        raise RuntimeError(
            "Thiếu thư viện duckdb. Chạy bằng: uv run server/scripts/place_crawl/overture.py ..."
        ) from exc

    placeholders = ", ".join("?" for _ in basic_categories)
    con = duckdb.connect()
    try:
        cursor = con.execute(
            f"""
            SELECT id, name, basic_category, confidence, lat, lng, address, operating_status
            FROM read_parquet(?)
            WHERE basic_category IN ({placeholders})
              AND confidence >= ?
            """,
            [str(parquet_path), *basic_categories, min_confidence],
        )
        columns = [desc[0] for desc in cursor.description]
        return [dict(zip(columns, row, strict=True)) for row in cursor.fetchall()]
    finally:
        con.close()


def filter_candidates(
    rows: Iterable[Mapping[str, Any]],
    *,
    district: str,
    category: str,
    existing_places: Iterable[Mapping[str, Any]],
    limit: int = 10,
    min_confidence: float = CANDIDATE_MIN_CONFIDENCE,
    boundaries_dir: Path | None = None,
    polygons: Mapping[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Lọc ứng viên thay thế theo quận, category, độ tin cậy, bỏ trùng tên và sắp xếp giảm dần."""
    if category not in CATEGORY_TO_OVERTURE:
        valid = ", ".join(sorted(CATEGORY_TO_OVERTURE))
        raise ValueError(f"Category không hợp lệ: {category!r}. Hợp lệ: {valid}")
    if limit < 0:
        raise ValueError(f"Giá trị --n phải >= 0, nhận: {limit}")

    use_polygon_only = polygons is not None or boundaries_dir is not None
    loaded_polygons: Mapping[str, Any] | None = None
    if polygons is not None:
        loaded_polygons = polygons
    elif boundaries_dir is not None:
        loaded_polygons = _load_boundary_polygons_cached(Path(boundaries_dir).resolve())

    target_district = canonicalize_district(district)
    allowed_basic = set(CATEGORY_TO_OVERTURE[category])
    existing_names = build_existing_name_set(existing_places)

    matched: list[tuple[float, str, dict[str, Any]]] = []
    for row in rows:
        raw_name = str(row.get("name") or "").strip()
        if not raw_name:
            continue

        basic_cat = str(row.get("basic_category") or "").strip()
        if basic_cat not in allowed_basic:
            continue

        raw_conf = row.get("confidence")
        if raw_conf is None:
            continue
        conf = float(raw_conf)
        if conf < min_confidence:
            continue

        op_status = str(row.get("operating_status") or "").strip().lower()
        if op_status in CLOSED_OPERATING_STATUSES:
            continue

        lat = row.get("lat")
        lng = row.get("lng")
        if lat is None or lng is None:
            continue
        lat_val = float(lat)
        lng_val = float(lng)

        address = str(row.get("address") or "").strip()
        if use_polygon_only:
            detected_district = district_of(lat_val, lng_val, polygons=loaded_polygons)
            address_district = None
        else:
            address_district = extract_district(address)
            if address_district is not None:
                detected_district = address_district
            else:
                detected_district = detect_district_from_coords(lat_val, lng_val)

        if detected_district != target_district:
            continue

        norm_name = normalize_name(raw_name)
        if not norm_name or norm_name in existing_names:
            continue

        output_address = address
        if not use_polygon_only and address_district is None:
            cleaned_address = address.rstrip(" ,")
            output_address = (
                f"{cleaned_address}, {target_district}" if cleaned_address else target_district
            )
        elif use_polygon_only and not output_address:
            output_address = target_district

        matched.append(
            (
                conf,
                norm_name,
                {
                    "name": raw_name,
                    "name_vi": raw_name,
                    "address": output_address,
                    "district": target_district,
                    "category": category,
                    "lat": f"{lat_val:.6f}",
                    "lng": f"{lng_val:.6f}",
                    "overture_id": str(row.get("id") or ""),
                    "confidence": f"{conf:.4f}",
                },
            )
        )

    matched.sort(key=lambda item: (-item[0], item[2]["name"]))

    results: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    for _, norm_name, record in matched:
        if norm_name in seen_names:
            continue
        seen_names.add(norm_name)
        results.append(record)
        if len(results) >= limit:
            break
    return results


def write_candidates_csv(
    candidates: Sequence[Mapping[str, Any]],
    output: Path | TextIO,
) -> None:
    """Ghi danh sách ứng viên ra CSV đúng định dạng cho ``crawl_gmaps.py --input``."""
    if isinstance(output, Path):
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=CANDIDATE_CSV_COLUMNS)
            writer.writeheader()
            writer.writerows(candidates)
        return

    writer = csv.DictWriter(output, fieldnames=CANDIDATE_CSV_COLUMNS)
    writer.writeheader()
    writer.writerows(candidates)


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    """Phân tích tham số dòng lệnh cho lệnh ``download`` và ``candidates``."""
    parser = argparse.ArgumentParser(
        description="Tải dữ liệu Overture Maps TP.HCM và lọc địa điểm ứng viên thay thế.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    dl = subparsers.add_parser(
        "download",
        help="Tải nơi trong khung TP.HCM từ Overture S3 và lưu cache Parquet.",
    )
    dl.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_PARQUET_PATH,
        help=f"Đường dẫn file Parquet đầu ra (mặc định: {DEFAULT_PARQUET_PATH}).",
    )
    dl.add_argument(
        "--force",
        action="store_true",
        help="Tải lại dù file cache Parquet đã tồn tại.",
    )
    dl.add_argument(
        "--release",
        default=None,
        help="Chỉ định bản phát hành Overture (mặc định lấy trường 'latest' từ STAC catalog).",
    )

    cand = subparsers.add_parser(
        "candidates",
        help="Lọc ứng viên thay thế từ file Parquet và xuất CSV cho crawl_gmaps.py --input.",
    )
    cand.add_argument(
        "--district",
        required=True,
        help='Tên quận cần tìm (vd "Quận 3", "Bình Thạnh", "Thủ Đức").',
    )
    cand.add_argument(
        "--category",
        required=True,
        choices=sorted(CATEGORY_TO_OVERTURE.keys()),
        help="Loại địa điểm theo chuẩn dự án.",
    )
    cand.add_argument(
        "--n",
        type=int,
        default=10,
        help="Số ứng viên tối đa cần lấy (mặc định: 10).",
    )
    cand.add_argument(
        "--parquet",
        type=Path,
        default=DEFAULT_PARQUET_PATH,
        help=f"Đường dẫn file Parquet cache (mặc định: {DEFAULT_PARQUET_PATH}).",
    )
    cand.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Đường dẫn file CSV đầu ra (bỏ trống để in trực tiếp ra stdout).",
    )
    cand.add_argument(
        "--min-confidence",
        type=float,
        default=CANDIDATE_MIN_CONFIDENCE,
        help=f"Ngưỡng confidence tối thiểu (mặc định: {CANDIDATE_MIN_CONFIDENCE}).",
    )
    cand.add_argument(
        "--hcmc-data",
        type=Path,
        default=HCMC_DATA_PATH,
        help=f"Đường dẫn file hcmc_data.py để loại tên trùng (mặc định: {HCMC_DATA_PATH}).",
    )
    cand.add_argument(
        "--boundaries-dir",
        type=Path,
        default=None,
        help=(
            "Thư mục chứa các file JSON ranh giới polygon Nominatim; khi truyền vào sẽ gán quận "
            "hoàn toàn theo tọa độ (bỏ qua tên quận trong địa chỉ)."
        ),
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    """Điểm vào CLI cho công cụ Overture."""
    args = parse_args(argv)
    if args.command == "download":
        download_overture(output_path=args.output, force=args.force, release=args.release)
        return 0

    if args.command == "candidates":
        basic_cats = CATEGORY_TO_OVERTURE[args.category]
        raw_rows = read_parquet_rows(
            args.parquet,
            basic_categories=basic_cats,
            min_confidence=args.min_confidence,
        )
        existing_places = load_existing_places(args.hcmc_data)
        selected = filter_candidates(
            raw_rows,
            district=args.district,
            category=args.category,
            existing_places=existing_places,
            limit=args.n,
            min_confidence=args.min_confidence,
            boundaries_dir=args.boundaries_dir,
        )
        if args.output is not None:
            write_candidates_csv(selected, args.output)
            print(
                f"Đã ghi {len(selected)} ứng viên ({args.district}, {args.category}) "
                f"vào {args.output}.",
                file=sys.stderr,
            )
        else:
            write_candidates_csv(selected, sys.stdout)
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())

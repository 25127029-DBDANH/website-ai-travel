# /// script
# requires-python = ">=3.11"
# dependencies = ["yt-dlp>=2025.1"]
# ///
"""Trích ứng viên địa điểm (ăn vặt, vui chơi, giải trí, TTTM, chợ đêm) từ YouTube cho 5 quận.

Chỉ lấy metadata + mô tả + phụ đề tiếng Việt (không tải video), cache vào
``server/scripts/.cache/youtube/<video_id>.json`` để chạy lại với ``--offline``.
Xuất CSV theo hợp đồng chung với ``discover.py`` (T-132).

Cách chạy:
    uv run server/scripts/place_crawl/youtube_candidates.py --per-query 5
    uv run server/scripts/place_crawl/youtube_candidates.py \
        --query "ăn vặt quận 10" --query "khu vui chơi quận 11" --per-query 3
    uv run server/scripts/place_crawl/youtube_candidates.py --offline
"""

from __future__ import annotations

import argparse
import csv
import json
import random
import re
import sys
import tempfile
import time
import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_CACHE_DIR = REPO_ROOT / "server" / "scripts" / ".cache" / "youtube"
DEFAULT_OUTPUT_CSV = DEFAULT_CACHE_DIR / "candidates_youtube.csv"

BLOCKED_EXIT_CODE = 2

# Ngưỡng lọc video mặc định (hằng dễ chỉnh)
DEFAULT_PER_QUERY = 5
MAX_VIDEO_AGE_MONTHS = 24
MIN_VIEW_COUNT = 10_000
MIN_SLEEP_SECONDS = 2.0
MAX_SLEEP_SECONDS = 5.0

# Giới hạn độ dài cho dữ liệu ngoài không tin cậy (security-review)
MAX_TITLE_CHARS = 300
MAX_DESCRIPTION_CHARS = 50_000
MAX_SUBTITLE_CHARS = 200_000
MAX_LINE_CHARS = 1_000
MAX_NAME_CHARS = 100
MAX_ADDRESS_CHARS = 200
MAX_EVIDENCE_CHARS = 120

ALLOWED_YOUTUBE_HOSTS = frozenset(
    {
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "youtu.be",
    }
)
VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,20}$")

# 5 quận duy nhất được phép giữ
ALLOWED_DISTRICTS: tuple[str, ...] = (
    "Quận 1",
    "Quận 3",
    "Quận 5",
    "Quận 10",
    "Quận 11",
)

# Hợp đồng CSV chung với T-132 (discover.py)
CANDIDATE_CSV_COLUMNS: tuple[str, ...] = (
    "name",
    "name_vi",
    "address",
    "district",
    "category",
    "lat",
    "lng",
    "group",
    "tags",
    "source",
    "source_url",
    "evidence",
    "rating",
    "review_count",
)


@dataclass(frozen=True)
class GroupSpec:
    name: str
    category: str
    base_tags: tuple[str, ...]
    query_templates: tuple[str, ...]


# Nhóm nhu cầu khớp T-132 và INTEREST_DEFINITIONS trong server/app/services/interests.py
GROUP_SPECS: dict[str, GroupSpec] = {
    "an_vat": GroupSpec(
        name="an_vat",
        category="food",
        base_tags=("ăn vặt", "vỉa hè", "bình dân"),
        query_templates=(
            "ăn vặt {district}",
            "quán ốc {district}",
            "đồ ăn đường phố {district}",
        ),
    ),
    "khu_vui_choi": GroupSpec(
        name="khu_vui_choi",
        category="entertainment",
        base_tags=("vui chơi", "gia đình", "giới trẻ"),
        query_templates=("khu vui chơi {district}",),
    ),
    "giai_tri": GroupSpec(
        name="giai_tri",
        category="entertainment",
        base_tags=("vui chơi", "buổi tối", "giới trẻ", "dạo phố"),
        query_templates=("địa điểm vui chơi giải trí {district}",),
    ),
    "tttm": GroupSpec(
        name="tttm",
        category="shopping",
        base_tags=("mua sắm", "vui chơi", "gia đình"),
        query_templates=("review trung tâm thương mại {district}",),
    ),
    "cho_dem": GroupSpec(
        name="cho_dem",
        category="shopping",
        base_tags=("chợ", "mua sắm", "ăn vặt", "buổi tối", "dạo phố", "giới trẻ"),
        query_templates=("chợ đêm {district}",),
    ),
}

# BẢNG THÔ (coarse lookup): ánh xạ tên đường/khu vực đặc trưng -> quận cho 5 quận.
# Lưu ý: đây là bảng thô tối giản phục vụ gán quận ứng viên; mọi địa điểm sẽ được
# xác minh lại tọa độ và địa chỉ trên Google Maps ở bước T-132/crawl_gmaps.py.
# Chỉ liệt kê các tuyến đường/địa danh đặc trưng rõ rệt cho 1 quận.
COARSE_STREET_TO_DISTRICT: dict[str, str] = {
    # Quận 1
    "bui vien": "Quận 1",
    "nguyen hue": "Quận 1",
    "le loi": "Quận 1",
    "dong khoi": "Quận 1",
    "ho tung mau": "Quận 1",
    "thu khoa huan": "Quận 1",
    "co bac": "Quận 1",
    "co giang": "Quận 1",
    "de tham": "Quận 1",
    "pham ngu lao": "Quận 1",
    "nguyen van binh": "Quận 1",
    "mac thi buoi": "Quận 1",
    "ngo duc ke": "Quận 1",
    "ton that thiep": "Quận 1",
    "ton that dam": "Quận 1",
    "ly tu trong": "Quận 1",
    "le thanh ton": "Quận 1",
    "thai van lung": "Quận 1",
    "nguyen thai hoc": "Quận 1",
    "tran quang khai": "Quận 1",
    "dinh tien hoang": "Quận 1",
    # Quận 3
    "vo van tan": "Quận 3",
    "ban co": "Quận 3",
    "nguyen thien thuat": "Quận 3",
    "nguyen thuong hien": "Quận 3",
    "ky dong": "Quận 3",
    "tu xuong": "Quận 3",
    "ngo thoi nhiem": "Quận 3",
    "tran quoc thao": "Quận 3",
    "ba huyen thanh quan": "Quận 3",
    "nguyen thong": "Quận 3",
    "vuon chuoi": "Quận 3",
    "cao thang": "Quận 3",
    "le quy don": "Quận 3",
    "pham ngoc thach": "Quận 3",
    # Quận 5
    "hai thuong lan ong": "Quận 5",
    "chau van liem": "Quận 5",
    "luong nhu hoc": "Quận 5",
    "tan da": "Quận 5",
    "tran phu": "Quận 5",
    "nguyen thoi trung": "Quận 5",
    "tran binh trong": "Quận 5",
    "bui huu nghia": "Quận 5",
    "nguyen an ninh": "Quận 5",
    "phan van tri": "Quận 5",
    "trieu quang phuc": "Quận 5",
    "vo van kiet": "Quận 5",
    # Quận 10
    "ho thi ky": "Quận 10",
    "su van hanh": "Quận 10",
    "thanh thai": "Quận 10",
    "ba hat": "Quận 10",
    "vinh vien": "Quận 10",
    "ngo gia tu": "Quận 10",
    "to hien thanh": "Quận 10",
    "hoa hao": "Quận 10",
    "nhat tao": "Quận 10",
    "nguyen tieu la": "Quận 10",
    "dao duy tu": "Quận 10",
    "ly thai to": "Quận 10",
    "cu xa bac hai": "Quận 10",
    "truong son": "Quận 10",
    # Quận 11
    "hoa binh": "Quận 11",
    "lanh binh thang": "Quận 11",
    "binh thoi": "Quận 11",
    "minh phung": "Quận 11",
    "ong ich khiem": "Quận 11",
    "ha ton quyen": "Quận 11",
    "han hai nguyen": "Quận 11",
    "tan khanh": "Quận 11",
    "tran quy": "Quận 11",
    "nguyen chi thanh": "Quận 11",
    "le dai hanh": "Quận 11",
    "tan phuoc": "Quận 11",
}

# BẢNG THÔ địa danh / TTTM / công viên đặc trưng -> quận (chỉ dùng cho resolve_district)
COARSE_LANDMARK_TO_DISTRICT: dict[str, str] = {
    "ben thanh": "Quận 1",
    "takashimaya": "Quận 1",
    "vincom dong khoi": "Quận 1",
    "saigon centre": "Quận 1",
    "nowzone": "Quận 1",
    "ho con rua": "Quận 3",
    "cho lon": "Quận 5",
    "an dong": "Quận 5",
    "hung vuong plaza": "Quận 5",
    "the garden mall": "Quận 5",
    "van hanh mall": "Quận 10",
    "cho ho thi ky": "Quận 10",
    "cong vien le thi rieng": "Quận 10",
    "dam sen": "Quận 11",
    "cong vien van hoa dam sen": "Quận 11",
    "cong vien nuoc dam sen": "Quận 11",
    "lotte mart le dai hanh": "Quận 11",
    "parkson flemington": "Quận 11",
}

# Đường đi qua nhiều quận trong nhóm 5 quận: chỉ gán khi có ngữ cảnh quận (từ tiêu đề/truy vấn)
# trùng một trong các quận đường đó đi qua; không thì bỏ vì không chắc quận.
AMBIGUOUS_STREET_DISTRICTS: dict[str, tuple[str, ...]] = {
    "3 thang 2": ("Quận 10", "Quận 11"),
    "ba thang hai": ("Quận 10", "Quận 11"),
    "nguyen trai": ("Quận 1", "Quận 5"),
    "tran hung dao": ("Quận 1", "Quận 5"),
    "nguyen tri phuong": ("Quận 5", "Quận 10"),
    "cach mang thang 8": ("Quận 1", "Quận 3", "Quận 10"),
    "cach mang thang tam": ("Quận 1", "Quận 3", "Quận 10"),
    "nguyen dinh chieu": ("Quận 1", "Quận 3"),
    "nguyen thi minh khai": ("Quận 1", "Quận 3"),
    "hai ba trung": ("Quận 1", "Quận 3"),
    "pasteur": ("Quận 1", "Quận 3"),
    "nam ky khoi nghia": ("Quận 1", "Quận 3"),
    "dien bien phu": ("Quận 1", "Quận 3", "Quận 10"),
    "ly thuong kiet": ("Quận 5", "Quận 10", "Quận 11"),
    "hong bang": ("Quận 5", "Quận 11"),
    "hung vuong": ("Quận 5", "Quận 10"),
    "le hong phong": ("Quận 5", "Quận 10"),
    "nguyen van cu": ("Quận 1", "Quận 5"),
    "pho co dieu": ("Quận 5", "Quận 11"),
    "an duong vuong": ("Quận 5",),
    "nguyen du": ("Quận 1",),
    "le van sy": ("Quận 3",),
}

# Quận/khu vực NGOÀI 5 quận (nếu xuất hiện rõ trong địa chỉ thì loại ngay)
OTHER_DISTRICT_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"(?<!\w)(?:quan|q\.?)\s*(?:2|4|6|7|8|9|12)(?!\d)", re.IGNORECASE),
    re.compile(
        r"(?<!\w)(?:binh thanh|tan binh|tan phu|phu nhuan|go vap|thu duc|binh tan|"
        r"nha be|hoc mon|cu chi|binh chanh|can gio|ha noi|da nang|da lat|can tho|"
        r"vung tau|nha trang|bien hoa|binh duong)(?!\w)",
        re.IGNORECASE,
    ),
)

ALLOWED_DISTRICT_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"(?<!\w)(?:quan|q\.?)\s*11(?!\d)", re.IGNORECASE), "Quận 11"),
    (re.compile(r"(?<!\w)(?:quan|q\.?)\s*10(?!\d)", re.IGNORECASE), "Quận 10"),
    (re.compile(r"(?<!\w)(?:quan|q\.?)\s*5(?!\d)", re.IGNORECASE), "Quận 5"),
    (re.compile(r"(?<!\w)(?:quan|q\.?)\s*3(?!\d)", re.IGNORECASE), "Quận 3"),
    (re.compile(r"(?<!\w)(?:quan|q\.?)\s*1(?!\d)", re.IGNORECASE), "Quận 1"),
)

# Mẫu phát hiện lỗi bị chặn / 429 / yêu cầu đăng nhập từ YouTube hoặc yt-dlp
BLOCK_ERROR_MARKERS: tuple[str, ...] = (
    "http error 429",
    "too many requests",
    "sign in to confirm",
    "confirm you're not a bot",
    "confirm you\u2019re not a bot",
    "login required",
    "please sign in",
    "captcha",
    "rate limit",
    "429",
)

# Tag mở rộng theo từ khóa (tất cả khớp với server/app/services/interests.py)
KEYWORD_TAGS: tuple[tuple[str, tuple[str, ...]], ...] = (
    (" oc ", ("ốc",)),
    ("quan oc", ("ốc",)),
    ("hai san", ("hải sản",)),
    (" hau ", ("hải sản",)),
    ("nuong", ("nướng",)),
    ("xien", ("nướng", "ăn vặt")),
    ("banh mi ", ("bánh mì",)),
    ("hu tieu", ("hủ tiếu",)),
    (" pho ", ("phở",)),
    ("banh trang", ("ăn vặt", "vỉa hè")),
    ("pha lau", ("ăn vặt", "vỉa hè", "bình dân")),
    ("bot chien", ("ăn vặt", "vỉa hè", "bình dân")),
    (" che ", ("ăn vặt", "bình dân")),
    ("sui cao", ("Chợ Lớn", "người Hoa", "đặc sản")),
    ("dimsum", ("Chợ Lớn", "người Hoa")),
    ("cho lon", ("Chợ Lớn", "người Hoa")),
    ("cho dem", ("chợ", "buổi tối", "dạo phố", "giới trẻ")),
    ("buoi toi", ("buổi tối",)),
    ("ve dem", ("buổi tối",)),
    ("cong vien", ("công viên", "vui chơi", "gia đình")),
    ("dam sen", ("công viên", "vui chơi", "gia đình")),
    ("mall", ("mua sắm", "gia đình")),
    ("trung tam thuong mai", ("mua sắm", "gia đình")),
    ("lau doi", ("lâu đời",)),
    ("gia truyen", ("gia truyền",)),
    ("dac san", ("đặc sản",)),
)

# Các dòng mô tả không phải quán (mạng xã hội, liên hệ, bản quyền...)
NON_PLACE_LINE_RE = re.compile(
    r"(?:https?://|www\.|facebook\.com|instagram\.com|tiktok\.com|youtube\.com|gmail\.com|"
    r"^\s*(?:@|#|subscribe|đăng\s*ký\s*kênh|dang\s*ky\s*kenh|liên\s*hệ|lien\s*he|"
    r"contact|business|email|copyright|bản\s*quyền|ban\s*quyen|music\s*[:\-]|"
    r"nhạc\s*nền|nhac\s*nen|camera\s*[:\-]|thiết\s*bị|thiet\s*bi|hotline\s*[:\-]|"
    r"zalo\s*[:\-]|sđt\s*[:\-]|sdt\s*[:\-]))",
    re.IGNORECASE,
)

# Tiền tố đánh số / timestamp / emoji đầu dòng mô tả (tách phẳng để tránh ReDoS)
LEADING_SYMBOLS_RE = re.compile(r"^[\s\-•*+>=@#📍📌🏠🗺️🔥✨⭐👉🍜🍲🍢🍡🧋🎡🎢🎬🛍️]+")
LEADING_TIMESTAMP_RE = re.compile(r"^\d{1,2}:\d{2}(?::\d{2})?[\s\-–—:|.]*")
LEADING_INDEX_RE = re.compile(r"^\d{1,2}[.)]\s+")

EXPLICIT_ADDR_WORD_RE = re.compile(
    r"^[\s\-•*+>=📍📌🏠🗺️]*"
    r"(?:địa\s*chỉ|dia\s*chi|đc|dc|address|chi\s*nhánh|cơ\s*sở)\s*[:：\-]?\s*",
    re.IGNORECASE,
)

LEADING_PIN_EMOJI_RE = re.compile(r"^[\s\-•*+>]*[📍📌🏠🗺️]")

ADDRESS_LABEL_RE = re.compile(
    r"(?:📍|📌|🏠|🗺️|\b(?:địa\s*chỉ|dia\s*chi|đc|dc|address|chi\s*nhánh|cơ\s*sở)\s*[:：\-]?)",
    re.IGNORECASE,
)

# Số nhà + tên đường (vd: 212B/C79 Nguyễn Trãi, Số 3 Hòa Bình, Hẻm 57 Hồ Thị Kỷ)
# Tránh khớp nhầm số quận/phường/năm/top (vd: "Quận 11 Sài Gòn", "Top 30 món", "2025 Best")
STREET_ADDRESS_RE = re.compile(
    r"(?<!quận\s)(?<!quan\s)(?<!phường\s)(?<!phuong\s)(?<!top\s)(?<!năm\s)(?<!tháng\s)(?<!ngày\s)"
    r"(?:"
    r"(?:số\s+|hẻm\s+|ngõ\s+|lô\s+[A-Z0-9]+\s+)?"
    r"(?<![A-Za-zÀ-ỹĐ0-9/])\d{1,4}[A-Za-z]?(?:-\d{1,4})?(?:/[A-Za-z]?\d{1,4}[A-Za-z]?){0,3}"
    r"\s+(?!sài\s*gòn|sai\s*gon|tphcm|tp\.?\s*hcm|hcm|việt\s*nam|viet\s*nam|"
    r"món|mon|quán|quan|ngàn|nghin|nghìn|triệu|đồng|giờ|phút|giây|năm|tháng|ngày|best\b|top\b)"
    r"(?:đ\.?\s+|đường\s+)?[A-ZÀ-ỹĐa-zà-ỹđ][A-Za-zÀ-ỹĐà-ỹđ0-9.\s]{2,55}"
    r")",
    re.IGNORECASE,
)

# Tách tên quán và địa chỉ trên cùng 1 dòng: "Quán A - 123 Đường B, Q.10" hoặc "Quán A: 123 Đường B"
INLINE_SPLIT_RE = re.compile(r"\s*(?:[-–—|•]|:\s+|📍\s*|📌\s*)\s*")

# Mẫu phụ đề nói: "quán <tên> ... ở số <địa chỉ>" hoặc "tiệm <tên>, địa chỉ <tên đường>"
SUBTITLE_PLACE_ADDRESS_RE = re.compile(
    r"\b(?P<kind>quán|tiệm|xe|gánh|chợ\s*đêm|khu\s*vui\s*chơi|công\s*viên|"
    r"trung\s*tâm\s*thương\s*mại)\s+"
    r"(?P<name>[A-Za-zÀ-ỹĐà-ỹđ0-9'\s]{2,45}?)"
    r"[\s,]+(?:nằm\s+)?(?:ở|tại|địa\s*chỉ(?:\s*là)?)\s+"
    r"(?P<addr>(?:số\s+|hẻm\s+|đường\s+)?[0-9A-Za-zÀ-ỹĐà-ỹđ/.,\s]{4,90})",
    re.IGNORECASE,
)

# Mẫu phụ đề độc lập có địa chỉ rõ ràng sau "ở số ..." / "địa chỉ ..."
SUBTITLE_ADDR_ONLY_RE = re.compile(
    r"(?:nằm\s+)?(?:ở|tại|địa\s*chỉ(?:\s*là)?)\s+"
    r"(?P<addr>(?:số\s+|hẻm\s+)?\d{1,4}[A-Za-z]?(?:/\d{1,4}[A-Za-z]?)?"
    r"\s+(?:đường\s+)?[A-Za-zÀ-ỹĐà-ỹđ0-9.,\s]{3,75})",
    re.IGNORECASE,
)

# Mẫu tên quán trước cụm địa chỉ trong phụ đề
SUBTITLE_PRECEDING_PLACE_RE = re.compile(
    r"\b(?P<full>(?:quán|tiệm|xe|gánh|chợ\s*đêm|khu\s*vui\s*chơi|công\s*viên|"
    r"trung\s*tâm\s*thương\s*mại)\s+[A-Za-zÀ-ỹĐà-ỹđ0-9'\s]{2,40})$",
    re.IGNORECASE,
)

GENERIC_NAME_STOPWORDS = frozenset(
    {
        "an vat",
        "quan an",
        "quan ngon",
        "dia chi",
        "chi nhanh",
        "co so",
        "menu",
        "gia ca",
        "gio mo cua",
        "thoi gian",
        "review",
        "video",
        "vlog",
        "hom nay",
        "sai gon",
        "tp hcm",
        "tphcm",
        "ho chi minh",
        "quan 1",
        "quan 3",
        "quan 5",
        "quan 10",
        "quan 11",
        "quan nay",
        "cho nay",
        "noi nay",
        "o day",
    }
)

FILLER_TAIL_RE = re.compile(
    r"\b(?:này|đây|đó|nha|nhé|nghen|luôn|rất\s+ngon|siêu\s+ngon|cực\s+ngon|"
    r"cực\s+kỳ|rất\s+đông|nổi\s+tiếng|ngon\s+lắm|ngon\s+nhất|mọi\s+người|"
    r"các\s+bạn|giá\s+chỉ|mở\s+cửa|từ\s+\d+h).*$",
    re.IGNORECASE,
)

VTT_TIMESTAMP_RE = re.compile(
    r"^\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}"
)
VTT_TAG_RE = re.compile(r"<[^>]+>")


class BlockedError(RuntimeError):
    """YouTube chặn truy cập (429 / yêu cầu đăng nhập / xác minh bot)."""


@dataclass
class QueryTask:
    query: str
    group: str
    district_hint: str | None


@dataclass
class RawCandidate:
    name: str
    address: str
    district: str
    category: str
    group: str
    tags: list[str]
    video_id: str
    source_url: str
    snippet: str
    view_count: int = 0


@dataclass
class MergedCandidate:
    name: str
    address: str
    district: str
    category: str
    group: str
    tags: list[str]
    source_url: str
    video_ids: list[str] = field(default_factory=list)
    snippet: str = ""
    best_views: int = 0


def fold_vi(text: str) -> str:
    """Chuyển tiếng Việt về chữ thường không dấu để đối chiếu."""
    replaced = text.casefold().replace("đ", "d")
    decomposed = unicodedata.normalize("NFD", replaced)
    plain = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", plain).strip()


def sanitize_text(text: Any, max_len: int) -> str:
    """Làm sạch và giới hạn độ dài chuỗi từ nguồn ngoài."""
    if not isinstance(text, str):
        return ""
    cleaned = text[:max_len].replace("\r\n", "\n").replace("\r", "\n")
    cleaned = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", cleaned)
    return cleaned


def sanitize_csv_cell(text: str, max_len: int) -> str:
    """Làm sạch ô CSV: một dòng, cắt độ dài, tránh ký tự kích hoạt công thức Excel."""
    single_line = re.sub(r"\s+", " ", sanitize_text(text, max_len * 2)).strip()
    single_line = single_line.lstrip("=+-@\t")
    return single_line[:max_len].strip()


def validate_video_id(video_id: Any) -> str | None:
    if not isinstance(video_id, str):
        return None
    vid = video_id.strip()
    if not VIDEO_ID_RE.match(vid):
        return None
    return vid


def validate_youtube_url(url: Any, fallback_video_id: str | None = None) -> str | None:
    """Chỉ chấp nhận URL https thuộc youtube.com / youtu.be; chuẩn hoá về watch?v=."""
    if isinstance(url, str) and url.strip():
        raw = url.strip()[:300]
        parsed = urlparse(raw)
        if parsed.scheme == "https" and not parsed.username and not parsed.password:
            host = (parsed.hostname or "").casefold()
            if host in ALLOWED_YOUTUBE_HOSTS:
                if fallback_video_id and validate_video_id(fallback_video_id):
                    return f"https://www.youtube.com/watch?v={fallback_video_id}"
                if host == "youtu.be":
                    vid = validate_video_id(parsed.path.lstrip("/").split("/")[0])
                    if vid:
                        return f"https://www.youtube.com/watch?v={vid}"
                if parsed.path == "/watch":
                    for part in parsed.query.split("&"):
                        if part.startswith("v="):
                            vid = validate_video_id(part[2:])
                            if vid:
                                return f"https://www.youtube.com/watch?v={vid}"
                if parsed.path.startswith("/shorts/"):
                    parts = parsed.path.split("/")
                    vid = validate_video_id(parts[2]) if len(parts) >= 3 else None
                    if vid:
                        return f"https://www.youtube.com/watch?v={vid}"
        return None
    if fallback_video_id and validate_video_id(fallback_video_id):
        return f"https://www.youtube.com/watch?v={fallback_video_id}"
    return None


def is_block_error(message: str) -> bool:
    lowered = message.casefold()
    return any(marker in lowered for marker in BLOCK_ERROR_MARKERS)


def build_query_matrix(
    groups: Sequence[str] | None = None,
    districts: Sequence[str] | None = None,
) -> list[QueryTask]:
    """Tạo ma trận truy vấn (nhóm × 5 quận)."""
    chosen_groups = list(groups) if groups else list(GROUP_SPECS.keys())
    chosen_districts = list(districts) if districts else list(ALLOWED_DISTRICTS)

    tasks: list[QueryTask] = []
    for group_name in chosen_groups:
        spec = GROUP_SPECS.get(group_name)
        if spec is None:
            raise ValueError(f"Nhóm không hợp lệ: {group_name}")
        for district in chosen_districts:
            if district not in ALLOWED_DISTRICTS:
                raise ValueError(f"Quận không thuộc 5 quận cho phép: {district}")
            for template in spec.query_templates:
                tasks.append(
                    QueryTask(
                        query=template.format(district=district.lower()),
                        group=spec.name,
                        district_hint=district,
                    )
                )
    return tasks


def infer_query_task(query: str) -> QueryTask:
    """Suy ra nhóm và quận gợi ý từ chuỗi truy vấn tùy chỉnh."""
    folded = fold_vi(query)
    district_hint = extract_explicit_allowed_district(query)
    if any(k in folded for k in ("trung tam thuong mai", "tttm", "mall")):
        group = "tttm"
    elif "cho dem" in folded:
        group = "cho_dem"
    elif any(k in folded for k in ("khu vui choi", "cong vien", "bowling", "escape", "patin")):
        group = "khu_vui_choi"
    elif any(k in folded for k in ("giai tri", "rap phim", "pho dem", "pho di bo", "san khau")):
        group = "giai_tri"
    else:
        group = "an_vat"
    return QueryTask(query=query.strip(), group=group, district_hint=district_hint)


def extract_explicit_allowed_district(text: str) -> str | None:
    """Trích quận rõ ràng từ text. Nếu thấy quận ngoài 5 quận thì trả về None."""
    folded = fold_vi(text)
    if not folded:
        return None
    for pat in OTHER_DISTRICT_PATTERNS:
        if pat.search(folded):
            return None
    for pat, district in ALLOWED_DISTRICT_PATTERNS:
        if pat.search(folded):
            return district
    return None


def has_disallowed_district(text: str) -> bool:
    folded = fold_vi(text)
    return any(pat.search(folded) for pat in OTHER_DISTRICT_PATTERNS)


def resolve_district(
    address: str,
    name: str = "",
    context_district: str | None = None,
) -> str | None:
    """Gán quận từ địa chỉ hoặc bảng đường -> quận thô. Không chắc thì trả về None."""
    combined = f"{address} {name}".strip()
    if not combined:
        return None

    # 1. Nếu địa chỉ hoặc tên ghi rõ quận ngoài 5 quận -> loại ngay
    if has_disallowed_district(combined):
        return None

    # 2. Nếu ghi rõ 1 trong 5 quận -> lấy ngay
    explicit = extract_explicit_allowed_district(combined)
    if explicit is not None:
        return explicit

    # 3. Tra bảng đường & địa danh -> quận thô (chỉ các tuyến/địa danh đặc trưng 1 quận)
    folded_combined = f" {fold_vi(combined)} "
    coarse_all = {**COARSE_STREET_TO_DISTRICT, **COARSE_LANDMARK_TO_DISTRICT}
    # Ưu tiên cụm dài hơn trước để tránh khớp nhầm chuỗi con ngắn
    for key in sorted(coarse_all, key=len, reverse=True):
        if re.search(rf"(?<!\w){re.escape(key)}(?!\w)", folded_combined):
            return coarse_all[key]

    # 4. Đường đi qua nhiều quận trong 5 quận: chỉ chấp nhận nếu ngữ cảnh video khớp 1 quận
    if context_district in ALLOWED_DISTRICTS:
        for street in sorted(AMBIGUOUS_STREET_DISTRICTS, key=len, reverse=True):
            if re.search(rf"(?<!\w){re.escape(street)}(?!\w)", folded_combined):
                if context_district in AMBIGUOUS_STREET_DISTRICTS[street]:
                    return context_district

    # 5. Không chắc quận -> bỏ
    return None


def parse_upload_date(upload_date: Any) -> datetime | None:
    if not isinstance(upload_date, str):
        return None
    raw = upload_date.strip()
    if len(raw) != 8 or not raw.isdigit():
        return None
    try:
        return datetime.strptime(raw, "%Y%m%d").replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def passes_video_filter(
    metadata: Mapping[str, Any],
    *,
    now: datetime | None = None,
    max_age_months: int = MAX_VIDEO_AGE_MONTHS,
    min_views: int = MIN_VIEW_COUNT,
) -> bool:
    """Lọc video <= max_age_months gần đây và >= min_views lượt xem."""
    view_count = metadata.get("view_count")
    if not isinstance(view_count, (int, float)) or int(view_count) < min_views:
        return False

    upload_dt = parse_upload_date(metadata.get("upload_date"))
    if upload_dt is None:
        return False

    ref_now = now or datetime.now(timezone.utc)
    cutoff = ref_now - timedelta(days=max_age_months * 30)
    return upload_dt >= cutoff


def parse_vtt_to_text(vtt_content: str) -> str:
    """Chuyển phụ đề WebVTT (tự động hoặc thủ công) thành văn bản sạch, bỏ lặp dòng."""
    safe = sanitize_text(vtt_content, MAX_SUBTITLE_CHARS)
    if not safe:
        return ""

    lines: list[str] = []
    seen_recent: list[str] = []
    for raw_line in safe.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        upper = line.upper()
        if (
            upper.startswith("WEBVTT")
            or upper.startswith("KIND:")
            or upper.startswith("LANGUAGE:")
            or upper.startswith("NOTE")
            or line.isdigit()
            or VTT_TIMESTAMP_RE.match(line)
        ):
            continue
        cleaned = VTT_TAG_RE.sub("", line)
        cleaned = (
            cleaned.replace("&nbsp;", " ")
            .replace("&amp;", "&")
            .replace("&quot;", '"')
            .replace("&#39;", "'")
        )
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        if not cleaned:
            continue
        # Phụ đề tự động YouTube lặp lại dòng trước đó trong cue kế tiếp
        if seen_recent and cleaned == seen_recent[-1]:
            continue
        if seen_recent and seen_recent[-1].endswith(cleaned):
            continue
        if seen_recent and cleaned.startswith(seen_recent[-1]):
            lines[-1] = cleaned
            seen_recent[-1] = cleaned
            continue
        lines.append(cleaned)
        seen_recent.append(cleaned)
        if len(seen_recent) > 4:
            seen_recent.pop(0)
    return " ".join(lines)


def _strip_leading_prefix(text: str) -> str:
    """Bỏ tiền tố đánh số / timestamp / emoji đầu dòng theo thời gian tuyến tính O(n)."""
    cur = text
    for _ in range(5):
        updated = LEADING_SYMBOLS_RE.sub("", cur)
        updated = LEADING_TIMESTAMP_RE.sub("", updated)
        updated = LEADING_INDEX_RE.sub("", updated)
        if updated == cur:
            break
        cur = updated
    return cur.strip()


def _clean_place_name(raw_name: str) -> str:
    name = _strip_leading_prefix(raw_name)
    if "!" in name or "?" in name:
        return ""
    name = re.sub(r"^(?:tên\s*quán|địa\s*điểm|quán\s*số\s*\d+)\s*[:：\-]?\s*", "", name, flags=re.I)
    # Bỏ timestamp ở cuối tên (vd: "... 01:25:16" hoặc "(15H -22H)02:30:00")
    name = re.sub(r"(?:\s*\d{1,2}:\d{2}(?::\d{2})?)+\s*$", "", name)
    # Bỏ ghi chú trong ngoặc ở cuối nếu là giá / giờ mở cửa (vd: "(14H – HẾT)", "(15H30 -18H30)")
    name = re.sub(
        r"\s*\([^)]*(?:\d+\s*h\d*|\d+k|giờ|mở\s*cửa|địa\s*chỉ|hết\b)[^)]*\)\s*$",
        "",
        name,
        flags=re.I,
    )
    name = FILLER_TAIL_RE.sub("", name).strip()
    name = re.sub(r"[\s\-–—:|,.;/()]+$", "", name)
    name = re.sub(r"^[\s\-–—:|,.;/()]+", "", name)
    name = re.sub(r"\s+", " ", name).strip()
    if len(name) < 3 or len(name) > MAX_NAME_CHARS:
        return ""
    if NON_PLACE_LINE_RE.search(name):
        return ""
    folded = fold_vi(name)
    if folded in GENERIC_NAME_STOPWORDS:
        return ""
    # Loại tên chỉ toàn số hoặc ký hiệu
    if not re.search(r"[a-z]", folded):
        return ""
    return sanitize_csv_cell(name, MAX_NAME_CHARS)


def _clean_address(raw_addr: str) -> str:
    addr = ADDRESS_LABEL_RE.sub("", raw_addr).strip()
    addr = re.sub(r"^[\s\-–—:|,.;]+", "", addr)
    # Cắt phần giờ mở cửa / giá bán dính sau địa chỉ
    addr = re.sub(
        r"\s*(?:[|•]|(?:\b(?:giờ|mở\s*cửa|open|giá|menu|time|sđt|hotline)\b\s*[:：\-]?)).*$",
        "",
        addr,
        flags=re.IGNORECASE,
    )
    addr = re.sub(r"[\s\-–—:|,;]+$", "", addr)
    addr = re.sub(r"\s+", " ", addr).strip()
    return sanitize_csv_cell(addr, MAX_ADDRESS_CHARS)


def _looks_like_address(text: str) -> bool:
    if not text or len(text) < 5:
        return False
    if STREET_ADDRESS_RE.search(text):
        return True
    folded = f" {fold_vi(text)} "
    if extract_explicit_allowed_district(text) or has_disallowed_district(text):
        if any(w in folded for w in (" duong ", " hem ", " so ", " cho ", " chung cu ", " tang ")):
            return True
    for street in COARSE_STREET_TO_DISTRICT:
        if re.search(rf"(?<!\w){re.escape(street)}(?!\w)", folded):
            return True
    for street in AMBIGUOUS_STREET_DISTRICTS:
        if re.search(rf"(?<!\w){re.escape(street)}(?!\w)", folded):
            return True
    return False


def _infer_tags(group: str, name: str, text: str) -> list[str]:
    spec = GROUP_SPECS.get(group, GROUP_SPECS["an_vat"])
    tags: list[str] = list(spec.base_tags)
    folded = f" {fold_vi(f'{name} {text}')} "
    for keyword, extra_tags in KEYWORD_TAGS:
        if keyword in folded:
            for tag in extra_tags:
                if tag not in tags:
                    tags.append(tag)
    return tags


def _infer_group_for_candidate(default_group: str, name: str, snippet: str) -> tuple[str, str]:
    """Giữ nhóm theo truy vấn, chỉ điều chỉnh rõ ràng nếu tên là TTTM/chợ đêm/khu vui chơi."""
    folded = f" {fold_vi(f'{name} {snippet}')} "
    mall_keys = (" mall", "trung tam thuong mai", "takashimaya", "vincom", "plaza")
    if any(k in folded for k in mall_keys):
        return "tttm", GROUP_SPECS["tttm"].category
    if "cho dem" in folded:
        return "cho_dem", GROUP_SPECS["cho_dem"].category
    if any(k in folded for k in ("khu vui choi", "dam sen", "bowling", "escape room", "patin")):
        return "khu_vui_choi", GROUP_SPECS["khu_vui_choi"].category
    spec = GROUP_SPECS.get(default_group, GROUP_SPECS["an_vat"])
    return spec.name, spec.category


def _extract_title_place_fallback(title: str) -> str:
    """Trích tên địa điểm có thể có từ tiêu đề video review 1 nơi."""
    cleaned = sanitize_text(title, MAX_TITLE_CHARS)
    # Tách phần trước dấu ngăn cách phổ biến trong tiêu đề vlog
    for part in re.split(r"\s*[|•—–]\s*|\s+-\s+", cleaned):
        candidate = _clean_place_name(part)
        if candidate and not re.match(
            r"^(?:top\s+\d+|review|ăn\s+sập|food\s*tour|khám\s+phá|đi\s+ăn|tổng\s+hợp)\b",
            candidate,
            re.IGNORECASE,
        ):
            return candidate
    return ""


def extract_from_description(
    description: str,
    *,
    title: str,
    video_id: str,
    source_url: str,
    default_group: str,
    context_district: str | None,
    view_count: int = 0,
) -> list[RawCandidate]:
    """Trích ứng viên từ mô tả video (dòng 📍, Địa chỉ:, số nhà + tên đường)."""
    safe_desc = sanitize_text(description, MAX_DESCRIPTION_CHARS)
    if not safe_desc:
        return []

    raw_lines = [line.strip()[:MAX_LINE_CHARS] for line in safe_desc.splitlines()]
    candidates: list[RawCandidate] = []
    pending_name = ""

    for line in raw_lines:
        if not line or NON_PLACE_LINE_RE.search(line):
            if not line:
                pending_name = ""
            continue

        # Trường hợp 1: dòng bắt đầu bằng nhãn chữ "Địa chỉ: ...", "ĐC: ...", "Chi nhánh: ..."
        if EXPLICIT_ADDR_WORD_RE.match(line):
            addr_text = _clean_address(line)
            if addr_text and _looks_like_address(addr_text):
                name = pending_name or _extract_title_place_fallback(title)
                if name:
                    district = resolve_district(addr_text, name, context_district)
                    if district:
                        group, category = _infer_group_for_candidate(default_group, name, line)
                        tags = _infer_tags(group, name, f"{line} {title}")
                        candidates.append(
                            RawCandidate(
                                name=name,
                                address=addr_text,
                                district=district,
                                category=category,
                                group=group,
                                tags=tags,
                                video_id=video_id,
                                source_url=source_url,
                                snippet=sanitize_csv_cell(f"{name} - {addr_text}", 100),
                                view_count=view_count,
                            )
                        )
            pending_name = ""
            continue

        # Bỏ tiền tố số thứ tự / timestamp / emoji đầu dòng trước khi tách tên và địa chỉ
        had_pin_emoji = bool(LEADING_PIN_EMOJI_RE.match(line))
        body = _strip_leading_prefix(line)
        if not body:
            continue

        # Trường hợp 2: cùng 1 dòng chứa cả tên quán và địa chỉ ("Quán A - 123 Đường B, Q.10")
        if INLINE_SPLIT_RE.search(body):
            parts = INLINE_SPLIT_RE.split(body, maxsplit=1)
            if len(parts) == 2:
                left, right = parts[0].strip(), parts[1].strip()
                if _looks_like_address(right):
                    name = _clean_place_name(left)
                    addr_text = _clean_address(right)
                    if name and addr_text:
                        district = resolve_district(addr_text, name, context_district)
                        if district:
                            group, category = _infer_group_for_candidate(default_group, name, body)
                            tags = _infer_tags(group, name, f"{body} {title}")
                            candidates.append(
                                RawCandidate(
                                    name=name,
                                    address=addr_text,
                                    district=district,
                                    category=category,
                                    group=group,
                                    tags=tags,
                                    video_id=video_id,
                                    source_url=source_url,
                                    snippet=sanitize_csv_cell(body, 100),
                                    view_count=view_count,
                                )
                            )
                            pending_name = ""
                            continue

        # Trường hợp 3: dòng bắt đầu bằng 📍 nhưng chỉ chứa địa chỉ ("📍 277 Võ Văn Tần, Q3")
        if had_pin_emoji and _looks_like_address(body):
            addr_text = _clean_address(body)
            name = pending_name or _extract_title_place_fallback(title)
            if name and addr_text:
                district = resolve_district(addr_text, name, context_district)
                if district:
                    group, category = _infer_group_for_candidate(default_group, name, body)
                    tags = _infer_tags(group, name, f"{body} {title}")
                    candidates.append(
                        RawCandidate(
                            name=name,
                            address=addr_text,
                            district=district,
                            category=category,
                            group=group,
                            tags=tags,
                            video_id=video_id,
                            source_url=source_url,
                            snippet=sanitize_csv_cell(f"{name} - {addr_text}", 100),
                            view_count=view_count,
                        )
                    )
            pending_name = ""
            continue

        # Trường hợp 4: dạng "Quán X (123 Nguyễn Tri Phương, Q10)"
        paren_match = re.match(r"^(.{3,80}?)\s*\(([^()]{6,140})\)\s*$", body)
        if paren_match:
            left, inside = paren_match.group(1), paren_match.group(2)
            if _looks_like_address(inside):
                name = _clean_place_name(left)
                addr_text = _clean_address(inside)
                if name and addr_text:
                    district = resolve_district(addr_text, name, context_district)
                    if district:
                        group, category = _infer_group_for_candidate(default_group, name, body)
                        tags = _infer_tags(group, name, f"{body} {title}")
                        candidates.append(
                            RawCandidate(
                                name=name,
                                address=addr_text,
                                district=district,
                                category=category,
                                group=group,
                                tags=tags,
                                video_id=video_id,
                                source_url=source_url,
                                snippet=sanitize_csv_cell(body, 100),
                                view_count=view_count,
                            )
                        )
                        pending_name = ""
                        continue

        # Trường hợp 5: dòng là số nhà + đường không nhãn, đi ngay sau tên quán
        if pending_name and STREET_ADDRESS_RE.match(body):
            addr_text = _clean_address(body)
            district = resolve_district(addr_text, pending_name, context_district)
            if district:
                group, category = _infer_group_for_candidate(default_group, pending_name, body)
                tags = _infer_tags(group, pending_name, f"{body} {title}")
                candidates.append(
                    RawCandidate(
                        name=pending_name,
                        address=addr_text,
                        district=district,
                        category=category,
                        group=group,
                        tags=tags,
                        video_id=video_id,
                        source_url=source_url,
                        snippet=sanitize_csv_cell(f"{pending_name} - {addr_text}", 100),
                        view_count=view_count,
                    )
                )
                pending_name = ""
                continue

        # Nếu dòng trông giống tiêu đề tên quán (không phải số nhà), lưu làm pending_name
        maybe_name = _clean_place_name(body)
        if maybe_name and len(maybe_name) <= 65 and not STREET_ADDRESS_RE.match(body):
            pending_name = maybe_name
        else:
            pending_name = ""

    return candidates


def extract_from_subtitles(
    vtt_content: str,
    *,
    title: str,
    video_id: str,
    source_url: str,
    default_group: str,
    context_district: str | None,
    view_count: int = 0,
) -> list[RawCandidate]:
    """Trích ứng viên từ phụ đề VTT theo mẫu 'quán ... ở số ... đường ...'."""
    text = parse_vtt_to_text(vtt_content)
    if not text:
        return []

    candidates: list[RawCandidate] = []
    seen_spans: set[tuple[int, int]] = set()

    for match in SUBTITLE_PLACE_ADDRESS_RE.finditer(text):
        kind = match.group("kind").strip()
        raw_name = f"{kind} {match.group('name').strip()}"
        raw_addr = match.group("addr").strip()
        # Cắt phần địa chỉ tại dấu câu hoặc từ nối hội thoại
        raw_addr = re.split(
            r"(?:[.;!?]|\b(?:nha|nhé|luôn|rất|siêu|mọi người|các bạn|bán|mở cửa|giá|ngon)\b)",
            raw_addr,
            maxsplit=1,
            flags=re.IGNORECASE,
        )[0].strip()
        name = _clean_place_name(raw_name)
        addr_text = _clean_address(raw_addr)
        if not name or not addr_text or not _looks_like_address(addr_text):
            continue
        district = resolve_district(addr_text, name, context_district)
        if not district:
            continue
        snippet = sanitize_csv_cell(match.group(0), 100)
        group, category = _infer_group_for_candidate(default_group, name, snippet)
        tags = _infer_tags(group, name, f"{snippet} {title}")
        candidates.append(
            RawCandidate(
                name=name,
                address=addr_text,
                district=district,
                category=category,
                group=group,
                tags=tags,
                video_id=video_id,
                source_url=source_url,
                snippet=snippet,
                view_count=view_count,
            )
        )
        seen_spans.add((match.start(), match.end()))

    # Mẫu bổ sung: "ở số <số nhà> <đường>" rồi tìm tên quán ngay trước đó trong cửa sổ 80 ký tự
    for match in SUBTITLE_ADDR_ONLY_RE.finditer(text):
        if any(s <= match.start() <= e for s, e in seen_spans):
            continue
        raw_addr = re.split(
            r"(?:[.;!?]|\b(?:nha|nhé|luôn|rất|siêu|mọi người|các bạn|bán|mở cửa|giá|ngon)\b)",
            match.group("addr").strip(),
            maxsplit=1,
            flags=re.IGNORECASE,
        )[0].strip()
        addr_text = _clean_address(raw_addr)
        if not addr_text or not _looks_like_address(addr_text):
            continue

        window_start = max(0, match.start() - 80)
        preceding = text[window_start : match.start()].strip()
        name_match = SUBTITLE_PRECEDING_PLACE_RE.search(preceding)
        if not name_match:
            continue
        name = _clean_place_name(name_match.group("full"))
        if not name:
            continue
        district = resolve_district(addr_text, name, context_district)
        if not district:
            continue
        snippet = sanitize_csv_cell(f"{name} ở {addr_text}", 100)
        group, category = _infer_group_for_candidate(default_group, name, snippet)
        tags = _infer_tags(group, name, f"{snippet} {title}")
        candidates.append(
            RawCandidate(
                name=name,
                address=addr_text,
                district=district,
                category=category,
                group=group,
                tags=tags,
                video_id=video_id,
                source_url=source_url,
                snippet=snippet,
                view_count=view_count,
            )
        )

    return candidates


def extract_candidates_from_video(video_doc: Mapping[str, Any]) -> list[RawCandidate]:
    """Trích toàn bộ ứng viên hợp lệ từ 1 bản ghi video (mô tả + phụ đề)."""
    video_id = validate_video_id(video_doc.get("id"))
    if not video_id:
        return []

    source_url = validate_youtube_url(video_doc.get("webpage_url"), fallback_video_id=video_id)
    if not source_url:
        return []

    title = sanitize_text(video_doc.get("title", ""), MAX_TITLE_CHARS)
    description = sanitize_text(video_doc.get("description", ""), MAX_DESCRIPTION_CHARS)
    subtitles_vtt = sanitize_text(video_doc.get("subtitles_vtt", ""), MAX_SUBTITLE_CHARS)
    default_group = str(video_doc.get("group") or "an_vat")
    if default_group not in GROUP_SPECS:
        default_group = "an_vat"

    view_count_raw = video_doc.get("view_count")
    view_count = int(view_count_raw) if isinstance(view_count_raw, (int, float)) else 0

    # Ngữ cảnh quận suy từ tiêu đề hoặc truy vấn gốc (chỉ dùng hỗ trợ đường đa quận)
    context_district = extract_explicit_allowed_district(title)
    if context_district is None:
        query_district = video_doc.get("query_district")
        if isinstance(query_district, str) and query_district in ALLOWED_DISTRICTS:
            context_district = query_district

    desc_candidates = extract_from_description(
        description,
        title=title,
        video_id=video_id,
        source_url=source_url,
        default_group=default_group,
        context_district=context_district,
        view_count=view_count,
    )
    sub_candidates = extract_from_subtitles(
        subtitles_vtt,
        title=title,
        video_id=video_id,
        source_url=source_url,
        default_group=default_group,
        context_district=context_district,
        view_count=view_count,
    )
    return desc_candidates + sub_candidates


def normalize_place_key(name: str) -> str:
    """Chuẩn hóa tên quán để gộp trùng giữa các video."""
    folded = fold_vi(name)
    folded = re.sub(
        r"^(?:quan|tiem|xe|ganh|nha hang|khu vui choi|cong vien|cho dem|"
        r"trung tam thuong mai|tttm)\s+",
        "",
        folded,
    )
    folded = re.sub(r"[^a-z0-9\s]", " ", folded)
    return re.sub(r"\s+", " ", folded).strip()


def format_evidence(video_count: int, snippet: str) -> str:
    """Định dạng cột evidence: số video nhắc + câu trích ngắn (tổng <= 120 ký tự)."""
    prefix = f"{video_count} video: "
    budget = MAX_EVIDENCE_CHARS - len(prefix)
    clean_snippet = sanitize_csv_cell(snippet, budget)
    if len(clean_snippet) > budget:
        clean_snippet = clean_snippet[: max(0, budget - 1)].rstrip() + "…"
    return f"{prefix}{clean_snippet}"[:MAX_EVIDENCE_CHARS]


def merge_candidates(raw_candidates: Iterable[RawCandidate]) -> list[MergedCandidate]:
    """Gộp trùng ứng viên giữa các video theo tên chuẩn hóa + quận."""
    merged_map: dict[tuple[str, str], MergedCandidate] = {}

    for item in raw_candidates:
        if item.district not in ALLOWED_DISTRICTS:
            continue
        norm_name = normalize_place_key(item.name)
        if not norm_name:
            continue
        key = (norm_name, item.district)
        existing = merged_map.get(key)
        if existing is None:
            merged_map[key] = MergedCandidate(
                name=item.name,
                address=item.address,
                district=item.district,
                category=item.category,
                group=item.group,
                tags=list(dict.fromkeys(item.tags)),
                source_url=item.source_url,
                video_ids=[item.video_id],
                snippet=item.snippet,
                best_views=item.view_count,
            )
            continue

        if item.video_id not in existing.video_ids:
            existing.video_ids.append(item.video_id)
        # Ưu tiên tên dài/đầy đủ hơn và địa chỉ chi tiết hơn (có số nhà)
        if len(item.name) > len(existing.name):
            existing.name = item.name
        new_has_street = bool(STREET_ADDRESS_RE.search(item.address))
        old_has_street = bool(STREET_ADDRESS_RE.search(existing.address))
        if (new_has_street and not old_has_street) or (
            new_has_street == old_has_street and len(item.address) > len(existing.address)
        ):
            existing.address = item.address
        for tag in item.tags:
            if tag not in existing.tags:
                existing.tags.append(tag)
        if item.view_count > existing.best_views:
            existing.best_views = item.view_count
            existing.source_url = item.source_url
        if not existing.snippet and item.snippet:
            existing.snippet = item.snippet

    # Sắp xếp ưu tiên nhiều video nhắc trước, sau đó theo quận và tên
    return sorted(
        merged_map.values(),
        key=lambda c: (-len(c.video_ids), ALLOWED_DISTRICTS.index(c.district), fold_vi(c.name)),
    )


def candidate_to_csv_row(candidate: MergedCandidate) -> dict[str, str]:
    clean_name = sanitize_csv_cell(candidate.name, MAX_NAME_CHARS)
    return {
        "name": clean_name,
        "name_vi": clean_name,
        "address": sanitize_csv_cell(candidate.address, MAX_ADDRESS_CHARS),
        "district": candidate.district,
        "category": candidate.category,
        "lat": "",
        "lng": "",
        "group": candidate.group,
        "tags": "|".join(dict.fromkeys(candidate.tags)),
        "source": "youtube",
        "source_url": candidate.source_url,
        "evidence": format_evidence(len(candidate.video_ids), candidate.snippet),
        "rating": "",
        "review_count": "",
    }


def write_candidates_csv(candidates: Sequence[MergedCandidate], output_path: Path) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=CANDIDATE_CSV_COLUMNS)
        writer.writeheader()
        for cand in candidates:
            writer.writerow(candidate_to_csv_row(cand))


def save_video_cache(cache_dir: Path, video_doc: Mapping[str, Any]) -> Path:
    video_id = validate_video_id(video_doc.get("id"))
    if not video_id:
        raise ValueError(f"video_id không hợp lệ: {video_doc.get('id')!r}")
    cache_dir.mkdir(parents=True, exist_ok=True)
    target = (cache_dir / f"{video_id}.json").resolve()
    if target.parent != cache_dir.resolve():
        raise ValueError("Đường dẫn cache vượt ra ngoài thư mục cho phép")
    target.write_text(json.dumps(video_doc, ensure_ascii=False, indent=2), encoding="utf-8")
    return target


def load_cached_videos(cache_dir: Path) -> list[dict[str, Any]]:
    if not cache_dir.exists():
        return []
    docs: list[dict[str, Any]] = []
    for json_path in sorted(cache_dir.glob("*.json")):
        if not validate_video_id(json_path.stem):
            continue
        try:
            data = json.loads(json_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if isinstance(data, dict) and validate_video_id(data.get("id")):
            docs.append(data)
    return docs


def _sleep_respectfully(min_s: float, max_s: float) -> None:
    if max_s <= 0:
        return
    delay = random.uniform(max(0.0, min_s), max(min_s, max_s))
    time.sleep(delay)


def _extract_yt_dlp_subtitles_vtt(video_url: str, video_id: str) -> str:
    """Tải riêng phụ đề tiếng Việt (tự động hoặc thủ công) vào thư mục tạm, không tải video."""
    import yt_dlp

    with tempfile.TemporaryDirectory(prefix="yt_sub_") as tmpdir:
        opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "skip_download": True,
            "ignore_no_formats_error": True,
            "writesubtitles": True,
            "writeautomaticsub": True,
            "subtitleslangs": ["vi", "vi-VN", "vi-orig"],
            "subtitlesformat": "vtt",
            "outtmpl": str(Path(tmpdir) / "%(id)s.%(ext)s"),
            "noplaylist": True,
            "socket_timeout": 20,
            "retries": 1,
        }
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                ydl.download([video_url])
        except Exception as exc:
            if is_block_error(str(exc)):
                raise BlockedError(f"YouTube chặn khi lấy phụ đề ({video_id}): {exc}") from exc
            return ""

        tmp_path = Path(tmpdir)
        vtt_files = sorted(tmp_path.glob(f"{video_id}*.vtt"))
        if not vtt_files:
            vtt_files = sorted(tmp_path.glob("*.vtt"))
        if not vtt_files:
            return ""
        # Ưu tiên phụ đề tiếng Việt thủ công/vi chuẩn
        vtt_files.sort(key=lambda p: (0 if ".vi." in p.name else 1, len(p.name)))
        try:
            raw_vtt = vtt_files[0].read_text(encoding="utf-8", errors="ignore")
            return sanitize_text(raw_vtt, MAX_SUBTITLE_CHARS)
        except OSError:
            return ""


def fetch_query_videos(
    task: QueryTask,
    *,
    per_query: int,
    cache_dir: Path,
    max_age_months: int,
    min_views: int,
    sleep_min: float,
    sleep_max: float,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    """Tìm kiếm video YouTube theo truy vấn, chỉ lấy metadata + mô tả + phụ đề (không tải video)."""
    import yt_dlp

    search_expr = f"ytsearch{max(per_query * 3, per_query)}:{task.query}"
    search_opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "extract_flat": "in_playlist",
        "noplaylist": True,
        "socket_timeout": 20,
        "retries": 1,
    }
    try:
        with yt_dlp.YoutubeDL(search_opts) as ydl:
            search_info = ydl.extract_info(search_expr, download=False)
    except Exception as exc:
        if is_block_error(str(exc)):
            raise BlockedError(f"YouTube chặn khi tìm kiếm '{task.query}': {exc}") from exc
        raise

    entries = (search_info or {}).get("entries") or []
    collected: list[dict[str, Any]] = []
    seen_ids: set[str] = set()

    for entry in entries:
        if len(collected) >= per_query:
            break
        if not isinstance(entry, dict):
            continue
        video_id = validate_video_id(entry.get("id"))
        if not video_id or video_id in seen_ids:
            continue
        seen_ids.add(video_id)

        # Kiểm tra nhanh view_count từ kết quả tìm kiếm nếu có để tránh gọi thừa
        flat_views = entry.get("view_count")
        if isinstance(flat_views, (int, float)) and int(flat_views) < min_views:
            continue

        cache_path = cache_dir / f"{video_id}.json"
        if cache_path.exists():
            try:
                cached = json.loads(cache_path.read_text(encoding="utf-8"))
                if isinstance(cached, dict) and validate_video_id(cached.get("id")):
                    queries = list(dict.fromkeys([*(cached.get("queries") or []), task.query]))
                    cached["queries"] = queries
                    if not cached.get("group"):
                        cached["group"] = task.group
                    if not cached.get("query_district") and task.district_hint:
                        cached["query_district"] = task.district_hint
                    save_video_cache(cache_dir, cached)
                    if passes_video_filter(
                        cached,
                        now=now,
                        max_age_months=max_age_months,
                        min_views=min_views,
                    ):
                        collected.append(cached)
                    continue
            except (OSError, json.JSONDecodeError):
                pass

        video_url = validate_youtube_url(entry.get("url") or entry.get("webpage_url"), video_id)
        if not video_url:
            continue

        _sleep_respectfully(sleep_min, sleep_max)

        meta_opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "skip_download": True,
            "ignore_no_formats_error": True,
            "noplaylist": True,
            "socket_timeout": 20,
            "retries": 1,
        }
        try:
            with yt_dlp.YoutubeDL(meta_opts) as ydl:
                info = ydl.extract_info(video_url, download=False)
        except Exception as exc:
            if is_block_error(str(exc)):
                raise BlockedError(f"YouTube chặn khi đọc metadata ({video_id}): {exc}") from exc
            continue

        if not isinstance(info, dict):
            continue

        doc: dict[str, Any] = {
            "id": video_id,
            "webpage_url": validate_youtube_url(info.get("webpage_url"), video_id) or video_url,
            "title": sanitize_text(info.get("title", ""), MAX_TITLE_CHARS),
            "description": sanitize_text(info.get("description", ""), MAX_DESCRIPTION_CHARS),
            "channel": sanitize_text(info.get("channel") or info.get("uploader") or "", 150),
            "upload_date": str(info.get("upload_date") or ""),
            "view_count": int(info.get("view_count") or 0),
            "duration": int(info.get("duration") or 0),
            "group": task.group,
            "query_district": task.district_hint,
            "queries": [task.query],
            "fetched_at": datetime.now(timezone.utc).isoformat(),
            "subtitles_vtt": "",
        }

        if not passes_video_filter(
            doc,
            now=now,
            max_age_months=max_age_months,
            min_views=min_views,
        ):
            continue

        # Chỉ tải phụ đề khi video đạt bộ lọc thời gian & lượt xem
        _sleep_respectfully(sleep_min, sleep_max)
        doc["subtitles_vtt"] = _extract_yt_dlp_subtitles_vtt(doc["webpage_url"], video_id)

        save_video_cache(cache_dir, doc)
        collected.append(doc)

    return collected


def run_pipeline(
    tasks: Sequence[QueryTask],
    *,
    per_query: int = DEFAULT_PER_QUERY,
    cache_dir: Path = DEFAULT_CACHE_DIR,
    output_csv: Path = DEFAULT_OUTPUT_CSV,
    offline: bool = False,
    max_age_months: int = MAX_VIDEO_AGE_MONTHS,
    min_views: int = MIN_VIEW_COUNT,
    sleep_min: float = MIN_SLEEP_SECONDS,
    sleep_max: float = MAX_SLEEP_SECONDS,
    now: datetime | None = None,
) -> tuple[list[dict[str, Any]], list[MergedCandidate]]:
    """Chạy toàn bộ pipeline thu thập/đọc cache -> trích xuất -> gộp trùng -> ghi CSV."""
    videos_by_id: dict[str, dict[str, Any]] = {}

    if offline:
        wanted_queries = {fold_vi(t.query) for t in tasks} if tasks else set()
        for doc in load_cached_videos(cache_dir):
            if wanted_queries:
                doc_queries = {fold_vi(q) for q in (doc.get("queries") or []) if isinstance(q, str)}
                if doc_queries and not (doc_queries & wanted_queries):
                    continue
            if passes_video_filter(
                doc,
                now=now,
                max_age_months=max_age_months,
                min_views=min_views,
            ):
                videos_by_id[doc["id"]] = doc
    else:
        for idx, task in enumerate(tasks):
            if idx > 0:
                _sleep_respectfully(sleep_min, sleep_max)
            fetched = fetch_query_videos(
                task,
                per_query=per_query,
                cache_dir=cache_dir,
                max_age_months=max_age_months,
                min_views=min_views,
                sleep_min=sleep_min,
                sleep_max=sleep_max,
                now=now,
            )
            for doc in fetched:
                videos_by_id[doc["id"]] = doc

    videos = list(videos_by_id.values())
    raw_candidates: list[RawCandidate] = []
    for doc in videos:
        raw_candidates.extend(extract_candidates_from_video(doc))

    merged = merge_candidates(raw_candidates)
    write_candidates_csv(merged, output_csv)
    return videos, merged


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Lấy ứng viên địa điểm (ăn vặt, vui chơi, giải trí, TTTM, chợ đêm) từ YouTube."
    )
    parser.add_argument(
        "--query",
        action="append",
        dest="queries",
        help="Truy vấn YouTube tùy chỉnh (truyền nhiều lần). Bỏ trống sẽ dùng ma trận mặc định.",
    )
    parser.add_argument(
        "--groups",
        nargs="+",
        choices=list(GROUP_SPECS.keys()),
        help="Lọc nhóm nhu cầu trong ma trận mặc định.",
    )
    parser.add_argument(
        "--districts",
        nargs="+",
        choices=list(ALLOWED_DISTRICTS),
        help="Lọc quận trong 5 quận cho phép.",
    )
    parser.add_argument(
        "--per-query",
        type=int,
        default=DEFAULT_PER_QUERY,
        help=f"Số video tối đa mỗi truy vấn (mặc định {DEFAULT_PER_QUERY}).",
    )
    parser.add_argument(
        "--max-age-months",
        type=int,
        default=MAX_VIDEO_AGE_MONTHS,
        help=f"Giới hạn tuổi video theo tháng (mặc định {MAX_VIDEO_AGE_MONTHS}).",
    )
    parser.add_argument(
        "--min-views",
        type=int,
        default=MIN_VIEW_COUNT,
        help=f"Lượt xem tối thiểu (mặc định {MIN_VIEW_COUNT}).",
    )
    parser.add_argument(
        "--cache-dir",
        type=Path,
        default=DEFAULT_CACHE_DIR,
        help=f"Thư mục cache JSON (mặc định {DEFAULT_CACHE_DIR}).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT_CSV,
        help=f"Đường dẫn file CSV đầu ra (mặc định {DEFAULT_OUTPUT_CSV}).",
    )
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Chỉ đọc từ cache JSON, không truy cập mạng.",
    )
    parser.add_argument(
        "--plan",
        action="store_true",
        help="In ma trận truy vấn rồi thoát, không gọi mạng.",
    )
    parser.add_argument(
        "--sleep-min",
        type=float,
        default=MIN_SLEEP_SECONDS,
        help=f"Giây nghỉ tối thiểu giữa các request (mặc định {MIN_SLEEP_SECONDS}).",
    )
    parser.add_argument(
        "--sleep-max",
        type=float,
        default=MAX_SLEEP_SECONDS,
        help=f"Giây nghỉ tối đa giữa các request (mặc định {MAX_SLEEP_SECONDS}).",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.queries:
        tasks = [infer_query_task(q) for q in args.queries if q.strip()]
    elif args.offline and not args.groups and not args.districts:
        # Chế độ offline không chỉ định truy vấn -> xử lý toàn bộ cache hiện có
        tasks = []
    else:
        tasks = build_query_matrix(groups=args.groups, districts=args.districts)

    if args.plan:
        for task in tasks or build_query_matrix():
            print(f"[{task.group}] ({task.district_hint or '?'}) {task.query}")
        return 0

    try:
        videos, candidates = run_pipeline(
            tasks,
            per_query=max(1, args.per_query),
            cache_dir=args.cache_dir,
            output_csv=args.output,
            offline=args.offline,
            max_age_months=max(1, args.max_age_months),
            min_views=max(0, args.min_views),
            sleep_min=max(0.0, args.sleep_min),
            sleep_max=max(0.0, args.sleep_max),
        )
    except BlockedError as exc:
        print(f"DỪNG KHẨN (bị YouTube chặn/giới hạn): {exc}", file=sys.stderr)
        return BLOCKED_EXIT_CODE

    print(f"Hoàn tất: {len(videos)} video hợp lệ -> {len(candidates)} ứng viên -> {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

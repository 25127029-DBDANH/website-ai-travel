"""Fetch and stage licensed Wikimedia Commons photos for non-food/cafe places (T-254).

Rules enforced:
- Only non-food/cafe categories (culture, park, attraction, shopping, entertainment).
- Only open licenses: CC0, Public domain, CC BY, CC BY-SA (never NC or ND).
- Generic User-Agent (no personal name, no email) and at most 2 concurrent requests.
- Uses MariaDB-backed MediaWiki endpoints (batched Wikipedia/Wikidata P18+P373, Commons
  categorymembers, and Commons geosearch) to avoid CirrusSearch throttling.
- Resize/compress via macOS `sips`: max edge <= 960px, file size <= 120 KB, total <= 15 MB.
- Staging workflow: `discover` -> `download` -> visual inspection -> `apply` approved manifest.
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import html
import json
import re
import shutil
import subprocess
import time
import unicodedata
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    import httpx
else:
    try:
        import httpx
    except ModuleNotFoundError:  # `apply` subcommand only needs the standard library
        httpx = None

COMMONS_API = "https://commons.wikimedia.org/w/api.php"
VIWIKI_API = "https://vi.wikipedia.org/w/api.php"
ENWIKI_API = "https://en.wikipedia.org/w/api.php"
WIKIDATA_API = "https://www.wikidata.org/w/api.php"
USER_AGENT = "CatalogPhotoMaintenance/1.0 (https://commons.wikimedia.org; open-license-audit)"

ALLOWED_CATEGORIES = frozenset({"culture", "park", "attraction", "shopping", "entertainment"})
ALLOWED_MIMES = frozenset({"image/jpeg", "image/png", "image/webp"})
MAX_CONCURRENCY = 2
MAX_EDGE_PX = 960
MAX_FILE_BYTES = 120 * 1024
MAX_TOTAL_BYTES = 15 * 1024 * 1024
MAX_PHOTOS_PER_PLACE = 2
PD_LICENSE_URL = (
    "https://commons.wikimedia.org/wiki/Commons:Licensing#Material_in_the_public_domain"
)

BAD_TITLE_PATTERNS = re.compile(
    r"\b(map|diagram|logo|icon|flag|coat[_ ]of[_ ]arms|stamp|chart|plan|"
    r"locator|symbol|emblem|seal|signature|poster|ticket|brochure|document|"
    r"commons-logo|wikidata|red_pog|ambox|padlock|edit-clear|folder_hexagonal)\b",
    re.IGNORECASE,
)

# Exact Wikipedia article titles (vi/en) and/or Commons Category names for HCMC landmarks.
LANDMARK_WIKI_MAP: dict[str, dict[str, str]] = {
    "Tầng Quan Sát Bitexco": {
        "vi": "Bitexco Financial Tower",
        "cat": "Category:Bitexco Financial Tower",
    },
    "Nhà hát Thành phố Hồ Chí Minh": {
        "vi": "Nhà hát Thành phố Hồ Chí Minh",
        "cat": "Category:Municipal Theatre, Ho Chi Minh City",
    },
    "Bưu điện Trung tâm Sài Gòn": {
        "vi": "Bưu điện Trung tâm Sài Gòn",
        "cat": "Category:Saigon Central Post Office",
    },
    "Bảo tàng Thành phố Hồ Chí Minh": {
        "vi": "Bảo tàng Thành phố Hồ Chí Minh",
        "cat": "Category:Museum of Ho Chi Minh City",
    },
    "Chùa Ngọc Hoàng": {
        "vi": "Chùa Ngọc Hoàng",
        "cat": "Category:Jade Emperor Pagoda",
    },
    "Bảo tàng Mỹ thuật TP.HCM": {
        "vi": "Bảo tàng Mỹ thuật Thành phố Hồ Chí Minh",
        "cat": "Category:Ho Chi Minh City Museum of Fine Arts",
    },
    "Nhà hát Bến Thành": {"vi": "Nhà hát Bến Thành"},
    "Dinh Độc Lập": {
        "vi": "Dinh Độc Lập",
        "cat": "Category:Independence Palace",
    },
    "Bảo tàng Chiến dịch Hồ Chí Minh": {"vi": "Bảo tàng Chiến dịch Hồ Chí Minh"},
    "Chợ Bến Thành": {
        "vi": "Chợ Bến Thành",
        "cat": "Category:Ben Thanh Market",
    },
    "Saigon Centre": {
        "vi": "Saigon Centre",
        "cat": "Category:Saigon Centre",
    },
    "Takashimaya Vietnam": {"cat": "Category:Saigon Centre"},
    "Công viên Tao Đàn": {
        "vi": "Công viên Tao Đàn",
        "en": "Tao Đàn Park",
        "cat": "Category:Tao Dan Park, Ho Chi Minh City",
    },
    "Công viên Lê Văn Tám": {
        "vi": "Công viên Lê Văn Tám",
        "cat": "Category:Le Van Tam Park",
    },
    "Công viên Bách Tùng Diệp": {
        "vi": "Công viên Bách Tùng Diệp",
        "cat": "Category:Bach Tung Diep Park",
    },
    "Bảo tàng Chứng tích Chiến tranh": {
        "vi": "Bảo tàng Chứng tích chiến tranh",
        "cat": "Category:War Remnants Museum",
    },
    "Chùa Vĩnh Nghiêm": {
        "vi": "Chùa Vĩnh Nghiêm (Thành phố Hồ Chí Minh)",
        "cat": "Category:Vinh Nghiem Pagoda, Ho Chi Minh City",
    },
    "Đài tưởng niệm Bồ tát Thích Quảng Đức": {
        "en": "Thích Quảng Đức Memorial",
        "cat": "Category:Thich Quang Duc monument",
    },
    "Nhà thờ Mai Khôi": {"vi": "Nhà thờ Mai Khôi"},
    "Chùa Bà Thiên Hậu": {
        "vi": "Chùa Bà Thiên Hậu (Thành phố Hồ Chí Minh)",
        "en": "Thien Hau Temple (Ho Chi Minh City)",
        "cat": "Category:Thien Hau Pagoda (Ho Chi Minh City)",
    },
    "Chùa Vạn Phật": {"vi": "Chùa Vạn Phật (Thành phố Hồ Chí Minh)"},
    "Hội Quán Nghĩa An": {"vi": "Hội quán Nghĩa An"},
    "Nhà thờ Thánh Nữ Jeanne d'Arc": {
        "vi": "Nhà thờ Ngã Sáu",
        "en": "Saint Joan of Arc Church, Ho Chi Minh City",
    },
    "Tu viện Mến Thánh Giá Chợ Quán": {"vi": "Dòng Mến Thánh Giá"},
    "Chùa Quan Âm - Hội quán Ôn Lăng": {"vi": "Hội quán Ôn Lăng"},
    "The Garden Mall": {"vi": "Thuận Kiều Plaza"},
    "Chợ Xã Tây": {"vi": "Chợ Xã Tây"},
    "Chợ An Đông": {
        "vi": "Chợ An Đông",
        "cat": "Category:An Dong Market",
    },
    "Chợ Kim Biên": {
        "vi": "Chợ Kim Biên",
        "cat": "Category:Kim Bien Market",
    },
    "Chùa Giác Ngộ": {"vi": "Chùa Giác Ngộ"},
    "Nhà hát Hòa Bình": {"vi": "Nhà hát Hòa Bình"},
    "Chùa Ấn Quang": {"vi": "Chùa Ấn Quang"},
    "Việt Nam Quốc Tự": {
        "vi": "Việt Nam Quốc Tự",
        "cat": "Category:Viet Nam Quoc Tu",
    },
    "Khánh Vân Nam Viện": {"vi": "Khánh Vân Nam Viện"},
    "Chùa Giác Viên": {
        "vi": "Chùa Giác Viên",
        "cat": "Category:Giac Vien Pagoda",
    },
    "Phụng Sơn Tự": {"vi": "Chùa Phụng Sơn"},
    "Chợ Thiếc": {"vi": "Chợ Thiếc"},
    "Bảo tàng Lịch sử TP.HCM": {
        "vi": "Bảo tàng Lịch sử Thành phố Hồ Chí Minh",
        "cat": "Category:Museum of Vietnamese History",
    },
    "Nhà thờ Tân Định": {
        "vi": "Nhà thờ Tân Định",
        "cat": "Category:Tan Dinh Church",
    },
    "Chùa Xá Lợi": {
        "vi": "Chùa Xá Lợi",
        "cat": "Category:Xa Loi Pagoda",
    },
    "Bảo Tàng Phụ Nữ Nam Bộ": {
        "vi": "Bảo tàng Phụ nữ Nam Bộ",
        "en": "Southern Women's Museum",
        "cat": "Category:Southern Women's Museum",
    },
    "Nhà thờ Cha Tam (St. Francis Xavier)": {
        "vi": "Nhà thờ Cha Tam",
        "cat": "Category:Cha Tam Church",
    },
    "Nhà Thờ Chợ Quán": {
        "vi": "Nhà thờ Chợ Quán",
        "cat": "Category:Cho Quan Church",
    },
    "Lăng Mộ Trương Vĩnh Ký": {"vi": "Khu tưởng niệm Trương Vĩnh Ký"},
    "Đình Chí Hòa": {"vi": "Đình Chí Hòa"},
    "Chợ hoa Hồ Thị Kỷ": {"vi": "Chợ Hồ Thị Kỷ"},
    "Công viên Văn hóa Lê Thị Riêng": {"vi": "Công viên Lê Thị Riêng"},
    "Công viên Nước Đầm Sen": {
        "vi": "Công viên nước Đầm Sen",
        "cat": "Category:Dam Sen Water Park",
    },
    "Nhà thi đấu Phú Thọ": {
        "vi": "Nhà thi đấu Phú Thọ",
        "cat": "Category:Phu Tho Indoor Stadium",
    },
    "Chợ Hòa Bình": {"vi": "Chợ Hòa Bình"},
    "Nhà Thiếu nhi TP.HCM": {"vi": "Nhà thiếu nhi Thành phố Hồ Chí Minh"},
    "Cung Văn hóa Lao động TP.HCM": {"vi": "Cung Văn hóa Lao động Thành phố Hồ Chí Minh"},
    "Nhà thi đấu Nguyễn Du": {"vi": "Nhà thi đấu Nguyễn Du"},
    "Phố đi bộ Bùi Viện": {
        "vi": "Phố Bùi Viện",
        "en": "Bùi Viện",
        "cat": "Category:Bui Vien Street, Ho Chi Minh City",
    },
    "Đường sách TP.HCM": {
        "vi": "Đường sách Thành phố Hồ Chí Minh",
        "en": "Ho Chi Minh City Book Street",
        "cat": "Category:Nguyen Van Binh Book Street",
    },
    "Vincom Center Đồng Khởi": {"vi": "Vincom Center Đồng Khởi"},
    "Trung tâm thương mại Union Square": {
        "vi": "Union Square Sài Gòn",
        "cat": "Category:Union Square Saigon",
    },
    "Chợ Tân Định": {
        "vi": "Chợ Tân Định",
        "cat": "Category:Tan Dinh Market",
    },
    "Geological Museum of Vietnam": {"vi": "Bảo tàng Địa chất (Thành phố Hồ Chí Minh)"},
    "Ba Son Harbour Park": {"vi": "Bến Bạch Đằng"},
    "廣肇會館 - Quảng Triệu Hội Quán": {"vi": "Hội quán Quảng Triệu"},
    "Chùa Chantarangsay": {"vi": "Chùa Candaransi"},
    "Tòa Tổng Giám Mục Sài Gòn": {"vi": "Tòa Tổng giám mục Sài Gòn"},
    "Phước An Hội Quán - Chùa Minh Hương": {"vi": "Hội quán Phước An"},
    "Hai Nam Thien Hau Temple": {"vi": "Hội quán Quỳnh Phủ"},
    "Hội Quán Nhị Phủ": {"vi": "Hội quán Nhị Phủ"},
    "Van Thanh Tourist Village": {"vi": "Khu du lịch Văn Thánh"},
    "Thi Nghe Market": {"vi": "Chợ Thị Nghè"},
    "Ba Chieu Market": {
        "vi": "Chợ Bà Chiểu",
        "cat": "Category:Ba Chieu Market",
    },
    "Ao Dai Museum": {"vi": "Bảo tàng Áo dài"},
    "Van Duc Buddhist Temple": {"vi": "Chùa Vạn Đức"},
    "Saigon Riverfront Park": {"vi": "Công viên bờ sông Sài Gòn"},
    "Ben Noc Memorial": {"vi": "Đền tưởng niệm Bến Nọc"},
}


def slugify(text: str) -> str:
    text = text.replace("đ", "d").replace("Đ", "d")
    normalized = unicodedata.normalize("NFKD", text)
    ascii_only = "".join(ch for ch in normalized if not unicodedata.combining(ch))
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_only.lower()).strip("-")
    return slug[:64].strip("-") or "place"


def strip_html(raw: str) -> str:
    if not raw:
        return ""
    cleaned = re.sub(r"<[^>]+>", " ", raw)
    cleaned = html.unescape(cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def normalize_license(ext: dict[str, Any]) -> tuple[str, str] | None:
    """Return (canonical_license_name, license_url) if license is allowed, else None."""
    short = strip_html(str((ext.get("LicenseShortName") or {}).get("value") or ""))
    terms = strip_html(str((ext.get("UsageTerms") or {}).get("value") or ""))
    lic_url = strip_html(str((ext.get("LicenseUrl") or {}).get("value") or ""))
    if lic_url.startswith("http://"):
        lic_url = "https://" + lic_url[len("http://") :]
    copyrighted = strip_html(str((ext.get("Copyrighted") or {}).get("value") or "")).lower()

    blob = f"{short} {terms}".lower()
    if re.search(r"\b(nc|nd|non-?commercial|no-?derivatives)\b", blob):
        return None
    if any(bad in lic_url.lower() for bad in ("by-nc", "by-nd")):
        return None

    if re.search(r"\bcc0\b|cc-zero|creative commons zero", blob):
        url = (
            lic_url
            if lic_url.startswith("http")
            else "https://creativecommons.org/publicdomain/zero/1.0/"
        )
        return ("CC0 1.0", url)

    if (
        copyrighted == "false"
        or "public domain" in blob
        or re.match(r"^pd(?:\b|[- ])", short.lower())
    ):
        url = lic_url if lic_url.startswith("http") else PD_LICENSE_URL
        return ("Public domain", url)

    m_bysa = re.search(r"\bcc[- ]by[- ]sa(?:[- ](\d+(?:\.\d+)?))?\b", blob)
    if m_bysa:
        ver = m_bysa.group(1) or "4.0"
        url = (
            lic_url
            if lic_url.startswith("http")
            else f"https://creativecommons.org/licenses/by-sa/{ver}/"
        )
        return (f"CC BY-SA {ver}", url)

    m_by = re.search(r"\bcc[- ]by(?:[- ](\d+(?:\.\d+)?))?\b", blob)
    if m_by:
        ver = m_by.group(1) or "4.0"
        url = (
            lic_url
            if lic_url.startswith("http")
            else f"https://creativecommons.org/licenses/by/{ver}/"
        )
        return (f"CC BY {ver}", url)

    return None


def extract_author(ext: dict[str, Any], license_name: str) -> str | None:
    artist = strip_html(str((ext.get("Artist") or {}).get("value") or ""))
    credit = strip_html(str((ext.get("Credit") or {}).get("value") or ""))
    author = artist or ""
    if not author or author.lower() in {"unknown", "unknown author"}:
        if license_name in {"Public domain", "CC0 1.0"}:
            return "Public domain"
        if credit and len(credit) <= 100 and "own work" not in credit.lower():
            author = credit
        else:
            return None
    author = re.sub(r"\s*\(talk\s*(?:\|\s*contribs)?\)", "", author, flags=re.I).strip()
    if len(author) > 90:
        author = author[:87].rstrip() + "…"
    return author or None


def parse_page_candidate(page: dict[str, Any]) -> dict[str, Any] | None:
    title = str(page.get("title") or "")
    if not title or BAD_TITLE_PATTERNS.search(title):
        return None
    ii_list = page.get("imageinfo") or []
    if not ii_list:
        return None
    ii = ii_list[0]
    mime = str(ii.get("mime") or "").lower()
    width = int(ii.get("width") or 0)
    height = int(ii.get("height") or 0)
    if mime not in ALLOWED_MIMES or width < 500 or height < 340:
        return None
    ratio = width / max(height, 1)
    if ratio < 0.65 or ratio > 2.6:
        return None
    ext = ii.get("extmetadata") or {}
    lic = normalize_license(ext)
    if lic is None:
        return None
    license_name, license_url = lic
    author = extract_author(ext, license_name)
    if not author:
        return None
    source_url = str(ii.get("descriptionurl") or "").strip()
    thumb_url = str(ii.get("thumburl") or ii.get("url") or "").strip()
    if not source_url.startswith("https://commons.wikimedia.org/") or not thumb_url:
        return None
    desc = strip_html(str((ext.get("ImageDescription") or {}).get("value") or ""))[:220]
    return {
        "title": title,
        "thumb_url": thumb_url,
        "source_url": source_url,
        "author": author,
        "license": license_name,
        "license_url": license_url,
        "width": width,
        "height": height,
        "description": desc,
    }


class PacedWikiClient:
    """Enforces <= 2 concurrent requests and polite spacing across MediaWiki endpoints."""

    def __init__(self, client: httpx.AsyncClient) -> None:
        self._client = client
        self._sem = asyncio.Semaphore(MAX_CONCURRENCY)
        self._lock = asyncio.Lock()
        self._last = 0.0

    async def get_json(self, endpoint: str, params: dict[str, Any]) -> dict[str, Any]:
        async with self._sem:
            for attempt in range(3):
                async with self._lock:
                    wait = 0.35 - (time.monotonic() - self._last)
                    if wait > 0:
                        await asyncio.sleep(wait)
                    self._last = time.monotonic()
                try:
                    resp = await self._client.get(endpoint, params={**params, "format": "json"})
                    if resp.status_code == 200:
                        return resp.json()
                    if resp.status_code in {429, 503}:
                        retry_after = int(resp.headers.get("retry-after") or 20) + 2
                        async with self._lock:
                            self._last = time.monotonic() + retry_after
                        await asyncio.sleep(retry_after)
                        continue
                    return {}
                except httpx.HTTPError:
                    await asyncio.sleep(1.0 * (attempt + 1))
            return {}


def _chunks(seq: list[str], size: int) -> list[list[str]]:
    return [seq[i : i + size] for i in range(0, len(seq), size)]


async def resolve_wiki_articles(
    wiki: PacedWikiClient,
    endpoint: str,
    title_to_indices: dict[str, list[int]],
) -> tuple[dict[int, list[str]], dict[int, str]]:
    """Batch-resolve Wikipedia titles (50/request) -> (idx->File titles, idx->Wikidata Q-id)."""
    files_by_idx: dict[int, list[str]] = {}
    qids_by_idx: dict[int, str] = {}
    all_titles = list(title_to_indices.keys())
    for batch in _chunks(all_titles, 40):
        data = await wiki.get_json(
            endpoint,
            {
                "action": "query",
                "redirects": 1,
                "titles": "|".join(batch),
                "prop": "images|pageprops",
                "imlimit": 500,
            },
        )
        query = data.get("query") or {}
        norm_map = {n["from"]: n["to"] for n in (query.get("normalized") or [])}
        redir_map = {r["from"]: r["to"] for r in (query.get("redirects") or [])}

        def final_title(raw: str) -> str:
            cur = norm_map.get(raw, raw)
            for _ in range(4):
                if cur in redir_map:
                    cur = redir_map[cur]
            return cur

        pages_by_title = {
            p.get("title"): p
            for p in (query.get("pages") or {}).values()
            if isinstance(p, dict) and "missing" not in p
        }

        for raw_t in batch:
            resolved = final_title(raw_t)
            page = pages_by_title.get(resolved)
            if not page:
                continue
            qid = (page.get("pageprops") or {}).get("wikibase_item")
            imgs: list[str] = []
            for im in page.get("images") or []:
                im_title = str(im.get("title") or "")
                if not im_title or BAD_TITLE_PATTERNS.search(im_title):
                    continue
                if im_title.lower().endswith(
                    (".svg", ".ogg", ".ogv", ".webm", ".pdf", ".tif", ".tiff", ".gif")
                ):
                    continue
                canonical = "File:" + im_title.split(":", 1)[-1]
                imgs.append(canonical)
            for idx in title_to_indices[raw_t]:
                if qid:
                    qids_by_idx[idx] = qid
                if imgs:
                    files_by_idx.setdefault(idx, []).extend(imgs[:6])
    return files_by_idx, qids_by_idx


async def resolve_wikidata_claims(
    wiki: PacedWikiClient,
    qids_by_idx: dict[int, str],
) -> tuple[dict[int, list[str]], dict[int, str]]:
    """Batch-resolve Wikidata Q-ids (50/request) -> (idx->P18 File titles, idx->P373 Category)."""
    p18_files: dict[int, list[str]] = {}
    p373_cats: dict[int, str] = {}
    qid_to_indices: dict[str, list[int]] = {}
    for idx, qid in qids_by_idx.items():
        qid_to_indices.setdefault(qid, []).append(idx)

    for batch in _chunks(list(qid_to_indices.keys()), 45):
        data = await wiki.get_json(
            WIKIDATA_API,
            {
                "action": "wbgetentities",
                "ids": "|".join(batch),
                "props": "claims",
            },
        )
        entities = data.get("entities") or {}
        for qid, ent in entities.items():
            claims = (ent or {}).get("claims") or {}
            imgs: list[str] = []
            for claim in claims.get("P18") or []:
                val = ((claim.get("mainsnak") or {}).get("datavalue") or {}).get("value")
                if isinstance(val, str) and val.strip():
                    imgs.append(f"File:{val.strip()}")
            cat_name: str | None = None
            for claim in claims.get("P373") or []:
                val = ((claim.get("mainsnak") or {}).get("datavalue") or {}).get("value")
                if isinstance(val, str) and val.strip():
                    cat_name = f"Category:{val.strip()}"
                    break
            for idx in qid_to_indices.get(qid, []):
                if imgs:
                    p18_files[idx] = imgs
                if cat_name:
                    p373_cats[idx] = cat_name
    return p18_files, p373_cats


async def _run_discover(args: argparse.Namespace) -> int:
    catalog = json.loads(args.catalog.read_text(encoding="utf-8"))
    targets = {
        idx: row for idx, row in enumerate(catalog) if row.get("category") in ALLOWED_CATEGORIES
    }

    existing: dict[int, dict[str, Any]] = {}
    if args.out.is_file():
        try:
            for entry in json.loads(args.out.read_text(encoding="utf-8")):
                existing[int(entry["catalog_idx"])] = entry
        except (ValueError, KeyError):
            existing = {}

    limits = httpx.Limits(
        max_connections=MAX_CONCURRENCY,
        max_keepalive_connections=MAX_CONCURRENCY,
    )
    async with httpx.AsyncClient(
        headers={"User-Agent": USER_AGENT},
        timeout=httpx.Timeout(12.0),
        follow_redirects=True,
        limits=limits,
    ) as http_client:
        wiki = PacedWikiClient(http_client)

        vi_map: dict[str, list[int]] = {}
        en_map: dict[str, list[int]] = {}
        cats_by_idx: dict[int, str] = {}

        for idx, row in targets.items():
            if idx in existing:
                continue
            spec = LANDMARK_WIKI_MAP.get(row["name_vi"])
            if spec:
                if "vi" in spec:
                    vi_map.setdefault(spec["vi"], []).append(idx)
                if "en" in spec:
                    en_map.setdefault(spec["en"], []).append(idx)
                if "cat" in spec:
                    cats_by_idx[idx] = spec["cat"]
            elif (row.get("type_code") or "") in {
                "heritage",
                "museum",
                "religious",
                "park",
                "market",
            }:
                # Also try exact Vietnamese name on vi.wikipedia in batch.
                vi_map.setdefault(row["name_vi"], []).append(idx)

        print(
            f"Batch-resolving {len(vi_map)} vi.wiki + {len(en_map)} en.wiki titles...",
            flush=True,
        )
        vi_files, vi_qids = await resolve_wiki_articles(wiki, VIWIKI_API, vi_map)
        en_files, en_qids = await resolve_wiki_articles(wiki, ENWIKI_API, en_map)
        all_qids = {**en_qids, **vi_qids}
        p18_files, p373_cats = await resolve_wikidata_claims(wiki, all_qids)

        for idx, cat in p373_cats.items():
            cats_by_idx.setdefault(idx, cat)

        # Collect File:... titles per place (Wikidata P18 primary photo first, then article photos).
        file_titles_by_idx: dict[int, list[str]] = {}
        for idx in targets:
            if idx in existing:
                continue
            combined: list[str] = []
            for src in (p18_files.get(idx, []), vi_files.get(idx, []), en_files.get(idx, [])):
                for ftitle in src:
                    if ftitle not in combined:
                        combined.append(ftitle)
            if combined:
                file_titles_by_idx[idx] = combined[:6]

        # Batch-fetch Commons imageinfo for all discovered File:... titles.
        all_unique_files = list({f for flist in file_titles_by_idx.values() for f in flist})
        print(
            f"Batch-fetching Commons imageinfo for {len(all_unique_files)} files "
            f"+ {len(cats_by_idx)} categories...",
            flush=True,
        )
        parsed_by_file: dict[str, dict[str, Any]] = {}
        for batch in _chunks(all_unique_files, 40):
            data = await wiki.get_json(
                COMMONS_API,
                {
                    "action": "query",
                    "redirects": 1,
                    "titles": "|".join(batch),
                    "prop": "imageinfo",
                    "iiprop": "url|size|mime|extmetadata",
                    "iiurlwidth": MAX_EDGE_PX,
                },
            )
            query = data.get("query") or {}
            norm_map = {n["from"]: n["to"] for n in (query.get("normalized") or [])}
            redir_map = {r["from"]: r["to"] for r in (query.get("redirects") or [])}
            pages_by_title = {
                p.get("title"): p
                for p in (query.get("pages") or {}).values()
                if isinstance(p, dict)
            }
            for raw_f in batch:
                cur = norm_map.get(raw_f, raw_f)
                if cur in redir_map:
                    cur = redir_map[cur]
                page = pages_by_title.get(cur)
                if page:
                    cand = parse_page_candidate(page)
                    if cand:
                        parsed_by_file[raw_f] = cand
                        parsed_by_file[cand["title"]] = cand

        # Assemble candidates per place, supplementing with Commons Category members when < 3.
        for idx, row in sorted(targets.items()):
            if idx in existing:
                continue
            cands: list[dict[str, Any]] = []
            seen_urls: set[str] = set()
            for ftitle in file_titles_by_idx.get(idx, []):
                cand = parsed_by_file.get(ftitle)
                if cand and cand["source_url"] not in seen_urls:
                    seen_urls.add(cand["source_url"])
                    cands.append(cand)

            cat_title = cats_by_idx.get(idx)
            if len(cands) < 3 and cat_title:
                cat_data = await wiki.get_json(
                    COMMONS_API,
                    {
                        "action": "query",
                        "generator": "categorymembers",
                        "gcmtitle": cat_title,
                        "gcmtype": "file",
                        "gcmlimit": 8,
                        "prop": "imageinfo",
                        "iiprop": "url|size|mime|extmetadata",
                        "iiurlwidth": MAX_EDGE_PX,
                    },
                )
                for page in ((cat_data.get("query") or {}).get("pages") or {}).values():
                    if not isinstance(page, dict):
                        continue
                    cand = parse_page_candidate(page)
                    if cand and cand["source_url"] not in seen_urls:
                        seen_urls.add(cand["source_url"])
                        cands.append(cand)
                        if len(cands) >= 4:
                            break

            # Geosearch supplement for curated landmarks that still have 0 candidates.
            if not cands and row["name_vi"] in LANDMARK_WIKI_MAP:
                geo_data = await wiki.get_json(
                    COMMONS_API,
                    {
                        "action": "query",
                        "generator": "geosearch",
                        "ggsnamespace": 6,
                        "ggscoord": f"{row['latitude']}|{row['longitude']}",
                        "ggsradius": 110,
                        "ggslimit": 6,
                        "prop": "imageinfo",
                        "iiprop": "url|size|mime|extmetadata",
                        "iiurlwidth": MAX_EDGE_PX,
                    },
                )
                for page in ((geo_data.get("query") or {}).get("pages") or {}).values():
                    if not isinstance(page, dict):
                        continue
                    cand = parse_page_candidate(page)
                    if cand and cand["source_url"] not in seen_urls:
                        seen_urls.add(cand["source_url"])
                        cands.append(cand)

            if cands:
                existing[idx] = {
                    "catalog_idx": idx,
                    "name": row["name"],
                    "name_vi": row["name_vi"],
                    "name_en": row.get("name_en") or row["name"],
                    "district": row["district"],
                    "category": row["category"],
                    "type_code": row.get("type_code") or "",
                    "address": row["address"],
                    "slug": slugify(row["name_vi"]),
                    "candidates": cands[:4],
                }
                print(
                    f"  [{idx:4d}] {row['name_vi']} ({row['district']}): "
                    f"{len(cands[:4])} candidates",
                    flush=True,
                )

    ordered = [existing[k] for k in sorted(existing)]
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(ordered, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Saved {len(ordered)} places with candidates -> {args.out}", flush=True)
    return 0


def resize_to_jpeg(src_path: Path, dst_path: Path) -> tuple[int, int, int]:
    """Convert and resize image via macOS `sips` to <= 960px and <= 120 KB JPEG."""
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    for quality in (76, 68, 60, 52, 44, 36):
        subprocess.run(
            [
                "sips",
                "-s",
                "format",
                "jpeg",
                "-s",
                "formatOptions",
                str(quality),
                "-Z",
                str(MAX_EDGE_PX),
                str(src_path),
                "--out",
                str(dst_path),
            ],
            check=True,
            capture_output=True,
        )
        if dst_path.stat().st_size <= MAX_FILE_BYTES:
            break
    else:
        for edge, q in ((840, 38), (760, 34), (680, 32), (600, 30)):
            subprocess.run(
                [
                    "sips",
                    "-s",
                    "format",
                    "jpeg",
                    "-s",
                    "formatOptions",
                    str(q),
                    "-Z",
                    str(edge),
                    str(src_path),
                    "--out",
                    str(dst_path),
                ],
                check=True,
                capture_output=True,
            )
            if dst_path.stat().st_size <= MAX_FILE_BYTES:
                break

    out = subprocess.run(
        ["sips", "-g", "pixelWidth", "-g", "pixelHeight", str(dst_path)],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    w_match = re.search(r"pixelWidth:\s*(\d+)", out)
    h_match = re.search(r"pixelHeight:\s*(\d+)", out)
    w = int(w_match.group(1)) if w_match else 0
    h = int(h_match.group(1)) if h_match else 0
    return w, h, dst_path.stat().st_size


async def _run_download(args: argparse.Namespace) -> int:
    discovered = json.loads(args.candidates.read_text(encoding="utf-8"))
    cand_dir: Path = args.dir
    cand_dir.mkdir(parents=True, exist_ok=True)
    raw_dir = cand_dir / "_raw"
    raw_dir.mkdir(parents=True, exist_ok=True)

    tasks: list[tuple[dict, int, dict]] = []
    for place in discovered:
        for c_idx, cand in enumerate(place["candidates"][: args.per_place]):
            tasks.append((place, c_idx, cand))

    print(
        f"Downloading & resizing {len(tasks)} candidate thumbnails "
        f"(max_concurrency={MAX_CONCURRENCY})...",
        flush=True,
    )
    semaphore = asyncio.Semaphore(MAX_CONCURRENCY)
    pace_lock = asyncio.Lock()
    last_ts = 0.0
    limits = httpx.Limits(
        max_connections=MAX_CONCURRENCY,
        max_keepalive_connections=MAX_CONCURRENCY,
    )

    async with httpx.AsyncClient(
        headers={"User-Agent": USER_AGENT},
        timeout=httpx.Timeout(20.0),
        follow_redirects=True,
        limits=limits,
    ) as client:

        async def dl_one(place: dict, c_idx: int, cand: dict) -> None:
            nonlocal last_ts
            out_name = f"{place['catalog_idx']:04d}_{place['slug']}_c{c_idx}.jpg"
            out_path = cand_dir / out_name
            if out_path.is_file() and out_path.stat().st_size > 0:
                cand["local_preview"] = str(out_path)
                cand["preview_bytes"] = out_path.stat().st_size
                return
            data: bytes | None = None
            async with semaphore:
                for attempt in range(3):
                    async with pace_lock:
                        wait = 0.35 - (time.monotonic() - last_ts)
                        if wait > 0:
                            await asyncio.sleep(wait)
                        last_ts = time.monotonic()
                    try:
                        resp = await client.get(cand["thumb_url"])
                        if resp.status_code == 200:
                            data = resp.content
                            break
                        if resp.status_code in {429, 503}:
                            retry_after = int(resp.headers.get("retry-after") or 20) + 2
                            async with pace_lock:
                                last_ts = time.monotonic() + retry_after
                            await asyncio.sleep(retry_after)
                            continue
                        break
                    except httpx.HTTPError:
                        await asyncio.sleep(1.0 * (attempt + 1))
            if not data:
                return
            ext = (
                ".png"
                if ".png" in cand["thumb_url"].lower()
                else ".webp"
                if ".webp" in cand["thumb_url"].lower()
                else ".jpg"
            )
            raw_path = raw_dir / f"{place['catalog_idx']:04d}_{c_idx}{ext}"
            raw_path.write_bytes(data)
            try:
                w, h, size = resize_to_jpeg(raw_path, out_path)
                cand["local_preview"] = str(out_path)
                cand["preview_width"] = w
                cand["preview_height"] = h
                cand["preview_bytes"] = size
            except subprocess.CalledProcessError:
                if out_path.exists():
                    out_path.unlink()
            finally:
                if raw_path.exists():
                    raw_path.unlink()

        await asyncio.gather(*(dl_one(p, idx, c) for p, idx, c in tasks))

    if raw_dir.exists():
        shutil.rmtree(raw_dir, ignore_errors=True)

    args.candidates.write_text(
        json.dumps(discovered, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    ready = sum(1 for p in discovered for c in p["candidates"] if c.get("local_preview"))
    print(f"Downloaded & resized {ready} candidate previews in {cand_dir}", flush=True)
    return 0


def cmd_discover(args: argparse.Namespace) -> int:
    return asyncio.run(_run_discover(args))


def cmd_download(args: argparse.Namespace) -> int:
    return asyncio.run(_run_download(args))


def cmd_apply(args: argparse.Namespace) -> int:
    """Apply visually-approved Commons manifest + remove dead Google URLs from catalog."""
    catalog: list[dict] = json.loads(args.catalog.read_text(encoding="utf-8"))
    approved: dict[str, list[dict]] = json.loads(args.approved.read_text(encoding="utf-8"))

    dead_urls: set[str] = set()
    if args.scan_csv and args.scan_csv.is_file():
        with args.scan_csv.open(encoding="utf-8", newline="") as f:
            for row in csv.DictReader(f):
                if str(row.get("status") or "").strip() != "200":
                    dead_urls.add(row["url"].strip())

    places_dir: Path = args.places_dir
    places_dir.mkdir(parents=True, exist_ok=True)
    keep_files: set[str] = set()
    total_bytes = 0
    used_slugs: set[str] = set()

    by_idx = {int(k): v for k, v in approved.items()}

    for idx, row in enumerate(catalog):
        old_urls = [
            u
            for u in (row.get("photo_urls") or [])
            if isinstance(u, str)
            and u.strip()
            and not u.startswith("/images/places/")
            and u.strip() not in dead_urls
        ]

        chosen = by_idx.get(idx) or []
        if row.get("category") not in ALLOWED_CATEGORIES:
            chosen = []
        chosen = chosen[:MAX_PHOTOS_PER_PLACE]

        new_local_urls: list[str] = []
        licensed_entries: list[dict[str, str]] = []

        if chosen:
            base_slug = slugify(row["name_vi"])
            if base_slug in used_slugs:
                base_slug = f"{base_slug}-{idx}"
            used_slugs.add(base_slug)

            for p_no, item in enumerate(chosen, start=1):
                src_preview = Path(item["local_preview"])
                if not src_preview.is_file():
                    raise FileNotFoundError(f"Missing preview file: {src_preview}")
                filename = f"{base_slug}-{p_no}.jpg"
                dst_file = places_dir / filename
                shutil.copy2(src_preview, dst_file)
                fsize = dst_file.stat().st_size
                if fsize > MAX_FILE_BYTES:
                    raise ValueError(f"{dst_file} exceeds 120 KB ({fsize} bytes)")
                total_bytes += fsize
                if total_bytes > MAX_TOTAL_BYTES:
                    raise ValueError(f"Total images size exceeds 15 MB ({total_bytes} bytes)")
                keep_files.add(filename)
                public_url = f"/images/places/{filename}"
                new_local_urls.append(public_url)
                lic_url = str(item["license_url"]).strip()
                if lic_url.startswith("http://"):
                    lic_url = "https://" + lic_url[len("http://") :]
                licensed_entries.append(
                    {
                        "url": public_url,
                        "source": "Wikimedia Commons",
                        "author": item["author"],
                        "license": item["license"],
                        "license_url": lic_url,
                        "source_url": item["source_url"],
                    }
                )

        row["photo_urls"] = new_local_urls + old_urls
        if licensed_entries:
            row["photos"] = licensed_entries
        else:
            row.pop("photos", None)

    for existing in places_dir.glob("*.jpg"):
        if existing.name not in keep_files:
            existing.unlink()

    args.catalog.write_text(
        json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    if args.snapshot and args.snapshot.is_file():
        snap = json.loads(args.snapshot.read_text(encoding="utf-8"))
        by_name_vi = {p["name_vi"]: p for p in catalog}
        for sample in snap.get("sampleDayPlaces") or []:
            cat_row = by_name_vi.get(sample["name_vi"])
            if cat_row is not None:
                sample["photo_url"] = next(
                    (
                        u
                        for u in cat_row.get("photo_urls") or []
                        if "googleusercontent.com" not in u
                    ),
                    None,
                )
        args.snapshot.write_text(
            json.dumps(snap, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )

    print(
        f"Applied {len(keep_files)} licensed Commons photos across "
        f"{sum(1 for idx in by_idx if by_idx[idx])} places "
        f"({total_bytes / 1024:.1f} KB total); removed {len(dead_urls)} dead URLs.",
        flush=True,
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    root = Path(__file__).resolve().parents[3]
    default_catalog = root / "server/app/db/places_catalog.json"
    default_snapshot = root / "client/src/lib/catalogSnapshot.json"
    default_places_dir = root / "client/public/images/places"

    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_disc = sub.add_parser("discover", help="Search Wikimedia Commons API for candidate photos")
    p_disc.add_argument("--catalog", type=Path, default=default_catalog)
    p_disc.add_argument("--out", type=Path, required=True)
    p_disc.set_defaults(func=cmd_discover)

    p_dl = sub.add_parser("download", help="Download and resize candidate previews via sips")
    p_dl.add_argument("--candidates", type=Path, required=True)
    p_dl.add_argument("--dir", type=Path, required=True)
    p_dl.add_argument("--per-place", type=int, default=3)
    p_dl.set_defaults(func=cmd_download)

    p_app = sub.add_parser("apply", help="Apply visually-approved Commons manifest to catalog")
    p_app.add_argument("--catalog", type=Path, default=default_catalog)
    p_app.add_argument("--snapshot", type=Path, default=default_snapshot)
    p_app.add_argument("--places-dir", type=Path, default=default_places_dir)
    p_app.add_argument("--approved", type=Path, required=True)
    p_app.add_argument("--scan-csv", type=Path, default=None)
    p_app.set_defaults(func=cmd_apply)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())

"""Tạo trang HTML tĩnh duyệt kết quả crawl địa điểm bằng mắt và gộp quyết định vào CSV.

Chỉ dùng thư viện chuẩn Python (không cần cài gói ngoài).

Cách dùng:
    python server/scripts/place_crawl/review_page.py
    python server/scripts/place_crawl/review_page.py build \
        --csv server/app/db/places_verification.csv \
        --cache-dir server/scripts/.cache/gmaps \
        --output server/scripts/.cache/review.html
    python server/scripts/place_crawl/review_page.py merge review_decisions.csv
"""

from __future__ import annotations

import argparse
import csv
import html
import importlib.util
import json
import os
import re
import sys
import unicodedata
from collections import Counter
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any
from urllib.parse import quote

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_VERIFICATION_CSV = REPO_ROOT / "server" / "app" / "db" / "places_verification.csv"
DEFAULT_CACHE_DIR = REPO_ROOT / "server" / "scripts" / ".cache" / "gmaps"
DEFAULT_OUTPUT_HTML = REPO_ROOT / "server" / "scripts" / ".cache" / "review.html"
HCMC_DATA_PATH = REPO_ROOT / "server" / "app" / "db" / "hcmc_data.py"

DECISION_COLUMNS: tuple[str, ...] = ("name", "human_checked", "photo_approved", "note")
MERGE_UPDATE_COLUMNS: tuple[str, ...] = ("human_checked", "photo_approved", "note")
PHOTO_CANDIDATES: tuple[str, ...] = ("photo.jpg", "photo.webp", "photo.jpeg", "photo.png")
STATUS_ORDER: tuple[str, ...] = ("VERIFIED", "MOVED", "CLOSED", "NOT_FOUND")
STATUS_CSS_CLASSES: dict[str, str] = {
    "VERIFIED": "status-verified",
    "MOVED": "status-moved",
    "CLOSED": "status-closed",
    "NOT_FOUND": "status-not-found",
}


def normalize_name(text: str | None) -> str:
    """Chuẩn hóa tên: bỏ dấu (gồm đ/Đ), chữ thường, bỏ ký tự đặc biệt, gộp khoảng trắng."""
    if not text:
        return ""
    replaced = str(text).replace("đ", "d").replace("Đ", "D")
    decomposed = unicodedata.normalize("NFKD", replaced)
    no_accents = "".join(ch for ch in decomposed if not unicodedata.combining(ch)).lower()
    cleaned = re.sub(r"[^a-z0-9\s]", " ", no_accents)
    return re.sub(r"\s+", " ", cleaned).strip()


def slugify(name: str) -> str:
    """Chuyển tên địa điểm thành slug nối bằng dấu gạch ngang."""
    return normalize_name(name).replace(" ", "-")


def _alt_slugify(name: str) -> str:
    """Slug dự phòng (bỏ ký tự đặc biệt không chèn khoảng trắng) phòng khác quy ước tên thư mục."""
    replaced = str(name).replace("đ", "d").replace("Đ", "D")
    decomposed = unicodedata.normalize("NFKD", replaced)
    no_accents = "".join(ch for ch in decomposed if not unicodedata.combining(ch)).lower()
    cleaned = re.sub(r"[^a-z0-9\s]", "", no_accents)
    return re.sub(r"\s+", "-", cleaned.strip())


def _safe_http_url(url: str) -> str:
    """Chỉ chấp nhận URL http/https để tránh chèn javascript: vào thuộc tính href."""
    cleaned = (url or "").strip()
    if cleaned.startswith(("https://", "http://")):
        return cleaned
    return ""


def _relative_asset_url(target_file: Path, html_dir: Path) -> str:
    """Tính đường dẫn tương đối kiểu POSIX từ thư mục chứa HTML tới file ảnh cache."""
    rel_path = os.path.relpath(target_file, start=html_dir)
    parts = Path(rel_path).parts
    encoded = [part if part in (".", "..") else quote(part, safe="") for part in parts]
    return "/".join(encoded)


def _find_cache_entry_dir(cache_dir: Path, name: str) -> Path | None:
    """Tìm thư mục cache của địa điểm theo slug chính và slug dự phòng."""
    if not name:
        return None
    primary = slugify(name)
    if primary:
        candidate = cache_dir / primary
        if candidate.is_dir():
            return candidate
    alt = _alt_slugify(name)
    if alt and alt != primary:
        candidate = cache_dir / alt
        if candidate.is_dir():
            return candidate
    return None


def _load_result_json(entry_dir: Path | None) -> dict[str, Any]:
    """Đọc file ``result.json`` trong cache nếu có; trả về dict rỗng nếu thiếu hoặc lỗi."""
    if entry_dir is None:
        return {}
    result_path = entry_dir / "result.json"
    if not result_path.is_file():
        return {}
    try:
        data = json.loads(result_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def _load_old_addresses(hcmc_data_path: Path | None) -> tuple[dict[str, str], dict[str, str]]:
    """Nạp bảng tra địa chỉ cũ từ ``hcmc_data.py`` bằng importlib (không bắt buộc tồn tại)."""
    if hcmc_data_path is None or not hcmc_data_path.is_file():
        return {}, {}
    try:
        spec = importlib.util.spec_from_file_location("hcmc_data_review", hcmc_data_path)
        if spec is None or spec.loader is None:
            return {}, {}
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        places = getattr(module, "PLACES", [])
    except Exception:
        return {}, {}

    exact_map: dict[str, str] = {}
    norm_map: dict[str, str] = {}
    for place in places:
        if not isinstance(place, Mapping):
            continue
        address = str(place.get("address") or "").strip()
        name = str(place.get("name") or "").strip()
        if not address or not name:
            continue
        exact_map[name] = address
        norm = normalize_name(name)
        if norm and norm not in norm_map:
            norm_map[norm] = address
    return exact_map, norm_map


def _format_distance(raw_distance: str) -> str:
    """Định dạng khoảng cách mét gọn gàng để hiển thị trên thẻ."""
    cleaned = (raw_distance or "").strip()
    if not cleaned:
        return "—"
    try:
        val = float(cleaned)
    except ValueError:
        return cleaned
    if val >= 1000:
        return f"{val / 1000:.2f} km ({val:.0f} m)"
    return f"{val:.0f} m"


def load_review_items(
    csv_path: Path,
    cache_dir: Path,
    output_html: Path,
    hcmc_data_path: Path | None = HCMC_DATA_PATH,
) -> list[dict[str, Any]]:
    """Đọc ``places_verification.csv`` và ghép đường dẫn ảnh/thông tin từ thư mục cache."""
    if not csv_path.is_file():
        raise FileNotFoundError(f"Không tìm thấy file CSV kiểm chứng: {csv_path}")

    exact_addr, norm_addr = _load_old_addresses(hcmc_data_path)
    html_dir = output_html.parent

    items: list[dict[str, Any]] = []
    with csv_path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        for idx, row in enumerate(reader, start=1):
            name = (row.get("name") or "").strip()
            name_vi = (row.get("name_vi") or "").strip() or name
            entry_dir = _find_cache_entry_dir(cache_dir, name)
            result_data = _load_result_json(entry_dir)

            old_address = (
                (row.get("address") or "").strip()
                or (row.get("old_address") or "").strip()
                or str(
                    result_data.get("old_address") or result_data.get("input_address") or ""
                ).strip()
                or exact_addr.get(name, "")
                or norm_addr.get(normalize_name(name), "")
            )
            gmaps_address = str(
                result_data.get("gmaps_address") or result_data.get("address") or ""
            ).strip()
            if not gmaps_address and isinstance(result_data.get("parsed"), Mapping):
                gmaps_address = str(result_data["parsed"].get("address") or "").strip()

            shot_rel = ""
            photo_rel = ""
            if entry_dir is not None:
                shot_file = entry_dir / "shot.png"
                if shot_file.is_file():
                    shot_rel = _relative_asset_url(shot_file, html_dir)
                for candidate_name in PHOTO_CANDIDATES:
                    photo_file = entry_dir / candidate_name
                    if photo_file.is_file():
                        photo_rel = _relative_asset_url(photo_file, html_dir)
                        break

            items.append(
                {
                    "index": idx,
                    "name": name,
                    "name_vi": name_vi,
                    "slug": slugify(name),
                    "district": (row.get("district") or "").strip(),
                    "old_address": old_address,
                    "gmaps_name": (row.get("gmaps_name") or "").strip(),
                    "gmaps_address": gmaps_address,
                    "status": (row.get("status") or "").strip().upper(),
                    "distance_m": (row.get("distance_m") or "").strip(),
                    "distance_label": _format_distance(row.get("distance_m") or ""),
                    "new_lat": (row.get("new_lat") or "").strip(),
                    "new_lng": (row.get("new_lng") or "").strip(),
                    "closed_status": (row.get("closed_status") or "").strip(),
                    "source_url": _safe_http_url(row.get("source_url") or ""),
                    "raw_source_url": (row.get("source_url") or "").strip(),
                    "photo_found": (row.get("photo_found") or "").strip(),
                    "ai_tier": (row.get("ai_tier") or "").strip(),
                    "ai_screen": (row.get("ai_screen") or "").strip().upper(),
                    "ai_note": (row.get("ai_note") or "").strip(),
                    "human_checked": (row.get("human_checked") or "").strip().lower(),
                    "photo_approved": (row.get("photo_approved") or "").strip().lower(),
                    "note": (row.get("note") or "").strip(),
                    "checked_at": (row.get("checked_at") or "").strip(),
                    "shot_rel": shot_rel,
                    "photo_rel": photo_rel,
                }
            )
    return items


def _esc(value: Any) -> str:
    """Escape HTML đầy đủ (gồm dấu nháy đơn/kép) cho mọi chuỗi dữ liệu."""
    return html.escape(str(value if value is not None else ""), quote=True)


def _render_card(item: Mapping[str, Any]) -> str:
    """Render một thẻ địa điểm HTML (toàn bộ dữ liệu đều được escape chống XSS)."""
    status = str(item.get("status") or "")
    status_cls = STATUS_CSS_CLASSES.get(status, "status-other")
    status_label = status or "KHÔNG RÕ"

    ai_screen = str(item.get("ai_screen") or "")
    if ai_screen == "NGHI_VAN":
        ai_badge_cls = "ai-badge ai-nghi-van"
        ai_label = "AI: NGHI_VAN"
        card_extra_cls = " is-nghi-van"
    elif ai_screen == "OK":
        ai_badge_cls = "ai-badge ai-ok"
        ai_label = "AI: OK"
        card_extra_cls = ""
    else:
        ai_badge_cls = "ai-badge ai-empty"
        ai_label = f"AI: {ai_screen}" if ai_screen else "AI: Chưa sàng"
        card_extra_cls = ""

    name = str(item.get("name") or "")
    name_vi = str(item.get("name_vi") or "")
    gmaps_name = str(item.get("gmaps_name") or "")
    district = str(item.get("district") or "")
    old_address = str(item.get("old_address") or "")
    gmaps_address = str(item.get("gmaps_address") or "")
    closed_status = str(item.get("closed_status") or "")
    ai_note = str(item.get("ai_note") or "")
    source_url = str(item.get("source_url") or "")
    shot_rel = str(item.get("shot_rel") or "")
    photo_rel = str(item.get("photo_rel") or "")
    human_checked = str(item.get("human_checked") or "")
    photo_approved = str(item.get("photo_approved") or "")
    note = str(item.get("note") or "")

    search_blob = " ".join(
        part
        for part in (name, name_vi, gmaps_name, district, old_address, gmaps_address, status)
        if part
    ).lower()

    if shot_rel:
        shot_block = (
            f'<button type="button" class="media-thumb zoom-trigger" '
            f'data-full-src="{_esc(shot_rel)}" '
            f'data-caption="Ảnh chụp màn hình: {_esc(name_vi)}" '
            f'title="Bấm để xem ảnh chụp màn hình cỡ lớn">'
            f'<img src="{_esc(shot_rel)}" alt="Ảnh chụp Google Maps của {_esc(name_vi)}" '
            f'loading="lazy">'
            f'<span class="media-cap">Ảnh chụp màn hình (bấm phóng to)</span>'
            f"</button>"
        )
    else:
        shot_block = (
            '<div class="media-missing"><span>Không có ảnh chụp màn hình (shot.png)</span></div>'
        )

    if photo_rel:
        photo_block = (
            f'<button type="button" class="media-thumb zoom-trigger" '
            f'data-full-src="{_esc(photo_rel)}" '
            f'data-caption="Ảnh địa điểm: {_esc(name_vi)}" '
            f'title="Bấm để xem ảnh địa điểm cỡ lớn">'
            f'<img src="{_esc(photo_rel)}" alt="Ảnh địa điểm {_esc(name_vi)}" loading="lazy">'
            f'<span class="media-cap">Ảnh photo.jpg (bấm phóng to)</span>'
            f"</button>"
        )
    else:
        photo_block = (
            '<div class="media-missing"><span>Không có ảnh địa điểm (photo.jpg)</span></div>'
        )

    source_html = (
        f'<a class="source-link" href="{_esc(source_url)}" target="_blank" '
        f'rel="noopener noreferrer">Mở trên Google Maps ↗</a>'
        if source_url
        else '<span class="muted">Không có link nguồn</span>'
    )

    name_en_line = (
        f'<span class="name-en">({_esc(name)})</span>' if name and name != name_vi else ""
    )
    gmaps_addr_row = (
        f'<div class="meta-row"><span class="meta-label">Địa chỉ Maps:</span> '
        f"<span>{_esc(gmaps_address)}</span></div>"
        if gmaps_address
        else ""
    )
    closed_html = (
        f'<span class="closed-pill">Đóng cửa: {_esc(closed_status)}</span>' if closed_status else ""
    )
    ai_note_html = (
        f'<div class="ai-note"><strong>Ghi chú AI:</strong> {_esc(ai_note)}</div>'
        if ai_note
        else ""
    )

    hc_yes_cls = " active-yes" if human_checked == "yes" else ""
    hc_no_cls = " active-no" if human_checked == "no" else ""
    pa_yes_cls = " active-yes" if photo_approved == "yes" else ""
    pa_no_cls = " active-no" if photo_approved == "no" else ""

    tier = str(item.get("ai_tier") or "")
    tier_badge = f'<span class="ai-badge tier-badge">{_esc(tier or "Chưa phân loại")}</span>'
    details_start = details_end = ""
    if tier == "OK_AUTO":
        details_start = f"<details><summary>{tier_badge} {_esc(name_vi)}</summary>"
        details_end = "</details>"
        tier_badge = ""

    return f"""
    <article class="place-card{card_extra_cls}"
      data-card="place"
      data-index="{_esc(item.get("index", ""))}"
      data-name="{_esc(name)}"
      data-status="{_esc(status)}"
      data-ai-tier="{_esc(tier)}"
      data-ai-screen="{_esc(ai_screen)}"
      data-human-checked="{_esc(human_checked)}"
      data-photo-approved="{_esc(photo_approved)}"
      data-note="{_esc(note)}"
      data-search="{_esc(search_blob)}">
      {details_start}
      <div class="card-grid">
        <div class="card-info">
          <div class="card-top">
            <span class="card-num">#{_esc(item.get("index", ""))}</span>
            <span class="badge {status_cls}">{_esc(status_label)}</span>
            <span class="dist-pill">Cách {_esc(item.get("distance_label", "—"))}</span>
            <span class="{ai_badge_cls}">{_esc(ai_label)}</span>
            {tier_badge}
            {closed_html}
          </div>

          <h2 class="place-title">{_esc(name_vi)} {name_en_line}</h2>

          <div class="meta-list">
            <div class="meta-row">
              <span class="meta-label">Tên Google Maps:</span>
              <span class="gmaps-name">{_esc(gmaps_name or "—")}</span>
            </div>
            <div class="meta-row">
              <span class="meta-label">Quận:</span>
              <span>{_esc(district or "—")}</span>
            </div>
            <div class="meta-row">
              <span class="meta-label">Địa chỉ cũ:</span>
              <span>{_esc(old_address or "—")}</span>
            </div>
            {gmaps_addr_row}
            <div class="meta-row">
              <span class="meta-label">Nguồn:</span>
              {source_html}
            </div>
          </div>

          {ai_note_html}
        </div>

        <div class="card-media">
          {shot_block}
          {photo_block}
        </div>
      </div>

      <div class="decision-bar">
        <div class="decision-group" role="group" aria-label="Duyệt địa điểm">
          <span class="group-label">Địa điểm:</span>
          <button
            type="button"
            class="btn-choice{hc_yes_cls}"
            data-field="human_checked"
            data-value="yes"
          >[1] Đúng chỗ</button>
          <button
            type="button"
            class="btn-choice{hc_no_cls}"
            data-field="human_checked"
            data-value="no"
          >[2] Sai chỗ</button>
        </div>
        <div class="decision-group" role="group" aria-label="Duyệt ảnh">
          <span class="group-label">Ảnh:</span>
          <button
            type="button"
            class="btn-choice{pa_yes_cls}"
            data-field="photo_approved"
            data-value="yes"
          >[3] Ảnh đúng</button>
          <button
            type="button"
            class="btn-choice{pa_no_cls}"
            data-field="photo_approved"
            data-value="no"
          >[4] Ảnh sai</button>
        </div>
        <label class="note-wrap">
          <span class="group-label">Ghi chú:</span>
          <input
            type="text"
            class="note-input"
            value="{_esc(note)}"
            placeholder="Nhập note nếu cần..."
          >
        </label>
      </div>
      {details_end}
    </article>"""


def render_review_html(items: Sequence[Mapping[str, Any]]) -> str:
    """Tạo chuỗi tài liệu HTML tĩnh hoàn chỉnh cho trang duyệt địa điểm."""
    total = len(items)
    review_count = sum(it.get("ai_tier") == "CAN_XEM" for it in items)
    status_counts = Counter(str(it.get("status") or "") for it in items)
    ordered_statuses = list(STATUS_ORDER)
    for st in sorted(status_counts):
        if st and st not in ordered_statuses:
            ordered_statuses.append(st)

    status_buttons_html = "\n".join(
        f'<button type="button" class="filter-btn" data-filter="status:{_esc(st)}">'
        f'{_esc(st)} <span class="pill-count" data-count-for="status:{_esc(st)}">'
        f"{status_counts.get(st, 0)}</span></button>"
        for st in ordered_statuses
    )

    cards_html = "\n".join(_render_card(item) for item in items)
    if not cards_html:
        cards_html = '<div class="empty-state">Chưa có dòng dữ liệu nào trong CSV kiểm chứng.</div>'

    nghi_van_count = sum(1 for it in items if str(it.get("ai_screen") or "") == "NGHI_VAN")
    unchecked_count = sum(1 for it in items if not str(it.get("human_checked") or ""))

    return f"""<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Duyệt địa điểm TP.HCM ({total} nơi)</title>
  <style>
    :root {{
      --bg: #f4f6f9;
      --surface: #ffffff;
      --border: #dde3ec;
      --text: #16202a;
      --muted: #5a6778;
      --accent: #1d4ed8;
      --accent-soft: #eff6ff;
      --yes-bg: #15803d;
      --no-bg: #b91c1c;
    }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      font-size: 14px;
      line-height: 1.45;
    }}
    .toolbar {{
      position: sticky;
      top: 0;
      z-index: 20;
      background: rgba(255, 255, 255, 0.96);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--border);
      padding: 10px 18px;
      box-shadow: 0 2px 10px rgba(15, 23, 42, 0.05);
    }}
    .toolbar-top {{
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 8px;
    }}
    .toolbar-title {{
      display: flex;
      align-items: baseline;
      gap: 12px;
      flex-wrap: wrap;
    }}
    .toolbar-title h1 {{
      margin: 0;
      font-size: 17px;
      font-weight: 700;
    }}
    .stats {{
      color: var(--muted);
      font-size: 13px;
    }}
    .stats strong {{ color: var(--text); }}
    .toolbar-actions {{
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }}
    .btn-primary {{
      background: var(--accent);
      color: #fff;
      border: none;
      border-radius: 7px;
      padding: 7px 13px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }}
    .btn-primary:hover {{ background: #1e40af; }}
    .btn-secondary {{
      background: #fff;
      color: var(--muted);
      border: 1px solid var(--border);
      border-radius: 7px;
      padding: 6px 11px;
      font-size: 12px;
      cursor: pointer;
    }}
    .btn-secondary:hover {{ color: var(--text); border-color: #94a3b8; }}
    .toolbar-filters {{
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }}
    .filter-btn {{
      border: 1px solid var(--border);
      background: #fff;
      color: var(--text);
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }}
    .filter-btn:hover {{ border-color: #94a3b8; }}
    .filter-btn.active {{
      background: var(--accent);
      border-color: var(--accent);
      color: #fff;
    }}
    .filter-btn.active .pill-count {{
      background: rgba(255, 255, 255, 0.25);
      color: #fff;
    }}
    .pill-count {{
      background: #edf2f7;
      color: #334155;
      border-radius: 999px;
      padding: 0 6px;
      font-size: 11px;
      font-weight: 700;
    }}
    .search-box {{
      margin-left: auto;
      padding: 5px 10px;
      border: 1px solid var(--border);
      border-radius: 7px;
      font-size: 13px;
      min-width: 210px;
    }}
    .shortcut-hint {{
      margin-top: 6px;
      font-size: 12px;
      color: var(--muted);
    }}
    .shortcut-hint kbd {{
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      padding: 1px 5px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      color: var(--text);
    }}
    main {{
      max-width: 1340px;
      margin: 14px auto 48px;
      padding: 0 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }}
    .place-card {{
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
      transition: border-color 0.12s ease, box-shadow 0.12s ease;
    }}
    .place-card.is-nghi-van {{
      border-left: 4px solid #dc2626;
    }}
    .place-card.is-active {{
      border-color: var(--accent);
      box-shadow: 0 0 0 2px rgba(29, 78, 216, 0.22);
    }}
    .place-card.is-hidden {{
      display: none;
    }}
    .card-grid {{
      display: grid;
      grid-template-columns: minmax(340px, 1.1fr) minmax(320px, 1fr);
      gap: 14px;
      align-items: start;
    }}
    @media (max-width: 920px) {{
      .card-grid {{ grid-template-columns: 1fr; }}
      .search-box {{ margin-left: 0; width: 100%; }}
    }}
    .card-top {{
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-bottom: 6px;
    }}
    .card-num {{
      font-weight: 700;
      color: var(--muted);
      font-size: 12px;
    }}
    .badge {{
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.02em;
      border: 1px solid transparent;
    }}
    .status-verified {{ background: #dcfce7; color: #15803d; border-color: #86efac; }}
    .status-moved {{ background: #fef3c7; color: #b45309; border-color: #fcd34d; }}
    .status-closed {{ background: #fee2e2; color: #b91c1c; border-color: #fca5a5; }}
    .status-not-found {{ background: #f3e8ff; color: #6b21a8; border-color: #d8b4fe; }}
    .status-other {{ background: #f1f5f9; color: #334155; border-color: #cbd5e1; }}
    .dist-pill {{
      background: #f1f5f9;
      color: #334155;
      border-radius: 999px;
      padding: 2px 8px;
      font-size: 11px;
      font-weight: 600;
    }}
    [data-ai-tier="OK_AUTO"] .tier-badge {{ background: #d1fae5; color: #065f46; }}
    [data-ai-tier="CAN_XEM"] .tier-badge {{ background: #fef3c7; color: #78350f; }}
    [data-ai-tier="LOAI"] .tier-badge {{ background: #fee2e2; color: #991b1b; }}
    .place-card summary {{ padding: 12px; cursor: pointer; }}
    .ai-badge {{
      border-radius: 999px;
      padding: 2px 8px;
      font-size: 11px;
      font-weight: 700;
    }}
    .ai-ok {{ background: #e0f2fe; color: #0369a1; }}
    .ai-nghi-van {{ background: #fee2e2; color: #991b1b; }}
    .ai-empty {{ background: #f8fafc; color: #64748b; border: 1px dashed #cbd5e1; }}
    .closed-pill {{
      background: #7f1d1d;
      color: #fff;
      border-radius: 6px;
      padding: 2px 7px;
      font-size: 11px;
      font-weight: 600;
    }}
    .place-title {{
      margin: 0 0 6px;
      font-size: 16px;
      font-weight: 700;
      line-height: 1.3;
    }}
    .name-en {{
      font-weight: 400;
      font-size: 13px;
      color: var(--muted);
    }}
    .meta-list {{
      display: flex;
      flex-direction: column;
      gap: 3px;
    }}
    .meta-row {{
      font-size: 13px;
    }}
    .meta-label {{
      color: var(--muted);
      font-weight: 600;
      margin-right: 4px;
    }}
    .gmaps-name {{
      font-weight: 600;
      color: #0f172a;
    }}
    .source-link {{
      color: var(--accent);
      text-decoration: none;
      font-weight: 600;
    }}
    .source-link:hover {{ text-decoration: underline; }}
    .muted {{ color: var(--muted); }}
    .ai-note {{
      margin-top: 8px;
      padding: 7px 10px;
      background: #fffbeb;
      border: 1px solid #fde68a;
      border-radius: 7px;
      font-size: 13px;
      color: #78350f;
    }}
    .card-media {{
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }}
    .media-thumb {{
      position: relative;
      display: flex;
      flex-direction: column;
      padding: 0;
      border: 1px solid var(--border);
      border-radius: 8px;
      overflow: hidden;
      background: #0f172a;
      cursor: zoom-in;
      text-align: left;
    }}
    .media-thumb img {{
      width: 100%;
      height: 175px;
      object-fit: cover;
      display: block;
    }}
    .media-cap {{
      background: #f8fafc;
      color: var(--muted);
      font-size: 11px;
      padding: 4px 8px;
      border-top: 1px solid var(--border);
    }}
    .media-missing {{
      height: 198px;
      border: 1px dashed #cbd5e1;
      border-radius: 8px;
      background: #f8fafc;
      color: var(--muted);
      display: flex;
      align-items: center;
      justify-content: center;
      text-align: center;
      padding: 12px;
      font-size: 12px;
    }}
    .decision-bar {{
      margin-top: 10px;
      padding-top: 10px;
      border-top: 1px solid #eef2f7;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
    }}
    .decision-group {{
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }}
    .group-label {{
      font-size: 12px;
      font-weight: 600;
      color: var(--muted);
    }}
    .btn-choice {{
      border: 1px solid #cbd5e1;
      background: #fff;
      color: var(--text);
      border-radius: 7px;
      padding: 5px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }}
    .btn-choice:hover {{ border-color: #64748b; }}
    .btn-choice.active-yes {{
      background: var(--yes-bg);
      border-color: var(--yes-bg);
      color: #fff;
    }}
    .btn-choice.active-no {{
      background: var(--no-bg);
      border-color: var(--no-bg);
      color: #fff;
    }}
    .note-wrap {{
      display: flex;
      align-items: center;
      gap: 6px;
      flex: 1;
      min-width: 220px;
    }}
    .note-input {{
      flex: 1;
      padding: 5px 9px;
      border: 1px solid var(--border);
      border-radius: 7px;
      font-size: 13px;
    }}
    .note-input:focus {{
      outline: 2px solid rgba(29, 78, 216, 0.25);
      border-color: var(--accent);
    }}
    .empty-state {{
      text-align: center;
      padding: 36px;
      background: #fff;
      border: 1px dashed var(--border);
      border-radius: 10px;
      color: var(--muted);
    }}
    .lightbox {{
      position: fixed;
      inset: 0;
      z-index: 100;
      background: rgba(15, 23, 42, 0.86);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }}
    .lightbox.open {{ display: flex; }}
    .lightbox-inner {{
      max-width: 94vw;
      max-height: 92vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
    }}
    .lightbox-inner img {{
      max-width: 92vw;
      max-height: 82vh;
      border-radius: 8px;
      box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
      background: #000;
    }}
    .lightbox-bar {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      color: #f8fafc;
      font-size: 13px;
      gap: 12px;
    }}
    .lightbox-close {{
      background: rgba(255, 255, 255, 0.16);
      color: #fff;
      border: 1px solid rgba(255, 255, 255, 0.3);
      border-radius: 6px;
      padding: 4px 10px;
      cursor: pointer;
      font-weight: 600;
    }}
  </style>
</head>
<body>
  <header class="toolbar">
    <div class="toolbar-top">
      <div class="toolbar-title">
        <h1>Duyệt địa điểm TP.HCM</h1>
        <div class="stats" id="stats-bar">
          Đang hiện: <strong id="count-visible">{review_count}</strong>/{total} ·
          Đã duyệt chỗ: <strong id="count-human">0</strong>/{total} ·
          Đã duyệt ảnh: <strong id="count-photo">0</strong>/{total}
        </div>
      </div>
      <div class="toolbar-actions">
        <button type="button" class="btn-secondary" id="btn-accept-auto">
          Chấp nhận tất cả OK_AUTO
        </button>
        <button type="button" class="btn-secondary" id="btn-reset">Xoá lưu cục bộ</button>
        <button type="button" class="btn-primary" id="btn-export">Tải CSV kết quả</button>
      </div>
    </div>

    <div class="toolbar-filters" id="filter-bar">
      <button type="button" class="filter-btn active" data-filter="CAN_XEM">
        Cần xem (CAN_XEM) <span class="pill-count">{review_count}</span>
      </button>
      <button type="button" class="filter-btn" data-filter="all">
        Tất cả <span class="pill-count" data-count-for="all">{total}</span>
      </button>
      <button type="button" class="filter-btn" data-filter="nghi_van">
        Chỉ NGHI_VAN <span class="pill-count" data-count-for="nghi_van">{nghi_van_count}</span>
      </button>
      <button type="button" class="filter-btn" data-filter="unchecked">
        Chỉ chưa duyệt <span class="pill-count" data-count-for="unchecked">{unchecked_count}</span>
      </button>
      {status_buttons_html}
      <input
        type="search"
        id="search-input"
        class="search-box"
        placeholder="Tìm nhanh tên, quận, địa chỉ..."
      >
    </div>

    <div class="shortcut-hint">
      Phím tắt: <kbd>J</kbd> thẻ kế · <kbd>K</kbd> thẻ trước ·
      <kbd>1</kbd> Đúng chỗ · <kbd>2</kbd> Sai chỗ ·
      <kbd>3</kbd> Ảnh đúng · <kbd>4</kbd> Ảnh sai ·
      <kbd>Esc</kbd> đóng ảnh phóng to
    </div>
  </header>

  <main id="cards-container">
{cards_html}
  </main>

  <div class="lightbox" id="lightbox" role="dialog" aria-modal="true" aria-label="Xem ảnh cỡ lớn">
    <div class="lightbox-inner">
      <div class="lightbox-bar">
        <span id="lightbox-caption"></span>
        <button type="button" class="lightbox-close" id="lightbox-close">Đóng (Esc)</button>
      </div>
      <img id="lightbox-img" src="" alt="Ảnh phóng to">
    </div>
  </div>

  <script>
    (() => {{
      const STORAGE_KEY = "travel_ai_hcmc_review_decisions_v1";
      const cards = Array.from(document.querySelectorAll('[data-card="place"]'));
      const filterButtons = Array.from(document.querySelectorAll(".filter-btn"));
      const searchInput = document.getElementById("search-input");
      const exportBtn = document.getElementById("btn-export");
      const resetBtn = document.getElementById("btn-reset");
      const lightbox = document.getElementById("lightbox");
      const lightboxImg = document.getElementById("lightbox-img");
      const lightboxCaption = document.getElementById("lightbox-caption");
      const lightboxClose = document.getElementById("lightbox-close");

      let currentFilter = "CAN_XEM";
      let activeCard = null;
      const state = Object.create(null);

      function loadSavedStorage() {{
        try {{
          const raw = window.localStorage.getItem(STORAGE_KEY);
          if (!raw) return Object.create(null);
          const parsed = JSON.parse(raw);
          return parsed && typeof parsed === "object" ? parsed : Object.create(null);
        }} catch (_) {{
          return Object.create(null);
        }}
      }}

      function saveStorage() {{
        try {{
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        }} catch (_) {{
          // Bỏ qua nếu trình duyệt chặn localStorage
        }}
      }}

      function getCardDecision(card) {{
        const name = card.dataset.name || "";
        return state[name] || {{
          human_checked: card.dataset.humanChecked || "",
          photo_approved: card.dataset.photoApproved || "",
          note: card.dataset.note || "",
        }};
      }}

      function syncCardUI(card) {{
        const dec = getCardDecision(card);
        card.querySelectorAll(".btn-choice").forEach((btn) => {{
          const field = btn.dataset.field;
          const val = btn.dataset.value;
          btn.classList.toggle("active-yes", val === "yes" && dec[field] === "yes");
          btn.classList.toggle("active-no", val === "no" && dec[field] === "no");
        }});
        const noteEl = card.querySelector(".note-input");
        if (noteEl && noteEl.value !== dec.note) {{
          noteEl.value = dec.note;
        }}
      }}

      function setActiveCard(card, scroll) {{
        if (activeCard) activeCard.classList.remove("is-active");
        activeCard = card || null;
        if (activeCard) {{
          activeCard.classList.add("is-active");
          if (scroll) {{
            activeCard.scrollIntoView({{ behavior: "smooth", block: "center" }});
          }}
        }}
      }}

      function isCardUnchecked(card) {{
        const dec = getCardDecision(card);
        return !dec.human_checked;
      }}

      function matchesFilter(card, filterKey) {{
        if (filterKey === "CAN_XEM") return card.dataset.aiTier === "CAN_XEM";
        if (filterKey === "all") return true;
        if (filterKey === "nghi_van") return card.dataset.aiScreen === "NGHI_VAN";
        if (filterKey === "unchecked") return isCardUnchecked(card);
        if (filterKey.startsWith("status:")) {{
          return card.dataset.status === filterKey.slice("status:".length);
        }}
        return true;
      }}

      function updateCounters() {{
        let visibleCount = 0;
        let humanDone = 0;
        let photoDone = 0;
        let nghiVanCount = 0;
        let uncheckedCount = 0;
        const statusCounts = Object.create(null);

        cards.forEach((card) => {{
          if (!card.classList.contains("is-hidden")) visibleCount += 1;
          const dec = getCardDecision(card);
          if (dec.human_checked) humanDone += 1;
          else uncheckedCount += 1;
          if (dec.photo_approved) photoDone += 1;
          if (card.dataset.aiScreen === "NGHI_VAN") nghiVanCount += 1;
          const st = card.dataset.status || "";
          statusCounts[st] = (statusCounts[st] || 0) + 1;
        }});

        document.getElementById("count-visible").textContent = String(visibleCount);
        document.getElementById("count-human").textContent = String(humanDone);
        document.getElementById("count-photo").textContent = String(photoDone);

        document.querySelectorAll("[data-count-for]").forEach((el) => {{
          const key = el.dataset.countFor || "";
          if (key === "all") el.textContent = String(cards.length);
          else if (key === "nghi_van") el.textContent = String(nghiVanCount);
          else if (key === "unchecked") el.textContent = String(uncheckedCount);
          else if (key.startsWith("status:")) {{
            const st = key.slice("status:".length);
            el.textContent = String(statusCounts[st] || 0);
          }}
        }});
      }}

      function applyFilters() {{
        const query = (searchInput.value || "").trim().toLowerCase();
        cards.forEach((card) => {{
          const okFilter = matchesFilter(card, currentFilter);
          const okSearch = !query || (card.dataset.search || "").includes(query);
          card.classList.toggle("is-hidden", !(okFilter && okSearch));
        }});
        if (!activeCard || activeCard.classList.contains("is-hidden")) {{
          const firstVisible = cards.find((c) => !c.classList.contains("is-hidden")) || null;
          setActiveCard(firstVisible, false);
        }}
        updateCounters();
      }}

      function toggleDecision(card, field, value) {{
        if (!card) return;
        const name = card.dataset.name || "";
        if (!state[name]) {{
          state[name] = getCardDecision(card);
        }}
        state[name][field] = state[name][field] === value ? "" : value;
        saveStorage();
        syncCardUI(card);
        updateCounters();
      }}

      function openLightbox(src, caption) {{
        lightboxImg.src = src;
        lightboxCaption.textContent = caption || "";
        lightbox.classList.add("open");
      }}

      function closeLightbox() {{
        lightbox.classList.remove("open");
        lightboxImg.src = "";
      }}

      function csvEscape(val) {{
        const s = String(val == null ? "" : val);
        if (/[",\\r\\n]/.test(s)) {{
          return '"' + s.replace(/"/g, '""') + '"';
        }}
        return s;
      }}

      function exportCsv() {{
        const lines = ["name,human_checked,photo_approved,note"];
        cards.forEach((card) => {{
          const name = card.dataset.name || "";
          const dec = getCardDecision(card);
          lines.push([
            csvEscape(name),
            csvEscape(dec.human_checked || ""),
            csvEscape(dec.photo_approved || ""),
            csvEscape(dec.note || ""),
          ].join(","));
        }});
        const blob = new Blob([lines.join("\\r\\n") + "\\r\\n"], {{
          type: "text/csv;charset=utf-8",
        }});
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "review_decisions.csv";
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      }}

      // Khởi tạo dữ liệu từ CSV + localStorage
      const saved = loadSavedStorage();
      cards.forEach((card) => {{
        const name = card.dataset.name || "";
        const base = {{
          human_checked: card.dataset.humanChecked || "",
          photo_approved: card.dataset.photoApproved || "",
          note: card.dataset.note || "",
        }};
        if (saved[name] && typeof saved[name] === "object") {{
          state[name] = {{
            human_checked: String(saved[name].human_checked ?? base.human_checked),
            photo_approved: String(saved[name].photo_approved ?? base.photo_approved),
            note: String(saved[name].note ?? base.note),
          }};
        }} else {{
          state[name] = base;
        }}
        syncCardUI(card);

        card.addEventListener("click", (ev) => {{
          setActiveCard(card, false);
          const choiceBtn = ev.target.closest(".btn-choice");
          if (choiceBtn) {{
            toggleDecision(card, choiceBtn.dataset.field, choiceBtn.dataset.value);
            return;
          }}
          const zoomBtn = ev.target.closest(".zoom-trigger");
          if (zoomBtn) {{
            openLightbox(zoomBtn.dataset.fullSrc || "", zoomBtn.dataset.caption || "");
          }}
        }});

        const noteEl = card.querySelector(".note-input");
        if (noteEl) {{
          noteEl.addEventListener("input", () => {{
            state[name].note = noteEl.value;
            saveStorage();
          }});
          noteEl.addEventListener("focus", () => setActiveCard(card, false));
        }}
      }});

      filterButtons.forEach((btn) => {{
        btn.addEventListener("click", () => {{
          currentFilter = btn.dataset.filter || "all";
          filterButtons.forEach((b) => b.classList.toggle("active", b === btn));
          applyFilters();
        }});
      }});

      searchInput.addEventListener("input", applyFilters);
      document.getElementById("btn-accept-auto").addEventListener("click", () => {{
        cards.forEach((card) => {{
          if (card.dataset.aiTier !== "OK_AUTO") return;
          const decision = getCardDecision(card);
          decision.human_checked = "yes";
          decision.photo_approved = "yes";
          syncCardUI(card);
        }});
        saveStorage();
        applyFilters();
      }});
      exportBtn.addEventListener("click", exportCsv);

      resetBtn.addEventListener("click", () => {{
        if (!window.confirm("Xoá toàn bộ lựa chọn đã lưu trong trình duyệt và tải lại từ CSV?")) {{
          return;
        }}
        try {{
          window.localStorage.removeItem(STORAGE_KEY);
        }} catch (_) {{}}
        window.location.reload();
      }});

      lightboxClose.addEventListener("click", closeLightbox);
      lightbox.addEventListener("click", (ev) => {{
        if (ev.target === lightbox) closeLightbox();
      }});

      document.addEventListener("keydown", (ev) => {{
        if (ev.key === "Escape") {{
          if (lightbox.classList.contains("open")) {{
            closeLightbox();
          }} else if (document.activeElement && document.activeElement.blur) {{
            document.activeElement.blur();
          }}
          return;
        }}

        const tag = (document.activeElement && document.activeElement.tagName || "").toUpperCase();
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

        const key = ev.key.toLowerCase();
        if (key === "j" || key === "k") {{
          ev.preventDefault();
          const visible = cards.filter((c) => !c.classList.contains("is-hidden"));
          if (!visible.length) return;
          const idx = visible.indexOf(activeCard);
          const nextIdx =
            key === "j"
              ? Math.min(idx + 1, visible.length - 1)
              : Math.max(idx <= 0 ? 0 : idx - 1, 0);
          setActiveCard(visible[idx === -1 ? 0 : nextIdx], true);
        }} else if (key === "1") {{
          toggleDecision(activeCard, "human_checked", "yes");
        }} else if (key === "2") {{
          toggleDecision(activeCard, "human_checked", "no");
        }} else if (key === "3") {{
          toggleDecision(activeCard, "photo_approved", "yes");
        }} else if (key === "4") {{
          toggleDecision(activeCard, "photo_approved", "no");
        }}
      }});

      applyFilters();
    }})();
  </script>
</body>
</html>
"""


def generate_review_page(
    csv_path: Path = DEFAULT_VERIFICATION_CSV,
    cache_dir: Path = DEFAULT_CACHE_DIR,
    output_html: Path = DEFAULT_OUTPUT_HTML,
    hcmc_data_path: Path | None = HCMC_DATA_PATH,
) -> Path:
    """Đọc CSV kiểm chứng + cache và xuất file HTML tĩnh để duyệt bằng mắt."""
    items = load_review_items(
        csv_path=csv_path,
        cache_dir=cache_dir,
        output_html=output_html,
        hcmc_data_path=hcmc_data_path,
    )
    html_text = render_review_html(items)
    output_html.parent.mkdir(parents=True, exist_ok=True)
    output_html.write_text(html_text, encoding="utf-8")
    return output_html


def merge_decisions(
    decisions_csv: Path,
    verification_csv: Path = DEFAULT_VERIFICATION_CSV,
) -> dict[str, int]:
    """Gộp 3 cột ``human_checked``, ``photo_approved``, ``note`` vào ``places_verification.csv``.

    Không chạm tới các cột khác. Nếu có tên trong ``decisions_csv`` không tồn tại trong
    ``verification_csv``, ném ``ValueError`` rõ ràng và không ghi đè file đích.
    """
    if not decisions_csv.is_file():
        raise FileNotFoundError(f"Không tìm thấy file quyết định duyệt: {decisions_csv}")
    if not verification_csv.is_file():
        raise FileNotFoundError(f"Không tìm thấy file CSV kiểm chứng: {verification_csv}")

    with decisions_csv.open("r", encoding="utf-8-sig", newline="") as dec_handle:
        dec_reader = csv.DictReader(dec_handle)
        dec_fields = dec_reader.fieldnames or []
        missing_dec = [col for col in DECISION_COLUMNS if col not in dec_fields]
        if missing_dec:
            raise ValueError(
                f"File {decisions_csv.name} thiếu cột bắt buộc: {', '.join(missing_dec)}"
            )
        decisions: dict[str, dict[str, str]] = {}
        for row in dec_reader:
            name = (row.get("name") or "").strip()
            if not name:
                continue
            decisions[name] = {
                "human_checked": (row.get("human_checked") or "").strip(),
                "photo_approved": (row.get("photo_approved") or "").strip(),
                "note": (row.get("note") or "").strip(),
            }

    with verification_csv.open("r", encoding="utf-8-sig", newline="") as ver_handle:
        ver_reader = csv.DictReader(ver_handle)
        ver_fields = list(ver_reader.fieldnames or [])
        missing_ver = [col for col in ("name", *MERGE_UPDATE_COLUMNS) if col not in ver_fields]
        if missing_ver:
            raise ValueError(
                f"File {verification_csv.name} thiếu cột bắt buộc: {', '.join(missing_ver)}"
            )
        rows = list(ver_reader)

    existing_names = {(row.get("name") or "").strip() for row in rows}
    unknown_names = [name for name in decisions if name not in existing_names]
    if unknown_names:
        sample = ", ".join(unknown_names[:5])
        suffix = f" (và {len(unknown_names) - 5} tên khác)" if len(unknown_names) > 5 else ""
        raise ValueError(
            f"Tên địa điểm không tồn tại trong {verification_csv.name}: {sample}{suffix}"
        )

    updated = 0
    for row in rows:
        name = (row.get("name") or "").strip()
        if name in decisions:
            for col in MERGE_UPDATE_COLUMNS:
                row[col] = decisions[name][col]
            updated += 1

    tmp_path = verification_csv.with_suffix(".csv.tmp")
    with tmp_path.open("w", encoding="utf-8", newline="") as out_handle:
        writer = csv.DictWriter(out_handle, fieldnames=ver_fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    tmp_path.replace(verification_csv)
    return {"updated": updated, "total": len(rows)}


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    """Phân tích tham số dòng lệnh: mặc định là ``build``, hoặc ``merge <decisions.csv>``."""
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    if not raw_argv or (
        raw_argv[0] not in ("build", "merge", "-h", "--help") and raw_argv[0].startswith("-")
    ):
        raw_argv = ["build", *raw_argv]

    parser = argparse.ArgumentParser(
        description="Tạo trang duyệt địa điểm tĩnh (review.html) và gộp kết quả duyệt vào CSV.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    build_cmd = subparsers.add_parser(
        "build",
        help="Tạo file HTML tĩnh từ places_verification.csv và thư mục cache.",
    )
    build_cmd.add_argument(
        "--csv",
        type=Path,
        default=DEFAULT_VERIFICATION_CSV,
        help=f"Đường dẫn file places_verification.csv (mặc định: {DEFAULT_VERIFICATION_CSV}).",
    )
    build_cmd.add_argument(
        "--cache-dir",
        type=Path,
        default=DEFAULT_CACHE_DIR,
        help=f"Thư mục cache ảnh Google Maps (mặc định: {DEFAULT_CACHE_DIR}).",
    )
    build_cmd.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT_HTML,
        help=f"File HTML đầu ra (mặc định: {DEFAULT_OUTPUT_HTML}).",
    )
    build_cmd.add_argument(
        "--hcmc-data",
        type=Path,
        default=HCMC_DATA_PATH,
        help="Đường dẫn hcmc_data.py để bổ sung địa chỉ cũ khi CSV không có cột address.",
    )

    merge_cmd = subparsers.add_parser(
        "merge",
        help="Gộp file review_decisions.csv (tải từ trang duyệt) vào places_verification.csv.",
    )
    merge_cmd.add_argument(
        "decisions_csv",
        type=Path,
        help="Đường dẫn file review_decisions.csv.",
    )
    merge_cmd.add_argument(
        "--csv",
        "--target",
        dest="verification_csv",
        type=Path,
        default=DEFAULT_VERIFICATION_CSV,
        help=f"File places_verification.csv đích (mặc định: {DEFAULT_VERIFICATION_CSV}).",
    )
    return parser.parse_args(raw_argv)


def main(argv: Sequence[str] | None = None) -> int:
    """Điểm vào CLI cho trang duyệt bằng mắt."""
    args = parse_args(argv)
    try:
        if args.command == "build":
            out_path = generate_review_page(
                csv_path=args.csv,
                cache_dir=args.cache_dir,
                output_html=args.output,
                hcmc_data_path=args.hcmc_data,
            )
            print(f"Đã tạo trang duyệt: {out_path}")
            return 0

        if args.command == "merge":
            stats = merge_decisions(
                decisions_csv=args.decisions_csv,
                verification_csv=args.verification_csv,
            )
            print(f"Đã gộp {stats['updated']}/{stats['total']} dòng vào {args.verification_csv}.")
            return 0
    except (FileNotFoundError, ValueError) as exc:
        print(f"Lỗi: {exc}", file=sys.stderr)
        return 1

    return 1


if __name__ == "__main__":
    raise SystemExit(main())

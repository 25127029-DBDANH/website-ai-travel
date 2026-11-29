"""Sàng lại CSV kiểm chứng địa điểm và chỉ cập nhật cột ai_tier."""

import csv
import os
import re
from collections import Counter
from pathlib import Path
from tempfile import NamedTemporaryFile

from parse_gmaps import name_similarity

CSV_PATH = Path(__file__).resolve().parents[2] / "app/db/places_verification.csv"
NOTE = re.compile(
    r"sai|không phải|khong phai|nhầm|logo|menu|mờ|chung cư|văn phòng|thiếu ảnh|"
    r"không có ảnh|watermark",
    re.I,
)
CHAIN = re.compile(
    r"highlands|gong ?cha|phúc long|phuc long|cộng|cong ca phe|starbucks|katinat|the coffee house|"
    r"tocotoco|bosgaurus|l'usine|lama|kfc|lotteria|jollibee|pizza|guta|trung nguyên|trung nguyen",
    re.I,
)


def classify(row: dict[str, str]) -> tuple[str, str]:
    status = row["status"]
    if status in {"NOT_FOUND", "CLOSED"}:
        return "LOAI", "loại/thay thế"
    if status in {"TEMP_CLOSED", "VERIFIED_BY_LOCATION"}:
        return "CAN_XEM", status
    if NOTE.search(row["ai_note"]):
        return "CAN_XEM", "ghi chú có vấn đề"
    if status == "MOVED" and float(row["distance_m"] or 0) > 500:
        name = row["name_vi"] or row["name"]
        if (
            name_similarity(name, row["gmaps_name"], aliases=[row["name"]]) < 0.9
            or CHAIN.search(name)
            or CHAIN.search(row["name"])
        ):
            return "CAN_XEM", "lệch xa"
    if row["photo_found"] != "yes":
        return "CAN_XEM", "thiếu ảnh"
    return "OK_AUTO", "OK tự động"


def rescreen(path: Path) -> tuple[Counter, Counter]:
    tiers = Counter()
    reasons = Counter()
    with path.open(encoding="utf-8-sig", newline="") as source:
        reader = csv.DictReader(source)
        fields = list(reader.fieldnames or [])
        if "ai_tier" not in fields:
            fields.append("ai_tier")
        with NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            temp_path = Path(tmp.name)
        try:
            with temp_path.open("w", encoding="utf-8", newline="") as out:
                writer = csv.DictWriter(out, fieldnames=fields)
                writer.writeheader()
                for row in reader:
                    tier, reason = classify(row)
                    row["ai_tier"] = tier
                    writer.writerow(row)
                    tiers[tier] += 1
                    reasons[reason] += 1
            temp_path.chmod(path.stat().st_mode)
            os.replace(temp_path, path)
        finally:
            temp_path.unlink(missing_ok=True)
    return tiers, reasons


if __name__ == "__main__":
    tiers, reasons = rescreen(CSV_PATH)
    print("ai_tier   Số dòng")
    for tier in ("OK_AUTO", "CAN_XEM", "LOAI"):
        print(f"{tier:9} {tiers[tier]}")
    for reason, count in reasons.most_common():
        print(f"{reason}: {count}")

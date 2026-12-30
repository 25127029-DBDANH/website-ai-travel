"""Build the offline description index from the reviewed catalog and translations."""

import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from app.db.hcmc_data import CATALOG_PATH, PLACES  # noqa: E402

OUTPUT = CATALOG_PATH.with_name("place_descriptions.json")
LANGUAGES = ("vi", "en", "zh", "ko", "ja")

# The Google business category conflicts with the venue's name and catalog type.
OVERRIDES = {
    "Pasteur Street Craft Beer": "Craft beer bar",
    "Chè Thanh Tâm": "dessert",
    "Tiệm chè Bảo Lâm": "dessert",
    "Chè Thái Ý Phương": "dessert",
    "Nem nướng Nha Trang Cô Điệp - Sư Vạn Hạnh": "eatery",
    # A second catalog row has no Google label and an incompatible cuisine code.
    "Hủ Tiếu Thái Lan Pi Thai": "Thai restaurant",
    "Vườn Dê Vàng Bắc Hải": "restaurant",
    "Ốc Bông Quán": "eatery",
    "Ốc Trọc": "eatery",
    "Nhà Sách Văn Học": "bookstore",
    "Calla's Flower and Gifts": "Flower shop",
}


def religious_label(name, label):
    if label not in ("", "Place of worship"):
        return label
    name = unicodedata.normalize("NFC", name).casefold()
    for fragment, term in (
        ("hội quán", "Assembly hall"),
        ("miếu", "Shrine"),
        ("đền", "Temple"),
        ("thien hau", "Temple"),
        ("cao dai", "Cao Dai temple"),
        ("giám mục", "Archbishopric"),
        ("parish church", "Catholic church"),
        ("church", "Church"),
        ("monastery", "Monastery"),
        ("buddhist", "Buddhist temple"),
        ("chùa", "Pagoda"),
        ("tịnh xá", "Buddhist temple"),
    ):
        if fragment in name:
            return term
    return "religious"


def terms():
    result = {}
    for line in (HERE / "place_description_terms.tsv").read_text().splitlines():
        keys, *words = line.split("\t")
        if len(words) != len(LANGUAGES):
            raise ValueError(keys)
        for key in keys.split(";"):
            if key in result:
                raise ValueError(key)
            result[key] = words
    return result


def dish_terms():
    """Dish code -> (pattern matched against the venue name, five phrases). Order = priority."""
    result = {}
    for line in (HERE / "place_description_dishes.tsv").read_text().splitlines():
        code, names, *words = line.split("\t")
        if len(words) != len(LANGUAGES) or code in result:
            raise ValueError(code)
        result[code] = (re.compile(rf"(?<!\w)(?:{names})(?!\w)"), words)
    return result


def named_dishes(name, dishes):
    """Only the venue's own name proves a dish. The catalog's `dishes` and food tags were
    filled per crawl query (a com tam shop is tagged "pho, banh mi"), so they are not used."""
    found = []
    for code, (pattern, _) in dishes.items():
        if match := pattern.search(name):
            found.append((match.start(), code))
            # "bún bò" must not count as "bún" again.
            name = pattern.sub(lambda m: "#" * len(m[0]), name)
    return [code for _, code in sorted(found)]


CUISINE_LABELS = {
    "Vietnamese restaurant": "vn",
    "Chinese restaurant": "chinese",
    "Korean restaurant": "korean",
    "Cantonese restaurant": "cantonese",
    "Vegetarian restaurant": "vegetarian",
    "Japanese restaurant": "japanese",
    "Seafood restaurant": "seafood",
    "Thai restaurant": "thai",
    "泰國餐廳": "thai",
    "Hakka restaurant": "hakka",
}
GENERIC_LABELS = {
    "",
    "Restaurant",
    "Bistro",
    "eatery",
    "restaurant",
    "Family restaurant",
    "Hot pot restaurant",
    "Porridge restaurant",
    "Noodle shop",
    "Chicken restaurant",
}
# "chinese" and "vn" also came from crawl queries, so the name must back them up.
CUISINE_IN_NAME = (
    ("vegetarian", r"\b(?:chay|vegetarian|vegan)\b"),
    ("japanese", r"\b(?:japanese|nhật bản|izakaya|sushi)\b|[ぁ-ヿ]"),
    ("korean", r"\b(?:korean?|hàn quốc)\b|[가-힣]"),
    (
        "chinese",
        r"\b(?:chinese|trung hoa|triều châu|trieu chau|teochew|sủi cảo|há cảo|dimsum|mì gia"
        r"|vịt quay|sanh ky|phát ký|huu ky|trùng khánh)\b|[一-鿿]",
    ),
)
VIETNAMESE_DISHES = {
    "bun_bo", "bun_cha", "bun_dau", "bun_rieu", "bun_mam", "bun_ca", "bun", "pho", "banh_mi",
    "banh_canh", "banh_xeo", "banh_uot", "banh_can", "com_tam", "com_nieu", "hu_tieu",
}  # fmt: skip
IMPLIED = {
    "Pho restaurant": {"pho"},
    "Dim sum restaurant": {"dim_sum", "ha_cao", "sui_cao"},
    "Hot pot restaurant": {"lau"},
    "Sukiyaki restaurant": {"lau"},
    "Rice restaurant": {"com"},
    "Sushi restaurant": {"sushi"},
    "Ramen restaurant": {"ramen", "mi"},
    "Pizza restaurant": {"pizza"},
    "Chinese noodle restaurant": {"mi"},
    "Noodle shop": {"mi", "bun"},
    "Porridge restaurant": {"chao"},
    "Chicken restaurant": {"ga"},
    "Ice cream shop": {"kem"},
    "Steak house": {"nuong"},
}


# Venues without a Google label: the name says more than the broad catalog type.
VENUE_IN_NAME = (
    ("Water puppet theater", r"\b(?:water puppet|múa rối nước)\b"),
    ("Water park", r"\b(?:công viên nước|water park)\b"),
    ("Billiards club", r"\b(?:bida|billiards?)\b"),
    ("Gaming lounge", r"\b(?:quán net|gaming|esports?|playstation|ps5|nintendo)\b"),
    ("Escape room", r"\bescape\b"),
    ("Skating rink", r"\bpatin\b"),
    ("Rooftop venue", r"\brooftop\b"),
    ("Coffee shop", r"\b(?:cafe|café|cà phê|coffee)\b"),
    ("Gift shop", r"\bgift ?shop\b"),
    ("Market", r"\b(?:chợ|market)\b"),
)


def cuisine_style(row, label, name, dishes):
    code = row.get("cuisine_code")
    if style := CUISINE_LABELS.get(label):
        regional = {"vn_south", "vn_north", "vn_central", "cantonese", "hakka"}
        return code if style in {"vn", "chinese"} and code in regional else style
    if label not in GENERIC_LABELS:
        return None
    for style, pattern in CUISINE_IN_NAME:
        if re.search(pattern, name):
            return code if (style, code) == ("chinese", "cantonese") else style
    if code == "vn":
        return code if VIETNAMESE_DISHES & set(dishes) else None
    return None if code == "chinese" else code


def compose(row, vocab, dish_vocab):
    kind = row["type_code"]
    name = unicodedata.normalize("NFC", row["name"]).casefold()
    label = OVERRIDES.get(row["name"], row.get("description") or "")
    if kind == "religious":
        label = religious_label(row["name"], label)
    # Google files these under the plain type of the venue.
    if kind in {"amusement", "mall", "theater"} and label in {"", "Performing arts theater"}:
        label = next((term for term, pattern in VENUE_IN_NAME if re.search(pattern, name)), label)
    base = vocab[label or kind]
    if row["category"] != "food":
        return dict(zip(LANGUAGES, base, strict=True))

    dishes = named_dishes(name, dish_vocab)
    style = cuisine_style(row, label, name, dishes)
    if style:
        vi, en, zh, ko, ja = vocab[style]
        generic = label in CUISINE_LABELS or label in {"", "Restaurant", "Bistro"}
        noun = vocab[kind] if generic else base
        plain = generic or style in {"seafood", "vegetarian"}
        ja_noun = "料理店" if noun in (vocab["eatery"], vocab["restaurant"]) else noun[4]
        base = [
            f"{noun[0]} {vi}" if plain else f"{noun[0]} kiểu {vi.removeprefix('món ')}",
            f"{en[:1].upper()}{en[1:]} {noun[1][:1].lower()}{noun[1][1:]}",
            zh + noun[2],
            f"{ko} {noun[3]}",
            ja + ja_noun,
        ]
    skip = IMPLIED.get(label, set()) | ({"oc", "hai_san"} if style == "seafood" else set())
    menu = [dish_vocab[d][1] for d in dishes if d not in skip][:2]
    if not menu:
        return dict(zip(LANGUAGES, base, strict=True))
    vi, en, zh, ko, ja = (
        join.join(dish[i] for dish in menu)
        for i, join in enumerate((" và ", " and ", "和", ", ", "と"))
    )
    return {
        "vi": f"{base[0]}, có {vi}",
        "en": f"{base[1]} serving {en}",
        "zh": f"{base[2]}，供应{zh}",
        "ko": f"{ko} 등을 판매하는 {base[3]}",
        "ja": f"{ja}のある{base[4]}",
    }


def build():
    translations = json.loads((HERE / "place_description_translations.json").read_text())
    vocab, dish_vocab = terms(), dish_terms()
    out = {}
    for row in PLACES:
        entry = translations.pop(row["name"], None)
        if entry:
            if entry["vi"] != row["description"]:
                raise ValueError(f"Review translations for {row['name']}")
        else:
            entry = compose(row, vocab, dish_vocab)
        out[row["id"]] = entry
    if translations:
        raise ValueError(f"Translations without a place: {list(translations)}")
    return json.dumps(out, indent=2, ensure_ascii=False, sort_keys=True) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    data = build().encode()
    if args.check:
        if not OUTPUT.exists() or OUTPUT.read_bytes() != data:
            sys.exit("Rebuild place_descriptions.json")
    else:
        OUTPUT.write_bytes(data)


if __name__ == "__main__":
    main()

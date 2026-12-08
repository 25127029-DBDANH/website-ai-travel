"""Offline contract tests for Maps discovery, enrichment and crawl input."""

import csv
import itertools
import sys
from contextlib import contextmanager
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts/place_crawl"
sys.path.insert(0, str(SCRIPTS))
import crawl_gmaps  # noqa: E402
import discover as d  # noqa: E402

sys.path.pop(0)
HTML = (Path(__file__).with_name("fixtures") / "gmaps/discover_snacks.html").read_text()


def candidate(**fields):
    row = dict.fromkeys(d.FIELDS, "")
    row.update(
        name="Chè Mây Tím",
        name_vi="Chè Mây Tím",
        district="Quận 1",
        category="food",
        lat="10.7725",
        lng="106.698",
        group="an_vat",
        source="gmaps_search",
        rating="4.0",
        review_count="150",
    )
    return row | fields


def test_query_matrix_and_tags():
    from app.services.interests import INTEREST_DEFINITIONS

    districts = {f"Quận {n}" for n in (1, 3, 5, 10, 11)}
    expected_groups = {
        "an_vat",
        "khu_vui_choi",
        "giai_tri",
        "tttm",
        "cho_dem",
        "nha_sach",
        "mon_hoa",
        "mon_viet",
        "nha_hang_chau_a",
        "lau",
        "nuong",
        "quan_chay",
        "bao_tang_di_tich",
        "chua_nha_tho",
        "cong_vien",
        "karaoke",
        "phong_tra",
        "bar_pub",
        "game_center",
        "cho",
        "pho_chuyen_doanh",
        "luu_niem",
    }
    assert set(d.GROUPS) == expected_groups
    assert all(spec.category != "cafe" for spec in d.GROUPS.values())
    plan = list(d.query_plan())
    assert {(group, district) for group, district, _ in plan} == set(
        itertools.product(expected_groups, districts)
    )
    for group, district, query in plan:
        assert district in query
        spec = d.GROUPS[group]
        assert any(
            spec.category in v["categories"] and set(spec.tags) & set(v["tags"])
            for v in INTEREST_DEFINITIONS.values()
        )


def test_districts_filter_and_cli(tmp_path, capsys):
    subset = ["Quận 10", "Quận 11"]
    assert d.main(["plan", "--districts", *subset]) == 0
    lines = [line.split("\t") for line in capsys.readouterr().out.strip().splitlines()]
    assert {district for _, district, _ in lines} == set(subset)
    assert {group for group, _, _ in lines} == set(d.GROUPS)

    q1 = candidate(district="Quận 1", lat="10.7725", lng="106.698")
    q10 = candidate(
        name="Chè Mây Quận 10",
        name_vi="Chè Mây Quận 10",
        district="Quận 10",
        lat="10.773",
        lng="106.667",
    )
    q11 = candidate(
        name="Ốc Nướng Đầm Sen",
        name_vi="Ốc Nướng Đầm Sen",
        district="Quận 11",
        lat="10.7635",
        lng="106.6568",
    )
    selected = d.filter_rows([q1, q10, q11], [], None, districts=subset)
    assert [r["district"] for r in selected] == ["Quận 10", "Quận 11"]

    with pytest.raises(SystemExit) as exc:
        d.main(["plan", "--districts", "Quận 99"])
    assert exc.value.code == 2

    args = crawl_gmaps.parse_args(
        ["--cache-dir", str(tmp_path / "cache"), "--output", str(tmp_path / "out.csv")]
    )
    assert args.cache_dir == tmp_path / "cache"
    assert args.output == tmp_path / "out.csv"


@pytest.mark.parametrize(
    "changes",
    [
        {"district": "Quận 3"},
        {"lng": "106.3"},
        {"lat": "NaN"},
        {"rating": "3.99"},
        {"rating": "inf"},
        {"review_count": "149"},
        {"review_count": "150.5"},
        {"group": "tttm", "category": "shopping", "review_count": "299"},
        {"evidence": "Đóng cửa vĩnh viễn"},
        {"name_vi": "Phúc Long Tea & Coffee"},
        {"name": "HIGHLANDS COFFEE"},
        {"category": "cafe"},
        {"source": "unknown"},
    ],
)
def test_filters_reject_bad_candidate(changes):
    assert d.filter_rows([candidate(**changes)], [], None) == []


def test_dedup_and_cap():
    first = candidate()
    similar = candidate(name="Chè Mây Tím!", name_vi="Chè Mây Tím!", lat="10.774")
    close = candidate(name="Ốc Chanh", name_vi="Ốc Chanh", lat="10.7726")
    other = candidate(name="Bánh Vàng", name_vi="Bánh Vàng", lat="10.774")
    catalog = [
        dict(
            name="Alias",
            name_vi=first["name"],
            category="food",
            latitude=10.7725,
            longitude=106.698,
        )
    ]
    assert d.filter_rows([similar, close], catalog, None) == []
    assert [r["name"] for r in d.filter_rows([first, similar, close, other], [], None)] == [
        first["name"],
        other["name"],
    ]
    assert len(d.filter_rows([first, other], [], None, cap=1)) == 1
    assert (
        len(
            d.filter_rows(
                [first, close | {"group": "tttm", "category": "shopping", "review_count": "300"}],
                [],
                None,
            )
        )
        == 1
    )


def test_cached_run_then_two_source_filter(tmp_path, monkeypatch):
    cache, raw, yt, out = (tmp_path / n for n in ("cache", "raw.csv", "yt.csv", "out.csv"))
    catalog = tmp_path / "catalog.json"
    catalog.write_text("[]")
    requests = []

    @contextmanager
    def browser(**kwargs):
        class Session:
            def goto(self, url):
                requests.append(url)
                return url, HTML, 200

        yield Session()

    monkeypatch.setattr(d, "open_browser", browser)
    run = ["run", "--cache-dir", str(cache), "--output", str(raw), "--limit-queries", "1"]
    assert d.main(run) == 0
    assert len(requests) == 1 and list(cache.glob("*.html"))
    assert d.main(run + ["--dry-run"]) == 0
    assert len(requests) == 1
    rows = list(csv.DictReader(raw.open()))
    assert len(rows) == 2 and list(rows[0]) == list(d.FIELDS)
    assert rows[0]["rating"] == "4.5" and rows[0]["review_count"] == "1208"
    assert rows[0]["address"] == "12 Lê Lợi"
    # Incomplete YouTube evidence precedes the duplicate Maps row. Preserve its video provenance.
    video = candidate(
        source="youtube",
        source_url="https://www.youtube.com/watch?v=fixture",
        evidence="2 video",
        lat="",
        lng="",
        rating="",
        review_count="",
    )
    d.write_candidates(yt, [video])
    d.write_candidates(raw, [r | {"group": "an_vat", "category": "food"} for r in rows])
    args = [
        "filter",
        "--input",
        str(yt),
        str(raw),
        "--cache-dir",
        str(cache),
        "--output",
        str(out),
        "--catalog",
        str(catalog),
    ]
    assert d.main(args) == 0
    assert len(requests) == 2
    assert d.main(args + ["--dry-run"]) == 0
    assert len(requests) == 2
    places = crawl_gmaps.read_places(out)
    assert len(places) == 1
    assert places[0]["source_url"] == video["source_url"]
    assert places[0]["latitude"] == 10.7725 and places[0]["review_count"] == "1208"


def test_block_stops_before_writing_results(tmp_path, monkeypatch):
    calls = []

    @contextmanager
    def browser(**kwargs):
        class Session:
            def goto(self, url):
                calls.append(url)
                return url, "", 429

        yield Session()

    monkeypatch.setattr(d, "open_browser", browser)
    out = tmp_path / "candidates.csv"
    assert (
        d.main(["run", "--cache-dir", str(tmp_path), "--output", str(out)]) == d.BLOCKED_EXIT_CODE
    )
    assert len(calls) == 1 and not out.exists() and not list(tmp_path.glob("*.html"))


def test_read_youtube_csv_with_omitted_measure_columns(tmp_path):
    path = tmp_path / "candidates_youtube.csv"
    fields = [k for k in d.FIELDS if k not in d.MEASURES]
    row = candidate(source="youtube")
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerow(row)
    [loaded] = d.read_candidates([path])
    assert loaded == row | dict.fromkeys(d.MEASURES, "")


def test_redirected_detail_requires_place_pin(monkeypatch):
    url = "https://www.google.com/maps/place/Che/@10.7725,106.698,15z"
    cache = object.__new__(d.MapsCache)
    monkeypatch.setattr(cache, "page", lambda requested: (url, "<h1>Chè Mây</h1>"))
    [card] = cache.results(d.build_search_url("Chè Mây"))
    assert (card["lat"], card["lng"]) == ("", "")


def test_opera_house_nearby_alias_across_categories():
    row = candidate(name="Saigon Opera House", name_vi="Saigon Opera House", category="culture")
    old = candidate(name="Nhà hát Thành phố", name_vi="Nhà hát Thành phố", category="attraction")
    assert d.duplicate(row, [old | {"lat": 10.7729}])
    assert not d.duplicate(row, [old | {"lat": 10.7745}])

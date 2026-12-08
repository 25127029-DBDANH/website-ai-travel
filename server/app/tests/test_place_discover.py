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


def _feed_html(count: int, *, end_marker: str = "") -> str:
    cards = [
        f"""
        <div role="article">
          <a aria-label="Quán số {i}"
             href="/maps/place/Quan_{i}/data=!3d10.77{i:02d}!4d106.69{i:02d}"></a>
          <span aria-label="4,5 sao">4,5</span><span>(250)</span>
          <div class="W4Efsd"><span>Quán ăn</span><span> · <span>{i} Lê Lợi</span></span></div>
        </div>
        """
        for i in range(1, count + 1)
    ]
    footer = f"<div>{end_marker}</div>" if end_marker else ""
    return f'<div role="feed">{"".join(cards)}{footer}</div>'


def test_discover_run_scrolls_feed_to_target_with_sleep_bounds(tmp_path, monkeypatch):
    cache, raw = tmp_path / "cache", tmp_path / "raw.csv"
    sleeps: list[float] = []
    pages = [_feed_html(10), _feed_html(24), _feed_html(40), _feed_html(52), _feed_html(64)]

    @contextmanager
    def browser(**kwargs):
        class Session:
            def __init__(self):
                self.step = 0
                self.url = ""

            def goto(self, url):
                self.url = url
                return url, pages[0], 200

            def scroll_feed(self):
                self.step = min(self.step + 1, len(pages) - 1)
                return True

            def snapshot(self):
                return self.url, pages[self.step], 200

        yield Session()

    monkeypatch.setattr(d, "open_browser", browser)
    monkeypatch.setattr(d.time, "sleep", sleeps.append)

    assert (
        d.main(
            [
                "run",
                "--districts",
                "Quận 3",
                "--cache-dir",
                str(cache),
                "--output",
                str(raw),
                "--limit-queries",
                "1",
            ]
        )
        == 0
    )
    rows = list(csv.DictReader(raw.open(encoding="utf-8")))
    assert len(rows) == 52
    assert len(sleeps) == 3
    assert all(d.MIN_SLEEP_SECONDS <= s <= d.MAX_SLEEP_SECONDS for s in sleeps)
    assert rows[0]["gmaps_category"] == "Quán ăn"


@pytest.mark.parametrize(
    "end_marker",
    ["You've reached the end of the list.", "Bạn đã đến cuối danh sách.", "Hết kết quả"],
)
def test_scroll_feed_stops_on_end_marker(end_marker):
    sleeps: list[float] = []
    snapshots = [
        _feed_html(14),
        _feed_html(18, end_marker=end_marker),
        _feed_html(30),
    ]

    class Session:
        def __init__(self):
            self.scrolls = 0

        def scroll_feed(self):
            self.scrolls += 1
            return True

        def snapshot(self):
            return (
                "https://www.google.com/maps/search/?api=1&query=test",
                snapshots[self.scrolls - 1],
                200,
            )

    session = Session()
    _, body, _ = d.scroll_feed_results(
        session,
        "https://www.google.com/maps/search/?api=1&query=test",
        _feed_html(8),
        sleep_fn=sleeps.append,
    )
    assert session.scrolls == 2
    assert len(sleeps) == 2
    assert len(d.parse_discovery_cards(body)) == 18


def test_scroll_feed_stops_after_three_stale_scrolls():
    sleeps: list[float] = []
    # Initial 8 cards -> scroll 1 grows to 15 -> scrolls 2, 3, 4 stay at 15 -> stop.
    snapshots = [_feed_html(15), _feed_html(15), _feed_html(15), _feed_html(15), _feed_html(25)]

    class Session:
        def __init__(self):
            self.scrolls = 0

        def scroll_feed(self):
            self.scrolls += 1
            return True

        def snapshot(self):
            return (
                "https://www.google.com/maps/search/?api=1&query=test",
                snapshots[self.scrolls - 1],
                200,
            )

    session = Session()
    _, body, _ = d.scroll_feed_results(
        session,
        "https://www.google.com/maps/search/?api=1&query=test",
        _feed_html(8),
        sleep_fn=sleeps.append,
    )
    assert session.scrolls == 4
    assert len(sleeps) == 4
    assert len(d.parse_discovery_cards(body)) == 15


def test_scroll_feed_stops_with_blocked_exit_code(tmp_path, monkeypatch):
    cache, raw = tmp_path / "cache", tmp_path / "raw.csv"

    @contextmanager
    def browser(**kwargs):
        class Session:
            def goto(self, url):
                self.url = url
                return url, _feed_html(8), 200

            def scroll_feed(self):
                return True

            def snapshot(self):
                return "https://www.google.com/sorry/index", "Unusual traffic", 429

        yield Session()

    monkeypatch.setattr(d, "open_browser", browser)
    monkeypatch.setattr(d.time, "sleep", lambda _: None)
    rc = d.main(
        [
            "run",
            "--districts",
            "Quận 3",
            "--cache-dir",
            str(cache),
            "--output",
            str(raw),
            "--limit-queries",
            "1",
        ]
    )
    assert rc == d.BLOCKED_EXIT_CODE
    assert not raw.exists()
    assert not list(cache.glob("*.html"))


def test_gmaps_category_rules_self_consistent_and_filter_wrong_types():
    for group_name, spec in d.GROUPS.items():
        assert spec.gmaps_allow, f"{group_name} thiếu gmaps_allow"
        assert spec.gmaps_deny, f"{group_name} thiếu gmaps_deny"
        for allowed in spec.gmaps_allow:
            assert d.matches_gmaps_category(group_name, allowed), (
                f"{group_name}: allow {allowed!r} bị deny chặn"
            )

    rejected = [
        candidate(
            name="Hoi Hoi Restaurant",
            name_vi="Hoi Hoi Restaurant",
            group="chua_nha_tho",
            category="culture",
            review_count="120",
            gmaps_category="Restaurant",
        ),
        candidate(
            name="Thu Nhạc",
            name_vi="Thu Nhạc",
            group="giai_tri",
            category="entertainment",
            review_count="350",
            gmaps_category="Musical instrument store",
        ),
        candidate(
            name="Tiệm Bán Đồ",
            name_vi="Tiệm Bán Đồ",
            group="giai_tri",
            category="entertainment",
            review_count="350",
            gmaps_category="Store",
        ),
        candidate(
            name="Hobby Center",
            name_vi="Hobby Center",
            group="game_center",
            category="entertainment",
            review_count="120",
            gmaps_category="Trading card store",
        ),
        candidate(
            name="Hội An Quán",
            name_vi="Hội An Quán",
            group="mon_hoa",
            category="food",
            review_count="200",
            gmaps_category="Vietnamese restaurant",
        ),
        candidate(
            name="Hanh Dung",
            name_vi="Hanh Dung",
            group="quan_chay",
            category="food",
            review_count="150",
            gmaps_category="Rice restaurant",
        ),
    ]
    assert d.filter_rows(rejected, [], None) == []

    accepted = [
        candidate(
            name="Chùa Xá Lợi",
            name_vi="Chùa Xá Lợi",
            group="chua_nha_tho",
            category="culture",
            review_count="120",
            lat="10.7760",
            lng="106.6880",
            district="Quận 3",
            gmaps_category="Buddhist temple",
        ),
        candidate(
            name="Rạp Chiếu Phim Q3",
            name_vi="Rạp Chiếu Phim Q3",
            group="giai_tri",
            category="entertainment",
            review_count="400",
            lat="10.7790",
            lng="106.6860",
            district="Quận 3",
            gmaps_category="Movie theater",
        ),
        candidate(
            name="Công Viên Nước Mini",
            name_vi="Công Viên Nước Mini",
            group="khu_vui_choi",
            category="entertainment",
            review_count="350",
            lat="10.7810",
            lng="106.6850",
            district="Quận 3",
            gmaps_category="Water park",
        ),
        candidate(
            name="Cyber Gaming Q3",
            name_vi="Cyber Gaming Q3",
            group="game_center",
            category="entertainment",
            review_count="120",
            lat="10.7830",
            lng="106.6870",
            district="Quận 3",
            gmaps_category="Internet cafe",
        ),
    ]
    kept = d.filter_rows(accepted, [], None, districts=["Quận 3"])
    assert [r["name"] for r in kept] == [r["name"] for r in accepted]


def test_crawl_photos_by_category_and_group(tmp_path, monkeypatch):
    args = crawl_gmaps.parse_args(
        [
            "--photos",
            "4",
            "--photos-by-category",
            "entertainment=6",
            "shopping=6",
            "--photos-by-group",
            "karaoke=7",
        ]
    )
    assert args.photos == 4
    assert args.photos_by_category_map == {"entertainment": 6, "shopping": 6}
    assert args.photos_by_group_map == {"karaoke": 7}

    with pytest.raises(SystemExit):
        crawl_gmaps.parse_args(["--photos-by-category", "entertainment=9"])

    seen_targets: list[tuple[str, int]] = []

    def fake_collect(place, session, goto, stage, *, photos=1):
        seen_targets.append((place["name"], photos))
        return {
            "name": place["name"],
            "name_vi": place["name_vi"],
            "district": place["district"],
            "status": "VERIFIED",
            "gmaps_name": place["name"],
            "review_count": 200,
            "distance_m": 10.0,
            "new_lat": place["latitude"],
            "new_lng": place["longitude"],
            "closed_status": "",
            "source_url": "https://www.google.com/maps/place/Test/data=!3d10.77!4d106.69",
            "photo_found": "yes",
            "photos_requested": photos,
            "checked_at": "2026-12-09T00:00:00+00:00",
        }

    @contextmanager
    def fake_browser():
        yield object()

    monkeypatch.setattr(crawl_gmaps, "collect_place", fake_collect)
    monkeypatch.setattr(crawl_gmaps.time, "sleep", lambda _: None)
    places = [
        {
            "name": "Phở Q3",
            "name_vi": "Phở Q3",
            "district": "Quận 3",
            "address": "1 Võ Văn Tần",
            "category": "food",
            "group": "mon_viet",
            "latitude": 10.776,
            "longitude": 106.688,
        },
        {
            "name": "Bar Q3",
            "name_vi": "Bar Q3",
            "district": "Quận 3",
            "address": "2 Võ Văn Tần",
            "category": "entertainment",
            "group": "bar_pub",
            "latitude": 10.777,
            "longitude": 106.689,
        },
        {
            "name": "Chợ Q3",
            "name_vi": "Chợ Q3",
            "district": "Quận 3",
            "address": "3 Võ Văn Tần",
            "category": "shopping",
            "group": "cho",
            "latitude": 10.778,
            "longitude": 106.690,
        },
        {
            "name": "Karaoke Q3",
            "name_vi": "Karaoke Q3",
            "district": "Quận 3",
            "address": "4 Võ Văn Tần",
            "category": "entertainment",
            "group": "karaoke",
            "latitude": 10.779,
            "longitude": 106.691,
        },
    ]
    rc = crawl_gmaps.crawl(
        places,
        cache_dir=tmp_path / "cache",
        csv_path=tmp_path / "out.csv",
        photos=4,
        photos_by_category={"entertainment": 6, "shopping": 6},
        photos_by_group={"karaoke": 7},
        browser_factory=fake_browser,
    )
    assert rc == 0
    assert seen_targets == [
        ("Phở Q3", 4),
        ("Bar Q3", 6),
        ("Chợ Q3", 6),
        ("Karaoke Q3", 7),
    ]

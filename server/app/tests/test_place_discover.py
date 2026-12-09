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

    districts = {f"Quận {n}" for n in (1, 3, 5, 10, 11)} | {"Bình Thạnh", "Thủ Đức"}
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
    close_similar = candidate(name="Chè Mây Tím Quán", name_vi="Chè Mây Tím Quán", lat="10.7726")
    close_different = candidate(name="Ốc Chanh", name_vi="Ốc Chanh", lat="10.7726")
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
    assert d.filter_rows([similar, close_similar], catalog, None) == []
    assert [r["name"] for r in d.filter_rows([close_different], catalog, None)] == [
        close_different["name"]
    ]
    assert [r["name"] for r in d.filter_rows([first, similar, close_similar, other], [], None)] == [
        first["name"],
        other["name"],
    ]
    assert len(d.filter_rows([first, other], [], None, cap=1)) == 1
    # Hai địa danh không phải ẩm thực/đồ uống cách < 80m vẫn được coi là trùng.
    mall_a = candidate(
        name="Trung tâm Thương mại A",
        name_vi="Trung tâm Thương mại A",
        group="tttm",
        category="shopping",
        review_count="300",
    )
    temple_b = candidate(
        name="Landmark B",
        name_vi="Landmark B",
        group="chua_nha_tho",
        category="culture",
        lat="10.7726",
        review_count="300",
    )
    assert len(d.filter_rows([mall_a, temple_b], [], None)) == 1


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


def test_duplicate_allows_nearby_distinct_eateries_and_distant_branches():
    # Tọa độ thật từ T-179/Q1 (6 quán bị chặn nhầm bởi luật <80m cũ) và lân cận T-178/Q1.
    q1_pairs = [
        (
            candidate(
                name="Cơm Tấm Dì Út", name_vi="Cơm Tấm Dì Út", lat=10.7605045, lng=106.6904542
            ),
            candidate(
                name="Tiệm lẩu Hongkong - Binloship 打邊爐",
                name_vi="Tiệm lẩu Hongkong - Binloship 打邊爐",
                lat=10.7602242,
                lng=106.6907688,
            ),
        ),
        (
            candidate(
                name="Ma Oi - Bun Bo Hue - Hue-style Beef Noodle Soup",
                name_vi="Ma Oi - Bun Bo Hue - Hue-style Beef Noodle Soup",
                lat=10.7905343,
                lng=106.6920808,
            ),
            candidate(
                name="Sushi Masa - Thach Thi Thanh",
                name_vi="Sushi Masa - Thach Thi Thanh",
                lat=10.7905328,
                lng=106.6924793,
            ),
        ),
        (
            candidate(name="Bún Bò Gánh", name_vi="Bún Bò Gánh", lat=10.7738675, lng=106.6947143),
            candidate(
                name="Miếu Năm Bà Ngũ Hành Tao Đàn",
                name_vi="Miếu Năm Bà Ngũ Hành Tao Đàn",
                category="culture",
                lat=10.7736454,
                lng=106.6941956,
            ),
        ),
        (
            candidate(
                name="Quán Bún Bò Tây Lộc",
                name_vi="Quán Bún Bò Tây Lộc",
                lat=10.791804,
                lng=106.7003164,
            ),
            candidate(
                name="Lẩu HongKong Tiêm Sa Chuỷ 80s - Dakao Q1",
                name_vi="Lẩu HongKong Tiêm Sa Chuỷ 80s - Dakao Q1",
                lat=10.7916895,
                lng=106.7003435,
            ),
        ),
        (
            candidate(
                name="Bánh Mì Bảy Hổ", name_vi="Bánh Mì Bảy Hổ", lat=10.790203, lng=106.696559
            ),
            candidate(
                name="Du Concept",
                name_vi="Du Concept",
                category="entertainment",
                lat=10.7900833,
                lng=106.6960439,
            ),
        ),
        (
            candidate(
                name="Chill Thái - Thai Food",
                name_vi="Chill Thái - Thai Food",
                lat=10.762092,
                lng=106.6939671,
            ),
            candidate(
                name="Linh Son Buddhist Temple",
                name_vi="Linh Son Buddhist Temple",
                category="culture",
                lat=10.7625151,
                lng=106.6942985,
            ),
        ),
    ]
    for new_row, existing_row in q1_pairs:
        assert not d.duplicate(new_row, [existing_row])

    # Hai chi nhánh cùng tên ở 2 quận khác nhau (cách 3,48 km >= 300 m) -> không trùng.
    branch_q10 = candidate(
        name="Ẩm Thực Quê Nhà Quận 10",
        name_vi="Ẩm Thực Quê Nhà Quận 10",
        district="Quận 10",
        lat=10.7691775,
        lng=106.6662679,
    )
    branch_q3 = candidate(
        name="Ẩm Thực Quê Nhà Quận 3",
        name_vi="Ẩm Thực Quê Nhà Quận 3",
        district="Quận 3",
        lat=10.7845444,
        lng=106.694033,
    )
    assert not d.duplicate(branch_q10, [branch_q3])

    # Thiếu tọa độ một bên -> quay về chỉ xét tên >= 0,85.
    assert d.duplicate(branch_q10 | {"lat": "", "lng": ""}, [branch_q3])


def test_new_districts_binh_thanh_and_thu_duc_boundaries():
    assert d.in_district(10.7950, 106.7219, "Bình Thạnh")  # Landmark 81
    assert d.in_district(10.8030, 106.6990, "Bình Thạnh")  # Lăng Ông Bà Chiểu
    assert d.in_district(10.8022, 106.7404, "Thủ Đức")  # Vincom Mega Mall Thảo Điền
    assert d.in_district(10.8665, 106.8030, "Thủ Đức")  # Suối Tiên
    assert d.in_district(10.7725, 106.6980, "Quận 1")  # Chợ Bến Thành
    assert not d.in_district(10.7725, 106.6980, "Bình Thạnh")
    assert not d.in_district(10.7725, 106.6980, "Thủ Đức")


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


def test_food_groups_accept_real_meat_and_grill_labels_but_not_meat_trade():
    # Real gmaps_category strings from T-190 candidates_streets.csv (filter dropped them before).
    famous = [
        candidate(
            name="Vịt quay Vĩnh Phong",
            name_vi="Vịt quay Vĩnh Phong",
            district="Quận 5",
            lat="10.7544894",
            lng="106.6742585",
            group="mon_hoa",
            rating="4.4",
            review_count="1653",
            gmaps_category="Grill",
        ),
        candidate(
            name="Roast Duck Shop Phat Thanh",
            name_vi="Roast Duck Shop Phat Thanh",
            district="Quận 5",
            lat="10.7547407",
            lng="106.6743529",
            group="mon_hoa",
            rating="4.2",
            review_count="994",
            gmaps_category="Chicken",
        ),
        candidate(
            name="OK 3 CON DÊ",
            name_vi="OK 3 CON DÊ",
            district="Quận 10",
            lat="10.7657253",
            lng="106.6629313",
            group="lau",
            rating="4.0",
            review_count="1485",
            gmaps_category="Meat",
        ),
    ]
    kept = d.filter_rows(famous, [], None, districts=["Quận 5", "Quận 10"])
    assert [r["name"] for r in kept] == [r["name"] for r in famous]
    for group in ("mon_hoa", "mon_viet", "lau", "nuong"):
        for label in (
            "Butcher shop",
            "Meat wholesaler",
            "Meat processor",
            "Meat products store",
            "Grill store",
            "Supermarket",
        ):
            assert not d.matches_gmaps_category(group, label), (group, label)
    # Another listing of Phát Thành ~60 m away is labelled "Meat"; filter keeps one of the two.
    assert d.matches_gmaps_category("mon_hoa", "Meat")
    assert d.matches_gmaps_category("mon_viet", "Chicken")


def test_street_rows_dedup_is_per_district():
    hit = {
        "name": "Mì sủi cảo KON LOU",
        "address": "796/19 Sư Vạn Hạnh",
        "url": "https://www.google.com/maps/place/KON+LOU/data=!3d10.7743385!4d106.6690435",
        "lat": 10.7743385,
        "lng": 106.6690435,
        "rating": 4.6,
        "review_count": 604,
        "closed_status": "",
        "gmaps_category": "Chinese Noodles",
    }

    class Maps:
        def results(self, url, scroll=False):
            yield dict(hit)

    q5 = ("mon_hoa", "Quận 5", "Hà Tôn Quyền", "sủi cảo Hà Tôn Quyền")
    plan = [
        d.StreetQuery(*q5, 10.7565, 106.6528),
        d.StreetQuery(*q5, 10.7536, 106.6530),
        d.StreetQuery("mon_hoa", "Quận 10", "Hồ Thị Kỷ", "sủi cảo Hồ Thị Kỷ", 10.7670, 106.6764),
    ]
    rows = list(d.street_rows(plan, Maps()))
    # Same pin twice in Quận 5 is kept once, and the Quận 10 run still gets its own row.
    assert [(r["district"], r["name"]) for r in rows] == [
        ("Quận 5", "Mì sủi cảo KON LOU"),
        ("Quận 10", "Mì sủi cảo KON LOU"),
    ]


def test_thin_anchors_keeps_one_per_spacing():
    # 0, ~333 m, ~667 m, ~1000 m, ~1333 m north along one street.
    points = tuple((10.75 + i * 0.003, 106.66) for i in range(5))
    streets = [("Quận 5", "Thẳng", points), ("Quận 10", "Ngắn", (points[0],))]
    thinned = d.thin_anchors(streets, 900)
    assert thinned[0][2] == (points[0], points[3])
    assert thinned[1][2] == (points[0],)
    assert d.thin_anchors(streets, 0) == streets
    assert [len(p) for _, _, p in d.thin_anchors(streets, 300)] == [5, 1]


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


# --- T-188: chế độ tìm theo đường + ngưỡng review chỉnh được ---------------------------------

Q5_A = (10.7560, 106.6650)
Q5_B = (10.7535, 106.6610)
Q1_PIN = (10.7725, 106.6980)


def _cards_html(cards):
    items = [
        f"""
        <div role="article">
          <a aria-label="{name}" href="/maps/place/X/data=!3d{lat}!4d{lng}"></a>
          <span aria-label="4,5 sao">4,5</span><span>({reviews})</span>
          <div class="W4Efsd"><span>Quán ăn</span><span> · <span>1 Hà Tôn Quyền</span></span></div>
        </div>
        """
        for name, (lat, lng), reviews in cards
    ]
    return f'<div role="feed">{"".join(items)}</div>'


def _streets_file(path, streets, wrapped=True):
    path.write_text(
        d.json.dumps({"licence": "ODbL", "streets": streets} if wrapped else streets),
        encoding="utf-8",
    )
    return path


HA_TON_QUYEN = {
    "district": "Quận 5",
    "street": "Hà Tôn Quyền",
    "points": [[10.756534, 106.652815], [10.753636, 106.653005]],
}
BUI_VIEN = {"district": "Quận 1", "street": "Bùi Viện", "points": [[10.7675, 106.6935]]}


def test_street_search_url_pins_camera():
    url = d.street_search_url("sủi cảo Hà Tôn Quyền", 10.756534, 106.652815)
    assert url == (
        "https://www.google.com/maps/search/"
        "s%E1%BB%A7i+c%E1%BA%A3o+H%C3%A0+T%C3%B4n+Quy%E1%BB%81n/@10.756534,106.652815,17z"
    )
    assert d.maps_url(url)
    # The old builder stays unanchored for `run`.
    assert d.build_search_url("phở").startswith("https://www.google.com/maps/search/?api=1&query=")
    for bad in (("nan", 106.65), (10.75, "inf"), (95, 106.65)):
        with pytest.raises(ValueError):
            d.street_search_url("phở", *bad)


def test_min_reviews_by_district_only_lowers_food_in_that_district(tmp_path):
    q5 = candidate(district="Quận 5", lat=str(Q5_A[0]), lng=str(Q5_A[1]))
    q1 = candidate(name="Chè Bến Thành", name_vi="Chè Bến Thành")
    mall = candidate(
        name="TTTM Quận 5",
        name_vi="TTTM Quận 5",
        district="Quận 5",
        lat=str(Q5_B[0]),
        lng=str(Q5_B[1]),
        group="tttm",
        category="shopping",
    )
    rule = d.ReviewThresholds(300, d.parse_district_reviews("Quận 5=100, Quận 10=100"))
    assert rule.by_district == {"Quận 5": 100, "Quận 10": 100}
    assert [r["name"] for r in d.filter_rows([q5, q1, mall], [], None, thresholds=rule)] == [
        q5["name"]
    ]
    # Default keeps each group's own threshold (an_vat = 150).
    assert len(d.filter_rows([q5, q1], [], None)) == 2

    rows, out, catalog = tmp_path / "rows.csv", tmp_path / "out.csv", tmp_path / "cat.json"
    catalog.write_text("[]")
    d.write_candidates(rows, [q5, q1])
    base = ["filter", "--input", str(rows), "--output", str(out), "--catalog", str(catalog)]
    base += ["--cache-dir", str(tmp_path), "--dry-run", "--min-reviews", "300"]
    assert d.main(base + ["--min-reviews-by-district", "Quận 5=100"]) == 0
    assert [r["district"] for r in csv.DictReader(out.open(encoding="utf-8"))] == ["Quận 5"]
    assert d.main(base) == 0
    assert list(csv.DictReader(out.open(encoding="utf-8"))) == []
    for bad in (
        ["--min-reviews-by-district", "Quận 99=100"],
        ["--min-reviews-by-district", "Quận 5:100"],
        ["--min-reviews", "-1"],
    ):
        with pytest.raises(SystemExit) as exc:
            d.main(base[:-2] + bad)
        assert exc.value.code == 2


def test_load_streets_formats_and_validation(tmp_path):
    wrapped = _streets_file(tmp_path / "a.json", [HA_TON_QUYEN, BUI_VIEN])
    bare = _streets_file(tmp_path / "b.json", [HA_TON_QUYEN, BUI_VIEN], wrapped=False)
    for path in (wrapped, bare):
        streets = d.load_streets(path)
        assert [(s[0], s[1], len(s[2])) for s in streets] == [
            ("Quận 5", "Hà Tôn Quyền", 2),
            ("Quận 1", "Bùi Viện", 1),
        ]
    assert [s[1] for s in d.load_streets(wrapped, ["Quận 1"])] == ["Bùi Viện"]
    for broken in (
        dict(HA_TON_QUYEN, district="Quận 99"),
        dict(HA_TON_QUYEN, street=" "),
        dict(HA_TON_QUYEN, points=[]),
        dict(HA_TON_QUYEN, points=[[10.75]]),
        dict(HA_TON_QUYEN, points=[[True, 106.65]]),
        dict(HA_TON_QUYEN, points=[["nan", 106.65]]),
    ):
        with pytest.raises(ValueError):
            d.load_streets(_streets_file(tmp_path / "bad.json", [broken]))


def test_streets_run_cached_then_filter_in_district_and_duplicate(tmp_path, monkeypatch):
    cache, raw, out = tmp_path / "cache", tmp_path / "raw.csv", tmp_path / "out.csv"
    streets = _streets_file(tmp_path / "streets.json", [HA_TON_QUYEN, BUI_VIEN])
    feed = _cards_html(
        [
            ("Sủi Cảo Hà Ký", Q5_A, 250),
            ("Quán Ngoài Quận", Q1_PIN, 900),
            ("Há Cảo Catalog", Q5_B, 500),
        ]
    )
    requests = []

    @contextmanager
    def browser(**kwargs):
        class Session:
            def goto(self, url):
                requests.append(url)
                return url, feed, 200

        yield Session()

    monkeypatch.setattr(d, "open_browser", browser)
    monkeypatch.setattr(d, "STREET_TERMS", (("mon_viet", "quán ăn"),))
    args = ["streets", "--districts", "Quận 5", "--streets-file", str(streets)]
    args += ["--cache-dir", str(cache), "--output", str(raw), "--anchor-spacing", "0"]
    assert d.main(args) == 0
    assert requests == [
        d.street_search_url("quán ăn Hà Tôn Quyền", lat, lng) for lat, lng in HA_TON_QUYEN["points"]
    ]
    assert all("/@10.75" in url and url.endswith(",17z") for url in requests)
    assert d.main(args + ["--dry-run"]) == 0
    assert len(requests) == 2
    rows = list(csv.DictReader(raw.open(encoding="utf-8")))
    # Both anchors return the same three cards; each place is kept once.
    assert [r["name"] for r in rows] == ["Sủi Cảo Hà Ký", "Quán Ngoài Quận", "Há Cảo Catalog"]
    assert {r["district"] for r in rows} == {"Quận 5"}
    assert rows[0]["evidence"] == (
        "quán ăn Hà Tôn Quyền · đường Hà Tôn Quyền · neo 10.756534,106.652815"
    )
    catalog = tmp_path / "catalog.json"
    catalog.write_text(
        d.json.dumps(
            [
                {
                    "name_vi": "Há Cảo Catalog",
                    "category": "food",
                    "latitude": Q5_B[0],
                    "longitude": Q5_B[1],
                }
            ]
        )
    )
    filt = ["filter", "--input", str(raw), "--output", str(out), "--catalog", str(catalog)]
    filt += ["--cache-dir", str(cache), "--dry-run"]
    assert d.main(filt + ["--min-reviews", "300", "--min-reviews-by-district", "Quận 5=100"]) == 0
    assert [r["name"] for r in csv.DictReader(out.open(encoding="utf-8"))] == ["Sủi Cảo Hà Ký"]
    assert d.main(filt + ["--min-reviews", "300"]) == 0
    assert list(csv.DictReader(out.open(encoding="utf-8"))) == []


def test_streets_estimate_and_max_queries_stop_before_maps(tmp_path, monkeypatch, capsys):
    streets = _streets_file(tmp_path / "streets.json", [HA_TON_QUYEN, BUI_VIEN])

    @contextmanager
    def browser(**kwargs):
        raise AssertionError("không được mở Maps")
        yield

    monkeypatch.setattr(d, "open_browser", browser)
    out = tmp_path / "out.csv"
    args = ["streets", "--districts", "Quận 5", "--streets-file", str(streets)]
    args += ["--cache-dir", str(tmp_path), "--output", str(out)]
    terms = len(d.STREET_TERMS)
    # The two Hà Tôn Quyền anchors are ~320 m apart: the default 900 m spacing keeps one.
    assert d.main(args + ["--dry-run"]) == 0
    printed = capsys.readouterr().out
    assert "Điểm neo: 2 → 1 (cách nhau ≥ 900 m)" in printed
    assert f"Quận 5: 1 đường · 1 điểm neo × {terms} từ khoá = {terms} truy vấn" in printed
    out.unlink()
    args += ["--anchor-spacing", "0"]
    assert d.main(args + ["--dry-run"]) == 0
    printed = capsys.readouterr().out
    assert f"Quận 5: 1 đường · 2 điểm neo × {terms} từ khoá = {2 * terms} truy vấn" in printed
    assert "Quận 1" not in printed
    out.unlink()
    assert d.main(args + ["--max-queries", str(2 * terms - 1)]) == 1
    assert not out.exists()
    wide = len(d.street_terms(all_food_terms=True))
    assert wide > terms
    assert d.main(args + ["--dry-run", "--all-food-terms"]) == 0
    assert f"= {2 * wide} truy vấn" in capsys.readouterr().out


def test_repo_food_streets_file_is_inside_districts_and_within_budget():
    raw = d.json.loads(d.STREETS_FILE.read_text(encoding="utf-8"))
    assert "ODbL" in raw["licence"]
    streets = d.load_streets(d.STREETS_FILE)
    assert {s[0] for s in streets} == set(d.DISTRICTS)
    for district, street, points in streets:
        assert all(d.in_district(lat, lng, district) for lat, lng in points), street
    terms = d.street_terms()
    for district in d.DISTRICTS:
        anchors = sum(len(p) for dist, _, p in streets if dist == district)
        assert anchors * len(terms) <= d.STREET_QUERY_BUDGET, district
    dishes = {t for _, t in d.STREET_TERMS}
    assert {"sủi cảo", "há cảo", "mì vịt tiềm", "vịt quay", "cháo", "lẩu dê"} <= dishes
    # T-190: these six found no new place, so only --all-food-terms runs them.
    dropped = {"bò bía", "hủ tiếu Nam Vang", "bánh xèo", "bò kho", "cơm gà", "bánh cuốn"}
    assert not dropped & dishes
    assert dropped <= {t for _, t in d.street_terms(all_food_terms=True)}
    extra = (*d.STREET_TERMS, *d.STREET_EXTRA_TERMS)
    assert all(d.GROUPS[g].category == d.FOOD_CATEGORY for g, _ in extra)

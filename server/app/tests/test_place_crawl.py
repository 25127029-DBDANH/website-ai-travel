"""Issue 59, cases 21–34. All navigation and downloads use local test doubles."""

import csv
import json
import os
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts/place_crawl"
sys.path.insert(0, str(SCRIPTS))
import capture_fixtures as capture  # noqa: E402
import crawl_gmaps as crawl  # noqa: E402
import parse_gmaps as maps  # noqa: E402

sys.path.pop(0)

FIXTURES = Path(__file__).with_name("fixtures") / "gmaps"
PHOTO_BASE = "https://lh3.googleusercontent.com/grass-cs/"
FOOD_PHOTO = (
    "AABkmLdoVG-8JnrHQB1lZyJNL-3Hmi1EG7dZqBa_zl78wbwrETYzLmDRfDNOTldDI3gUILi7MtjHfLCYrzRYMrf"
    "UJr4sSdo5pELLeRBKWeDDWgn-avAzf5EMaMd33hfwqrFrCQdSL5v_MBtaPWWJ=w408-h306-k-no"
)
CAFE_PHOTO = (
    "AABkmLe5fq_PelK3L45ekIBLz_DkCzyKEiioH9dN1RcvzRpelaAzuygG_IMCFveNouHB1R9Nm8F_bBJjaiIzP1B5"
    "cPG6ZJ9ON4sLjnZeIbz7_-qj9_0dt8x0rh1sj1kckrgATFc5JjnDTg=w408-h408-k-no"
)
MARKET_PHOTO = (
    "AABkmLduztf8r-GKEaiQzLtL0H-SLvf4gt2ynMHgsfBXnBvm_pft9lY0Lw0Y_OgNRc4Emw_skIvvYKjIg_FI38K"
    "L1qAqKkf-aXeTEZVPp_cXN1Reb-1fkLx_iRAfriFKy_m0WsDs43Y9326w9ipy=w414-h240-k-no"
)
CSV_COLUMNS = (
    "name,name_vi,district,status,gmaps_name,review_count,distance_m,new_lat,new_lng,closed_status,"
    "source_url,photo_found,ai_screen,ai_note,human_checked,photo_approved,note,checked_at"
).split(",")


def fixture(name, extension="html"):
    return (FIXTURES / f"{name}.{extension}").read_text(encoding="utf-8").strip()


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        (
            "/place/X/@10.7725301,106.6980365,17z/data=!3d10.7725301!4d106.6980365",
            (10.7725301, 106.6980365),
        ),
        ("/@10.5,106.25,17z", (10.5, 106.25)),
        ("/@10.5,106.25,17z/data=!3d10.7!4d106.5", (10.7, 106.5)),
        ("/maps/place/X", None),
        ("/@-10,106,17z", None),
        ("!3d10!4d-106", None),
        ("!3d10!4d106.7.9", None),
        ("/@10,N/A,17z", None),
        ("!3d91!4d106", None),
    ],
)
def test_coords(url, expected):
    assert maps.parse_coords_from_url(url) == expected


@pytest.mark.parametrize(
    ("key", "name", "address", "category", "rating", "photo"),
    [
        (
            "place_attraction",
            "Chợ Bến Thành",
            "Bến Thành, Hồ Chí Minh, Việt Nam",
            "chợ",
            4.0,
            MARKET_PHOTO,
        ),
        (
            "place_food",
            "Phở Hòa Pasteur",
            "260C Pasteur, Phường, Xuân Hòa, Hồ Chí Minh 70000, Việt Nam",
            "nhà hàng phở",
            4.2,
            FOOD_PHOTO,
        ),
        (
            "place_cafe",
            "Cộng Cà Phê",
            "26/15 Lý Tự Trọng, Sài Gòn, Hồ Chí Minh 71000, Việt Nam",
            "quán cà phê",
            4.4,
            CAFE_PHOTO,
        ),
    ],
)
def test_real_place_pages(key, name, address, category, rating, photo):
    page = maps.parse_place_page(fixture(key))
    assert (page["name"], page["address"], page["photo_url"]) == (name, address, PHOTO_BASE + photo)
    assert maps.normalize_name(page["category"]) == maps.normalize_name(category)
    assert page["rating"] == rating
    assert page["closed_status"] == ""


def test_market_pin_and_ordinary_closing_time():
    assert maps.parse_coords_from_url(fixture("place_attraction", "url.txt")) == (
        10.7725168,
        106.6980208,
    )
    food = maps.parse_place_page(fixture("place_food"))
    assert "Đã đóng cửa · Mở cửa lúc 5:30 Thứ 6" in food["hours_text"]
    assert food["closed_status"] == ""


@pytest.mark.parametrize(
    ("notice", "expected_status"),
    [
        ("Đã đóng cửa vĩnh viễn", "CLOSED"),
        ("Permanently closed", "CLOSED"),
        ("Tạm thời đóng cửa", "TEMP_CLOSED"),
        ("Temporarily closed", "TEMP_CLOSED"),
    ],
)
def test_closed_business(notice, expected_status):
    # synthetic: replace the hours notice in memory; the real fixture stays untouched.
    html = fixture("place_food").replace(">Đã đóng cửa<", f">{notice}<", 1)
    page = maps.parse_place_page(html)
    assert (page["name"], page["photo_url"]) == ("Phở Hòa Pasteur", PHOTO_BASE + FOOD_PHOTO)
    assert "260C Pasteur" in page["address"]
    assert page["closed_status"] and maps.classify(1, 0, page["closed_status"]) == expected_status
    assert maps.classify(1, 0, "Đã đóng cửa · Mở cửa lúc 5:30") == "VERIFIED"


def test_related_business_cannot_close_the_market():
    html = fixture("place_attraction").replace(">Đã đóng cửa<", ">Permanently closed<")
    assert maps.parse_place_page(html)["closed_status"] == ""


@pytest.mark.parametrize(
    ("summary", "expected"),
    [
        ('<span aria-label="4,9 sao 12.345 bài đánh giá"></span>', 12345),
        ("<button>1,234 reviews</button>", 1234),
        ('<div class="F7nice"><span>4,9</span><span>(12.345)</span></div>', 12345),
        ('<span aria-label="4.7 stars"></span><span>(1,234)</span>', 1234),
        ('<span aria-label="4.7 stars"></span>(0)', 0),
        ('<div class="F7nice">4.8 (242, 239, 233)</div><p>Tickets (301)</p>', None),
    ],
)
def test_place_review_count(summary, expected):
    related = '<div role="article">999 reviews</div><div role="feed">(888)</div>'
    ignored = "<style>p {color: rgb(242, 239, 233)}</style><script>777 reviews</script>"
    html = f'<div role="main"><h1>Museum</h1>{related}{ignored}{summary}</div>'
    assert maps.parse_place_page(html)["review_count"] == expected


def test_limited_view_hides_count_despite_related_place_ratings():
    assert maps.parse_place_page(fixture("place_attraction"))["review_count"] is None


def test_first_three_results_in_order():
    results = maps.parse_result_list(fixture("result_list"))
    assert [item["name"] for item in results] == [
        "Bánh Xèo 46A",
        "Bếp Cuốn Sài Gòn",
        "Bánh xèo Ăn Ghiền",
    ]
    assert all("/maps/place/" in item["url"] for item in results)
    assert all(item["review_count"] is None for item in results)


def test_result_counts_stay_with_their_own_card():
    html = """<div role="feed"><div>
        <div><a href="/maps/place/A">A</a></div>
        <div><a href="/maps/place/B">B</a><span>(898)</span></div>
        <div><a href="/maps/place/C">C</a><span aria-label="1,234 reviews"></span></div>
    </div></div>"""
    assert [r["review_count"] for r in maps.parse_result_list(html)] == [None, 898, 1234]


@pytest.mark.parametrize(
    ("headings", "feeds", "waits"), [(1, 0, 1), (1, 1, 0), (0, 1, 0), (0, 0, 0)]
)
def test_detail_readiness_has_one_shared_timeout(headings, feeds, waits):
    page = Mock(url="https://www.google.com/maps/search/")
    page.goto.return_value.status = 200
    page.content.return_value = "<main></main>"
    page.get_by_role.return_value.first.wait_for.side_effect = TimeoutError
    heading, feed = Mock(), Mock()
    heading.count.return_value, feed.count.return_value = headings, feeds
    if not (headings or feeds):
        heading.or_.return_value.first.wait_for.side_effect = TimeoutError
    page.locator.side_effect = [heading, feed]
    page.wait_for_function.side_effect = TimeoutError
    assert capture.open_maps_page(page, page.url, "place", TimeoutError, first=True) == (
        page.url,
        "<main></main>",
        200,
    )
    assert page.wait_for_function.call_count == waits
    if waits:
        assert page.wait_for_function.call_args.kwargs["timeout"] == 6_000
    page.wait_for_timeout.assert_not_called()


@pytest.mark.parametrize(
    ("url", "html", "status"),
    [
        ("https://www.google.com/sorry/index?x", "", 200),
        ("", "Unusual traffic", 200),
        ("", "Lưu lượng truy cập bất thường", 200),
        ("", '<iframe src="/recaptcha/anchor">', 200),
        ("", "", 429),
    ],
)
def test_block_signals(url, html, status):
    assert maps.is_blocked(url, html, status)
    assert not maps.is_blocked(fixture("place_food", "url.txt"), fixture("place_food"))


def test_photo_host_size_and_largest_non_avatar():
    base = "https://lh5.googleusercontent.com/p/AF1Qxyz"
    assert maps.upscale_photo_url(base + "=w408-h306-k-no") == base + "=w800-h600-k-no"
    assert maps.upscale_photo_url(base + "=w408?value=1") == base + "=w800?value=1"
    external = "https://googleusercontent.com.example/p?w=1"
    assert maps.upscale_photo_url(external) == external
    html = "".join(f'<img src="{base}=w{w}">' for w in (32, 101, 900, 408))
    assert maps.parse_place_page(html)["photo_url"] == base + "=w900"
    assert not maps.parse_place_page(f'<img src="{base}=w100">')["photo_url"]


def test_name_distance_and_boundaries():
    assert maps.normalize_name("Phở Hòa Pasteur") == maps.normalize_name("pho hoa  pasteur")
    assert maps.normalize_name("Đầm—Sen") == "dam sen"
    assert maps.name_similarity("Phở Hòa Pasteur", "Phở Hòa Pasteur") == 1
    assert maps.name_similarity("Bến Thành", "Phở Hòa") < 0.6
    assert maps.haversine_m(10.77, 106.69, 10.77, 106.69) == 0
    assert maps.haversine_m(0, 0, 0, 1) == pytest.approx(111_319, rel=0.01)
    assert maps.classify(0.6, 150, "") == "VERIFIED"
    assert maps.classify(0.6, 150.1, "") == "MOVED"
    assert maps.classify(0.59, 0, "") == "NOT_FOUND"
    assert maps.classify(1, None, "") == "NOT_FOUND"


@pytest.mark.parametrize(
    ("name_vi", "name_en", "gmaps_name", "distance_m", "category", "gmaps_category", "matched"),
    [
        (
            "Bảo tàng Mỹ thuật TP.HCM",
            "HCMC Fine Arts Museum",
            "Bảo tàng Mỹ thuật Thành phố Hồ Chí Minh",
            163.26,
            "culture",
            "Bảo tàng nghệ thuật",
            True,
        ),
        (
            "Phở Quỳnh",
            "Pho Quynh",
            "Phở Quỳnh - Đ.Phạm Ngũ Lão",
            126.72,
            "food",
            "Nhà hàng phở",
            True,
        ),
        (
            "Bánh Mì Huỳnh Hoa",
            "Banh Mi Huynh Hoa",
            "Bánh Mì Huynh Hoa - Lê Thị Riêng",
            395.44,
            "food",
            "Cửa hàng sandwich",
            True,
        ),
        (
            "Phố Tây Bùi Viện",
            "Bui Vien Walking Street",
            "Phố đi bộ Bùi Viện",
            241.44,
            "attraction",
            "Điểm thu hút khách du lịch",
            True,
        ),
        (
            "Tầng Quan Sát Bitexco",
            "Bitexco Financial Tower SkyDeck",
            "Bitexco Financial Tower",
            62.91,
            "attraction",
            "Trung tâm thương mại",
            True,
        ),
        (
            "Bến Buýt Sông Bạch Đằng",
            "Saigon Waterbus Bach Dang",
            "Bến tàu cao tốc Bạch Đằng",
            1761.6,
            "attraction",
            "Bến du thuyền",
            True,
        ),
        (
            "Súp Cua Toàn Ký",
            "Sup Cua Toan Ky",
            "Súp Cua Tú Tài",
            1179.97,
            "food",
            "Quán súp",
            False,
        ),
        (
            "Bò Né 37 Pasteur",
            "Bo Ne 37 Pasteur",
            "Bò Né Bà Nũi",
            1179.69,
            "food",
            "Quán ăn nhỏ",
            False,
        ),
    ],
)
def test_eight_real_name_pairs(
    name_vi, name_en, gmaps_name, distance_m, category, gmaps_category, matched
):
    sim = maps.name_similarity(name_vi, gmaps_name, aliases=[name_en])
    status = maps.classify(sim, distance_m, "", category, gmaps_category)
    if matched:
        assert sim >= 0.6 or status == "VERIFIED_BY_LOCATION"
        assert status in {"VERIFIED", "MOVED", "VERIFIED_BY_LOCATION"}
    else:
        assert sim < 0.6
        assert status == "NOT_FOUND"


def test_normalize_abbreviations_and_location_fallback():
    variants = ("tp.hcm", "tphcm", "tp hcm", "tp. hồ chí minh", "sài gòn")
    assert len({maps.normalize_name(v) for v in variants}) == 1
    assert maps.normalize_name("Phở Quỳnh | Quận 1, Đường Phạm Ngũ Lão") == "pho quynh"
    assert maps.normalize_name("Cà Phê - Đ. Lê Lợi, Q.1, TP.HCM") == "ca phe"
    assert maps.classify(0.2, 45.0, "", "cafe", "Quán cà phê") == "VERIFIED_BY_LOCATION"
    assert maps.classify(0.2, 60.0, "", "food", "Nhà hàng Việt Nam") == "VERIFIED_BY_LOCATION"
    assert maps.classify(0.2, 60.1, "", "food", "Nhà hàng Việt Nam") == "NOT_FOUND"
    assert maps.classify(0.2, 20.0, "", "food", "Bảo tàng nghệ thuật") == "NOT_FOUND"


def response(key):
    return fixture(key, "url.txt"), fixture(key), 200


class FakeBrowser:
    def __init__(self, *pages):
        self.pending = iter(pages)
        self.urls = []
        self.downloads = []
        self.starts = 0
        self.closes = 0

    @contextmanager
    def open(self):
        self.starts += 1
        try:
            yield self
        finally:
            self.closes += 1

    def goto(self, url):
        self.urls.append(url)
        return next(self.pending)

    def screenshot(self, path):
        path.write_bytes(b"offline screenshot")

    def download(self, url):
        self.downloads.append(url)
        return "text/html", b"invalid photo"


@pytest.fixture
def catalog():
    return [
        {
            "name": name,
            "name_vi": name_vi,
            "latitude": lat,
            "longitude": lng,
            "category": category,
            "district": district,
            "address": address,
        }
        for name, name_vi, lat, lng, category, district, address in [
            (
                "Ben Thanh",
                "Chợ Bến Thành",
                10.7725168,
                106.6980208,
                "attraction",
                "Quận 1",
                "Bến Thành",
            ),
            (
                "Pho Hoa",
                "Phở Hòa Pasteur",
                10.7866905,
                106.6892627,
                "food",
                "Quận 3",
                "260C Pasteur",
            ),
            (
                "Cong Cafe",
                "Cộng Cà Phê",
                10.7782314,
                106.7010998,
                "cafe",
                "Quận 1",
                "26 Lý Tự Trọng",
            ),
        ]
    ]


@pytest.fixture
def run(tmp_path, catalog, monkeypatch):
    monkeypatch.setattr(crawl.time, "sleep", Mock())

    def invoke(browser, places=None, **kwargs):
        return crawl.crawl(
            catalog if places is None else places,
            cache_dir=tmp_path / "cache",
            csv_path=tmp_path / "results.csv",
            browser_factory=browser.open,
            **kwargs,
        )

    return invoke


def read_csv(path):
    with path.open(encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream))


def test_block_on_second_page_checkpoints_first_and_exits(run, tmp_path, capsys):
    browser = FakeBrowser(response("place_attraction"), ("https://www.google.com/sorry/", "", 429))
    assert run(browser) == 2
    assert browser.starts == browser.closes == 1 and len(browser.urls) == 2
    assert [row["name"] for row in read_csv(tmp_path / "results.csv")] == ["Ben Thanh"]
    cached = tmp_path / "cache/ben-thanh"
    assert {p.name for p in cached.iterdir()} == {"page.html", "url.txt", "shot.png", "result.json"}
    assert json.loads((cached / "result.json").read_text())["status"] == "VERIFIED"
    assert not (tmp_path / "cache/pho-hoa/result.json").exists()
    assert "BỊ CHẶN – dừng tại pho-hoa, chạy lại sau ≥ 1 giờ" in capsys.readouterr().out


def test_politeness_and_search_encoding(run, monkeypatch):
    browser = FakeBrowser(
        *(response(key) for key in ("place_attraction", "place_food", "place_cafe"))
    )
    uniform = Mock(side_effect=[4.0, 8.0])
    monkeypatch.setattr(crawl.random, "uniform", uniform)
    assert run(browser) == 0
    assert browser.starts == browser.closes == 1 and len(browser.urls) == 3
    assert [c.args for c in uniform.call_args_list] == [(4, 8), (4, 8)]
    delays = [call.args[0] for call in crawl.time.sleep.call_args_list]
    assert len(delays) == 2 and sum(delays) >= 8 and all(4 <= d <= 8 for d in delays)
    assert parse_qs(urlsplit(browser.urls[1]).query) == {
        "api": ["1"],
        "query": ["Phở Hòa Pasteur, 260C Pasteur, Thành phố Hồ Chí Minh"],
    }
    assert browser.downloads[1] == maps.upscale_photo_url(PHOTO_BASE + FOOD_PHOTO)


def test_cache_refresh_and_review_columns(run, tmp_path):
    browser = FakeBrowser(
        response("place_attraction"), response("place_food"), response("place_cafe")
    )
    assert run(browser) == 0
    csv_path = tmp_path / "results.csv"
    rows = read_csv(csv_path)
    assert all(
        row[col] == ""
        for row in rows
        for col in ("ai_screen", "ai_note", "human_checked", "photo_approved")
    )
    rows[0].update(human_checked="yes", note="Đã xem")
    with csv_path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(rows)
    second = FakeBrowser()
    assert run(second) == 0
    assert second.starts == 0 and not second.urls
    refresh = FakeBrowser(response("place_food"))
    assert run(refresh, refresh="pho-hoa") == 0 and len(refresh.urls) == 1
    assert "Pasteur" in refresh.urls[0]
    assert read_csv(csv_path)[0] == rows[0]


def test_legacy_csv_preserves_review_decisions(run, tmp_path):
    path = tmp_path / "results.csv"
    old_columns = [col for col in CSV_COLUMNS if col != "review_count"]
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=old_columns)
        writer.writeheader()
        writer.writerow({"name": "Ben Thanh", "human_checked": "yes", "note": "Đã xem"})
    assert run(FakeBrowser(), dry_run=True) == 0
    (row,) = read_csv(path)
    assert list(row) == CSV_COLUMNS
    assert (row["review_count"], row["human_checked"], row["note"]) == ("", "yes", "Đã xem")
    path.write_text("name,note\n", encoding="utf-8")
    with pytest.raises(ValueError, match="Sai cột"):
        run(FakeBrowser(), dry_run=True)


def test_block_during_refresh_keeps_previous_evidence(run, tmp_path):
    assert run(FakeBrowser(response("place_food")), only="pho-hoa") == 0
    cache = tmp_path / "cache/pho-hoa"
    old_evidence = {p.name: p.read_bytes() for p in cache.iterdir()}
    old_rows = read_csv(tmp_path / "results.csv")

    refresh = FakeBrowser(response("place_cafe"))
    refresh.download = Mock(side_effect=crawl.Blocked)
    assert run(refresh, refresh="pho-hoa") == 2
    assert len(refresh.urls) == 1 and refresh.download.call_count == 1
    assert read_csv(tmp_path / "results.csv") == old_rows
    assert {p.name: p.read_bytes() for p in cache.iterdir()} == old_evidence


def test_dry_run_cli_and_candidate_csv(run, tmp_path, monkeypatch, capsys):
    assert run(FakeBrowser(response("place_food")), only="pho-hoa") == 0
    candidate = tmp_path / "input.csv"
    candidate.write_text(
        "name,name_vi,address,district,category,lat,lng\n"
        "Pho Hoa,Phở Hòa Pasteur,260C Pasteur,Quận 3,food,10.7,106.6\n"
        "New,Chưa tìm,1 Pasteur,Quận 3,cafe,10.7,106.6\n"
    )
    assert crawl.read_places(candidate)[0]["latitude"] == 10.7
    csv_path = tmp_path / "dry.csv"
    monkeypatch.setattr(crawl, "CACHE", tmp_path / "cache")
    monkeypatch.setattr(crawl, "CSV_PATH", csv_path)
    monkeypatch.setitem(sys.modules, "playwright.sync_api", None)
    assert crawl.main(["--dry-run", "--input", str(candidate), "--limit", "3"]) == 0
    rows = read_csv(csv_path)
    assert list(rows[0]) == CSV_COLUMNS and [row["name"] for row in rows] == ["Pho Hoa"]
    assert capsys.readouterr().out.endswith("Tổng số trang đã mở: 0\n")


def test_list_uses_best_name_and_saves_the_detail_page(run, tmp_path, catalog, capsys):
    results = maps.parse_result_list(fixture("result_list"))
    chosen = results[1]
    html = f"<h1>{chosen['name']}</h1><script>omit()</script>"
    browser = FakeBrowser(response("result_list"), (chosen["url"], html, 200))
    place = dict(catalog[0], name_vi=chosen["name"])
    assert run(browser, places=[place]) == 0
    assert browser.urls[1:] == [chosen["url"]]
    row = read_csv(tmp_path / "results.csv")[0]
    assert (row["gmaps_name"], row["source_url"], row["status"]) == (
        chosen["name"],
        chosen["url"],
        "MOVED",
    )
    assert (tmp_path / "cache/ben-thanh/page.html").read_text() == f"<h1>{chosen['name']}</h1>"
    assert "Tổng số trang đã mở: 2" in capsys.readouterr().out


def test_reclassify_cli_updates_statuses_and_preserves_review_columns(
    tmp_path, monkeypatch, capsys
):
    cache_dir = tmp_path / "cache"
    csv_path = tmp_path / "places_verification.csv"
    candidate_csv = tmp_path / "input.csv"
    candidate_csv.write_text(
        "name,name_vi,address,district,category,lat,lng\n"
        "Notre-Dame Saigon,Nhà thờ Đức Bà Sài Gòn,1 Công xã Paris,Quận 1,culture,10.7797,106.699\n"
        "Pho Quynh,Phở Quỳnh,323 Phạm Ngũ Lão,Quận 1,food,10.7675,106.6907\n"
        "Cafe Apartments,Chung Cư Cà Phê 42 Nguyễn Huệ,42 Nguyễn Huệ,Quận 1,cafe,10.774,106.703\n"
        "Sup Cua Toan Ky,Súp Cua Toàn Ký,86 Hàm Nghi,Quận 1,food,10.771,106.702\n"
        "Closed Cafe,Quán Cũ,1 Lê Lợi,Quận 1,cafe,10.772,106.698\n",
        encoding="utf-8",
    )
    entries = [
        (
            "notre-dame-saigon",
            {
                "name": "Notre-Dame Saigon",
                "name_vi": "Nhà thờ Đức Bà Sài Gòn",
                "district": "Quận 1",
                "gmaps_name": "Nhà thờ Đức Bà Sài Gòn",
                "review_count": 29449,
                "gmaps_category": "Nhà thờ chính tòa Công giáo",
                "closed_status": "Tạm thời đóng cửa",
                "distance_m": 9.73,
                "new_lat": 10.7797855,
                "new_lng": 106.6990189,
                "source_url": "https://www.google.com/maps/place/NotreDame",
                "status": "CLOSED",
                "photo_found": "yes",
                "checked_at": "2026-11-26T16:56:21+00:00",
            },
        ),
        (
            "pho-quynh",
            {
                "name": "Pho Quynh",
                "name_vi": "Phở Quỳnh",
                "district": "Quận 1",
                "gmaps_name": "Phở Quỳnh - Đ.Phạm Ngũ Lão",
                "review_count": 1200,
                "gmaps_category": "Nhà hàng phở",
                "closed_status": "",
                "distance_m": 126.72,
                "new_lat": 10.7674782,
                "new_lng": 106.6906864,
                "source_url": "https://www.google.com/maps/place/PhoQuynh",
                "status": "NOT_FOUND",
                "photo_found": "yes",
                "checked_at": "2026-11-26T17:02:26+00:00",
            },
        ),
        (
            "cafe-apartments",
            {
                "name": "Cafe Apartments",
                "name_vi": "Chung Cư Cà Phê 42 Nguyễn Huệ",
                "district": "Quận 1",
                "gmaps_name": "The Cafe Apartment",
                "review_count": 4300,
                "gmaps_category": "Quán cà phê",
                "closed_status": "",
                "distance_m": 32.5,
                "new_lat": 10.7741,
                "new_lng": 106.7031,
                "source_url": "https://www.google.com/maps/place/CafeApt",
                "status": "NOT_FOUND",
                "photo_found": "yes",
                "checked_at": "2026-11-26T17:05:00+00:00",
            },
        ),
        (
            "sup-cua-toan-ky",
            {
                "name": "Sup Cua Toan Ky",
                "name_vi": "Súp Cua Toàn Ký",
                "district": "Quận 1",
                "gmaps_name": "Súp Cua Tú Tài",
                "review_count": "",
                "gmaps_category": "Quán súp",
                "closed_status": "",
                "distance_m": 1179.97,
                "new_lat": 10.7825,
                "new_lng": 106.6979,
                "source_url": "https://www.google.com/maps/place/SupCua",
                "status": "NOT_FOUND",
                "photo_found": "no",
                "checked_at": "2026-11-26T17:03:10+00:00",
            },
        ),
        (
            "closed-cafe",
            {
                "name": "Closed Cafe",
                "name_vi": "Quán Cũ",
                "district": "Quận 1",
                "gmaps_name": "Quán Cũ",
                "review_count": 50,
                "gmaps_category": "Quán cà phê",
                "closed_status": "Đã đóng cửa vĩnh viễn",
                "distance_m": 12.0,
                "new_lat": 10.772,
                "new_lng": 106.698,
                "source_url": "https://www.google.com/maps/place/ClosedCafe",
                "status": "CLOSED",
                "photo_found": "no",
                "checked_at": "2026-11-26T17:06:00+00:00",
            },
        ),
    ]
    for slug, payload in entries:
        folder = cache_dir / slug
        folder.mkdir(parents=True)
        (folder / "result.json").write_text(
            json.dumps(payload, ensure_ascii=False), encoding="utf-8"
        )

    with csv_path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=CSV_COLUMNS, extrasaction="ignore")
        writer.writeheader()
        writer.writerow(
            {
                **entries[0][1],
                "ai_screen": "NGHI_VAN",
                "ai_note": "Đang trùng tu",
                "human_checked": "yes",
                "photo_approved": "yes",
                "note": "Giữ lại biểu tượng",
            }
        )
        writer.writerow(
            {
                **entries[1][1],
                "ai_screen": "OK",
                "ai_note": "Đúng quán",
                "human_checked": "no",
                "photo_approved": "yes",
                "note": "Chi nhánh Phạm Ngũ Lão",
            }
        )

    monkeypatch.setattr(crawl, "CACHE", cache_dir)
    monkeypatch.setattr(crawl, "CSV_PATH", csv_path)
    monkeypatch.setitem(sys.modules, "playwright.sync_api", None)
    assert crawl.main(["--reclassify", "--input", str(candidate_csv)]) == 0
    out = capsys.readouterr().out
    assert "TEMP_CLOSED: 1" in out and "VERIFIED_BY_LOCATION: 1" in out

    by_name = {row["name"]: row for row in read_csv(csv_path)}
    assert by_name["Notre-Dame Saigon"]["status"] == "TEMP_CLOSED"
    assert by_name["Pho Quynh"]["status"] == "VERIFIED"
    assert by_name["Cafe Apartments"]["status"] == "VERIFIED_BY_LOCATION"
    assert by_name["Sup Cua Toan Ky"]["status"] == "NOT_FOUND"
    assert by_name["Closed Cafe"]["status"] == "CLOSED"

    assert (
        by_name["Notre-Dame Saigon"]["ai_screen"],
        by_name["Notre-Dame Saigon"]["ai_note"],
        by_name["Notre-Dame Saigon"]["human_checked"],
        by_name["Notre-Dame Saigon"]["photo_approved"],
        by_name["Notre-Dame Saigon"]["note"],
    ) == ("NGHI_VAN", "Đang trùng tu", "yes", "yes", "Giữ lại biểu tượng")
    assert (
        by_name["Pho Quynh"]["ai_screen"],
        by_name["Pho Quynh"]["ai_note"],
        by_name["Pho Quynh"]["human_checked"],
        by_name["Pho Quynh"]["photo_approved"],
        by_name["Pho Quynh"]["note"],
    ) == ("OK", "Đúng quán", "no", "yes", "Chi nhánh Phạm Ngũ Lão")


def test_empty_search_does_not_use_camera_coordinates(run, tmp_path):
    browser = FakeBrowser((fixture("result_list", "url.txt"), "<h1>Kết quả</h1>", 200))
    assert run(browser, limit=1) == 0
    row = read_csv(tmp_path / "results.csv")[0]
    assert (row["status"], row["new_lat"], row["source_url"]) == ("NOT_FOUND", "", "")


def test_list_prefers_review_count_among_similar_names(run, catalog, tmp_path):
    list_url, html, status = response("result_list")
    name = "Bánh Xèo 46A"
    html = html.replace('aria-label="Bếp Cuốn Sài Gòn"', f'aria-label="{name}"')
    for stars, count in [("3,8", 5), ("4,9", 898), ("3,9", 9999)]:
        html = html.replace(
            f'aria-label="{stars} sao"', f'aria-label="{stars} sao {count} bài đánh giá"', 1
        )
    results = maps.parse_result_list(html)
    assert [r["review_count"] for r in results] == [5, 898, 9999]
    url = results[1]["url"]
    detail = f'<h1>{name}</h1><span aria-label="5 stars"></span>'
    browser = FakeBrowser((list_url, html, status), (url, detail, 200))
    assert run(browser, places=[dict(catalog[0], name_vi=name)]) == 0
    assert browser.urls[1:] == [url]
    assert json.loads((tmp_path / "cache/ben-thanh/result.json").read_text())["review_count"] == ""


@pytest.mark.parametrize("stub_counts", [False, True])
def test_direct_stub_retries_without_street_and_saves_better_detail(
    run, tmp_path, catalog, capsys, stub_counts
):
    url, main_html, status = response("place_food")
    main_html = main_html.replace(
        'aria-label="4,2 sao "', 'aria-label="4,2 sao 12.345 bài đánh giá"'
    )
    if stub_counts:
        stub = main_html.replace("12.345 bài đánh giá", "5 bài đánh giá")
    else:
        stub = '<h1>Phở Hòa Pasteur</h1><span aria-label="5 sao"></span>'
    browser = FakeBrowser((url + "#stub", stub, 200), (url, main_html, status))
    assert run(browser, places=[catalog[1]]) == 0
    queries = [parse_qs(urlsplit(u).query)["query"][0] for u in browser.urls]
    assert queries == [
        "Phở Hòa Pasteur, 260C Pasteur, Thành phố Hồ Chí Minh",
        "Phở Hòa Pasteur, Quận 3, Thành phố Hồ Chí Minh",
    ]
    (delay,) = crawl.time.sleep.call_args_list
    assert 4 <= delay.args[0] <= 8
    assert "Tổng số trang đã mở: 2" in capsys.readouterr().out
    assert read_csv(tmp_path / "results.csv")[0]["review_count"] == "12345"
    result = json.loads((tmp_path / "cache/pho-hoa/result.json").read_text())
    assert (result["review_count"], result["source_url"]) == (12345, url)


def test_rejected_retries_preserve_original_evidence(run, tmp_path, catalog, capsys):
    url, html, status = response("place_food")
    stub = html.replace('aria-label="4,2 sao "', 'aria-label="4,2 sao 5 bài đánh giá"')
    unrelated = response("place_attraction")
    worse = stub.replace("5 bài đánh giá", "1 bài đánh giá")
    browser = FakeBrowser((url, stub, status), unrelated, (url + "#worse", worse, status))
    browser.screenshot = lambda path: path.write_text(browser.urls[-1])
    assert run(browser, places=[catalog[1]]) == 0
    assert parse_qs(urlsplit(browser.urls[2]).query)["query"] == [
        "Phở Hòa Pasteur, Thành phố Hồ Chí Minh"
    ]
    assert "Tổng số trang đã mở: 3" in capsys.readouterr().out
    directory = tmp_path / "cache/pho-hoa"
    assert (directory / "url.txt").read_text().strip() == url
    assert "5 bài đánh giá" in (directory / "page.html").read_text()
    assert (directory / "shot.png").read_text() == browser.urls[0]
    assert read_csv(tmp_path / "results.csv")[0]["review_count"] == "5"


def test_list_without_counts_tries_next_match_when_first_is_stub(run, tmp_path, catalog):
    list_url, html, status = response("result_list")
    name = "Bánh Xèo 46A"
    html = html.replace('aria-label="Bếp Cuốn Sài Gòn"', f'aria-label="{name}"')
    results = maps.parse_result_list(html)
    assert all(r["review_count"] is None for r in results)
    stub = f'<h1>{name}</h1><span aria-label="5,0 sao"></span>'
    main_url, main_html, main_status = response("place_food")
    main_html = main_html.replace("Phở Hòa Pasteur", name)
    browser = FakeBrowser(
        (list_url, html, status),
        (results[0]["url"], stub, 200),
        (results[1]["url"], main_html, main_status),
    )
    assert run(browser, places=[dict(catalog[0], name_vi=name)]) == 0
    assert browser.urls[1:] == [results[0]["url"], results[1]["url"]]
    result = json.loads((tmp_path / "cache/ben-thanh/result.json").read_text())
    assert result["photo_url"] == PHOTO_BASE + FOOD_PHOTO
    assert result["source_url"] == results[1]["url"]


def test_photo_encoding(tmp_path):
    # Pillow belongs to the script's PEP 723 runtime. When the backend venv lacks it,
    # use an installed Python with Pillow for this isolated, network-free codec check.
    program = """
import io, sys
from pathlib import Path
try:
    from PIL import Image
except ModuleNotFoundError as exc:
    if exc.name == "PIL":
        sys.exit(77)
    raise
from crawl_gmaps import save_photo
directory = Path(sys.argv[1])
for width, mime, accepted in [(401, "text/html", False), (399, "image/jpeg", False),
                              (640, "image/jpeg", True)]:
    data = io.BytesIO()
    Image.effect_noise((width, 480), 80).convert("RGB").save(data, "JPEG", quality=95)
    assert save_photo(mime, data.getvalue(), directory) is accepted
    if accepted:
        assert (directory/"photo.jpg").read_bytes() == data.getvalue()
        webp = directory/"photo.webp"
        assert 0 < webp.stat().st_size <= 150 * 1024
        with Image.open(webp) as image:
            image.load()
            assert image.format == "WEBP" and image.size == (800, 600)
    else:
        assert not list(directory.iterdir())
"""
    interpreters = [Path(sys.executable), *(Path(p) / "python3" for p in os.get_exec_path())]
    for python in dict.fromkeys(interpreters):
        try:
            if not python.is_file():
                continue
        except OSError:
            continue
        result = subprocess.run(
            [python, "-c", program, tmp_path], cwd=SCRIPTS, text=True, capture_output=True
        )
        if result.returncode != 77:
            assert result.returncode == 0, result.stderr
            break
    else:
        pytest.fail("Test ảnh cần một Python có Pillow (dependency PEP 723 của crawler).")


def test_strip_html_redacts_google_public_api_key():
    key = "AIza" + "S" * 35
    cleaned = capture.strip_html(f'<div data-k="{key}">x</div>')
    assert key not in cleaned
    assert "AIza_REDACTED_PUBLIC_MAPS_KEY" in cleaned

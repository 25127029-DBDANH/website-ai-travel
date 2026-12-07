"""RFC 5545 calendar export, unit, and integration tests."""

from __future__ import annotations

import time
from datetime import UTC, date, datetime
from uuid import uuid4

import pytest
from httpx import AsyncClient
from icalendar import Calendar

from app.api.v1.endpoints import calendar as calendar_endpoint
from app.schemas.calendar import (
    MAX_ADDRESS_LENGTH,
    MAX_CALENDAR_ITEMS,
    MAX_CALENDAR_TITLE_LENGTH,
    MAX_DESCRIPTION_LENGTH,
    MAX_EXPORT_ICS_BODY_BYTES,
    MAX_PLACE_NAME_LENGTH,
)
from app.services.calendar_service import (
    build_safe_ics_filename,
    escape_ics_text,
    fold_line,
    generate_ics_content,
    sanitize_ics_id,
)
from app.tests.conftest import create_trip


# ---------------------------------------------------------------------------
# Integration Tests (authenticated DB trip -> RFC 5545 .ics via icalendar)
# ---------------------------------------------------------------------------
@pytest.mark.integration
async def test_export_ics_parses_and_contains_a_30_minute_reminder(
    authenticated_client: AsyncClient, trip_payload: dict[str, object]
) -> None:
    payload = {
        **trip_payload,
        "itinerary_items": [
            {
                "day_number": 1,
                "order_index": 0,
                "place_name": "Independence Palace",
                "address": "135 Nam Ky Khoi Nghia, District 1",
                "latitude": 10.7769,
                "longitude": 106.6953,
                "start_time": "09:00",
                "end_time": "10:00",
            }
        ],
    }
    trip = await create_trip(authenticated_client, payload)
    response = await authenticated_client.get(
        f"/api/v1/calendar/ics/{trip['id']}",
        params={"start_date": date(2026, 12, 1).isoformat()},
    )

    assert response.status_code == 200, response.text
    assert "text/calendar" in response.headers.get("content-type", "")
    calendar = Calendar.from_ical(response.content)
    events = [component for component in calendar.walk() if component.name == "VEVENT"]
    assert events
    alarms = [alarm for event in events for alarm in event.subcomponents if alarm.name == "VALARM"]
    assert alarms
    assert any(alarm.get("TRIGGER").to_ical() == b"-PT30M" for alarm in alarms)


@pytest.mark.integration
async def test_ics_export_rejects_an_unknown_trip(authenticated_client: AsyncClient) -> None:
    response = await authenticated_client.get(
        "/api/v1/calendar/ics/00000000-0000-0000-0000-000000000000",
        params={"start_date": "2026-12-01"},
    )

    assert response.status_code == 404


# ---------------------------------------------------------------------------
# RFC 5545 Escaping & Line Folding Tests
# ---------------------------------------------------------------------------
def test_escape_ics_text_special_characters() -> None:
    """Verify proper escaping of backslash, semicolon, comma, and newlines."""
    assert escape_ics_text("Hello, world; test\\backslash\nnew line") == (
        "Hello\\, world\\; test\\\\backslash\\nnew line"
    )
    assert escape_ics_text("") == ""
    assert escape_ics_text(None) == ""


def test_fold_line_short_string() -> None:
    """Short lines (<= 75 octets) should not be modified."""
    short = "SUMMARY:Tham quan Dinh Độc Lập"
    assert fold_line(short) == short


def test_fold_line_long_vietnamese_string() -> None:
    """Long lines (> 75 octets) must be folded with CRLF + space without splitting UTF-8."""
    long_desc = (
        "DESCRIPTION:Khám phá di tích lịch sử Hội trường Thống Nhất với nhiều hiện vật "
        "quý giá thời kỳ kháng chiến cứu nước và kiến trúc độc đáo của kiến trúc sư Ngô Viết Thụ."
    )
    folded = fold_line(long_desc)
    assert "\r\n " in folded

    physical_lines = folded.split("\r\n")
    for line in physical_lines:
        assert len(line.encode("utf-8")) <= 75


def test_generate_ics_content_structure() -> None:
    """Generated ICS must follow RFC 5545 structure with CRLF and VALARM -PT30M."""
    items = [
        {
            "place_name": "Dinh Độc Lập",
            "day_number": 1,
            "start_time": "08:30",
            "end_time": "10:30",
            "address": "135 Nam Kỳ Khởi Nghĩa, Quận 1",
            "description": "Di tích lịch sử",
            "estimated_cost": 40000,
        },
        {
            "place_name": "Chợ Bến Thành",
            "day_number": 2,
            "time_slot": "14:00 - 16:00",
            "address": "Lê Lợi, Quận 1",
            "estimated_cost": 0,
        },
    ]
    fixed_now = datetime(2026, 11, 20, 10, 0, 0, tzinfo=UTC)
    ics = generate_ics_content(
        trip_id="unit-trip-1",
        title="Sài Gòn 2 ngày",
        items=items,
        start_date=date(2026, 12, 1),
        now_dt=fixed_now,
    )

    assert ics.startswith("BEGIN:VCALENDAR\r\n")
    assert ics.endswith("END:VCALENDAR\r\n")
    assert "VERSION:2.0\r\n" in ics
    assert "DTSTAMP:20261120T100000Z\r\n" in ics
    assert ics.count("BEGIN:VEVENT\r\n") == 2
    assert ics.count("TRIGGER:-PT30M\r\n") == 2
    assert "DTSTART;TZID=Asia/Ho_Chi_Minh:20261201T083000\r\n" in ics
    assert "DTSTART;TZID=Asia/Ho_Chi_Minh:20261202T140000\r\n" in ics


# ---------------------------------------------------------------------------
# Endpoint Tests (using isolated SQLite AsyncClient fixture from conftest.py)
# ---------------------------------------------------------------------------
async def test_get_calendar_ics_success(client: AsyncClient) -> None:
    """GET /api/v1/calendar/ics/demo returns 200 OK with valid .ics attachment."""
    response = await client.get("/api/v1/calendar/ics/demo")
    assert response.status_code == 200
    assert "text/calendar" in response.headers["content-type"]
    assert (
        'attachment; filename="lich-trinh-saigon-demo.ics"'
        in response.headers["content-disposition"]
    )

    body = response.text
    assert "BEGIN:VCALENDAR" in body
    assert "END:VCALENDAR" in body
    assert "TRIGGER:-PT30M" in body
    assert "Chợ Bến Thành" in body


async def test_get_calendar_ics_demo_1_with_start_date(client: AsyncClient) -> None:
    """GET /api/v1/calendar/ics/trip-demo-1 with custom start_date query parameter."""
    response = await client.get("/api/v1/calendar/ics/trip-demo-1?start_date=2026-12-01")
    assert response.status_code == 200
    body = response.text
    assert "20261201T083000" in body
    assert "Dinh Độc Lập" in body


async def test_get_calendar_ics_not_found(client: AsyncClient) -> None:
    """GET /api/v1/calendar/ics/unknown-id with guest session returns 404 NOT FOUND."""
    response = await client.get(
        "/api/v1/calendar/ics/unknown-id-404",
        headers={"x-session-id": str(uuid4())},
    )
    assert response.status_code == 404
    data = response.json()
    assert "Không tìm thấy chuyến đi" in data["detail"]


async def test_post_export_ics_direct(client: AsyncClient) -> None:
    """POST /api/v1/calendar/export-ics generates .ics directly from JSON body."""
    payload = {
        "id": "direct-export-99",
        "title": "Chuyến đi Tự do",
        "start_date": "2026-11-30",
        "items": [
            {
                "place_name": "Bitexco Financial Tower",
                "day_number": 1,
                "start_time": "14:00",
                "end_time": "16:00",
                "address": "2 Hải Triều, Bến Nghé, Quận 1",
                "description": "Ngắm toàn cảnh thành phố từ Saigon Skydeck",
                "estimated_cost": 200000,
            }
        ],
    }

    response = await client.post("/api/v1/calendar/export-ics", json=payload)
    assert response.status_code == 200
    assert "text/calendar" in response.headers["content-type"]
    assert "Bitexco Financial Tower" in response.text
    assert "TRIGGER:-PT30M" in response.text


async def test_preview_calendar_endpoint(client: AsyncClient) -> None:
    """GET /api/v1/calendar/preview/demo returns preview metadata JSON."""
    response = await client.get("/api/v1/calendar/preview/demo")
    assert response.status_code == 200
    data = response.json()
    assert data["trip_id"] == "demo"
    assert data["event_count"] == 2
    assert data["time_zone"] == "Asia/Ho_Chi_Minh"
    assert "BEGIN:VCALENDAR" in data["ics_preview"]


# ---------------------------------------------------------------------------
# RFC 5545 Unfolding, Newline & VTIMEZONE Specific Tests
# ---------------------------------------------------------------------------
def test_unfolded_description_single_escape_newline_and_no_double_escape() -> None:
    """Unfolded DESCRIPTION must contain literal '\\n' and never double-escaped '\\\\n'."""
    items = [
        {
            "place_name": "Bảo tàng Chứng tích Chiến tranh",
            "day_number": 1,
            "start_time": "09:00",
            "end_time": "11:00",
            "address": "28 Võ Văn Tần, Phường 6, Quận 3, TP.HCM",
            "description": "Dòng 1: Giới thiệu hiện vật.\nDòng 2: Khu vực trưng bày ngoài trời.",
            "estimated_cost": 40000,
        }
    ]

    ics_text = generate_ics_content(
        trip_id="test-escape-trip",
        title="Chuyến đi Test Escape",
        items=items,
        start_date=date(2026, 12, 1),
    )

    unfolded = ics_text.replace("\r\n ", "").replace("\r\n\t", "")
    desc_lines = [line for line in unfolded.split("\r\n") if line.startswith("DESCRIPTION:")]
    assert len(desc_lines) >= 2

    event_desc = next(line for line in desc_lines if "Chi phí" in line)
    assert r"\n" in event_desc
    for dline in desc_lines:
        assert r"\\n" not in dline


def test_comma_escaping_not_double_escaped() -> None:
    """Commas in text fields must be escaped as '\\,' and not double-escaped as '\\\\,'."""
    items = [
        {
            "place_name": "Quán Cà Phê, Trà Sữa",
            "day_number": 1,
            "start_time": "14:00",
            "end_time": "15:30",
            "address": "123 Đường Lê Lợi, Phường Bến Nghé, Quận 1, TP.HCM",
            "description": "Gặp gỡ bạn bè, thưởng thức cà phê, ngắm phố xá.",
            "estimated_cost": 50000,
        }
    ]

    ics_text = generate_ics_content(
        trip_id="test-comma-trip",
        title="Test Comma Trip",
        items=items,
        start_date=date(2026, 12, 1),
    )

    unfolded = ics_text.replace("\r\n ", "").replace("\r\n\t", "")
    assert r"\," in unfolded
    assert r"\\," not in unfolded


async def test_vtimezone_asia_ho_chi_minh_block(client: AsyncClient) -> None:
    """Verify full VTIMEZONE definition for Asia/Ho_Chi_Minh in generated ICS."""
    response = await client.get("/api/v1/calendar/ics/demo")
    assert response.status_code == 200
    body = response.text

    assert "BEGIN:VTIMEZONE\r\n" in body
    assert "TZID:Asia/Ho_Chi_Minh\r\n" in body
    assert "BEGIN:STANDARD\r\n" in body
    assert "DTSTART:19700101T000000\r\n" in body
    assert "TZOFFSETFROM:+0700\r\n" in body
    assert "TZOFFSETTO:+0700\r\n" in body
    assert "TZNAME:ICT\r\n" in body
    assert "END:STANDARD\r\n" in body
    assert "END:VTIMEZONE\r\n" in body


# ---------------------------------------------------------------------------
# Security Tests: Authorization Matrix, Public Share Projection & Input Bounds
# ---------------------------------------------------------------------------
@pytest.mark.integration
@pytest.mark.parametrize("route_kind", ["ics", "preview"])
async def test_calendar_authorization_matrix_user_owned_trip(
    client: AsyncClient,
    trip_payload: dict[str, object],
    route_kind: str,
) -> None:
    """Verify owner / other user / other guest / anonymous / share / revoke matrix."""
    owner_username = f"cal_owner_{uuid4().hex[:10]}"
    owner_reg = await client.post(
        "/api/v1/auth/register",
        json={"username": owner_username, "password": "SaigonTrip!2026"},
    )
    assert owner_reg.status_code == 201, owner_reg.text
    owner_headers = {"Authorization": f"Bearer {owner_reg.json()['token']}"}

    other_reg = await client.post(
        "/api/v1/auth/register",
        json={"username": f"cal_other_{uuid4().hex[:10]}", "password": "SaigonTrip!2026"},
    )
    assert other_reg.status_code == 201, other_reg.text
    other_headers = {"Authorization": f"Bearer {other_reg.json()['token']}"}

    private_note = "PRIVATE_ROOM_KEY_402"
    private_checkin_photo = "https://example.com/private-checkin.jpg"
    private_expense = 987654
    private_special_note = "PRIVATE_OWNER_PHONE_0900123456"
    private_home = "Hẻm 99 Riêng Tư, Quận 5"

    created = await client.post(
        "/api/v1/trips/",
        headers=owner_headers,
        json={
            **trip_payload,
            "title": "Lịch riêng chủ chuyến",
            "special_notes": private_special_note,
            "start_location": private_home,
            "itinerary_items": [
                {
                    "day_number": 1,
                    "order_index": 1,
                    "place_name": "Bảo tàng Mỹ thuật TP.HCM",
                    "address": "97A Phó Đức Chính, Quận 1",
                    "description": "Điểm tham quan công khai",
                    "estimated_cost": 30000,
                    "expense_amount": private_expense,
                    "checkin_photo": private_checkin_photo,
                    "checkin_time": "2026-12-01T09:15:00",
                    "note": private_note,
                    "visited": True,
                }
            ],
        },
    )
    assert created.status_code == 201, created.text
    trip_id = created.json()["id"]
    endpoint = f"/api/v1/calendar/{route_kind}/{trip_id}"

    # 1. Owner -> 200
    owner_res = await client.get(endpoint, headers=owner_headers)
    assert owner_res.status_code == 200, owner_res.text

    # 2. Other authenticated user -> 404
    other_res = await client.get(endpoint, headers=other_headers)
    assert other_res.status_code == 404

    # 3. Other guest session -> 404
    other_guest_res = await client.get(endpoint, headers={"x-session-id": str(uuid4())})
    assert other_guest_res.status_code == 404

    # 4. Anonymous -> 401
    anon_res = await client.get(endpoint)
    assert anon_res.status_code == 401

    # 5. Active share token -> 200 with ONLY public fields
    share_res = await client.post(f"/api/v1/trips/{trip_id}/share", headers=owner_headers)
    assert share_res.status_code == 200, share_res.text
    share_token = share_res.json()["token"]

    for shared_url in (
        f"{endpoint}?share_token={share_token}",
        f"/api/v1/calendar/shared/{share_token}/{route_kind}",
    ):
        public_res = await client.get(shared_url)
        assert public_res.status_code == 200, public_res.text
        text_body = public_res.text
        unfolded_body = text_body.replace("\r\n ", "")
        for corpus in (text_body, unfolded_body):
            assert private_note not in corpus
            assert private_checkin_photo not in corpus
            assert str(private_expense) not in corpus
            assert private_special_note not in corpus
            assert private_home not in corpus
        if route_kind == "ics":
            assert "Bảo tàng Mỹ thuật" in unfolded_body
            assert "30\\,000 VND" in unfolded_body

    # 6. Revoked share token -> 404 while owner still succeeds
    revoke_res = await client.delete(f"/api/v1/trips/{trip_id}/share", headers=owner_headers)
    assert revoke_res.status_code == 200, revoke_res.text

    for revoked_url in (
        f"{endpoint}?share_token={share_token}",
        f"/api/v1/calendar/shared/{share_token}/{route_kind}",
    ):
        revoked_res = await client.get(revoked_url)
        assert revoked_res.status_code == 404

    still_owner = await client.get(endpoint, headers=owner_headers)
    assert still_owner.status_code == 200


@pytest.mark.integration
@pytest.mark.parametrize("route_kind", ["ics", "preview"])
async def test_calendar_authorization_matrix_guest_owned_trip(
    client: AsyncClient,
    trip_payload: dict[str, object],
    route_kind: str,
) -> None:
    """Guest trips allow only the matching x-session-id, denying others and anonymous."""
    guest_session = str(uuid4())
    guest_headers = {"x-session-id": guest_session}
    other_guest_headers = {"x-session-id": str(uuid4())}

    created = await client.post(
        "/api/v1/trips/",
        headers=guest_headers,
        json={
            **trip_payload,
            "title": "Lịch khách ẩn danh",
            "itinerary_items": [
                {
                    "day_number": 1,
                    "order_index": 1,
                    "place_name": "Nhà hát Thành phố",
                    "address": "07 Công trường Lam Sơn, Quận 1",
                }
            ],
        },
    )
    assert created.status_code == 201, created.text
    trip_id = created.json()["id"]
    endpoint = f"/api/v1/calendar/{route_kind}/{trip_id}"

    assert (await client.get(endpoint, headers=guest_headers)).status_code == 200
    assert (await client.get(endpoint, headers=other_guest_headers)).status_code == 404
    assert (await client.get(endpoint)).status_code == 401


@pytest.mark.parametrize("demo_id", ["demo", "trip-demo-1"])
@pytest.mark.parametrize("route_kind", ["ics", "preview"])
async def test_calendar_demo_trips_remain_publicly_accessible(
    client: AsyncClient,
    demo_id: str,
    route_kind: str,
) -> None:
    """Pre-seeded demo trips remain accessible without authentication."""
    response = await client.get(f"/api/v1/calendar/{route_kind}/{demo_id}")
    assert response.status_code == 200


@pytest.mark.parametrize("route_kind", ["ics", "preview"])
async def test_calendar_get_rejects_unsafe_trip_id(
    authenticated_client: AsyncClient,
    route_kind: str,
) -> None:
    """Path trip_id outside safe ID characters is rejected with 422."""
    response = await authenticated_client.get(f"/api/v1/calendar/{route_kind}/bad;id%22inject")
    assert response.status_code == 422


async def test_post_export_ics_rejects_oversized_body_before_ics_generation(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Oversized POST body returns 413 before parsing JSON or invoking generate_ics_content."""
    called = 0

    def spy_generate(*args, **kwargs):
        nonlocal called
        called += 1
        return "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"

    monkeypatch.setattr(calendar_endpoint, "generate_ics_content", spy_generate)

    oversized_bytes = b'{"id":"big","title":"' + (b"a" * (MAX_EXPORT_ICS_BODY_BYTES + 128)) + b'"}'
    response = await client.post(
        "/api/v1/calendar/export-ics",
        content=oversized_bytes,
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 413
    assert called == 0


async def test_post_export_ics_rejects_oversized_stream_without_content_length(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Streaming body exceeding MAX_EXPORT_ICS_BODY_BYTES returns 413."""
    called = 0

    def spy_generate(*args, **kwargs):
        nonlocal called
        called += 1
        return "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"

    monkeypatch.setattr(calendar_endpoint, "generate_ics_content", spy_generate)

    async def chunk_stream():
        yield b'{"id":"stream","title":"'
        yield b"x" * (MAX_EXPORT_ICS_BODY_BYTES + 64)
        yield b'","items":[]}'

    response = await client.post(
        "/api/v1/calendar/export-ics",
        content=chunk_stream(),
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 413
    assert called == 0


@pytest.mark.parametrize(
    "bad_payload",
    [
        {
            "id": "too-many-items",
            "title": "Test",
            "items": [{"place_name": f"Place {i}"} for i in range(MAX_CALENDAR_ITEMS + 1)],
        },
        {
            "id": "long-title",
            "title": "T" * (MAX_CALENDAR_TITLE_LENGTH + 1),
            "items": [],
        },
        {
            "id": "long-place",
            "title": "Test",
            "items": [{"place_name": "P" * (MAX_PLACE_NAME_LENGTH + 1)}],
        },
        {
            "id": "long-address",
            "title": "Test",
            "items": [{"place_name": "Ok", "address": "A" * (MAX_ADDRESS_LENGTH + 1)}],
        },
        {
            "id": "long-desc",
            "title": "Test",
            "items": [{"place_name": "Ok", "description": "D" * (MAX_DESCRIPTION_LENGTH + 1)}],
        },
        {
            "id": "day-out-of-range",
            "title": "Test",
            "items": [{"place_name": "Ok", "day_number": 9999}],
        },
        {
            "id": 'unsafe"id\r\nX-Injected:1',
            "title": "Test",
            "items": [{"place_name": "Ok"}],
        },
        {
            "id": "../traversal",
            "title": "Test",
            "items": [{"place_name": "Ok"}],
        },
    ],
)
async def test_post_export_ics_rejects_invalid_or_oversized_fields_before_generation(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    bad_payload: dict[str, object],
) -> None:
    """Schema caps and ID validation return 422 before calling generate_ics_content."""
    called = 0

    def spy_generate(*args, **kwargs):
        nonlocal called
        called += 1
        return "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"

    monkeypatch.setattr(calendar_endpoint, "generate_ics_content", spy_generate)

    response = await client.post("/api/v1/calendar/export-ics", json=bad_payload)
    assert response.status_code == 422
    assert called == 0


def test_fold_line_linear_performance_and_utf8_integrity() -> None:
    """fold_line runs in linear O(n) time and preserves UTF-8 boundaries."""
    long_line = "DESCRIPTION:" + ("Khám phá Sài Gòn 🎉 " * 6000)
    started = time.perf_counter()
    folded = fold_line(long_line)
    elapsed = time.perf_counter() - started

    assert elapsed < 1.0
    assert folded.replace("\r\n ", "") == long_line
    for physical_line in folded.split("\r\n"):
        assert len(physical_line.encode("utf-8")) <= 75


def test_ics_filename_and_uid_sanitize_unsafe_ids() -> None:
    """Even if called directly with an unsafe trip_id, UID and filename remain safe."""
    unsafe_id = 'bad"trip\r\nSUMMARY:FAKE'
    safe_slug = sanitize_ics_id(unsafe_id)
    filename = build_safe_ics_filename(unsafe_id)
    assert safe_slug.startswith("trip-")
    assert '"' not in filename and "\r" not in filename and "\n" not in filename

    ics_text = generate_ics_content(
        trip_id=unsafe_id,
        title="An toàn",
        items=[{"place_name": "Chợ Bến Thành", "day_number": 1}],
        start_date=date(2026, 12, 1),
    )
    unfolded = ics_text.replace("\r\n ", "")
    assert "SUMMARY:FAKE" not in unfolded
    uid_lines = [line for line in unfolded.split("\r\n") if line.startswith("UID:")]
    assert len(uid_lines) == 1
    assert uid_lines[0].startswith(f"UID:{safe_slug}-d1-idx1-")
    parsed = Calendar.from_ical(ics_text)
    assert any(comp.name == "VEVENT" for comp in parsed.walk())

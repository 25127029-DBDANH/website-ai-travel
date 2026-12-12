"""
calendar.py — API endpoints for iCalendar (.ics) generation and Google Calendar export.
Author  : Đàng Minh Hạo (Backend Developer — Routing & Adaptive)
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
from datetime import date
from typing import Annotated, Any
from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    Header,
    HTTPException,
    Path,
    Query,
    Request,
    Response,
    status,
)
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.trips import _owner_filter, _parse_items, _public_items
from app.core.dependencies import TripOwner, get_current_user, get_request_token
from app.db.models import Trip
from app.db.session import get_db
from app.schemas.calendar import (
    MAX_EXPORT_ICS_BODY_BYTES,
    SAFE_CALENDAR_ID_PATTERN,
    CalendarExportResponse,
    CalendarTrip,
)
from app.services.calendar_service import build_safe_ics_filename, generate_ics_content

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/calendar", tags=["Calendar"])

DBSession = Annotated[AsyncSession, Depends(get_db)]

PUBLIC_CALENDAR_FIELDS: tuple[str, ...] = (
    "place_name",
    "day_number",
    "start_time",
    "end_time",
    "time_slot",
    "address",
    "description",
    "estimated_cost",
    "is_indoor",
)

# ---------------------------------------------------------------------------
# Pre-seeded Demo Trips (Pre-warmed for instant presentation & fallback)
# ---------------------------------------------------------------------------
DEMO_TRIPS: dict[str, dict[str, Any]] = {
    "trip-demo-1": {
        "id": "trip-demo-1",
        "title": "Khám phá Văn hóa & Lịch sử Sài Gòn (3 ngày)",
        "items": [
            {
                "day_number": 1,
                "order_index": 1,
                "start_time": "08:30",
                "end_time": "10:30",
                "place_name": "Dinh Độc Lập (Hội trường Thống Nhất)",
                "address": "135 Nam Kỳ Khởi Nghĩa, Phường Bến Thành, Quận 1, TP.HCM",
                "description": (
                    "Di tích lịch sử cấp quốc gia đặc biệt, biểu tượng thống nhất đất nước."
                ),
                "estimated_cost": 65000,
                "is_indoor": True,
            },
            {
                "day_number": 1,
                "order_index": 2,
                "start_time": "11:00",
                "end_time": "12:30",
                "place_name": "Nhà thờ Đức Bà Sài Gòn",
                "address": "01 Công xã Paris, Phường Bến Nghé, Quận 1, TP.HCM",
                "description": "Kiệt tác kiến trúc Gothic cổ kính trung tâm thành phố.",
                "estimated_cost": 0,
                "is_indoor": False,
            },
            {
                "day_number": 1,
                "order_index": 3,
                "start_time": "13:00",
                "end_time": "14:30",
                "place_name": "Bưu điện Trung tâm Sài Gòn",
                "address": "02 Công xã Paris, Phường Bến Nghé, Quận 1, TP.HCM",
                "description": "Công trình kiến trúc kiểu Pháp đặc trưng, chụp ảnh lưu niệm.",
                "estimated_cost": 0,
                "is_indoor": True,
            },
            {
                "day_number": 2,
                "order_index": 1,
                "start_time": "09:00",
                "end_time": "11:30",
                "place_name": "Bảo tàng Chứng tích Chiến tranh",
                "address": "28 Võ Văn Tần, Phường 6, Quận 3, TP.HCM",
                "description": "Bảo tàng trưng bày hiện vật chiến tranh nổi tiếng thế giới.",
                "estimated_cost": 40000,
                "is_indoor": True,
            },
            {
                "day_number": 2,
                "order_index": 2,
                "start_time": "12:00",
                "end_time": "13:30",
                "place_name": "Phở Hòa Pasteur",
                "address": "260C Pasteur, Phường Võ Thị Sáu, Quận 3, TP.HCM",
                "description": "Thưởng thức phở truyền thống danh tiếng Sài Gòn.",
                "estimated_cost": 95000,
                "is_indoor": True,
            },
        ],
    },
    "demo": {
        "id": "demo",
        "title": "Hành trình Trải nghiệm Sài Gòn Cơ bản",
        "items": [
            {
                "day_number": 1,
                "order_index": 1,
                "start_time": "09:00",
                "end_time": "11:00",
                "place_name": "Chợ Bến Thành",
                "address": "Đường Lê Lợi, Phường Bến Thành, Quận 1, TP.HCM",
                "description": "Ngôi chợ biểu tượng giao thương sầm uất hơn 100 năm tuổi.",
                "estimated_cost": 50000,
                "is_indoor": True,
            },
            {
                "day_number": 1,
                "order_index": 2,
                "start_time": "11:30",
                "end_time": "13:00",
                "place_name": "Bến Thành Street Food Market",
                "address": "26-28-30 Thủ Khoa Huân, Bến Thành, Quận 1, TP.HCM",
                "description": "Thiên đường ẩm thực đường phố hiện đại, phong phú món ăn.",
                "estimated_cost": 120000,
                "is_indoor": True,
            },
        ],
    },
}


# ---------------------------------------------------------------------------
# Helpers: Demo Lookup, Authorization, Public Projection, and Safe Responses
# ---------------------------------------------------------------------------
def _get_demo_trip_data(trip_id: str) -> tuple[str, list[dict[str, Any]]] | None:
    """Return pre-seeded read-only demo trip data without touching the database."""
    demo = DEMO_TRIPS.get(trip_id)
    if demo is None:
        return None
    return demo["title"], demo["items"]


def _public_calendar_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Strip private fields and keep only public calendar-safe item attributes."""
    sanitized = _public_items(items)
    projected: list[dict[str, Any]] = []
    for item in sanitized:
        if not isinstance(item, dict):
            continue
        projected.append({field: item[field] for field in PUBLIC_CALENDAR_FIELDS if field in item})
    return projected


async def _resolve_owner(
    token: str | None,
    session_id: UUID | None,
    db: AsyncSession,
) -> TripOwner:
    """Resolve authenticated user or guest UUID owner, or fail closed with 401."""
    if token is not None:
        return TripOwner(user=await get_current_user(token=token, db=db))
    if session_id is not None:
        return TripOwner(session_id=str(session_id))
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="AUTH_REQUIRED",
        headers={"WWW-Authenticate": "Bearer"},
    )


async def _get_trip_data(
    trip_id: str,
    db: AsyncSession,
    *,
    owner: TripOwner | None = None,
    share_token: str | None = None,
) -> tuple[str, list[dict[str, Any]]] | None:
    """
    Load trip title and itinerary items from the database enforcing either
    an active share_token (public projection) or trip ownership.
    """
    if share_token is None and owner is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="AUTH_REQUIRED",
            headers={"WWW-Authenticate": "Bearer"},
        )

    try:
        if share_token is not None:
            stmt = select(Trip).where(
                Trip.id == trip_id,
                Trip.share_token.is_not(None),
                Trip.share_token == share_token,
            )
            res = await db.execute(stmt)
            db_trip = res.scalar_one_or_none()
            if (
                db_trip is None
                or db_trip.share_token is None
                or not hmac.compare_digest(db_trip.share_token, share_token)
            ):
                return None
            return db_trip.title, _public_calendar_items(_parse_items(db_trip))

        stmt = select(Trip).where(Trip.id == trip_id, _owner_filter(owner))
        res = await db.execute(stmt)
        db_trip = res.scalar_one_or_none()
        if db_trip is None:
            return None
        return db_trip.title, _parse_items(db_trip)
    except SQLAlchemyError as exc:
        logger.error("Database query failed when fetching trip %s: %s", trip_id, exc)
        raise


async def _get_shared_trip_by_token(
    share_token: str,
    db: AsyncSession,
) -> tuple[str, str, list[dict[str, Any]]] | None:
    """Load a shared trip by active token and return a server-generated slug + public items."""
    try:
        stmt = select(Trip).where(
            Trip.share_token.is_not(None),
            Trip.share_token == share_token,
        )
        res = await db.execute(stmt)
        db_trip = res.scalar_one_or_none()
        if (
            db_trip is None
            or db_trip.share_token is None
            or not hmac.compare_digest(db_trip.share_token, share_token)
        ):
            return None
        public_slug = f"shared-{hashlib.sha256(db_trip.id.encode('utf-8')).hexdigest()[:12]}"
        return public_slug, db_trip.title, _public_calendar_items(_parse_items(db_trip))
    except SQLAlchemyError as exc:
        logger.error("Database query failed when fetching shared trip: %s", exc)
        raise


async def _load_accessible_trip_data(
    trip_id: str,
    db: AsyncSession,
    *,
    token: str | None,
    session_id: UUID | None,
    share_token: str | None,
) -> tuple[str, list[dict[str, Any]]]:
    """Load demo, shared, or owned trip data, raising 401/404 when unauthorized/missing."""
    demo_data = _get_demo_trip_data(trip_id)
    if demo_data is not None:
        return demo_data

    if share_token is not None:
        trip_data = await _get_trip_data(trip_id, db, share_token=share_token)
    else:
        owner = await _resolve_owner(token=token, session_id=session_id, db=db)
        trip_data = await _get_trip_data(trip_id, db, owner=owner)

    if trip_data is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Không tìm thấy chuyến đi với mã: {trip_id}",
        )
    return trip_data


async def _read_bounded_json_body(
    request: Request,
    max_bytes: int = MAX_EXPORT_ICS_BODY_BYTES,
) -> Any:
    """Read and parse a JSON body without exceeding max_bytes."""
    content_length_raw = request.headers.get("content-length")
    if content_length_raw is not None:
        try:
            if int(content_length_raw) > max_bytes:
                raise HTTPException(
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                    detail="PAYLOAD_TOO_LARGE",
                )
        except ValueError:
            pass

    chunks: list[bytes] = []
    total_bytes = 0
    async for chunk in request.stream():
        total_bytes += len(chunk)
        if total_bytes > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail="PAYLOAD_TOO_LARGE",
            )
        chunks.append(chunk)

    raw_bytes = b"".join(chunks)
    if not raw_bytes:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="INVALID_JSON",
        )

    try:
        return json.loads(raw_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="INVALID_JSON",
        ) from exc


def _ics_file_response(trip_id: str, ics_text: str) -> Response:
    """Build an .ics file download response with a safe server-derived filename."""
    filename = build_safe_ics_filename(trip_id)
    return Response(
        content=ics_text,
        media_type="text/calendar; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-cache",
        },
    )


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------
@router.get(
    "/ics/{trip_id}",
    summary="Tải file iCalendar (.ics) của chuyến đi (Chuẩn RFC 5545, nhắc 30 phút)",
    response_class=Response,
    responses={
        200: {
            "content": {"text/calendar": {}},
            "description": (
                "File iCalendar (.ics) sẵn sàng nhập vào Google Calendar hoặc Apple Calendar."
            ),
        },
        401: {"description": "Cần đăng nhập hoặc gửi header x-session-id hợp lệ."},
        404: {"description": "Không tìm thấy chuyến đi tương ứng với trip_id."},
    },
)
async def get_trip_ics(
    db: DBSession,
    trip_id: str = Path(
        ...,
        min_length=1,
        max_length=64,
        pattern=SAFE_CALENDAR_ID_PATTERN,
    ),
    start_date: str | None = Query(
        default=None,
        pattern=r"^\d{4}-\d{2}-\d{2}$",
        description="Ngày bắt đầu hành trình (định dạng YYYY-MM-DD, mặc định ngày mai)",
    ),
    share_token: str | None = Query(
        default=None,
        min_length=1,
        max_length=128,
        description="Share token công khai của chuyến đi (nếu xem từ liên kết chia sẻ)",
    ),
    token: str | None = Depends(get_request_token),
    session_id: UUID | None = Header(default=None, alias="x-session-id"),
) -> Response:
    """
    Export a trip's complete schedule to an RFC 5545 compliant `.ics` calendar file.
    Requires trip ownership, a valid active share_token, or a pre-seeded demo ID.
    """
    title, items = await _load_accessible_trip_data(
        trip_id,
        db,
        token=token,
        session_id=session_id,
        share_token=share_token,
    )
    ics_text = generate_ics_content(
        trip_id=trip_id,
        title=title,
        items=items,
        start_date=start_date,
    )
    return _ics_file_response(trip_id, ics_text)


@router.get(
    "/shared/{share_token}/ics",
    summary="Tải file iCalendar (.ics) cho hành trình được chia sẻ công khai",
    response_class=Response,
    responses={
        200: {
            "content": {"text/calendar": {}},
            "description": "File iCalendar (.ics) công khai không chứa thông tin riêng tư.",
        },
        404: {"description": "Liên kết chia sẻ không hợp lệ hoặc đã bị thu hồi."},
    },
)
async def get_shared_trip_ics(
    db: DBSession,
    share_token: str = Path(..., min_length=1, max_length=128),
    start_date: str | None = Query(
        default=None,
        pattern=r"^\d{4}-\d{2}-\d{2}$",
        description="Ngày bắt đầu hành trình (định dạng YYYY-MM-DD, mặc định ngày mai)",
    ),
) -> Response:
    """Export a shared trip to .ics using only public fields and a server-generated slug."""
    shared_data = await _get_shared_trip_by_token(share_token, db)
    if shared_data is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="SHARE_TOKEN_INVALID",
        )

    public_slug, title, items = shared_data
    ics_text = generate_ics_content(
        trip_id=public_slug,
        title=title,
        items=items,
        start_date=start_date,
    )
    return _ics_file_response(public_slug, ics_text)


@router.get(
    "/shared/{share_token}/preview",
    response_model=CalendarExportResponse,
    summary="Xem trước thông tin đồng bộ lịch của hành trình được chia sẻ công khai",
)
async def preview_shared_calendar(
    db: DBSession,
    share_token: str = Path(..., min_length=1, max_length=128),
) -> CalendarExportResponse:
    """Return summary metadata and ICS preview for a publicly shared trip."""
    shared_data = await _get_shared_trip_by_token(share_token, db)
    if shared_data is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="SHARE_TOKEN_INVALID",
        )

    public_slug, title, items = shared_data
    ics_text = generate_ics_content(trip_id=public_slug, title=title, items=items)
    preview_snippet = "\n".join(ics_text.split("\r\n")[:10])

    return CalendarExportResponse(
        trip_id=public_slug,
        title=title,
        event_count=len(items),
        time_zone="Asia/Ho_Chi_Minh",
        ics_preview=preview_snippet,
    )


@router.post(
    "/export-ics",
    summary="Sinh file .ics trực tiếp từ dữ liệu JSON (không cần lưu DB)",
    response_class=Response,
    responses={
        413: {"description": "Payload vượt quá giới hạn dung lượng cho phép."},
        422: {"description": "Dữ liệu đầu vào không hợp lệ hoặc vượt giới hạn trường."},
    },
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {
                    "schema": CalendarTrip.model_json_schema(),
                }
            },
        }
    },
)
async def export_ics_from_payload(request: Request) -> Response:
    """
    Generate and return an RFC 5545 `.ics` file directly from a JSON payload.
    Enforces request body size and schema limits before ICS generation.
    """
    raw_data = await _read_bounded_json_body(request)
    try:
        payload = CalendarTrip.model_validate(raw_data)
    except ValidationError as exc:
        raise RequestValidationError(exc.errors()) from exc

    items_dicts = [item.model_dump() for item in payload.items]
    start_date_str = (
        payload.start_date.isoformat()
        if isinstance(payload.start_date, date)
        else payload.start_date
    )

    ics_text = generate_ics_content(
        trip_id=payload.id,
        title=payload.title,
        items=items_dicts,
        start_date=start_date_str,
    )
    return _ics_file_response(payload.id, ics_text)


@router.get(
    "/preview/{trip_id}",
    response_model=CalendarExportResponse,
    summary="Xem trước thông tin đồng bộ lịch trước khi tải",
    responses={
        401: {"description": "Cần đăng nhập hoặc gửi header x-session-id hợp lệ."},
        404: {"description": "Không tìm thấy chuyến đi tương ứng với trip_id."},
    },
)
async def preview_calendar(
    db: DBSession,
    trip_id: str = Path(
        ...,
        min_length=1,
        max_length=64,
        pattern=SAFE_CALENDAR_ID_PATTERN,
    ),
    share_token: str | None = Query(
        default=None,
        min_length=1,
        max_length=128,
        description="Share token công khai của chuyến đi (nếu xem từ liên kết chia sẻ)",
    ),
    token: str | None = Depends(get_request_token),
    session_id: UUID | None = Header(default=None, alias="x-session-id"),
) -> CalendarExportResponse:
    """Return summary metadata and a snippet of the generated .ics file."""
    title, items = await _load_accessible_trip_data(
        trip_id,
        db,
        token=token,
        session_id=session_id,
        share_token=share_token,
    )
    ics_text = generate_ics_content(trip_id=trip_id, title=title, items=items)
    preview_snippet = "\n".join(ics_text.split("\r\n")[:10])

    return CalendarExportResponse(
        trip_id=trip_id,
        title=title,
        event_count=len(items),
        time_zone="Asia/Ho_Chi_Minh",
        ics_preview=preview_snippet,
    )

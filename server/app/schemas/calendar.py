"""
calendar.py — Pydantic schemas for Calendar and ICS export.
Author  : Đàng Minh Hạo (Backend Developer — Routing & Adaptive)
"""

from __future__ import annotations

from datetime import date

from pydantic import BaseModel, Field

SAFE_CALENDAR_ID_PATTERN = r"^[A-Za-z0-9_-]{1,64}$"
MAX_CALENDAR_ITEMS = 100
MAX_EXPORT_ICS_BODY_BYTES = 128 * 1024  # 128 KiB
MAX_CALENDAR_TITLE_LENGTH = 200
MAX_PLACE_NAME_LENGTH = 200
MAX_ADDRESS_LENGTH = 300
MAX_DESCRIPTION_LENGTH = 2000
MAX_TIME_STRING_LENGTH = 16
MAX_TIME_SLOT_LENGTH = 32
MAX_DAY_NUMBER = 30
MAX_ESTIMATED_COST = 1_000_000_000


class CalendarActivity(BaseModel):
    """Schema for a single activity/stop to be converted into an iCalendar VEVENT."""

    place_name: str = Field(
        min_length=1,
        max_length=MAX_PLACE_NAME_LENGTH,
        description="Tên địa điểm / hoạt động",
    )
    day_number: int = Field(
        default=1,
        ge=1,
        le=MAX_DAY_NUMBER,
        description="Ngày thứ mấy của chuyến đi (1, 2, ...)",
    )
    start_time: str = Field(
        default="09:00",
        max_length=MAX_TIME_STRING_LENGTH,
        description="Giờ bắt đầu (định dạng HH:MM)",
    )
    end_time: str = Field(
        default="11:00",
        max_length=MAX_TIME_STRING_LENGTH,
        description="Giờ kết thúc (định dạng HH:MM)",
    )
    time_slot: str | None = Field(
        default=None,
        max_length=MAX_TIME_SLOT_LENGTH,
        description="Khung giờ (tùy chọn, ví dụ 09:00 - 11:00)",
    )
    address: str | None = Field(
        default=None,
        max_length=MAX_ADDRESS_LENGTH,
        description="Địa chỉ của địa điểm",
    )
    description: str | None = Field(
        default=None,
        max_length=MAX_DESCRIPTION_LENGTH,
        description="Mô tả hoặc lưu ý",
    )
    estimated_cost: int | None = Field(
        default=0,
        ge=0,
        le=MAX_ESTIMATED_COST,
        description="Chi phí dự kiến (VND)",
    )
    is_indoor: bool | None = Field(default=False, description="Địa điểm trong nhà hay ngoài trời")


class CalendarTrip(BaseModel):
    """Schema for a complete trip to export into iCalendar format."""

    id: str = Field(
        min_length=1,
        max_length=64,
        pattern=SAFE_CALENDAR_ID_PATTERN,
        description="Mã định danh chuyến đi (Trip ID)",
    )
    title: str = Field(
        default="Chuyến đi Sài Gòn",
        min_length=1,
        max_length=MAX_CALENDAR_TITLE_LENGTH,
        description="Tiêu đề chuyến đi",
    )
    start_date: date | None = Field(default=None, description="Ngày bắt đầu (YYYY-MM-DD)")
    items: list[CalendarActivity] = Field(
        default_factory=list,
        max_length=MAX_CALENDAR_ITEMS,
        description="Danh sách các điểm dừng",
    )


class CalendarExportResponse(BaseModel):
    """Metadata response when generating or previewing calendar data."""

    trip_id: str = Field(description="Trip ID")
    title: str = Field(description="Tên chuyến đi")
    event_count: int = Field(description="Số lượng sự kiện được tạo")
    time_zone: str = Field(default="Asia/Ho_Chi_Minh", description="Múi giờ")
    ics_preview: str | None = Field(default=None, description="Nội dung tóm tắt iCalendar")

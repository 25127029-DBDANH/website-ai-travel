"""Explicit fields for the admin API, shared by JSON and CSV responses."""

from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Annotated, Any, Generic, Literal, TypeVar
from urllib.parse import urlsplit

from fastapi import Query
from pydantic import AfterValidator, BaseModel, Field, field_validator


def _utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


UTCDateTime = Annotated[datetime, AfterValidator(_utc)]
Item = TypeVar("Item")
OverviewRange = Literal["7d", "30d", "90d"]


@dataclass
class Pagination:
    page: Annotated[int, Query(ge=1)] = 1
    page_size: Annotated[int, Query(ge=1, le=100)] = 20


@dataclass
class UserFilters:
    q: str | None = None
    plan: str | None = None
    active: bool | None = None
    sort: Literal["created_at", "-created_at", "trips", "-trips"] = "-created_at"


@dataclass
class TripFilters:
    q: str | None = None
    ai_source: str | None = None
    owner: Literal["user", "guest"] | None = None
    start: Annotated[date | None, Query(alias="from")] = None
    end: Annotated[date | None, Query(alias="to")] = None


@dataclass
class SubscriptionFilters:
    status: str | None = None
    plan: str | None = None


@dataclass
class PaymentFilters(SubscriptionFilters):
    provider: str | None = None
    start: Annotated[date | None, Query(alias="from")] = None
    end: Annotated[date | None, Query(alias="to")] = None


class AdminPage(BaseModel, Generic[Item]):
    items: list[Item]
    total: int
    page: int
    page_size: int


class AdminNotFound(BaseModel):
    detail: Literal["NOT_FOUND"]


class AdminMe(BaseModel):
    is_admin: Literal[True]
    email: str


class AdminTotals(BaseModel):
    users: int
    new_users: int
    guest_sessions: int
    trips: int
    new_trips: int
    revenue_vnd: int
    active_subscriptions: dict[str, int]
    trips_by_ai_source: dict[str, int]


class AdminDay(BaseModel):
    date: date
    new_users: int = 0
    trips: int = 0
    revenue_vnd: int = 0


class AdminOverview(BaseModel):
    range: OverviewRange
    totals: AdminTotals
    series: list[AdminDay]


class AdminUser(BaseModel):
    id: str
    username: str
    email: str | None
    full_name: str | None
    email_verified: bool
    is_active: bool
    created_at: UTCDateTime
    plan_code: str | None
    trip_count: int
    last_trip_at: UTCDateTime | None


class AdminUserProfile(AdminUser):
    avatar_url: str | None
    has_password: bool
    has_google: bool


class AdminOwner(BaseModel):
    type: Literal["user", "guest"]
    user_id: str | None
    username: str | None


class AdminTrip(BaseModel):
    id: str
    title: str
    days: int
    place_count: int
    budget: int
    total_estimated: int
    ai_source: str | None
    status: str
    travel_date: str | None
    created_at: UTCDateTime
    owner: AdminOwner


class AdminPayment(BaseModel):
    id: str
    user_id: str | None
    username: str | None
    plan_code: str
    billing: str
    amount_vnd: int
    provider: str
    status: str
    created_at: UTCDateTime
    paid_at: UTCDateTime | None


class AdminSubscription(BaseModel):
    id: str
    user_id: str
    username: str
    plan_code: str
    status: str
    started_at: UTCDateTime
    expires_at: UTCDateTime


class AdminUsage(BaseModel):
    metric: str
    period: str
    count: int


class AdminEvent(BaseModel):
    at: UTCDateTime
    kind: Literal["signup", "trip", "payment", "subscription"]
    label: str
    ref_id: str | None


class AdminUserDetail(BaseModel):
    user: AdminUserProfile
    subscriptions: list[AdminSubscription]
    payments: list[AdminPayment]
    trips: list[AdminTrip]
    usage: list[AdminUsage]
    timeline: list[AdminEvent]


class AdminBroadcast(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=2000)
    link: str | None = Field(default=None, max_length=500)

    @field_validator("link")
    @classmethod
    def validate_link(cls, value: str | None) -> str | None:
        if value is None:
            return value
        if value != value.strip() or "\\" in value or any(ord(c) < 32 for c in value):
            raise ValueError("Invalid link")
        if value.startswith("/") and not value.startswith("//"):
            return value
        if value.startswith("https://") and urlsplit(value).hostname:
            return value
        raise ValueError("Expected a local path or HTTPS URL")


class AdminNotification(BaseModel):
    id: str
    type: str
    title: str
    body: str
    link: str | None
    created_at: UTCDateTime


class AdminAuditEntry(BaseModel):
    id: str
    admin_user_id: str | None
    admin_username: str | None
    action: str
    target: str | None
    meta: dict[str, Any]
    created_at: UTCDateTime

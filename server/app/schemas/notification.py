"""Pydantic schemas for notifications and system status endpoints."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, Field


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


UtcTimestamp = Annotated[datetime, AfterValidator(_as_utc)]


class NotificationOut(BaseModel):
    id: str
    audience: Literal["user", "broadcast"]
    type: str
    title: str
    body: str
    link: str | None = None
    meta: dict[str, Any] = Field(default_factory=dict)
    read_at: UtcTimestamp | None = None
    is_read: bool
    created_at: UtcTimestamp


class NotificationListOut(BaseModel):
    items: list[NotificationOut]
    total: int
    unread_count: int
    limit: int
    offset: int
    has_more: bool


class NotificationReadOut(BaseModel):
    id: str
    is_read: bool
    read_at: UtcTimestamp
    unread_count: int


class NotificationReadAllOut(BaseModel):
    updated: int
    unread_count: int


class AiStatusOut(BaseModel):
    state: Literal["ok", "degraded", "quota"]
    since: UtcTimestamp | None = None
    active_model: str | None = None
    model_label: str | None = None
    last_error_kind: str


class SystemStatusOut(BaseModel):
    ai: AiStatusOut

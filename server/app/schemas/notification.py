"""Pydantic schemas for notifications and system status endpoints."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field


class NotificationOut(BaseModel):
    id: str
    audience: Literal["user", "broadcast"]
    type: str
    title: str
    body: str
    link: str | None = None
    meta: dict[str, Any] = Field(default_factory=dict)
    read_at: datetime | None = None
    is_read: bool
    created_at: datetime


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
    read_at: datetime
    unread_count: int


class NotificationReadAllOut(BaseModel):
    updated: int
    unread_count: int


class AiStatusOut(BaseModel):
    state: Literal["ok", "degraded", "quota"]
    since: datetime | None = None
    last_error_kind: str


class SystemStatusOut(BaseModel):
    ai: AiStatusOut

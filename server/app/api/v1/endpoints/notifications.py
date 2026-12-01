"""REST endpoints for user, guest-session, and broadcast notifications."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import TripOwner, get_owner
from app.db.session import get_db
from app.schemas.notification import (
    NotificationListOut,
    NotificationReadAllOut,
    NotificationReadOut,
)
from app.services.notification_service import (
    list_notifications,
    mark_all_notifications_read,
    mark_notification_read,
)

router = APIRouter(prefix="/notifications", tags=["notifications"])


@router.get("", response_model=NotificationListOut)
@router.get("/", response_model=NotificationListOut, include_in_schema=False)
async def get_notifications(
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0, le=1000),
    unread_only: bool = Query(False),
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
) -> NotificationListOut:
    result = await list_notifications(
        db,
        owner,
        limit=limit,
        offset=offset,
        unread_only=unread_only,
    )
    await db.commit()
    return result


@router.post("/read-all", response_model=NotificationReadAllOut)
async def read_all_notifications(
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
) -> NotificationReadAllOut:
    result = await mark_all_notifications_read(db, owner)
    await db.commit()
    return result


@router.post("/{notification_id}/read", response_model=NotificationReadOut)
async def read_notification(
    notification_id: str,
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
) -> NotificationReadOut:
    result = await mark_notification_read(db, owner, notification_id)
    await db.commit()
    return result

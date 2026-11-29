"""Transactional notification service for users, guest sessions, and broadcasts."""

from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from fastapi import HTTPException, status
from sqlalchemy import and_, case, delete, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import TripOwner
from app.db.models import Notification, NotificationRead, Trip
from app.schemas.notification import (
    NotificationListOut,
    NotificationOut,
    NotificationReadAllOut,
    NotificationReadOut,
)
from app.utils.time import utc_now

logger = logging.getLogger(__name__)

_VN_TZ = timezone(timedelta(hours=7))


def _insert(db: AsyncSession, model):
    if db.get_bind().dialect.name == "sqlite":
        return sqlite_insert(model)
    return postgres_insert(model)


def _insert_read_receipt(db: AsyncSession):
    return _insert(db, NotificationRead).on_conflict_do_nothing(
        index_elements=["notification_id", "recipient_key"]
    )


async def _ensure_outer_transaction(db: AsyncSession) -> None:
    # sqlite3 legacy transaction mode starts a transaction on DML, but not on
    # SAVEPOINT. Releasing the first savepoint would commit independently.
    if db.get_bind().dialect.name == "sqlite":
        conn = await db.connection()
        raw = await conn.get_raw_connection()
        if not raw.driver_connection.in_transaction:
            await conn.exec_driver_sql("BEGIN")


def _tomorrow_vn_iso() -> str:
    return (datetime.now(_VN_TZ).date() + timedelta(days=1)).isoformat()


def recipient_key_for_owner(owner: TripOwner) -> str:
    """Return canonical recipient key for an authenticated user or guest session."""
    if owner.user is not None:
        return f"user:{owner.user.id}"
    if owner.session_id is not None:
        return f"session:{owner.session_id}"
    raise ValueError("TripOwner must provide user or session_id.")


def _parse_meta(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except (json.JSONDecodeError, TypeError):
        return {}


def _to_notification_out(
    notif: Notification,
    effective_read_at: datetime | None,
) -> NotificationOut:
    audience: Literal["user", "broadcast"] = (
        "broadcast" if notif.audience == "broadcast" else "user"
    )
    return NotificationOut(
        id=notif.id,
        audience=audience,
        type=notif.type,
        title=notif.title,
        body=notif.body,
        link=notif.link,
        meta=_parse_meta(notif.meta),
        read_at=effective_read_at,
        is_read=effective_read_at is not None,
        created_at=notif.created_at,
    )


async def create_notification(
    db: AsyncSession,
    *,
    type: str,
    title: str,
    body: str,
    user_id: str | None = None,
    session_id: str | None = None,
    audience: str = "user",
    link: str | None = None,
    meta: dict[str, Any] | None = None,
    dedupe_key: str | None = None,
) -> Notification | None:
    """Insert a notification inside a SAVEPOINT so duplicate/DB errors stay isolated."""
    if audience == "broadcast":
        recipient_key = "broadcast"
        target_user_id = None
        target_session_id = None
    elif audience == "user":
        if user_id:
            recipient_key = f"user:{user_id}"
            target_user_id = user_id
            target_session_id = None
        elif session_id:
            recipient_key = f"session:{session_id}"
            target_user_id = None
            target_session_id = session_id
        else:
            raise ValueError("User notification requires user_id or session_id.")
    else:
        raise ValueError(f"Unsupported notification audience: {audience!r}")

    values = dict(
        user_id=target_user_id,
        session_id=target_session_id,
        recipient_key=recipient_key,
        audience=audience,
        type=type,
        title=title,
        body=body,
        link=link,
        meta=json.dumps(meta or {}, ensure_ascii=False),
        created_at=utc_now(),
        dedupe_key=dedupe_key,
    )
    await _ensure_outer_transaction(db)
    async with db.begin_nested():
        return await db.scalar(
            _insert(db, Notification)
            .values(**values)
            .on_conflict_do_nothing(index_elements=["recipient_key", "dedupe_key"])
            .returning(Notification)
        )


async def safe_create_notification(
    db: AsyncSession,
    *,
    type: str,
    title: str,
    body: str,
    user_id: str | None = None,
    session_id: str | None = None,
    audience: str = "user",
    link: str | None = None,
    meta: dict[str, Any] | None = None,
    dedupe_key: str | None = None,
) -> Notification | None:
    """Best-effort wrapper around create_notification that never raises or logs PII."""
    try:
        return await create_notification(
            db,
            type=type,
            title=title,
            body=body,
            user_id=user_id,
            session_id=session_id,
            audience=audience,
            link=link,
            meta=meta,
            dedupe_key=dedupe_key,
        )
    except Exception:
        logger.warning("Could not create notification.")
        return None


async def transfer_guest_notifications(
    db: AsyncSession,
    *,
    session_id: str,
    user_id: str,
) -> int:
    """Move guest notifications and broadcast read receipts to user inside a savepoint."""
    guest_key = f"session:{session_id}"
    user_key = f"user:{user_id}"
    transferred = 0
    try:
        await _ensure_outer_transaction(db)
        async with db.begin_nested():
            rows = await db.execute(
                select(Notification.id, Notification.dedupe_key)
                .where(Notification.recipient_key == guest_key, Notification.audience == "user")
                .order_by(Notification.id)
                .with_for_update()
            )
            for notification_id, dedupe_key in rows:
                guest_row = and_(
                    Notification.id == notification_id, Notification.recipient_key == guest_key
                )
                try:
                    async with db.begin_nested():
                        moved = await db.execute(
                            update(Notification)
                            .where(guest_row)
                            .values(user_id=user_id, session_id=None, recipient_key=user_key)
                        )
                    transferred += moved.rowcount
                except IntegrityError:
                    duplicate = await db.scalar(
                        select(Notification.id).where(
                            Notification.recipient_key == user_key,
                            Notification.dedupe_key == dedupe_key,
                        )
                    )
                    if dedupe_key is None or duplicate is None:
                        raise
                    await db.execute(delete(Notification).where(guest_row))

            receipts = await db.execute(
                delete(NotificationRead)
                .where(NotificationRead.recipient_key == guest_key)
                .returning(NotificationRead.notification_id, NotificationRead.read_at)
            )
            claimed_reads = [
                {"notification_id": nid, "recipient_key": user_key, "read_at": read_at}
                for nid, read_at in receipts
            ]
            if claimed_reads:
                await db.execute(_insert_read_receipt(db), claimed_reads)
    except Exception:
        logger.warning("Could not transfer guest notifications.")
        return 0
    return transferred


async def ensure_lazy_notifications(db: AsyncSession, owner: TripOwner) -> None:
    """Idempotently emit upcoming-trip and missing-recovery-code reminders."""
    try:
        tomorrow_vn = _tomorrow_vn_iso()
        if owner.user is not None:
            owner_clause = Trip.user_id == owner.user.id
        else:
            owner_clause = and_(Trip.user_id.is_(None), Trip.session_id == owner.session_id)

        async with db.begin_nested():
            upcoming_trips = await db.execute(
                select(Trip.id, Trip.title, Trip.travel_date)
                .where(owner_clause, Trip.travel_date == tomorrow_vn)
                .order_by(Trip.id)
            )
        for trip in upcoming_trips:
            await safe_create_notification(
                db,
                user_id=owner.user.id if owner.user else None,
                session_id=None if owner.user else owner.session_id,
                type="trip_upcoming",
                title="Chuyến đi của bạn khởi hành ngày mai",
                body=(
                    f'Lịch trình "{trip.title}" ngày {trip.travel_date} của bạn đã sẵn sàng. '
                    "Hãy kiểm tra lại điểm hẹn và thời tiết trước giờ xuất phát."
                ),
                link=f"/trip/{trip.id}",
                meta={"trip_id": trip.id, "travel_date": trip.travel_date},
                dedupe_key=f"trip_upcoming:{trip.id}:{trip.travel_date}",
            )

        if owner.user is not None and owner.user.has_password and not owner.user.has_recovery_code:
            await safe_create_notification(
                db,
                user_id=owner.user.id,
                type="security_recovery_code_missing",
                title="Chưa lưu mã khôi phục tài khoản",
                body=(
                    "Tài khoản của bạn chưa có mã khôi phục mật khẩu. "
                    "Vào Cài đặt để tạo và lưu mã dự phòng ngay."
                ),
                link="/settings",
                meta={},
                dedupe_key=f"recovery_code_missing:{owner.user.id}",
            )
    except Exception:
        logger.warning("Could not generate notification reminders.")


def _visibility_clause(recipient_key: str):
    return or_(
        and_(Notification.audience == "user", Notification.recipient_key == recipient_key),
        Notification.audience == "broadcast",
    )


def _effective_read_at_expr():
    return case(
        (Notification.audience == "broadcast", NotificationRead.read_at),
        else_=Notification.read_at,
    )


async def count_unread_notifications(db: AsyncSession, recipient_key: str) -> int:
    effective_read_at = _effective_read_at_expr()
    stmt = (
        select(func.count(Notification.id))
        .select_from(Notification)
        .outerjoin(
            NotificationRead,
            and_(
                NotificationRead.notification_id == Notification.id,
                NotificationRead.recipient_key == recipient_key,
            ),
        )
        .where(
            _visibility_clause(recipient_key),
            effective_read_at.is_(None),
        )
    )
    count = await db.scalar(stmt)
    return int(count or 0)


async def list_notifications(
    db: AsyncSession,
    owner: TripOwner,
    *,
    limit: int = 20,
    offset: int = 0,
    unread_only: bool = False,
) -> NotificationListOut:
    await ensure_lazy_notifications(db, owner)
    recipient_key = recipient_key_for_owner(owner)
    effective_read_at = _effective_read_at_expr()

    join_clause = and_(
        NotificationRead.notification_id == Notification.id,
        NotificationRead.recipient_key == recipient_key,
    )
    filters = [_visibility_clause(recipient_key)]
    if unread_only:
        filters.append(effective_read_at.is_(None))

    total_stmt = (
        select(func.count(Notification.id))
        .select_from(Notification)
        .outerjoin(NotificationRead, join_clause)
        .where(*filters)
    )
    total = int((await db.scalar(total_stmt)) or 0)

    unread_count = total if unread_only else await count_unread_notifications(db, recipient_key)

    items_stmt = (
        select(Notification, effective_read_at.label("effective_read_at"))
        .outerjoin(NotificationRead, join_clause)
        .where(*filters)
        .order_by(Notification.created_at.desc(), Notification.id.desc())
        .offset(offset)
        .limit(limit)
    )
    rows = (await db.execute(items_stmt)).all()
    items = [_to_notification_out(notif, eff_read_at) for notif, eff_read_at in rows]

    return NotificationListOut(
        items=items,
        total=total,
        unread_count=unread_count,
        limit=limit,
        offset=offset,
        has_more=(offset + len(items)) < total,
    )


async def mark_notification_read(
    db: AsyncSession,
    owner: TripOwner,
    notification_id: str,
) -> NotificationReadOut:
    recipient_key = recipient_key_for_owner(owner)
    now = utc_now()
    read_at = await db.scalar(
        update(Notification)
        .where(
            Notification.id == notification_id,
            Notification.audience == "user",
            Notification.recipient_key == recipient_key,
        )
        .values(read_at=func.coalesce(Notification.read_at, now))
        .returning(Notification.read_at)
    )
    if read_at is None:
        broadcast_id = await db.scalar(
            select(Notification.id).where(
                Notification.id == notification_id, Notification.audience == "broadcast"
            )
        )
        if broadcast_id is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "NOTIFICATION_NOT_FOUND")
        await db.execute(
            _insert_read_receipt(db).values(
                notification_id=broadcast_id, recipient_key=recipient_key, read_at=now
            )
        )
        read_at = await db.scalar(
            select(NotificationRead.read_at).where(
                NotificationRead.notification_id == broadcast_id,
                NotificationRead.recipient_key == recipient_key,
            )
        )

    unread_count = await count_unread_notifications(db, recipient_key)
    return NotificationReadOut(
        id=notification_id,
        is_read=True,
        read_at=read_at,
        unread_count=unread_count,
    )


async def mark_all_notifications_read(
    db: AsyncSession,
    owner: TripOwner,
) -> NotificationReadAllOut:
    await ensure_lazy_notifications(db, owner)
    recipient_key = recipient_key_for_owner(owner)
    now = utc_now()

    user_result = await db.execute(
        update(Notification)
        .where(
            Notification.audience == "user",
            Notification.recipient_key == recipient_key,
            Notification.read_at.is_(None),
        )
        .values(read_at=now)
        .returning(Notification.id)
    )
    updated_user = len(user_result.scalars().all())

    unread_broadcast_ids = list(
        (
            await db.execute(
                select(Notification.id)
                .outerjoin(
                    NotificationRead,
                    and_(
                        NotificationRead.notification_id == Notification.id,
                        NotificationRead.recipient_key == recipient_key,
                    ),
                )
                .where(
                    Notification.audience == "broadcast",
                    NotificationRead.id.is_(None),
                )
            )
        )
        .scalars()
        .all()
    )
    updated_broadcast = 0
    if unread_broadcast_ids:
        receipts = [
            {"notification_id": nid, "recipient_key": recipient_key, "read_at": now}
            for nid in unread_broadcast_ids
        ]
        inserted = await db.scalars(
            _insert_read_receipt(db).returning(NotificationRead.id), receipts
        )
        updated_broadcast = len(inserted.all())

    unread_count = await count_unread_notifications(db, recipient_key)
    return NotificationReadAllOut(
        updated=updated_user + updated_broadcast,
        unread_count=unread_count,
    )


async def delete_user_notifications(db: AsyncSession, user_id: str) -> None:
    """Delete personal notifications and broadcast read markers when deleting a user."""
    user_key = f"user:{user_id}"
    await db.execute(delete(NotificationRead).where(NotificationRead.recipient_key == user_key))
    await db.execute(
        delete(Notification).where(
            Notification.audience == "user",
            or_(Notification.user_id == user_id, Notification.recipient_key == user_key),
        )
    )

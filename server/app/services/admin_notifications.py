"""Admin send history and transactional delivery to a snapshot of user IDs."""

import hashlib
import json

from fastapi import HTTPException
from sqlalchemy import delete, func, insert, literal, select, union_all, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import AdminAuditLog, Notification, NotificationRead, NotificationSend, User
from app.schemas.admin import AdminBroadcast, AdminNotification, AdminSend, Recipients, UserFilters
from app.services.admin_service import record_audit, users_query
from app.services.notification_service import _insert, create_notification
from app.utils.time import utc_now


def recipients_query(target: Recipients):
    if target.mode == "search":
        matches = users_query(UserFilters(q=target.q)).order_by(None).subquery()
        return select(matches.c.id)
    stmt = select(User.id)
    if target.mode == "selected":
        stmt = stmt.where(User.id.in_(target.user_ids))
    return stmt


async def count_recipients(db: AsyncSession, target: Recipients) -> int:
    return await db.scalar(select(func.count()).select_from(recipients_query(target).subquery()))


def history_query():
    reads = select(func.count(Notification.read_at)).where(
        Notification.send_id == NotificationSend.id
    )
    batches = select(
        NotificationSend.id,
        literal("admin_message").label("type"),
        NotificationSend.title,
        NotificationSend.body,
        NotificationSend.link,
        NotificationSend.created_at,
        NotificationSend.mode,
        NotificationSend.keyword,
        NotificationSend.recipient_count,
        reads.scalar_subquery().label("read_count"),
        NotificationSend.sender_id,
    ).where(NotificationSend.deleted_at.is_(None))
    legacy_reads = select(func.count(NotificationRead.id)).where(
        NotificationRead.notification_id == Notification.id
    )
    sender = (
        select(AdminAuditLog.admin_user_id)
        .where(AdminAuditLog.action == "broadcast", AdminAuditLog.target == Notification.id)
        .limit(1)
    )
    broadcasts = select(
        Notification.id,
        Notification.type,
        Notification.title,
        Notification.body,
        Notification.link,
        Notification.created_at,
        literal("all"),
        literal(None),
        literal(None),
        legacy_reads.scalar_subquery(),
        sender.scalar_subquery(),
    ).where(Notification.audience == "broadcast")
    history = union_all(batches, broadcasts).subquery()
    return select(history).order_by(history.c.created_at.desc(), history.c.id)


async def history_item(db, send_id):
    history = history_query().order_by(None).subquery()
    row = (await db.execute(select(history).where(history.c.id == send_id))).mappings().one()
    return AdminNotification(**row)


async def broadcast(db: AsyncSession, admin: User, payload: AdminBroadcast):
    row = await create_notification(
        db, type="admin_broadcast", audience="broadcast", **payload.model_dump()
    )
    record_audit(db, admin, "broadcast", row.id)
    await db.flush()
    return await history_item(db, row.id)


async def send(db: AsyncSession, admin: User, payload: AdminSend):
    fingerprint = hashlib.sha256(
        json.dumps(payload.model_dump(mode="json"), sort_keys=True).encode()
    ).hexdigest()
    send_id = await db.scalar(
        _insert(db, NotificationSend)
        .values(
            sender_id=admin.id,
            request_key=str(payload.request_key),
            fingerprint=fingerprint,
            mode=payload.recipients.mode,
            keyword=payload.recipients.q,
            title=payload.title,
            body=payload.body,
            link=payload.link,
        )
        .on_conflict_do_nothing(index_elements=["sender_id", "request_key"])
        .returning(NotificationSend.id)
    )
    if send_id is None:
        previous = await db.scalar(
            select(NotificationSend)
            .where(
                NotificationSend.sender_id == admin.id,
                NotificationSend.request_key == str(payload.request_key),
            )
            .with_for_update()
        )
        if previous.fingerprint != fingerprint or previous.deleted_at is not None:
            raise HTTPException(409, "ADMIN_REQUEST_KEY_CONFLICT")
        return await history_item(db, previous.id)

    ids = (await db.scalars(recipients_query(payload.recipients))).all()
    if not ids:
        raise HTTPException(422, "ADMIN_NO_RECIPIENTS")
    if payload.expected_count is not None and len(ids) != payload.expected_count:
        raise HTTPException(409, "ADMIN_RECIPIENT_COUNT_CHANGED")
    statement = insert(Notification).values(
        send_id=send_id,
        title=payload.title,
        body=payload.body,
        link=payload.link,
        type="admin_message",
        audience="user",
    )
    for start in range(0, len(ids), 500):
        await db.execute(
            statement,
            [{"user_id": uid, "recipient_key": f"user:{uid}"} for uid in ids[start : start + 500]],
        )
    await db.execute(
        update(NotificationSend)
        .where(NotificationSend.id == send_id)
        .values(recipient_count=len(ids))
    )
    record_audit(db, admin, "notification.send", send_id, recipients=len(ids))
    return await history_item(db, send_id)


async def remove(db: AsyncSession, admin: User, send_id: str):
    # Keep the request key after deletion so a delayed retry cannot recreate a message.
    removed = await db.scalar(
        update(NotificationSend)
        .where(NotificationSend.id == send_id, NotificationSend.deleted_at.is_(None))
        .values(deleted_at=utc_now(), title="", body="", link=None, keyword=None)
        .returning(NotificationSend.id)
    )
    if removed:
        await db.execute(delete(Notification).where(Notification.send_id == send_id))
    else:
        removed = await db.scalar(
            delete(Notification)
            .where(Notification.id == send_id, Notification.audience == "broadcast")
            .returning(Notification.id)
        )
    if removed:
        record_audit(db, admin, "notification.delete", send_id)

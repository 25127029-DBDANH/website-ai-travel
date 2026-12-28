"""
smoke_db.py — CI smoke check against a real PostgreSQL instance.

Verifies:
1. create_tables() succeeds on a fresh PostgreSQL database.
2. create_tables() is idempotent when invoked a second time.
3. seed_places() populates more than 300 HCMC places.
4. Inserting and updating User/Trip rows with naive UTC timestamps succeeds.
5. Feedback upserts once per trip, filters by date and survives account deletion.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from uuid import uuid4

from sqlalchemy import func, select

SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from app.api.v1.endpoints.admin.feedback import feedback_query, feedback_summary  # noqa: E402
from app.api.v1.endpoints.feedback import save_feedback  # noqa: E402
from app.db.hcmc_data import seed_places  # noqa: E402
from app.db.models import (  # noqa: E402
    Feedback,
    Notification,
    NotificationRead,
    Place,
    Trip,
    User,
)
from app.db.session import AsyncSessionLocal, create_tables, engine  # noqa: E402
from app.utils.time import utc_now  # noqa: E402


async def check_feedback() -> None:
    async with AsyncSessionLocal() as db:
        try:
            user = User(username=f"smoke_{uuid4().hex[:12]}", hashed_password="!unusable")
            db.add(user)
            await db.flush()
            trip = Trip(user_id=user.id, title="Feedback smoke", travel_date="2026-12-01")
            db.add(trip)
            await db.flush()
            values = {
                "kind": "trip",
                "rating": 4,
                "issues": '["slow"]',
                "comment": "smoke",
                "trip_id": trip.id,
                "user_id": user.id,
            }
            first = await save_feedback(db, values)
            if await save_feedback(db, {**values, "rating": 2}) != first:
                raise SystemExit("Feedback was duplicated for one trip.")
            today = utc_now().date()
            found = feedback_query(rating=2, issue="slow", start=today, end=today, q="SMOKE")
            summary = await feedback_summary(found, db)
            if summary["total"] != 1 or summary["average_rating"] != 2:
                raise SystemExit(f"Feedback filters returned {summary!r}")
            await db.delete(trip)
            await db.delete(user)
            await db.flush()
            row = await db.get(Feedback, first, populate_existing=True)
            if row is None or row.trip_id is not None or row.user_id is not None:
                raise SystemExit("Feedback must survive account deletion without a link.")
        finally:
            await db.rollback()  # nothing from this check is kept
    print("Postgres smoke: feedback upsert+filter+account deletion OK")


async def main() -> None:
    try:
        await create_tables()
        await create_tables()
        await seed_places()

        async with AsyncSessionLocal() as session:
            place_count = await session.scalar(select(func.count()).select_from(Place))

        if not place_count or place_count <= 300:
            raise SystemExit(f"Expected more than 300 seeded places, got {place_count!r}")

        print(f"Postgres smoke check passed: {place_count} places seeded.")
        await check_feedback()

        user_id = None
        trip_id = None
        notif_id = None
        broadcast_id = None
        notif_read_id = None
        try:
            async with AsyncSessionLocal() as session:
                user = User(
                    username=f"smoke_{uuid4().hex[:12]}",
                    hashed_password="!smoke_unusable_password",
                )
                session.add(user)
                await session.flush()
                user_id = user.id

                trip = Trip(
                    user_id=user.id,
                    title="Postgres smoke trip",
                    travel_date="2026-12-01",
                )
                session.add(trip)
                await session.flush()
                trip_id = trip.id

                notif = Notification(
                    user_id=user.id,
                    recipient_key=f"user:{user.id}",
                    audience="user",
                    type="trip_created",
                    title="Smoke notification",
                    body="Postgres smoke notification body",
                    link=f"/trip/{trip.id}",
                    meta="{}",
                    created_at=utc_now(),
                    dedupe_key=f"smoke:{trip.id}",
                )
                broadcast = Notification(
                    recipient_key="broadcast",
                    audience="broadcast",
                    type="system_broadcast",
                    title="Smoke broadcast",
                    body="Postgres smoke broadcast body",
                    meta="{}",
                    created_at=utc_now(),
                    dedupe_key=f"smoke_broadcast:{uuid4().hex[:12]}",
                )
                session.add_all([notif, broadcast])
                await session.flush()
                notif_id = notif.id
                broadcast_id = broadcast.id

                notif_read = NotificationRead(
                    notification_id=broadcast.id,
                    recipient_key=f"user:{user.id}",
                    read_at=utc_now(),
                )
                session.add(notif_read)
                await session.flush()
                notif_read_id = notif_read.id
                await session.commit()

                trip.updated_at = utc_now()
                user.updated_at = utc_now()
                notif.read_at = utc_now()
                notif_read.read_at = utc_now()
                await session.commit()

            print("Postgres smoke: user/trip/notification insert+update OK")
        finally:
            async with AsyncSessionLocal() as session:
                if notif_read_id is not None:
                    row = await session.get(NotificationRead, notif_read_id)
                    if row is not None:
                        await session.delete(row)
                for nid in (notif_id, broadcast_id):
                    if nid is not None:
                        row = await session.get(Notification, nid)
                        if row is not None:
                            await session.delete(row)
                if trip_id is not None:
                    trip = await session.get(Trip, trip_id)
                    if trip is not None:
                        await session.delete(trip)
                if user_id is not None:
                    user = await session.get(User, user_id)
                    if user is not None:
                        await session.delete(user)
                await session.commit()

        async with AsyncSessionLocal() as session:
            remaining_trips = await session.scalar(
                select(func.count()).select_from(Trip).where(Trip.id == trip_id)
            )
            remaining_users = await session.scalar(
                select(func.count()).select_from(User).where(User.id == user_id)
            )
            remaining_notifs = await session.scalar(
                select(func.count())
                .select_from(Notification)
                .where(Notification.id.in_([nid for nid in (notif_id, broadcast_id) if nid]))
            )
            remaining_reads = await session.scalar(
                select(func.count())
                .select_from(NotificationRead)
                .where(NotificationRead.id == notif_read_id)
            )
        if remaining_trips or remaining_users or remaining_notifs or remaining_reads:
            raise SystemExit("Postgres smoke cleanup failed for User/Trip/Notification rows.")
        print("Postgres smoke: user/trip/notification delete+cleanup OK")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())

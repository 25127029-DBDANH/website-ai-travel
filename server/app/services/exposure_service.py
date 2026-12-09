"""Per-owner counters of places shown in saved trips and places marked visited (T-174).

Planning reads `score = shown_count + 2 * visited_count` to prefer places the traveler has
not seen yet. Owners are `u:<user_id>` or `s:<session uuid>`. Writes are best-effort: the
`safe_*` wrappers run inside a savepoint, log a failure and never break the trip request.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Iterable

from sqlalchemy import case, delete, func, select
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import PlaceExposure
from app.utils.time import utc_now

logger = logging.getLogger(__name__)

VISIT_WEIGHT = 2
_MAX_PLACE_ID = 128


def exposure_owner_key(user_id: str | None, session_id: str | uuid.UUID | None) -> str | None:
    """`u:<id>` for an account, `s:<uuid>` for a guest session, None for anyone else."""
    if user_id:
        return f"u:{user_id}"
    try:
        return f"s:{uuid.UUID(str(session_id or ''))}"
    except ValueError:
        return None


def _place_ids(place_ids: Iterable[object]) -> list[str]:
    ids = (pid.strip() for pid in place_ids if isinstance(pid, str))
    return sorted({pid for pid in ids if pid and len(pid) <= _MAX_PLACE_ID})


def _insert(db: AsyncSession):
    if db.get_bind().dialect.name == "sqlite":
        return sqlite_insert(PlaceExposure)
    return postgres_insert(PlaceExposure)


async def _ensure_outer_transaction(db: AsyncSession) -> None:
    # sqlite3 starts a transaction on DML, not on SAVEPOINT; releasing the first
    # savepoint would otherwise commit on its own (same as notification_service).
    if db.get_bind().dialect.name == "sqlite":
        conn = await db.connection()
        raw = await conn.get_raw_connection()
        if not raw.driver_connection.in_transaction:
            await conn.exec_driver_sql("BEGIN")


async def _upsert(db: AsyncSession, rows: list[dict]) -> None:
    """Insert rows or add their counts to the existing (owner_key, place_id) rows."""
    if not rows:
        return
    table = PlaceExposure.__table__.c
    stmt = _insert(db).values(rows)
    newer = stmt.excluded.last_shown_at
    await db.execute(
        stmt.on_conflict_do_update(
            index_elements=["owner_key", "place_id"],
            set_={
                "shown_count": table.shown_count + stmt.excluded.shown_count,
                "visited_count": table.visited_count + stmt.excluded.visited_count,
                "last_shown_at": case(
                    (newer > table.last_shown_at, newer),
                    else_=func.coalesce(table.last_shown_at, newer),
                ),
            },
        )
    )


async def record_shown(
    db: AsyncSession, owner_key: str | None, place_ids: Iterable[object]
) -> None:
    """shown_count +1 once for each distinct place id."""
    ids = _place_ids(place_ids)
    if not owner_key or not ids:
        return
    now = utc_now()
    await _upsert(
        db,
        [
            dict(
                owner_key=owner_key,
                place_id=pid,
                shown_count=1,
                visited_count=0,
                last_shown_at=now,
            )
            for pid in ids
        ],
    )


async def record_visited(db: AsyncSession, owner_key: str | None, place_id: object) -> None:
    """visited_count +1 for one place (called when a stop turns visited)."""
    ids = _place_ids([place_id])
    if not owner_key or not ids:
        return
    await _upsert(
        db,
        [
            dict(
                owner_key=owner_key,
                place_id=ids[0],
                shown_count=0,
                visited_count=1,
                last_shown_at=None,
            )
        ],
    )


async def load_exposure(db: AsyncSession, owner_keys: Iterable[str | None]) -> dict[str, int]:
    """place_id -> shown_count + 2 * visited_count, summed over the given owners."""
    keys = sorted({key for key in owner_keys if key})
    if not keys:
        return {}
    score = func.sum(PlaceExposure.shown_count + VISIT_WEIGHT * PlaceExposure.visited_count)
    rows = await db.execute(
        select(PlaceExposure.place_id, score)
        .where(PlaceExposure.owner_key.in_(keys))
        .group_by(PlaceExposure.place_id)
    )
    return {place_id: int(total or 0) for place_id, total in rows if total}


async def merge_owner(db: AsyncSession, from_key: str | None, to_key: str | None) -> None:
    """Add every counter of `from_key` to `to_key`, then delete the `from_key` rows."""
    if not from_key or not to_key or from_key == to_key:
        return
    rows = (
        await db.scalars(select(PlaceExposure).where(PlaceExposure.owner_key == from_key))
    ).all()
    await _upsert(
        db,
        [
            dict(
                owner_key=to_key,
                place_id=row.place_id,
                shown_count=row.shown_count,
                visited_count=row.visited_count,
                last_shown_at=row.last_shown_at,
            )
            for row in rows
        ],
    )
    await db.execute(delete(PlaceExposure).where(PlaceExposure.owner_key == from_key))


async def _best_effort(db: AsyncSession, action: str, call) -> None:
    try:
        await _ensure_outer_transaction(db)
        async with db.begin_nested():
            await call()
    except Exception:
        logger.warning("Could not %s place exposure counters.", action, exc_info=True)


async def safe_record_shown(
    db: AsyncSession, owner_key: str | None, place_ids: Iterable[object]
) -> None:
    ids = _place_ids(place_ids)
    if owner_key and ids:
        await _best_effort(db, "record shown", lambda: record_shown(db, owner_key, ids))


async def safe_record_visited(db: AsyncSession, owner_key: str | None, place_id: object) -> None:
    if owner_key and _place_ids([place_id]):
        await _best_effort(db, "record visited", lambda: record_visited(db, owner_key, place_id))


async def safe_merge_owner(db: AsyncSession, from_key: str | None, to_key: str | None) -> None:
    if from_key and to_key and from_key != to_key:
        await _best_effort(db, "merge", lambda: merge_owner(db, from_key, to_key))


async def safe_load_exposure(db: AsyncSession, owner_keys: Iterable[str | None]) -> dict[str, int]:
    keys = [key for key in owner_keys if key]
    if not keys:
        return {}
    try:
        return await load_exposure(db, keys)
    except Exception:
        logger.warning("Could not load place exposure counters.", exc_info=True)
        return {}

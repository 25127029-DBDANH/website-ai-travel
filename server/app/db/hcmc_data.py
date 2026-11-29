"""Reviewed HCMC catalog and idempotent startup seed for SQLite and PostgreSQL."""

from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import NAMESPACE_URL, uuid5

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

# These are renames of the same venue. Replacements get their own identity.
_PREVIOUS_NAMES = {
    "A Little - Cafe And More": "Moon Maison Cafe",
    "Chùa Xá Lợi": "Xa Loi Pagoda",
    "Giáo xứ Tân Định": "Tan Dinh Church",
    "St Francis Xavier Church": "Cha Tam Church",
    "Chua Quan Am - Hoi Quan On Lang": "On Lang Temple",
    "Kim Bien Market": "Kim Bien Chemical Market",
}


def _load_catalog() -> list[dict[str, Any]]:
    rows = json.loads(Path(__file__).with_name("places_catalog.json").read_text(encoding="utf-8"))
    if not rows:
        raise ValueError("Cannot synchronize an empty place catalog")
    for row in rows:
        urls = row.pop("photo_urls")
        source = row["source_url"]
        photos = [{"url": url, "source": "Google Maps", "source_url": source} for url in urls]
        # Stable IDs also let offline catalog consumers refer to newly seeded rows.
        row.update(
            id=str(uuid5(NAMESPACE_URL, f"hcmc-places/{row['name']}")),
            tags=json.dumps(row["tags"], ensure_ascii=False),
            hours_text="\n".join(row.pop("opening_hours")) or None,
            photos=json.dumps(photos, ensure_ascii=False),
            photo_url=urls[0],
            photo_source_url=source,
            photo_is_generic=False,
            is_active=True,
        )
    return rows


PLACES = _load_catalog()


async def seed_places(session: AsyncSession | None = None) -> None:
    """Refresh retained places in place and retire absent rows without breaking trip references."""
    from sqlalchemy import select, text

    from app.db.models import Place

    if session is None:
        from app.db.session import AsyncSessionLocal

        async with AsyncSessionLocal() as owned_session:
            await seed_places(owned_session)
        return

    # Serialize simultaneous worker startups before taking the catalog snapshot.
    dialect = session.get_bind().dialect.name
    if dialect == "postgresql":
        await session.execute(text("LOCK TABLE places IN SHARE ROW EXCLUSIVE MODE"))
    elif dialect == "sqlite" and not session.in_transaction():
        await session.execute(text("BEGIN IMMEDIATE"))

    existing = (
        await session.scalars(select(Place).order_by(Place.is_active.desc(), Place.id))
    ).all()
    by_name: dict[str, Place] = {}
    for place in existing:
        by_name.setdefault(place.name, place)

    retained_ids = set()
    inserted = updated = retired = 0
    for row in PLACES:
        name = row["name"]
        current = by_name.get(name) or by_name.get(_PREVIOUS_NAMES.get(name, ""))
        if current is None:
            session.add(Place(**row))
            inserted += 1
            continue

        retained_ids.add(current.id)
        changed = False
        for key, value in row.items():
            if key != "id" and getattr(current, key) != value:
                setattr(current, key, value)
                changed = True
        updated += int(changed)

    for place in existing:
        if place.is_active and place.id not in retained_ids:
            place.is_active = False
            retired += 1

    await session.commit()
    logger.info(
        "Catalog synchronized: %d inserted, %d updated, %d retired", inserted, updated, retired
    )


if __name__ == "__main__":
    asyncio.run(seed_places())

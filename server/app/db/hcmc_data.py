"""Reviewed HCMC catalog and idempotent startup seed for SQLite and PostgreSQL."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import NAMESPACE_URL, uuid5

try:
    from app.db.taxonomy import load_taxonomy, make_group_key, validate_catalog_row
except ModuleNotFoundError:  # scripts/place_crawl load this file by path, server/ not on path
    import importlib.util

    _spec = importlib.util.spec_from_file_location(
        "hcmc_taxonomy", Path(__file__).with_name("taxonomy.py")
    )
    _taxonomy = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_taxonomy)
    load_taxonomy = _taxonomy.load_taxonomy
    make_group_key = _taxonomy.make_group_key
    validate_catalog_row = _taxonomy.validate_catalog_row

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


CATALOG_PATH = Path(__file__).with_name("places_catalog.json")


def catalog_id(name: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"hcmc-places/{name}"))


def _json_list(value: list[str] | None) -> str | None:
    return None if value is None else json.dumps(value, ensure_ascii=False)


def _load_catalog(path: Path = CATALOG_PATH) -> list[dict[str, Any]]:
    rows = json.loads(path.read_text(encoding="utf-8"))
    if not rows:
        raise ValueError("Cannot synchronize an empty place catalog")
    for row in rows:
        validate_catalog_row(row)
        # Taxonomy keys are optional in the catalog; a missing key clears the column.
        # `dishes` stays a list (or None) and is written to place_dishes, not to places.
        type_code = row.get("type_code")
        cuisine_code = row.get("cuisine_code")
        row.update(
            type_code=type_code,
            cuisine_code=cuisine_code,
            brand=row.get("brand"),
            duration_min=row.get("duration_min"),
            meal_roles=_json_list(row.get("meal_roles")),
            best_times=_json_list(row.get("best_times")),
            dishes=row.get("dishes"),
            group_key=make_group_key(
                row.get("district"), type_code, cuisine_code, row.get("price_tier")
            ),
        )
        urls = row.pop("photo_urls") or []
        source = row["source_url"]
        licensed_by_url = {
            entry["url"]: entry
            for entry in (row.pop("photos", None) or [])
            if isinstance(entry, dict) and isinstance(entry.get("url"), str)
        }
        photos: list[dict[str, Any]] = []
        for url in urls:
            meta = licensed_by_url.get(url)
            if meta is not None:
                photo_item: dict[str, Any] = {
                    "url": url,
                    "source": meta.get("source") or "Wikimedia Commons",
                    "source_url": meta.get("source_url") or source,
                }
                for extra_key in ("author", "license", "license_url"):
                    val = meta.get(extra_key)
                    if isinstance(val, str) and val.strip():
                        photo_item[extra_key] = val.strip()
                photos.append(photo_item)
            else:
                photos.append({"url": url, "source": "Google Maps", "source_url": source})
        first_photo = photos[0] if photos else None
        # Stable IDs also let offline catalog consumers refer to newly seeded rows.
        row.update(
            id=catalog_id(row["name"]),
            tags=json.dumps(row["tags"], ensure_ascii=False),
            hours_text="\n".join(row.pop("opening_hours")) or None,
            photos=json.dumps(photos, ensure_ascii=False),
            photo_url=first_photo["url"] if first_photo else None,
            photo_source_url=first_photo["source_url"] if first_photo else None,
            photo_is_generic=False,
            is_active=True,
        )
    return rows


PLACES = _load_catalog()


async def seed_taxonomy(session: AsyncSession) -> None:
    """Upsert place types, cuisines and dishes from taxonomy.json (idempotent, no commit).

    Codes removed from the file stay in the database so old references keep working.
    """
    from sqlalchemy import select

    from app.db.models import Base, Cuisine, Dish, PlaceDish, PlaceType

    # Startup runs create_all first; this covers databases upgraded by ensure_schema() alone.
    tables = [model.__table__ for model in (PlaceType, Cuisine, Dish, PlaceDish)]
    await session.run_sync(
        lambda sync: Base.metadata.create_all(sync.connection(), tables=tables, checkfirst=True)
    )
    taxonomy = load_taxonomy()
    specs = (
        (PlaceType, "place_types", ("parent_code", "name_vi", "name_en", "legacy_category")),
        (Cuisine, "cuisines", ("parent_code", "name_vi", "name_en")),
        (Dish, "dishes", ("cuisine_code", "name_vi", "name_en", "meal_roles")),
    )
    inserted = updated = 0
    for model, section, fields in specs:
        existing = {row.code: row for row in (await session.scalars(select(model))).all()}
        # Parents first so the self-referencing parent_code is satisfied on insert.
        entries = sorted(
            enumerate(taxonomy[section]), key=lambda item: item[1].get("parent_code") is not None
        )
        for order, entry in entries:
            values = {field: entry.get(field) for field in fields}
            if "meal_roles" in values:
                values["meal_roles"] = json.dumps(values["meal_roles"], ensure_ascii=False)
            values["sort_order"] = order
            current = existing.get(entry["code"])
            if current is None:
                session.add(model(code=entry["code"], **values))
                inserted += 1
                continue
            changed = False
            for field, value in values.items():
                if getattr(current, field) != value:
                    setattr(current, field, value)
                    changed = True
            updated += int(changed)
        await session.flush()
    logger.info("Taxonomy synchronized: %d inserted, %d updated", inserted, updated)


async def _sync_place_dishes(session: AsyncSession, wanted: dict[str, list[str]]) -> None:
    """Make place_dishes match the catalog for places whose row lists `dishes`."""
    from sqlalchemy import delete, select

    from app.db.models import PlaceDish

    if not wanted:
        return
    current: dict[str, set[str]] = {}
    rows = await session.execute(
        select(PlaceDish.place_id, PlaceDish.dish_code).where(PlaceDish.place_id.in_(wanted))
    )
    for place_id, dish_code in rows:
        current.setdefault(place_id, set()).add(dish_code)
    for place_id, dishes in wanted.items():
        have, want = current.get(place_id, set()), set(dishes)
        if stale := have - want:
            await session.execute(
                delete(PlaceDish).where(
                    PlaceDish.place_id == place_id, PlaceDish.dish_code.in_(stale)
                )
            )
        session.add_all(PlaceDish(place_id=place_id, dish_code=code) for code in want - have)


# Bump when seed_places() starts writing something new from the same catalog files,
# so every database re-syncs once even though places_catalog.json did not change.
SEED_VERSION = 2
CATALOG_HASH_KEY = "places_catalog_sha256"


def catalog_fingerprint() -> str:
    """SHA-256 of what seed_places() would write: catalog rows, taxonomy and SEED_VERSION."""
    payload = json.dumps(
        [SEED_VERSION, PLACES, load_taxonomy()], ensure_ascii=False, sort_keys=True, default=str
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


async def _catalog_already_seeded(session: AsyncSession, fingerprint: str) -> bool:
    """True when the database holds this exact catalog (saves the full sync on cold start)."""
    from sqlalchemy import func, select

    from app.db.models import AppMeta, Place

    try:
        stored = await session.scalar(select(AppMeta.value).where(AppMeta.key == CATALOG_HASH_KEY))
        if stored != fingerprint:
            return False
        active = await session.scalar(
            select(func.count()).select_from(Place).where(Place.is_active.is_(True))
        )
        return bool(active)
    except Exception:  # app_meta missing on a database not migrated yet: just seed
        await session.rollback()
        return False


async def _remember_catalog(session: AsyncSession, fingerprint: str) -> None:
    from app.db.models import AppMeta
    from app.utils.time import utc_now

    meta = await session.get(AppMeta, CATALOG_HASH_KEY)
    if meta is None:
        session.add(AppMeta(key=CATALOG_HASH_KEY, value=fingerprint, updated_at=utc_now()))
    else:
        meta.value = fingerprint
        meta.updated_at = utc_now()


async def seed_places(session: AsyncSession | None = None, *, force: bool = False) -> None:
    """Refresh retained places in place and retire absent rows without breaking trip references.

    Skipped when app_meta already records this catalog's fingerprint (T-221: cold start).
    Pass `force=True` to re-sync anyway, e.g. after editing the places table by hand.
    """
    from sqlalchemy import select, text

    from app.db.models import Place
    from app.services.catalog_cache import clear_catalog_cache

    if session is None:
        from app.db.session import AsyncSessionLocal

        async with AsyncSessionLocal() as owned_session:
            await seed_places(owned_session, force=force)
        return

    fingerprint = catalog_fingerprint()
    caller_transaction = session.in_transaction()
    if not force and await _catalog_already_seeded(session, fingerprint):
        logger.info("Catalog unchanged (sha256 %s…), skipping the place sync.", fingerprint[:12])
        return
    if not caller_transaction and session.in_transaction():
        # End the read we opened so SQLite's BEGIN IMMEDIATE below still serializes workers.
        await session.rollback()

    # Serialize simultaneous worker startups before taking the catalog snapshot.
    dialect = session.get_bind().dialect.name
    if dialect == "postgresql":
        await session.execute(text("LOCK TABLE places IN SHARE ROW EXCLUSIVE MODE"))
    elif dialect == "sqlite" and not session.in_transaction():
        await session.execute(text("BEGIN IMMEDIATE"))

    await seed_taxonomy(session)

    existing = (
        await session.scalars(select(Place).order_by(Place.is_active.desc(), Place.id))
    ).all()
    by_name: dict[str, Place] = {}
    for place in existing:
        by_name.setdefault(place.name, place)

    retained_ids = set()
    place_dishes: dict[str, list[str]] = {}
    inserted = updated = retired = 0
    for catalog_row in PLACES:
        row = {key: value for key, value in catalog_row.items() if key != "dishes"}
        name = row["name"]
        current = by_name.get(name) or by_name.get(_PREVIOUS_NAMES.get(name, ""))
        if current is None:
            session.add(Place(**row))
            inserted += 1
            if catalog_row.get("dishes") is not None:
                place_dishes[row["id"]] = catalog_row["dishes"]
            continue

        retained_ids.add(current.id)
        if catalog_row.get("dishes") is not None:
            place_dishes[current.id] = catalog_row["dishes"]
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

    await session.flush()
    await _sync_place_dishes(session, place_dishes)
    await _remember_catalog(session, fingerprint)
    await session.commit()
    clear_catalog_cache()
    logger.info(
        "Catalog synchronized: %d inserted, %d updated, %d retired", inserted, updated, retired
    )


if __name__ == "__main__":
    asyncio.run(seed_places())

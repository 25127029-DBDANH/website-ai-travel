"""Cross-dialect migration for guest ownership and user foreign-key integrity on existing trips."""

from __future__ import annotations

import logging
from uuid import uuid4

from sqlalchemy import MetaData, inspect
from sqlalchemy.ext.asyncio import AsyncEngine
from sqlalchemy.schema import CreateIndex, CreateTable

from app.db.migrations import COLUMN_MIGRATIONS, _strip_foreign_keys, run_guarded_ddl
from app.db.models import Trip, User

logger = logging.getLogger(__name__)

_TRIP_COLUMNS = {name: ddl for table, name, ddl in COLUMN_MIGRATIONS if table == "trips"}


async def _add_missing_trip_columns(connection, columns) -> None:
    for name, ddl in _TRIP_COLUMNS.items():
        if name not in columns:
            await connection.exec_driver_sql(f"ALTER TABLE trips ADD COLUMN {name} {ddl}")


async def upgrade_trip_ownership_schema(engine: AsyncEngine) -> None:
    """Make an existing trips table support guest ownership and user FK without losing rows."""
    dialect_name = engine.dialect.name
    if dialect_name == "sqlite":
        await _upgrade_sqlite(engine)
    elif dialect_name == "postgresql":
        async with engine.begin() as connection:
            await _upgrade_postgresql(connection)
    else:
        raise RuntimeError(f"Guest trip ownership migration does not support {dialect_name}.")


async def _upgrade_sqlite(engine: AsyncEngine) -> None:
    def inspect_schema(sync_connection):
        inspector = inspect(sync_connection)
        table_names = set(inspector.get_table_names())
        if "trips" not in table_names:
            return None
        columns = {column["name"]: column for column in inspector.get_columns("trips")}
        checks = inspector.get_check_constraints("trips")
        fks = inspector.get_foreign_keys("trips")
        return table_names, columns, checks, fks

    async with engine.connect() as connection:
        schema = await connection.run_sync(inspect_schema)
        if schema is None:
            await connection.commit()
            return
        table_names, existing_columns, checks, fks = schema

        has_owner_check = any(check.get("name") == "ck_trips_owner_required" for check in checks)
        needs_ownership_rebuild = (
            "session_id" not in existing_columns
            or existing_columns["user_id"]["nullable"] is False
            or not has_owner_check
        )
        has_user_fk = any(
            fk.get("referred_table") == "users"
            and fk.get("constrained_columns") == ["user_id"]
            and (fk.get("options") or {}).get("ondelete", "").upper() == "CASCADE"
            for fk in fks
        )
        has_users_table = "users" in table_names
        can_add_user_fk = False
        if not has_user_fk and has_users_table:
            orphan_count = int(
                (
                    await connection.exec_driver_sql(
                        "SELECT COUNT(*) FROM trips "
                        "WHERE user_id IS NOT NULL "
                        "AND NOT EXISTS (SELECT 1 FROM users WHERE users.id = trips.user_id)"
                    )
                ).scalar()
                or 0
            )
            if orphan_count > 0:
                logger.warning(
                    "Skipping fk_trips_user_id migration: found %d orphan trip(s) "
                    "whose user_id is missing from users.",
                    orphan_count,
                )
            else:
                can_add_user_fk = True

        needs_fk_rebuild = (not has_user_fk) and can_add_user_fk
        needs_rebuild = needs_ownership_rebuild or needs_fk_rebuild
        await connection.commit()

        if not needs_rebuild:
            async with connection.begin():
                await _add_missing_trip_columns(connection, existing_columns)
                await _ensure_sqlite_indexes(connection)
            return

        optional_new_columns = {"session_id", *_TRIP_COLUMNS}
        for column in Trip.__table__.columns:
            if column.name not in existing_columns and column.name not in optional_new_columns:
                raise RuntimeError(
                    f"Cannot migrate trips: existing database is missing {column.name!r}."
                )

        include_fk = has_user_fk or can_add_user_fk
        prev_fk = (await connection.exec_driver_sql("PRAGMA foreign_keys")).scalar()
        await connection.exec_driver_sql("PRAGMA foreign_keys=OFF")
        await connection.commit()
        try:
            async with connection.begin():
                temp_name = f"trips_migrating_{uuid4().hex}"
                metadata = MetaData()
                if include_fk:
                    User.__table__.to_metadata(metadata)
                temp_table = Trip.__table__.to_metadata(metadata, name=temp_name)
                temp_table.indexes.clear()
                if not include_fk:
                    _strip_foreign_keys(temp_table)

                ddl = str(CreateTable(temp_table).compile(dialect=connection.dialect))
                await connection.exec_driver_sql(ddl)

                quote = connection.dialect.identifier_preparer.quote
                target_columns = [column.name for column in Trip.__table__.columns]
                target_sql = ", ".join(quote(name) for name in target_columns)
                source_sql = ", ".join(
                    quote(name) if name in existing_columns else "NULL" for name in target_columns
                )
                await connection.exec_driver_sql(
                    f"INSERT INTO {quote(temp_name)} ({target_sql}) "
                    f"SELECT {source_sql} FROM {quote('trips')}"
                )
                await connection.exec_driver_sql("DROP TABLE trips")
                await connection.exec_driver_sql(
                    f"ALTER TABLE {quote(temp_name)} RENAME TO {quote('trips')}"
                )
                await _ensure_sqlite_indexes(connection)
                if include_fk:
                    fk_violations = (
                        await connection.exec_driver_sql("PRAGMA foreign_key_check(trips)")
                    ).fetchall()
                    if fk_violations:
                        raise RuntimeError(
                            "SQLite foreign_key_check failed on trips "
                            f"({len(fk_violations)} violation(s))."
                        )
        finally:
            if prev_fk:
                await connection.exec_driver_sql("PRAGMA foreign_keys=ON")
                await connection.commit()


async def _ensure_sqlite_indexes(connection) -> None:
    for index in sorted(Trip.__table__.indexes, key=lambda idx: idx.name or ""):
        statement = CreateIndex(index, if_not_exists=True).compile(dialect=connection.dialect)
        await connection.exec_driver_sql(str(statement))


async def _upgrade_postgresql(connection) -> None:
    def inspect_pg(sync_connection):
        inspector = inspect(sync_connection)
        table_names = set(inspector.get_table_names())
        if "trips" not in table_names:
            return None
        columns = {column["name"]: column for column in inspector.get_columns("trips")}
        checks = inspector.get_check_constraints("trips")
        fks = inspector.get_foreign_keys("trips")
        return table_names, columns, checks, fks

    inspected = await connection.run_sync(inspect_pg)
    if inspected is None:
        return
    table_names, columns, checks, fks = inspected

    if "session_id" not in columns:
        await connection.exec_driver_sql("ALTER TABLE trips ADD COLUMN session_id VARCHAR(36) NULL")
    await _add_missing_trip_columns(connection, columns)
    if columns["user_id"]["nullable"] is False:
        await connection.exec_driver_sql("ALTER TABLE trips ALTER COLUMN user_id DROP NOT NULL")

    if not any(check.get("name") == "ck_trips_owner_required" for check in checks):
        await connection.exec_driver_sql(
            "ALTER TABLE trips ADD CONSTRAINT ck_trips_owner_required "
            "CHECK (user_id IS NOT NULL OR session_id IS NOT NULL)"
        )

    has_user_fk = any(
        fk.get("referred_table") == "users" and fk.get("constrained_columns") == ["user_id"]
        for fk in fks
    )
    if not has_user_fk and "users" in table_names:
        orphan_count = int(
            (
                await connection.exec_driver_sql(
                    "SELECT COUNT(*) FROM trips "
                    "WHERE user_id IS NOT NULL "
                    "AND NOT EXISTS (SELECT 1 FROM users WHERE users.id = trips.user_id)"
                )
            ).scalar()
            or 0
        )
        if orphan_count > 0:
            logger.warning(
                "Skipping fk_trips_user_id migration: found %d orphan trip(s) "
                "whose user_id is missing from users.",
                orphan_count,
            )
        else:
            await run_guarded_ddl(
                connection,
                "ALTER TABLE trips ADD CONSTRAINT fk_trips_user_id "
                "FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE",
                "fk_trips_user_id migration",
            )

    for index in sorted(Trip.__table__.indexes, key=lambda idx: idx.name or ""):
        statement = CreateIndex(index, if_not_exists=True).compile(dialect=connection.dialect)
        await connection.exec_driver_sql(str(statement))

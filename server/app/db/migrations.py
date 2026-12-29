"""Lightweight idempotent additive and integrity schema migrations for SQLite and PostgreSQL.

`Base.metadata.create_all()` only creates missing tables and does not add new columns or
constraints to tables that already exist with data. `ensure_schema()` inspects existing
tables and runs `ALTER TABLE ... ADD COLUMN` for any missing column declared in
`COLUMN_MIGRATIONS`, `CREATE [UNIQUE] INDEX IF NOT EXISTS` for indexes in
`INDEX_MIGRATIONS`, and guarded expression indexes (such as `uq_users_email_lower`).
`upgrade_payments_schema()` upgrades `payments.user_id` to nullable + `ON DELETE SET NULL`.

How to add a new column later:
  Append a single `(table_name, column_name, ddl_type)` tuple to `COLUMN_MIGRATIONS`.
How to add a new table later:
  Declare the model in `models.py` and append its table name to `TABLE_MIGRATIONS`.
"""

from __future__ import annotations

import logging
from uuid import uuid4

from sqlalchemy import ForeignKeyConstraint, MetaData, inspect, text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
from sqlalchemy.schema import CreateIndex, CreateTable

logger = logging.getLogger(__name__)

# New tables created on databases that only run ensure_schema() (CREATE TABLE IF NOT EXISTS).
TABLE_MIGRATIONS: tuple[str, ...] = (
    "place_exposures",
    "app_meta",
    "admin_audit_log",
    "feedback",
    "notification_sends",
)

# Declarative list of additive columns: (table, column, sql_ddl_type)
COLUMN_MIGRATIONS: tuple[tuple[str, str, str], ...] = (
    ("users", "ban_reason", "VARCHAR(300)"),
    ("users", "banned_at", "TIMESTAMP"),
    ("notifications", "send_id", "VARCHAR(32) REFERENCES notification_sends(id)"),
    ("feedback", "other_detail", "VARCHAR(300)"),
    ("users", "email", "VARCHAR(254)"),
    ("users", "pending_email", "VARCHAR(254)"),
    ("users", "google_sub", "VARCHAR(64)"),
    ("users", "email_verified", "BOOLEAN NOT NULL DEFAULT FALSE"),
    ("users", "password_changed_at", "TIMESTAMP"),
    ("users", "recovery_code_hash", "TEXT"),
    ("places", "photo_is_generic", "BOOLEAN NOT NULL DEFAULT TRUE"),
    ("places", "source_url", "TEXT"),
    ("places", "photo_source_url", "TEXT"),
    ("places", "verified_at", "VARCHAR(10)"),
    ("places", "photos", "TEXT"),
    ("places", "price_tier", "VARCHAR(16)"),
    ("places", "price_text", "TEXT"),
    ("places", "name_en", "VARCHAR(200)"),
    ("places", "hours_text", "TEXT"),
    ("places", "type_code", "VARCHAR(40)"),
    ("places", "cuisine_code", "VARCHAR(40)"),
    ("places", "brand", "VARCHAR(120)"),
    ("places", "duration_min", "INTEGER"),
    ("places", "group_key", "VARCHAR(200)"),
    ("places", "meal_roles", "TEXT"),
    ("places", "best_times", "TEXT"),
    ("trips", "travel_date", "VARCHAR(10)"),
    ("trips", "ai_source", "TEXT"),
    ("trips", "start_lat", "FLOAT"),
    ("trips", "start_lng", "FLOAT"),
    ("trips", "swap_options_json", "TEXT"),
    ("trips", "companion_json", "TEXT"),
)

# Declarative list of indexes: (index_name, table, column_or_columns, is_unique)
INDEX_MIGRATIONS: tuple[tuple[str, str, str, bool], ...] = (
    ("ix_notifications_send_id", "notifications", "send_id", False),
    ("ix_users_email", "users", "email", False),
    ("ix_users_google_sub", "users", "google_sub", True),
    ("ix_trips_travel_date", "trips", "travel_date", False),
    ("ix_places_group_key", "places", "group_key", False),
    ("ix_places_type_code", "places", "type_code", False),
    # /places/search filters is_active and orders by average_rating (T-221).
    ("ix_places_active_rating", "places", "is_active, average_rating", False),
    ("ix_notifications_recipient_created", "notifications", "recipient_key, created_at", False),
    ("ix_notifications_audience_created", "notifications", "audience, created_at", False),
    ("ix_subscriptions_user_status_expires", "subscriptions", "user_id, status, expires_at", False),
    ("ix_payments_user_created", "payments", "user_id, created_at", False),
    ("uq_usage_counters_owner_metric_period", "usage_counters", "owner_key, metric, period", True),
)


def _inspect_existing_columns(sync_conn: Connection) -> dict[str, set[str]]:
    inspector = inspect(sync_conn)
    tables_needed = (
        {table for table, _, _ in COLUMN_MIGRATIONS}
        | {table for _, table, _, _ in INDEX_MIGRATIONS}
        | {"users"}
    )
    existing: dict[str, set[str]] = {}
    for table in tables_needed:
        if inspector.has_table(table):
            existing[table] = {col["name"] for col in inspector.get_columns(table)}
    return existing


async def _has_index(conn: AsyncConnection, table: str, index_name: str) -> bool:
    dialect_name = conn.dialect.name
    if dialect_name == "sqlite":
        found = (
            await conn.execute(
                text(
                    "SELECT 1 FROM sqlite_master "
                    "WHERE type = 'index' AND tbl_name = :tbl AND name = :idx"
                ),
                {"tbl": table, "idx": index_name},
            )
        ).scalar()
        return bool(found)
    if dialect_name == "postgresql":
        found = (
            await conn.execute(
                text(
                    "SELECT 1 FROM pg_indexes "
                    "WHERE schemaname = current_schema() "
                    "AND tablename = :tbl AND indexname = :idx"
                ),
                {"tbl": table, "idx": index_name},
            )
        ).scalar()
        return bool(found)
    return False


async def run_guarded_ddl(conn: AsyncConnection, sql: str | list[str], label: str) -> bool:
    """Run integrity DDL (one statement or a list) without letting a failure abort startup.

    On PostgreSQL the statement runs in a SAVEPOINT: if it fails (another instance added the
    constraint first, or a bad row slipped in after the pre-check) only the savepoint rolls back
    and a warning is logged. The driver message is not logged because it can quote row values
    such as an email address. SQLite runs single-process here, so the pre-check is enough.
    """
    statements = [sql] if isinstance(sql, str) else sql
    if conn.dialect.name != "postgresql":
        for statement in statements:
            await conn.exec_driver_sql(statement)
        return True
    try:
        async with conn.begin_nested():
            for statement in statements:
                await conn.exec_driver_sql(statement)
    except DBAPIError as exc:
        reason = type(exc.orig).__name__ if exc.orig is not None else type(exc).__name__
        logger.warning("Skipping %s: DDL failed (%s); data left unchanged.", label, reason)
        return False
    return True


async def _ensure_unique_user_indexes(
    conn: AsyncConnection, existing_columns: dict[str, set[str]]
) -> None:
    # Literal SQL per column: no string building inside text() (Semgrep avoid-sqlalchemy-text).
    duplicate_counts = {
        "email": "SELECT COUNT(*) FROM (SELECT lower(email) FROM users WHERE email IS NOT NULL "
        "GROUP BY lower(email) HAVING COUNT(*) > 1) AS duplicates",
        "username": "SELECT COUNT(*) FROM (SELECT lower(username) FROM users "
        "WHERE username IS NOT NULL GROUP BY lower(username) HAVING COUNT(*) > 1) AS duplicates",
    }
    for column, count_sql in duplicate_counts.items():
        index = f"uq_users_{column}_lower"
        if column not in existing_columns.get("users", set()) or await _has_index(
            conn, "users", index
        ):
            continue
        duplicates = await conn.scalar(text(count_sql))
        if duplicates:
            logger.warning(
                "Skipping unique index %s: found %d duplicate lower(%s) group(s) in users.",
                index,
                duplicates,
                column,
            )
            continue
        await run_guarded_ddl(
            conn,
            f"CREATE UNIQUE INDEX IF NOT EXISTS {index} ON users (lower({column}))",
            f"unique index {index}",
        )


async def ensure_schema(conn: AsyncConnection) -> None:
    """Add any missing declared tables, columns and indexes on SQLite and PostgreSQL."""
    from app.db.models import Base

    tables = [Base.metadata.tables[name] for name in TABLE_MIGRATIONS]
    await conn.run_sync(lambda sync: Base.metadata.create_all(sync, tables=tables, checkfirst=True))
    existing_columns = await conn.run_sync(_inspect_existing_columns)

    for table, column, ddl_type in COLUMN_MIGRATIONS:
        table_cols = existing_columns.get(table)
        if table_cols is None or column in table_cols:
            continue
        await conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl_type}"))
        table_cols.add(column)
        logger.info("Applied schema migration: added %s.%s (%s)", table, column, ddl_type)

    for index_name, table, column_expr, is_unique in INDEX_MIGRATIONS:
        table_cols = existing_columns.get(table)
        cols = [col.strip() for col in column_expr.split(",")]
        if table_cols is None or not all(col in table_cols for col in cols):
            continue
        unique_kw = "UNIQUE " if is_unique else ""
        await conn.execute(
            text(f"CREATE {unique_kw}INDEX IF NOT EXISTS {index_name} ON {table} ({column_expr})")
        )

    await _ensure_unique_user_indexes(conn, existing_columns)


def _strip_foreign_keys(table_obj) -> None:
    fk_constraints = [c for c in table_obj.constraints if isinstance(c, ForeignKeyConstraint)]
    for fk_constraint in fk_constraints:
        table_obj.constraints.discard(fk_constraint)
    for col in table_obj.columns:
        col.foreign_keys.clear()


async def upgrade_payments_schema(engine: AsyncEngine) -> None:
    """Upgrade legacy `payments.user_id` to nullable + `ON DELETE SET NULL` without data loss."""
    dialect_name = engine.dialect.name
    if dialect_name == "sqlite":
        await _upgrade_payments_sqlite(engine)
    elif dialect_name == "postgresql":
        async with engine.begin() as conn:
            await _upgrade_payments_postgresql(conn)


async def _upgrade_payments_sqlite(engine: AsyncEngine) -> None:
    from app.db.models import Payment, User

    def inspect_payments(sync_conn: Connection):
        inspector = inspect(sync_conn)
        table_names = set(inspector.get_table_names())
        if "payments" not in table_names:
            return None
        columns = {col["name"]: col for col in inspector.get_columns("payments")}
        fks = inspector.get_foreign_keys("payments")
        return table_names, columns, fks

    async with engine.connect() as conn:
        inspected = await conn.run_sync(inspect_payments)
        if inspected is None:
            await conn.commit()
            return
        table_names, existing_columns, fks = inspected
        user_col = existing_columns.get("user_id")
        if user_col is None:
            await conn.commit()
            return

        is_nullable = bool(user_col["nullable"])
        has_set_null_fk = any(
            fk.get("referred_table") == "users"
            and fk.get("constrained_columns") == ["user_id"]
            and (fk.get("options") or {}).get("ondelete", "").upper() == "SET NULL"
            for fk in fks
        )
        has_users_table = "users" in table_names

        if is_nullable and (has_set_null_fk or not has_users_table):
            await conn.commit()
            return

        can_add_fk = False
        if has_users_table:
            orphan_count = int(
                (
                    await conn.exec_driver_sql(
                        "SELECT COUNT(*) FROM payments "
                        "WHERE user_id IS NOT NULL "
                        "AND NOT EXISTS (SELECT 1 FROM users WHERE users.id = payments.user_id)"
                    )
                ).scalar()
                or 0
            )
            if orphan_count > 0:
                logger.warning(
                    "Skipping fk_payments_user_id migration: found %d orphan payment(s) "
                    "whose user_id is missing from users.",
                    orphan_count,
                )
            else:
                can_add_fk = True

        if is_nullable and not can_add_fk:
            await conn.commit()
            return

        for column in Payment.__table__.columns:
            if column.name not in existing_columns:
                await conn.commit()
                raise RuntimeError(
                    f"Cannot migrate payments: existing database is missing {column.name!r}."
                )

        await conn.commit()
        prev_fk = (await conn.exec_driver_sql("PRAGMA foreign_keys")).scalar()
        await conn.exec_driver_sql("PRAGMA foreign_keys=OFF")
        await conn.commit()
        try:
            async with conn.begin():
                temp_name = f"payments_migrating_{uuid4().hex}"
                metadata = MetaData()
                if can_add_fk:
                    User.__table__.to_metadata(metadata)
                temp_table = Payment.__table__.to_metadata(metadata, name=temp_name)
                temp_table.indexes.clear()
                if not can_add_fk:
                    _strip_foreign_keys(temp_table)

                ddl = str(CreateTable(temp_table).compile(dialect=conn.dialect))
                await conn.exec_driver_sql(ddl)

                quote = conn.dialect.identifier_preparer.quote
                target_columns = [column.name for column in Payment.__table__.columns]
                cols_sql = ", ".join(quote(name) for name in target_columns)
                await conn.exec_driver_sql(
                    f"INSERT INTO {quote(temp_name)} ({cols_sql}) "
                    f"SELECT {cols_sql} FROM {quote('payments')}"
                )
                await conn.exec_driver_sql("DROP TABLE payments")
                await conn.exec_driver_sql(
                    f"ALTER TABLE {quote(temp_name)} RENAME TO {quote('payments')}"
                )
                for index in sorted(Payment.__table__.indexes, key=lambda idx: idx.name or ""):
                    stmt = CreateIndex(index, if_not_exists=True).compile(dialect=conn.dialect)
                    await conn.exec_driver_sql(str(stmt))
                if can_add_fk:
                    fk_violations = (
                        await conn.exec_driver_sql("PRAGMA foreign_key_check(payments)")
                    ).fetchall()
                    if fk_violations:
                        raise RuntimeError(
                            "SQLite foreign_key_check failed on payments "
                            f"({len(fk_violations)} violation(s))."
                        )
        finally:
            if prev_fk:
                await conn.exec_driver_sql("PRAGMA foreign_keys=ON")
                await conn.commit()


async def _upgrade_payments_postgresql(conn: AsyncConnection) -> None:
    def inspect_payments(sync_conn: Connection):
        inspector = inspect(sync_conn)
        table_names = set(inspector.get_table_names())
        if "payments" not in table_names:
            return None
        columns = {col["name"]: col for col in inspector.get_columns("payments")}
        fks = inspector.get_foreign_keys("payments")
        return table_names, columns, fks

    inspected = await conn.run_sync(inspect_payments)
    if inspected is None:
        return
    table_names, columns, fks = inspected
    user_col = columns.get("user_id")
    if user_col is None:
        return

    if user_col["nullable"] is False:
        await conn.exec_driver_sql("ALTER TABLE payments ALTER COLUMN user_id DROP NOT NULL")

    user_fks = [
        fk
        for fk in fks
        if fk.get("referred_table") == "users" and fk.get("constrained_columns") == ["user_id"]
    ]
    has_set_null_fk = (
        len(user_fks) == 1
        and (user_fks[0].get("options") or {}).get("ondelete", "").upper() == "SET NULL"
    )
    if has_set_null_fk or "users" not in table_names:
        return

    orphan_count = int(
        (
            await conn.exec_driver_sql(
                "SELECT COUNT(*) FROM payments "
                "WHERE user_id IS NOT NULL "
                "AND NOT EXISTS (SELECT 1 FROM users WHERE users.id = payments.user_id)"
            )
        ).scalar()
        or 0
    )
    if orphan_count > 0:
        logger.warning(
            "Skipping fk_payments_user_id migration: found %d orphan payment(s) "
            "whose user_id is missing from users.",
            orphan_count,
        )
        return

    # Drop + re-add inside one SAVEPOINT so a failure keeps the old FK instead of leaving none.
    quote = conn.dialect.identifier_preparer.quote
    statements = [
        f"ALTER TABLE payments DROP CONSTRAINT {quote(fk['name'])}"
        for fk in user_fks
        if fk.get("name")
    ]
    statements.append(
        "ALTER TABLE payments ADD CONSTRAINT fk_payments_user_id "
        "FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL"
    )
    await run_guarded_ddl(conn, statements, "fk_payments_user_id migration")

"""Lightweight idempotent additive schema migrations for SQLite and PostgreSQL.

`Base.metadata.create_all()` only creates missing tables and does not add new columns
to tables that already exist with data. `ensure_schema()` inspects existing tables and
runs `ALTER TABLE ... ADD COLUMN` for any missing nullable column declared in
`COLUMN_MIGRATIONS`, followed by `CREATE [UNIQUE] INDEX IF NOT EXISTS` for indexes in
`INDEX_MIGRATIONS`.

How to add a new column later:
  Append a single `(table_name, column_name, ddl_type)` tuple to `COLUMN_MIGRATIONS`.
How to add a new table later:
  Declare the model in `models.py` and append its table name to `TABLE_MIGRATIONS`.
"""

from __future__ import annotations

import logging

from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import AsyncConnection

logger = logging.getLogger(__name__)

# New tables created on databases that only run ensure_schema() (CREATE TABLE IF NOT EXISTS).
TABLE_MIGRATIONS: tuple[str, ...] = ("place_exposures", "app_meta")

# Declarative list of additive columns: (table, column, sql_ddl_type)
COLUMN_MIGRATIONS: tuple[tuple[str, str, str], ...] = (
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
    tables_needed = {table for table, _, _ in COLUMN_MIGRATIONS} | {
        table for _, table, _, _ in INDEX_MIGRATIONS
    }
    existing: dict[str, set[str]] = {}
    for table in tables_needed:
        if inspector.has_table(table):
            existing[table] = {col["name"] for col in inspector.get_columns(table)}
    return existing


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

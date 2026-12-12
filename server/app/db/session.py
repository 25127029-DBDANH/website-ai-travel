"""
session.py — SQLAlchemy async session & connection pool configuration.
Authors : Ngô Tấn Đạt (Places), Đỗ Nguyễn An Khang (Auth & Trips)

Supports both SQLite (local development with aiosqlite) and PostgreSQL
(production/Neon/Supabase with Psycopg 3's async SQLAlchemy dialect).
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from urllib.parse import parse_qsl, urlsplit

from sqlalchemy import Engine, event
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.core.config import settings
from app.db.migrations import ensure_schema, upgrade_payments_schema
from app.db.models import Base

_SSL_MODES = frozenset({"disable", "allow", "prefer", "require", "verify-ca", "verify-full"})
_CHANNEL_BINDING_MODES = frozenset({"disable", "prefer", "require"})


def normalize_database_url(url: str) -> tuple[str, dict[str, object]]:
    """Normalize DB URLs to async drivers and validate PostgreSQL TLS options."""
    normalized = url.strip()
    if normalized.startswith("postgres://"):
        normalized = normalized.replace("postgres://", "postgresql+psycopg://", 1)
    elif normalized.startswith("postgresql://"):
        normalized = normalized.replace("postgresql://", "postgresql+psycopg://", 1)
    elif normalized.startswith("postgresql+asyncpg://"):
        normalized = normalized.replace("postgresql+asyncpg://", "postgresql+psycopg://", 1)
    elif normalized.startswith("sqlite://") and not normalized.startswith("sqlite+aiosqlite://"):
        normalized = normalized.replace("sqlite://", "sqlite+aiosqlite://", 1)

    if normalized.startswith("sqlite"):
        return normalized, {"check_same_thread": False}

    if normalized.startswith("postgresql+psycopg://"):
        parts = urlsplit(normalized)
        for key, value in parse_qsl(parts.query, keep_blank_values=True):
            lower_key = key.lower()
            if lower_key == "sslmode":
                ssl_mode = value.lower()
                if ssl_mode not in _SSL_MODES:
                    raise ValueError(f"Unsupported PostgreSQL sslmode: {value}")
            elif lower_key == "channel_binding":
                if value.lower() not in _CHANNEL_BINDING_MODES:
                    raise ValueError(f"Unsupported PostgreSQL channel_binding: {value}")
        # Keep libpq options in the URL so Psycopg applies sslmode and
        # channel_binding instead of silently dropping them from the connection.
        return normalized, {}

    return normalized, {}


# ---------------------------------------------------------------------------
# Database URL & Dialect Detection (from settings / .env)
# ---------------------------------------------------------------------------
DATABASE_URL, CONNECT_ARGS = normalize_database_url(settings.DATABASE_URL)


def _set_sqlite_foreign_keys(dbapi_connection: object, _connection_record: object) -> None:
    cursor = dbapi_connection.cursor()  # type: ignore[attr-defined]
    try:
        cursor.execute("PRAGMA foreign_keys=ON")
    finally:
        cursor.close()


def enable_sqlite_foreign_keys(target_engine: Engine | AsyncEngine) -> None:
    """Attach a connect listener enabling PRAGMA foreign_keys=ON when dialect is SQLite."""
    sync_engine = (
        target_engine.sync_engine if isinstance(target_engine, AsyncEngine) else target_engine
    )
    if sync_engine.dialect.name != "sqlite":
        return
    if not event.contains(sync_engine, "connect", _set_sqlite_foreign_keys):
        event.listen(sync_engine, "connect", _set_sqlite_foreign_keys)


# ---------------------------------------------------------------------------
# Engine Configuration
# ---------------------------------------------------------------------------
IS_SQLITE = DATABASE_URL.startswith("sqlite")

if IS_SQLITE:
    engine = create_async_engine(
        DATABASE_URL,
        connect_args=CONNECT_ARGS,
        echo=False,
    )
    enable_sqlite_foreign_keys(engine)
else:
    engine = create_async_engine(
        DATABASE_URL,
        connect_args=CONNECT_ARGS,
        pool_pre_ping=True,
        pool_size=5,
        max_overflow=5,
        pool_timeout=30,
        pool_recycle=1800,
        echo=False,
    )


# ---------------------------------------------------------------------------
# Session factory
# ---------------------------------------------------------------------------
AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autocommit=False,
    autoflush=False,
)


# ---------------------------------------------------------------------------
# Table initialization helper
# ---------------------------------------------------------------------------
async def create_tables() -> None:
    """
    Create all tables defined in ORM models and apply additive/integrity migrations.
    Safe to call on startup; does not drop existing rows.
    """
    enable_sqlite_foreign_keys(engine)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await ensure_schema(conn)
    await upgrade_payments_schema(engine)


# ---------------------------------------------------------------------------
# FastAPI dependency: yields a DB session, ensures cleanup on error
# ---------------------------------------------------------------------------
async def get_db_readonly() -> AsyncGenerator[AsyncSession, None]:
    """Session for read-only GET endpoints (T-221): no COMMIT round-trip.

    Closing the session rolls back the implicit read transaction, so a GET pays only
    for its own SELECTs. Never write through this dependency.
    """
    async with AsyncSessionLocal() as session:
        yield session


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """FastAPI dependency that provides an async SQLAlchemy session."""
    async with AsyncSessionLocal() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()

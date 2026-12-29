"""Database schema sync, FK integrity, and safe legacy migration tests (Issue #91 / T-226)."""

from __future__ import annotations

import importlib.util
import logging
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, inspect, select, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.trip_migrations import _upgrade_postgresql, upgrade_trip_ownership_schema
from app.db import session as session_module
from app.db.migrations import upgrade_payments_schema
from app.db.models import Base, Payment, Subscription, Trip, User
from app.db.session import create_tables, enable_sqlite_foreign_keys
from app.services.billing_service import apply_paid_payment
from app.utils.time import utc_now

SERVER_DIR = Path(__file__).resolve().parents[2]
DUMP_SCRIPT_PATH = SERVER_DIR / "scripts" / "dump_schema.py"
SCHEMA_SQL_PATH = SERVER_DIR / "app" / "db" / "schema.sql"
EXPECTED_HEADER = (
    "-- File sinh tự động từ app/db/models.py bằng scripts/dump_schema.py. Không sửa tay."
)


def _load_dump_schema_module() -> Any:
    assert DUMP_SCRIPT_PATH.is_file(), f"Missing script: {DUMP_SCRIPT_PATH}"
    spec = importlib.util.spec_from_file_location("dump_schema_script", DUMP_SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_schema_sql_matches_orm_metadata() -> None:
    module = _load_dump_schema_module()
    rendered = module.render_schema_sql()
    first_line = rendered.splitlines()[0]
    assert first_line == EXPECTED_HEADER

    expected_tables = set(Base.metadata.tables.keys())
    assert len(expected_tables) == 19
    assert {"feedback", "notification_sends"} <= expected_tables
    for table_name in expected_tables:
        assert f"CREATE TABLE {table_name} (" in rendered

    on_disk = SCHEMA_SQL_PATH.read_text(encoding="utf-8")
    assert on_disk == rendered, (
        "app/db/schema.sql is out of sync with app/db/models.py. "
        "Run: cd server && .venv/bin/python scripts/dump_schema.py"
    )


async def test_users_email_unique_case_insensitive_allows_multiple_nulls(
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    _, session_factory = test_database

    async with session_factory() as session:
        session.add_all(
            [
                User(
                    username=f"null_a_{uuid4().hex[:8]}",
                    email=None,
                    hashed_password="!unusable",
                ),
                User(
                    username=f"null_b_{uuid4().hex[:8]}",
                    email=None,
                    hashed_password="!unusable",
                ),
                User(
                    username=f"mail_a_{uuid4().hex[:8]}",
                    email="Traveler@Example.com",
                    hashed_password="!unusable",
                ),
            ]
        )
        await session.commit()

    async with session_factory() as session:
        session.add(
            User(
                username=f"mail_b_{uuid4().hex[:8]}",
                email="traveler@example.com",
                hashed_password="!unusable",
            )
        )
        with pytest.raises(IntegrityError):
            await session.commit()


async def test_trip_with_nonexistent_user_id_rejected_by_sqlite_fk(
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    engine, session_factory = test_database

    async with engine.connect() as conn:
        fk_enabled = (await conn.exec_driver_sql("PRAGMA foreign_keys")).scalar()
        assert fk_enabled == 1

    async with session_factory() as session:
        guest_trip = Trip(
            user_id=None,
            session_id=str(uuid4()),
            title="Valid guest trip",
        )
        session.add(guest_trip)
        await session.commit()

    async with session_factory() as session:
        orphan_trip = Trip(
            user_id="missing_user_0000000000000000",
            session_id=None,
            title="Orphan trip must fail",
        )
        session.add(orphan_trip)
        with pytest.raises(IntegrityError):
            await session.commit()


@pytest.mark.integration
async def test_delete_account_preserves_payments_and_cascades_trips_and_subscriptions(
    client: AsyncClient,
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
    trip_payload: dict[str, Any],
) -> None:
    _, session_factory = test_database
    password = "SaigonTrip!2026"
    username = f"del_{uuid4().hex[:10]}"

    reg = await client.post(
        "/api/v1/auth/register",
        json={"username": username, "password": password},
    )
    assert reg.status_code == 201, reg.text
    user_id = reg.json()["user"]["id"]
    headers = {"Authorization": f"Bearer {reg.json()['token']}"}

    trip_resp = await client.post("/api/v1/trips/", json=trip_payload, headers=headers)
    assert trip_resp.status_code == 201, trip_resp.text
    trip_id = trip_resp.json()["id"]

    checkout_resp = await client.post(
        "/api/v1/billing/checkout",
        json={"plan_code": "plus", "billing": "monthly"},
        headers={**headers, "Idempotency-Key": f"idem-{uuid4().hex}"},
    )
    assert checkout_resp.status_code == 201, checkout_resp.text
    payment_id = checkout_resp.json()["payment_id"]

    complete_resp = await client.post(
        f"/api/v1/billing/mock/{payment_id}/complete",
        json={"result": "success"},
        headers=headers,
    )
    assert complete_resp.status_code == 200, complete_resp.text

    delete_resp = await client.request(
        "DELETE",
        "/api/v1/auth/me",
        json={"password": password},
        headers=headers,
    )
    assert delete_resp.status_code == 200, delete_resp.text

    async with session_factory() as session:
        assert await session.get(User, user_id) is None
        assert await session.get(Trip, trip_id) is None
        sub_count = await session.scalar(
            select(func.count()).select_from(Subscription).where(Subscription.user_id == user_id)
        )
        assert sub_count == 0

        preserved_payment = await session.get(Payment, payment_id)
        assert preserved_payment is not None
        assert preserved_payment.user_id is None
        assert preserved_payment.status == "paid"
        assert preserved_payment.amount_vnd > 0


async def test_db_level_user_delete_cascades_trips_subscriptions_and_nullifies_pending_payment(
    test_database: tuple[Any, async_sessionmaker[AsyncSession]],
) -> None:
    """Verify DB-level CASCADE / SET NULL and billing webhook handling when user_id is None."""
    _, session_factory = test_database

    async with session_factory() as session:
        user = User(username=f"raw_{uuid4().hex[:10]}", hashed_password="!unusable")
        session.add(user)
        await session.flush()
        user_id = user.id

        trip = Trip(user_id=user.id, title="Direct cascade trip")
        now = utc_now()
        sub = Subscription(
            user_id=user.id,
            plan_code="plus",
            status="active",
            started_at=now,
            expires_at=now,
        )
        pending_payment = Payment(
            user_id=user.id,
            plan_code="plus",
            billing="monthly",
            amount_vnd=99_000,
            provider="mock",
            status="pending",
            idempotency_key=f"raw-idem-{uuid4().hex}",
            created_at=now,
        )
        session.add_all([trip, sub, pending_payment])
        await session.commit()
        trip_id = trip.id
        sub_id = sub.id
        payment_id = pending_payment.id

    # Raw SQL DELETE exercises the DB foreign-key actions directly
    async with session_factory() as session:
        await session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": user_id})
        await session.commit()

    async with session_factory() as session:
        assert await session.get(Trip, trip_id) is None
        assert await session.get(Subscription, sub_id) is None
        payment = await session.get(Payment, payment_id)
        assert payment is not None
        assert payment.user_id is None
        assert payment.status == "pending"

        # Late payment confirmation after user deleted account must not crash on NULL user_id
        paid_payment, created_sub = await apply_paid_payment(
            session, payment_id, provider_ref="late_webhook_ref"
        )
        assert paid_payment.status == "paid"
        assert paid_payment.user_id is None
        assert created_sub is None

        # Idempotent replay also succeeds when user_id is None
        replayed_payment, replayed_sub = await apply_paid_payment(
            session, payment_id, provider_ref="late_webhook_ref"
        )
        assert replayed_payment.status == "paid"
        assert replayed_sub is None


_LEGACY_USERS_DDL = """
CREATE TABLE users (
    id VARCHAR(32) NOT NULL PRIMARY KEY,
    username VARCHAR(60) NOT NULL UNIQUE,
    email VARCHAR(254),
    hashed_password TEXT NOT NULL,
    full_name VARCHAR(120),
    avatar_url TEXT,
    is_active BOOLEAN NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL
)
"""

_LEGACY_TRIPS_NO_FK_DDL = """
CREATE TABLE trips (
    id VARCHAR(32) NOT NULL PRIMARY KEY,
    user_id VARCHAR(32),
    session_id VARCHAR(36),
    title VARCHAR(200) NOT NULL,
    days INTEGER NOT NULL DEFAULT 1,
    budget INTEGER NOT NULL DEFAULT 5000000,
    total_estimated INTEGER NOT NULL DEFAULT 0,
    place_count INTEGER NOT NULL DEFAULT 0,
    places_per_day INTEGER NOT NULL DEFAULT 4,
    companion VARCHAR(20) NOT NULL DEFAULT 'group',
    member_count INTEGER NOT NULL DEFAULT 4,
    transport_mode VARCHAR(20) NOT NULL DEFAULT 'grab_bike',
    start_time VARCHAR(10) NOT NULL DEFAULT '08:00',
    end_time VARCHAR(10) NOT NULL DEFAULT '21:30',
    start_location VARCHAR(200) NOT NULL DEFAULT 'Quận 1, TP. Hồ Chí Minh',
    preferences TEXT NOT NULL DEFAULT '[]',
    special_notes TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'completed',
    share_token VARCHAR(64) UNIQUE,
    cover_photo TEXT,
    cover_place_name VARCHAR(200),
    itinerary_json TEXT NOT NULL DEFAULT '[]',
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    CONSTRAINT ck_trips_owner_required CHECK (user_id IS NOT NULL OR session_id IS NOT NULL)
)
"""

_LEGACY_PAYMENTS_CASCADE_NOT_NULL_DDL = """
CREATE TABLE payments (
    id VARCHAR(32) NOT NULL PRIMARY KEY,
    user_id VARCHAR(32) NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    plan_code VARCHAR(20) NOT NULL,
    billing VARCHAR(20) NOT NULL,
    amount_vnd INTEGER NOT NULL,
    provider VARCHAR(32) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    provider_ref VARCHAR(128),
    idempotency_key VARCHAR(128) NOT NULL UNIQUE,
    created_at DATETIME NOT NULL,
    paid_at DATETIME,
    CONSTRAINT ck_payments_billing CHECK (billing IN ('trip_pass', 'monthly', 'yearly')),
    CONSTRAINT ck_payments_status CHECK (status IN ('pending', 'paid', 'failed')),
    CONSTRAINT ck_payments_amount_non_negative CHECK (amount_vnd >= 0)
)
"""


@pytest.mark.integration
async def test_legacy_sqlite_migration_idempotent_preserves_data_and_adds_constraints(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db_file = tmp_path / "legacy_clean.db"
    seed_engine = create_async_engine(f"sqlite+aiosqlite:///{db_file}")
    try:
        async with seed_engine.begin() as conn:
            await conn.exec_driver_sql(_LEGACY_USERS_DDL)
            await conn.exec_driver_sql(_LEGACY_TRIPS_NO_FK_DDL)
            await conn.exec_driver_sql(_LEGACY_PAYMENTS_CASCADE_NOT_NULL_DDL)
            await conn.exec_driver_sql(
                "INSERT INTO users "
                "(id, username, email, hashed_password, is_active, created_at, updated_at) "
                "VALUES "
                "('u1', 'alice', 'Alice@Example.com', '!hash', 1, "
                "'2026-01-01 00:00:00', '2026-01-01 00:00:00'), "
                "('u2', 'bob_no_mail', NULL, '!hash', 1, "
                "'2026-01-01 00:00:00', '2026-01-01 00:00:00')"
            )
            await conn.exec_driver_sql(
                "INSERT INTO trips (id, user_id, session_id, title, created_at, updated_at) "
                "VALUES "
                "('trip-user', 'u1', NULL, 'Alice Trip', "
                "'2026-01-01 00:00:00', '2026-01-01 00:00:00'), "
                "('trip-guest', NULL, 'guest-sess-01', 'Guest Trip', "
                "'2026-01-01 00:00:00', '2026-01-01 00:00:00')"
            )
            await conn.exec_driver_sql(
                "INSERT INTO payments "
                "(id, user_id, plan_code, billing, amount_vnd, provider, status, "
                "idempotency_key, created_at, paid_at) "
                "VALUES ('pay-1', 'u1', 'plus', 'monthly', 99000, 'mock', 'paid', "
                "'idem-legacy-1', '2026-01-01 00:00:00', '2026-01-01 00:01:00')"
            )
    finally:
        await seed_engine.dispose()

    engine = create_async_engine(f"sqlite+aiosqlite:///{db_file}")
    enable_sqlite_foreign_keys(engine)
    monkeypatch.setattr(session_module, "engine", engine)
    try:
        # Run full startup migration sequence twice (idempotency)
        for _ in range(2):
            await create_tables()
            await upgrade_trip_ownership_schema(engine)

        async with engine.connect() as conn:
            assert (await conn.exec_driver_sql("PRAGMA foreign_keys")).scalar() == 1

            has_email_idx = (
                await conn.exec_driver_sql(
                    "SELECT 1 FROM sqlite_master "
                    "WHERE type = 'index' AND name = 'uq_users_email_lower'"
                )
            ).scalar()
            assert has_email_idx == 1

            trip_fks = await conn.run_sync(lambda s: inspect(s).get_foreign_keys("trips"))
            assert any(
                fk.get("referred_table") == "users"
                and fk.get("constrained_columns") == ["user_id"]
                and (fk.get("options") or {}).get("ondelete", "").upper() == "CASCADE"
                for fk in trip_fks
            )

            pay_cols = {
                c["name"]: c
                for c in await conn.run_sync(lambda s: inspect(s).get_columns("payments"))
            }
            assert pay_cols["user_id"]["nullable"] is True
            pay_fks = await conn.run_sync(lambda s: inspect(s).get_foreign_keys("payments"))
            assert any(
                fk.get("referred_table") == "users"
                and fk.get("constrained_columns") == ["user_id"]
                and (fk.get("options") or {}).get("ondelete", "").upper() == "SET NULL"
                for fk in pay_fks
            )

            user_count = (await conn.exec_driver_sql("SELECT COUNT(*) FROM users")).scalar()
            trip_count = (await conn.exec_driver_sql("SELECT COUNT(*) FROM trips")).scalar()
            pay_count = (await conn.exec_driver_sql("SELECT COUNT(*) FROM payments")).scalar()
            assert (user_count, trip_count, pay_count) == (2, 2, 1)

        # Case-insensitive email uniqueness is active on migrated DB
        async with engine.begin() as conn:
            with pytest.raises(IntegrityError):
                await conn.exec_driver_sql(
                    "INSERT INTO users (id, username, email, hashed_password, "
                    "email_verified, is_active, created_at, updated_at) "
                    "VALUES ('u3', 'alice_dup', 'alice@example.com', '!hash', "
                    "0, 1, '2026-01-01 00:00:00', '2026-01-01 00:00:00')"
                )

        # Deleting u1 cascades trip-user, preserves trip-guest, and sets pay-1.user_id = NULL
        async with engine.begin() as conn:
            await conn.exec_driver_sql("DELETE FROM users WHERE id = 'u1'")

        async with engine.connect() as conn:
            remaining_trips = (
                (await conn.exec_driver_sql("SELECT id FROM trips ORDER BY id")).scalars().all()
            )
            assert remaining_trips == ["trip-guest"]
            pay_row = (
                await conn.exec_driver_sql(
                    "SELECT id, user_id, status FROM payments WHERE id = 'pay-1'"
                )
            ).one()
            assert tuple(pay_row) == ("pay-1", None, "paid")
    finally:
        await engine.dispose()


@pytest.mark.integration
async def test_legacy_sqlite_migration_with_dirty_data_warns_skips_constraints_and_keeps_rows(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    db_file = tmp_path / "legacy_dirty.db"
    seed_engine = create_async_engine(f"sqlite+aiosqlite:///{db_file}")
    try:
        async with seed_engine.begin() as conn:
            await conn.exec_driver_sql(_LEGACY_USERS_DDL)
            await conn.exec_driver_sql(_LEGACY_TRIPS_NO_FK_DDL)
            await conn.exec_driver_sql(
                "INSERT INTO users "
                "(id, username, email, hashed_password, is_active, created_at, updated_at) "
                "VALUES "
                "('u1', 'dup_one', 'SecretUser@Example.com', '!hash', 1, "
                "'2026-01-01 00:00:00', '2026-01-01 00:00:00'), "
                "('u2', 'DUP_ONE', 'secretuser@example.com', '!hash', 1, "
                "'2026-01-01 00:00:00', '2026-01-01 00:00:00')"
            )
            await conn.exec_driver_sql(
                "INSERT INTO trips (id, user_id, session_id, title, created_at, updated_at) "
                "VALUES "
                "('trip-ok', 'u1', NULL, 'Valid Trip', "
                "'2026-01-01 00:00:00', '2026-01-01 00:00:00'), "
                "('trip-orphan', 'ghost_user_id', NULL, 'Orphan Trip', "
                "'2026-01-01 00:00:00', '2026-01-01 00:00:00')"
            )
    finally:
        await seed_engine.dispose()

    engine = create_async_engine(f"sqlite+aiosqlite:///{db_file}")
    enable_sqlite_foreign_keys(engine)
    monkeypatch.setattr(session_module, "engine", engine)
    caplog.set_level(logging.WARNING)
    try:
        await create_tables()
        await upgrade_trip_ownership_schema(engine)

        warning_messages = [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING]
        assert any("uq_users_email_lower" in msg and "1" in msg for msg in warning_messages), (
            warning_messages
        )
        assert any("orphan" in msg.lower() and "1" in msg for msg in warning_messages), (
            warning_messages
        )
        assert any("uq_users_username_lower: found 1 duplicate" in msg for msg in warning_messages)
        assert "dup_one" not in caplog.text.lower()
        # Never leak email addresses in logs
        for msg in warning_messages:
            assert "secretuser@example.com" not in msg.lower()

        async with engine.connect() as conn:
            has_email_idx = (
                await conn.exec_driver_sql(
                    "SELECT 1 FROM sqlite_master "
                    "WHERE type = 'index' AND name = 'uq_users_email_lower'"
                )
            ).scalar()
            assert has_email_idx is None
            assert (
                await conn.exec_driver_sql(
                    "SELECT 1 FROM sqlite_master WHERE name = 'uq_users_username_lower'"
                )
            ).scalar() is None

            trip_fks = await conn.run_sync(lambda s: inspect(s).get_foreign_keys("trips"))
            assert trip_fks == []

            # Every single row is untouched
            user_ids = (
                (await conn.exec_driver_sql("SELECT id FROM users ORDER BY id")).scalars().all()
            )
            trip_ids = (
                (await conn.exec_driver_sql("SELECT id FROM trips ORDER BY id")).scalars().all()
            )
            assert user_ids == ["u1", "u2"]
            assert trip_ids == ["trip-ok", "trip-orphan"]
    finally:
        await engine.dispose()


async def test_postgresql_migration_branches_handle_fks_and_orphans(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Verify PostgreSQL migration DDL generation for clean and dirty legacy schemas."""
    pg_dialect = postgresql.dialect()

    # 1. Trip Postgres branch with orphan trips -> warns and skips ADD CONSTRAINT fk_trips_user_id
    executed_orphan_sql: list[str] = []
    orphan_conn = MagicMock()
    orphan_conn.dialect = pg_dialect

    async def run_sync_orphan(fn: Any) -> Any:
        fake_inspector = MagicMock()
        fake_inspector.get_table_names.return_value = ["users", "trips"]
        fake_inspector.get_columns.return_value = [
            {"name": "id", "nullable": False},
            {"name": "user_id", "nullable": True},
            {"name": "session_id", "nullable": True},
            {"name": "travel_date", "nullable": True},
            {"name": "ai_source", "nullable": True},
            {"name": "start_lat", "nullable": True},
            {"name": "start_lng", "nullable": True},
            {"name": "swap_options_json", "nullable": True},
            {"name": "companion_json", "nullable": True},
        ]
        fake_inspector.get_check_constraints.return_value = [{"name": "ck_trips_owner_required"}]
        fake_inspector.get_foreign_keys.return_value = []
        with pytest.MonkeyPatch.context() as mp:
            mp.setattr("app.core.trip_migrations.inspect", lambda _: fake_inspector)
            return fn(MagicMock())

    async def exec_sql_orphan(sql: str, *args: Any, **kwargs: Any) -> Any:
        executed_orphan_sql.append(sql)
        res = MagicMock()
        res.scalar.return_value = 3  # 3 orphan trips
        return res

    orphan_conn.run_sync = AsyncMock(side_effect=run_sync_orphan)
    orphan_conn.exec_driver_sql = AsyncMock(side_effect=exec_sql_orphan)

    caplog.set_level(logging.WARNING)
    await _upgrade_postgresql(orphan_conn)
    assert not any("ADD CONSTRAINT fk_trips_user_id" in s for s in executed_orphan_sql)
    assert any("3" in r.getMessage() and "orphan" in r.getMessage().lower() for r in caplog.records)

    # 2. Trip Postgres branch with 0 orphans -> adds fk_trips_user_id ON DELETE CASCADE
    executed_clean_sql: list[str] = []
    clean_conn = MagicMock()
    clean_conn.dialect = pg_dialect
    clean_conn.run_sync = AsyncMock(side_effect=run_sync_orphan)

    async def exec_sql_clean(sql: str, *args: Any, **kwargs: Any) -> Any:
        executed_clean_sql.append(sql)
        res = MagicMock()
        res.scalar.return_value = 0
        return res

    clean_conn.exec_driver_sql = AsyncMock(side_effect=exec_sql_clean)
    await _upgrade_postgresql(clean_conn)
    assert any(
        "ALTER TABLE trips ADD CONSTRAINT fk_trips_user_id "
        "FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE" in s
        for s in executed_clean_sql
    ), executed_clean_sql

    # 3. Payments Postgres branch -> drops legacy CASCADE FK, drops NOT NULL, adds SET NULL
    executed_pay_sql: list[str] = []
    pay_conn = MagicMock()
    pay_conn.dialect = pg_dialect

    async def run_sync_pay(fn: Any) -> Any:
        fake_inspector = MagicMock()
        fake_inspector.get_table_names.return_value = ["users", "payments"]
        fake_inspector.get_columns.return_value = [
            {"name": "id", "nullable": False},
            {"name": "user_id", "nullable": False},
        ]
        fake_inspector.get_foreign_keys.return_value = [
            {
                "name": "payments_user_id_fkey",
                "constrained_columns": ["user_id"],
                "referred_table": "users",
                "referred_columns": ["id"],
                "options": {"ondelete": "CASCADE"},
            }
        ]
        with pytest.MonkeyPatch.context() as mp:
            mp.setattr("app.db.migrations.inspect", lambda _: fake_inspector)
            return fn(MagicMock())

    async def exec_sql_pay(sql: str, *args: Any, **kwargs: Any) -> Any:
        executed_pay_sql.append(sql)
        res = MagicMock()
        res.scalar.return_value = 0
        return res

    pay_conn.run_sync = AsyncMock(side_effect=run_sync_pay)
    pay_conn.exec_driver_sql = AsyncMock(side_effect=exec_sql_pay)

    fake_engine = MagicMock()
    fake_engine.dialect = pg_dialect
    begin_ctx = AsyncMock()
    begin_ctx.__aenter__.return_value = pay_conn
    begin_ctx.__aexit__.return_value = False
    fake_engine.begin.return_value = begin_ctx

    await upgrade_payments_schema(fake_engine)
    assert any("DROP CONSTRAINT" in s and "payments_user_id_fkey" in s for s in executed_pay_sql), (
        executed_pay_sql
    )
    assert any(
        "ALTER TABLE payments ALTER COLUMN user_id DROP NOT NULL" in s for s in executed_pay_sql
    )
    assert any(
        "ADD CONSTRAINT fk_payments_user_id "
        "FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL" in s
        for s in executed_pay_sql
    ), executed_pay_sql


async def test_postgresql_guarded_ddl_logs_and_continues_when_constraint_ddl_fails(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A failing ADD CONSTRAINT (race with another instance) must not abort PostgreSQL startup."""
    from sqlalchemy.exc import IntegrityError

    from app.db.migrations import run_guarded_ddl

    conn = MagicMock()
    conn.dialect = postgresql.dialect()
    executed: list[str] = []

    async def exec_sql(sql: str, *args: Any, **kwargs: Any) -> Any:
        executed.append(sql)
        if "ADD CONSTRAINT" in sql:
            raise IntegrityError(sql, None, Exception("Key (lower(email))=(a@b.c) exists"))
        return MagicMock()

    conn.exec_driver_sql = AsyncMock(side_effect=exec_sql)
    caplog.set_level(logging.WARNING)

    ok = await run_guarded_ddl(
        conn,
        ["ALTER TABLE payments DROP CONSTRAINT old_fk", "ALTER TABLE payments ADD CONSTRAINT x"],
        "fk_payments_user_id migration",
    )

    assert ok is False
    assert executed == [
        "ALTER TABLE payments DROP CONSTRAINT old_fk",
        "ALTER TABLE payments ADD CONSTRAINT x",
    ]
    conn.begin_nested.assert_called_once()
    messages = [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING]
    assert any("fk_payments_user_id" in m for m in messages)
    # Driver detail may quote row values (emails); it must never reach the log.
    assert not any("a@b.c" in m for m in messages)


async def test_username_index_on_new_database(test_database):
    engine, _ = test_database
    async with engine.connect() as conn:
        ddl = await conn.scalar(
            text("SELECT sql FROM sqlite_master WHERE name = 'uq_users_username_lower'")
        )
        assert "UNIQUE INDEX" in ddl and "lower(username)" in ddl


async def test_global_integrity_error_is_redacted(test_database, caplog):
    from httpx import ASGITransport

    from main import create_app

    app = create_app()
    _, factory = test_database
    email = "private@example.test"

    @app.get("/conflict")
    async def conflict():
        async with factory() as db:
            db.add_all(
                [User(username=name, email=email, hashed_password="!") for name in ("one", "two")]
            )
            await db.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http:
        response = await http.get("/conflict")
    assert response.status_code == 409
    assert response.json() == {"detail": "RESOURCE_CONFLICT"}
    assert "IntegrityError" in caplog.messages
    assert email not in caplog.text

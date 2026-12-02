"""Create a broadcast notification that every user and guest session can see.

Usage (from ``server/``)::

    python scripts/announce.py --title "Bảo trì" --body "Hệ thống bảo trì 22h tối nay." \
        [--link "/trips"] [--dedupe-key "maintenance-2026-12-01"] [--type system_broadcast]

The script never prints the database URL or any credential.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))


async def create_broadcast(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    title: str,
    body: str,
    link: str | None = None,
    dedupe_key: str | None = None,
    notification_type: str = "system_broadcast",
) -> str | None:
    """Persist one broadcast notification and return its id (None if deduplicated)."""
    from app.services.notification_service import create_notification

    async with session_factory() as session:
        notification = await create_notification(
            session,
            type=notification_type,
            title=title,
            body=body,
            audience="broadcast",
            link=link,
            dedupe_key=dedupe_key,
        )
        if notification is None:
            await session.rollback()
            return None
        notification_id = notification.id
        await session.commit()
        return notification_id


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Create a broadcast notification.")
    parser.add_argument("--title", required=True, help="Notification title (max 200 chars).")
    parser.add_argument("--body", required=True, help="Notification body text.")
    parser.add_argument("--link", default=None, help="Optional in-app link, e.g. /trips.")
    parser.add_argument("--dedupe-key", default=None, help="Optional idempotency key.")
    parser.add_argument("--type", default="system_broadcast", dest="notification_type")
    parser.add_argument(
        "--yes-production", action="store_true", help="Confirm publishing to production."
    )
    args = parser.parse_args(argv)
    if len(args.title) > 200:
        parser.error("--title must be at most 200 characters")
    if args.link is not None and len(args.link) > 500:
        parser.error("--link must be at most 500 characters")
    if args.link is not None and (
        not args.link.startswith("/")
        or args.link.startswith("//")
        or "\\" in args.link
        or any(ord(char) < 32 or ord(char) == 127 for char in args.link)
    ):
        parser.error("--link must be an internal path starting with a single slash")
    if args.dedupe_key is not None and len(args.dedupe_key) > 160:
        parser.error("--dedupe-key must be at most 160 characters")
    if len(args.notification_type) > 48:
        parser.error("--type must be at most 48 characters")
    return args


async def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)

    try:
        from app.core.config import settings
        from app.db.session import AsyncSessionLocal, create_tables, engine

        environment = settings.APP_ENV.strip().lower()
        url = engine.url
        if url.get_backend_name() == "sqlite":
            target = Path(url.database or ":memory:").name
        else:
            host = url.host or "(local)"
            if ":" in host:
                host = f"[{host}]"
            port = f":{url.port}" if url.port else ""
            target = f"{host}{port}/{url.database or ''}"
        print(f"Target environment: {environment} ({url.get_backend_name()} {target})", flush=True)
        if environment == "production" and not args.yes_production:
            print("Pass --yes-production to publish to production.", file=sys.stderr)
            return 2

        try:
            if environment != "production":
                await create_tables()
            notification_id = await create_broadcast(
                AsyncSessionLocal,
                title=args.title,
                body=args.body,
                link=args.link,
                dedupe_key=args.dedupe_key,
                notification_type=args.notification_type,
            )
        finally:
            await engine.dispose()
    except Exception:
        print("Could not publish the broadcast. Check database availability.", file=sys.stderr)
        return 1

    if notification_id is None:
        print("Broadcast already exists for this dedupe key; nothing created.")
    else:
        print(f"Broadcast notification created: {notification_id}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))

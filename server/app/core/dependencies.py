"""
dependencies.py — FastAPI dependency injection for auth & DB session.
Author  : Đỗ Nguyễn An Khang (Backend Lead & Auth Service)
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timezone
from uuid import UUID

from fastapi import Depends, Header, HTTPException, Request, status
from fastapi.security import APIKeyCookie, OAuth2PasswordBearer
from sqlalchemy import false, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.admin_access import is_admin
from app.core.security import decode_access_token
from app.core.session_cookie import session_cookie_name
from app.db.models import User
from app.db.session import get_db

cookie_scheme = APIKeyCookie(
    name="__Host-sg_session",
    scheme_name="cookieAuth",
    auto_error=False,
)
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login", auto_error=False)


async def get_request_token(
    request: Request,
    _cookie: str | None = Depends(cookie_scheme),
    bearer: str | None = Depends(oauth2_scheme),
) -> str | None:
    cookie_token = request.cookies.get(session_cookie_name())
    if cookie_token and cookie_token.strip():
        return cookie_token.strip()
    return bearer


@dataclass(frozen=True)
class TripOwner:
    """Authenticated account or unclaimed guest session that owns a trip."""

    user: User | None = None
    session_id: str | None = None


async def get_current_user(
    token: str | None = Depends(get_request_token),
    db: AsyncSession = Depends(get_db),
) -> User:
    """Return the authenticated User row or raise 401."""
    return await _authenticate(token, db, for_update=False)


async def get_current_user_for_update(
    token: str | None = Depends(get_request_token),
    db: AsyncSession = Depends(get_db),
) -> User:
    return await _authenticate(token, db, for_update=True)


async def lock_user(db: AsyncSession, *criteria) -> User | None:
    """Serialize credential changes before reading any mutable proof or token."""
    if db.get_bind().dialect.name == "sqlite":
        # SQLite ignores FOR UPDATE. Start a write transaction without changing a row.
        await db.execute(update(User).where(false()).values(updated_at=User.updated_at))
    return await db.scalar(
        select(User).where(*criteria).with_for_update().execution_options(populate_existing=True)
    )


class AccountBanned(HTTPException):
    def __init__(self, reason: str | None):
        super().__init__(403, "AUTH_ACCOUNT_BANNED")
        self.reason = reason


def require_active(user: User) -> User:
    if not user.is_active:
        raise AccountBanned(user.ban_reason)
    return user


async def _authenticate(token: str | None, db: AsyncSession, *, for_update: bool) -> User:
    if token is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="AUTH_REQUIRED",
            headers={"WWW-Authenticate": "Bearer"},
        )

    payload = decode_access_token(token)
    user_id: str | None = payload.get("sub")
    if user_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="AUTH_TOKEN_EXPIRED",
        )

    user = await lock_user(db, User.id == user_id) if for_update else await db.get(User, user_id)
    if user is not None:
        changed = user.password_changed_at
        if changed is None:
            return require_active(user)
        changed_second = int(changed.replace(tzinfo=timezone.utc).timestamp())
        # The credential stamp distinguishes sessions issued in the same UTC second.
        if int(payload["iat"]) >= changed_second and (
            "pwd_at" not in payload or payload["pwd_at"] == changed.isoformat()
        ):
            return require_active(user)
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="AUTH_TOKEN_EXPIRED",
    )


async def get_optional_user(
    token: str | None = Depends(get_request_token),
    db: AsyncSession = Depends(get_db),
) -> User | None:
    """Allow anonymous requests while enforcing bans on authenticated sessions."""
    if token is None:
        return None
    try:
        return await get_current_user(token=token, db=db)
    except AccountBanned:
        raise
    except HTTPException:
        return None


async def require_admin(
    token: str | None = Depends(get_request_token), db: AsyncSession = Depends(get_db)
) -> User:
    try:
        user = await get_current_user(token, db)
    except HTTPException:
        raise HTTPException(status_code=404, detail="NOT_FOUND") from None
    if not is_admin(user):
        raise HTTPException(status_code=404, detail="NOT_FOUND")
    return user


async def get_owner(
    token: str | None = Depends(get_request_token),
    session_id: UUID | None = Header(default=None, alias="x-session-id"),
    db: AsyncSession = Depends(get_db),
) -> TripOwner:
    """Use a valid session token when present, otherwise require a guest UUID."""
    if token is not None:
        return TripOwner(user=await get_current_user(token=token, db=db))
    if session_id is not None:
        return TripOwner(session_id=str(session_id))
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="AUTH_REQUIRED",
        headers={"WWW-Authenticate": "Bearer"},
    )

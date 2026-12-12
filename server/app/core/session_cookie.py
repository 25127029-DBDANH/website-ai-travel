"""Cookie transport for the same JWT accepted by Bearer authentication."""

from fastapi import Response

from app.core.config import settings


def session_cookie_name() -> str:
    if settings.APP_ENV.strip().lower() == "production":
        return "__Host-sg_session"
    return "sg_session"


def set_session_cookie(response: Response, token: str | None) -> None:
    name = session_cookie_name()
    has_token = bool(token and token.strip())
    response.set_cookie(
        key=name,
        value=token.strip() if has_token and token is not None else "",
        max_age=settings.JWT_EXPIRE_MINUTES * 60 if has_token else 0,
        path="/",
        secure=name.startswith("__Host-"),
        httponly=True,
        samesite="lax",
    )

"""Enforce the browser request contract before cookie-authenticated writes."""

from __future__ import annotations

import re
from collections.abc import Callable

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.session_cookie import session_cookie_name

OriginPolicyResolver = Callable[[], tuple[frozenset[str], re.Pattern[str] | None]]


class CookieCSRFMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        origins: list[str] | None = None,
        origin_regex: str | None = None,
        *,
        policy_resolver: OriginPolicyResolver | None = None,
    ):
        self.app = app
        self._policy_resolver = policy_resolver
        self.origins = frozenset(origins or ())
        self.origin_regex = re.compile(origin_regex) if origin_regex else None

    def _current_policy(self) -> tuple[frozenset[str], re.Pattern[str] | None]:
        if self._policy_resolver is not None:
            return self._policy_resolver()
        return self.origins, self.origin_regex

    def allowed(self, request: Request) -> bool:
        cookie_value = request.cookies.get(session_cookie_name())
        if not cookie_value or not cookie_value.strip():
            return True
        requested_with = [value.strip() for value in request.headers.getlist("x-requested-with")]
        if requested_with != ["saigonguide"]:
            return False
        raw_origins = request.headers.getlist("origin")
        if not raw_origins:
            return True
        if len(raw_origins) != 1:
            return False
        origin = raw_origins[0].strip()
        if not origin or origin == "null":
            return False
        allowed_origins, allowed_regex = self._current_policy()
        return origin in allowed_origins or bool(
            allowed_regex and allowed_regex.fullmatch(origin)
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["method"] in {"POST", "PUT", "PATCH", "DELETE"}:
            if not self.allowed(Request(scope)):
                response = JSONResponse({"detail": "CSRF_REJECTED"}, status_code=403)
                await response(scope, receive, send)
                return
        await self.app(scope, receive, send)

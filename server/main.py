"""
main.py — FastAPI application entry point for Sài Gòn Guide.
Authors : Đỗ Nguyễn An Khang (Auth & Trips), Ngô Tấn Đạt (Places),
          Lê Hữu Lam (Gemini AI), Đàng Minh Hạo (Calendar)
"""

from __future__ import annotations

import logging
import os
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import uvicorn
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import MutableHeaders

load_dotenv()

from app.api.v1.api import api_router  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.core.csrf import CookieCSRFMiddleware  # noqa: E402
from app.core.dependencies import AccountBanned  # noqa: E402
from app.core.plans import load_plans_config  # noqa: E402
from app.core.trip_migrations import upgrade_trip_ownership_schema  # noqa: E402
from app.db.models import Place  # noqa: E402
from app.db.session import create_tables, engine, get_db  # noqa: E402
from app.services.billing_service import PlanLimitReachedError  # noqa: E402
from app.services.gemini_service import GeminiService  # noqa: E402
from app.services.llm_provider import build_ai_provider  # noqa: E402

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Lifespan — initialize Gemini service, ORM tables, and 327 HCMC places seed
# ---------------------------------------------------------------------------
@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    settings.validate_runtime_config()
    load_plans_config(reload=True)
    ai_provider = build_ai_provider(settings)
    application.state.gemini_service = GeminiService(
        api_key=os.getenv("GEMINI_API_KEY"),
        model=os.getenv("GEMINI_MODEL", "gemini-3.5-flash"),
        ai_provider=ai_provider,
        max_concurrent_requests=settings.AI_MAX_CONCURRENT_REQUESTS,
        requests_per_minute=settings.AI_REQUESTS_PER_MINUTE,
        daily_token_budget=settings.AI_DAILY_TOKEN_BUDGET,
    )
    # One create_tables() is enough: it already runs create_all + ensure_schema (T-221).
    await create_tables()
    await upgrade_trip_ownership_schema(engine)
    try:
        from app.db.hcmc_data import seed_places

        await seed_places()
        logger.info("Synchronized the local HCMC place catalog.")
    except Exception:
        logger.exception("Database initialization or place seeding failed.")
    try:
        yield
    finally:
        application.state.gemini_service = None
        if ai_provider is not None:
            await ai_provider.aclose()
        await engine.dispose()


# ---------------------------------------------------------------------------
# CORS
# ---------------------------------------------------------------------------
def _parse_cors_origins(raw: str) -> list[str]:
    return [origin.strip() for origin in raw.split(",") if origin.strip()]


def _resolve_cors_origin_regex(raw_regex: str | None) -> str | None:
    """Validate optional CORS_ORIGIN_REGEX; return None when unset or invalid.

    Anchor the regex with ``^...$`` and scope it to this project and Vercel
    team slug, for example::

        ^https://website-ai-travel-[a-z0-9-]+-<team-slug>\\.vercel\\.app$

    Never use ``.*\\.vercel\\.app``, which would open CORS to every app on Vercel.
    """
    if not raw_regex:
        return None
    cleaned = raw_regex.strip()
    if not cleaned:
        return None
    pattern = f"^(?:{cleaned})$"
    try:
        re.compile(pattern)
    except re.error as exc:
        logger.warning(
            "Invalid CORS_ORIGIN_REGEX %r (%s); ignoring regex and using CORS_ORIGINS only.",
            pattern,
            exc,
        )
        return None
    return pattern


def _current_cors_inputs(
    *,
    cors_origins: str | None = None,
    cors_origin_regex: str | None = None,
) -> tuple[str, str]:
    raw_origins = (
        cors_origins
        if cors_origins is not None
        else (os.getenv("CORS_ORIGINS") or os.getenv("FRONTEND_ORIGINS") or settings.CORS_ORIGINS)
    )
    if cors_origin_regex is not None:
        raw_regex = cors_origin_regex
    elif "CORS_ORIGIN_REGEX" in os.environ:
        raw_regex = os.environ["CORS_ORIGIN_REGEX"]
    else:
        raw_regex = settings.CORS_ORIGIN_REGEX
    return raw_origins, raw_regex


def configure_cors(
    application: FastAPI,
    *,
    cors_origins: str | None = None,
    cors_origin_regex: str | None = None,
) -> None:
    """Attach CORSMiddleware using explicit origins and optional preview regex."""
    raw_origins, raw_regex = _current_cors_inputs(
        cors_origins=cors_origins,
        cors_origin_regex=cors_origin_regex,
    )
    origins = _parse_cors_origins(raw_origins)
    origin_regex = _resolve_cors_origin_regex(raw_regex)

    cached_inputs: tuple[str, str] | None = None
    cached_policy: tuple[frozenset[str], re.Pattern[str] | None] = (
        frozenset(origins),
        re.compile(origin_regex) if origin_regex else None,
    )

    def resolve_csrf_policy() -> tuple[frozenset[str], re.Pattern[str] | None]:
        nonlocal cached_inputs, cached_policy
        inputs = _current_cors_inputs(
            cors_origins=cors_origins,
            cors_origin_regex=cors_origin_regex,
        )
        if inputs != cached_inputs:
            parsed_origins = frozenset(_parse_cors_origins(inputs[0]))
            resolved_regex = _resolve_cors_origin_regex(inputs[1])
            cached_policy = (
                parsed_origins,
                re.compile(resolved_regex) if resolved_regex else None,
            )
            cached_inputs = inputs
        return cached_policy

    application.add_middleware(
        CookieCSRFMiddleware,
        origins=origins,
        origin_regex=origin_regex,
        policy_resolver=resolve_csrf_policy,
    )
    application.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_origin_regex=origin_regex,
        allow_credentials=True,
        allow_methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "Idempotency-Key",
            "X-Session-ID",
            "X-Requested-With",
        ],
        # Browsers may reuse a preflight for 24 h (Chrome caps it at 2 h) instead of
        # paying an extra OPTIONS round-trip before each request with custom headers.
        max_age=86400,
    )


class SecurityHeadersMiddleware:
    """Add response security headers without buffering the ASGI body stream."""

    def __init__(self, application):
        self.application = application

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.application(scope, receive, send)
            return

        async def send_with_security_headers(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers.setdefault("X-Content-Type-Options", "nosniff")
                headers.setdefault("X-Frame-Options", "DENY")
                if settings.APP_ENV.strip().lower() == "production":
                    headers.setdefault(
                        "Strict-Transport-Security",
                        "max-age=31536000; includeSubDomains",
                    )
            await send(message)

        await self.application(scope, receive, send_with_security_headers)


# ---------------------------------------------------------------------------
# Global exception handlers — return consistent JSON error responses
# ---------------------------------------------------------------------------
async def plan_limit_reached_handler(request: Request, exc: PlanLimitReachedError):
    return JSONResponse(
        status_code=402,
        content={
            "code": "PLAN_LIMIT_REACHED",
            "metric": exc.metric,
            "limit": exc.limit,
            "used": exc.used,
            "plan": exc.plan,
            "upgrade_to": exc.upgrade_to,
        },
    )


async def account_banned_handler(request: Request, exc: AccountBanned):
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail, "ban_reason": exc.reason},
        headers={"Cache-Control": "no-store"},
    )


async def integrity_error_handler(request: Request, exc: IntegrityError):
    logger.warning("%s", type(exc).__name__)
    return JSONResponse(status_code=409, content={"detail": "RESOURCE_CONFLICT"})


async def global_exception_handler(request: Request, exc: Exception):
    return JSONResponse(
        status_code=500,
        content={
            "detail": "INTERNAL_ERROR",
            "message": "An unexpected error occurred.",
        },
    )


# ---------------------------------------------------------------------------
# Root & Health endpoints
# ---------------------------------------------------------------------------
async def root():
    return {"status": "ok", "app": "Sài Gòn Guide API", "version": "2.0.0"}


def _get_commit() -> str | None:
    commit = os.getenv("RENDER_GIT_COMMIT", "").strip()
    return commit or None


async def health_check():
    return {
        "status": "healthy",
        "service": "Sài Gòn Guide API (FastAPI)",
        "database": "SQLite / PostgreSQL Ready (SQLAlchemy ORM)",
        "version": "2.0.0",
        "commit": _get_commit(),
    }


async def readiness_check(db: AsyncSession = Depends(get_db)):
    try:
        await db.execute(text("SELECT 1"))
        places_count = await db.scalar(
            select(func.count()).select_from(Place).where(Place.is_active.is_(True))
        )
    except Exception as exc:
        logger.warning("Readiness check failed: %s", type(exc).__name__)
        try:
            await db.rollback()
        except Exception:
            pass
        return JSONResponse(
            status_code=503,
            content={"status": "not_ready", "error": type(exc).__name__},
        )

    if not places_count or places_count <= 0:
        return JSONResponse(
            status_code=503,
            content={"status": "not_ready", "error": "empty_places_catalog"},
        )

    return {
        "status": "ready",
        "db": "ok",
        "places": int(places_count),
        "commit": _get_commit(),
    }


# ---------------------------------------------------------------------------
# FastAPI app factory
# ---------------------------------------------------------------------------
def create_app() -> FastAPI:
    is_production = settings.APP_ENV.strip().lower() == "production"
    application = FastAPI(
        title="🧭 Sài Gòn Guide — AI Travel Planner API",
        description="Backend API for the HCMC AI Travel Planner — CSC10014 Group 7",
        version="2.0.0",
        docs_url=None if is_production else "/docs",
        redoc_url=None if is_production else "/redoc",
        openapi_url=None if is_production else "/openapi.json",
        lifespan=lifespan,
    )

    # Added before CORS so CORS stays outside GZip; SecurityHeadersMiddleware wraps both.
    # Catalog JSON is ~400 KB per 100 places raw; responses under 1 KB are not worth the CPU.
    application.add_middleware(GZipMiddleware, minimum_size=1000)
    configure_cors(application)
    application.add_middleware(SecurityHeadersMiddleware)

    application.include_router(api_router)

    application.add_exception_handler(PlanLimitReachedError, plan_limit_reached_handler)
    application.add_exception_handler(AccountBanned, account_banned_handler)
    application.add_exception_handler(IntegrityError, integrity_error_handler)
    application.add_exception_handler(Exception, global_exception_handler)

    application.add_api_route("/", root, methods=["GET"])
    application.add_api_route("/health", health_check, methods=["GET"], tags=["Health"])
    application.add_api_route("/health/ready", readiness_check, methods=["GET"], tags=["Health"])
    return application


app = create_app()


if __name__ == "__main__":
    port = int(os.getenv("PORT", "8000"))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=True)

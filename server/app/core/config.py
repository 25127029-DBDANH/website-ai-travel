"""
config.py — Application settings loaded from .env
Author  : Đỗ Nguyễn An Khang (Backend Lead & Auth Service)
"""

from __future__ import annotations

import logging

from pydantic import PositiveInt, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger(__name__)

DEFAULT_JWT_SECRET = "change-me-to-a-random-string"
MIN_PRODUCTION_JWT_SECRET_BYTES = 32


def _valid_production_jwt_secret(secret: str) -> bool:
    return (
        bool(secret.strip())
        and secret != DEFAULT_JWT_SECRET
        and len(secret.encode("utf-8")) >= MIN_PRODUCTION_JWT_SECRET_BYTES
    )


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_ENV: str = "development"
    DATABASE_URL: str = "sqlite+aiosqlite:///./travel.db"
    JWT_SECRET: str = DEFAULT_JWT_SECRET
    ORIGIN_SECRET: str = ""
    ADMIN_EMAILS: str = ""
    JWT_ALGORITHM: str = "HS256"
    JWT_EXPIRE_MINUTES: int = 10080  # 7 days
    CORS_ORIGINS: str = (
        "http://localhost:5173,http://localhost:3000,http://127.0.0.1:5173,http://127.0.0.1:3000"
    )
    # Optional regex for dynamic preview origins (e.g. Vercel PR previews).
    # Must be anchored with ^...$ and scoped to this project and Vercel team slug, e.g.:
    #   ^https://website-ai-travel-[a-z0-9-]+-<team-slug>\.vercel\.app$
    # Never use broad patterns like .*\.vercel\.app (would open CORS to every Vercel app).
    CORS_ORIGIN_REGEX: str = ""

    GEMINI_API_KEY: str = ""
    # Primary OpenAI-compatible AI provider (NVIDIA API Catalog or OpenRouter).
    # Empty AI_PROVIDER means: openai_compatible when AI_API_KEY is set, else gemini.
    AI_PROVIDER: str = ""
    AI_BASE_URL: str = ""
    AI_API_KEY: str = ""
    AI_MODEL: str = ""
    AI_FALLBACK_MODELS: str = ""
    AI_ZDR: bool = True
    AI_REASONING: str = ""
    AI_DAILY_TOKEN_BUDGET: int = 3_000_000
    AI_MAX_CONCURRENT_REQUESTS: PositiveInt = 10
    AI_REQUESTS_PER_MINUTE: PositiveInt = 120
    AI_TIMEOUT_SECONDS: float = 25.0
    # Cost guard: a call charged more than this (USD) locks that model until midnight VN.
    AI_MAX_COST_PER_CALL: float = 0.0
    # max_tokens sent to the provider (reasoning tokens included); 0 disables the cap.
    AI_MAX_OUTPUT_TOKENS: int = 6000
    GOOGLE_CLIENT_ID: str = ""
    SMTP_HOST: str = "smtp.gmail.com"
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASSWORD: str = ""
    SMTP_FROM: str = ""
    PUBLIC_WEB_URL: str = "http://localhost:5173"
    BILLING_ENFORCE: bool = True
    PAYMENT_PROVIDER: str = "mock"

    ALLOW_MOCK_PAYMENTS: bool = False

    @property
    def mock_payments_allowed(self) -> bool:
        return self.APP_ENV.strip().lower() != "production" or (
            self.PAYMENT_PROVIDER == "mock" and self.ALLOW_MOCK_PAYMENTS
        )

    @field_validator(
        "SMTP_HOST",
        "SMTP_PORT",
        "PUBLIC_WEB_URL",
        "AI_ZDR",
        "AI_DAILY_TOKEN_BUDGET",
        "AI_TIMEOUT_SECONDS",
        "AI_MAX_COST_PER_CALL",
        "AI_MAX_OUTPUT_TOKENS",
        mode="before",
    )
    @classmethod
    def _use_email_defaults_for_blank_values(cls, value, info):
        if isinstance(value, str) and not value.strip():
            return cls.model_fields[info.field_name].default
        return value

    @field_validator("PAYMENT_PROVIDER", mode="before")
    @classmethod
    def _normalize_payment_provider(cls, value):
        if value is None:
            return "mock"
        if isinstance(value, str):
            normalized = value.strip().lower()
            return normalized or "mock"
        return str(value).strip().lower() or "mock"

    @property
    def email_recovery_enabled(self) -> bool:
        return bool(self.SMTP_USER and self.SMTP_PASSWORD)

    @model_validator(mode="after")
    def _validate_production_secrets(self) -> Settings:
        if not self.SMTP_FROM:
            self.SMTP_FROM = self.SMTP_USER
        if self.APP_ENV.strip().lower() == "production":
            if not _valid_production_jwt_secret(self.JWT_SECRET):
                raise ValueError(
                    "JWT_SECRET must contain at least 32 bytes and be non-default "
                    "when APP_ENV=production."
                )
            if self.email_recovery_enabled and self.PUBLIC_WEB_URL == "http://localhost:5173":
                logger.warning("Set PUBLIC_WEB_URL to the public frontend URL for recovery emails.")
        return self

    def validate_runtime_config(self) -> None:
        """Validate critical production settings and warn about non-persistent DBs."""
        if self.APP_ENV.strip().lower() != "production":
            return
        if not _valid_production_jwt_secret(self.JWT_SECRET):
            raise ValueError(
                "JWT_SECRET must contain at least 32 bytes and be non-default "
                "when APP_ENV=production."
            )
        if self.PAYMENT_PROVIDER == "mock":
            if self.mock_payments_allowed:
                logger.warning(
                    "mock payments enabled in production — users can upgrade without paying"
                )
            else:
                logger.info("Mock checkout is disabled in production.")
        if self.DATABASE_URL.strip().lower().startswith("sqlite"):
            logger.warning(
                "APP_ENV=production is configured with a SQLite DATABASE_URL; "
                "use PostgreSQL (e.g. Neon) for persistent production storage."
            )


settings = Settings()

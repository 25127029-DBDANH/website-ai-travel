"""
config.py — Application settings loaded from .env
Author  : Đỗ Nguyễn An Khang (Backend Lead & Auth Service)
"""

from __future__ import annotations

import logging

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger(__name__)

DEFAULT_JWT_SECRET = "change-me-to-a-random-string"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_ENV: str = "development"
    DATABASE_URL: str = "sqlite+aiosqlite:///./travel.db"
    JWT_SECRET: str = DEFAULT_JWT_SECRET
    JWT_ALGORITHM: str = "HS256"
    JWT_EXPIRE_MINUTES: int = 10080  # 7 days
    CORS_ORIGINS: str = (
        "http://localhost:5173,http://localhost:3000,"
        "http://127.0.0.1:5173,http://127.0.0.1:3000"
    )
    # Optional regex for dynamic preview origins (e.g. Vercel PR previews).
    # Must be anchored with ^...$ and scoped to this project and Vercel team slug, e.g.:
    #   ^https://website-ai-travel-[a-z0-9-]+-<team-slug>\.vercel\.app$
    # Never use broad patterns like .*\.vercel\.app (would open CORS to every Vercel app).
    CORS_ORIGIN_REGEX: str = ""

    GEMINI_API_KEY: str = ""
    GOOGLE_CLIENT_ID: str = ""
    SMTP_HOST: str = "smtp.gmail.com"
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASSWORD: str = ""
    SMTP_FROM: str = ""
    PUBLIC_WEB_URL: str = "http://localhost:5173"
    BILLING_ENFORCE: bool = True
    PAYMENT_PROVIDER: str = "mock"

    @field_validator("SMTP_HOST", "SMTP_PORT", "PUBLIC_WEB_URL", mode="before")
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
            if not self.JWT_SECRET.strip() or self.JWT_SECRET == DEFAULT_JWT_SECRET:
                raise ValueError(
                    "JWT_SECRET must be set to a strong, non-default secret when "
                    "APP_ENV=production."
                )
            if self.email_recovery_enabled and self.PUBLIC_WEB_URL == "http://localhost:5173":
                logger.warning("Set PUBLIC_WEB_URL to the public frontend URL for recovery emails.")
        return self

    def validate_runtime_config(self) -> None:
        """Validate critical production settings and warn about non-persistent DBs."""
        if self.APP_ENV.strip().lower() != "production":
            return
        if not self.JWT_SECRET.strip() or self.JWT_SECRET == DEFAULT_JWT_SECRET:
            raise ValueError(
                "JWT_SECRET must be set to a strong, non-default secret when APP_ENV=production."
            )
        if self.DATABASE_URL.strip().lower().startswith("sqlite"):
            logger.warning(
                "APP_ENV=production is configured with a SQLite DATABASE_URL; "
                "use PostgreSQL (e.g. Neon) for persistent production storage."
            )


settings = Settings()

from __future__ import annotations

import logging
from ipaddress import ip_address

from fastapi import Request

from app.core.config import settings

logger = logging.getLogger(__name__)
_missing_cf_ip_warned = False


def reset_request_ip_warnings() -> None:
    """Reset one-shot warning state (used by isolated tests)."""
    global _missing_cf_ip_warned
    _missing_cf_ip_warned = False


def _client_ip(request: Request) -> str:
    """Resolve client IP without trusting a caller-controlled X-Forwarded-For chain."""
    global _missing_cf_ip_warned
    if settings.APP_ENV.strip().lower() == "production":
        forwarded_ip = request.headers.get("cf-connecting-ip", "").strip()
        if forwarded_ip:
            try:
                return str(ip_address(forwarded_ip))
            except ValueError:
                pass
        elif not _missing_cf_ip_warned:
            _missing_cf_ip_warned = True
            logger.warning(
                "CF-Connecting-IP header is missing in production; "
                "falling back to request.client.host for rate limiting."
            )
    return request.client.host if request.client else "unknown"

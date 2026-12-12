from __future__ import annotations

import hmac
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
    origin_secret = settings.ORIGIN_SECRET.strip()
    secret_headers = request.headers.getlist("x-origin-secret")
    if (
        origin_secret
        and len(secret_headers) == 1
        and hmac.compare_digest(
            secret_headers[0].encode("utf-8"),
            origin_secret.encode("utf-8"),
        )
    ):
        real_ip_headers = request.headers.getlist("x-real-ip")
        if len(real_ip_headers) == 1:
            candidate_ip = real_ip_headers[0].strip()
            if candidate_ip:
                try:
                    return str(ip_address(candidate_ip))
                except ValueError:
                    pass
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

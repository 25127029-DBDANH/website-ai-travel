from ipaddress import ip_address

from fastapi import Request

from app.core.config import settings


def _client_ip(request: Request) -> str:
    """Resolve client IP without trusting a caller-controlled X-Forwarded-For chain."""
    if settings.APP_ENV.strip().lower() == "production":
        forwarded_ip = request.headers.get("cf-connecting-ip", "").strip()
        if forwarded_ip:
            try:
                return str(ip_address(forwarded_ip))
            except ValueError:
                pass
    return request.client.host if request.client else "unknown"

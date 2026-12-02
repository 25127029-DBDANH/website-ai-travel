"""Payment provider registry (mock built in; PayOS/VNPay/Stripe plug in here later)."""

from __future__ import annotations

from app.services.payments.base import (
    CheckoutResult,
    PaymentProvider,
    ProviderNotImplementedError,
    WebhookVerificationResult,
)
from app.services.payments.mock import MockProvider

_PROVIDERS: dict[str, PaymentProvider] = {
    "mock": MockProvider(),
}


def register_payment_provider(provider: PaymentProvider) -> None:
    """Register a payment provider adapter by normalized lowercase name."""
    _PROVIDERS[provider.name.strip().lower()] = provider


def get_payment_provider(name: str) -> PaymentProvider:
    """Return a registered payment provider or raise ProviderNotImplementedError."""
    normalized = (name or "").strip().lower()
    provider = _PROVIDERS.get(normalized)
    if provider is None:
        raise ProviderNotImplementedError(
            f"Payment provider {normalized!r} is not implemented yet."
        )
    return provider


__all__ = [
    "CheckoutResult",
    "MockProvider",
    "PaymentProvider",
    "ProviderNotImplementedError",
    "WebhookVerificationResult",
    "get_payment_provider",
    "register_payment_provider",
]

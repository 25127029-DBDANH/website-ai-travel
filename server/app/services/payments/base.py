"""Abstract payment provider interface and shared result types."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Mapping
from dataclasses import dataclass

from app.db.models import Payment


class ProviderNotImplementedError(NotImplementedError):
    """Raised when a payment provider adapter is not implemented yet."""


@dataclass(frozen=True)
class CheckoutResult:
    """Result of creating a checkout session with a payment provider."""

    checkout_url: str
    provider_ref: str


@dataclass(frozen=True)
class WebhookVerificationResult:
    """Normalized outcome of verifying an incoming gateway webhook."""

    verified: bool
    payment_id: str | None = None
    provider_ref: str | None = None
    status: str | None = None
    detail: str | None = None


class PaymentProvider(ABC):
    """Adapter contract for pluggable payment gateways (mock, PayOS, VNPay, Stripe)."""

    name: str

    @abstractmethod
    async def create_checkout(self, payment: Payment) -> CheckoutResult:
        """Create a checkout session and return its redirect URL and provider reference."""

    @abstractmethod
    async def verify_webhook(
        self,
        *,
        headers: Mapping[str, str],
        payload: bytes,
    ) -> WebhookVerificationResult:
        """Verify an incoming webhook signature and extract payment status updates."""

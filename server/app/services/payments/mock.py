"""Mock payment provider for local/sandbox development without charging real money."""

from __future__ import annotations

from collections.abc import Mapping

from app.db.models import Payment
from app.services.payments.base import (
    CheckoutResult,
    PaymentProvider,
    ProviderNotImplementedError,
    WebhookVerificationResult,
)


class MockProvider(PaymentProvider):
    """Simulated payment adapter pointing to the local mock checkout screen."""

    name = "mock"

    async def create_checkout(self, payment: Payment) -> CheckoutResult:
        return CheckoutResult(
            checkout_url=f"/billing/checkout/{payment.id}",
            provider_ref=f"mock_{payment.id}",
        )

    async def verify_webhook(
        self,
        *,
        headers: Mapping[str, str],
        payload: bytes,
    ) -> WebhookVerificationResult:
        raise ProviderNotImplementedError(
            "Mock provider uses /api/v1/billing/mock/{payment_id}/complete instead of webhooks."
        )

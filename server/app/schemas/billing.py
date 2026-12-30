"""Pydantic request and response schemas for /api/v1/billing/* endpoints."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict

from app.core.plans import (
    BillingCycle,
    PlanCode,
    PlanDefinition,
    PlanFeatures,
    PlanLimits,
    normalize_plan_code,
)


class BillingPlansOut(BaseModel):
    """Public plan catalog plus current payment provider mode."""

    plans: list[PlanDefinition]
    payment_provider: str
    is_mock: bool
    checkout_enabled: bool


class SubscriptionOut(BaseModel):
    """Active or historical subscription summary."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    plan_code: Annotated[PlanCode, BeforeValidator(normalize_plan_code)]
    status: str
    started_at: datetime
    expires_at: datetime
    payment_id: str | None = None


class UsageSummaryOut(BaseModel):
    """Current usage snapshot for the caller."""

    ai_trips_per_month: int = 0
    ai_trips_per_month_ip: int | None = None
    saved_trips: int = 0
    period: str


class BillingMeOut(BaseModel):
    """Resolved plan, subscription, limits, features, and usage for the caller."""

    plan: PlanCode
    plan_name_vi: str
    plan_name_en: str
    subscription: SubscriptionOut | None = None
    limits: PlanLimits
    features: PlanFeatures
    usage: UsageSummaryOut
    checkout_enabled: bool


class CheckoutRequest(BaseModel):
    """Checkout creation payload (price is always resolved server-side from plans.json)."""

    plan_code: PlanCode
    billing: BillingCycle


class CheckoutResponse(BaseModel):
    """Checkout session created by the active payment provider."""

    payment_id: str
    checkout_url: str
    status: Literal["pending", "paid", "failed"]
    plan_code: Annotated[PlanCode, BeforeValidator(normalize_plan_code)]
    billing: BillingCycle
    amount_vnd: int
    provider: str


class PaymentOut(BaseModel):
    """Payment history entry owned by the authenticated user."""

    id: str
    plan_code: Annotated[PlanCode, BeforeValidator(normalize_plan_code)]
    billing: str
    amount_vnd: int
    provider: str
    status: str
    provider_ref: str | None = None
    checkout_url: str
    created_at: datetime
    paid_at: datetime | None = None


class PaymentDetailOut(PaymentOut):
    """Detailed payment summary used by the checkout confirmation screen."""

    plan_name_vi: str
    plan_name_en: str
    duration_days: int | None = None


class PaymentListOut(BaseModel):
    """Authenticated user's payment history."""

    payments: list[PaymentOut]
    total: int


class MockCompleteRequest(BaseModel):
    """Mock checkout completion payload."""

    result: Literal["success", "fail"]


class MockCompleteResponse(BaseModel):
    """Result of completing a mock checkout."""

    payment: PaymentOut
    subscription: SubscriptionOut | None = None
    plan: PlanCode


class PlanLimitErrorOut(BaseModel):
    """Standardized HTTP 402 response body when a plan limit is reached."""

    code: Literal["PLAN_LIMIT_REACHED"] = "PLAN_LIMIT_REACHED"
    metric: str
    limit: int
    used: int
    plan: PlanCode
    upgrade_to: Literal["plus"] | None
    scope: Literal["ip", "session", "user"] | None = None


class WebhookAckOut(BaseModel):
    """Acknowledgement returned to payment gateway webhooks."""

    received: bool = True
    provider: str
    payment_id: str | None = None

"""REST endpoints for subscription plans, entitlements, mock checkout, and webhooks."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.dependencies import get_current_user, get_optional_user
from app.core.plans import get_plans_config, normalize_plan_code
from app.core.request_ip import _client_ip
from app.db.models import Payment, User
from app.db.session import get_db
from app.schemas.billing import (
    BillingMeOut,
    BillingPlansOut,
    CheckoutRequest,
    CheckoutResponse,
    MockCompleteRequest,
    MockCompleteResponse,
    PaymentDetailOut,
    PaymentListOut,
    SubscriptionOut,
    WebhookAckOut,
)
from app.services.billing_service import (
    BillingError,
    apply_paid_payment,
    create_checkout,
    get_entitlements,
    get_user_payment_detail,
    list_user_payments,
    mark_payment_failed,
    to_payment_out,
)
from app.services.payments import ProviderNotImplementedError, get_payment_provider

router = APIRouter(prefix="/billing", tags=["billing"])
DBSession = Annotated[AsyncSession, Depends(get_db)]


def _raise_http(exc: BillingError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=exc.code)


def _checkout_enabled() -> bool:
    return settings.PAYMENT_PROVIDER != "mock" or settings.mock_payments_allowed


def _require_checkout_enabled() -> None:
    if not _checkout_enabled():
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="MOCK_PAYMENT_DISABLED")


@router.get("/plans", response_model=BillingPlansOut, summary="Danh sách gói dịch vụ")
async def get_billing_plans() -> BillingPlansOut:
    """Public catalog of Free / Plus / Pro plans loaded from plans.json."""
    plans_cfg = get_plans_config()
    provider = settings.PAYMENT_PROVIDER
    return BillingPlansOut(
        plans=plans_cfg.plans,
        payment_provider=provider,
        checkout_enabled=_checkout_enabled(),
        is_mock=(provider == "mock"),
    )


@router.get("/me", response_model=BillingMeOut, summary="Gói và hạn mức hiện tại")
async def get_billing_me(
    request: Request,
    db: DBSession,
    user: User | None = Depends(get_optional_user),
    session_id: str | None = Header(default=None, alias="x-session-id"),
) -> BillingMeOut:
    """Return current plan, subscription, limits, features, and usage for user or guest."""
    return await get_entitlements(
        db,
        user,
        session_id,
        _client_ip(request),
        checkout_enabled=_checkout_enabled(),
    )


@router.post(
    "/checkout",
    response_model=CheckoutResponse,
    dependencies=[Depends(_require_checkout_enabled)],
    responses={403: {"description": "MOCK_PAYMENT_DISABLED"}},
    status_code=status.HTTP_201_CREATED,
    summary="Tạo phiên thanh toán nâng cấp gói",
)
async def create_billing_checkout(
    payload: CheckoutRequest,
    db: DBSession,
    user: User = Depends(get_current_user),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> CheckoutResponse:
    """Create (or idempotently replay) a payment session priced strictly from plans.json."""
    try:
        return await create_checkout(
            db,
            user,
            plan_code=payload.plan_code,
            billing=payload.billing,
            idempotency_key=idempotency_key,
        )
    except BillingError as exc:
        raise _raise_http(exc) from exc
    except ProviderNotImplementedError as exc:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="PAYMENT_PROVIDER_NOT_IMPLEMENTED",
        ) from exc


@router.get("/payments", response_model=PaymentListOut, summary="Lịch sử thanh toán")
async def list_billing_payments(
    db: DBSession,
    user: User = Depends(get_current_user),
) -> PaymentListOut:
    """Return the authenticated user's payment history (newest first)."""
    payments = await list_user_payments(db, user.id)
    return PaymentListOut(payments=payments, total=len(payments))


@router.get(
    "/payments/{payment_id}",
    response_model=PaymentDetailOut,
    summary="Chi tiết giao dịch thanh toán",
)
async def get_billing_payment(
    payment_id: str,
    db: DBSession,
    user: User = Depends(get_current_user),
) -> PaymentDetailOut:
    """Return payment summary for the checkout screen (owner-only)."""
    try:
        return await get_user_payment_detail(db, user.id, payment_id)
    except BillingError as exc:
        raise _raise_http(exc) from exc


@router.post(
    "/mock/{payment_id}/complete",
    response_model=MockCompleteResponse,
    dependencies=[Depends(_require_checkout_enabled)],
    summary="Hoàn tất thanh toán giả lập (mock)",
)
async def complete_mock_payment(
    payment_id: str,
    payload: MockCompleteRequest,
    db: DBSession,
    user: User = Depends(get_current_user),
) -> MockCompleteResponse:
    """Complete a mock checkout session when PAYMENT_PROVIDER=mock."""
    if settings.PAYMENT_PROVIDER != "mock":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="MOCK_PAYMENT_DISABLED",
        )

    payment = await db.get(Payment, payment_id)
    if payment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="PAYMENT_NOT_FOUND")
    if payment.user_id != user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="PAYMENT_FORBIDDEN")

    try:
        if payload.result == "success":
            paid_payment, subscription = await apply_paid_payment(
                db,
                payment.id,
                provider_ref=payment.provider_ref or f"mock_{payment.id}",
            )
            return MockCompleteResponse(
                payment=to_payment_out(paid_payment),
                subscription=(
                    SubscriptionOut.model_validate(subscription)
                    if subscription is not None
                    else None
                ),
                plan=(
                    normalize_plan_code(subscription.plan_code)
                    if subscription is not None
                    else "free"
                ),
            )

        failed_payment = await mark_payment_failed(db, payment.id)
        entitlements = await get_entitlements(db, user)
        return MockCompleteResponse(
            payment=to_payment_out(failed_payment),
            subscription=entitlements.subscription,
            plan=entitlements.plan,
        )
    except BillingError as exc:
        raise _raise_http(exc) from exc


@router.post(
    "/webhook/{provider}",
    response_model=WebhookAckOut,
    summary="Webhook nhận kết quả từ cổng thanh toán",
)
async def billing_webhook(
    provider: str,
    request: Request,
    db: DBSession,
) -> WebhookAckOut:
    """Gateway webhook entrypoint; returns 501 for adapters not implemented yet."""
    normalized = provider.strip().lower()
    try:
        adapter = get_payment_provider(normalized)
        verification = await adapter.verify_webhook(
            headers=dict(request.headers),
            payload=await request.body(),
        )
    except (ProviderNotImplementedError, NotImplementedError) as exc:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="PAYMENT_PROVIDER_NOT_IMPLEMENTED",
        ) from exc

    if not verification.verified:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=verification.detail or "WEBHOOK_SIGNATURE_INVALID",
        )

    if verification.status == "paid" and verification.payment_id:
        try:
            await apply_paid_payment(
                db,
                verification.payment_id,
                provider_ref=verification.provider_ref,
            )
        except BillingError as exc:
            raise _raise_http(exc) from exc

    return WebhookAckOut(
        received=True,
        provider=normalized,
        payment_id=verification.payment_id,
    )

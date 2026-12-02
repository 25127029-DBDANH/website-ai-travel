"""Subscription entitlements, atomic usage counters, and payment activation service."""

from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal
from weakref import WeakKeyDictionary

from sqlalchemy import and_, func, select, update
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.dependencies import TripOwner
from app.core.plans import PLAN_TIER_ORDER, PlanDefinition, get_plans_config
from app.db.models import Payment, Subscription, Trip, UsageCounter, User
from app.schemas.billing import (
    BillingMeOut,
    CheckoutResponse,
    PaymentDetailOut,
    PaymentOut,
    SubscriptionOut,
    UsageSummaryOut,
)
from app.services.notification_service import safe_create_notification
from app.services.payments import get_payment_provider
from app.utils.time import utc_now

_VN_TZ = timezone(timedelta(hours=7))
_SQLITE_LOCKS: WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = WeakKeyDictionary()


class PlanLimitReachedError(Exception):
    """Raised when an account or guest session exceeds its plan entitlement."""

    def __init__(
        self,
        *,
        metric: str,
        limit: int,
        used: int,
        plan: str,
        upgrade_to: Literal["plus", "pro"],
    ) -> None:
        self.metric = metric
        self.limit = limit
        self.used = used
        self.plan = plan
        self.upgrade_to = upgrade_to
        super().__init__(
            f"Plan limit reached for {metric}: used={used}, limit={limit}, plan={plan}"
        )


class BillingError(Exception):
    """Base domain error for billing checkout/payment transitions."""

    def __init__(self, code: str, status_code: int = 400) -> None:
        self.code = code
        self.status_code = status_code
        super().__init__(code)


class PaymentNotFoundError(BillingError):
    def __init__(self) -> None:
        super().__init__("PAYMENT_NOT_FOUND", status_code=404)


class PaymentForbiddenError(BillingError):
    def __init__(self) -> None:
        super().__init__("PAYMENT_FORBIDDEN", status_code=403)


class PaymentStateConflictError(BillingError):
    def __init__(self, code: str = "PAYMENT_STATE_CONFLICT") -> None:
        super().__init__(code, status_code=409)


class IdempotencyConflictError(BillingError):
    def __init__(self) -> None:
        super().__init__("IDEMPOTENCY_KEY_CONFLICT", status_code=409)


class InvalidCheckoutRequestError(BillingError):
    def __init__(self, code: str) -> None:
        super().__init__(code, status_code=400)


def _get_sqlite_lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    lock = _SQLITE_LOCKS.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _SQLITE_LOCKS[loop] = lock
    return lock


def _is_sqlite(db: AsyncSession) -> bool:
    return db.get_bind().dialect.name == "sqlite"


def _insert(db: AsyncSession, model):
    if _is_sqlite(db):
        return sqlite_insert(model)
    return postgres_insert(model)


def _as_naive_utc(dt: datetime) -> datetime:
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def current_month_period() -> str:
    """Return the current UTC month period formatted as YYYY-MM."""
    return utc_now().strftime("%Y-%m")


def build_owner_key(user: User | None, session_id: str | None) -> str:
    """Return canonical usage owner key (`user:<id>` or `session:<id>`)."""
    if user is not None:
        return f"user:{user.id}"
    if session_id and session_id.strip():
        return f"session:{session_id.strip()}"
    return "session:anonymous"


def resolve_upgrade_plan(
    current_plan: str,
    metric: str,
    requested_value: int | None = None,
) -> Literal["plus", "pro"]:
    """Return the lowest higher tier that allows a higher limit for `metric`."""
    plans_cfg = get_plans_config()
    by_code = plans_cfg.by_code()
    try:
        current_idx = PLAN_TIER_ORDER.index(current_plan)
    except ValueError:
        current_idx = 0

    current_def = by_code.get(current_plan, by_code["free"])
    current_limit = getattr(current_def.limits, metric, None)

    for candidate_code in PLAN_TIER_ORDER[current_idx + 1 :]:
        candidate = by_code.get(candidate_code)
        if candidate is None:
            continue
        candidate_limit = getattr(candidate.limits, metric, None)
        if metric == "max_days":
            needed = requested_value if requested_value is not None else (current_limit or 0) + 1
            if candidate_limit is not None and candidate_limit >= needed:
                return "plus" if candidate_code == "plus" else "pro"
        else:
            if candidate_limit is None or (
                current_limit is not None and candidate_limit > current_limit
            ):
                return "plus" if candidate_code == "plus" else "pro"

    return "pro"


def _checkout_url_for_payment(payment: Payment) -> str:
    return f"/billing/checkout/{payment.id}"


def to_payment_out(payment: Payment) -> PaymentOut:
    return PaymentOut(
        id=payment.id,
        plan_code=payment.plan_code,
        billing=payment.billing,
        amount_vnd=payment.amount_vnd,
        provider=payment.provider,
        status=payment.status,
        provider_ref=payment.provider_ref,
        checkout_url=_checkout_url_for_payment(payment),
        created_at=payment.created_at,
        paid_at=payment.paid_at,
    )


def to_payment_detail_out(payment: Payment) -> PaymentDetailOut:
    plans_cfg = get_plans_config()
    plan = plans_cfg.by_code().get(payment.plan_code)
    price = plan.prices.get(payment.billing) if plan is not None else None
    return PaymentDetailOut(
        **to_payment_out(payment).model_dump(),
        plan_name_vi=plan.name_vi if plan is not None else payment.plan_code,
        plan_name_en=plan.name_en if plan is not None else payment.plan_code,
        duration_days=price.duration_days if price is not None else None,
    )


async def _resolve_active_subscription(
    db: AsyncSession,
    user: User | None,
) -> tuple[PlanDefinition, Subscription | None]:
    plans_cfg = get_plans_config()
    free_plan = plans_cfg.get("free")
    if user is None:
        return free_plan, None

    now = utc_now()
    result = await db.execute(
        select(Subscription)
        .where(Subscription.user_id == user.id, Subscription.status == "active")
        .order_by(Subscription.expires_at.desc(), Subscription.created_at.desc())
    )
    active_subs = list(result.scalars().all())
    if not active_subs:
        return free_plan, None

    valid_sub: Subscription | None = None
    expired_any = False
    for sub in active_subs:
        if _as_naive_utc(sub.expires_at) <= now:
            sub.status = "expired"
            sub.updated_at = now
            expired_any = True
        elif valid_sub is None:
            valid_sub = sub

    if expired_any:
        await db.flush()

    if valid_sub is None:
        return free_plan, None

    plan = plans_cfg.by_code().get(valid_sub.plan_code, free_plan)
    return plan, valid_sub


async def _count_saved_trips(
    db: AsyncSession,
    user: User | None,
    session_id: str | None,
) -> int:
    if user is not None:
        count = await db.scalar(
            select(func.count()).select_from(Trip).where(Trip.user_id == user.id)
        )
        return int(count or 0)
    if session_id and session_id.strip():
        count = await db.scalar(
            select(func.count())
            .select_from(Trip)
            .where(and_(Trip.user_id.is_(None), Trip.session_id == session_id.strip()))
        )
        return int(count or 0)
    return 0


async def get_entitlements(
    db: AsyncSession,
    user: User | None,
    session_id: str | None = None,
) -> BillingMeOut:
    """Resolve current plan, subscription, limits, features, and live usage."""
    plan, active_sub = await _resolve_active_subscription(db, user)
    owner_key = build_owner_key(user, session_id)
    period = current_month_period()

    ai_trips_used = await db.scalar(
        select(UsageCounter.count).where(
            UsageCounter.owner_key == owner_key,
            UsageCounter.metric == "ai_trips_per_month",
            UsageCounter.period == period,
        )
    )
    saved_trips_count = await _count_saved_trips(db, user, session_id)

    return BillingMeOut(
        plan=plan.code,
        plan_name_vi=plan.name_vi,
        plan_name_en=plan.name_en,
        subscription=SubscriptionOut.model_validate(active_sub) if active_sub is not None else None,
        limits=plan.limits,
        features=plan.features,
        usage=UsageSummaryOut(
            ai_trips_per_month=int(ai_trips_used or 0),
            saved_trips=saved_trips_count,
            period=period,
        ),
    )


async def enforce_max_days(
    db: AsyncSession,
    user: User | None,
    session_id: str | None,
    days: int,
) -> BillingMeOut | None:
    """Check `days <= limits.max_days` when billing enforcement is active."""
    if not settings.BILLING_ENFORCE:
        return None
    entitlements = await get_entitlements(db, user, session_id)
    if days > entitlements.limits.max_days:
        raise PlanLimitReachedError(
            metric="max_days",
            limit=entitlements.limits.max_days,
            used=days,
            plan=entitlements.plan,
            upgrade_to=resolve_upgrade_plan(entitlements.plan, "max_days", days),
        )
    return entitlements


async def enforce_saved_trips_limit(db: AsyncSession, owner: TripOwner) -> None:
    """Check `saved_trips` limit before saving or cloning a trip."""
    if not settings.BILLING_ENFORCE:
        return
    entitlements = await get_entitlements(db, owner.user, owner.session_id)
    limit = entitlements.limits.saved_trips
    used = entitlements.usage.saved_trips
    if limit is not None and used >= limit:
        raise PlanLimitReachedError(
            metric="saved_trips",
            limit=limit,
            used=used,
            plan=entitlements.plan,
            upgrade_to=resolve_upgrade_plan(entitlements.plan, "saved_trips"),
        )


async def _atomic_check_and_consume(
    db: AsyncSession,
    owner_key: str,
    metric: str,
    period: str,
    limit: int,
    *,
    plan: str,
    upgrade_to: Literal["plus", "pro"],
) -> None:
    now = utc_now()
    insert_stmt = (
        _insert(db, UsageCounter)
        .values(
            id=uuid.uuid4().hex,
            owner_key=owner_key,
            metric=metric,
            period=period,
            count=0,
            updated_at=now,
        )
        .on_conflict_do_nothing(index_elements=["owner_key", "metric", "period"])
    )
    await db.execute(insert_stmt)

    update_stmt = (
        update(UsageCounter)
        .where(
            UsageCounter.owner_key == owner_key,
            UsageCounter.metric == metric,
            UsageCounter.period == period,
            UsageCounter.count < limit,
        )
        .values(count=UsageCounter.count + 1, updated_at=now)
    )
    result = await db.execute(update_stmt)
    if result.rowcount == 0:
        used = await db.scalar(
            select(UsageCounter.count).where(
                UsageCounter.owner_key == owner_key,
                UsageCounter.metric == metric,
                UsageCounter.period == period,
            )
        )
        await db.commit()
        raise PlanLimitReachedError(
            metric=metric,
            limit=limit,
            used=int(used if used is not None else limit),
            plan=plan,
            upgrade_to=upgrade_to,
        )
    await db.commit()


async def check_and_consume(
    db: AsyncSession,
    owner_key: str,
    metric: str,
    period: str,
    limit: int | None,
    *,
    plan: str,
    upgrade_to: Literal["plus", "pro"],
) -> bool:
    """Atomically reserve 1 unit of usage if `count < limit`; returns True if consumed."""
    if limit is None:
        return False

    if _is_sqlite(db):
        async with _get_sqlite_lock():
            await _atomic_check_and_consume(
                db,
                owner_key,
                metric,
                period,
                limit,
                plan=plan,
                upgrade_to=upgrade_to,
            )
    else:
        await _atomic_check_and_consume(
            db,
            owner_key,
            metric,
            period,
            limit,
            plan=plan,
            upgrade_to=upgrade_to,
        )
    return True


async def _atomic_release_usage(
    db: AsyncSession,
    owner_key: str,
    metric: str,
    period: str,
) -> None:
    await db.execute(
        update(UsageCounter)
        .where(
            UsageCounter.owner_key == owner_key,
            UsageCounter.metric == metric,
            UsageCounter.period == period,
            UsageCounter.count > 0,
        )
        .values(count=UsageCounter.count - 1, updated_at=utc_now())
    )
    await db.commit()


async def release_usage(
    db: AsyncSession,
    owner_key: str,
    metric: str,
    period: str,
) -> None:
    """Refund 1 unit of usage (floored at 0), e.g. when AI fails or falls back."""
    if _is_sqlite(db):
        async with _get_sqlite_lock():
            await _atomic_release_usage(db, owner_key, metric, period)
    else:
        await _atomic_release_usage(db, owner_key, metric, period)


async def create_checkout(
    db: AsyncSession,
    user: User,
    *,
    plan_code: str,
    billing: str,
    idempotency_key: str | None,
) -> CheckoutResponse:
    """Create (or idempotently replay) a pending payment using server-side pricing."""
    key = (idempotency_key or "").strip()
    if not key:
        raise InvalidCheckoutRequestError("IDEMPOTENCY_KEY_REQUIRED")
    if len(key) > 128:
        raise InvalidCheckoutRequestError("IDEMPOTENCY_KEY_INVALID")

    normalized_plan = plan_code.strip().lower()
    normalized_billing = billing.strip().lower()
    if normalized_plan == "free":
        raise InvalidCheckoutRequestError("INVALID_PLAN_CODE")

    plans_cfg = get_plans_config()
    plan = plans_cfg.by_code().get(normalized_plan)
    if plan is None:
        raise InvalidCheckoutRequestError("INVALID_PLAN_CODE")

    price = plan.prices.get(normalized_billing)  # type: ignore[arg-type]
    if price is None:
        raise InvalidCheckoutRequestError("INVALID_BILLING_CYCLE")

    existing = await db.scalar(select(Payment).where(Payment.idempotency_key == key))
    if existing is not None:
        if existing.user_id != user.id:
            raise IdempotencyConflictError()
        return CheckoutResponse(
            payment_id=existing.id,
            checkout_url=_checkout_url_for_payment(existing),
            status=existing.status,  # type: ignore[arg-type]
            plan_code=existing.plan_code,
            billing=existing.billing,  # type: ignore[arg-type]
            amount_vnd=existing.amount_vnd,
            provider=existing.provider,
        )

    provider = get_payment_provider(settings.PAYMENT_PROVIDER)
    payment = Payment(
        user_id=user.id,
        plan_code=plan.code,
        billing=normalized_billing,
        amount_vnd=price.amount_vnd,
        provider=provider.name,
        status="pending",
        idempotency_key=key,
        created_at=utc_now(),
    )
    db.add(payment)
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        existing = await db.scalar(select(Payment).where(Payment.idempotency_key == key))
        if existing is None:
            raise
        if existing.user_id != user.id:
            raise IdempotencyConflictError()
        return CheckoutResponse(
            payment_id=existing.id,
            checkout_url=_checkout_url_for_payment(existing),
            status=existing.status,  # type: ignore[arg-type]
            plan_code=existing.plan_code,
            billing=existing.billing,  # type: ignore[arg-type]
            amount_vnd=existing.amount_vnd,
            provider=existing.provider,
        )

    checkout = await provider.create_checkout(payment)
    payment.provider_ref = checkout.provider_ref
    await db.commit()
    await db.refresh(payment)

    return CheckoutResponse(
        payment_id=payment.id,
        checkout_url=checkout.checkout_url,
        status=payment.status,  # type: ignore[arg-type]
        plan_code=payment.plan_code,
        billing=payment.billing,  # type: ignore[arg-type]
        amount_vnd=payment.amount_vnd,
        provider=payment.provider,
    )


async def _find_subscription_for_payment(
    db: AsyncSession,
    payment: Payment,
) -> Subscription | None:
    sub = await db.scalar(
        select(Subscription)
        .where(Subscription.payment_id == payment.id)
        .order_by(Subscription.created_at.desc())
    )
    if sub is not None:
        return sub
    return await db.scalar(
        select(Subscription)
        .where(Subscription.user_id == payment.user_id, Subscription.status == "active")
        .order_by(Subscription.expires_at.desc(), Subscription.created_at.desc())
    )


async def _apply_paid_payment_tx(
    db: AsyncSession,
    payment_id: str,
    *,
    provider_ref: str | None = None,
) -> tuple[Payment, Subscription]:
    payment = await db.get(Payment, payment_id)
    if payment is None:
        raise PaymentNotFoundError()

    if payment.status == "paid":
        existing_sub = await _find_subscription_for_payment(db, payment)
        if existing_sub is None:
            raise PaymentStateConflictError("SUBSCRIPTION_NOT_FOUND")
        return payment, existing_sub

    if payment.status == "failed":
        raise PaymentStateConflictError("PAYMENT_ALREADY_FAILED")

    now = utc_now()
    resolved_ref = provider_ref or payment.provider_ref
    updated = await db.execute(
        update(Payment)
        .where(Payment.id == payment_id, Payment.status == "pending")
        .values(status="paid", paid_at=now, provider_ref=resolved_ref)
    )
    if updated.rowcount == 0:
        await db.refresh(payment)
        if payment.status == "paid":
            existing_sub = await _find_subscription_for_payment(db, payment)
            if existing_sub is None:
                raise PaymentStateConflictError("SUBSCRIPTION_NOT_FOUND")
            return payment, existing_sub
        raise PaymentStateConflictError("PAYMENT_STATE_CONFLICT")

    plans_cfg = get_plans_config()
    plan = plans_cfg.get(payment.plan_code)
    price = plan.prices[payment.billing]  # type: ignore[index]
    duration = timedelta(days=price.duration_days)

    active_rows = list(
        (
            await db.execute(
                select(Subscription)
                .where(Subscription.user_id == payment.user_id, Subscription.status == "active")
                .order_by(Subscription.expires_at.desc(), Subscription.created_at.desc())
            )
        )
        .scalars()
        .all()
    )

    non_expired: list[Subscription] = []
    for sub in active_rows:
        if _as_naive_utc(sub.expires_at) <= now:
            sub.status = "expired"
            sub.updated_at = now
        else:
            non_expired.append(sub)

    active_sub: Subscription | None = None
    if non_expired and non_expired[0].plan_code == payment.plan_code:
        active_sub = non_expired[0]
        active_sub.expires_at = _as_naive_utc(active_sub.expires_at) + duration
        active_sub.payment_id = payment.id
        active_sub.updated_at = now
        for extra in non_expired[1:]:
            extra.status = "canceled"
            extra.updated_at = now
    else:
        for old_sub in non_expired:
            old_sub.status = "canceled"
            old_sub.updated_at = now
        active_sub = Subscription(
            user_id=payment.user_id,
            plan_code=payment.plan_code,
            status="active",
            started_at=now,
            expires_at=now + duration,
            payment_id=payment.id,
            created_at=now,
            updated_at=now,
        )
        db.add(active_sub)

    await db.flush()
    await db.refresh(payment)
    await db.refresh(active_sub)

    expires_vn = _as_naive_utc(active_sub.expires_at).replace(tzinfo=timezone.utc).astimezone(
        _VN_TZ
    )
    expires_ddmm = expires_vn.strftime("%d/%m")
    expires_full = expires_vn.strftime("%d/%m/%Y")

    await safe_create_notification(
        db,
        user_id=payment.user_id,
        type="billing_activated",
        dedupe_key=f"billing_paid:{payment.id}",
        title=f"Đã kích hoạt gói {plan.name_vi} tới {expires_ddmm}",
        body=f"Gói {plan.name_vi} của bạn đã được kích hoạt và có hiệu lực tới {expires_full}.",
        link="/settings",
        meta={
            "payment_id": payment.id,
            "subscription_id": active_sub.id,
            "plan_code": plan.code,
            "expires_at": active_sub.expires_at.isoformat(),
        },
    )

    await db.commit()
    await db.refresh(payment)
    await db.refresh(active_sub)
    return payment, active_sub


async def apply_paid_payment(
    db: AsyncSession,
    payment_id: str,
    *,
    provider_ref: str | None = None,
) -> tuple[Payment, Subscription]:
    """Idempotently mark a payment paid, activate/extend subscription, and notify user."""
    if _is_sqlite(db):
        async with _get_sqlite_lock():
            return await _apply_paid_payment_tx(db, payment_id, provider_ref=provider_ref)
    return await _apply_paid_payment_tx(db, payment_id, provider_ref=provider_ref)


async def mark_payment_failed(db: AsyncSession, payment_id: str) -> Payment:
    """Mark a pending payment as failed; never downgrade an already paid payment."""
    payment = await db.get(Payment, payment_id)
    if payment is None:
        raise PaymentNotFoundError()
    if payment.status == "paid":
        raise PaymentStateConflictError("PAYMENT_ALREADY_PAID")
    if payment.status == "pending":
        payment.status = "failed"
        await db.commit()
        await db.refresh(payment)
    return payment


async def list_user_payments(db: AsyncSession, user_id: str) -> list[PaymentOut]:
    result = await db.execute(
        select(Payment)
        .where(Payment.user_id == user_id)
        .order_by(Payment.created_at.desc(), Payment.id.desc())
    )
    return [to_payment_out(row) for row in result.scalars().all()]


async def get_user_payment_detail(
    db: AsyncSession,
    user_id: str,
    payment_id: str,
) -> PaymentDetailOut:
    payment = await db.get(Payment, payment_id)
    if payment is None or payment.user_id != user_id:
        raise PaymentNotFoundError()
    return to_payment_detail_out(payment)

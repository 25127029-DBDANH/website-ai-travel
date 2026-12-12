from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db
from app.schemas.admin import (
    AdminPage,
    AdminPayment,
    AdminSubscription,
    Pagination,
    PaymentFilters,
    SubscriptionFilters,
)
from app.services import admin_service

router = APIRouter()


@router.get("/payments")
async def list_payments(
    filters: PaymentFilters = Depends(),
    pagination: Pagination = Depends(),
    db: AsyncSession = Depends(get_db),
) -> AdminPage[AdminPayment]:
    return await admin_service.paginate(db, admin_service.payments_query(filters), pagination)


@router.get("/subscriptions")
async def list_subscriptions(
    filters: SubscriptionFilters = Depends(),
    pagination: Pagination = Depends(),
    db: AsyncSession = Depends(get_db),
) -> AdminPage[AdminSubscription]:
    return await admin_service.paginate(db, admin_service.subscriptions_query(filters), pagination)

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import require_admin
from app.db.models import User
from app.db.session import get_db
from app.schemas.admin import (
    AdminPayment,
    AdminTrip,
    AdminUser,
    PaymentFilters,
    TripFilters,
    UserFilters,
)
from app.services import admin_service

router = APIRouter()


CSV_DOWNLOAD = {
    200: {
        "description": "UTF-8 CSV with BOM, limited to 10,000 data rows. "
        "Formula prefixes are escaped.",
        "headers": {
            "Content-Disposition": {"schema": {"type": "string"}, "description": "attachment"}
        },
    }
}


class CSVResponse(Response):
    media_type = "text/csv"

    def __init__(self, content: bytes, resource: str):
        super().__init__(
            content, headers={"Content-Disposition": f'attachment; filename="{resource}.csv"'}
        )


@router.get(
    "/export/users.csv", response_class=CSVResponse, status_code=200, responses=CSV_DOWNLOAD
)
async def export_users(
    filters: UserFilters = Depends(),
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> Response:
    content = await admin_service.export_csv(
        db, admin, "users", admin_service.users_query(filters), AdminUser
    )
    return CSVResponse(content, "users")


@router.get(
    "/export/trips.csv", response_class=CSVResponse, status_code=200, responses=CSV_DOWNLOAD
)
async def export_trips(
    filters: TripFilters = Depends(),
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> Response:
    content = await admin_service.export_csv(
        db, admin, "trips", admin_service.trips_query(filters), AdminTrip, admin_service.trip_item
    )
    return CSVResponse(content, "trips")


@router.get(
    "/export/payments.csv", response_class=CSVResponse, status_code=200, responses=CSV_DOWNLOAD
)
async def export_payments(
    filters: PaymentFilters = Depends(),
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> Response:
    content = await admin_service.export_csv(
        db, admin, "payments", admin_service.payments_query(filters), AdminPayment
    )
    return CSVResponse(content, "payments")

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db
from app.schemas.admin import AdminPage, AdminTrip, Pagination, TripFilters
from app.services import admin_service

router = APIRouter()


@router.get("/trips")
async def list_trips(
    filters: TripFilters = Depends(),
    pagination: Pagination = Depends(),
    db: AsyncSession = Depends(get_db),
) -> AdminPage[AdminTrip]:
    return await admin_service.paginate(
        db, admin_service.trips_query(filters), pagination, admin_service.trip_item
    )

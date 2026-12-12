from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db
from app.schemas.admin import AdminOverview, OverviewRange
from app.services import admin_service

router = APIRouter()


@router.get("/overview")
async def admin_overview(
    period: OverviewRange = Query("30d", alias="range"), db: AsyncSession = Depends(get_db)
) -> AdminOverview:
    return await admin_service.overview(db, period)

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import require_admin
from app.db.models import User
from app.db.session import get_db
from app.schemas.admin import AdminBroadcast, AdminNotification, AdminPage, Pagination
from app.services import admin_service

router = APIRouter()


@router.get("/notifications")
async def list_notifications(
    pagination: Pagination = Depends(), db: AsyncSession = Depends(get_db)
) -> AdminPage[AdminNotification]:
    return await admin_service.paginate(db, admin_service.notifications_query(), pagination)


@router.post(
    "/notifications/broadcast", status_code=201, responses={403: {"description": "CSRF_REJECTED"}}
)
async def broadcast(
    payload: AdminBroadcast,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> AdminNotification:
    return await admin_service.broadcast(db, admin, payload)

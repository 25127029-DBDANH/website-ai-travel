from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import require_admin
from app.db.models import User
from app.db.session import get_db
from app.schemas.admin import (
    AdminBroadcast,
    AdminNotification,
    AdminPage,
    AdminSend,
    Pagination,
    Recipients,
)
from app.services import admin_notifications as sends
from app.services import admin_service

router = APIRouter()


@router.get("/notifications")
async def list_notifications(
    pagination: Pagination = Depends(), db: AsyncSession = Depends(get_db)
) -> AdminPage[AdminNotification]:
    return await admin_service.paginate(db, sends.history_query(), pagination)


@router.post(
    "/notifications/broadcast", status_code=201, responses={403: {"description": "CSRF_REJECTED"}}
)
async def broadcast(
    payload: AdminBroadcast,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> AdminNotification:
    return await sends.broadcast(db, admin, payload)


@router.post("/notifications/preview")
async def preview(payload: Recipients, db: AsyncSession = Depends(get_db)) -> dict[str, int]:
    return {"recipient_count": await sends.count_recipients(db, payload)}


@router.post("/notifications", status_code=201)
async def send(
    payload: AdminSend, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
) -> AdminNotification:
    return await sends.send(db, admin, payload)


@router.delete("/notifications/{id}", status_code=204)
async def remove(
    id: str, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
) -> Response:
    await sends.remove(db, admin, id)
    return Response(status_code=204)

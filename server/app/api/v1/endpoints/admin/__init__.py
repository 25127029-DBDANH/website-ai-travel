from fastapi import APIRouter, Depends

from app.core.dependencies import require_admin
from app.schemas.admin import AdminNotFound

from . import audit, billing, export, feedback, me, notifications, overview, trips, users

router = APIRouter(
    prefix="/admin",
    tags=["admin"],
    dependencies=[Depends(require_admin)],
    responses={404: {"model": AdminNotFound, "description": "NOT_FOUND"}},
)
for module in (me, overview, users, trips, billing, notifications, export, audit, feedback):
    router.include_router(module.router)

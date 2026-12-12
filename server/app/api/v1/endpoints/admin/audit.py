from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db
from app.schemas.admin import AdminAuditEntry, AdminPage, Pagination
from app.services import admin_service

router = APIRouter()


@router.get("/audit-log")
async def audit_log(
    action: str | None = None,
    pagination: Pagination = Depends(),
    db: AsyncSession = Depends(get_db),
) -> AdminPage[AdminAuditEntry]:
    return await admin_service.paginate(
        db, admin_service.audit_query(action), pagination, admin_service.audit_item
    )

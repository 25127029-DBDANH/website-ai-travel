from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import require_admin
from app.db.models import User
from app.db.session import get_db
from app.schemas.admin import AdminPage, AdminUser, AdminUserDetail, Pagination, UserFilters
from app.services import admin_service

router = APIRouter()


@router.get("/users")
async def list_users(
    filters: UserFilters = Depends(),
    pagination: Pagination = Depends(),
    db: AsyncSession = Depends(get_db),
) -> AdminPage[AdminUser]:
    return await admin_service.paginate(db, admin_service.users_query(filters), pagination)


@router.get("/users/{id}")
async def get_user_detail(
    id: str, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
) -> AdminUserDetail:
    return await admin_service.user_detail(db, admin, id)

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import lock_user, require_admin
from app.db.models import User
from app.db.session import get_db
from app.schemas.admin import (
    AdminPage,
    AdminUser,
    AdminUserDetail,
    BanChange,
    Pagination,
    UserFilters,
)
from app.services import admin_service
from app.utils.time import utc_now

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


@router.patch("/users/{id}/ban")
async def change_ban(
    id: str,
    payload: BanChange,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> AdminUser:
    if id == admin.id and payload.banned:
        raise HTTPException(409, "ADMIN_SELF_BAN")
    user = await lock_user(db, User.id == id)
    if user is None:
        raise HTTPException(404, "NOT_FOUND")
    user.is_active = not payload.banned
    user.banned_at = (user.banned_at or utc_now()) if payload.banned else None
    user.ban_reason = payload.reason if payload.banned else None
    admin_service.record_audit(db, admin, "user.ban" if payload.banned else "user.unban", id)
    await db.flush()
    rows = await db.execute(admin_service.users_query(UserFilters()).where(User.id == id))
    return AdminUser(**rows.mappings().one())

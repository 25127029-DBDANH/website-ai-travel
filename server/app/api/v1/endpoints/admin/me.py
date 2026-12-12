from fastapi import APIRouter, Depends

from app.core.dependencies import require_admin
from app.db.models import User
from app.schemas.admin import AdminMe

router = APIRouter()


@router.get("/me")
async def admin_me(admin: User = Depends(require_admin)) -> AdminMe:
    return AdminMe(is_admin=True, email=admin.email)

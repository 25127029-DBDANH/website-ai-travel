from __future__ import annotations

from typing import TYPE_CHECKING

from app.core.config import settings

if TYPE_CHECKING:
    from app.db.models import User


def is_admin(user: User) -> bool:
    if not (user.is_active and user.email_verified and user.email):
        return False
    email = user.email.strip().lower()
    return bool(email) and any(
        email == entry.strip().lower() for entry in settings.ADMIN_EMAILS.split(",")
    )

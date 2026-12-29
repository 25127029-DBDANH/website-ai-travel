"""
api.py — API v1 router combining all endpoint modules.
Authors : Đỗ Nguyễn An Khang (Auth & Trips), Ngô Tấn Đạt (Places),
          Lê Hữu Lam (Gemini AI), Đàng Minh Hạo (Calendar)
"""

from __future__ import annotations

from fastapi import APIRouter

from app.api.v1.endpoints import (
    admin,
    ai,
    auth,
    billing,
    calendar,
    feedback,
    fx,
    geo,
    notifications,
    places,
    system,
    transit,
    trips,
    weather,
)

api_router = APIRouter(prefix="/api/v1")

api_router.include_router(auth.router)
api_router.include_router(admin.router)
api_router.include_router(billing.router)
api_router.include_router(trips.router)
api_router.include_router(places.router)
api_router.include_router(ai.router)
api_router.include_router(calendar.router)
api_router.include_router(notifications.router)
api_router.include_router(system.router)
api_router.include_router(geo.router)
api_router.include_router(fx.router)
api_router.include_router(transit.router)
api_router.include_router(feedback.router)
api_router.include_router(weather.router)

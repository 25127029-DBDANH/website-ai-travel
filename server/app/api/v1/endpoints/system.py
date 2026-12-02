"""Public system health and AI provider status endpoint."""

from __future__ import annotations

from fastapi import APIRouter, Request

from app.schemas.notification import AiStatusOut, SystemStatusOut

router = APIRouter(prefix="/system", tags=["system"])


@router.get("/status", response_model=SystemStatusOut)
async def get_system_status(request: Request) -> SystemStatusOut:
    service = getattr(request.app.state, "gemini_service", None)
    if service is None:
        return SystemStatusOut(
            ai=AiStatusOut(
                state="degraded",
                since=None,
                last_error_kind="not_configured",
            )
        )
    return SystemStatusOut(ai=AiStatusOut(**service.get_status()))

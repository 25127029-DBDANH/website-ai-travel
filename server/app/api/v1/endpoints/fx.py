"""FastAPI endpoint for VND foreign-exchange rates."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request

from app.schemas.fx import FxRatesResponse
from app.services.fx_service import FxService

router = APIRouter(prefix="/fx", tags=["fx"])

_default_fx_service = FxService()


def get_fx_service(request: Request) -> FxService:
    state_service = getattr(request.app.state, "fx_service", None)
    return state_service if isinstance(state_service, FxService) else _default_fx_service


FxServiceDep = Annotated[FxService, Depends(get_fx_service)]


@router.get(
    "/rates",
    response_model=FxRatesResponse,
    summary="Lấy tỷ giá ngoại tệ theo VND (cache 24h)",
)
async def get_fx_rates(service: FxServiceDep) -> FxRatesResponse:
    return await service.get_rates()

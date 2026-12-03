"""FastAPI endpoints for geocoding (Photon) and road routing (OSRM)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status

from app.core.request_ip import _client_ip
from app.schemas.geo import (
    SOUTH_VN_LAT_MAX,
    SOUTH_VN_LAT_MIN,
    SOUTH_VN_LNG_MAX,
    SOUTH_VN_LNG_MIN,
    GeoLocationOut,
    GeoRouteRequest,
    GeoRouteResponse,
    GeoSearchResponse,
)
from app.services.geo_service import GEO_IP_LIMIT, GeoService, check_geo_ip_rate_limit

router = APIRouter(
    prefix="/geo",
    tags=["geo"],
    responses={429: {"description": "GEO_RATE_LIMITED (tối đa 30 request/phút theo IP)"}},
)

_default_geo_service = GeoService()


def get_geo_service(request: Request) -> GeoService:
    state_service = getattr(request.app.state, "geo_service", None)
    return state_service if isinstance(state_service, GeoService) else _default_geo_service


async def enforce_geo_rate_limit(request: Request, response: Response) -> None:
    allowed, remaining, retry_after = check_geo_ip_rate_limit(_client_ip(request))
    response.headers["X-RateLimit-Limit"] = str(GEO_IP_LIMIT)
    response.headers["X-RateLimit-Remaining"] = str(remaining)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="GEO_RATE_LIMITED",
            headers={
                "Retry-After": str(retry_after),
                "X-RateLimit-Limit": str(GEO_IP_LIMIT),
                "X-RateLimit-Remaining": "0",
            },
        )


GeoServiceDep = Annotated[GeoService, Depends(get_geo_service)]


@router.get(
    "/search",
    response_model=GeoSearchResponse,
    dependencies=[Depends(enforce_geo_rate_limit)],
    summary="Gợi ý địa chỉ tại TP.HCM (Photon)",
)
async def geo_search(
    service: GeoServiceDep,
    q: str = Query(
        ..., min_length=3, max_length=200, description="Từ khoá địa chỉ (tối thiểu 3 ký tự)"
    ),
    limit: int = Query(5, ge=1, le=8, description="Số kết quả tối đa (1..8)"),
    lang: str = Query("vi", min_length=2, max_length=10, description="Mã ngôn ngữ (mặc định vi)"),
) -> GeoSearchResponse:
    if len(q.strip()) < 3:
        raise HTTPException(
            status_code=422,
            detail="Query q must contain at least 3 non-whitespace characters.",
        )
    return await service.search(q, limit=limit, lang=lang)


@router.get(
    "/reverse",
    response_model=GeoLocationOut,
    dependencies=[Depends(enforce_geo_rate_limit)],
    summary="Tra ngược địa chỉ từ toạ độ (Photon)",
)
async def geo_reverse(
    service: GeoServiceDep,
    lat: float = Query(
        ...,
        ge=SOUTH_VN_LAT_MIN,
        le=SOUTH_VN_LAT_MAX,
        allow_inf_nan=False,
        description="Vĩ độ vùng phía Nam VN (8..12)",
    ),
    lng: float = Query(
        ...,
        ge=SOUTH_VN_LNG_MIN,
        le=SOUTH_VN_LNG_MAX,
        allow_inf_nan=False,
        description="Kinh độ vùng phía Nam VN (104..108)",
    ),
) -> GeoLocationOut:
    return await service.reverse(lat, lng)


@router.post(
    "/route",
    response_model=GeoRouteResponse,
    dependencies=[Depends(enforce_geo_rate_limit)],
    summary="Tính đường đi thật qua các điểm (OSRM)",
)
async def geo_route(
    payload: GeoRouteRequest,
    service: GeoServiceDep,
) -> GeoRouteResponse:
    return await service.route(payload.points, payload.mode)

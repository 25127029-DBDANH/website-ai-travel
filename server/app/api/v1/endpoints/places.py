"""
places.py — FastAPI router for Places API endpoints.
Author  : Ngô Tấn Đạt (Member 3 — Places & Interactive Map)

Endpoints:
    GET  /api/v1/places/search          — search & filter places
    GET  /api/v1/places/stats           — catalog counts for the landing page (T-221)
    GET  /api/v1/places/{place_id}      — get place detail from the local catalog
    GET  /api/v1/places/nearby          — find nearby places (for Swap feature)
"""

from __future__ import annotations

from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db_readonly
from app.services.catalog_cache import catalog_json
from app.services.place_descriptions import with_descriptions
from app.services.places_service import (
    active_districts,
    catalog_stats,
    count_activity_availability,
    count_interest_matches,
    get_nearby_places,
    get_place_by_id,
    search_places_with_count,
)

router = APIRouter(prefix="/places", tags=["Places"])

# ---------------------------------------------------------------------------
# Dependency alias
# ---------------------------------------------------------------------------
# Every endpoint here only reads, so none pays for a COMMIT round-trip (T-221).
DBSession = Annotated[AsyncSession, Depends(get_db_readonly)]


# ---------------------------------------------------------------------------
# GET /api/v1/places/search
# ---------------------------------------------------------------------------
@router.get("/search", summary="Tìm kiếm địa điểm TP.HCM")
async def search_places_endpoint(
    request: Request,
    db: DBSession,
    q: Optional[str] = Query(None, description="Từ khoá tìm kiếm (tên địa điểm / mô tả)"),
    district: Optional[str] = Query(None, description='Lọc theo quận/huyện, vd: "Quận 1"'),
    category: Optional[str] = Query(
        None,
        description="Loại địa điểm: attraction | food | culture | shopping | park | entertainment",
    ),
    is_indoor: Optional[bool] = Query(None, description="Lọc địa điểm trong nhà (True/False)"),
    limit: int = Query(20, ge=1, le=100, description="Số kết quả tối đa mỗi trang"),
    offset: int = Query(0, ge=0, description="Vị trí bắt đầu phân trang"),
):
    """
    Tìm kiếm địa điểm TP.HCM với các bộ lọc linh hoạt.

    - **q**: từ khoá tự do (tên, địa chỉ, tag)
    - **district**: lọc theo quận/huyện
    - **category**: lọc theo loại địa điểm
    - **is_indoor**: `true` = trong nhà (bảo tàng, mall…), `false` = ngoài trời
    """

    async def produce() -> dict:
        places, total = await search_places_with_count(
            db,
            q=q,
            district=district,
            category=category,
            is_indoor=is_indoor,
            limit=limit,
            offset=offset,
        )
        return {"total": total, "results": [with_descriptions(p, id_field="id") for p in places]}

    return await catalog_json(request, produce)


# ---------------------------------------------------------------------------
# GET /api/v1/places/stats — one light request instead of paging the whole catalog
# ---------------------------------------------------------------------------
class CatalogStats(BaseModel):
    total: int
    districts: dict[str, int]
    categories: dict[str, int]
    food_cafe_count: int
    cheap_food_count: int


@router.get("/stats", response_model=CatalogStats, summary="Số liệu catalog cho trang chủ")
async def places_stats(request: Request, db: DBSession):
    """Tổng số điểm, số điểm theo quận/loại, số quán ăn + cà phê và số quán ≤ 100.000 ₫."""
    return await catalog_json(request, lambda: catalog_stats(db))


# ---------------------------------------------------------------------------
# GET /api/v1/places/nearby  (must come BEFORE /{place_id} to avoid conflict)
# ---------------------------------------------------------------------------
@router.get("/nearby", summary="Tìm địa điểm lân cận trong bán kính")
async def get_nearby_places_endpoint(
    db: DBSession,
    lat: float = Query(..., description="Vĩ độ trung tâm"),
    lng: float = Query(..., description="Kinh độ trung tâm"),
    radius_km: float = Query(2.0, ge=0.1, le=20.0, description="Bán kính tìm kiếm (km)"),
    category: Optional[str] = Query(None, description="Lọc theo loại địa điểm"),
    is_indoor: Optional[bool] = Query(None, description="Lọc trong nhà / ngoài trời"),
    limit: int = Query(10, ge=1, le=50),
):
    """
    Tìm địa điểm lân cận dựa trên toạ độ GPS và bán kính.
    Phục vụ tính năng **Đổi địa điểm (Swap Place)** — gợi ý 2-3 điểm tương đương.
    """
    places = await get_nearby_places(
        db,
        latitude=lat,
        longitude=lng,
        radius_km=radius_km,
        category=category,
        is_indoor=is_indoor,
        limit=limit,
    )
    return {"total": len(places), "results": [with_descriptions(p, id_field="id") for p in places]}


class DistrictCount(BaseModel):
    district: str
    count: int


@router.get(
    "/districts", response_model=list[DistrictCount], summary="Quận có địa điểm đang hoạt động"
)
async def list_districts(request: Request, db: DBSession):
    return await catalog_json(request, lambda: active_districts(db))


@router.get("/match-count", summary="Đếm địa điểm theo sở thích và quận")
async def match_count(
    db: DBSession,
    interests: str = Query("", description="Các mã sở thích, phân cách bằng dấu phẩy"),
    districts: str = Query("", description="Các quận, phân cách bằng dấu phẩy"),
):
    return await count_interest_matches(
        db,
        interests=[key.strip() for key in interests.split(",") if key.strip()],
        districts=[name.strip() for name in districts.split(",") if name.strip()],
    )


class SessionCounts(BaseModel):
    morning: int
    afternoon: int
    evening: int


class ActivityAvailability(BaseModel):
    kinds: dict[str, SessionCounts]


@router.get(
    "/activity-availability",
    response_model=ActivityAvailability,
    summary="Đếm địa điểm theo loại hoạt động và buổi",
)
async def activity_availability(
    request: Request,
    db: DBSession,
    districts: str = Query("", description="Các quận, phân cách bằng dấu phẩy; rỗng = cả TP"),
):
    """Số điểm mỗi loại hoạt động (8 loại, trừ `any`) theo buổi sáng/chiều/tối (T-206)."""
    wanted = [name.strip() for name in districts.split(",") if name.strip()]
    return await catalog_json(request, lambda: count_activity_availability(db, districts=wanted))


# ---------------------------------------------------------------------------
# GET /api/v1/places/{place_id}  (must come AFTER static routes like /search and /nearby)
# ---------------------------------------------------------------------------
@router.get("/{place_id}", summary="Chi tiết một địa điểm")
async def get_place_detail(place_id: str, request: Request, db: DBSession):
    """Trả về thông tin chi tiết của một địa điểm trong catalog TP.HCM."""

    async def produce() -> dict:
        place = await get_place_by_id(db, place_id)
        if not place:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Không tìm thấy địa điểm với id={place_id}",
            )
        return with_descriptions(place, id_field="id")

    return await catalog_json(request, produce)

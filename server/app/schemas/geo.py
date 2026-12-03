"""Pydantic schemas for geocoding (Photon) and road routing (OSRM)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

SOUTH_VN_LAT_MIN = 8.0
SOUTH_VN_LAT_MAX = 12.0
SOUTH_VN_LNG_MIN = 104.0
SOUTH_VN_LNG_MAX = 108.0

RouteMode = Literal["walk", "grab_bike", "grab_car", "public", "self_drive"]


class GeoLocationOut(BaseModel):
    label: str
    street: str | None = None
    housenumber: str | None = None
    ward: str | None = None
    district: str | None = None
    city: str | None = None
    lat: float
    lng: float


class GeoSearchResponse(BaseModel):
    results: list[GeoLocationOut]


class RoutePointIn(BaseModel):
    lat: float = Field(ge=-90.0, le=90.0, allow_inf_nan=False)
    lng: float = Field(ge=-180.0, le=180.0, allow_inf_nan=False)


class GeoRouteRequest(BaseModel):
    points: list[RoutePointIn] = Field(min_length=2, max_length=25)
    mode: RouteMode = "grab_bike"


class RouteLegOut(BaseModel):
    distance_km: float
    duration_min: float
    geometry: list[list[float]]


class GeoRouteResponse(BaseModel):
    legs: list[RouteLegOut]
    source: Literal["osrm", "straight"]

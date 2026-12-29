from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.services.weather import VN, cache, days

router = APIRouter(tags=["weather"])


class WeatherInterval(BaseModel):
    start: datetime
    end: datetime
    hours: Literal[1, 6]
    rain_mm: float
    raining: bool
    temperature_c: float | None


class WeatherDay(BaseModel):
    date: date
    available: bool
    periods: dict[str, list[WeatherInterval]]


class WeatherForecast(BaseModel):
    source: str
    license: str
    updated_at: datetime | None
    stale: bool
    days: list[WeatherDay]


@router.get("/weather", response_model=WeatherForecast)
async def weather(start_date: date, end_date: date):
    """Inclusive Vietnam dates, up to 31 days. Rain totals refer to whole source intervals.

    An interval shared by two periods has the same start and end in both.
    Empty lists indicate missing data. Temperature is measured at interval start.
    """
    if not timedelta(0) <= end_date - start_date < timedelta(days=31):
        raise HTTPException(422, "Expected 1 to 31 days")
    snapshot, stale = await cache.read()
    updated, blocks = snapshot or (None, [])
    return dict(
        source="MET Norway",
        license="CC BY 4.0",
        updated_at=updated,
        stale=stale,
        days=days(start_date, end_date, blocks, datetime.now(VN).date()),
    )

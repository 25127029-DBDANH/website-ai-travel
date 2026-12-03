"""Pydantic schemas for foreign exchange rates (VND base)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel


class FxRatesResponse(BaseModel):
    base: Literal["VND"] = "VND"
    rates: dict[str, float]
    updated_at: str
    source: Literal["live", "fallback"]

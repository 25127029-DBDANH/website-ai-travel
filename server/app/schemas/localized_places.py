"""Public output schemas, independent of the models used in provider calls."""

from pydantic import Field

from app.schemas.ai import (
    ItineraryItemResponse,
    TripGenerationResponse,
)


class LocalizedStop(ItineraryItemResponse):
    description_i18n: dict[str, str] | None = Field(None, exclude_if=lambda v: v is None)


class LocalizedItinerary(TripGenerationResponse):
    itinerary_items: list[LocalizedStop]

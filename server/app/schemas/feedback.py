from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator

Issue = Literal["closed_place", "wrong_price", "too_far", "bad_match", "slow", "other"]
Kind = Literal["general", "trip"]
Status = Literal["new", "reviewed", "resolved"]


class FeedbackInput(BaseModel):
    kind: Kind
    rating: int | None = Field(None, ge=1, le=5, strict=True)
    issues: list[Issue] = Field(default_factory=list, max_length=6)
    would_reuse: Literal["yes", "maybe", "no"] | None = None
    other_detail: str | None = Field(None, max_length=300)
    comment: str = Field("", max_length=1000)
    trip_id: str | None = Field(None, min_length=1, max_length=32)
    page: str | None = Field(None, max_length=200)
    lang: str | None = Field(None, max_length=16)
    app_commit: str | None = Field(None, max_length=64)

    @model_validator(mode="after")
    def validate_trip(self):
        if self.other_detail is not None and "other" not in self.issues:
            raise ValueError("other_detail requires the other issue")
        if self.kind == "trip" and self.rating is None:
            raise ValueError("Trip feedback requires a rating")
        return self


class FeedbackRecord(FeedbackInput):
    id: str
    created_at: datetime
    user_id: str | None
    status: Status
    admin_note: str | None


class FeedbackPatch(BaseModel):
    status: Status | None = None
    admin_note: str | None = Field(None, max_length=4000)

    @model_validator(mode="after")
    def validate_changes(self):
        if not self.model_fields_set or ("status" in self.model_fields_set and self.status is None):
            raise ValueError("Expected a status or admin note")
        return self


class FeedbackSummary(BaseModel):
    total: int
    average_rating: float | None
    distribution: dict[int, int]
    reuse_rate: float | None = Field(
        description="Yes responses divided by all non-empty reuse responses."
    )
    issues: dict[str, int]


class FeedbackUpdateResult(BaseModel):
    id: str
    status: Status
    admin_note: str | None

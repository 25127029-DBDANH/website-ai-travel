"""Pydantic-validated subscription plans loader backed by core/data/plans.json."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field, ValidationError, model_validator

PlanCode = Literal["free", "plus", "pro"]
BillingCycle = Literal["trip_pass", "monthly", "yearly"]

REQUIRED_PLAN_CODES: frozenset[str] = frozenset({"free", "plus", "pro"})
PLAN_TIER_ORDER: tuple[str, ...] = ("free", "plus", "pro")
DEFAULT_PLANS_PATH: Path = Path(__file__).resolve().parent / "data" / "plans.json"


class PlanPrice(BaseModel):
    """Single billing cycle price definition for a plan."""

    amount_vnd: int = Field(ge=0)
    duration_days: int = Field(gt=0)


class PlanLimits(BaseModel):
    """Quantitative usage limits for a plan (None means unlimited)."""

    ai_trips_per_month: int | None = Field(default=None, ge=0)
    max_days: int = Field(ge=1, le=365)
    swaps_per_trip: int | None = Field(default=None, ge=0)
    saved_trips: int | None = Field(default=None, ge=0)


class PlanFeatures(BaseModel):
    """Boolean and quota feature flags enabled by a plan."""

    adaptive_rain_budget: bool
    pdf_export: bool
    offline: bool
    group_trips: bool
    ai_chat_quota: int | None = Field(default=None, ge=0)
    no_ads: bool
    share_without_badge: bool


class PlanDefinition(BaseModel):
    """Complete definition of a subscription tier."""

    code: str = Field(min_length=1, max_length=20)
    name_vi: str = Field(min_length=1, max_length=100)
    name_en: str = Field(min_length=1, max_length=100)
    tagline_vi: str = Field(min_length=1, max_length=240)
    tagline_en: str = Field(min_length=1, max_length=240)
    prices: dict[BillingCycle, PlanPrice] = Field(default_factory=dict)
    max_members: int = Field(ge=1)
    limits: PlanLimits
    features: PlanFeatures


class PlansConfig(BaseModel):
    """Validated collection of all configured plans."""

    plans: list[PlanDefinition] = Field(min_length=1)

    @model_validator(mode="after")
    def _validate_required_plans_and_prices(self) -> PlansConfig:
        seen: set[str] = set()
        by_code: dict[str, PlanDefinition] = {}
        for plan in self.plans:
            if plan.code in seen:
                raise ValueError(f"Duplicate plan code in plans.json: {plan.code!r}")
            seen.add(plan.code)
            by_code[plan.code] = plan

        missing = sorted(REQUIRED_PLAN_CODES - seen)
        if missing:
            raise ValueError(f"Missing required plan(s) in plans.json: {', '.join(missing)}")

        for paid_code in ("plus", "pro"):
            paid_plan = by_code[paid_code]
            if not paid_plan.prices:
                raise ValueError(
                    f"Paid plan {paid_code!r} must define at least one billing price."
                )
            for cycle, price in paid_plan.prices.items():
                if price.amount_vnd <= 0:
                    raise ValueError(
                        f"Paid plan {paid_code!r} billing {cycle!r} must have amount_vnd > 0."
                    )

        return self

    def by_code(self) -> dict[str, PlanDefinition]:
        return {plan.code: plan for plan in self.plans}

    def get(self, code: str) -> PlanDefinition:
        mapping = self.by_code()
        if code not in mapping:
            raise KeyError(f"Unknown plan code: {code!r}")
        return mapping[code]


_cached_plans: PlansConfig | None = None


def clear_plans_cache() -> None:
    """Clear the cached default plans configuration."""
    global _cached_plans
    _cached_plans = None


def load_plans_config(path: Path | None = None, *, reload: bool = False) -> PlansConfig:
    """Load and validate plans.json using Pydantic; raises clear errors on failure."""
    global _cached_plans
    if path is None and not reload and _cached_plans is not None:
        return _cached_plans

    target = path or DEFAULT_PLANS_PATH
    if not target.is_file():
        raise FileNotFoundError(f"Plans configuration file not found: {target}")

    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid JSON in plans configuration {target}: {exc}") from exc

    try:
        config = PlansConfig.model_validate(raw)
    except ValidationError as exc:
        raise ValueError(f"Invalid plans configuration in {target}: {exc}") from exc

    if path is None:
        _cached_plans = config
    return config


def get_plans_config() -> PlansConfig:
    """Return the cached default plans configuration, loading it lazily if needed."""
    return load_plans_config()

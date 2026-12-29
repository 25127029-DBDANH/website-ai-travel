"""
models.py — Unified SQLAlchemy ORM models (compatible with SQLite & PostgreSQL).
Authors :
  - Đỗ Nguyễn An Khang (Backend Lead & Auth Service): User, Trip
  - Ngô Tấn Đạt (Database & Data Engineer): Place, PlaceCache

Tables created by Base.metadata.create_all():
  users, password_reset_tokens, trips, places, places_cache,
  place_types, cuisines, dishes, place_dishes,
  notifications, notification_reads, subscriptions, payments, usage_counters,
  place_exposures, app_meta
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta
from uuid import uuid4

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    false,
    func,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app.core.admin_access import is_admin
from app.utils.time import utc_now


def _new_id() -> str:
    return uuid.uuid4().hex


def _uuid() -> str:
    return str(uuid4())


class Base(DeclarativeBase):
    pass


# ---------------------------------------------------------------------------
# TABLE: users  (Đỗ Nguyễn An Khang — Auth Service)
# ---------------------------------------------------------------------------
class User(Base):
    __tablename__ = "users"

    id = Column(String(32), primary_key=True, default=_new_id)
    username = Column(String(60), unique=True, nullable=False, index=True)
    email = Column(String(254), nullable=True, index=True)
    pending_email = Column(String(254), nullable=True)
    email_verified = Column(Boolean, nullable=False, default=False, server_default=false())
    google_sub = Column(String(64), nullable=True, unique=True, index=True)
    hashed_password = Column(Text, nullable=False)
    password_changed_at = Column(DateTime)
    recovery_code_hash = Column(Text)
    full_name = Column(String(120), nullable=True)
    avatar_url = Column(Text, nullable=True)
    ban_reason = Column(String(300))
    banned_at = Column(DateTime)
    is_active = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime, nullable=False, default=utc_now)
    updated_at = Column(DateTime, nullable=False, default=utc_now)

    __table_args__ = (
        Index("uq_users_email_lower", func.lower(email), unique=True),
        Index("uq_users_username_lower", func.lower(username), unique=True),
    )

    @property
    def is_admin(self) -> bool:
        return is_admin(self)

    @property
    def has_password(self) -> bool:
        from app.core.security import is_usable_password

        return is_usable_password(self.hashed_password)

    @property
    def has_recovery_code(self) -> bool:
        return bool(self.recovery_code_hash)


class PasswordResetToken(Base):
    __tablename__ = "password_reset_tokens"
    __table_args__ = (CheckConstraint("purpose IN ('reset', 'email_verify')"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    purpose: Mapped[str] = mapped_column(String(12))
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    used_at: Mapped[datetime | None] = mapped_column(DateTime)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now)


# ---------------------------------------------------------------------------
# TABLE: trips  (Đỗ Nguyễn An Khang — Trip CRUD Service)
# ---------------------------------------------------------------------------
class Trip(Base):
    __tablename__ = "trips"
    __table_args__ = (
        CheckConstraint(
            "user_id IS NOT NULL OR session_id IS NOT NULL",
            name="ck_trips_owner_required",
        ),
    )

    id = Column(String(32), primary_key=True, default=_new_id)
    user_id = Column(
        String(32),
        ForeignKey("users.id", ondelete="CASCADE", name="fk_trips_user_id"),
        nullable=True,
        index=True,
    )
    session_id = Column(String(36), nullable=True, index=True)
    title = Column(String(200), nullable=False)
    days = Column(Integer, nullable=False, default=1)
    budget = Column(Integer, nullable=False, default=5000000)
    total_estimated = Column(Integer, nullable=False, default=0)
    place_count = Column(Integer, nullable=False, default=0)
    places_per_day = Column(Integer, nullable=False, default=4)
    companion = Column(String(20), nullable=False, default="group")
    member_count = Column(Integer, nullable=False, default=4)
    transport_mode = Column(String(20), nullable=False, default="grab_bike")
    start_time = Column(String(10), nullable=False, default="08:00")
    end_time = Column(String(10), nullable=False, default="21:30")
    start_location = Column(String(200), nullable=False, default="Quận 1, TP. Hồ Chí Minh")
    start_lat = Column(Float, nullable=True)
    start_lng = Column(Float, nullable=True)
    preferences = Column(Text, nullable=False, default="[]")  # JSON array string
    special_notes = Column(Text, nullable=True)
    status = Column(String(20), nullable=False, default="completed")
    share_token = Column(String(64), unique=True, nullable=True, index=True)
    cover_photo = Column(Text, nullable=True)
    cover_place_name = Column(String(200), nullable=True)
    travel_date = Column(String(10), nullable=True, index=True)
    ai_source = Column(Text, nullable=True)
    itinerary_json = Column(Text, nullable=False, default="[]")
    # T-212: Smart Swap options prefetched for each stop (place ids + reasons, JSON).
    swap_options_json = Column(Text, nullable=True)
    created_at = Column(DateTime, nullable=False, default=utc_now)
    updated_at = Column(DateTime, nullable=False, default=utc_now)
    # T-218: per-trip companion data (expenses, day anchors, packing). Kept out of
    # itinerary_json so a full itinerary PUT can never overwrite it.
    companion_json = Column(Text, nullable=True)


# ---------------------------------------------------------------------------
# TABLE: places  (Ngô Tấn Đạt — Places & Interactive Map)
# ---------------------------------------------------------------------------
class Place(Base):
    """
    Represents a real HCMC location (tourist spot, restaurant, café, etc.).

    Field notes:
      tags       : JSON array string  e.g. '["check-in", "ẩm thực"]'
      open_time  : 'HH:MM' string     e.g. '08:00'
      close_time : 'HH:MM' string     e.g. '22:00'
      is_indoor  : True → indoor (museum, mall, restaurant…)
                   False → outdoor (park, street, landmark…)
    """

    __tablename__ = "places"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    name_vi: Mapped[str | None] = mapped_column(String(200))
    name_en: Mapped[str | None] = mapped_column(String(200))
    address: Mapped[str] = mapped_column(Text, nullable=False)
    district: Mapped[str] = mapped_column(String(60), nullable=False, index=True)
    latitude: Mapped[float] = mapped_column(Float, nullable=False)
    longitude: Mapped[float] = mapped_column(Float, nullable=False)
    category: Mapped[str] = mapped_column(String(60), nullable=False, index=True)
    is_indoor: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, index=True)
    open_time: Mapped[str | None] = mapped_column(String(10))
    close_time: Mapped[str | None] = mapped_column(String(10))
    hours_text: Mapped[str | None] = mapped_column(Text)
    entry_fee_vnd: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    average_rating: Mapped[float | None] = mapped_column(Float)
    google_place_id: Mapped[str | None] = mapped_column(String(100))
    photo_url: Mapped[str | None] = mapped_column(Text)
    photo_is_generic: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    source_url: Mapped[str | None] = mapped_column(Text)
    photo_source_url: Mapped[str | None] = mapped_column(Text)
    photos: Mapped[str | None] = mapped_column(Text, default="[]")
    price_tier: Mapped[str | None] = mapped_column(String(16))
    price_text: Mapped[str | None] = mapped_column(Text)
    verified_at: Mapped[str | None] = mapped_column(String(10))
    description: Mapped[str | None] = mapped_column(Text)
    tags: Mapped[str] = mapped_column(Text, default="[]")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now)
    # Taxonomy (T-167): codes from app/db/taxonomy.json, NULL until a place is labelled.
    type_code: Mapped[str | None] = mapped_column(String(40), index=True)
    cuisine_code: Mapped[str | None] = mapped_column(String(40))
    brand: Mapped[str | None] = mapped_column(String(120))
    duration_min: Mapped[int | None] = mapped_column(Integer)
    group_key: Mapped[str | None] = mapped_column(String(200), index=True)
    meal_roles: Mapped[str | None] = mapped_column(Text)  # JSON array string, like tags
    best_times: Mapped[str | None] = mapped_column(Text)  # JSON array string, like tags

    @staticmethod
    def _json_list_or_none(value: str | None) -> list[str] | None:
        if value is None:
            return None
        try:
            parsed = json.loads(value)
        except (json.JSONDecodeError, TypeError):
            return None
        return parsed if isinstance(parsed, list) else None

    def tags_list(self) -> list[str]:
        """Deserialise the JSON tags field."""
        try:
            return json.loads(self.tags or "[]")
        except (json.JSONDecodeError, TypeError):
            return []

    def photos_list(self) -> list[dict[str, str | None]]:
        """Deserialise the JSON photos array with backward compatibility for legacy single photo."""
        items: list[dict[str, str | None]] = []
        raw_photos = self.photos
        if isinstance(raw_photos, str) and raw_photos.strip():
            try:
                parsed = json.loads(raw_photos)
            except (json.JSONDecodeError, TypeError):
                parsed = []
            if isinstance(parsed, list):
                for entry in parsed:
                    if not isinstance(entry, dict):
                        continue
                    raw_url = entry.get("url")
                    if not isinstance(raw_url, str) or not raw_url.strip():
                        continue
                    raw_source = entry.get("source")
                    source = (
                        raw_source.strip()
                        if isinstance(raw_source, str) and raw_source.strip()
                        else "Google Maps"
                    )
                    raw_source_url = entry.get("source_url")
                    source_url = (
                        raw_source_url.strip()
                        if isinstance(raw_source_url, str) and raw_source_url.strip()
                        else None
                    )
                    item: dict[str, str | None] = {
                        "url": raw_url.strip(),
                        "source": source,
                        "source_url": source_url,
                    }
                    for extra_key in ("author", "license", "license_url"):
                        raw_val = entry.get(extra_key)
                        if isinstance(raw_val, str) and raw_val.strip():
                            item[extra_key] = raw_val.strip()
                    items.append(item)

        if items:
            return items

        if (
            isinstance(self.photo_url, str)
            and self.photo_url.strip()
            and isinstance(self.photo_source_url, str)
            and self.photo_source_url.strip()
        ):
            return [
                {
                    "url": self.photo_url.strip(),
                    "source": "Google Maps",
                    "source_url": self.photo_source_url.strip(),
                }
            ]

        return []

    def to_dict(self) -> dict:
        photos_items = self.photos_list()
        photo = photos_items[0] if photos_items else None
        return {
            "id": self.id,
            "name": self.name,
            "name_vi": self.name_vi,
            "name_en": self.name_en or self.name,
            "address": self.address,
            "district": self.district,
            "latitude": self.latitude,
            "longitude": self.longitude,
            "category": self.category,
            "is_indoor": self.is_indoor,
            "open_time": self.open_time,
            "close_time": self.close_time,
            "opening_hours": (self.hours_text or "").splitlines(),
            "entry_fee_vnd": self.entry_fee_vnd,
            "price_tier": self.price_tier,
            "price_text": self.price_text,
            "average_rating": self.average_rating,
            "google_place_id": self.google_place_id,
            "photo_url": self.photo_url,
            "photo_is_generic": self.photo_is_generic,
            "source_url": self.source_url,
            "verified_at": self.verified_at,
            "photo": photo,
            "photos": photos_items,
            "description": self.description,
            "tags": self.tags_list(),
            "is_active": self.is_active,
            "type_code": self.type_code,
            "cuisine_code": self.cuisine_code,
            "brand": self.brand,
            "duration_min": self.duration_min,
            "group_key": self.group_key,
            "meal_roles": self._json_list_or_none(self.meal_roles),
            "best_times": self._json_list_or_none(self.best_times),
        }


# ---------------------------------------------------------------------------
# TABLES: place_types, cuisines, dishes, place_dishes  (taxonomy, T-167)
# Seeded from app/db/taxonomy.json by seed_taxonomy() in app/db/hcmc_data.py.
# ---------------------------------------------------------------------------
class PlaceType(Base):
    __tablename__ = "place_types"

    code: Mapped[str] = mapped_column(String(40), primary_key=True)
    parent_code: Mapped[str | None] = mapped_column(ForeignKey("place_types.code"))
    name_vi: Mapped[str] = mapped_column(String(120), nullable=False)
    name_en: Mapped[str] = mapped_column(String(120), nullable=False)
    legacy_category: Mapped[str | None] = mapped_column(String(60))
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)


class Cuisine(Base):
    __tablename__ = "cuisines"

    code: Mapped[str] = mapped_column(String(40), primary_key=True)
    parent_code: Mapped[str | None] = mapped_column(ForeignKey("cuisines.code"))
    name_vi: Mapped[str] = mapped_column(String(120), nullable=False)
    name_en: Mapped[str] = mapped_column(String(120), nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)


class Dish(Base):
    __tablename__ = "dishes"

    code: Mapped[str] = mapped_column(String(40), primary_key=True)
    cuisine_code: Mapped[str | None] = mapped_column(ForeignKey("cuisines.code"))
    name_vi: Mapped[str] = mapped_column(String(120), nullable=False)
    name_en: Mapped[str] = mapped_column(String(120), nullable=False)
    meal_roles: Mapped[str] = mapped_column(Text, default="[]", nullable=False)  # JSON array
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)


class PlaceDish(Base):
    __tablename__ = "place_dishes"

    place_id: Mapped[str] = mapped_column(
        ForeignKey("places.id", ondelete="CASCADE"), primary_key=True
    )
    dish_code: Mapped[str] = mapped_column(ForeignKey("dishes.code"), primary_key=True, index=True)


# ---------------------------------------------------------------------------
# TABLE: places_cache  (Ngô Tấn Đạt — 7-day TTL Cache)
# Không còn dùng từ #59, giữ bảng để tương thích DB cũ
# ---------------------------------------------------------------------------
class PlaceCache(Base):
    __tablename__ = "places_cache"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    place_id: Mapped[str] = mapped_column(String(100), unique=True, index=True, nullable=False)
    data_json: Mapped[str] = mapped_column(Text, nullable=False)
    cached_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)

    @classmethod
    def create_entry(cls, place_id: str, data: dict, ttl_days: int = 7) -> PlaceCache:
        now = utc_now()
        return cls(
            place_id=place_id,
            data_json=json.dumps(data, ensure_ascii=False),
            cached_at=now,
            expires_at=now + timedelta(days=ttl_days),
        )

    def is_expired(self) -> bool:
        expires_at = (
            self.expires_at.replace(tzinfo=None)
            if self.expires_at.tzinfo is not None
            else self.expires_at
        )
        return utc_now() > expires_at

    def to_data(self) -> dict:
        try:
            return json.loads(self.data_json)
        except (json.JSONDecodeError, TypeError):
            return {}


# ---------------------------------------------------------------------------
# TABLE: notifications & notification_reads
# ---------------------------------------------------------------------------
class NotificationSend(Base):
    __tablename__ = "notification_sends"
    __table_args__ = (UniqueConstraint("sender_id", "request_key"),)

    id = Column(String(32), primary_key=True, default=_new_id)
    sender_id = Column(String(32), nullable=False)
    request_key = Column(String(36), nullable=False)
    fingerprint = Column(String(64), nullable=False)
    mode = Column(String(10), nullable=False)
    keyword = Column(String(254))
    title = Column(String(200), nullable=False)
    body = Column(Text, nullable=False)
    link = Column(String(500))
    recipient_count = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, nullable=False, default=utc_now)
    deleted_at = Column(DateTime)


class Notification(Base):
    __tablename__ = "notifications"
    __table_args__ = (
        CheckConstraint("audience IN ('user', 'broadcast')", name="ck_notifications_audience"),
        UniqueConstraint("recipient_key", "dedupe_key", name="uq_notifications_recipient_dedupe"),
        Index("ix_notifications_recipient_created", "recipient_key", "created_at"),
        Index("ix_notifications_audience_created", "audience", "created_at"),
    )

    id = Column(String(32), primary_key=True, default=_new_id)
    user_id = Column(String(32), nullable=True, index=True)
    session_id = Column(String(36), nullable=True, index=True)
    send_id = Column(String(32), ForeignKey("notification_sends.id"), index=True)
    recipient_key = Column(String(80), nullable=False, index=True)
    audience = Column(String(16), nullable=False, default="user")
    type = Column(String(48), nullable=False, index=True)
    title = Column(String(200), nullable=False)
    body = Column(Text, nullable=False)
    link = Column(String(500), nullable=True)
    meta = Column(Text, nullable=False, default="{}")
    read_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, nullable=False, default=utc_now, index=True)
    dedupe_key = Column(String(160), nullable=True)


class NotificationRead(Base):
    __tablename__ = "notification_reads"
    __table_args__ = (
        UniqueConstraint(
            "notification_id",
            "recipient_key",
            name="uq_notification_reads_notif_recipient",
        ),
    )

    id = Column(String(32), primary_key=True, default=_new_id)
    notification_id = Column(
        String(32),
        ForeignKey("notifications.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    recipient_key = Column(String(80), nullable=False, index=True)
    read_at = Column(DateTime, nullable=False, default=utc_now)


# ---------------------------------------------------------------------------
# TABLE: subscriptions, payments, usage_counters  (Billing & Entitlements)
# ---------------------------------------------------------------------------
class Subscription(Base):
    __tablename__ = "subscriptions"
    __table_args__ = (
        CheckConstraint("plan_code IN ('free', 'plus', 'pro')", name="ck_subscriptions_plan_code"),
        CheckConstraint(
            "status IN ('active', 'expired', 'canceled')",
            name="ck_subscriptions_status",
        ),
        Index("ix_subscriptions_user_status_expires", "user_id", "status", "expires_at"),
    )

    id = Column(String(32), primary_key=True, default=_new_id)
    user_id = Column(
        String(32),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    plan_code = Column(String(20), nullable=False)
    status = Column(String(20), nullable=False, default="active")
    started_at = Column(DateTime, nullable=False, default=utc_now)
    expires_at = Column(DateTime, nullable=False)
    payment_id = Column(String(32), nullable=True, index=True)
    created_at = Column(DateTime, nullable=False, default=utc_now)
    updated_at = Column(DateTime, nullable=False, default=utc_now)


class Payment(Base):
    __tablename__ = "payments"
    __table_args__ = (
        CheckConstraint(
            "billing IN ('trip_pass', 'monthly', 'yearly')",
            name="ck_payments_billing",
        ),
        CheckConstraint(
            "status IN ('pending', 'paid', 'failed')",
            name="ck_payments_status",
        ),
        CheckConstraint("amount_vnd >= 0", name="ck_payments_amount_non_negative"),
        Index("ix_payments_user_created", "user_id", "created_at"),
    )

    id = Column(String(32), primary_key=True, default=_new_id)
    user_id = Column(
        String(32),
        ForeignKey("users.id", ondelete="SET NULL", name="fk_payments_user_id"),
        nullable=True,
        index=True,
    )
    plan_code = Column(String(20), nullable=False)
    billing = Column(String(20), nullable=False)
    amount_vnd = Column(Integer, nullable=False)
    provider = Column(String(32), nullable=False)
    status = Column(String(20), nullable=False, default="pending")
    provider_ref = Column(String(128), nullable=True)
    idempotency_key = Column(String(128), unique=True, nullable=False)
    created_at = Column(DateTime, nullable=False, default=utc_now)
    paid_at = Column(DateTime, nullable=True)


class PlaceExposure(Base):
    """Per-owner counters used to prefer places a traveler has not seen yet (T-174)."""

    __tablename__ = "place_exposures"

    # owner_key is `u:<user_id>` or `s:<session uuid>`; place_id is the itinerary place id.
    owner_key = Column(String(64), primary_key=True)
    place_id = Column(String(128), primary_key=True)
    shown_count = Column(Integer, nullable=False, default=0)
    visited_count = Column(Integer, nullable=False, default=0)
    last_shown_at = Column(DateTime, nullable=True)


class UsageCounter(Base):
    __tablename__ = "usage_counters"
    __table_args__ = (
        UniqueConstraint(
            "owner_key",
            "metric",
            "period",
            name="uq_usage_counters_owner_metric_period",
        ),
    )

    id = Column(String(32), primary_key=True, default=_new_id)
    owner_key = Column(String(80), nullable=False)
    metric = Column(String(48), nullable=False)
    period = Column(String(64), nullable=False)
    count = Column(Integer, nullable=False, default=0)
    updated_at = Column(DateTime, nullable=False, default=utc_now)


class AppMeta(Base):
    """Small key/value facts about the database itself (T-221).

    `places_catalog_sha256` records which catalog seed_places() last wrote, so a cold
    start can skip re-syncing 1,212 rows when nothing changed.
    """

    __tablename__ = "app_meta"

    key = Column(String(64), primary_key=True)
    value = Column(Text, nullable=False)
    updated_at = Column(DateTime, nullable=False, default=utc_now)


class AdminAuditLog(Base):
    __tablename__ = "admin_audit_log"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    admin_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    action: Mapped[str] = mapped_column(String(32), index=True)
    target: Mapped[str | None] = mapped_column(String(200))
    meta: Mapped[str] = mapped_column(Text, default="{}", server_default="{}")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now, index=True)


class Feedback(Base):
    __tablename__ = "feedback"
    __table_args__ = (
        CheckConstraint("kind IN ('general','trip')"),
        CheckConstraint("kind <> 'trip' OR rating IS NOT NULL"),
        CheckConstraint("rating BETWEEN 1 AND 5"),
        CheckConstraint("would_reuse IN ('yes','maybe','no')"),
        CheckConstraint("status IN ('new','reviewed','resolved')"),
        CheckConstraint("length(comment) <= 1000"),
    )
    id = Column(String(32), primary_key=True, default=_new_id)
    created_at = Column(DateTime, nullable=False, default=utc_now)
    kind = Column(String(10), nullable=False)
    rating = Column(Integer)
    other_detail = Column(String(300))
    issues = Column(Text, nullable=False)
    would_reuse = Column(String(5))
    comment = Column(String(1000), nullable=False)
    trip_id = Column(ForeignKey("trips.id", ondelete="SET NULL"), unique=True)
    page = Column(String(200))
    lang = Column(String(16))
    app_commit = Column(String(64))
    user_id = Column(ForeignKey("users.id", ondelete="SET NULL"))
    status = Column(String(10), nullable=False, default="new")
    admin_note = Column(Text)

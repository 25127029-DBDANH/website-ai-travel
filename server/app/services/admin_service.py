"""Read-only CRM projections and transaction-scoped administrative audit events."""

import csv
import io
import json
from datetime import date, datetime, time, timedelta

from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import is_usable_password
from app.db.models import (
    AdminAuditLog,
    Notification,
    Payment,
    Subscription,
    Trip,
    UsageCounter,
    User,
)
from app.schemas.admin import (
    AdminBroadcast,
    AdminDay,
    AdminEvent,
    AdminNotification,
    AdminOverview,
    AdminPage,
    AdminPayment,
    AdminSubscription,
    AdminTotals,
    AdminTrip,
    AdminUserDetail,
    AdminUserProfile,
    OverviewRange,
    Pagination,
    PaymentFilters,
    SubscriptionFilters,
    TripFilters,
    UserFilters,
)
from app.services.notification_service import create_notification
from app.utils.time import utc_now


def users_query(filters: UserFilters):
    counts = (
        select(
            Trip.user_id,
            func.count().label("trip_count"),
            func.max(Trip.created_at).label("last_trip_at"),
        )
        .where(Trip.user_id.is_not(None))
        .group_by(Trip.user_id)
        .subquery()
    )
    plan = (
        select(Subscription.plan_code)
        .where(
            Subscription.user_id == User.id,
            Subscription.status == "active",
            Subscription.expires_at > utc_now(),
        )
        .order_by(Subscription.expires_at.desc(), Subscription.created_at.desc(), Subscription.id)
        .limit(1)
        .scalar_subquery()
    )
    trips = func.coalesce(counts.c.trip_count, 0)
    stmt = select(
        User.id,
        User.username,
        User.email,
        User.full_name,
        User.email_verified,
        User.is_active,
        User.created_at,
        plan.label("plan_code"),
        trips.label("trip_count"),
        counts.c.last_trip_at,
    ).outerjoin(counts, counts.c.user_id == User.id)
    if filters.q:
        stmt = stmt.where(
            or_(
                *(
                    col.icontains(filters.q, autoescape=True)
                    for col in (User.username, User.email, User.full_name)
                )
            )
        )
    if filters.active is not None:
        stmt = stmt.where(User.is_active == filters.active)
    if filters.plan:
        stmt = stmt.where(func.coalesce(plan, "free") == filters.plan)
    order = trips if filters.sort.endswith("trips") else User.created_at
    return stmt.order_by(order.desc() if filters.sort.startswith("-") else order, User.id)


def _date_filter(stmt, column, start: date | None, end: date | None):
    if start is not None:
        stmt = stmt.where(column >= datetime.combine(start, time.min))
    if end is not None:
        stmt = stmt.where(column <= datetime.combine(end, time.max))
    return stmt


def trips_query(filters: TripFilters):
    stmt = select(
        Trip.id,
        Trip.title,
        Trip.days,
        Trip.place_count,
        Trip.budget,
        Trip.total_estimated,
        Trip.ai_source,
        Trip.status,
        Trip.travel_date,
        Trip.created_at,
        Trip.user_id,
        User.username,
    ).outerjoin(User, User.id == Trip.user_id)
    if filters.q:
        stmt = stmt.where(Trip.title.icontains(filters.q, autoescape=True))
    if filters.ai_source:
        source = func.coalesce(func.nullif(Trip.ai_source, ""), "unknown")
        stmt = stmt.where(source == filters.ai_source)
    if filters.owner:
        stmt = stmt.where(
            Trip.user_id.is_(None) if filters.owner == "guest" else Trip.user_id.is_not(None)
        )
    return _date_filter(stmt, Trip.created_at, filters.start, filters.end).order_by(
        Trip.created_at.desc(), Trip.id
    )


def trip_item(row):
    item = dict(row)
    user_id = item.pop("user_id")
    item["owner"] = dict(
        type="user" if user_id is not None else "guest",
        user_id=user_id,
        username=item.pop("username"),
    )
    return item


def _billing_filter(stmt, model, filters):
    if filters.status:
        stmt = stmt.where(model.status == filters.status)
    if filters.plan:
        stmt = stmt.where(model.plan_code == filters.plan)
    return stmt


def payments_query(filters: PaymentFilters):
    stmt = select(
        Payment.id,
        Payment.user_id,
        User.username,
        Payment.plan_code,
        Payment.billing,
        Payment.amount_vnd,
        Payment.provider,
        Payment.status,
        Payment.created_at,
        Payment.paid_at,
    ).outerjoin(User, User.id == Payment.user_id)
    stmt = _billing_filter(stmt, Payment, filters)
    if filters.provider:
        stmt = stmt.where(Payment.provider == filters.provider)
    return _date_filter(stmt, Payment.created_at, filters.start, filters.end).order_by(
        Payment.created_at.desc(), Payment.id
    )


def subscriptions_query(filters: SubscriptionFilters):
    stmt = select(
        Subscription.id,
        Subscription.user_id,
        User.username,
        Subscription.plan_code,
        Subscription.status,
        Subscription.started_at,
        Subscription.expires_at,
    ).join(User, User.id == Subscription.user_id)
    return _billing_filter(stmt, Subscription, filters).order_by(
        Subscription.started_at.desc(), Subscription.id
    )


async def paginate(db: AsyncSession, stmt, pagination: Pagination, item=dict):
    total = await db.scalar(select(func.count()).select_from(stmt.order_by(None).subquery()))
    offset = (pagination.page - 1) * pagination.page_size
    rows = []
    if offset < total:
        result = await db.execute(stmt.offset(offset).limit(pagination.page_size))
        rows = [item(row) for row in result.mappings()]
    return AdminPage(items=rows, total=total, page=pagination.page, page_size=pagination.page_size)


def record_audit(db: AsyncSession, admin: User, action: str, target: str, **meta):
    db.add(
        AdminAuditLog(admin_user_id=admin.id, action=action, target=target, meta=json.dumps(meta))
    )


async def overview(db: AsyncSession, period: OverviewRange) -> AdminOverview:
    now = utc_now()
    days = int(period[:-1])
    first = now.date() - timedelta(days=days - 1)
    series = {
        first + timedelta(days=i): AdminDay(date=first + timedelta(days=i)) for i in range(days)
    }

    async def daily(column, aggregate, *criteria):
        # Both databases implement DATE(timestamp). SQLite returns text and Postgres a date.
        day = func.date(column)
        stmt = (
            select(day, aggregate)
            .where(column >= datetime.combine(first, time.min), column <= now, *criteria)
            .group_by(day)
        )
        return [(date.fromisoformat(str(key)), count) for key, count in await db.execute(stmt)]

    for day, count in await daily(User.created_at, func.count()):
        series[day].new_users = count
    for day, count in await daily(Trip.created_at, func.count()):
        series[day].trips = count
    for day, amount in await daily(
        Payment.paid_at, func.sum(Payment.amount_vnd), Payment.status == "paid"
    ):
        series[day].revenue_vnd = amount

    source = func.coalesce(func.nullif(Trip.ai_source, ""), "unknown")
    sources = await db.execute(select(source, func.count()).group_by(source))
    plans = await db.execute(
        select(Subscription.plan_code, func.count())
        .where(Subscription.status == "active", Subscription.expires_at > now)
        .group_by(Subscription.plan_code)
    )
    totals = AdminTotals(
        users=await db.scalar(select(func.count()).select_from(User)),
        trips=await db.scalar(select(func.count()).select_from(Trip)),
        guest_sessions=await db.scalar(
            select(func.count(func.distinct(Trip.session_id))).where(Trip.user_id.is_(None))
        ),
        new_users=sum(day.new_users for day in series.values()),
        new_trips=sum(day.trips for day in series.values()),
        revenue_vnd=sum(day.revenue_vnd for day in series.values()),
        active_subscriptions=dict(plans.all()),
        trips_by_ai_source=dict(sources.all()),
    )
    return AdminOverview(range=period, totals=totals, series=list(series.values()))


async def user_detail(db: AsyncSession, admin: User, user_id: str):
    stmt = (
        users_query(UserFilters())
        .add_columns(
            User.avatar_url, User.hashed_password, User.google_sub.is_not(None).label("has_google")
        )
        .where(User.id == user_id)
    )
    row = (await db.execute(stmt)).mappings().one_or_none()
    if row is None:
        raise HTTPException(404, "NOT_FOUND")
    profile = dict(row)
    profile["has_password"] = is_usable_password(profile.pop("hashed_password"))
    user = AdminUserProfile(**profile)
    trips = [
        AdminTrip(**trip_item(r))
        for r in (
            await db.execute(trips_query(TripFilters()).where(Trip.user_id == user_id).limit(50))
        ).mappings()
    ]
    payments = [
        AdminPayment(**r)
        for r in (
            await db.execute(payments_query(PaymentFilters()).where(Payment.user_id == user_id))
        ).mappings()
    ]
    subs = [
        AdminSubscription(**r)
        for r in (
            await db.execute(
                subscriptions_query(SubscriptionFilters()).where(Subscription.user_id == user_id)
            )
        ).mappings()
    ]
    usage = await db.execute(
        select(UsageCounter.metric, UsageCounter.period, UsageCounter.count)
        .where(UsageCounter.owner_key == f"user:{user_id}")
        .order_by(UsageCounter.period.desc(), UsageCounter.metric)
    )
    timeline = [
        AdminEvent(at=user.created_at, kind="signup", label=user.username, ref_id=user.id),
        *(AdminEvent(at=t.created_at, kind="trip", label=t.title, ref_id=t.id) for t in trips),
        *(
            AdminEvent(
                at=p.paid_at or p.created_at,
                kind="payment",
                label=f"{p.amount_vnd} VND · {p.status}",
                ref_id=p.id,
            )
            for p in payments
        ),
        *(
            AdminEvent(at=s.started_at, kind="subscription", label=s.plan_code, ref_id=s.id)
            for s in subs
        ),
    ]
    record_audit(db, admin, "view_user", user_id)
    return AdminUserDetail(
        user=user,
        trips=trips,
        payments=payments,
        subscriptions=subs,
        usage=usage.mappings().all(),
        timeline=sorted(timeline, key=lambda event: event.at, reverse=True),
    )


def notifications_query():
    return (
        select(
            Notification.id,
            Notification.type,
            Notification.title,
            Notification.body,
            Notification.link,
            Notification.created_at,
        )
        .where(Notification.audience == "broadcast")
        .order_by(Notification.created_at.desc(), Notification.id)
    )


async def broadcast(db: AsyncSession, admin: User, payload: AdminBroadcast):
    notification = await create_notification(
        db, type="admin_broadcast", audience="broadcast", **payload.model_dump()
    )
    if notification is None:
        raise RuntimeError("Broadcast was not created")
    record_audit(db, admin, "broadcast", notification.id)
    return AdminNotification(
        **{field: getattr(notification, field) for field in AdminNotification.model_fields}
    )


def audit_query(action: str | None):
    stmt = select(
        AdminAuditLog.id,
        AdminAuditLog.admin_user_id,
        User.username.label("admin_username"),
        AdminAuditLog.action,
        AdminAuditLog.target,
        AdminAuditLog.meta,
        AdminAuditLog.created_at,
    ).outerjoin(User, User.id == AdminAuditLog.admin_user_id)
    if action:
        stmt = stmt.where(AdminAuditLog.action == action)
    return stmt.order_by(AdminAuditLog.created_at.desc(), AdminAuditLog.id)


def audit_item(row):
    return {**row, "meta": json.loads(row["meta"])}


CSV_LIMIT = 10_000


def _csv_cell(value):
    if isinstance(value, str) and value.startswith(("=", "+", "-", "@", "\t", "\r")):
        return "'" + value
    return value


async def export_csv(db: AsyncSession, admin: User, resource: str, stmt, schema, item=dict):
    fields = list(schema.model_fields)
    if schema is AdminTrip:
        fields.remove("owner")
        fields.extend(("owner_type", "user_id", "username"))
    output = io.StringIO(newline="")
    writer = csv.DictWriter(output, fieldnames=fields)
    writer.writeheader()
    result = await db.execute(stmt.limit(CSV_LIMIT))
    count = 0
    for row in result.mappings():
        values = schema.model_validate(item(row)).model_dump(mode="json")
        if schema is AdminTrip:
            owner = values.pop("owner")
            values.update(
                owner_type=owner["type"], user_id=owner["user_id"], username=owner["username"]
            )
        writer.writerow({key: _csv_cell(value) for key, value in values.items()})
        count += 1
    record_audit(db, admin, "export", resource, rows=count)
    return output.getvalue().encode("utf-8-sig")

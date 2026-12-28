import json
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import require_admin
from app.db.models import Feedback, User
from app.db.session import get_db
from app.schemas.admin import AdminPage, Pagination
from app.schemas.feedback import (
    FeedbackPatch,
    FeedbackRecord,
    FeedbackSummary,
    FeedbackUpdateResult,
    Issue,
    Kind,
    Status,
)
from app.services.admin_service import export_csv, paginate, record_audit

from .export import CSV_DOWNLOAD, CSVResponse

router = APIRouter()


def feedback_query(
    rating: Annotated[int | None, Query(ge=1, le=5)] = None,
    issue: Issue | None = None,
    status: Status | None = None,
    kind: Kind | None = None,
    start: Annotated[date | None, Query(alias="from")] = None,
    end: Annotated[date | None, Query(alias="to")] = None,
    q: str | None = None,
):
    stmt = select(*Feedback.__table__.columns)
    for column, value in (
        (Feedback.rating, rating),
        (Feedback.status, status),
        (Feedback.kind, kind),
    ):
        if value is not None:
            stmt = stmt.where(column == value)
    if issue:
        stmt = stmt.where(Feedback.issues.contains(json.dumps(issue)))
    if q:
        stmt = stmt.where(func.lower(Feedback.comment).contains(q.lower(), autoescape=True))
    if start:
        stmt = stmt.where(func.date(Feedback.created_at) >= start)
    if end:
        stmt = stmt.where(func.date(Feedback.created_at) <= end)
    return stmt.order_by(Feedback.created_at.desc(), Feedback.id)


def item(row):
    return {**row, "issues": json.loads(row["issues"])}


@router.get("/feedback", response_model=AdminPage[FeedbackRecord])
async def list_feedback(
    stmt=Depends(feedback_query),
    pagination: Pagination = Depends(),
    db: AsyncSession = Depends(get_db),
):
    return await paginate(db, stmt, pagination, item)


@router.get("/feedback/summary", response_model=FeedbackSummary)
async def feedback_summary(stmt=Depends(feedback_query), db: AsyncSession = Depends(get_db)):
    distribution = dict.fromkeys(range(1, 6), 0)
    issues = dict.fromkeys(Issue.__args__, 0)
    total = answered = reuse = 0
    source = stmt.order_by(None).subquery().c
    rows = await db.stream(select(source.rating, source.issues, source.would_reuse))
    async for rating, codes, answer in rows:
        total += 1
        if rating:
            distribution[rating] += 1
        for code in json.loads(codes):
            issues[code] += 1
        answered += answer is not None
        reuse += answer == "yes"
    rated = sum(distribution.values())
    return dict(
        total=total,
        average_rating=sum(k * v for k, v in distribution.items()) / rated if rated else None,
        distribution=distribution,
        reuse_rate=reuse / answered if answered else None,
        issues=issues,
    )


@router.patch("/feedback/{feedback_id}", response_model=FeedbackUpdateResult)
async def patch_feedback(
    feedback_id: str,
    payload: FeedbackPatch,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    row = await db.get(Feedback, feedback_id)
    if row is None:
        raise HTTPException(404, "NOT_FOUND")
    changes = payload.model_dump(exclude_unset=True)
    for key, value in changes.items():
        setattr(row, key, value)
    record_audit(db, admin, "feedback.update", feedback_id, fields=list(changes))
    return {"id": row.id, "status": row.status, "admin_note": row.admin_note}


@router.get(
    "/export/feedback.csv", response_class=CSVResponse, status_code=200, responses=CSV_DOWNLOAD
)
async def feedback_csv(
    stmt=Depends(feedback_query),
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    return CSVResponse(
        await export_csv(db, admin, "feedback", stmt, FeedbackRecord, item), "feedback"
    )

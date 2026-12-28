import json

from fastapi import APIRouter, Depends, Request
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.trips import _get_owned_trip
from app.core.dependencies import TripOwner, get_owner
from app.core.rate_limit import check_feedback_rate_limit
from app.core.request_ip import _client_ip
from app.db.models import Feedback
from app.db.session import get_db
from app.schemas.feedback import FeedbackInput

router = APIRouter(tags=["feedback"])


async def save_feedback(db: AsyncSession, values: dict) -> str:
    """Insert feedback, or update the row that already exists for the same trip."""
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else pg_insert
    stmt = insert(Feedback).values(**values)
    stmt = stmt.on_conflict_do_update(index_elements=[Feedback.trip_id], set_=values)
    return await db.scalar(stmt.returning(Feedback.id))


@router.post("/feedback")
async def submit_feedback(
    payload: FeedbackInput,
    request: Request,
    owner: TripOwner = Depends(get_owner),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    user_id = owner.user.id if owner.user else None
    check_feedback_rate_limit(user_id or owner.session_id, _client_ip(request))
    if payload.trip_id is not None:
        await _get_owned_trip(payload.trip_id, owner, db)
    values = payload.model_dump()
    values.update(user_id=user_id, issues=json.dumps(sorted(set(payload.issues))))
    return {"id": await save_feedback(db, values)}

"""In-memory sliding windows for login failures and password recovery requests."""

from __future__ import annotations

import math
import time
from collections import OrderedDict, deque

from fastapi import HTTPException, status

MAX_FAILED_ATTEMPTS = 5
WINDOW_SECONDS = 15 * 60
TRANSIT_MAX_REQUESTS = 60
TRANSIT_WINDOW_SECONDS = 60
AI_CONCEPT_MAX_REQUESTS = 10
AI_SWAP_MAX_REQUESTS = 15
# T-212: a trip page asks once on load and again after each change; the per-trip AI
# cooldown lives in swap_service, this only stops a client from hammering the endpoint.
AI_SWAP_PREFETCH_MAX_REQUESTS = 20
AI_RATE_WINDOW_SECONDS = 60
FEEDBACK_MAX_REQUESTS = 10
# Higher than the per-person limit: a class or a cafe can share one address.
FEEDBACK_IP_MAX_REQUESTS = 60

Key = tuple[str, ...]
_attempts: OrderedDict[Key, deque[float]] = OrderedDict()
_transit_attempts: OrderedDict[Key, deque[float]] = OrderedDict()
_feedback_attempts: OrderedDict[Key, deque[float]] = OrderedDict()
_ai_attempts: OrderedDict[Key, deque[float]] = OrderedDict()


def _count(
    store: OrderedDict[Key, deque[float]],
    key: Key,
    now: float,
    window_seconds: int = WINDOW_SECONDS,
) -> int:
    cutoff = now - window_seconds
    # Keys are ordered by last insertion. Drop old identities even if they never return.
    while store and next(iter(store.values()))[-1] <= cutoff:
        store.popitem(last=False)
    timestamps = store.get(key)
    if timestamps is None:
        return 0
    while timestamps and timestamps[0] <= cutoff:
        timestamps.popleft()
    if not timestamps:
        del store[key]
        return 0
    return len(timestamps)


def _record(store: OrderedDict[Key, deque[float]], key: Key, now: float) -> None:
    store.setdefault(key, deque()).append(now)
    store.move_to_end(key)


def _retry_after_seconds(
    store: OrderedDict[Key, deque[float]],
    key: Key,
    now: float,
    window_seconds: int,
) -> int:
    timestamps = store.get(key)
    if not timestamps:
        return window_seconds
    return max(1, math.ceil(window_seconds - (now - timestamps[0])))


def _login_key(username: str, client_ip: str) -> Key:
    return ("login", username.strip().lower(), client_ip)


def check_login_rate_limit(username: str, client_ip: str) -> None:
    if _count(_attempts, _login_key(username, client_ip), time.monotonic()) >= MAX_FAILED_ATTEMPTS:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "AUTH_RATE_LIMITED")


def record_login_failure(username: str, client_ip: str) -> None:
    key = _login_key(username, client_ip)
    now = time.monotonic()
    _count(_attempts, key, now)
    _record(_attempts, key, now)


def clear_login_failures(username: str, client_ip: str) -> None:
    _attempts.pop(_login_key(username, client_ip), None)


def reserve_attempt(
    scope: str, identity: str, ip: str, limit: int, *, ip_limit: int | None = None
) -> float | None:
    """Reserve both windows before awaiting the database, even for concurrent requests."""
    now = time.monotonic()
    keys = ((scope, "identity", identity), (scope, "ip", ip))
    if _count(_attempts, keys[0], now) >= limit or _count(_attempts, keys[1], now) >= (
        ip_limit if ip_limit is not None else limit
    ):
        return None
    for key in keys:
        _record(_attempts, key, now)
    return now


def release_attempt(scope: str, identity: str, ip: str, stamp: float) -> None:
    """A valid recovery proof does not count towards either failure limit."""
    for key in ((scope, "identity", identity), (scope, "ip", ip)):
        timestamps = _attempts.get(key)
        if timestamps and stamp in timestamps:
            timestamps.remove(stamp)
            if not timestamps:
                del _attempts[key]


def release_identity_attempt(scope: str, identity: str, stamp: float) -> None:
    key = (scope, "identity", identity)
    timestamps = _attempts.get(key)
    if timestamps and stamp in timestamps:
        timestamps.remove(stamp)
        if not timestamps:
            del _attempts[key]


def clear_identity_attempts(scope: str, identity: str) -> None:
    """Clear an identity window after successful authentication."""
    _attempts.pop((scope, "identity", identity), None)


def check_transit_rate_limit(client_ip: str) -> None:
    """Apply per-IP sliding-window rate limit on public /transit/* endpoints."""
    key = ("transit", client_ip)
    now = time.monotonic()
    if _count(_transit_attempts, key, now, TRANSIT_WINDOW_SECONDS) >= TRANSIT_MAX_REQUESTS:
        retry_after = _retry_after_seconds(_transit_attempts, key, now, TRANSIT_WINDOW_SECONDS)
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "TRANSIT_RATE_LIMITED",
            headers={"Retry-After": str(retry_after)},
        )
    _record(_transit_attempts, key, now)


def check_ai_rate_limit(action: str, owner_key: str | None, client_ip: str) -> None:
    """Apply per-user/session and per-IP sliding-window rate limits on AI concept and swap."""
    # Read the module constants at call time so tests (and ops) can tune them.
    limit = {
        "concept": AI_CONCEPT_MAX_REQUESTS,
        "swap_prefetch": AI_SWAP_PREFETCH_MAX_REQUESTS,
    }.get(action, AI_SWAP_MAX_REQUESTS)
    keys: list[Key] = [("ai", action, "ip", client_ip)]
    if owner_key:
        keys.append(("ai", action, "owner", owner_key))
    now = time.monotonic()
    for key in keys:
        if _count(_ai_attempts, key, now, AI_RATE_WINDOW_SECONDS) >= limit:
            retry_after = _retry_after_seconds(_ai_attempts, key, now, AI_RATE_WINDOW_SECONDS)
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS,
                f"AI_{action.upper()}_RATE_LIMITED",
                headers={"Retry-After": str(retry_after)},
            )
    for key in keys:
        _record(_ai_attempts, key, now)


def reset() -> None:
    _attempts.clear()
    _transit_attempts.clear()
    _ai_attempts.clear()
    _feedback_attempts.clear()


def check_feedback_rate_limit(identity: str, client_ip: str) -> None:
    """Limit per account/session and per IP: a guest can invent a new session ID each time."""
    now = time.monotonic()
    limits: dict[Key, int] = {
        ("feedback", "ip", client_ip): FEEDBACK_IP_MAX_REQUESTS,
        ("feedback", "owner", identity): FEEDBACK_MAX_REQUESTS,
    }
    for key, limit in limits.items():
        if _count(_feedback_attempts, key, now, 60) >= limit:
            retry_after = _retry_after_seconds(_feedback_attempts, key, now, 60)
            raise HTTPException(
                429, "FEEDBACK_RATE_LIMITED", headers={"Retry-After": str(retry_after)}
            )
    for key in limits:
        _record(_feedback_attempts, key, now)

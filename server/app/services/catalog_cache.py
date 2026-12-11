"""In-RAM cache for the read-only catalog endpoints `/api/v1/places/*` (T-221).

The places catalog only changes when `seed_places()` runs at startup, and that call
clears this cache. If the `places` table is ever edited by hand (SQL console, a
one-off script), restart the service or call `clear_catalog_cache()`; otherwise the
API keeps serving the old JSON until the process restarts.

Responses carry a weak ETag (GZip may re-encode the body) and
`Cache-Control: public, max-age=3600, s-maxage=86400`, and a matching
`If-None-Match` gets an empty 304.
"""

from __future__ import annotations

import hashlib
import json
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import Request, Response
from fastapi.encoders import jsonable_encoder

CATALOG_CACHE_CONTROL = "public, max-age=3600, s-maxage=86400"
# Search keys come from user input (q=...), so bound the cache: least recently used out.
MAX_ENTRIES = 512

_cache: OrderedDict[str, tuple[bytes, str]] = OrderedDict()


def clear_catalog_cache() -> None:
    _cache.clear()


def cache_size() -> int:
    return len(_cache)


def _cache_key(request: Request) -> str:
    params = sorted(request.query_params.multi_items())
    return request.url.path + "?" + "&".join(f"{key}={value}" for key, value in params)


def _etag(body: bytes) -> str:
    return 'W/"' + hashlib.sha256(body).hexdigest()[:32] + '"'


def _etag_matches(header: str | None, etag: str) -> bool:
    if not header:
        return False
    if header.strip() == "*":
        return True
    wanted = etag.removeprefix("W/")
    return any(tag.strip().removeprefix("W/") == wanted for tag in header.split(","))


async def catalog_json(request: Request, produce: Callable[[], Awaitable[Any]]) -> Response:
    """Serve `produce()` as cached JSON; exceptions (e.g. 404) are never cached."""
    key = _cache_key(request)
    entry = _cache.get(key)
    if entry is None:
        payload = jsonable_encoder(await produce())
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        encoded = body.encode("utf-8")
        entry = (encoded, _etag(encoded))
        _cache[key] = entry
        while len(_cache) > MAX_ENTRIES:
            _cache.popitem(last=False)
    else:
        _cache.move_to_end(key)

    body, etag = entry
    headers = {"Cache-Control": CATALOG_CACHE_CONTROL, "ETag": etag}
    if _etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=headers)
    return Response(content=body, media_type="application/json", headers=headers)

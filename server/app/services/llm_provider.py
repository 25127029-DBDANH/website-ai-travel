"""OpenAI-compatible chat provider (NVIDIA API Catalog, OpenRouter, ...).

The provider returns parsed JSON objects; validation, grounding and the local
fallback stay in :mod:`app.services.gemini_service`. Prompts, completions and
API keys are never logged: only model names, status codes and token counts.
"""

from __future__ import annotations

import asyncio
import copy
import json
import logging
import math
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Literal
from urllib.parse import urlparse

import httpx

logger = logging.getLogger(__name__)

StructuredMode = Literal["json_schema", "json_object", "prompt"]
_MODE_ORDER: tuple[StructuredMode, ...] = ("json_schema", "json_object", "prompt")
# Viet Nam has no DST; a fixed offset avoids depending on tzdata in slim images.
HCMC_TZ = timezone(timedelta(hours=7), "Asia/Ho_Chi_Minh")
DEFAULT_DAILY_TOKEN_BUDGET = 3_000_000
DEFAULT_TIMEOUT_SECONDS = 25.0
DEFAULT_MAX_OUTPUT_TOKENS = 6000
MAX_RETRY_AFTER_SECONDS = 10.0
_APP_TITLE = "Sai Gon Guide"
_FORMAT_ERROR_HINTS = (
    "response_format",
    "json_schema",
    "json_object",
    "structured",
    "guided",
    "schema",
)
_FENCE_RE = re.compile(r"^\s*```[a-zA-Z0-9_-]*\s*\n?(.*?)\n?\s*```\s*$", re.DOTALL)
_SAFE_LABEL_RE = re.compile(r"^[A-Za-z0-9 ._/:-]{1,80}$")


class AIProviderError(RuntimeError):
    """HTTP failure from the provider; carries only the status code and retry hint."""

    def __init__(self, status_code: int, *, retry_after: float | None = None) -> None:
        # The provider body may echo request data, so it is never part of the message.
        super().__init__(f"AI provider HTTP {status_code}")
        self.status_code = status_code
        self.retry_after = retry_after


class ModelBlockedError(RuntimeError):
    """Raised before any request when a model is locked until midnight Asia/Ho_Chi_Minh.

    ``kind`` is ``paid_model_blocked`` (one call cost more than allowed) or
    ``payment_required`` (HTTP 402: the provider account has no credit left).
    """

    def __init__(self, model: str, kind: str, *, retry_after: float) -> None:
        super().__init__(f"AI model {model} blocked ({kind}) until midnight")
        self.kind = kind
        self.retry_after = retry_after


@dataclass(frozen=True, slots=True)
class BudgetReservation:
    """Day-tagged token reservation so midnight rollovers cannot corrupt today's counter."""

    day: date
    tokens: int
    output_tokens: int = 0


class DailyTokenBudget:
    """In-process token counter with reservation that resets at midnight Asia/Ho_Chi_Minh."""

    def __init__(self, limit: int, *, clock: Callable[[], datetime] | None = None) -> None:
        self.limit = max(0, int(limit))
        self._clock = clock or (lambda: datetime.now(HCMC_TZ))
        self._day = self._today()
        self.used = 0
        self.reserved = 0

    def _today(self) -> date:
        return self._clock().astimezone(HCMC_TZ).date()

    def today(self) -> date:
        """Current day in Asia/Ho_Chi_Minh, from the same clock as the counter."""
        return self._today()

    def _roll(self) -> None:
        today = self._today()
        if today != self._day:
            self._day = today
            self.used = 0
            self.reserved = 0

    def add(self, tokens: int) -> None:
        self._roll()
        self.used += max(0, int(tokens))

    def reserve(self, prompt_tokens: int, max_output_tokens: int = 0) -> BudgetReservation | None:
        """Reserve prompt + output tokens before calling an AI provider; None if insufficient."""
        self._roll()
        prompt_needed = max(1, int(prompt_tokens))
        desired_output = max(0, int(max_output_tokens))
        if self.limit == 0:
            return BudgetReservation(day=self._day, tokens=0, output_tokens=desired_output)
        remaining = self.limit - (self.used + self.reserved)
        if remaining < prompt_needed:
            return None
        if desired_output > 0:
            output_budget = min(desired_output, remaining - prompt_needed)
            if output_budget <= 0:
                return None
        else:
            output_budget = 0
        total_reserve = prompt_needed + output_budget
        self.reserved += total_reserve
        return BudgetReservation(day=self._day, tokens=total_reserve, output_tokens=output_budget)

    def settle(self, reservation: BudgetReservation | int, actual_tokens: int) -> None:
        """Release a prior reservation and record actual (or fallback estimated) token usage."""
        self._roll()
        if isinstance(reservation, BudgetReservation):
            if reservation.day != self._day:
                return
            reserved_tokens = reservation.tokens
        else:
            reserved_tokens = max(0, int(reservation))
        self.reserved = max(0, self.reserved - reserved_tokens)
        self.used += max(0, int(actual_tokens))

    def release(self, reservation: BudgetReservation | int) -> None:
        """Release a prior reservation when no request was actually sent to the provider."""
        self._roll()
        if isinstance(reservation, BudgetReservation):
            if reservation.day != self._day:
                return
            reserved_tokens = reservation.tokens
        else:
            reserved_tokens = max(0, int(reservation))
        self.reserved = max(0, self.reserved - reserved_tokens)

    def exhausted(self) -> bool:
        """True when a positive limit is reached; a limit of 0 disables the budget."""
        self._roll()
        return self.limit > 0 and (self.used + self.reserved) >= self.limit

    def seconds_until_reset(self) -> float:
        now = self._clock().astimezone(HCMC_TZ)
        midnight = datetime.combine(now.date() + timedelta(days=1), datetime.min.time(), HCMC_TZ)
        return max(1.0, (midnight - now).total_seconds())


def to_strict_schema(schema: dict[str, Any]) -> dict[str, Any]:
    """Adapt a Pydantic JSON schema to OpenAI strict mode.

    Strict mode needs ``additionalProperties: false`` and every property listed in
    ``required``. Optional properties become nullable; :func:`strip_optional_nulls`
    removes those nulls again so Pydantic applies its defaults.
    """

    def walk(node: Any) -> Any:
        if isinstance(node, list):
            return [walk(item) for item in node]
        if not isinstance(node, dict):
            return node
        out = {key: value for key, value in node.items() if key != "default"}
        for key in ("items", "additionalProperties", "not"):
            if isinstance(out.get(key), dict):
                out[key] = walk(out[key])
        for key in ("anyOf", "oneOf", "allOf", "prefixItems"):
            if isinstance(out.get(key), list):
                out[key] = walk(out[key])
        if isinstance(out.get("$defs"), dict):
            out["$defs"] = {name: walk(sub) for name, sub in out["$defs"].items()}
        if isinstance(out.get("properties"), dict):
            required = set(out.get("required") or [])
            props = {}
            for name, sub in out["properties"].items():
                sub = walk(sub)
                if name not in required and not _is_nullable(sub):
                    sub = {"anyOf": [sub, {"type": "null"}]}
                props[name] = sub
            out["properties"] = props
            out["required"] = list(props)
            out["additionalProperties"] = False
        return out

    return walk(copy.deepcopy(schema))


def _is_nullable(schema: Any) -> bool:
    if not isinstance(schema, dict):
        return False
    kind = schema.get("type")
    if kind == "null" or (isinstance(kind, list) and "null" in kind):
        return True
    return any(_is_nullable(sub) for sub in schema.get("anyOf") or [])


def strip_optional_nulls(value: Any, schema: dict[str, Any]) -> Any:
    """Drop null values for properties the original schema did not require."""
    defs = schema.get("$defs") or {}

    def resolve(node: Any) -> dict[str, Any]:
        seen = 0
        while isinstance(node, dict) and isinstance(node.get("$ref"), str) and seen < 20:
            node = defs.get(node["$ref"].rsplit("/", 1)[-1], {})
            seen += 1
        return node if isinstance(node, dict) else {}

    def walk(item: Any, node: Any) -> Any:
        node = resolve(node)
        if isinstance(item, dict):
            props = node.get("properties")
            if isinstance(props, dict):
                required = set(node.get("required") or [])
                return {
                    key: walk(sub, props.get(key, {}))
                    for key, sub in item.items()
                    if not (sub is None and key not in required)
                }
            for branch in node.get("anyOf") or node.get("oneOf") or []:
                if isinstance(resolve(branch).get("properties"), dict):
                    return walk(item, branch)
            return item
        if isinstance(item, list):
            items = node.get("items")
            if items is None:
                for branch in node.get("anyOf") or []:
                    if resolve(branch).get("type") == "array":
                        items = resolve(branch).get("items")
                        break
            return [walk(sub, items or {}) for sub in item]
        return item

    return walk(value, schema)


def parse_json_content(content: str | None) -> dict[str, Any]:
    """Parse a JSON object from a chat completion, tolerating code fences."""
    if not content or not content.strip():
        raise ValueError("AI provider returned empty content.")
    text = content.strip()
    fenced = _FENCE_RE.match(text)
    if fenced:
        text = fenced.group(1).strip()
    try:
        value = json.loads(text)
    except json.JSONDecodeError:
        start, end = text.find("{"), text.rfind("}")
        if start < 0 or end <= start:
            raise ValueError("AI provider returned invalid JSON.") from None
        try:
            value = json.loads(text[start : end + 1])
        except json.JSONDecodeError:
            raise ValueError("AI provider returned invalid JSON.") from None
    if not isinstance(value, dict):
        raise ValueError("AI provider returned JSON that is not an object.")
    return value


def _schema_hint(schema: dict[str, Any]) -> str:
    compact = json.dumps(schema, ensure_ascii=False, separators=(",", ":"))
    return (
        "\n\nOUTPUT FORMAT: Return only one JSON object (no markdown, no prose) "
        f"that matches this JSON schema:\n{compact}"
    )


def _parse_retry_after(value: str | None) -> float | None:
    if not value:
        return None
    try:
        seconds = float(value.strip())
    except ValueError:
        try:
            retry_at = parsedate_to_datetime(value)
            seconds = max(0.0, (retry_at - datetime.now(timezone.utc)).total_seconds())
        except (ValueError, TypeError, OverflowError):
            return None
    return seconds if math.isfinite(seconds) and seconds >= 0 else None


def _int(value: Any) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 0


def _cost(payload: dict[str, Any]) -> float | None:
    """USD cost reported by the router (``usage.cost`` or top-level ``cost``), if numeric."""
    usage = payload.get("usage")
    for raw in (usage.get("cost") if isinstance(usage, dict) else None, payload.get("cost")):
        if isinstance(raw, (int, float)) and not isinstance(raw, bool) and math.isfinite(raw):
            return float(raw)
    return None


def _non_negative(value: Any, default: float) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return number if math.isfinite(number) and number >= 0 else default


def _parse_max_output_tokens(raw: Any) -> int:
    if raw is None or isinstance(raw, bool):
        return DEFAULT_MAX_OUTPUT_TOKENS
    if isinstance(raw, str):
        raw = raw.strip()
        if not raw:
            return DEFAULT_MAX_OUTPUT_TOKENS
    try:
        return max(0, int(raw))
    except (TypeError, ValueError):
        return DEFAULT_MAX_OUTPUT_TOKENS


def _sanitize_error_field(value: Any, *, max_len: int = 64) -> str | None:
    if isinstance(value, int) and not isinstance(value, bool):
        value = str(value)
    if not isinstance(value, str):
        return None
    cleaned = re.sub(r"[\r\n\t]+", " ", value).strip()
    return cleaned[:max_len] if cleaned else None


def _extract_error_fields(response: httpx.Response) -> tuple[str | None, str | None]:
    """Return only truncated ``error.code`` and ``error.param`` from a JSON error body."""
    try:
        payload = response.json()
    except ValueError:
        return None, None
    if not isinstance(payload, dict):
        return None, None
    err = payload.get("error")
    if not isinstance(err, dict):
        return None, None
    return _sanitize_error_field(err.get("code")), _sanitize_error_field(err.get("param"))


class OpenAICompatibleProvider:
    """Async client for ``POST {base_url}/chat/completions`` with JSON output."""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        model: str,
        fallback_models: list[str] | tuple[str, ...] = (),
        zdr: bool = True,
        reasoning: dict[str, Any] | None = None,
        daily_token_budget: int = DEFAULT_DAILY_TOKEN_BUDGET,
        timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
        transport: httpx.AsyncBaseTransport | None = None,
        budget_clock: Callable[[], datetime] | None = None,
        app_url: str | None = None,
        max_cost_per_call: float = 0.0,
        max_output_tokens: int = DEFAULT_MAX_OUTPUT_TOKENS,
        budget: DailyTokenBudget | None = None,
    ) -> None:
        if not api_key or not model or not base_url:
            raise ValueError("base_url, api_key and model are required.")
        if not math.isfinite(timeout_seconds) or timeout_seconds <= 0:
            raise ValueError("timeout_seconds must be positive.")
        self.base_url = base_url.rstrip("/")
        host = (urlparse(self.base_url).hostname or "").lower()
        self.host = host
        self.is_openrouter = host == "openrouter.ai" or host.endswith(".openrouter.ai")
        self.is_openai = host == "api.openai.com"
        self.models = tuple(
            dict.fromkeys(m.strip() for m in (model, *fallback_models) if m.strip())
        )
        self.zdr = zdr
        if self.zdr and not self.is_openrouter:
            logger.warning(
                "AI_ZDR=True is only enforced via request parameters on OpenRouter; "
                "provider=%s uses its own account data-retention policy.",
                self.label,
            )
        self.reasoning = reasoning
        self.timeout_seconds = timeout_seconds
        self.budget = budget or DailyTokenBudget(daily_token_budget, clock=budget_clock)
        self.max_cost_per_call = _non_negative(max_cost_per_call, 0.0)
        # 0 disables the cap; reasoning tokens count inside completion tokens.
        self.max_output_tokens = max(0, int(max_output_tokens or 0))
        # Cost guard: model -> day it was locked; payment_required locks every model.
        self._paid_blocked: dict[str, date] = {}
        self._payment_blocked_day: date | None = None
        self._modes: dict[str, StructuredMode] = {}
        headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        if self.is_openrouter:
            headers["X-Title"] = _APP_TITLE
            if app_url and app_url.startswith(("https://", "http://")):
                headers["HTTP-Referer"] = app_url
        self._client = httpx.AsyncClient(
            base_url=self.base_url,
            headers=headers,
            timeout=timeout_seconds,
            # retries chỉ áp dụng cho ConnectError/ConnectTimeout: request chưa gửi, không tốn phí.
            transport=transport or httpx.AsyncHTTPTransport(retries=2),
        )

    @property
    def label(self) -> str:
        return "openrouter" if self.is_openrouter else self.host or "openai_compatible"

    def structured_mode(self, model: str) -> StructuredMode:
        return self._modes.get(model, "json_schema")

    async def aclose(self) -> None:
        await self._client.aclose()

    def blocked_kind(self, model: str) -> str | None:
        """Why ``model`` must not be called today, or None when it may be called."""
        today = self.budget.today()
        if self._payment_blocked_day == today:
            return "payment_required"
        if self._paid_blocked.get(model) == today:
            return "paid_model_blocked"
        return None

    def _check_cost(self, model: str, cost: float | None) -> None:
        if cost is None or cost <= self.max_cost_per_call:
            return
        self._paid_blocked[model] = self.budget.today()
        logger.error(
            "AI cost guard: provider=%s model=%s charged cost=%.6f > max %.6f; "
            "blocking this model until midnight Asia/Ho_Chi_Minh.",
            self.label,
            model,
            cost,
            self.max_cost_per_call,
        )

    def _body(
        self,
        model: str,
        prompt: str,
        system: str | None,
        schema: dict[str, Any],
        name: str,
        mode: StructuredMode,
    ) -> dict[str, Any]:
        content = prompt if mode == "json_schema" else prompt + _schema_hint(schema)
        messages = [{"role": "system", "content": system}] if system else []
        messages.append({"role": "user", "content": content})
        body: dict[str, Any] = {"model": model, "messages": messages}
        if not self.is_openai:
            body["temperature"] = 0.4
        if self.max_output_tokens:
            token_key = "max_completion_tokens" if self.is_openai else "max_tokens"
            body[token_key] = self.max_output_tokens
        if mode == "json_schema":
            body["response_format"] = {
                "type": "json_schema",
                "json_schema": {
                    "name": re.sub(r"[^A-Za-z0-9_-]", "_", name)[:64] or "response",
                    "strict": True,
                    "schema": to_strict_schema(schema),
                },
            }
        elif mode == "json_object":
            body["response_format"] = {"type": "json_object"}
        if self.reasoning is not None:
            body["reasoning"] = self.reasoning
        if self.is_openrouter:
            body["provider"] = {
                "data_collection": "deny",
                "zdr": self.zdr,
                "require_parameters": True,
                "allow_fallbacks": True,
            }
        return body

    @staticmethod
    def _is_format_error(response: httpx.Response) -> bool:
        if response.status_code not in {400, 422}:
            return False
        text = response.text[:4000].casefold()
        return any(hint in text for hint in _FORMAT_ERROR_HINTS)

    def _record_usage(
        self,
        model: str,
        payload: dict[str, Any],
        prompt_chars: int,
        content: str | None,
        mode: StructuredMode,
        status: int,
        started: float,
        reserved: BudgetReservation | int = 0,
    ) -> float | None:
        usage = payload.get("usage") if isinstance(payload.get("usage"), dict) else None
        reasoning_tokens = 0
        if usage:
            prompt_tokens = _int(usage.get("prompt_tokens"))
            completion_tokens = _int(usage.get("completion_tokens"))
            details = usage.get("completion_tokens_details")
            if isinstance(details, dict):
                reasoning_tokens = _int(details.get("reasoning_tokens"))
            # OpenAI-style usage already counts reasoning inside completion_tokens.
            total = max(_int(usage.get("total_tokens")), prompt_tokens + completion_tokens)
            estimated = False
        else:
            prompt_tokens = math.ceil(prompt_chars / 3)
            completion_tokens = math.ceil(len(content or "") / 3)
            total = prompt_tokens + completion_tokens
            estimated = True
        self.budget.settle(reserved, total)
        routed = payload.get("provider")
        routed = routed if isinstance(routed, str) and _SAFE_LABEL_RE.match(routed) else "-"
        returned = payload.get("model")
        returned = returned if isinstance(returned, str) and _SAFE_LABEL_RE.match(returned) else "-"
        cost = _cost(payload)
        logger.info(
            "AI call provider=%s model=%s returned_model=%s routed=%s mode=%s status=%d "
            "prompt_tokens=%d completion_tokens=%d reasoning_tokens=%d estimated=%s "
            "cost=%s elapsed_ms=%d budget_used=%d/%d",
            self.label,
            model,
            returned,
            routed,
            mode,
            status,
            prompt_tokens,
            completion_tokens,
            reasoning_tokens,
            estimated,
            "-" if cost is None else f"{cost:.6f}",
            round((time.perf_counter() - started) * 1000),
            self.budget.used,
            self.budget.limit,
        )
        return cost

    async def generate_json(
        self,
        prompt: str,
        system: str | None,
        schema: dict[str, Any],
        name: str,
        *,
        model: str | None = None,
        timeout: float | None = None,
    ) -> dict[str, Any] | None:
        """Return one JSON object, or raise :class:`AIProviderError` / httpx errors.

        Raises :class:`ModelBlockedError` without sending a request when the cost guard
        has locked ``model`` for today.
        """
        model = model or self.models[0]
        loop = asyncio.get_running_loop()
        deadline = loop.time() + min(timeout or self.timeout_seconds, self.timeout_seconds)
        waited_for_rate_limit = False
        while True:
            blocked = self.blocked_kind(model)
            if blocked:
                raise ModelBlockedError(
                    model, blocked, retry_after=self.budget.seconds_until_reset()
                )
            remaining = deadline - loop.time()
            if remaining <= 0:
                raise httpx.ReadTimeout("AI provider call exceeded its time budget.")
            mode = self.structured_mode(model)
            body = self._body(model, prompt, system, schema, name, mode)
            schema_chars = (
                len(json.dumps(body["response_format"], ensure_ascii=False, separators=(",", ":")))
                if "response_format" in body
                else 0
            )
            prompt_chars = sum(len(m["content"]) for m in body["messages"]) + schema_chars
            est_prompt = max(1, math.ceil(prompt_chars / 3))
            reservation = self.budget.reserve(est_prompt, self.max_output_tokens)
            if reservation is None:
                raise ModelBlockedError(
                    model, "daily_budget", retry_after=self.budget.seconds_until_reset()
                )
            if self.max_output_tokens and reservation.output_tokens:
                token_key = "max_completion_tokens" if self.is_openai else "max_tokens"
                body[token_key] = reservation.output_tokens
            started = time.perf_counter()
            settled = False
            try:
                try:
                    response = await self._client.post(
                        "/chat/completions", json=body, timeout=remaining
                    )
                except (httpx.ConnectError, httpx.ConnectTimeout):
                    self.budget.release(reservation)
                    settled = True
                    raise
                status = response.status_code
                limits = {}
                for name in (
                    "x-ratelimit-limit-requests",
                    "x-ratelimit-remaining-requests",
                    "x-ratelimit-limit-tokens",
                    "x-ratelimit-remaining-tokens",
                ):
                    value = response.headers.get(name, "")
                    if re.fullmatch(r"[0-9]{1,20}", value):
                        limits[name] = int(value)
                if limits:
                    logger.info("AI HTTP %d rate limits: %s", status, limits)
                if status == 200:
                    try:
                        payload = response.json()
                    except ValueError:
                        self.budget.settle(reservation, est_prompt)
                        settled = True
                        raise ValueError("AI provider returned a non-JSON body.") from None
                    if not isinstance(payload, dict):
                        self.budget.settle(reservation, est_prompt)
                        settled = True
                        raise ValueError("AI provider returned an unexpected body.")
                    content = None
                    finish_reason = None
                    choices = payload.get("choices")
                    if isinstance(choices, list) and choices and isinstance(choices[0], dict):
                        finish_reason = choices[0].get("finish_reason")
                        message = choices[0].get("message")
                        if isinstance(message, dict) and isinstance(message.get("content"), str):
                            content = message["content"]
                    cost = self._record_usage(
                        model,
                        payload,
                        prompt_chars,
                        content,
                        mode,
                        status,
                        started,
                        reserved=reservation,
                    )
                    settled = True
                    # The call is already paid for, so its result is still used below.
                    self._check_cost(model, cost)
                    if finish_reason == "length":
                        token_key = "max_completion_tokens" if self.is_openai else "max_tokens"
                        logger.warning(
                            "AI %s hit %s=%d (finish_reason=length); trying the next model.",
                            model,
                            token_key,
                            reservation.output_tokens or self.max_output_tokens,
                        )
                        raise ValueError(f"AI provider response was cut off at {token_key}.")
                    return strip_optional_nulls(parse_json_content(content), schema)
                self.budget.settle(reservation, est_prompt)
                settled = True
            finally:
                if not settled:
                    self.budget.settle(reservation, reservation.tokens)
            if mode != "prompt" and self._is_format_error(response):
                next_mode = _MODE_ORDER[_MODE_ORDER.index(mode) + 1]
                self._modes[model] = next_mode
                logger.warning(
                    "AI %s rejected response_format (%s, HTTP %d); switching to %s.",
                    model,
                    mode,
                    status,
                    next_mode,
                )
                continue
            retry_after = _parse_retry_after(response.headers.get("retry-after"))
            if (
                status == 429
                and not waited_for_rate_limit
                and retry_after is not None
                and retry_after <= MAX_RETRY_AFTER_SECONDS
                and loop.time() + retry_after + 1 < deadline
            ):
                waited_for_rate_limit = True
                logger.info("AI %s HTTP 429; retrying after %.1fs.", model, retry_after)
                await asyncio.sleep(retry_after)
                continue
            if 400 <= status < 500:
                err_code, err_param = _extract_error_fields(response)
                logger.warning(
                    "AI %s HTTP %d (mode=%s, error.code=%s, error.param=%s).",
                    model,
                    status,
                    mode,
                    err_code or "-",
                    err_param or "-",
                )
            else:
                logger.warning("AI %s HTTP %d (mode=%s).", model, status, mode)
            if status == 402:
                # No credit left: every model on this provider is blocked until midnight.
                self._payment_blocked_day = self.budget.today()
                logger.error(
                    "AI provider=%s HTTP 402 payment required; skipping all its models "
                    "until midnight Asia/Ho_Chi_Minh.",
                    self.label,
                )
                retry_after = self.budget.seconds_until_reset()
            raise AIProviderError(status, retry_after=retry_after)


def _parse_reasoning(raw: str) -> dict[str, Any] | None:
    raw = (raw or "").strip()
    if not raw:
        return None
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        logger.warning("AI_REASONING is not valid JSON; not sending a reasoning parameter.")
        return None
    if not isinstance(value, dict):
        logger.warning("AI_REASONING must be a JSON object; not sending it.")
        return None
    return value


def build_ai_provider(
    settings: Any, *, transport: httpx.AsyncBaseTransport | None = None
) -> OpenAICompatibleProvider | None:
    """Create the primary provider from settings, or None to keep Gemini-only mode."""
    key = (getattr(settings, "AI_API_KEY", "") or "").strip()
    name = (getattr(settings, "AI_PROVIDER", "") or "").strip().lower()
    if not name:
        name = "openai_compatible" if key else "gemini"
    if name == "gemini":
        return None
    if name != "openai_compatible":
        logger.warning("Unknown AI_PROVIDER; using Gemini only.")
        return None
    if not key:
        logger.warning("AI_PROVIDER=openai_compatible but AI_API_KEY is empty; using Gemini only.")
        return None
    base_url = (getattr(settings, "AI_BASE_URL", "") or "").strip()
    model = (getattr(settings, "AI_MODEL", "") or "").strip()
    parsed = urlparse(base_url)
    local = parsed.hostname in {"localhost", "127.0.0.1"}
    if (
        not model
        or parsed.scheme not in {"https", "http"}
        or (parsed.scheme == "http" and not local)
    ):
        logger.warning("AI_BASE_URL must be https and AI_MODEL must be set; using Gemini only.")
        return None
    fallbacks = [m for m in (getattr(settings, "AI_FALLBACK_MODELS", "") or "").split(",")]
    return OpenAICompatibleProvider(
        base_url=base_url,
        api_key=key,
        model=model,
        fallback_models=fallbacks,
        zdr=bool(getattr(settings, "AI_ZDR", True)),
        reasoning=_parse_reasoning(getattr(settings, "AI_REASONING", "")),
        daily_token_budget=int(getattr(settings, "AI_DAILY_TOKEN_BUDGET", 0) or 0),
        timeout_seconds=float(
            getattr(settings, "AI_TIMEOUT_SECONDS", DEFAULT_TIMEOUT_SECONDS)
            or DEFAULT_TIMEOUT_SECONDS
        ),
        transport=transport,
        app_url=getattr(settings, "PUBLIC_WEB_URL", None),
        max_cost_per_call=_non_negative(getattr(settings, "AI_MAX_COST_PER_CALL", 0.0), 0.0),
        max_output_tokens=_parse_max_output_tokens(getattr(settings, "AI_MAX_OUTPUT_TOKENS", None)),
    )

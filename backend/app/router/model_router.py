import hashlib
import json
import logging
import re
import time
from collections import deque
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Literal

import httpx
from openai import APIError, APITimeoutError, AsyncOpenAI, BadRequestError, RateLimitError

from app.config import get_settings
from app.mcp_tools.ssrf import (
    SSRFBlockedError,
    build_ssrf_safe_httpx_client,
    validate_public_api_base_url_target_async,
)

logger = logging.getLogger("hirepilot.router")

ModelTier = Literal["light", "frontier"]


@dataclass
class LLMCallResult:
    content: str
    parsed_json: dict[str, Any] | None
    model_used: str
    tier_used: str  # "light" | "frontier" | "fallback"
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    estimated_cost: Decimal
    used_fallback: bool = False
    degraded: bool = False


class SlidingWindowCircuitBreaker:
    """Trips open when error rate >= threshold over the last N calls, failing over for cooldown."""

    def __init__(
        self,
        window_size: int = 10,
        failure_threshold: float = 0.40,
        min_samples: int = 5,
        cooldown_seconds: float = 60.0,
    ) -> None:
        self.window_size = window_size
        self.failure_threshold = failure_threshold
        self.min_samples = min_samples
        self.cooldown_seconds = cooldown_seconds
        self._outcomes: deque[bool] = deque(maxlen=window_size)
        self._opened_until: float = 0.0
        self._was_open: bool = False
        self._half_open_probe_in_flight: bool = False

    @property
    def is_open(self) -> bool:
        return time.monotonic() < self._opened_until

    @property
    def state(self) -> str:
        if self.is_open:
            return "OPEN"
        if self._was_open:
            return "HALF_OPEN"
        return "CLOSED"

    @property
    def failure_rate(self) -> float:
        if not self._outcomes:
            return 0.0
        failures = sum(1 for ok in self._outcomes if not ok)
        return failures / len(self._outcomes)

    def try_acquire_half_open_probe(self) -> bool:
        """Gate requests: reject when OPEN, allow strictly 1 probe when HALF_OPEN."""
        if self.is_open:
            return False
        if self._was_open:
            if self._half_open_probe_in_flight:
                return False
            self._half_open_probe_in_flight = True
            return True
        return True

    def release_probe(self) -> None:
        self._half_open_probe_in_flight = False

    def record_success(self) -> None:
        if self._was_open:
            # Clear stale pre-cooldown failures so one future blip doesn't instantly re-trip
            self._outcomes.clear()
        self._outcomes.append(True)
        self._opened_until = 0.0
        self._was_open = False
        self._half_open_probe_in_flight = False

    def record_failure(self) -> None:
        self._outcomes.append(False)
        if self._half_open_probe_in_flight or self._was_open:
            self._opened_until = time.monotonic() + self.cooldown_seconds
            self._was_open = True
            self._half_open_probe_in_flight = False
            return
        if len(self._outcomes) >= self.min_samples and self.failure_rate >= self.failure_threshold:
            self._opened_until = time.monotonic() + self.cooldown_seconds
            self._was_open = True


class EmptyLLMResponseError(ValueError):
    """Raised when an OpenAI-compatible provider returns no completion choices."""


def _extract_json_block(text: str) -> dict[str, Any] | None:
    stripped = text.strip()
    try:
        loaded = json.loads(stripped)
        if isinstance(loaded, dict):
            return loaded
    except json.JSONDecodeError:
        pass

    # Prefer fenced JSON code blocks (last valid dict wins if CoT emitted multiple blocks)
    fenced_blocks = re.findall(r"```(?:json)?\s*([\s\S]*?)```", stripped, flags=re.IGNORECASE)
    for block in reversed(fenced_blocks):
        try:
            loaded = json.loads(block.strip())
            if isinstance(loaded, dict):
                return loaded
        except json.JSONDecodeError:
            pass

    decoder = json.JSONDecoder()
    pos = 0
    while True:
        idx = stripped.find("{", pos)
        if idx == -1:
            return None
        try:
            obj, _end = decoder.raw_decode(stripped, idx)
            if isinstance(obj, dict):
                return obj
        except json.JSONDecodeError:
            pass
        pos = idx + 1


def _is_reasoning_model(model: str) -> bool:
    lower = (model or "").strip().lower()
    return (
        lower.startswith(("o1", "o3", "o4", "gpt-5"))
        or "/o1" in lower
        or "/o3" in lower
        or "/o4" in lower
        or "deepseek-reasoner" in lower
    )


def _estimate_tokens(text: str, *, minimum: int = 40) -> int:
    if not text:
        return minimum
    cjk_chars = sum(1 for ch in text if "\u4e00" <= ch <= "\u9fff")
    other_chars = len(text) - cjk_chars
    approx = int(cjk_chars * 1.5 + other_chars * 0.28)
    return max(minimum, approx)


_MODEL_RATE_PREFIXES: tuple[tuple[str, tuple[Decimal, Decimal]], ...] = (
    ("gpt-4.1-mini", (Decimal("0.40"), Decimal("1.60"))),
    ("gpt-4.1-nano", (Decimal("0.10"), Decimal("0.40"))),
    ("gpt-4.1", (Decimal("2.00"), Decimal("8.00"))),
    ("gpt-4o-mini", (Decimal("0.15"), Decimal("0.60"))),
    ("gpt-4o", (Decimal("2.50"), Decimal("10.00"))),
    ("o4-mini", (Decimal("1.10"), Decimal("4.40"))),
    ("o3", (Decimal("2.00"), Decimal("8.00"))),
    ("claude-sonnet-4", (Decimal("3.00"), Decimal("15.00"))),
    ("claude-3-5", (Decimal("3.00"), Decimal("15.00"))),
    ("claude-3-7", (Decimal("3.00"), Decimal("15.00"))),
    ("deepseek-reasoner", (Decimal("0.55"), Decimal("2.19"))),
    ("deepseek-chat", (Decimal("0.27"), Decimal("1.10"))),
    ("gemini-3.5-flash-lite", (Decimal("0.10"), Decimal("0.40"))),
    ("gemini-3-flash", (Decimal("0.50"), Decimal("2.00"))),
    ("gemini-2.5-pro", (Decimal("1.25"), Decimal("10.00"))),
    ("gemini-2.5-flash", (Decimal("0.15"), Decimal("0.60"))),
    ("gemini-2.0-flash", (Decimal("0.10"), Decimal("0.40"))),
    ("qwen-max", (Decimal("1.60"), Decimal("6.40"))),
    ("qwen-plus", (Decimal("0.40"), Decimal("1.20"))),
    ("qwen-turbo", (Decimal("0.05"), Decimal("0.20"))),
    ("qwen", (Decimal("0.10"), Decimal("0.30"))),
)

_MAX_SHARED_BREAKERS = 512
_SHARED_BREAKERS: dict[tuple[str, str, str, str], SlidingWindowCircuitBreaker] = {}


def _estimate_cost(
    tier: str,
    prompt_tokens: int,
    completion_tokens: int,
    *,
    model_used: str = "",
) -> Decimal:
    # Reference blended pricing ($ per 1M tokens) for cost-reduction telemetry & Eval benchmarks
    lower_model = model_used.lower()
    in_rate = out_rate = None
    for prefix, pair in _MODEL_RATE_PREFIXES:
        if prefix in lower_model:
            in_rate, out_rate = pair
            break
    if in_rate is None or out_rate is None:
        rates = {
            "light": (Decimal("0.15"), Decimal("0.60")),
            "frontier": (Decimal("1.25"), Decimal("5.00")),
            "fallback": (Decimal("0.10"), Decimal("0.30")),
        }
        in_rate, out_rate = rates.get(tier, rates["light"])
    cost = (
        Decimal(prompt_tokens) * in_rate + Decimal(completion_tokens) * out_rate
    ) / Decimal(1_000_000)
    return cost.quantize(Decimal("0.000001"))


class TieredModelRouter:
    """Routes between Tier-1 light model, Tier-2 frontier model, and fallback provider."""

    def __init__(
        self,
        *,
        mock_mode: bool | None = None,
        circuit_breaker: SlidingWindowCircuitBreaker | None = None,
        byok_override: dict[str, str] | None = None,
    ) -> None:
        settings = get_settings()
        self.settings = settings
        self.byok_override = byok_override
        if byok_override is not None:
            self.mock_mode = False
        else:
            self.mock_mode = settings.llm_mock_mode if mock_mode is None else mock_mode
        self._shared_breaker = circuit_breaker
        self.circuit_breaker = circuit_breaker or SlidingWindowCircuitBreaker()
        self._breakers: dict[tuple[str, str], SlidingWindowCircuitBreaker] = {}
        self._clients: dict[tuple[str, str], AsyncOpenAI] = {}
        self._byok_http_clients: list[httpx.AsyncClient] = []

    def get_circuit_breaker(
        self,
        tier: str,
        base_url: str,
        *,
        model: str = "",
        api_key: str = "",
    ) -> SlidingWindowCircuitBreaker:
        """Return an isolated breaker per (tier, base_url, model, key_hash), or caller override."""
        if self._shared_breaker is not None:
            return self._shared_breaker
        key_hash = hashlib.sha256(api_key.encode("utf-8")).hexdigest()[:12] if api_key else ""
        key = (tier, base_url.rstrip("/"), model.lower(), key_hash)
        # Keep per-instance isolation for tests/callers inspecting _breakers while sharing across requests
        if key in self._breakers:
            return self._breakers[key]
        breaker = _SHARED_BREAKERS.get(key)
        if breaker is None:
            if len(_SHARED_BREAKERS) >= _MAX_SHARED_BREAKERS:
                evict_key = next(
                    (k for k, br in _SHARED_BREAKERS.items() if br.state == "CLOSED"),
                    next(iter(_SHARED_BREAKERS)),
                )
                _SHARED_BREAKERS.pop(evict_key, None)
            breaker = SlidingWindowCircuitBreaker()
            _SHARED_BREAKERS[key] = breaker
        self._breakers[key] = breaker
        return breaker

    def _has_real_key(self, api_key: str) -> bool:
        cleaned = (api_key or "").strip()
        if not cleaned:
            return False
        lower = cleaned.lower()
        return not any(lower.startswith(p) for p in ("your_", "replace_", "changeme", "placeholder"))

    def _get_client(
        self,
        base_url: str,
        api_key: str,
        *,
        http_client: httpx.AsyncClient | None = None,
    ) -> AsyncOpenAI:
        key = (base_url, api_key)
        client = self._clients.get(key)
        if client is None:
            kwargs: dict[str, Any] = {
                "base_url": base_url,
                "api_key": api_key,
                "timeout": 30.0,
                "max_retries": 0,
            }
            if http_client is not None:
                kwargs["http_client"] = http_client
            client = AsyncOpenAI(**kwargs)
            self._clients[key] = client
        return client

    async def aclose(self) -> None:
        clients = list(self._clients.values())
        self._clients.clear()
        http_clients = list(self._byok_http_clients)
        self._byok_http_clients.clear()
        for client in clients:
            try:
                await client.close()
            except Exception:
                logger.debug("Ignoring error while closing AsyncOpenAI client", exc_info=True)
        for hc in http_clients:
            try:
                await hc.aclose()
            except Exception:
                logger.debug("Ignoring error while closing BYOK httpx client", exc_info=True)

    async def _invoke_openai_compatible(
        self,
        *,
        base_url: str,
        api_key: str,
        model: str,
        system_prompt: str,
        user_prompt: str,
        timeout: float = 30.0,
        enforce_ssrf: bool = False,
    ) -> tuple[str, int, int]:
        http_client: httpx.AsyncClient | None = None
        if enforce_ssrf and (base_url, api_key) not in self._clients:
            target = await validate_public_api_base_url_target_async(base_url)
            http_client = build_ssrf_safe_httpx_client(target, timeout=timeout)
            self._byok_http_clients.append(http_client)

        client = self._get_client(base_url, api_key, http_client=http_client)
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]
        create_kwargs: dict[str, Any] = {
            "model": model,
            "timeout": timeout,
            "response_format": {"type": "json_object"},
            "messages": messages,
        }
        if not _is_reasoning_model(model):
            create_kwargs["temperature"] = 0.1
        try:
            response = await client.chat.completions.create(**create_kwargs)
        except BadRequestError:
            response = await client.chat.completions.create(
                model=model,
                timeout=timeout,
                messages=messages,
            )
        if not response.choices or response.choices[0].message is None:
            raise EmptyLLMResponseError(f"Provider returned empty choices for model '{model}'.")
        content = (response.choices[0].message.content or "").strip()
        usage = response.usage
        p_tok = (
            int(usage.prompt_tokens)
            if usage
            else _estimate_tokens(f"{system_prompt}\n{user_prompt}", minimum=50)
        )
        c_tok = int(usage.completion_tokens) if usage else _estimate_tokens(content, minimum=40)
        return content, p_tok, c_tok

    async def call_json(
        self,
        *,
        tier: ModelTier,
        system_prompt: str,
        user_prompt: str,
        mock_payload: dict[str, Any],
    ) -> LLMCallResult:
        """Call the selected tier with circuit-breaker failover, or return structured mock."""
        if self.mock_mode:
            content = json.dumps(mock_payload, ensure_ascii=False)
            p_tok = max(80, min(900, (len(system_prompt) + len(user_prompt)) // 4))
            c_tok = max(60, len(content) // 4)
            return LLMCallResult(
                content=content,
                parsed_json=mock_payload,
                model_used=f"mock-{tier}",
                tier_used=tier,
                prompt_tokens=p_tok,
                completion_tokens=c_tok,
                total_tokens=p_tok + c_tok,
                estimated_cost=_estimate_cost(tier, p_tok, c_tok),
                used_fallback=False,
            )

        is_byok = self.byok_override is not None
        if is_byok:
            assert self.byok_override is not None
            primary_url = (
                self.byok_override.get("base_url") or self.settings.tier1_base_url
            ).strip()
            primary_key = (self.byok_override.get("api_key") or "").strip()
            primary_model = (
                self.byok_override.get("model")
                or (self.settings.tier2_model if tier == "frontier" else self.settings.tier1_model)
            ).strip()
        elif tier == "frontier":
            primary_url = self.settings.tier2_base_url
            primary_key = self.settings.tier2_api_key
            primary_model = self.settings.tier2_model
        else:
            primary_url = self.settings.tier1_base_url
            primary_key = self.settings.tier1_api_key
            primary_model = self.settings.tier1_model

        fallback_url = self.settings.fallback_base_url
        fallback_key = self.settings.fallback_api_key
        fallback_model = self.settings.fallback_model

        primary_breaker = self.get_circuit_breaker(
            tier, primary_url, model=primary_model, api_key=primary_key
        )

        # Try primary only if circuit breaker permits (closed or single half-open probe)
        if self._has_real_key(primary_key) and primary_breaker.try_acquire_half_open_probe():
            try:
                invoke_kwargs: dict[str, Any] = {
                    "base_url": primary_url,
                    "api_key": primary_key,
                    "model": primary_model,
                    "system_prompt": system_prompt,
                    "user_prompt": user_prompt,
                }
                if is_byok:
                    invoke_kwargs["enforce_ssrf"] = True
                content, p_tok, c_tok = await self._invoke_openai_compatible(**invoke_kwargs)
                primary_breaker.record_success()
                parsed_json = _extract_json_block(content)
                return LLMCallResult(
                    content=content,
                    parsed_json=parsed_json,
                    model_used=primary_model,
                    tier_used=tier,
                    prompt_tokens=p_tok,
                    completion_tokens=c_tok,
                    total_tokens=p_tok + c_tok,
                    estimated_cost=_estimate_cost(tier, p_tok, c_tok, model_used=primary_model),
                    used_fallback=False,
                    degraded=(parsed_json is None),
                )
            except (
                APIError,
                APITimeoutError,
                RateLimitError,
                EmptyLLMResponseError,
                SSRFBlockedError,
                httpx.HTTPError,
                TimeoutError,
            ):
                primary_breaker.record_failure()
            except BaseException:
                primary_breaker.release_probe()
                raise

        # BYOK requests must NEVER fail over to the platform's paid fallback key!
        if not is_byok:
            fallback_breaker = (
                None
                if self._shared_breaker is not None
                else self.get_circuit_breaker(
                    "fallback", fallback_url, model=fallback_model, api_key=fallback_key
                )
            )
            if self._has_real_key(fallback_key) and (
                fallback_breaker is None or fallback_breaker.try_acquire_half_open_probe()
            ):
                try:
                    content, p_tok, c_tok = await self._invoke_openai_compatible(
                        base_url=fallback_url,
                        api_key=fallback_key,
                        model=fallback_model,
                        system_prompt=system_prompt,
                        user_prompt=user_prompt,
                    )
                    if fallback_breaker is not None:
                        fallback_breaker.record_success()
                    parsed_json = _extract_json_block(content)
                    return LLMCallResult(
                        content=content,
                        parsed_json=parsed_json,
                        model_used=fallback_model,
                        tier_used="fallback",
                        prompt_tokens=p_tok,
                        completion_tokens=c_tok,
                        total_tokens=p_tok + c_tok,
                        estimated_cost=_estimate_cost(
                            "fallback", p_tok, c_tok, model_used=fallback_model
                        ),
                        used_fallback=True,
                        degraded=(parsed_json is None),
                    )
                except (
                    APIError,
                    APITimeoutError,
                    RateLimitError,
                    EmptyLLMResponseError,
                    httpx.HTTPError,
                    TimeoutError,
                ):
                    if fallback_breaker is not None:
                        fallback_breaker.record_failure()
                except BaseException:
                    if fallback_breaker is not None:
                        fallback_breaker.release_probe()
                    raise

        # Last-resort graceful degradation if primary AND fallback both fail or are unconfigured
        logger.warning(
            "LLM provider (%s) failed/unavailable; returning deterministic degraded output (zero billed spend).",
            primary_model,
        )
        content = json.dumps(mock_payload, ensure_ascii=False)
        return LLMCallResult(
            content=content,
            parsed_json=mock_payload,
            model_used="fallback-local-deterministic",
            tier_used="fallback",
            prompt_tokens=0,
            completion_tokens=0,
            total_tokens=0,
            estimated_cost=Decimal("0.000000"),
            used_fallback=True,
            degraded=True,
        )

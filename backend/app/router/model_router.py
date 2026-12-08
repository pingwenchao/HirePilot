import json
import re
import time
from collections import deque
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Literal

import httpx
from openai import APIError, APITimeoutError, AsyncOpenAI, RateLimitError

from app.config import get_settings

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

    @property
    def is_open(self) -> bool:
        return time.monotonic() < self._opened_until

    @property
    def failure_rate(self) -> float:
        if not self._outcomes:
            return 0.0
        failures = sum(1 for ok in self._outcomes if not ok)
        return failures / len(self._outcomes)

    def record_success(self) -> None:
        self._outcomes.append(True)
        self._opened_until = 0.0

    def record_failure(self) -> None:
        self._outcomes.append(False)
        if len(self._outcomes) >= self.min_samples and self.failure_rate >= self.failure_threshold:
            self._opened_until = time.monotonic() + self.cooldown_seconds


def _extract_json_block(text: str) -> dict[str, Any] | None:
    stripped = text.strip()
    if stripped.startswith("```"):
        stripped = re.sub(r"^```(?:json)?\s*", "", stripped)
        stripped = re.sub(r"\s*```$", "", stripped)
    try:
        loaded = json.loads(stripped)
        return loaded if isinstance(loaded, dict) else None
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", stripped, flags=re.DOTALL)
        if not match:
            return None
        try:
            loaded = json.loads(match.group(0))
            return loaded if isinstance(loaded, dict) else None
        except json.JSONDecodeError:
            return None


def _estimate_cost(tier: str, prompt_tokens: int, completion_tokens: int) -> Decimal:
    # Reference blended pricing ($ per 1M tokens) for cost-reduction telemetry & Eval benchmarks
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
    ) -> None:
        settings = get_settings()
        self.settings = settings
        self.mock_mode = settings.llm_mock_mode if mock_mode is None else mock_mode
        self.circuit_breaker = circuit_breaker or SlidingWindowCircuitBreaker()

    def _has_real_key(self, api_key: str) -> bool:
        return bool(api_key) and not api_key.startswith("your_")

    async def _invoke_openai_compatible(
        self,
        *,
        base_url: str,
        api_key: str,
        model: str,
        system_prompt: str,
        user_prompt: str,
        timeout: float = 30.0,
    ) -> tuple[str, int, int]:
        client = AsyncOpenAI(
            base_url=base_url,
            api_key=api_key,
            timeout=timeout,
            max_retries=0,
        )
        response = await client.chat.completions.create(
            model=model,
            temperature=0.1,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        )
        content = (response.choices[0].message.content or "").strip()
        usage = response.usage
        p_tok = int(usage.prompt_tokens) if usage else max(50, len(user_prompt) // 4)
        c_tok = int(usage.completion_tokens) if usage else max(40, len(content) // 4)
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

        if tier == "frontier":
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

        # Try primary only if circuit breaker is closed and key is configured
        if not self.circuit_breaker.is_open and self._has_real_key(primary_key):
            try:
                content, p_tok, c_tok = await self._invoke_openai_compatible(
                    base_url=primary_url,
                    api_key=primary_key,
                    model=primary_model,
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                )
                self.circuit_breaker.record_success()
                return LLMCallResult(
                    content=content,
                    parsed_json=_extract_json_block(content),
                    model_used=primary_model,
                    tier_used=tier,
                    prompt_tokens=p_tok,
                    completion_tokens=c_tok,
                    total_tokens=p_tok + c_tok,
                    estimated_cost=_estimate_cost(tier, p_tok, c_tok),
                    used_fallback=False,
                )
            except (APIError, APITimeoutError, RateLimitError, httpx.HTTPError, TimeoutError):
                self.circuit_breaker.record_failure()

        # Circuit open or primary failed -> failover to fallback provider
        if self._has_real_key(fallback_key):
            content, p_tok, c_tok = await self._invoke_openai_compatible(
                base_url=fallback_url,
                api_key=fallback_key,
                model=fallback_model,
                system_prompt=system_prompt,
                user_prompt=user_prompt,
            )
            return LLMCallResult(
                content=content,
                parsed_json=_extract_json_block(content),
                model_used=fallback_model,
                tier_used="fallback",
                prompt_tokens=p_tok,
                completion_tokens=c_tok,
                total_tokens=p_tok + c_tok,
                estimated_cost=_estimate_cost("fallback", p_tok, c_tok),
                used_fallback=True,
            )

        # Last-resort graceful degradation if no keys configured at all
        content = json.dumps(mock_payload, ensure_ascii=False)
        p_tok = max(80, len(user_prompt) // 4)
        c_tok = max(60, len(content) // 4)
        return LLMCallResult(
            content=content,
            parsed_json=mock_payload,
            model_used="fallback-local-deterministic",
            tier_used="fallback",
            prompt_tokens=p_tok,
            completion_tokens=c_tok,
            total_tokens=p_tok + c_tok,
            estimated_cost=_estimate_cost("fallback", p_tok, c_tok),
            used_fallback=True,
        )

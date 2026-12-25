import asyncio
import hashlib
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path
from typing import Any, Protocol

import redis.asyncio as aioredis

from app.db.models import ResumeTask, ScreeningBatch
from app.queue.streams import get_parse_cache, set_parse_cache

StageCallback = Callable[[str, dict[str, Any]], Awaitable[None]]


@dataclass
class ProcessingResult:
    raw_text: str
    parsed_sections: dict[str, Any]
    github_verification: dict[str, Any]
    final_score: Decimal
    sub_scores: dict[str, float]
    evidence_quotes: list[dict[str, Any]]
    inflation_flags: list[dict[str, Any]]
    interview_questions: list[str]
    model_tier_used: str
    token_usage: int
    estimated_cost: Decimal
    latency_ms: int
    checkpoint_state: dict[str, Any]
    summary_embedding: list[float] | None = None


class ResumeProcessor(Protocol):
    async def process(
        self,
        task: ResumeTask,
        batch: ScreeningBatch,
        file_path: str,
        redis: aioredis.Redis,
        on_stage: StageCallback,
    ) -> ProcessingResult: ...


class MockResumeProcessor:
    """Deterministic async processor for Phase 2 queue/SSE/crash-recovery verification."""

    def __init__(self, stage_delay_sec: float = 0.01) -> None:
        self.stage_delay_sec = stage_delay_sec

    async def process(
        self,
        task: ResumeTask,
        batch: ScreeningBatch,
        file_path: str,
        redis: aioredis.Redis,
        on_stage: StageCallback,
    ) -> ProcessingResult:
        started = time.perf_counter()
        checkpoint: dict[str, Any] = dict(task.checkpoint_state or {})
        completed_stages: list[str] = list(checkpoint.get("completed_stages", []))
        cache_hit = bool(checkpoint.get("cache_hit", False))

        raw_text = task.raw_text or ""
        parsed_sections = dict(task.parsed_sections or {})
        owner_key = str(batch.owner_id) if batch.owner_id else None
        ws_key = str(batch.workspace_id) if batch.workspace_id else None

        # Stage 1: PARSING (skipped if L1 cache hit or already checkpointed)
        if "PARSING" not in completed_stages:
            cached = await get_parse_cache(
                redis, task.file_sha256, owner_id=owner_key, workspace_id=ws_key
            )
            if cached:
                raw_text = cached["raw_text"]
                parsed_sections = cached["parsed_sections"]
                cache_hit = True
            else:
                await on_stage("PARSING", {"cached": False})
                if self.stage_delay_sec > 0:
                    await asyncio.sleep(self.stage_delay_sec)
                raw_text = self._extract_text_fallback(file_path, task.filename)
                parsed_sections = {
                    "education": "Mock Education Section",
                    "experience": raw_text[:300],
                    "projects": f"Extracted from {task.filename}",
                    "skills": ["Python", "FastAPI", "PostgreSQL", "Redis"],
                    "github_urls": [],
                }
                await set_parse_cache(
                    redis,
                    task.file_sha256,
                    {"raw_text": raw_text, "parsed_sections": parsed_sections},
                    owner_id=owner_key,
                    workspace_id=ws_key,
                )
            completed_stages.append("PARSING")
            checkpoint.update(
                {
                    "cache_hit": cache_hit,
                    "completed_stages": completed_stages,
                    "raw_text": raw_text,
                    "parsed_sections": parsed_sections,
                }
            )
            await on_stage("PARSING", {"cached": cache_hit, "checkpoint": checkpoint})

        # Stage 2: ANALYZING
        if "ANALYZING" not in completed_stages:
            await on_stage("ANALYZING", {"cached": cache_hit})
            if self.stage_delay_sec > 0:
                await asyncio.sleep(self.stage_delay_sec)
            digest_num = int(hashlib.sha256(task.file_sha256.encode()).hexdigest()[:4], 16)
            base_score = 62.0 + (digest_num % 33)
            checkpoint["draft_score"] = base_score
            completed_stages.append("ANALYZING")
            checkpoint["completed_stages"] = completed_stages
            await on_stage("ANALYZING", {"cached": cache_hit, "checkpoint": checkpoint})

        # Stage 3: VERIFYING
        if "VERIFYING" not in completed_stages:
            await on_stage("VERIFYING", {"cached": cache_hit})
            if self.stage_delay_sec > 0:
                await asyncio.sleep(self.stage_delay_sec)
            checkpoint["github_verification"] = {
                "checked": False,
                "reason": "mock_phase2_verifier",
                "repos": [],
            }
            completed_stages.append("VERIFYING")
            checkpoint["completed_stages"] = completed_stages
            await on_stage("VERIFYING", {"cached": cache_hit, "checkpoint": checkpoint})

        # Stage 4: REFLECTING
        if "REFLECTING" not in completed_stages:
            await on_stage("REFLECTING", {"cached": cache_hit})
            if self.stage_delay_sec > 0:
                await asyncio.sleep(self.stage_delay_sec)
            completed_stages.append("REFLECTING")
            checkpoint["completed_stages"] = completed_stages

        final_num = float(checkpoint.get("draft_score", 75.0))
        model_tier = "light_plus_frontier" if final_num >= 65.0 else "light_only"
        token_usage = 420 if cache_hit else 980
        cost = Decimal("0.000420") if cache_hit else Decimal("0.000980")
        latency_ms = max(1, int((time.perf_counter() - started) * 1000))

        return ProcessingResult(
            raw_text=raw_text or checkpoint.get("raw_text", ""),
            parsed_sections=parsed_sections or checkpoint.get("parsed_sections", {}),
            github_verification=checkpoint.get("github_verification", {}),
            final_score=Decimal(f"{final_num:.2f}"),
            sub_scores={
                "experience": round(final_num * 0.30, 2),
                "project_depth": round(final_num * 0.30, 2),
                "impact": round(final_num * 0.25, 2),
                "originality": round(final_num * 0.15, 2),
            },
            evidence_quotes=[
                {
                    "dimension": "project_depth",
                    "quote": (raw_text or task.filename)[:120],
                    "note": f"Matched against JD for {batch.job_title}",
                    "verified_in_resume": bool(
                        raw_text and (raw_text or task.filename)[:120] in raw_text
                    ),
                }
            ],
            inflation_flags=[],
            interview_questions=[
                f"Walk through the architecture of your main project in {task.filename}.",
                "How did you validate performance metrics under concurrent load?",
                "What failure modes did you handle in production or testing?",
            ],
            model_tier_used=model_tier,
            token_usage=token_usage,
            estimated_cost=cost,
            latency_ms=latency_ms,
            checkpoint_state=checkpoint,
        )

    @staticmethod
    def _extract_text_fallback(file_path: str, filename: str) -> str:
        path = Path(file_path)
        if path.exists():
            raw_bytes = path.read_bytes()
            decoded = raw_bytes.decode("utf-8", errors="ignore").strip()
            if decoded and not decoded.startswith("%PDF"):
                return decoded
        return f"Resume content placeholder for {filename}"

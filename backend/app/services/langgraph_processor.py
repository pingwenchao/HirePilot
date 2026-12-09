import asyncio
import time
from decimal import Decimal
from typing import Any

import redis.asyncio as aioredis
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.agent.graph import build_screening_graph, infer_role_category
from app.agent.memory import retrieve_calibration_hints
from app.db.models import ResumeTask, ScreeningBatch
from app.queue.streams import get_parse_cache, set_parse_cache
from app.rag.embeddings import EmbeddingClient
from app.rag.parser import extract_text_from_file, parse_resume_sections
from app.rag.reranker import RerankClient
from app.rag.retriever import hybrid_search_benchmarks
from app.router.model_router import TieredModelRouter
from app.services.processor import ProcessingResult, StageCallback


class LangGraphResumeProcessor:
    """Full production processor combining L1 cache, Hybrid RAG, Memory, MCP, and LangGraph."""

    def __init__(
        self,
        session_factory: async_sessionmaker[AsyncSession],
        *,
        router: TieredModelRouter | None = None,
        embedding_client: EmbeddingClient | None = None,
        rerank_client: RerankClient | None = None,
        github_live_enabled: bool = False,
    ) -> None:
        self.session_factory = session_factory
        self.router = router or TieredModelRouter()
        self.embedding_client = embedding_client or EmbeddingClient()
        self.rerank_client = rerank_client or RerankClient()
        self.github_live_enabled = github_live_enabled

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

        raw_text = task.raw_text or checkpoint.get("raw_text", "")
        parsed_sections = dict(task.parsed_sections or checkpoint.get("parsed_sections", {}))

        # Step 1: Parse PDF with section-aware parser & Redis SHA-256 L1 cache
        if "PARSING" not in completed_stages or not raw_text:
            cached = await get_parse_cache(redis, task.file_sha256)
            if cached and cached.get("raw_text"):
                raw_text = cached["raw_text"]
                parsed_sections = cached["parsed_sections"]
                cache_hit = True
            else:
                await on_stage("PARSING", {"cached": False})
                raw_text = await asyncio.to_thread(extract_text_from_file, file_path)
                parsed_sections = parse_resume_sections(raw_text)
                await set_parse_cache(
                    redis,
                    task.file_sha256,
                    {"raw_text": raw_text, "parsed_sections": parsed_sections},
                )
            if "PARSING" not in completed_stages:
                completed_stages.append("PARSING")
            checkpoint.update(
                {
                    "cache_hit": cache_hit,
                    "completed_stages": list(completed_stages),
                    "raw_text": raw_text,
                    "parsed_sections": parsed_sections,
                }
            )
            await on_stage("PARSING", {"cached": cache_hit, "checkpoint": dict(checkpoint)})

        # Step 2: Retrieve Hybrid RAG benchmarks + Calibration Memory hints from PostgreSQL
        role_category = infer_role_category(batch.job_title, batch.jd_text)
        skills_text = " ".join(str(s) for s in parsed_sections.get("skills", [])[:12])
        query_text = (
            f"{batch.job_title} {skills_text} "
            f"{parsed_sections.get('projects', '')} {parsed_sections.get('experience', '')}"
        )[:1200]
        if not query_text.strip():
            query_text = raw_text[:800]

        async with self.session_factory() as db_session:
            rag_benchmarks = await hybrid_search_benchmarks(
                db_session,
                query_text=query_text,
                role_category=role_category,
                rrf_limit=10,
                top_k=3,
                embedding_client=self.embedding_client,
                rerank_client=self.rerank_client,
            )
            memory_records = await retrieve_calibration_hints(
                db_session,
                query_text=query_text,
                role_category=role_category,
                top_k=3,
                embedding_client=self.embedding_client,
            )
        memory_hints = [m["prompt_hint"] for m in memory_records]

        # Step 3: Execute 4-node LangGraph state machine with ANALYZING/VERIFYING checkpoints
        async def stage_notifier(stage: str) -> None:
            await on_stage(stage, {"cached": cache_hit})

        async def checkpoint_notifier(stage: str, stage_data: dict[str, Any]) -> None:
            if stage not in completed_stages:
                completed_stages.append(stage)
            checkpoint.update(stage_data)
            checkpoint["completed_stages"] = list(completed_stages)
            await on_stage(stage, {"cached": cache_hit, "checkpoint": dict(checkpoint)})

        graph = build_screening_graph(
            self.router,
            stage_notifier=stage_notifier,
            checkpoint_notifier=checkpoint_notifier,
            github_live_enabled=self.github_live_enabled,
        )
        initial_state: dict[str, Any] = {
            "task_id": str(task.id),
            "job_title": batch.job_title,
            "role_category": role_category,
            "jd_text": batch.jd_text,
            "rubric": dict(batch.rubric_json or checkpoint.get("rubric") or {}),
            "raw_text": raw_text,
            "parsed_resume": parsed_sections,
            "rag_benchmarks": rag_benchmarks,
            "memory_hints": memory_hints,
            "draft_eval": dict(checkpoint["draft_eval"]) if isinstance(checkpoint.get("draft_eval"), dict) else {},
            "github_report": dict(checkpoint["github_report"]) if isinstance(checkpoint.get("github_report"), dict) else {},
            "completed_stages": list(completed_stages),
            "loop_count": 0,
            "token_usage": int(checkpoint.get("token_usage", 0)),
            "estimated_cost": str(checkpoint.get("estimated_cost", "0")),
            "model_tier_used": str(checkpoint.get("model_tier_used", "light_only")),
        }
        final_state = await graph.ainvoke(initial_state)

        # Persist batch rubric on first run so subsequent resumes in same batch skip Planner!
        if not batch.rubric_json and final_state.get("rubric"):
            batch.rubric_json = final_state["rubric"]

        final_out = final_state["final_output"]
        checkpoint.update(
            {
                "cache_hit": cache_hit,
                "completed_stages": ["PARSING", "ANALYZING", "VERIFYING", "REFLECTING"],
                "rag_benchmarks_used": len(rag_benchmarks),
                "memory_hints_used": len(memory_hints),
                "reflection_loops": final_out.get("reflection_loops", 0),
                "low_confidence": final_out.get("low_confidence", False),
            }
        )
        latency_ms = max(1, int((time.perf_counter() - started) * 1000))

        return ProcessingResult(
            raw_text=raw_text,
            parsed_sections=parsed_sections,
            github_verification=final_out.get("github_verification", {}),
            final_score=Decimal(f"{float(final_out['final_score']):.2f}"),
            sub_scores=final_out.get("sub_scores", {}),
            evidence_quotes=final_out.get("evidence_quotes", []),
            inflation_flags=final_out.get("inflation_flags", []),
            interview_questions=final_out.get("interview_questions", []),
            model_tier_used=final_state.get("model_tier_used", "light_only"),
            token_usage=int(final_state.get("token_usage", 0)),
            estimated_cost=Decimal(final_state.get("estimated_cost", "0")),
            latency_ms=latency_ms,
            checkpoint_state=checkpoint,
        )

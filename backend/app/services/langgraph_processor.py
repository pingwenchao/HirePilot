import asyncio
import logging
import time
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import redis.asyncio as aioredis
from sqlalchemy import Text, cast, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.agent.graph import build_screening_graph, infer_role_category, plan_batch_rubric
from app.agent.memory import retrieve_calibration_hints
from app.agent.role_profiles import normalize_job_family
from app.auth.deps import extract_user_byok_override, extract_workspace_byok_override
from app.db.models import ResumeTask, ScreeningBatch, User, Workspace, WorkspaceMember
from app.queue.streams import get_parse_cache, set_parse_cache
from app.rag.embeddings import EmbeddingClient, EmbeddingServiceError
from app.rag.parser import extract_text_from_file, parse_resume_sections
from app.rag.reranker import RerankClient
from app.rag.retriever import hybrid_search_benchmarks
from app.router.model_router import TieredModelRouter
from app.services.pii_redactor import redact_parsed_sections, redact_pii_text
from app.services.processor import ProcessingResult, StageCallback

logger = logging.getLogger("hirepilot.services.langgraph_processor")

RELEASE_LOCK_LUA = """
if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
end
return 0
"""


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
        self._planner_locks: dict[str, asyncio.Lock] = {}

    def _get_planner_lock(self, batch_id: str) -> asyncio.Lock:
        if len(self._planner_locks) > 256:
            stale_keys = [k for k, lk in self._planner_locks.items() if not lk.locked()]
            for k in stale_keys[: len(stale_keys) // 2 + 1]:
                self._planner_locks.pop(k, None)
        lock = self._planner_locks.get(batch_id)
        if lock is None:
            lock = asyncio.Lock()
            self._planner_locks[batch_id] = lock
        return lock

    async def _ensure_batch_rubric(
        self,
        *,
        router: TieredModelRouter | None = None,
        batch: ScreeningBatch,
        role_category: str,
        redis: aioredis.Redis,
    ) -> tuple[dict[str, Any], int, Decimal, bool, bool]:
        """Single-flight planner guard preventing concurrent tasks from running Planner N times."""
        effective_router = router or self.router
        needs_planner_fill = bool(
            isinstance(batch.rubric_json, dict) and batch.rubric_json.get("needs_planner")
        )
        if batch.rubric_json and not needs_planner_fill:
            return (dict(batch.rubric_json), 0, Decimal(0), False, False)

        batch_key = str(batch.id)
        local_lock = self._get_planner_lock(batch_key)
        redis_lock_key = f"hirepilot:lock:planner:{batch_key}"
        lock_token = uuid4().hex

        async with local_lock:
            # Fast re-check after acquiring local lock
            async with self.session_factory() as db_session:
                existing = (
                    await db_session.execute(
                        select(ScreeningBatch.rubric_json).where(ScreeningBatch.id == batch.id)
                    )
                ).scalar_one_or_none()
            if existing and not (isinstance(existing, dict) and existing.get("needs_planner")):
                batch.rubric_json = dict(existing)
                return (dict(existing), 0, Decimal(0), False, False)

            acquired = False
            deadline = time.monotonic() + 35.0
            while time.monotonic() < deadline:
                try:
                    acquired = bool(
                        await redis.set(redis_lock_key, lock_token, nx=True, px=30000)
                    )
                except Exception:
                    logger.debug("Redis planner lock unavailable; proceeding with DB CAS.", exc_info=True)
                    break
                if acquired:
                    break
                await asyncio.sleep(0.1)
                async with self.session_factory() as db_session:
                    existing = (
                        await db_session.execute(
                            select(ScreeningBatch.rubric_json).where(ScreeningBatch.id == batch.id)
                        )
                    ).scalar_one_or_none()
                if existing and not (isinstance(existing, dict) and existing.get("needs_planner")):
                    batch.rubric_json = dict(existing)
                    return (dict(existing), 0, Decimal(0), False, False)

            try:
                async with self.session_factory() as db_session:
                    existing = (
                        await db_session.execute(
                            select(ScreeningBatch.rubric_json).where(ScreeningBatch.id == batch.id)
                        )
                    ).scalar_one_or_none()
                if existing and not (isinstance(existing, dict) and existing.get("needs_planner")):
                    batch.rubric_json = dict(existing)
                    return (dict(existing), 0, Decimal(0), False, False)

                rubric, _resolved_role, tok, cost, used_fallback, degraded = await plan_batch_rubric(
                    effective_router,
                    job_title=batch.job_title,
                    jd_text=batch.jd_text,
                    role_category=role_category,
                    job_family=normalize_job_family(
                        getattr(batch, "job_family", None),
                        job_title=batch.job_title,
                        jd_text=batch.jd_text,
                    ),
                )
                # Preserve custom user weights if provided when batch was created
                if isinstance(batch.rubric_json, dict) and batch.rubric_json.get("custom_weights"):
                    rubric = {
                        **rubric,
                        "weights": dict(batch.rubric_json.get("weights") or rubric.get("weights", {})),
                        "custom_weights": True,
                    }

                # Never permanently cache a degraded fallback rubric on the batch
                if degraded:
                    logger.warning(
                        "Planner degraded for batch %s; skipping DB persistence so subsequent tasks retry.",
                        batch.id,
                    )
                    return (rubric, tok, cost, used_fallback, True)

                # Conditional UPDATE ... WHERE rubric_json IS NULL or needs_planner=true so concurrent writers never clobber
                async with self.session_factory() as db_session:
                    if needs_planner_fill:
                        await db_session.execute(
                            update(ScreeningBatch)
                            .where(
                                ScreeningBatch.id == batch.id,
                                ScreeningBatch.rubric_json["needs_planner"].astext == "true",
                            )
                            .values(rubric_json=rubric)
                        )
                    else:
                        await db_session.execute(
                            update(ScreeningBatch)
                            .where(
                                ScreeningBatch.id == batch.id,
                                or_(
                                    ScreeningBatch.rubric_json.is_(None),
                                    cast(ScreeningBatch.rubric_json, Text) == "null",
                                ),
                            )
                            .values(rubric_json=rubric)
                        )
                    await db_session.commit()
                    canonical = (
                        await db_session.execute(
                            select(ScreeningBatch.rubric_json).where(ScreeningBatch.id == batch.id)
                        )
                    ).scalar_one_or_none()

                final_rubric = dict(canonical or rubric)
                batch.rubric_json = final_rubric
                return (final_rubric, tok, cost, used_fallback, degraded)
            finally:
                if acquired:
                    try:
                        await redis.eval(RELEASE_LOCK_LUA, 1, redis_lock_key, lock_token)
                    except Exception:  # noqa: BLE001
                        logger.debug("Ignoring error releasing planner lock %s", redis_lock_key)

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

        # Step 1: Parse PDF with section-aware parser & tenant/workspace-scoped Redis SHA-256 L1 cache
        owner_id = getattr(batch, "owner_id", None)
        workspace_id = getattr(batch, "workspace_id", None)
        owner_id_str = str(owner_id) if owner_id is not None else None
        workspace_id_str = str(workspace_id) if workspace_id is not None else None
        parse_started = time.perf_counter()
        if "PARSING" not in completed_stages or not raw_text:
            cached = await get_parse_cache(
                redis,
                task.file_sha256,
                owner_id=owner_id_str,
                workspace_id=workspace_id_str,
            )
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
                    owner_id=owner_id_str,
                    workspace_id=workspace_id_str,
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
        parse_ms = max(0, int((time.perf_counter() - parse_started) * 1000))

        # Fail-fast on scanned / image-only PDFs or empty documents instead of fabricating a score
        if len(raw_text.strip()) < 10:
            total_ms = max(1, int((time.perf_counter() - started) * 1000))
            checkpoint.update(
                {
                    "cache_hit": cache_hit,
                    "completed_stages": ["PARSING"],
                    "degraded": True,
                    "unparseable": True,
                    "low_confidence": True,
                }
            )
            return ProcessingResult(
                raw_text=raw_text,
                parsed_sections=parsed_sections,
                github_verification={"verified": False, "status": "skipped_unparseable", "profiles": [], "repos": []},
                final_score=Decimal("0.00"),
                sub_scores={"experience": 0.0, "project_depth": 0.0, "impact": 0.0, "originality": 0.0},
                evidence_quotes=[],
                inflation_flags=[
                    {
                        "type": "unparseable_document",
                        "matched": "empty_text",
                        "severity": "high",
                        "reason": "No extractable text found (likely a scanned image-only PDF; OCR required).",
                    }
                ],
                interview_questions=[],
                model_tier_used="unparseable",
                token_usage=0,
                estimated_cost=Decimal("0.000000"),
                latency_ms=total_ms,
                checkpoint_state=checkpoint,
            )

        # Step 2: Retrieve Hybrid RAG benchmarks + Calibration Memory hints from PostgreSQL
        rag_started = time.perf_counter()
        role_category = infer_role_category(batch.job_title, batch.jd_text)
        skills_text = " ".join(str(s) for s in parsed_sections.get("skills", [])[:12])
        query_text = (
            f"{batch.job_title} {skills_text} "
            f"{parsed_sections.get('projects', '')} {parsed_sections.get('experience', '')}"
        )[:1200]
        if not query_text.strip():
            query_text = raw_text[:800]

        # Determine per-task billing mode & billing user (prevents teammate reruns from hijacking private BYOK)
        cp_billing_mode = checkpoint.get("billing_mode")
        effective_billing_mode = str(
            cp_billing_mode or getattr(batch, "billing_mode", "free") or "free"
        )
        raw_billed_uid = checkpoint.get("billed_user_id")
        billing_user_id = owner_id
        if raw_billed_uid:
            try:
                billing_user_id = UUID(str(raw_billed_uid))
            except ValueError:
                billing_user_id = owner_id

        # Short Session A (DB-only, no outbound HTTP): resolve BYOK override
        byok_override: dict[str, str] | None = None
        if effective_billing_mode in ("personal_byok", "workspace_byok"):
            async with self.session_factory() as db_session:
                ws_obj = (
                    await db_session.get(Workspace, workspace_id)
                    if workspace_id is not None
                    else None
                )
                if effective_billing_mode == "workspace_byok":
                    byok_override = extract_workspace_byok_override(ws_obj)
                    if byok_override is None:
                        raise RuntimeError(
                            "Workspace Shared BYOK credentials required for this batch were removed; reconnect BYOK to resume."
                        )
                else:
                    ws_override = extract_workspace_byok_override(ws_obj)
                    if ws_override is not None:
                        byok_override = ws_override
                    else:
                        billing_user = (
                            await db_session.get(User, billing_user_id)
                            if billing_user_id is not None
                            else None
                        )
                        if ws_obj is not None and billing_user is not None:
                            membership = (
                                await db_session.execute(
                                    select(WorkspaceMember.id).where(
                                        WorkspaceMember.workspace_id == workspace_id,
                                        WorkspaceMember.user_id == billing_user.id,
                                    )
                                )
                            ).scalar_one_or_none()
                            if membership is None:
                                billing_user = None
                        byok_override = extract_user_byok_override(billing_user)
                        if byok_override is None:
                            raise RuntimeError(
                                "BYOK credentials required for this task were removed; reconnect BYOK to resume."
                            )

        # Compute query embedding OUTSIDE any DB session to avoid IDLE IN TRANSACTION
        query_vec: list[float] | None = None
        try:
            query_vec = await self.embedding_client.embed_text(query_text)
        except EmbeddingServiceError as exc:
            logger.warning(
                "Embedding service unavailable (%s); degrading RAG to lexical-only and skipping memory hints.",
                exc,
            )

        # Short Session B (SQL-only, zero outbound HTTP)
        async with self.session_factory() as db_session:
            rag_benchmarks = await hybrid_search_benchmarks(
                db_session,
                query_text=query_text,
                role_category=role_category,
                owner_id=owner_id,
                workspace_id=workspace_id,
                rrf_limit=10,
                top_k=3,
                embedding_client=self.embedding_client,
                rerank_client=self.rerank_client,
                precomputed_vector=query_vec,
                skip_embedding=True,
                apply_rerank=False,
            )
            memory_records = await retrieve_calibration_hints(
                db_session,
                query_text=query_text,
                role_category=role_category,
                owner_id=owner_id,
                workspace_id=workspace_id,
                top_k=3,
                embedding_client=self.embedding_client,
                precomputed_vector=query_vec,
                skip_embedding=True,
            )

        # Execute external reranker OUTSIDE any DB session (skip if already reranked)
        if rag_benchmarks and any(
            isinstance(item, dict) and item.get("rerank_score") is None for item in rag_benchmarks
        ):
            rag_benchmarks = await self.rerank_client.rerank(
                query=query_text,
                candidates=rag_benchmarks,
                top_n=3,
            )
        memory_hints = [m["prompt_hint"] for m in memory_records]
        rag_ms = max(0, int((time.perf_counter() - rag_started) * 1000))

        # Step 2.5: Ensure batch rubric via single-flight planner lock (NEVER mutate shared self.router!)
        task_router = (
            TieredModelRouter(byok_override=byok_override)
            if byok_override
            else self.router
        )
        try:
            planner_started = time.perf_counter()
            existing_rubric = batch.rubric_json or checkpoint.get("rubric") or {}
            needs_planner = not existing_rubric or bool(
                isinstance(existing_rubric, dict) and existing_rubric.get("needs_planner")
            )
            planner_cached = not needs_planner
            initial_rubric = dict(existing_rubric) if not needs_planner else {}
            planner_tokens = 0
            planner_cost = Decimal(0)
            planner_fallback = False
            planner_degraded = False
            if needs_planner:
                (
                    initial_rubric,
                    planner_tokens,
                    planner_cost,
                    planner_fallback,
                    planner_degraded,
                ) = await self._ensure_batch_rubric(
                    router=task_router,
                    batch=batch,
                    role_category=role_category,
                    redis=redis,
                )
                if planner_tokens == 0 and batch.rubric_json:
                    planner_cached = True
            planner_ms = max(0, int((time.perf_counter() - planner_started) * 1000))

            # Step 3: Execute 4-node LangGraph state machine with ANALYZING/VERIFYING checkpoints
            graph_started = time.perf_counter()
            async def stage_notifier(stage: str) -> None:
                await on_stage(stage, {"cached": cache_hit})

            async def checkpoint_notifier(stage: str, stage_data: dict[str, Any]) -> None:
                if stage not in completed_stages:
                    completed_stages.append(stage)
                checkpoint.update(stage_data)
                checkpoint["completed_stages"] = list(completed_stages)
                await on_stage(stage, {"cached": cache_hit, "checkpoint": dict(checkpoint)})

            graph = build_screening_graph(
                task_router,
                stage_notifier=stage_notifier,
                checkpoint_notifier=checkpoint_notifier,
                github_live_enabled=self.github_live_enabled,
            )
            initial_tokens = int(checkpoint.get("token_usage", 0)) + planner_tokens
            initial_cost = Decimal(str(checkpoint.get("estimated_cost", "0"))) + planner_cost
            initial_tier = "fallback" if planner_fallback else str(checkpoint.get("model_tier_used", "light_only"))
            initial_degraded = bool(checkpoint.get("degraded", False)) or planner_degraded
            is_blind = bool(getattr(batch, "blind_mode", False))
            llm_raw_text = redact_pii_text(raw_text) if is_blind else raw_text
            llm_parsed_resume = (
                (redact_parsed_sections(parsed_sections) or {}) if is_blind else parsed_sections
            )
            initial_state: dict[str, Any] = {
                "task_id": str(task.id),
                "job_title": batch.job_title,
                "job_family": normalize_job_family(
                    getattr(batch, "job_family", None),
                    job_title=batch.job_title,
                    jd_text=batch.jd_text,
                ),
                "role_category": role_category,
                "jd_text": batch.jd_text,
                "rubric": initial_rubric,
                "raw_text": llm_raw_text,
                "parsed_resume": llm_parsed_resume,
                "rag_benchmarks": rag_benchmarks,
                "memory_hints": memory_hints,
                "draft_eval": dict(checkpoint["draft_eval"]) if isinstance(checkpoint.get("draft_eval"), dict) else {},
                "github_report": dict(checkpoint["github_report"]) if isinstance(checkpoint.get("github_report"), dict) else {},
                "completed_stages": list(completed_stages),
                "loop_count": 0,
                "token_usage": initial_tokens,
                "estimated_cost": str(initial_cost),
                "model_tier_used": initial_tier,
                "degraded": initial_degraded,
            }
            final_state = await graph.ainvoke(initial_state)
            graph_ms = max(0, int((time.perf_counter() - graph_started) * 1000))
        finally:
            if task_router is not self.router:
                await task_router.aclose()

        # Persist batch rubric on first run so subsequent resumes in same batch skip Planner!
        if (
            not batch.rubric_json
            and final_state.get("rubric")
            and not final_state.get("degraded", False)
        ):
            batch.rubric_json = final_state["rubric"]

        final_out = final_state["final_output"]
        latency_ms = max(1, int((time.perf_counter() - started) * 1000))
        rag_hits_trace = [
            {
                "tier_label": str(item.get("tier_label", "")),
                "role_category": str(item.get("role_category", "")),
                "section_type": str(item.get("section_type", "")),
                "rrf_score": round(float(item.get("rrf_score", 0.0)), 4),
                "rerank_score": (
                    round(float(item["rerank_score"]), 4)
                    if item.get("rerank_score") is not None
                    else None
                ),
                "snippet": str(item.get("content", ""))[:220],
            }
            for item in rag_benchmarks[:3]
            if isinstance(item, dict)
        ]
        execution_mode = (
            "mock"
            if getattr(task_router, "mock_mode", False)
            else (getattr(batch, "billing_mode", "free") or "free")
        )
        trace_payload = {
            "execution_mode": execution_mode,
            "cache_hit": cache_hit,
            "planner_cached": planner_cached,
            "role_category": role_category,
            "rag_hits": rag_hits_trace,
            "memory_hints": [str(h)[:240] for h in memory_hints[:3]],
            "github_status": str((final_out.get("github_verification") or {}).get("status", "skipped")),
            "reflection_loops": int(final_out.get("reflection_loops", 0)),
            "model_tier_used": str(final_state.get("model_tier_used", "light_only")),
            "degraded": bool(final_out.get("degraded", False)),
            "timings_ms": {
                "parse": parse_ms,
                "rag": rag_ms,
                "planner": planner_ms,
                "agent_graph": graph_ms,
                "total": latency_ms,
            },
        }
        checkpoint.update(
            {
                "cache_hit": cache_hit,
                "completed_stages": ["PARSING", "ANALYZING", "VERIFYING", "REFLECTING"],
                "rag_benchmarks_used": len(rag_benchmarks),
                "memory_hints_used": len(memory_hints),
                "reflection_loops": final_out.get("reflection_loops", 0),
                "low_confidence": final_out.get("low_confidence", False),
                "degraded": bool(final_out.get("degraded", False)),
                "resume_truncated": bool(final_out.get("resume_truncated", False)),
                "trace": trace_payload,
            }
        )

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
            summary_embedding=query_vec,
        )

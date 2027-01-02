import logging
import re
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated, Any
from uuid import uuid4

from fastapi import Depends, FastAPI, Query, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from redis.exceptions import RedisError
from sqlalchemy import and_, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.apply import public_router as public_apply_router
from app.api.apply import router as apply_router
from app.api.auth import router as auth_router
from app.api.batches import router as batches_router
from app.api.benchmarks import router as benchmarks_router
from app.api.candidates import router as candidates_router
from app.api.evals import router as evals_router
from app.api.memory import router as memory_router
from app.api.scorecards import public_router as public_interviews_router
from app.api.scorecards import router as scorecards_router
from app.api.shares import public_router as public_shares_router
from app.api.shares import router as shares_router
from app.api.tasks import router as tasks_router
from app.api.templates import router as templates_router
from app.api.workspaces import public_router as public_invites_router
from app.api.workspaces import router as workspaces_router
from app.auth.deps import ActiveScope, get_active_scope, get_user_quota
from app.auth.security import validate_runtime_security
from app.config import get_settings
from app.db.models import (
    BenchmarkChunk,
    CalibrationMemory,
    InterviewScorecard,
    ResumeTask,
    ScreeningBatch,
)
from app.db.redis_client import check_redis_health, close_redis, get_redis
from app.db.session import check_postgres_health, close_engine, get_db
from app.logging_utils import configure_logging, request_id_ctx
from app.queue.streams import WORKER_HEARTBEAT_REDIS_KEY
from app.schemas import BatchAnalyticsPoint, RecruitingOpsResponse, SystemMetricsResponse
from app.services.recruiting_ops import compute_recruiting_ops

REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,128}$")


class RequestIDMiddleware:
    """Pure ASGI middleware that attaches X-Request-ID without buffering SSE streams."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        incoming_id = ""
        for header_name, header_val in scope.get("headers", []):
            if header_name.lower() == b"x-request-id":
                candidate = header_val.decode("latin-1").strip()
                if REQUEST_ID_RE.fullmatch(candidate):
                    incoming_id = candidate
                break

        request_id = incoming_id or uuid4().hex
        scope.setdefault("state", {})["request_id"] = request_id
        encoded_id = request_id.encode("latin-1")

        async def send_with_request_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                headers.append((b"x-request-id", encoded_id))
                message = {**message, "headers": headers}
            await send(message)

        token = request_id_ctx.set(request_id)
        try:
            await self.app(scope, receive, send_with_request_id)
        finally:
            request_id_ctx.reset(token)


class SecurityHeadersMiddleware:
    """Pure ASGI middleware injecting defensive HTTP security headers without buffering SSE."""

    def __init__(
        self,
        app: ASGIApp,
        *,
        is_production: bool = False,
        frame_ancestors: list[str] | None = None,
    ) -> None:
        self.app = app
        self.is_production = is_production
        deduped_ancestors: list[str] = ["'self'"]
        for origin in frame_ancestors or []:
            clean = origin.strip().rstrip("/")
            if clean and clean not in deduped_ancestors:
                deduped_ancestors.append(clean)
        self._frame_ancestors_csp = f"frame-ancestors {' '.join(deduped_ancestors)}".encode("ascii")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = str(scope.get("path", ""))
        allow_iframe = path.startswith("/api/v1/tasks/") and path.endswith("/file")

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                headers.append((b"x-content-type-options", b"nosniff"))
                headers.append((b"referrer-policy", b"strict-origin-when-cross-origin"))
                headers.append(
                    (b"permissions-policy", b"camera=(), microphone=(), geolocation=()")
                )
                if not allow_iframe:
                    headers.append((b"x-frame-options", b"DENY"))
                else:
                    headers.append((b"content-security-policy", self._frame_ancestors_csp))
                if self.is_production:
                    headers.append(
                        (
                            b"strict-transport-security",
                            b"max-age=31536000; includeSubDomains",
                        )
                    )
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_headers)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    validate_runtime_security()
    yield
    await close_redis()
    await close_engine()


def create_app() -> FastAPI:
    settings = get_settings()
    is_prod = settings.app_env.strip().lower() == "production"
    configure_logging(settings.log_level, json_format=settings.json_logs or is_prod)
    app = FastAPI(
        title="HirePilot API",
        description=(
            "Full-stack multi-agent technical resume screening, Hybrid RAG benchmark matching, "
            "and anti-inflation verification platform."
        ),
        version="0.1.0",
        lifespan=lifespan,
    )

    cors_origins = settings.cors_origins_list
    allow_wildcard = "*" in cors_origins
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=not allow_wildcard,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_middleware(
        SecurityHeadersMiddleware,
        is_production=is_prod,
        frame_ancestors=settings.cors_origins_list,
    )
    app.add_middleware(RequestIDMiddleware)

    app.include_router(auth_router)
    app.include_router(apply_router)
    app.include_router(public_apply_router)
    app.include_router(batches_router)
    app.include_router(benchmarks_router)
    app.include_router(candidates_router)
    app.include_router(evals_router)
    app.include_router(memory_router)
    app.include_router(tasks_router)
    app.include_router(templates_router)
    app.include_router(shares_router)
    app.include_router(public_shares_router)
    app.include_router(scorecards_router)
    app.include_router(public_interviews_router)
    app.include_router(workspaces_router)
    app.include_router(public_invites_router)

    @app.get("/api/v1/system/recruiting-ops", response_model=RecruitingOpsResponse, tags=["system"])
    async def recruiting_ops_metrics(
        scope: Annotated[ActiveScope, Depends(get_active_scope)],
        db: Annotated[AsyncSession, Depends(get_db)],
        days: Annotated[str, Query()] = "30",
        job_family: Annotated[str, Query()] = "all",
    ) -> RecruitingOpsResponse:
        return await compute_recruiting_ops(db, scope, days=days, job_family=job_family)

    @app.get("/api/v1/system/metrics", response_model=SystemMetricsResponse, tags=["system"])
    async def system_metrics(
        scope: Annotated[ActiveScope, Depends(get_active_scope)],
        db: Annotated[AsyncSession, Depends(get_db)],
    ) -> SystemMetricsResponse:
        uid = scope.user.id
        ws_id = scope.workspace_id
        batch_scope_cond = (
            ScreeningBatch.workspace_id == ws_id
            if ws_id is not None
            else and_(ScreeningBatch.workspace_id.is_(None), ScreeningBatch.owner_id == uid)
        )
        batch_count = int(
            (await db.execute(select(func.count(ScreeningBatch.id)).where(batch_scope_cond))).scalar_one()
        )
        task_count = int(
            (
                await db.execute(
                    select(func.count(ResumeTask.id))
                    .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
                    .where(batch_scope_cond)
                )
            ).scalar_one()
        )
        succeeded_count = int(
            (
                await db.execute(
                    select(func.count(ResumeTask.id))
                    .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
                    .where(batch_scope_cond, ResumeTask.status == "SUCCEEDED")
                )
            ).scalar_one()
        )
        failed_count = int(
            (
                await db.execute(
                    select(func.count(ResumeTask.id))
                    .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
                    .where(batch_scope_cond, ResumeTask.status == "FAILED")
                )
            ).scalar_one()
        )
        public_bench_cond = and_(
            BenchmarkChunk.owner_id.is_(None), BenchmarkChunk.workspace_id.is_(None)
        )
        owned_bench_cond = (
            BenchmarkChunk.workspace_id == ws_id
            if ws_id is not None
            else and_(BenchmarkChunk.workspace_id.is_(None), BenchmarkChunk.owner_id == uid)
        )
        benchmark_count = int(
            (
                await db.execute(
                    select(func.count(BenchmarkChunk.id)).where(
                        or_(public_bench_cond, owned_bench_cond)
                    )
                )
            ).scalar_one()
        )
        mem_scope_cond = (
            CalibrationMemory.workspace_id == ws_id
            if ws_id is not None
            else and_(CalibrationMemory.workspace_id.is_(None), CalibrationMemory.owner_id == uid)
        )
        memory_count = int(
            (
                await db.execute(
                    select(func.count(CalibrationMemory.id)).where(mem_scope_cond)
                )
            ).scalar_one()
        )
        totals_row = (
            await db.execute(
                select(
                    func.coalesce(func.sum(ScreeningBatch.total_tokens), 0),
                    func.coalesce(func.sum(ScreeningBatch.estimated_cost), 0),
                ).where(batch_scope_cond)
            )
        ).one()

        tier_rows = (
            await db.execute(
                select(ResumeTask.model_tier_used, func.count(ResumeTask.id))
                .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
                .where(batch_scope_cond)
                .group_by(ResumeTask.model_tier_used)
            )
        ).all()
        tier_dist = {"light_only": 0, "light_plus_frontier": 0, "fallback": 0, "other": 0}
        for tier_val, cnt in tier_rows:
            if tier_val in {"light_only", "light_plus_frontier", "fallback"}:
                tier_dist[str(tier_val)] += int(cnt)
            elif tier_val is not None:
                tier_dist["other"] += int(cnt)

        pipeline_rows = (
            await db.execute(
                select(ResumeTask.pipeline_stage, func.count(ResumeTask.id))
                .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
                .where(batch_scope_cond)
                .group_by(ResumeTask.pipeline_stage)
            )
        ).all()
        pipeline_counts = {
            "NEW": 0,
            "SHORTLISTED": 0,
            "INTERVIEWING": 0,
            "OFFER": 0,
            "REJECTED": 0,
        }
        for stage_val, cnt in pipeline_rows:
            key = str(stage_val or "NEW")
            pipeline_counts[key] = pipeline_counts.get(key, 0) + int(cnt)

        flagged_expr = and_(
            ResumeTask.inflation_flags.is_not(None),
            func.jsonb_typeof(ResumeTask.inflation_flags) == "array",
            func.jsonb_array_length(ResumeTask.inflation_flags) > 0,
        )
        agg_row = (
            await db.execute(
                select(
                    func.avg(ResumeTask.final_score),
                    func.count(ResumeTask.id).filter(ResumeTask.final_score.is_not(None)),
                    func.count(ResumeTask.id).filter(ResumeTask.final_score >= 72),
                    func.count(ResumeTask.id).filter(ResumeTask.final_score >= 85),
                    func.count(ResumeTask.id).filter(
                        and_(ResumeTask.final_score >= 72, ResumeTask.final_score < 85)
                    ),
                    func.count(ResumeTask.id).filter(
                        and_(ResumeTask.final_score >= 55, ResumeTask.final_score < 72)
                    ),
                    func.count(ResumeTask.id).filter(ResumeTask.final_score < 55),
                    func.count(ResumeTask.id).filter(
                        and_(ResumeTask.status == "SUCCEEDED", flagged_expr)
                    ),
                    func.count(ResumeTask.id).filter(
                        and_(
                            ResumeTask.checkpoint_state.is_not(None),
                            ResumeTask.checkpoint_state["cache_hit"].as_boolean().is_(True),
                        )
                    ),
                )
                .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
                .where(batch_scope_cond)
            )
        ).one()

        avg_raw = agg_row[0]
        scored_count = int(agg_row[1] or 0)
        top_pick_count = int(agg_row[2] or 0)
        score_buckets = {
            "85-100": int(agg_row[3] or 0),
            "72-84": int(agg_row[4] or 0),
            "55-71": int(agg_row[5] or 0),
            "0-54": int(agg_row[6] or 0),
        }
        flagged_total = int(agg_row[7] or 0)
        cache_hit_total = int(agg_row[8] or 0)

        recent_batch_rows = (
            await db.execute(
                select(
                    ScreeningBatch.id,
                    ScreeningBatch.job_title,
                    ScreeningBatch.total_files,
                    ScreeningBatch.completed_files,
                    ScreeningBatch.created_at,
                )
                .where(batch_scope_cond)
                .order_by(desc(ScreeningBatch.created_at))
                .limit(8)
            )
        ).all()
        recent_ids = [b_id for b_id, *_ in recent_batch_rows]
        batch_agg: dict[str, tuple[float | None, int, int]] = {}
        if recent_ids:
            recent_agg_rows = (
                await db.execute(
                    select(
                        ResumeTask.batch_id,
                        func.avg(ResumeTask.final_score),
                        func.count(ResumeTask.id).filter(flagged_expr),
                        func.count(ResumeTask.id).filter(
                            ResumeTask.pipeline_stage.in_(
                                ("SHORTLISTED", "INTERVIEWING", "OFFER")
                            )
                        ),
                    )
                    .where(ResumeTask.batch_id.in_(recent_ids))
                    .group_by(ResumeTask.batch_id)
                )
            ).all()
            for r_bid, r_avg, r_flag, r_short in recent_agg_rows:
                batch_agg[str(r_bid)] = (
                    round(float(r_avg), 1) if r_avg is not None else None,
                    int(r_flag or 0),
                    int(r_short or 0),
                )

        recent_batches: list[BatchAnalyticsPoint] = []
        for b_id, b_title, b_total, b_completed, b_created_at in recent_batch_rows:
            b_avg, b_flag, b_short = batch_agg.get(str(b_id), (None, 0, 0))
            recent_batches.append(
                BatchAnalyticsPoint(
                    id=str(b_id),
                    job_title=b_title,
                    total_files=int(b_total),
                    completed_files=int(b_completed),
                    avg_score=b_avg,
                    flagged_count=b_flag,
                    shortlisted_count=b_short,
                    created_at=b_created_at.isoformat() if b_created_at is not None else "",
                )
            )

        sc_agg_row = (
            await db.execute(
                select(
                    func.count(InterviewScorecard.id).filter(
                        InterviewScorecard.status == "SUBMITTED"
                    ),
                    func.count(InterviewScorecard.id).filter(
                        and_(
                            InterviewScorecard.status == "SUBMITTED",
                            InterviewScorecard.overall_verdict.in_(("STRONG_HIRE", "HIRE")),
                        )
                    ),
                    func.count(InterviewScorecard.id).filter(
                        and_(
                            InterviewScorecard.status == "SUBMITTED",
                            func.coalesce(ResumeTask.ai_original_score, ResumeTask.final_score)
                            >= 72,
                        )
                    ),
                    func.count(InterviewScorecard.id).filter(
                        and_(
                            InterviewScorecard.status == "SUBMITTED",
                            func.coalesce(ResumeTask.ai_original_score, ResumeTask.final_score)
                            >= 72,
                            InterviewScorecard.overall_verdict.in_(("STRONG_HIRE", "HIRE")),
                        )
                    ),
                    func.count(InterviewScorecard.id).filter(
                        InterviewScorecard.calibration_applied.is_(True)
                    ),
                )
                .join(ResumeTask, InterviewScorecard.task_id == ResumeTask.id)
                .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
                .where(batch_scope_cond)
            )
        ).one()
        submitted_scorecards = int(sc_agg_row[0] or 0)
        hire_verdicts = int(sc_agg_row[1] or 0)
        ai_top_interviewed = int(sc_agg_row[2] or 0)
        ai_top_passed = int(sc_agg_row[3] or 0)
        calibrated_count = int(sc_agg_row[4] or 0)
        ai_hit_rate = (
            round((ai_top_passed / ai_top_interviewed) * 100.0, 1)
            if ai_top_interviewed > 0
            else None
        )

        avg_score = round(float(avg_raw), 1) if avg_raw is not None else None
        top_pick_rate = round((top_pick_count / scored_count) * 100.0, 1) if scored_count > 0 else 0.0
        inflation_rate = round((flagged_total / succeeded_count) * 100.0, 1) if succeeded_count > 0 else 0.0
        cache_hit_rate = round((cache_hit_total / task_count) * 100.0, 1) if task_count > 0 else 0.0
        insights = {
            "avg_score": avg_score,
            "top_pick_rate": top_pick_rate,
            "inflation_rate": inflation_rate,
            "cache_hit_rate": cache_hit_rate,
            "submitted_scorecards": submitted_scorecards,
            "hire_verdicts": hire_verdicts,
            "ai_top_pick_interviewed": ai_top_interviewed,
            "ai_hit_rate": ai_hit_rate,
            "calibrated_count": calibrated_count,
        }
        quota_cfg = get_user_quota(scope.user, scope.workspace)
        quota_info = {
            "role": scope.user.role,
            "plan": quota_cfg["plan"],
            "byok_unlocked": quota_cfg["byok_unlocked"],
            "byok_source": quota_cfg["byok_source"],
            "batches_used": batch_count,
            "max_batches": quota_cfg["max_batches"],
            "max_files_per_batch": quota_cfg["max_files_per_batch"],
            "max_workspaces": quota_cfg["max_workspaces"],
            "free_resumes_used": quota_cfg["free_resumes_used"],
            "free_resumes_limit": quota_cfg["free_resumes_limit"],
            "free_ai_calls_used": quota_cfg["free_ai_calls_used"],
            "free_ai_calls_limit": quota_cfg["free_ai_calls_limit"],
        }

        stream_length = 0
        dlq_length = 0
        worker_alive = False
        heartbeat_age: float | None = None
        try:
            redis = get_redis()
            stream_length = int(await redis.xlen(settings.redis_stream_key))
            dlq_length = int(await redis.xlen(settings.redis_dlq_key))
            raw_hb = await redis.get(WORKER_HEARTBEAT_REDIS_KEY)
            if raw_hb is not None:
                age = max(0.0, time.time() - float(raw_hb))
                heartbeat_age = round(age, 1)
                worker_alive = age < 45.0
        except (RedisError, ValueError, TypeError, OSError) as exc:
            logging.getLogger("hirepilot.main").debug("Redis unavailable in /metrics: %s", exc)

        return SystemMetricsResponse(
            runtime={
                "llm_mock_mode": settings.llm_mock_mode,
                "worker_concurrency": settings.worker_concurrency,
                "tier1_model": settings.tier1_model,
                "tier2_model": settings.tier2_model,
                "fallback_model": settings.fallback_model,
                "embedding_model": settings.embedding_model,
                "rerank_enabled": settings.rerank_enabled,
            },
            counts={
                "batches": batch_count,
                "tasks": task_count,
                "succeeded_tasks": succeeded_count,
                "failed_tasks": failed_count,
                "benchmarks": benchmark_count,
                "memory_rules": memory_count,
                "total_tokens": int(totals_row[0] or 0),
                "estimated_cost": float(totals_row[1] or 0),
            },
            tier_distribution=tier_dist,
            score_buckets=score_buckets,
            pipeline_counts=pipeline_counts,
            insights=insights,
            recent_batches=recent_batches,
            quota=quota_info,
            queue={
                "stream_length": stream_length,
                "dlq_length": dlq_length,
                "worker_alive": worker_alive,
                "worker_heartbeat_age_sec": heartbeat_age,
            },
        )

    @app.get("/health", tags=["system"])
    async def health_check() -> JSONResponse:
        pg_status = await check_postgres_health()
        redis_status = await check_redis_health()
        overall_ok = pg_status.get("status") == "ok" and redis_status.get("status") == "ok"
        payload: dict[str, Any] = {
            "status": "ok" if overall_ok else "degraded",
            "llm_mock_mode": settings.llm_mock_mode,
            "services": {
                "postgres": pg_status,
                "redis": redis_status,
            },
        }
        return JSONResponse(
            content=payload,
            status_code=status.HTTP_200_OK if overall_ok else status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    return app


app = create_app()

import asyncio
import logging
import os
import signal
import socket
import tempfile
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import UUID

import redis.asyncio as aioredis
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.auth.security import validate_runtime_security
from app.config import get_settings
from app.db.models import EvalRun, ResumeTask, ScreeningBatch, User, Workspace
from app.db.redis_client import close_redis, get_redis
from app.db.session import close_engine, get_session_factory
from app.logging_utils import configure_logging
from app.queue.streams import (
    WORKER_HEARTBEAT_REDIS_KEY,
    claim_stale_messages,
    enqueue_task,
    enqueued_dedup_key,
    ensure_consumer_group,
    eval_lock_key,
    publish_batch_event,
    send_to_dlq,
    task_lock_key,
)
from app.services.processor import MockResumeProcessor, ResumeProcessor
from app.services.storage import cleanup_expired_uploads, sanitize_filename

logger = logging.getLogger("hirepilot.worker")

StageHook = Callable[[UUID, str], Awaitable[None]]

def _sanitize_worker_error(exc: Exception) -> str:
    """Strip internal filesystem paths or SQL driver internals before persisting/streaming errors."""
    msg = str(exc) or exc.__class__.__name__
    msg = msg.splitlines()[0][:240]
    if "SQLAlchemy" in exc.__class__.__name__ or "DBAPI" in exc.__class__.__name__:
        return "Database error while processing resume task."
    if isinstance(exc, FileNotFoundError):
        return "Uploaded resume file is missing or expired from storage."
    return msg


EXTEND_LOCK_LUA = """
if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0
"""

RELEASE_LOCK_LUA = """
if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
end
return 0
"""


def _default_heartbeat_path() -> Path:
    if os.name == "posix":
        return Path("/tmp/hirepilot_worker_heartbeat")
    return Path(tempfile.gettempdir()) / "hirepilot_worker_heartbeat"


class ResumeWorker:
    """Async Redis Streams Consumer Group worker with Semaphore, XAUTOCLAIM, lease locks, and DLQ."""

    def __init__(
        self,
        redis: aioredis.Redis,
        session_factory: async_sessionmaker[AsyncSession],
        *,
        stream_key: str | None = None,
        dlq_key: str | None = None,
        group_name: str | None = None,
        consumer_name: str | None = None,
        concurrency: int | None = None,
        claim_idle_ms: int | None = None,
        reclaim_interval_sec: float = 30.0,
        sweep_interval_sec: float = 60.0,
        orphan_min_age_seconds: float = 60.0,
        heartbeat_interval_sec: float = 10.0,
        cleanup_interval_sec: float = 3600.0,
        sla_sweep_interval_sec: float = 900.0,
        retention_interval_sec: float = 3600.0,
        upload_ttl_hours: float = 72.0,
        task_lock_ms: int | None = None,
        heartbeat_file: Path | None = None,
        max_retries: int | None = None,
        processor: ResumeProcessor | None = None,
        stage_hook: StageHook | None = None,
    ) -> None:
        settings = get_settings()
        self.redis = redis
        self.session_factory = session_factory
        self.stream_key = stream_key or settings.redis_stream_key
        self.dlq_key = dlq_key or settings.redis_dlq_key
        self.group_name = group_name or settings.redis_consumer_group
        self.consumer_name = (
            consumer_name or f"worker-{socket.gethostname()}-{os.getpid()}"
        )
        raw_concurrency = concurrency if concurrency is not None else settings.worker_concurrency
        self.concurrency = max(1, raw_concurrency)
        self.semaphore = asyncio.Semaphore(self.concurrency)
        self.claim_idle_ms = (
            claim_idle_ms if claim_idle_ms is not None else settings.redis_claim_idle_ms
        )
        self.reclaim_interval_sec = reclaim_interval_sec
        self.sweep_interval_sec = sweep_interval_sec
        self.orphan_min_age_seconds = orphan_min_age_seconds
        self.heartbeat_interval_sec = heartbeat_interval_sec
        self.cleanup_interval_sec = cleanup_interval_sec
        self.sla_sweep_interval_sec = sla_sweep_interval_sec
        self.retention_interval_sec = retention_interval_sec
        self.upload_ttl_hours = upload_ttl_hours
        self.task_lock_ms = (
            task_lock_ms if task_lock_ms is not None else max(30_000, self.claim_idle_ms)
        )
        self.heartbeat_file = heartbeat_file or _default_heartbeat_path()
        raw_retries = max_retries if max_retries is not None else settings.max_task_retries
        self.max_retries = max(1, raw_retries)
        self.processor: ResumeProcessor = processor or MockResumeProcessor()
        self.stage_hook = stage_hook
        self.active_count = 0
        self.max_observed_concurrency = 0
        self._in_flight_task_ids: set[str] = set()
        self._in_flight_message_ids: set[str] = set()
        self._bg_webhook_tasks: set[asyncio.Task[Any]] = set()

    async def ensure_group(self) -> None:
        await ensure_consumer_group(self.redis, self.stream_key, self.group_name)

    async def write_heartbeat(self) -> float:
        now = time.time()
        try:
            await asyncio.to_thread(
                self.heartbeat_file.write_text,
                f"{now:.3f}\n",
                "utf-8",
            )
        except OSError:
            logger.debug("Unable to write worker heartbeat file %s", self.heartbeat_file)
        try:
            await self.redis.set(WORKER_HEARTBEAT_REDIS_KEY, f"{now:.3f}", ex=60)
        except Exception:
            logger.debug("Unable to update Redis worker heartbeat key", exc_info=True)
        return now

    async def _recompute_batch_stats(
        self,
        session: AsyncSession,
        batch_id: UUID,
        *,
        locked_batch: ScreeningBatch | None = None,
    ) -> tuple[int, int, int, str]:
        # Lock the ScreeningBatch row (SELECT ... FOR UPDATE) so concurrent task completions
        # serialize status transitions and never overwrite COMPLETED back to RUNNING.
        batch = locked_batch
        if batch is None:
            batch_res = await session.execute(
                select(ScreeningBatch)
                .where(ScreeningBatch.id == batch_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            batch = batch_res.scalar_one_or_none()
        if batch is None:
            return (0, 0, 0, "FAILED")

        succeeded_q = await session.execute(
            select(func.count(ResumeTask.id)).where(
                ResumeTask.batch_id == batch_id,
                ResumeTask.status == "SUCCEEDED",
            )
        )
        failed_q = await session.execute(
            select(func.count(ResumeTask.id)).where(
                ResumeTask.batch_id == batch_id,
                ResumeTask.status == "FAILED",
            )
        )
        tokens_q = await session.execute(
            select(func.coalesce(func.sum(ResumeTask.token_usage), 0)).where(
                ResumeTask.batch_id == batch_id,
            )
        )
        cost_q = await session.execute(
            select(func.coalesce(func.sum(ResumeTask.estimated_cost), Decimal(0))).where(
                ResumeTask.batch_id == batch_id,
            )
        )
        completed = int(succeeded_q.scalar_one())
        failed = int(failed_q.scalar_one())
        total_tokens = int(tokens_q.scalar_one())
        total_cost = Decimal(str(cost_q.scalar_one() or 0))

        batch.completed_files = completed
        batch.failed_files = failed
        batch.total_tokens = total_tokens
        batch.estimated_cost = total_cost

        if completed + failed >= batch.total_files and batch.total_files > 0:
            batch.status = "PARTIAL_FAILED" if failed > 0 else "COMPLETED"
        else:
            batch.status = "RUNNING"

        return (completed, failed, batch.total_files, batch.status)

    async def _renew_task_lock_loop(
        self,
        lock_key: str,
        owner_task: asyncio.Task[Any] | None = None,
    ) -> None:
        lease_sec = max(1.0, self.task_lock_ms / 1000.0)
        interval = max(0.5, self.task_lock_ms / 3000.0)
        last_renewed = time.monotonic()
        while True:
            await asyncio.sleep(interval)
            try:
                extended = await self.redis.eval(
                    EXTEND_LOCK_LUA,
                    1,
                    lock_key,
                    self.consumer_name,
                    str(self.task_lock_ms),
                )
                if not extended:
                    logger.error(
                        "Lost Redis task lease %s; cancelling in-flight processing task to prevent dual run.",
                        lock_key,
                    )
                    if owner_task is not None and not owner_task.done():
                        owner_task.cancel()
                    return
                last_renewed = time.monotonic()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.warning("Failed to renew Redis task lease %s", lock_key, exc_info=True)
                if time.monotonic() - last_renewed >= lease_sec:
                    logger.error(
                        "Redis lease renewal failed beyond TTL for %s; cancelling in-flight task.",
                        lock_key,
                    )
                    if owner_task is not None and not owner_task.done():
                        owner_task.cancel()
                    return

    @staticmethod
    def _message_dedup_key(fields: dict[str, str]) -> str:
        if fields.get("job_type") == "eval_run":
            eid = str(fields.get("eval_run_id") or "")
            return f"eval:{eid}" if eid else ""
        return str(fields.get("task_id") or "")

    async def process_message(
        self,
        message_id: str,
        fields: dict[str, str],
    ) -> None:
        task_id_str = self._message_dedup_key(fields)
        if message_id in self._in_flight_message_ids or (
            task_id_str and task_id_str in self._in_flight_task_ids
        ):
            logger.debug(
                "Skipping locally in-flight message %s (key=%s)",
                message_id,
                task_id_str,
            )
            return

        self._in_flight_message_ids.add(message_id)
        if task_id_str:
            self._in_flight_task_ids.add(task_id_str)

        try:
            async with self.semaphore:
                self.active_count += 1
                self.max_observed_concurrency = max(
                    self.max_observed_concurrency, self.active_count
                )
                try:
                    await self._handle_message_inner(message_id, fields)
                finally:
                    self.active_count -= 1
        finally:
            self._in_flight_message_ids.discard(message_id)
            if task_id_str:
                self._in_flight_task_ids.discard(task_id_str)

    async def _handle_eval_run_message(
        self,
        message_id: str,
        fields: dict[str, str],
    ) -> None:
        from app.auth.deps import resolve_effective_byok_override
        from app.services.eval_harness import execute_eval_run

        try:
            eval_run_id = UUID(fields["eval_run_id"])
        except (KeyError, ValueError, TypeError) as exc:
            logger.error("Malformed eval_run stream message %s: %s", message_id, exc)
            await self.redis.xack(self.stream_key, self.group_name, message_id)
            return

        lock_key = eval_lock_key(str(eval_run_id))
        acquired = await self.redis.set(
            lock_key,
            self.consumer_name,
            nx=True,
            px=self.task_lock_ms,
        )
        if not acquired:
            logger.info("EvalRun %s lease held by another consumer; skipping.", eval_run_id)
            return

        current_exec_task = asyncio.current_task()
        renew_task = asyncio.create_task(self._renew_task_lock_loop(lock_key, current_exec_task))
        try:
            byok_override: dict[str, str] | None = None
            async with self.session_factory() as session:
                run = await session.get(EvalRun, eval_run_id)
                if run is not None and run.execution_mode == "live":
                    user = await session.get(User, run.owner_id) if run.owner_id else None
                    ws = (
                        await session.get(Workspace, run.workspace_id)
                        if run.workspace_id
                        else None
                    )
                    if user is not None:
                        byok_override, _src = resolve_effective_byok_override(user, ws)
            await execute_eval_run(
                self.session_factory,
                eval_run_id,
                byok_override=byok_override,
            )
        finally:
            renew_task.cancel()
            await asyncio.gather(renew_task, return_exceptions=True)
            try:
                await self.redis.eval(RELEASE_LOCK_LUA, 1, lock_key, self.consumer_name)
            except Exception:
                logger.debug("Failed to release Redis eval lease %s", lock_key, exc_info=True)
            await self.redis.xack(self.stream_key, self.group_name, message_id)

    async def _handle_message_inner(
        self,
        message_id: str,
        fields: dict[str, str],
    ) -> None:
        if fields.get("job_type") == "eval_run":
            await self._handle_eval_run_message(message_id, fields)
            return
        try:
            task_id = UUID(fields["task_id"])
            batch_id = UUID(fields["batch_id"])
        except (KeyError, ValueError, TypeError) as exc:
            error_msg = f"Malformed stream message {message_id}: {exc}"
            logger.error(error_msg)
            await send_to_dlq(
                self.redis,
                self.dlq_key,
                task_id=str(fields.get("task_id", "unknown")),
                batch_id=str(fields.get("batch_id", "unknown")),
                error=error_msg,
                original_message_id=message_id,
            )
            await self.redis.xack(self.stream_key, self.group_name, message_id)
            return

        file_path = fields.get("file_path", "")
        lock_key = task_lock_key(str(task_id))
        acquired = await self.redis.set(
            lock_key,
            self.consumer_name,
            nx=True,
            px=self.task_lock_ms,
        )
        if not acquired:
            logger.info(
                "Task %s lease is currently held by another consumer; skipping message %s",
                task_id,
                message_id,
            )
            return

        current_exec_task = asyncio.current_task()
        renew_task = asyncio.create_task(self._renew_task_lock_loop(lock_key, current_exec_task))
        try:
            # Short Session 1 (init): fetch & detach task/batch so NO DB connection is held
            # IDLE IN TRANSACTION during slow PDF parsing, RAG, or LLM HTTP calls.
            async with self.session_factory() as init_session:
                batch = (
                    await init_session.execute(
                        select(ScreeningBatch)
                        .where(ScreeningBatch.id == batch_id)
                        .with_for_update()
                        .execution_options(populate_existing=True)
                    )
                ).scalar_one_or_none()
                task = (
                    await init_session.execute(
                        select(ResumeTask)
                        .where(ResumeTask.id == task_id)
                        .execution_options(populate_existing=True)
                    )
                ).scalar_one_or_none()
                if task is None or batch is None:
                    await self.redis.xack(self.stream_key, self.group_name, message_id)
                    return

                # Idempotency guard: never re-run or double-bill terminal tasks
                if task.status in ("SUCCEEDED", "FAILED"):
                    await self.redis.xack(self.stream_key, self.group_name, message_id)
                    return

                if batch.status == "PENDING":
                    await self._recompute_batch_stats(
                        init_session, batch_id, locked_batch=batch
                    )
                    await init_session.commit()
                    await init_session.refresh(batch)
                    await init_session.refresh(task)

                task_filename = task.filename
                init_session.expunge(task)
                init_session.expunge(batch)

            async def on_stage(stage: str, extra: dict[str, Any]) -> None:
                async with self.session_factory() as stage_session:
                    stage_batch = (
                        await stage_session.execute(
                            select(ScreeningBatch)
                            .where(ScreeningBatch.id == batch_id)
                            .with_for_update()
                            .execution_options(populate_existing=True)
                        )
                    ).scalar_one_or_none()
                    if stage_batch is None:
                        return
                    stage_task = (
                        await stage_session.execute(
                            select(ResumeTask)
                            .where(ResumeTask.id == task_id)
                            .with_for_update()
                            .execution_options(populate_existing=True)
                        )
                    ).scalar_one_or_none()
                    if stage_task is None:
                        return
                    stage_task.status = stage
                    task.status = stage
                    if "checkpoint" in extra:
                        stage_task.checkpoint_state = extra["checkpoint"]
                        task.checkpoint_state = extra["checkpoint"]
                    await stage_session.flush()
                    completed, failed, total, batch_status = await self._recompute_batch_stats(
                        stage_session, batch_id, locked_batch=stage_batch
                    )
                    await stage_session.commit()
                await publish_batch_event(
                    self.redis,
                    str(batch_id),
                    {
                        "task_id": str(task_id),
                        "batch_id": str(batch_id),
                        "filename": task_filename,
                        "stage": stage,
                        "status": stage,
                        "score": None,
                        "completed": completed,
                        "failed": failed,
                        "total": total,
                        "batch_status": batch_status,
                        "cached": bool(extra.get("cached", False)),
                    },
                )
                if self.stage_hook is not None:
                    await self.stage_hook(task_id, stage)

            try:
                result = await self.processor.process(
                    task=task,
                    batch=batch,
                    file_path=file_path,
                    redis=self.redis,
                    on_stage=on_stage,
                )

                # Short completion session using canonical lock order: Batch -> Task
                async with self.session_factory() as done_session:
                    done_batch = (
                        await done_session.execute(
                            select(ScreeningBatch)
                            .where(ScreeningBatch.id == batch_id)
                            .with_for_update()
                            .execution_options(populate_existing=True)
                        )
                    ).scalar_one_or_none()
                    done_task = (
                        await done_session.execute(
                            select(ResumeTask)
                            .where(ResumeTask.id == task_id)
                            .with_for_update()
                            .execution_options(populate_existing=True)
                        )
                    ).scalar_one_or_none()
                    if done_batch is None or done_task is None:
                        await self.redis.xack(self.stream_key, self.group_name, message_id)
                        try:
                            await self.redis.delete(enqueued_dedup_key(str(task_id)))
                        except Exception:  # noqa: BLE001
                            logger.debug("Ignoring error clearing dedup key for deleted task %s", task_id)
                        return

                    done_task.raw_text = result.raw_text
                    done_task.parsed_sections = result.parsed_sections
                    if result.summary_embedding is not None:
                        done_task.summary_embedding = result.summary_embedding
                    done_task.github_verification = result.github_verification
                    if done_task.ai_original_score is None:
                        done_task.ai_original_score = result.final_score
                    done_task.final_score = result.final_score
                    done_task.sub_scores = result.sub_scores
                    done_task.evidence_quotes = result.evidence_quotes
                    done_task.inflation_flags = result.inflation_flags
                    done_task.interview_questions = result.interview_questions
                    done_task.model_tier_used = result.model_tier_used
                    done_task.token_usage = result.token_usage
                    done_task.estimated_cost = result.estimated_cost
                    done_task.latency_ms = result.latency_ms
                    # Prune duplicate raw_text/parsed_sections from checkpoint_state once persisted in dedicated columns
                    pruned_cp = dict(result.checkpoint_state or {})
                    pruned_cp.pop("raw_text", None)
                    pruned_cp.pop("parsed_sections", None)
                    done_task.checkpoint_state = pruned_cp
                    done_task.error_message = None
                    done_task.status = "SUCCEEDED"

                    # Flush task updates, link unified candidate profile (#21), then recompute
                    # batch stats under SELECT ... FOR UPDATE so re-runs can never double-bill.
                    from app.services.candidate_identity import resolve_or_create_candidate_profile

                    await resolve_or_create_candidate_profile(
                        done_session, task=done_task, batch=done_batch
                    )
                    await done_session.flush()
                    completed, failed, total, batch_status = await self._recompute_batch_stats(
                        done_session, batch_id, locked_batch=done_batch
                    )
                    ws_id = getattr(done_batch, "workspace_id", None)
                    batch_job_title = str(getattr(done_batch, "job_title", "") or "")
                    is_blind_masked = bool(
                        getattr(done_batch, "blind_mode", False)
                        and getattr(done_batch, "blind_revealed_at", None) is None
                    )
                    await done_session.commit()

                await publish_batch_event(
                    self.redis,
                    str(batch_id),
                    {
                        "task_id": str(task_id),
                        "batch_id": str(batch_id),
                        "filename": task_filename,
                        "stage": "SUCCEEDED",
                        "status": "SUCCEEDED",
                        "score": float(result.final_score),
                        "completed": completed,
                        "failed": failed,
                        "total": total,
                        "batch_status": batch_status,
                        "cached": bool(result.checkpoint_state.get("cache_hit", False)),
                    },
                )
                if ws_id is not None:
                    from app.services.webhooks import dispatch_workspace_webhook

                    score_val = float(result.final_score)
                    has_flags = bool(result.inflation_flags)
                    if score_val >= 85.0 and not has_flags:
                        cand_label = "Blind Candidate" if is_blind_masked else task_filename
                        t_s = asyncio.create_task(
                            dispatch_workspace_webhook(
                                self.session_factory,
                                workspace_id=ws_id,
                                event_type="s_tier_candidate_found",
                                title=f"S-Tier Candidate Found · {batch_job_title}",
                                lines=[
                                    f"Candidate: {cand_label}",
                                    f"Score: {score_val:.1f} / 100",
                                    f"Batch ID: {batch_id}",
                                ],
                            )
                        )
                        self._bg_webhook_tasks.add(t_s)
                        t_s.add_done_callback(self._bg_webhook_tasks.discard)
                    if batch_status in {"COMPLETED", "PARTIAL_FAILED"}:
                        t_b = asyncio.create_task(
                            dispatch_workspace_webhook(
                                self.session_factory,
                                workspace_id=ws_id,
                                event_type="batch_completed",
                                title=f"Batch {batch_status} · {batch_job_title}",
                                lines=[
                                    f"Progress: {completed}/{total} succeeded, {failed} failed",
                                    f"Batch ID: {batch_id}",
                                ],
                            )
                        )
                        self._bg_webhook_tasks.add(t_b)
                        t_b.add_done_callback(self._bg_webhook_tasks.discard)
                await self.redis.xack(self.stream_key, self.group_name, message_id)
                try:
                    await self.redis.delete(enqueued_dedup_key(str(task_id)))
                except Exception:  # noqa: BLE001
                    logger.debug("Ignoring error clearing dedup key for task %s", task_id)
            except Exception as exc:
                # Note: BaseException (CancelledError, KeyboardInterrupt, SystemExit) is
                # intentionally NOT caught so aborted tasks stay unacknowledged in PEL
                # for XAUTOCLAIM recovery (while the finally block releases the Redis lease).
                error_msg = _sanitize_worker_error(exc)
                logger.warning("Task %s processing exception (%s)", task_id, exc.__class__.__name__, exc_info=True)

                reached_max_retries = False
                completed = failed = total = 0
                batch_status = "RUNNING"
                err_filename = task_filename
                async with self.session_factory() as err_session:
                    err_batch = (
                        await err_session.execute(
                            select(ScreeningBatch)
                            .where(ScreeningBatch.id == batch_id)
                            .with_for_update()
                            .execution_options(populate_existing=True)
                        )
                    ).scalar_one_or_none()
                    err_task = (
                        await err_session.execute(
                            select(ResumeTask)
                            .where(ResumeTask.id == task_id)
                            .with_for_update()
                            .execution_options(populate_existing=True)
                        )
                    ).scalar_one_or_none()
                    if err_task is None or err_batch is None:
                        await self.redis.xack(self.stream_key, self.group_name, message_id)
                        try:
                            await self.redis.delete(enqueued_dedup_key(str(task_id)))
                        except Exception:  # noqa: BLE001
                            logger.debug("Ignoring error clearing dedup key for deleted task %s", task_id)
                        return

                    err_filename = err_task.filename
                    err_task.retry_count = (err_task.retry_count or 0) + 1
                    err_task.error_message = error_msg

                    if err_task.retry_count >= self.max_retries:
                        reached_max_retries = True
                        err_task.status = "FAILED"
                        await err_session.flush()
                        (
                            completed,
                            failed,
                            total,
                            batch_status,
                        ) = await self._recompute_batch_stats(
                            err_session, batch_id, locked_batch=err_batch
                        )
                        await err_session.commit()
                    else:
                        # Leave message unacknowledged in PEL so XAUTOCLAIM retries it safely
                        await err_session.commit()
                        logger.warning(
                            "Task %s failed attempt %d/%d; left in PEL for XAUTOCLAIM: %s",
                            task_id,
                            err_task.retry_count,
                            self.max_retries,
                            error_msg,
                        )

                if reached_max_retries:
                    await send_to_dlq(
                        self.redis,
                        self.dlq_key,
                        task_id=str(task_id),
                        batch_id=str(batch_id),
                        error=error_msg,
                        original_message_id=message_id,
                    )
                    await publish_batch_event(
                        self.redis,
                        str(batch_id),
                        {
                            "task_id": str(task_id),
                            "batch_id": str(batch_id),
                            "filename": err_filename,
                            "stage": "FAILED",
                            "status": "FAILED",
                            "score": None,
                            "completed": completed,
                            "failed": failed,
                            "total": total,
                            "batch_status": batch_status,
                            "error": error_msg,
                        },
                    )
                    await self.redis.xack(self.stream_key, self.group_name, message_id)
                    try:
                        await self.redis.delete(enqueued_dedup_key(str(task_id)))
                    except Exception:  # noqa: BLE001
                        logger.debug(
                            "Ignoring error clearing dedup key for failed task %s",
                            task_id,
                        )
        finally:
            renew_task.cancel()
            await asyncio.gather(renew_task, return_exceptions=True)
            try:
                await self.redis.eval(
                    RELEASE_LOCK_LUA,
                    1,
                    lock_key,
                    self.consumer_name,
                )
            except Exception:  # noqa: BLE001
                logger.debug("Ignoring error releasing Redis task lease %s", lock_key)

    async def sweep_orphan_pending_once(
        self,
        *,
        min_age_seconds: float | None = None,
        limit: int = 50,
    ) -> int:
        """Re-enqueue DB-committed PENDING or stuck mid-stage tasks without an active lease."""
        await self.ensure_group()
        age = self.orphan_min_age_seconds if min_age_seconds is None else min_age_seconds
        stuck_age = (
            max(age, self.task_lock_ms / 1000.0 + 30.0)
            if min_age_seconds is None
            else age
        )
        now = datetime.now(UTC)
        pending_cutoff = now - timedelta(seconds=max(0.0, age))
        stuck_cutoff = now - timedelta(seconds=max(0.0, stuck_age))
        settings = get_settings()
        mid_stages = ("PARSING", "ANALYZING", "VERIFYING", "REFLECTING")

        async with self.session_factory() as session:
            result = await session.execute(
                select(ResumeTask)
                .where(
                    or_(
                        and_(
                            ResumeTask.status == "PENDING",
                            ResumeTask.updated_at < pending_cutoff,
                        ),
                        and_(
                            ResumeTask.status.in_(mid_stages),
                            ResumeTask.updated_at < stuck_cutoff,
                        ),
                    )
                )
                .order_by(ResumeTask.updated_at.asc())
                .limit(limit)
            )
            orphans = list(result.scalars().all())

        requeued = 0
        for task in orphans:
            tid = str(task.id)
            if tid in self._in_flight_task_ids:
                continue
            if task.status == "PENDING" and await self.redis.exists(enqueued_dedup_key(tid)):
                continue
            if await self.redis.exists(task_lock_key(tid)):
                continue

            expected_path = (
                Path(settings.upload_dir)
                / str(task.batch_id)
                / f"{task.id}_{sanitize_filename(task.filename)}"
            )
            await enqueue_task(
                self.redis,
                stream_key=self.stream_key,
                task_id=tid,
                batch_id=str(task.batch_id),
                file_path=str(expected_path),
            )
            requeued += 1
            if task.status == "PENDING":
                logger.warning("Re-enqueued orphaned PENDING task %s (batch=%s)", tid, task.batch_id)
            else:
                logger.warning(
                    "Re-enqueued stuck %s task %s without active lease (batch=%s)",
                    task.status,
                    tid,
                    task.batch_id,
                )

        return requeued

    async def cleanup_expired_uploads_once(self, *, ttl_hours: float | None = None) -> int:
        """Remove uploaded files older than TTL once batches have no active PENDING/RUNNING tasks."""
        settings = get_settings()
        ttl = self.upload_ttl_hours if ttl_hours is None else ttl_hours
        protected_batch_ids: set[str] = set()

        async with self.session_factory() as session:
            active_tasks = await session.execute(
                select(ResumeTask.batch_id)
                .where(ResumeTask.status.in_(("PENDING", "PARSING", "ANALYZING", "VERIFYING", "REFLECTING", "RUNNING")))
                .distinct()
            )
            for (bid,) in active_tasks.fetchall():
                protected_batch_ids.add(str(bid))

            active_batches = await session.execute(
                select(ScreeningBatch.id).where(ScreeningBatch.status.in_(("PENDING", "RUNNING")))
            )
            for (bid,) in active_batches.fetchall():
                protected_batch_ids.add(str(bid))

        return await asyncio.to_thread(
            cleanup_expired_uploads,
            settings.upload_dir,
            ttl_hours=ttl,
            active_batch_ids=protected_batch_ids,
        )

    async def sweep_overdue_scorecards_once(self) -> int:
        from app.services.scorecard_sla import sweep_overdue_scorecards

        return await sweep_overdue_scorecards(self.session_factory)

    async def purge_expired_rejected_once(self) -> int:
        from app.services.retention import purge_expired_rejected_tasks

        return await purge_expired_rejected_tasks(self.session_factory)

    async def read_once(self, count: int | None = None, block_ms: int = 1000) -> int:
        """Read a batch of new messages from Redis Streams and process them concurrently."""
        await self.ensure_group()
        fetch_count = count if count is not None else self.concurrency
        entries = await self.redis.xreadgroup(
            groupname=self.group_name,
            consumername=self.consumer_name,
            streams={self.stream_key: ">"},
            count=fetch_count,
            block=block_ms,
        )
        if not entries:
            return 0
        tasks: list[asyncio.Task[None]] = []
        for _stream, messages in entries:
            for message_id, fields in messages:
                tasks.append(asyncio.create_task(self.process_message(message_id, fields)))
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=False)
        return len(tasks)

    async def reclaim_once(self, count: int = 10) -> int:
        """Claim stale unacknowledged messages from PEL via XAUTOCLAIM and process them."""
        await self.ensure_group()
        reclaimed = await claim_stale_messages(
            self.redis,
            stream_key=self.stream_key,
            group_name=self.group_name,
            consumer_name=self.consumer_name,
            min_idle_ms=self.claim_idle_ms,
            count=count,
        )
        if not reclaimed:
            return 0
        tasks: list[asyncio.Task[None]] = []
        for message_id, fields in reclaimed:
            if not fields:
                continue
            task_id_str = self._message_dedup_key(fields)
            if message_id in self._in_flight_message_ids or (
                task_id_str and task_id_str in self._in_flight_task_ids
            ):
                continue
            tasks.append(asyncio.create_task(self.process_message(message_id, fields)))
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=False)
        return len(tasks)

    async def run_forever(self, stop_event: asyncio.Event | None = None) -> None:
        stop = stop_event or asyncio.Event()
        await self.ensure_group()
        await self.write_heartbeat()
        in_flight: set[asyncio.Task[None]] = set()

        def _spawn_message(message_id: str, fields: dict[str, str]) -> bool:
            task_id_str = self._message_dedup_key(fields)
            if message_id in self._in_flight_message_ids or (
                task_id_str and task_id_str in self._in_flight_task_ids
            ):
                return False
            task = asyncio.create_task(self.process_message(message_id, fields))
            in_flight.add(task)

            def _on_done(done_task: asyncio.Task[None]) -> None:
                in_flight.discard(done_task)
                if not done_task.cancelled():
                    exc = done_task.exception()
                    if exc is not None:
                        logger.error(
                            "Unhandled exception in worker message %s",
                            message_id,
                            exc_info=exc,
                        )

            task.add_done_callback(_on_done)
            return True

        async def _reclaim_loop() -> None:
            while not stop.is_set():
                try:
                    await asyncio.wait_for(stop.wait(), timeout=self.reclaim_interval_sec)
                except TimeoutError:
                    try:
                        available = self.concurrency - len(in_flight)
                        if available <= 0:
                            continue
                        reclaimed = await claim_stale_messages(
                            self.redis,
                            stream_key=self.stream_key,
                            group_name=self.group_name,
                            consumer_name=self.consumer_name,
                            min_idle_ms=self.claim_idle_ms,
                            count=available,
                        )
                        reclaimed_count = 0
                        for message_id, fields in reclaimed:
                            if fields and _spawn_message(message_id, fields):
                                reclaimed_count += 1
                        if reclaimed_count:
                            logger.info(
                                "Reclaimed %d stale message(s) via XAUTOCLAIM", reclaimed_count
                            )
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        logger.exception("Error during XAUTOCLAIM reclaim loop")

        async def _sweep_orphan_pending_loop() -> None:
            while not stop.is_set():
                try:
                    await asyncio.wait_for(stop.wait(), timeout=self.sweep_interval_sec)
                except TimeoutError:
                    try:
                        requeued = await self.sweep_orphan_pending_once()
                        if requeued:
                            logger.info("Sweeper recovered %d orphaned PENDING task(s)", requeued)
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        logger.exception("Error during orphan PENDING sweeper loop")

        async def _heartbeat_loop() -> None:
            while not stop.is_set():
                try:
                    await asyncio.wait_for(stop.wait(), timeout=self.heartbeat_interval_sec)
                except TimeoutError:
                    try:
                        await self.write_heartbeat()
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        logger.exception("Error during worker heartbeat loop")

        async def _cleanup_uploads_loop() -> None:
            while not stop.is_set():
                try:
                    await asyncio.wait_for(stop.wait(), timeout=self.cleanup_interval_sec)
                except TimeoutError:
                    try:
                        removed = await self.cleanup_expired_uploads_once()
                        if removed:
                            logger.info("Cleaned up %d expired uploaded resume file(s)", removed)
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        logger.exception("Error during expired upload cleanup loop")

        async def _sla_reminder_loop() -> None:
            while not stop.is_set():
                try:
                    await asyncio.wait_for(stop.wait(), timeout=self.sla_sweep_interval_sec)
                except TimeoutError:
                    try:
                        reminded = await self.sweep_overdue_scorecards_once()
                        if reminded:
                            logger.info("Sent %d overdue scorecard SLA reminder(s)", reminded)
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        logger.exception("Error during scorecard SLA reminder loop")

        async def _retention_purge_loop() -> None:
            while not stop.is_set():
                try:
                    await asyncio.wait_for(stop.wait(), timeout=self.retention_interval_sec)
                except TimeoutError:
                    try:
                        purged = await self.purge_expired_rejected_once()
                        if purged:
                            logger.info(
                                "Auto-anonymized %d expired rejected resume(s) via retention TTL",
                                purged,
                            )
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        logger.exception("Error during data retention TTL purge loop")

        bg_tasks = [
            asyncio.create_task(_reclaim_loop()),
            asyncio.create_task(_sweep_orphan_pending_loop()),
            asyncio.create_task(_heartbeat_loop()),
            asyncio.create_task(_cleanup_uploads_loop()),
            asyncio.create_task(_sla_reminder_loop()),
            asyncio.create_task(_retention_purge_loop()),
        ]
        try:
            while not stop.is_set():
                try:
                    available = self.concurrency - len(in_flight)
                    if available <= 0:
                        await asyncio.wait(
                            in_flight,
                            timeout=0.5,
                            return_when=asyncio.FIRST_COMPLETED,
                        )
                        continue

                    entries = await self.redis.xreadgroup(
                        groupname=self.group_name,
                        consumername=self.consumer_name,
                        streams={self.stream_key: ">"},
                        count=available,
                        block=1000,
                    )
                    if not entries:
                        continue
                    for _stream, messages in entries:
                        for message_id, fields in messages:
                            _spawn_message(message_id, fields)
                except asyncio.CancelledError:
                    raise
                except Exception:
                    logger.exception("Transient error in worker main loop; backing off 1s")
                    try:
                        await asyncio.wait_for(stop.wait(), timeout=1.0)
                    except TimeoutError:
                        pass
        finally:
            stop.set()
            for bg in bg_tasks:
                bg.cancel()
            await asyncio.gather(*bg_tasks, return_exceptions=True)
            if in_flight:
                logger.info("Draining %d in-flight worker task(s) before shutdown", len(in_flight))
                try:
                    await asyncio.wait_for(
                        asyncio.gather(*in_flight, return_exceptions=True),
                        timeout=75.0,
                    )
                except TimeoutError:
                    logger.warning("Worker shutdown drain timed out after 75s; cancelling remaining tasks.")
                    for t in in_flight:
                        if not t.done():
                            t.cancel()
                    await asyncio.gather(*in_flight, return_exceptions=True)


async def main() -> None:
    from app.services.langgraph_processor import LangGraphResumeProcessor

    settings = get_settings()
    configure_logging(
        settings.log_level,
        json_format=settings.json_logs or settings.app_env.strip().lower() == "production",
    )
    validate_runtime_security()

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()

    def _request_shutdown(sig_name: str) -> None:
        logger.info("Received %s; initiating graceful worker shutdown", sig_name)
        stop_event.set()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, _request_shutdown, sig.name)
        except (NotImplementedError, RuntimeError):
            signal.signal(
                sig,
                lambda _signum, _frame, s=sig.name: loop.call_soon_threadsafe(_request_shutdown, s),
            )

    redis = get_redis()
    session_factory = get_session_factory()
    processor = LangGraphResumeProcessor(
        session_factory=session_factory,
        github_live_enabled=not settings.llm_mock_mode,
    )
    worker = ResumeWorker(
        redis=redis,
        session_factory=session_factory,
        processor=processor,
    )
    logger.info(
        "Starting HirePilot worker '%s' (stream=%s, group=%s, concurrency=%d)",
        worker.consumer_name,
        worker.stream_key,
        worker.group_name,
        worker.concurrency,
    )
    try:
        await worker.run_forever(stop_event=stop_event)
    finally:
        await processor.router.aclose()
        await close_redis()
        await close_engine()


if __name__ == "__main__":
    asyncio.run(main())

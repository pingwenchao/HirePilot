import asyncio
import logging
import os
import socket
from collections.abc import Awaitable, Callable
from decimal import Decimal
from typing import Any
from uuid import UUID

import redis.asyncio as aioredis
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import get_settings
from app.db.models import ResumeTask, ScreeningBatch
from app.db.redis_client import close_redis, get_redis
from app.db.session import close_engine, get_session_factory
from app.queue.streams import (
    claim_stale_messages,
    ensure_consumer_group,
    publish_batch_event,
    send_to_dlq,
)
from app.services.processor import MockResumeProcessor, ResumeProcessor

logger = logging.getLogger("hirepilot.worker")

StageHook = Callable[[UUID, str], Awaitable[None]]


class ResumeWorker:
    """Async Redis Streams Consumer Group worker with Semaphore, XAUTOCLAIM, and DLQ."""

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
        self.concurrency = concurrency or settings.worker_concurrency
        self.semaphore = asyncio.Semaphore(self.concurrency)
        self.claim_idle_ms = (
            claim_idle_ms if claim_idle_ms is not None else settings.redis_claim_idle_ms
        )
        self.reclaim_interval_sec = reclaim_interval_sec
        self.max_retries = max_retries or settings.max_task_retries
        self.processor: ResumeProcessor = processor or MockResumeProcessor()
        self.stage_hook = stage_hook
        self.active_count = 0
        self.max_observed_concurrency = 0

    async def ensure_group(self) -> None:
        await ensure_consumer_group(self.redis, self.stream_key, self.group_name)

    async def _recompute_batch_stats(
        self,
        session: AsyncSession,
        batch_id: UUID,
    ) -> tuple[int, int, int, str]:
        batch = await session.get(ScreeningBatch, batch_id)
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
        completed = int(succeeded_q.scalar_one())
        failed = int(failed_q.scalar_one())
        total_tokens = int(tokens_q.scalar_one())

        batch.completed_files = completed
        batch.failed_files = failed
        batch.total_tokens = total_tokens

        if completed + failed >= batch.total_files and batch.total_files > 0:
            batch.status = "PARTIAL_FAILED" if failed > 0 else "COMPLETED"
        else:
            batch.status = "RUNNING"

        return (completed, failed, batch.total_files, batch.status)

    async def process_message(
        self,
        message_id: str,
        fields: dict[str, str],
    ) -> None:
        async with self.semaphore:
            self.active_count += 1
            self.max_observed_concurrency = max(self.max_observed_concurrency, self.active_count)
            try:
                await self._handle_message_inner(message_id, fields)
            finally:
                self.active_count -= 1

    async def _handle_message_inner(
        self,
        message_id: str,
        fields: dict[str, str],
    ) -> None:
        task_id = UUID(fields["task_id"])
        batch_id = UUID(fields["batch_id"])
        file_path = fields.get("file_path", "")

        async with self.session_factory() as session:
            task = await session.get(ResumeTask, task_id)
            batch = await session.get(ScreeningBatch, batch_id)
            if task is None or batch is None:
                await self.redis.xack(self.stream_key, self.group_name, message_id)
                return

            # Idempotency guard: never re-run or double-bill already succeeded tasks
            if task.status == "SUCCEEDED":
                await self.redis.xack(self.stream_key, self.group_name, message_id)
                return

            if batch.status == "PENDING":
                batch.status = "RUNNING"
                await session.commit()

            async def on_stage(stage: str, extra: dict[str, Any]) -> None:
                task.status = stage
                if "checkpoint" in extra:
                    task.checkpoint_state = extra["checkpoint"]
                await session.commit()
                completed, failed, total, batch_status = await self._recompute_batch_stats(
                    session, batch_id
                )
                await session.commit()
                await publish_batch_event(
                    self.redis,
                    str(batch_id),
                    {
                        "task_id": str(task_id),
                        "batch_id": str(batch_id),
                        "filename": task.filename,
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
                task.raw_text = result.raw_text
                task.parsed_sections = result.parsed_sections
                task.github_verification = result.github_verification
                task.final_score = result.final_score
                task.sub_scores = result.sub_scores
                task.evidence_quotes = result.evidence_quotes
                task.inflation_flags = result.inflation_flags
                task.interview_questions = result.interview_questions
                task.model_tier_used = result.model_tier_used
                task.token_usage = result.token_usage
                task.latency_ms = result.latency_ms
                task.checkpoint_state = result.checkpoint_state
                task.error_message = None
                task.status = "SUCCEEDED"

                batch.estimated_cost = (batch.estimated_cost or Decimal(0)) + result.estimated_cost
                await session.flush()

                completed, failed, total, batch_status = await self._recompute_batch_stats(
                    session, batch_id
                )
                await session.commit()

                await publish_batch_event(
                    self.redis,
                    str(batch_id),
                    {
                        "task_id": str(task_id),
                        "batch_id": str(batch_id),
                        "filename": task.filename,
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
                await self.redis.xack(self.stream_key, self.group_name, message_id)
            except BaseException as exc:
                if isinstance(exc, asyncio.CancelledError):
                    # Worker aborted/killed mid-flight: DO NOT XACK so XAUTOCLAIM recovers it!
                    raise
                error_msg = str(exc) or exc.__class__.__name__
                task.retry_count = (task.retry_count or 0) + 1
                task.error_message = error_msg

                if task.retry_count >= self.max_retries:
                    task.status = "FAILED"
                    await session.flush()
                    completed, failed, total, batch_status = await self._recompute_batch_stats(
                        session, batch_id
                    )
                    await session.commit()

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
                            "filename": task.filename,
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
                else:
                    # Leave message unacknowledged in PEL so XAUTOCLAIM retries it safely
                    await session.commit()
                    logger.warning(
                        "Task %s failed attempt %d/%d; left in PEL for XAUTOCLAIM: %s",
                        task_id,
                        task.retry_count,
                        self.max_retries,
                        error_msg,
                    )

    async def read_once(self, count: int = 4, block_ms: int = 1000) -> int:
        """Read a batch of new messages from Redis Streams and process them concurrently."""
        await self.ensure_group()
        entries = await self.redis.xreadgroup(
            groupname=self.group_name,
            consumername=self.consumer_name,
            streams={self.stream_key: ">"},
            count=count,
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
        tasks = [
            asyncio.create_task(self.process_message(message_id, fields))
            for message_id, fields in reclaimed
            if fields
        ]
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=False)
        return len(tasks)

    async def run_forever(self, stop_event: asyncio.Event | None = None) -> None:
        stop = stop_event or asyncio.Event()
        await self.ensure_group()

        async def _reclaim_loop() -> None:
            while not stop.is_set():
                try:
                    await asyncio.wait_for(stop.wait(), timeout=self.reclaim_interval_sec)
                except TimeoutError:
                    try:
                        reclaimed = await self.reclaim_once()
                        if reclaimed:
                            logger.info(
                                "Reclaimed %d stale message(s) via XAUTOCLAIM", reclaimed
                            )
                    except Exception:
                        logger.exception("Error during XAUTOCLAIM reclaim loop")

        reclaim_task = asyncio.create_task(_reclaim_loop())
        try:
            while not stop.is_set():
                await self.read_once(count=4, block_ms=2000)
        finally:
            stop.set()
            reclaim_task.cancel()
            await asyncio.gather(reclaim_task, return_exceptions=True)


async def main() -> None:
    from app.services.langgraph_processor import LangGraphResumeProcessor

    logging.basicConfig(level=logging.INFO)
    settings = get_settings()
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
        await worker.run_forever()
    finally:
        await close_redis()
        await close_engine()


if __name__ == "__main__":
    asyncio.run(main())

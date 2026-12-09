import asyncio
import logging
import os
import signal
import socket
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import UUID

import redis.asyncio as aioredis
from sqlalchemy import func, select, text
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
        raw_concurrency = concurrency if concurrency is not None else settings.worker_concurrency
        self.concurrency = max(1, raw_concurrency)
        self.semaphore = asyncio.Semaphore(self.concurrency)
        self.claim_idle_ms = (
            claim_idle_ms if claim_idle_ms is not None else settings.redis_claim_idle_ms
        )
        self.reclaim_interval_sec = reclaim_interval_sec
        raw_retries = max_retries if max_retries is not None else settings.max_task_retries
        self.max_retries = max(1, raw_retries)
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
        # Lock the ScreeningBatch row (SELECT ... FOR UPDATE) so concurrent task completions
        # serialize status transitions and never overwrite COMPLETED back to RUNNING.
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
                await self._recompute_batch_stats(session, batch_id)
                await session.commit()

            async def on_stage(stage: str, extra: dict[str, Any]) -> None:
                task.status = stage
                if "checkpoint" in extra:
                    task.checkpoint_state = extra["checkpoint"]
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

                # Flush task updates (and batch.rubric_json if populated by Planner) first,
                # then atomically increment estimated_cost in SQL and lock ScreeningBatch via
                # SELECT ... FOR UPDATE inside _recompute_batch_stats.
                await session.flush()
                await session.execute(
                    text(
                        "UPDATE screening_batches "
                        "SET estimated_cost = COALESCE(estimated_cost, 0) + :delta "
                        "WHERE id = :id"
                    ),
                    {"delta": result.estimated_cost, "id": batch_id},
                )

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
            except Exception as exc:  # noqa: BLE001
                # Note: BaseException (CancelledError, KeyboardInterrupt, SystemExit) is
                # intentionally NOT caught so aborted tasks stay unacknowledged in PEL
                # for XAUTOCLAIM recovery.
                error_msg = str(exc) or exc.__class__.__name__
                await session.rollback()

                async with self.session_factory() as err_session:
                    err_task = await err_session.get(ResumeTask, task_id)
                    if err_task is None:
                        return
                    err_task.retry_count = (err_task.retry_count or 0) + 1
                    err_task.error_message = error_msg

                    if err_task.retry_count >= self.max_retries:
                        err_task.status = "FAILED"
                        await err_session.flush()
                        completed, failed, total, batch_status = await self._recompute_batch_stats(
                            err_session, batch_id
                        )
                        await err_session.commit()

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
                                "filename": err_task.filename,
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
                        await err_session.commit()
                        logger.warning(
                            "Task %s failed attempt %d/%d; left in PEL for XAUTOCLAIM: %s",
                            task_id,
                            err_task.retry_count,
                            self.max_retries,
                            error_msg,
                        )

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
        in_flight: set[asyncio.Task[None]] = set()

        def _spawn_message(message_id: str, fields: dict[str, str]) -> None:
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
                            if fields:
                                _spawn_message(message_id, fields)
                                reclaimed_count += 1
                        if reclaimed_count:
                            logger.info(
                                "Reclaimed %d stale message(s) via XAUTOCLAIM", reclaimed_count
                            )
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        logger.exception("Error during XAUTOCLAIM reclaim loop")

        reclaim_task = asyncio.create_task(_reclaim_loop())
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
            reclaim_task.cancel()
            await asyncio.gather(reclaim_task, return_exceptions=True)
            if in_flight:
                logger.info("Draining %d in-flight worker task(s) before shutdown", len(in_flight))
                await asyncio.gather(*in_flight, return_exceptions=True)


async def main() -> None:
    from app.services.langgraph_processor import LangGraphResumeProcessor

    settings = get_settings()
    log_level = getattr(logging, settings.log_level.upper(), logging.INFO)
    logging.basicConfig(level=log_level)

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()

    def _request_shutdown(sig_name: str) -> None:
        logger.info("Received %s; initiating graceful worker shutdown", sig_name)
        stop_event.set()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, _request_shutdown, sig.name)
        except (NotImplementedError, RuntimeError):
            signal.signal(sig, lambda _signum, _frame, s=sig.name: loop.call_soon_threadsafe(_request_shutdown, s))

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

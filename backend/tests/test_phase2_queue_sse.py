import asyncio
import json
from pathlib import Path
from uuid import UUID, uuid4

import pytest
import redis.asyncio as aioredis
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete

from app.auth.security import create_access_token
from app.config import Settings, get_settings
from app.db.models import ResumeTask, ScreeningBatch, User
from app.db.redis_client import close_redis, get_redis
from app.db.session import close_engine, get_session_factory
from app.main import create_app
from app.queue.streams import parse_cache_key
from app.services.processor import MockResumeProcessor, ProcessingResult
from app.worker import ResumeWorker
from tests.conftest import make_minimal_pdf_bytes


class FailingProcessor:
    """Processor that raises deterministically to exercise retries and DLQ."""

    def __init__(self, fail_filename: str | None = None) -> None:
        self.fail_filename = fail_filename
        self.calls: list[str] = []
        self.fallback = MockResumeProcessor(stage_delay_sec=0.005)

    async def process(self, task, batch, file_path, redis, on_stage) -> ProcessingResult:
        self.calls.append(task.filename)
        if self.fail_filename is None or task.filename == self.fail_filename:
            raise RuntimeError(f"Simulated LLM upstream failure for {task.filename}")
        return await self.fallback.process(task, batch, file_path, redis, on_stage)


class SpyProcessor(MockResumeProcessor):
    """Records which stages executed (to prove checkpoint resume & cache skip)."""

    def __init__(self, stage_delay_sec: float = 0.005) -> None:
        super().__init__(stage_delay_sec=stage_delay_sec)
        self.executed_stages: list[tuple[str, str]] = []

    async def process(self, task, batch, file_path, redis, on_stage) -> ProcessingResult:
        async def wrapped_stage(stage: str, extra: dict) -> None:
            if "checkpoint" not in extra:
                self.executed_stages.append((str(task.id), stage))
            await on_stage(stage, extra)

        return await super().process(task, batch, file_path, redis, wrapped_stage)


@pytest.fixture
async def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Provide isolated Redis stream/DLQ keys and clean async DB/Redis handles per test."""
    suffix = uuid4().hex[:8]
    stream_key = f"hirepilot:test:tasks:{suffix}"
    dlq_key = f"hirepilot:test:dlq:{suffix}"
    group_name = f"workers-{suffix}"

    base = get_settings()
    test_settings = Settings(
        database_url=base.database_url,
        redis_url=base.redis_url,
        upload_dir=str(tmp_path / "uploads"),
        redis_stream_key=stream_key,
        redis_dlq_key=dlq_key,
        redis_consumer_group=group_name,
        redis_claim_idle_ms=100,
        worker_concurrency=5,
        max_task_retries=3,
    )

    monkeypatch.setattr("app.config.get_settings", lambda: test_settings)
    monkeypatch.setattr("app.api.batches.get_settings", lambda: test_settings)
    monkeypatch.setattr("app.worker.get_settings", lambda: test_settings)
    monkeypatch.setattr("app.db.session.get_settings", lambda: test_settings)
    monkeypatch.setattr("app.db.redis_client.get_settings", lambda: test_settings)

    await close_redis()
    await close_engine()

    app = create_app()
    transport = ASGITransport(app=app)
    redis = get_redis()
    session_factory = get_session_factory()

    async with session_factory() as s:
        user = User(
            email=f"p2-{suffix}@example.com",
            name="Phase2 Tester",
            role="user",
            token_version=1,
        )
        s.add(user)
        await s.commit()
        await s.refresh(user)
        user_id = user.id

    token = create_access_token(user_id, role="user", token_version=1)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
        headers={"Authorization": f"Bearer {token}"},
    ) as ac:
        yield {
            "client": ac,
            "redis": redis,
            "session_factory": session_factory,
            "settings": test_settings,
            "stream_key": stream_key,
            "dlq_key": dlq_key,
            "group_name": group_name,
            "user_id": str(user_id),
        }

    # Cleanup test Redis keys & ephemeral user
    async with session_factory() as s:
        await s.execute(delete(User).where(User.id == user_id))
        await s.commit()
    await redis.delete(stream_key, dlq_key)
    await close_redis()
    await close_engine()


@pytest.mark.integration
@pytest.mark.asyncio
async def test_1_create_batch_enqueues_to_redis_streams_and_persists_db(isolated_env) -> None:
    client: AsyncClient = isolated_env["client"]
    redis: aioredis.Redis = isolated_env["redis"]
    stream_key: str = isolated_env["stream_key"]

    files = [
        ("files", ("alice_backend.pdf", make_minimal_pdf_bytes("Alice Java Spring Boot Kafka Redis"), "application/pdf")),
        ("files", ("bob_ai.pdf", make_minimal_pdf_bytes("Bob Python LangGraph FastAPI pgvector"), "application/pdf")),
        ("files", ("carol_fs.pdf", make_minimal_pdf_bytes("Carol Next.js TypeScript Docker"), "application/pdf")),
    ]
    resp = await client.post(
        "/api/v1/batches",
        data={"job_title": "AI Backend Engineer", "jd_text": "FastAPI, LangGraph, Redis"},
        files=files,
    )
    assert resp.status_code == 202, resp.text
    payload = resp.json()
    assert payload["total_files"] == 3
    assert payload["status"] == "PENDING"
    assert len(payload["task_ids"]) == 3

    stream_len = await redis.xlen(stream_key)
    assert stream_len == 3

    detail_resp = await client.get(f"/api/v1/batches/{payload['batch_id']}")
    assert detail_resp.status_code == 200
    assert len(detail_resp.json()["tasks"]) == 3


@pytest.mark.integration
@pytest.mark.asyncio
async def test_2_worker_processes_batch_end_to_end_and_ranks_candidates(isolated_env) -> None:
    client: AsyncClient = isolated_env["client"]
    redis: aioredis.Redis = isolated_env["redis"]
    session_factory = isolated_env["session_factory"]

    files = [
        ("files", (f"cand_{i}.pdf", make_minimal_pdf_bytes(f"Unique resume content {i} {uuid4()}"), "application/pdf"))
        for i in range(4)
    ]
    create_resp = await client.post(
        "/api/v1/batches",
        data={"job_title": "Agent Engineer", "jd_text": "LangGraph MCP RAG"},
        files=files,
    )
    batch_id = create_resp.json()["batch_id"]

    worker = ResumeWorker(
        redis=redis,
        session_factory=session_factory,
        processor=MockResumeProcessor(stage_delay_sec=0.005),
    )
    processed = await worker.read_once(count=10, block_ms=500)
    assert processed == 4

    batch_resp = await client.get(f"/api/v1/batches/{batch_id}")
    assert batch_resp.status_code == 200
    batch_data = batch_resp.json()
    assert batch_data["status"] == "COMPLETED"
    assert batch_data["completed_files"] == 4
    assert batch_data["failed_files"] == 0
    scores = [t["final_score"] for t in batch_data["tasks"]]
    assert all(s is not None for s in scores)
    assert scores == sorted(scores, reverse=True)

    first_task_id = batch_data["tasks"][0]["id"]
    task_resp = await client.get(f"/api/v1/tasks/{first_task_id}")
    assert task_resp.status_code == 200
    task_data = task_resp.json()
    assert task_data["status"] == "SUCCEEDED"
    assert len(task_data["evidence_quotes"]) >= 1
    assert len(task_data["interview_questions"]) == 3


@pytest.mark.integration
@pytest.mark.asyncio
async def test_3_sha256_l1_parse_cache_reuses_parsed_resume_and_skips_parsing(isolated_env) -> None:
    client: AsyncClient = isolated_env["client"]
    redis: aioredis.Redis = isolated_env["redis"]
    session_factory = isolated_env["session_factory"]

    unique_bytes = make_minimal_pdf_bytes(f"Duplicate resume payload {uuid4()} with Redis & Kafka")

    # Batch 1: cold cache
    r1 = await client.post(
        "/api/v1/batches",
        data={"job_title": "Backend Intern", "jd_text": "Redis Kafka"},
        files=[("files", ("resume_dup.pdf", unique_bytes, "application/pdf"))],
    )
    assert r1.status_code == 202
    assert r1.json()["cached_files"] == 0

    spy1 = SpyProcessor(stage_delay_sec=0.005)
    w1 = ResumeWorker(redis=redis, session_factory=session_factory, processor=spy1)
    assert await w1.read_once(count=5, block_ms=500) == 1
    assert any(stage == "PARSING" for _, stage in spy1.executed_stages)

    # Batch 2: identical resume bytes -> L1 cache hit!
    r2 = await client.post(
        "/api/v1/batches",
        data={"job_title": "AI Fullstack Intern", "jd_text": "FastAPI Next.js"},
        files=[("files", ("resume_dup_renamed.pdf", unique_bytes, "application/pdf"))],
    )
    assert r2.status_code == 202
    assert r2.json()["cached_files"] == 1
    batch2_id = r2.json()["batch_id"]

    spy2 = SpyProcessor(stage_delay_sec=0.005)
    w2 = ResumeWorker(redis=redis, session_factory=session_factory, processor=spy2)
    assert await w2.read_once(count=5, block_ms=500) == 1
    # PARSING stage was completely skipped thanks to L1 SHA-256 cache
    assert not any(stage == "PARSING" for _, stage in spy2.executed_stages)

    b2 = (await client.get(f"/api/v1/batches/{batch2_id}")).json()
    assert b2["cache_hit_count"] == 1
    assert b2["cache_hit_rate"] == 1.0
    assert b2["tasks"][0]["token_usage"] == 420

    # Cleanup cached key
    sha = b2["tasks"][0]["file_sha256"]
    await redis.delete(parse_cache_key(sha, owner_id=isolated_env["user_id"]))


@pytest.mark.integration
@pytest.mark.asyncio
async def test_4_worker_crash_mid_flight_recovered_by_xautoclaim_zero_task_loss(
    isolated_env,
) -> None:
    client: AsyncClient = isolated_env["client"]
    redis: aioredis.Redis = isolated_env["redis"]
    session_factory = isolated_env["session_factory"]
    stream_key: str = isolated_env["stream_key"]
    group_name: str = isolated_env["group_name"]

    resp = await client.post(
        "/api/v1/batches",
        data={"job_title": "Crash Recovery Role", "jd_text": "Redis Streams XAUTOCLAIM"},
        files=[
            (
                "files",
                ("crash_victim.pdf", make_minimal_pdf_bytes(f"Crash test resume {uuid4()}"), "application/pdf"),
            )
        ],
    )
    batch_id = resp.json()["batch_id"]
    task_id = resp.json()["task_ids"][0]

    # Worker A crashes immediately upon entering ANALYZING (after PARSING checkpoint saved)
    async def kill_worker_on_analyzing(_tid: UUID, stage: str) -> None:
        if stage == "ANALYZING":
            raise asyncio.CancelledError("Simulated SIGKILL mid-flight!")

    worker_a = ResumeWorker(
        redis=redis,
        session_factory=session_factory,
        consumer_name="worker-A-doomed",
        processor=MockResumeProcessor(stage_delay_sec=0.005),
        stage_hook=kill_worker_on_analyzing,
    )
    with pytest.raises(asyncio.CancelledError):
        await worker_a.read_once(count=4, block_ms=500)

    # Verify message is still pending in Redis PEL (NOT lost, NOT acked)
    pending_info = await redis.xpending(stream_key, group_name)
    assert pending_info["pending"] == 1

    # Wait briefly past claim_idle_ms (100ms), then Worker B reclaims via XAUTOCLAIM
    await asyncio.sleep(0.18)
    spy_b = SpyProcessor(stage_delay_sec=0.005)
    worker_b = ResumeWorker(
        redis=redis,
        session_factory=session_factory,
        consumer_name="worker-B-survivor",
        claim_idle_ms=100,
        processor=spy_b,
    )
    reclaimed_count = await worker_b.reclaim_once(count=10)
    assert reclaimed_count == 1

    # PARSING was already checkpointed by Worker A, so Worker B resumes from ANALYZING!
    assert not any(stage == "PARSING" for _, stage in spy_b.executed_stages)
    assert any(stage == "ANALYZING" for _, stage in spy_b.executed_stages)

    # Verify zero pending entries and task/batch SUCCEEDED
    pending_after = await redis.xpending(stream_key, group_name)
    assert pending_after["pending"] == 0

    task_data = (await client.get(f"/api/v1/tasks/{task_id}")).json()
    assert task_data["status"] == "SUCCEEDED"
    assert task_data["final_score"] is not None

    batch_data = (await client.get(f"/api/v1/batches/{batch_id}")).json()
    assert batch_data["status"] == "COMPLETED"
    assert batch_data["completed_files"] == 1


@pytest.mark.integration
@pytest.mark.asyncio
async def test_5_worker_semaphore_enforces_concurrency_limit(isolated_env) -> None:
    client: AsyncClient = isolated_env["client"]
    redis: aioredis.Redis = isolated_env["redis"]
    session_factory = isolated_env["session_factory"]

    files = [
        ("files", (f"conc_{i}.pdf", make_minimal_pdf_bytes(f"Concurrency test {i} {uuid4()}"), "application/pdf"))
        for i in range(8)
    ]
    resp = await client.post(
        "/api/v1/batches",
        data={"job_title": "Concurrency Check", "jd_text": "Semaphore"},
        files=files,
    )
    batch_id = resp.json()["batch_id"]

    worker = ResumeWorker(
        redis=redis,
        session_factory=session_factory,
        concurrency=3,
        processor=MockResumeProcessor(stage_delay_sec=0.03),
    )
    processed = await worker.read_once(count=8, block_ms=500)
    assert processed == 8
    assert 2 <= worker.max_observed_concurrency <= 3

    batch_data = (await client.get(f"/api/v1/batches/{batch_id}")).json()
    assert batch_data["status"] == "COMPLETED"
    assert batch_data["completed_files"] == 8


@pytest.mark.integration
@pytest.mark.asyncio
async def test_6_poison_task_moves_to_dlq_after_max_retries_and_retry_failed_recovers(
    isolated_env,
) -> None:
    client: AsyncClient = isolated_env["client"]
    redis: aioredis.Redis = isolated_env["redis"]
    session_factory = isolated_env["session_factory"]
    dlq_key: str = isolated_env["dlq_key"]

    resp = await client.post(
        "/api/v1/batches",
        data={"job_title": "DLQ Recovery", "jd_text": "Reliability"},
        files=[
            ("files", ("good.pdf", make_minimal_pdf_bytes(f"Good resume {uuid4()}"), "application/pdf")),
            ("files", ("poison.pdf", make_minimal_pdf_bytes(f"Poison resume {uuid4()}"), "application/pdf")),
        ],
    )
    batch_id = resp.json()["batch_id"]

    failing_worker = ResumeWorker(
        redis=redis,
        session_factory=session_factory,
        consumer_name="worker-dlq",
        claim_idle_ms=60,
        max_retries=3,
        processor=FailingProcessor(fail_filename="poison.pdf"),
    )
    # Attempt 1: good.pdf succeeds, poison.pdf fails (retry_count=1, stays in PEL)
    await failing_worker.read_once(count=4, block_ms=500)
    # Attempt 2 & 3 via XAUTOCLAIM
    for _ in range(2):
        await asyncio.sleep(0.09)
        await failing_worker.reclaim_once(count=10)

    batch_data = (await client.get(f"/api/v1/batches/{batch_id}")).json()
    assert batch_data["status"] == "PARTIAL_FAILED"
    assert batch_data["completed_files"] == 1
    assert batch_data["failed_files"] == 1
    assert await redis.xlen(dlq_key) == 1

    # Now trigger POST /api/v1/batches/{id}/retry-failed and process with healthy worker
    retry_resp = await client.post(f"/api/v1/batches/{batch_id}/retry-failed")
    assert retry_resp.status_code == 200
    assert retry_resp.json()["requeued_count"] == 1

    healthy_worker = ResumeWorker(
        redis=redis,
        session_factory=session_factory,
        consumer_name="worker-healthy",
        processor=MockResumeProcessor(stage_delay_sec=0.005),
    )
    assert await healthy_worker.read_once(count=5, block_ms=500) == 1

    final_batch = (await client.get(f"/api/v1/batches/{batch_id}")).json()
    assert final_batch["status"] == "COMPLETED"
    assert final_batch["completed_files"] == 2
    assert final_batch["failed_files"] == 0


@pytest.mark.integration
@pytest.mark.asyncio
async def test_7_worker_idempotency_skips_already_succeeded_task(isolated_env) -> None:
    client: AsyncClient = isolated_env["client"]
    redis: aioredis.Redis = isolated_env["redis"]
    session_factory = isolated_env["session_factory"]
    stream_key: str = isolated_env["stream_key"]
    group_name: str = isolated_env["group_name"]

    resp = await client.post(
        "/api/v1/batches",
        data={"job_title": "Idempotency Role", "jd_text": "Idempotent"},
        files=[("files", ("idem.pdf", make_minimal_pdf_bytes(f"Idem resume {uuid4()}"), "application/pdf"))],
    )
    batch_id = resp.json()["batch_id"]
    task_id = resp.json()["task_ids"][0]

    worker = ResumeWorker(
        redis=redis,
        session_factory=session_factory,
        processor=MockResumeProcessor(stage_delay_sec=0.005),
    )
    assert await worker.read_once(count=4, block_ms=500) == 1

    before = (await client.get(f"/api/v1/tasks/{task_id}")).json()
    assert before["status"] == "SUCCEEDED"

    # Manually inject a duplicate Redis Stream delivery for the already succeeded task
    await redis.xadd(
        stream_key,
        {"task_id": task_id, "batch_id": batch_id, "file_path": "ignored.pdf"},
    )
    spy = SpyProcessor(stage_delay_sec=0.005)
    worker2 = ResumeWorker(redis=redis, session_factory=session_factory, processor=spy)
    assert await worker2.read_once(count=4, block_ms=500) == 1

    # Processor must NOT have run again and PEL must be empty
    assert spy.executed_stages == []
    pending = await redis.xpending(stream_key, group_name)
    assert pending["pending"] == 0

    after = (await client.get(f"/api/v1/tasks/{task_id}")).json()
    assert after["token_usage"] == before["token_usage"]


@pytest.mark.integration
@pytest.mark.asyncio
async def test_8_sse_events_endpoint_streams_live_progress_and_done(isolated_env) -> None:
    client: AsyncClient = isolated_env["client"]
    redis: aioredis.Redis = isolated_env["redis"]
    session_factory = isolated_env["session_factory"]

    resp = await client.post(
        "/api/v1/batches",
        data={"job_title": "SSE Stream Role", "jd_text": "Real-time SSE"},
        files=[
            ("files", ("sse_1.pdf", make_minimal_pdf_bytes(f"SSE one {uuid4()}"), "application/pdf")),
            ("files", ("sse_2.pdf", make_minimal_pdf_bytes(f"SSE two {uuid4()}"), "application/pdf")),
        ],
    )
    batch_id = resp.json()["batch_id"]

    received_events: list[tuple[str, dict]] = []

    async def consume_sse() -> None:
        current_event = "message"
        async with client.stream("GET", f"/api/v1/batches/{batch_id}/events") as stream_resp:
            assert stream_resp.status_code == 200
            async for line in stream_resp.aiter_lines():
                if line.startswith("event:"):
                    current_event = line.split(":", 1)[1].strip()
                elif line.startswith("data:"):
                    data = json.loads(line.split(":", 1)[1].strip())
                    received_events.append((current_event, data))
                    if current_event == "done":
                        break

    async def run_worker_delayed() -> None:
        await asyncio.sleep(0.15)
        worker = ResumeWorker(
            redis=redis,
            session_factory=session_factory,
            processor=MockResumeProcessor(stage_delay_sec=0.01),
        )
        await worker.read_once(count=4, block_ms=500)

    await asyncio.wait_for(asyncio.gather(consume_sse(), run_worker_delayed()), timeout=10.0)

    event_types = [etype for etype, _ in received_events]
    assert event_types[0] == "snapshot"
    assert "progress" in event_types
    assert event_types[-1] == "done"

    progress_stages = {data.get("stage") for etype, data in received_events if etype == "progress"}
    assert "SUCCEEDED" in progress_stages
    done_payload = received_events[-1][1]
    assert done_payload["batch_status"] == "COMPLETED"
    assert done_payload["completed"] == 2

    # Verify DB state matches
    async with session_factory() as session:
        batch = await session.get(ScreeningBatch, UUID(batch_id))
        assert batch is not None and batch.status == "COMPLETED"
        tasks = [await session.get(ResumeTask, UUID(tid)) for tid in resp.json()["task_ids"]]
        assert all(t is not None and t.status == "SUCCEEDED" for t in tasks)

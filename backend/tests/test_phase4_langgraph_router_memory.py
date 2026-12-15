from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete

from app.agent.graph import (
    MAX_REFLECTION_LOOPS,
    METRIC_EVIDENCE_RE,
    _detect_inflation_signals,
    build_screening_graph,
)
from app.agent.memory import retrieve_calibration_hints
from app.auth.security import create_access_token
from app.config import Settings, get_settings
from app.db.models import CalibrationMemory, User
from app.db.redis_client import close_redis, get_redis
from app.db.session import close_engine, get_session_factory
from app.main import create_app
from app.rag.parser import extract_github_urls
from app.router.model_router import (
    LLMCallResult,
    SlidingWindowCircuitBreaker,
    TieredModelRouter,
)
from app.services.langgraph_processor import LangGraphResumeProcessor
from app.worker import ResumeWorker
from tests.conftest import make_minimal_pdf_bytes


class HallucinatingAnalyzerRouter(TieredModelRouter):
    """Test double whose Analyzer emits ungrounded quotes & inflated score on attempt 1."""

    def __init__(self, *, always_hallucinate: bool = False) -> None:
        super().__init__(mock_mode=True)
        self.always_hallucinate = always_hallucinate
        self.analyzer_calls = 0

    async def call_json(
        self,
        *,
        tier: str,
        system_prompt: str,
        user_prompt: str,
        mock_payload: dict[str, Any],
    ) -> LLMCallResult:
        if "Technical Resume Analyzer" in system_prompt:
            self.analyzer_calls += 1
            if self.always_hallucinate or self.analyzer_calls == 1:
                bad_payload = dict(mock_payload)
                bad_payload["final_score"] = 91.0
                bad_payload["evidence_quotes"] = [
                    {
                        "dimension": "impact",
                        "quote": "Completely fabricated achievement that does not exist in resume",
                    }
                ]
                return await super().call_json(
                    tier=tier,
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    mock_payload=bad_payload,
                )
        return await super().call_json(
            tier=tier,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            mock_payload=mock_payload,
        )


def test_metric_regex_matches_percentages_and_comma_numbers() -> None:
    sample = (
        "EXPERIENCE\n"
        "Verified production metrics: 94% Top-10 recall, 65% lower token cost, "
        "2,800 TPS sustained, P99 latency 38ms.\n"
        "GitHub: https://github.com/synth-cand-s-02/core-engine"
    )
    matches = METRIC_EVIDENCE_RE.findall(sample)
    assert len(matches) >= 4
    flags = _detect_inflation_signals(sample, {"experience": sample})
    assert flags == []
    assert extract_github_urls(sample) == ["https://github.com/synth-cand-s-02/core-engine"]


def test_circuit_breaker_trips_at_40_percent_failure_rate() -> None:
    cb = SlidingWindowCircuitBreaker(
        window_size=10,
        failure_threshold=0.40,
        min_samples=5,
        cooldown_seconds=60.0,
    )
    cb.record_success()
    cb.record_success()
    cb.record_success()
    cb.record_failure()
    assert not cb.is_open  # 1/4 = 25%, below min_samples

    cb.record_failure()
    assert cb.failure_rate == pytest.approx(0.40)
    assert cb.is_open


@pytest.mark.asyncio
async def test_router_fails_over_to_fallback_when_primary_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    router = TieredModelRouter(
        mock_mode=False,
        circuit_breaker=SlidingWindowCircuitBreaker(min_samples=2, failure_threshold=0.4),
    )
    router.settings = Settings(
        llm_mock_mode=False,
        tier1_api_key="real-primary-key",
        tier1_model="gemini-2.5-flash",
        fallback_api_key="real-fallback-key",
        fallback_model="Qwen/Qwen2.5-7B-Instruct",
    )

    called_models: list[str] = []

    async def fake_invoke(
        *, base_url: str, api_key: str, model: str, system_prompt: str, user_prompt: str, timeout: float = 30.0
    ) -> tuple[str, int, int]:
        called_models.append(model)
        if model == "gemini-2.5-flash":
            raise httpx.ReadTimeout("Primary 429/timeout")
        return ('{"ok": true}', 120, 40)

    monkeypatch.setattr(router, "_invoke_openai_compatible", fake_invoke)

    res = await router.call_json(
        tier="light",
        system_prompt="sys",
        user_prompt="usr",
        mock_payload={"ok": False},
    )
    assert res.used_fallback is True
    assert res.tier_used == "fallback"
    assert res.parsed_json == {"ok": True}
    assert called_models == ["gemini-2.5-flash", "Qwen/Qwen2.5-7B-Instruct"]


@pytest.mark.asyncio
async def test_langgraph_reflection_rejects_hallucination_and_retries_analyzer() -> None:
    router = HallucinatingAnalyzerRouter(always_hallucinate=False)
    graph = build_screening_graph(router, github_live_enabled=False)

    resume_text = (
        "Projects\n"
        "Built a distributed FastAPI and Redis Streams pipeline handling 50 concurrent PDFs "
        "with 0 task loss and 62% latency reduction.\n"
        "GitHub: https://github.com/test-dev/hirepilot"
    )
    state = await graph.ainvoke(
        {
            "task_id": "t-reflect-1",
            "job_title": "AI Backend Engineer",
            "jd_text": "FastAPI Redis Streams LangGraph pgvector",
            "raw_text": resume_text,
            "parsed_resume": {
                "experience": "",
                "projects": resume_text,
                "skills": ["FastAPI", "Redis"],
                "github_urls": ["https://github.com/test-dev/hirepilot"],
            },
            "rag_benchmarks": [],
            "memory_hints": [],
            "loop_count": 0,
            "token_usage": 0,
            "estimated_cost": "0",
        }
    )

    # Attempt 1 hallucinated quote -> Reflector rejected -> Attempt 2 succeeded!
    assert router.analyzer_calls == 2
    assert state["final_output"]["reflection_loops"] == 1
    assert state["final_output"]["low_confidence"] is False
    assert state["model_tier_used"] == "light_plus_frontier"


@pytest.mark.asyncio
async def test_langgraph_reflection_loop_guard_caps_at_two_iterations() -> None:
    router = HallucinatingAnalyzerRouter(always_hallucinate=True)
    graph = build_screening_graph(router, github_live_enabled=False)

    crud_resume = "Projects\nBuilt a basic Todo App and Library CRUD website following a tutorial."
    state = await graph.ainvoke(
        {
            "task_id": "t-loop-cap",
            "job_title": "Backend Engineer",
            "jd_text": "Distributed systems Kafka Redis",
            "raw_text": crud_resume,
            "parsed_resume": {
                "experience": "",
                "projects": crud_resume,
                "skills": [],
                "github_urls": [],
            },
            "rag_benchmarks": [],
            "memory_hints": [],
            "loop_count": 0,
            "token_usage": 0,
            "estimated_cost": "0",
        }
    )

    # 1 initial pass + 2 reflection retries = 3 Analyzer calls max (never infinite loop!)
    assert router.analyzer_calls == MAX_REFLECTION_LOOPS + 1
    assert state["final_output"]["reflection_loops"] == MAX_REFLECTION_LOOPS
    assert state["final_output"]["low_confidence"] is True


@pytest.mark.integration
@pytest.mark.asyncio
async def test_full_langgraph_pipeline_and_calibration_memory_loop(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    suffix = uuid4().hex[:8]
    stream_key = f"hirepilot:test:p4:{suffix}"
    dlq_key = f"hirepilot:test:p4dlq:{suffix}"
    group_name = f"workers-p4-{suffix}"
    role_cat = f"agent_p4_{suffix}"

    base = get_settings()
    test_settings = Settings(
        database_url=base.database_url,
        redis_url=base.redis_url,
        upload_dir=str(tmp_path / "uploads"),
        redis_stream_key=stream_key,
        redis_dlq_key=dlq_key,
        redis_consumer_group=group_name,
        llm_mock_mode=True,
    )
    monkeypatch.setattr("app.config.get_settings", lambda: test_settings)
    monkeypatch.setattr("app.api.batches.get_settings", lambda: test_settings)
    monkeypatch.setattr("app.worker.get_settings", lambda: test_settings)
    monkeypatch.setattr("app.router.model_router.get_settings", lambda: test_settings)
    monkeypatch.setattr("app.rag.embeddings.get_settings", lambda: test_settings)

    await close_redis()
    await close_engine()

    app = create_app()
    transport = ASGITransport(app=app)
    redis = get_redis()
    session_factory = get_session_factory()

    strong_resume = make_minimal_pdf_bytes(
        "EXPERIENCE\n"
        "AI Backend Intern - Built LangGraph multi-agent orchestration, PostgreSQL pgvector HNSW "
        "and BM25 RRF hybrid search, cutting token cost by 65% and latency by 62%.\n"
        "PROJECTS\n"
        "HirePilot - FastAPI, Redis Streams XAUTOCLAIM, Docker, PyTest, SSRF-hardened MCP server.\n"
        "GitHub: https://github.com/strong-dev/hirepilot\n"
    )
    inflated_crud = make_minimal_pdf_bytes(
        "PROJECTS\n"
        "Revolutionary 100x world-class Todo App and Library CRUD management system built from tutorial.\n"
    )

    user_id = None
    try:
        async with session_factory() as session:
            user = User(
                email=f"p4-{suffix}@example.com",
                name="Phase4 Tester",
                role="user",
                token_version=1,
            )
            session.add(user)
            await session.commit()
            await session.refresh(user)
            user_id = user.id

        token = create_access_token(user_id, role="user", token_version=1)
        async with AsyncClient(
            transport=transport,
            base_url="http://test",
            headers={"Authorization": f"Bearer {token}"},
        ) as client:
            create_resp = await client.post(
                "/api/v1/batches",
                data={
                    "job_title": "Agent Engineer",
                    "jd_text": "LangGraph MCP pgvector BM25 Redis Streams FastAPI",
                },
                files=[
                    ("files", ("strong_candidate.pdf", strong_resume, "application/pdf")),
                    ("files", ("inflated_crud.pdf", inflated_crud, "application/pdf")),
                ],
            )
            assert create_resp.status_code == 202, create_resp.text
            batch_id = create_resp.json()["batch_id"]

            processor = LangGraphResumeProcessor(
                session_factory=session_factory,
                router=TieredModelRouter(mock_mode=True),
                github_live_enabled=False,
            )
            worker = ResumeWorker(
                redis=redis,
                session_factory=session_factory,
                processor=processor,
            )
            assert await worker.read_once(count=5, block_ms=500) == 2

            batch_data = (await client.get(f"/api/v1/batches/{batch_id}")).json()
            assert batch_data["status"] == "COMPLETED"
            assert batch_data["rubric_json"] is not None  # Batch rubric cached by Planner!

            tasks = batch_data["tasks"]
            assert tasks[0]["filename"] == "strong_candidate.pdf"
            assert tasks[1]["filename"] == "inflated_crud.pdf"
            assert tasks[0]["final_score"] > tasks[1]["final_score"] + 15.0

            # Submit human calibration feedback on the CRUD resume -> writes 1024-dim vector to calibration_memory
            crud_task_id = tasks[1]["id"]
            fb_resp = await client.post(
                f"/api/v1/tasks/{crud_task_id}/feedback",
                json={
                    "adjusted_score": 28.5,
                    "reason": "Pure CRUD tutorial clone with buzzwords must never exceed 30 points",
                    "role_category": role_cat,
                },
            )
            assert fb_resp.status_code == 201, fb_resp.text
            assert fb_resp.json()["adjusted_score"] == pytest.approx(28.5)

            # Verify calibration memory is retrievable via pgvector HNSW cosine search
            async with session_factory() as session:
                hints = await retrieve_calibration_hints(
                    session,
                    query_text="Todo App Library CRUD tutorial buzzwords",
                    role_category=role_cat,
                    owner_id=user_id,
                    top_k=2,
                )
                assert len(hints) == 1
                assert "Pure CRUD tutorial clone" in hints[0]["reason"]
                assert Decimal(str(hints[0]["adjusted_score"])) == Decimal("28.5")
    finally:
        async with session_factory() as session:
            await session.execute(
                delete(CalibrationMemory).where(CalibrationMemory.role_category == role_cat)
            )
            if user_id is not None:
                await session.execute(delete(User).where(User.id == user_id))
            await session.commit()
        await redis.delete(stream_key, dlq_key)
        await close_redis()
        await close_engine()

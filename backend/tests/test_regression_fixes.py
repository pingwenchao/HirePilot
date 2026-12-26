"""Regression unit tests covering P0, P1, and P2 code review fixes."""

from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.agent.graph import build_screening_graph
from app.auth.deps import get_current_user
from app.config import Settings
from app.db.session import check_postgres_health, get_db
from app.main import create_app
from app.mcp_tools.github_server import inspect_github_repo_impl
from app.mcp_tools.ssrf import SSRFBlockedError, validate_github_url
from app.rag.parser import extract_text_from_pdf_bytes, parse_resume_sections
from app.rag.retriever import HYBRID_RRF_SQL, build_bm25_or_tsquery
from app.router.model_router import (
    EmptyLLMResponseError,
    LLMCallResult,
    SlidingWindowCircuitBreaker,
    TieredModelRouter,
    _extract_json_block,
)
from tests.conftest import make_minimal_pdf_bytes

# ---------------------------------------------------------------------------
# 1. Upload validation & API hardening
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_upload_rejects_empty_file_bad_pdf_oversized_and_too_many_files(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_settings = Settings(
        upload_dir=str(tmp_path / "uploads"),
        max_upload_file_bytes=1024,  # 1 KB cap for fast unit test
        max_batch_files=3,
    )
    monkeypatch.setattr("app.api.batches.get_settings", lambda: test_settings)

    app = create_app()
    fake_user = SimpleNamespace(
        id=uuid4(),
        role="user",
        preferences_json=None,
    )

    async def fake_db():
        mock_sess = AsyncMock()
        cnt_res = MagicMock()
        cnt_res.scalar_one.return_value = 0
        mock_sess.execute = AsyncMock(return_value=cnt_res)
        yield mock_sess

    app.dependency_overrides[get_db] = fake_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Empty file -> 400
        resp = await client.post(
            "/api/v1/batches",
            data={"job_title": "Backend Engineer", "jd_text": "Python FastAPI"},
            files=[("files", ("empty.pdf", b"", "application/pdf"))],
        )
        assert resp.status_code == 400
        assert "empty" in resp.text.lower()

        # Non-PDF bytes masquerading as .pdf -> 400
        resp = await client.post(
            "/api/v1/batches",
            data={"job_title": "Backend Engineer", "jd_text": "Python FastAPI"},
            files=[("files", ("fake.pdf", b"not actually a pdf file", "application/pdf"))],
        )
        assert resp.status_code == 400
        assert "%PDF-" in resp.text

        # Oversized file -> 413
        resp = await client.post(
            "/api/v1/batches",
            data={"job_title": "Backend Engineer", "jd_text": "Python FastAPI"},
            files=[("files", ("huge.pdf", b"%PDF-1.4\n" + b"A" * 2048, "application/pdf"))],
        )
        assert resp.status_code == 413

        # Too many files in batch -> 400
        valid_pdf = make_minimal_pdf_bytes("Valid Resume")
        resp = await client.post(
            "/api/v1/batches",
            data={"job_title": "Backend Engineer", "jd_text": "Python FastAPI"},
            files=[("files", (f"r{i}.pdf", valid_pdf, "application/pdf")) for i in range(4)],
        )
        assert resp.status_code == 400
        assert "At most 3" in resp.text

        # Job title too long (>128) -> 400
        resp = await client.post(
            "/api/v1/batches",
            data={"job_title": "X" * 129, "jd_text": "Python FastAPI"},
            files=[("files", ("ok.pdf", valid_pdf, "application/pdf"))],
        )
        assert resp.status_code == 400

        # Filename too long (>255) -> 400
        resp = await client.post(
            "/api/v1/batches",
            data={"job_title": "Backend Engineer", "jd_text": "Python FastAPI"},
            files=[("files", ("a" * 256 + ".pdf", valid_pdf, "application/pdf"))],
        )
        assert resp.status_code == 400

        # Invalid limit query parameter -> 422
        assert (await client.get("/api/v1/batches?limit=-1")).status_code == 422
        assert (await client.get("/api/v1/batches?limit=101")).status_code == 422
        assert (await client.get("/api/v1/benchmarks?limit=0")).status_code == 422
        assert (await client.get("/api/v1/benchmarks?limit=101")).status_code == 422


@pytest.mark.asyncio
async def test_upload_cleans_up_files_when_db_commit_fails(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    upload_dir = tmp_path / "uploads"
    test_settings = Settings(upload_dir=str(upload_dir))
    monkeypatch.setattr("app.api.batches.get_settings", lambda: test_settings)
    monkeypatch.setattr("app.api.batches.get_redis", lambda: AsyncMock())
    monkeypatch.setattr("app.api.batches.ensure_consumer_group", AsyncMock())
    monkeypatch.setattr("app.api.batches.get_parse_cache", AsyncMock(return_value=None))

    fake_session = AsyncMock()
    cnt_res = MagicMock()
    cnt_res.scalar_one.return_value = 0
    fake_session.execute = AsyncMock(return_value=cnt_res)
    fake_session.add = MagicMock()
    fake_session.commit = AsyncMock(side_effect=RuntimeError("DB commit exploded"))

    app = create_app()
    fake_user = SimpleNamespace(
        id=uuid4(),
        role="user",
        preferences_json=None,
    )

    async def override_db():
        yield fake_session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    valid_pdf = make_minimal_pdf_bytes("Cleanup Resume Content")
    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        resp = await client.post(
            "/api/v1/batches",
            data={"job_title": "Backend Engineer", "jd_text": "FastAPI Redis"},
            files=[("files", ("cleanup.pdf", valid_pdf, "application/pdf"))],
        )
    assert resp.status_code == 500
    fake_session.rollback.assert_awaited_once()
    remaining_files = [p for p in upload_dir.rglob("*") if p.is_file()] if upload_dir.exists() else []
    assert remaining_files == []


@pytest.mark.asyncio
async def test_request_id_middleware_sets_and_echoes_header(client: AsyncClient) -> None:
    with (
        patch(
            "app.main.check_postgres_health",
            new=AsyncMock(return_value={"status": "ok", "extensions": ["pg_trgm", "vector"]}),
        ),
        patch(
            "app.main.check_redis_health",
            new=AsyncMock(return_value={"status": "ok"}),
        ),
    ):
        resp_auto = await client.get("/health")
        assert resp_auto.headers.get("X-Request-ID")

        resp_echo = await client.get("/health", headers={"X-Request-ID": "req-trace-123"})
        assert resp_echo.headers.get("X-Request-ID") == "req-trace-123"


@pytest.mark.asyncio
async def test_postgres_health_requires_vector_extension(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_conn = AsyncMock()
    fake_ext_res = MagicMock()
    fake_ext_res.fetchall.return_value = [("pg_trgm",)]  # missing 'vector'
    fake_conn.execute = AsyncMock(side_effect=[MagicMock(), fake_ext_res])

    class FakeConnectCtx:
        async def __aenter__(self):
            return fake_conn

        async def __aexit__(self, *args: object):
            return False

    fake_engine = MagicMock()
    fake_engine.connect.return_value = FakeConnectCtx()
    monkeypatch.setattr("app.db.session.get_engine", lambda: fake_engine)

    status_payload = await check_postgres_health()
    assert status_payload["status"] == "error"
    assert "vector" in status_payload["error"]


# ---------------------------------------------------------------------------
# 2. Hybrid RAG BM25 OR query builder
# ---------------------------------------------------------------------------


def test_bm25_or_query_builder_handles_long_resumes_tech_tokens_and_chinese() -> None:
    long_resume = (
        "Senior Backend Engineer specializing in C++, C#, .NET, Next.js, LangGraph, pgvector, "
        "分布式系统, 高并发架构, Redis Streams, XAUTOCLAIM, Kafka, FastAPI, PostgreSQL, Docker, "
        "Kubernetes, Prometheus, Testcontainers, PyTest, TypeScript, GraphQL, gRPC, Rust, Go "
        + "extra filler words " * 80
    )
    tsq = build_bm25_or_tsquery(long_resume, max_terms=16)
    terms = [t.strip() for t in tsq.split("|")]
    assert 1 <= len(terms) <= 16
    assert len(terms) == len(set(terms))
    assert "c" in terms  # C++ / C# safely normalized
    assert "net" in terms  # .NET safely normalized
    assert "next.js" in terms
    assert "langgraph" in terms
    assert "pgvector" in terms
    assert "分布式系统" in terms
    # Never emit raw tsquery operators or invalid chars inside lexemes
    for term in terms:
        assert not any(ch in term for ch in "+#()&!:'*<>")

    # Punctuation-only query falls back safely to empty string
    assert build_bm25_or_tsquery("!!! +++ ### ---") == ""

    # SQL uses OR to_tsquery + ORDER BY r_bm25 ASC LIMIT 20
    sql_text = str(HYBRID_RRF_SQL)
    assert "to_tsquery('simple'" in sql_text
    assert "ORDER BY r_bm25 ASC" in sql_text
    assert "LIMIT 20" in sql_text


# ---------------------------------------------------------------------------
# 3. Live LLM guardrails, null safety, partial hallucination & prompt injection
# ---------------------------------------------------------------------------


class LenientMalformedLLMRouter(TieredModelRouter):
    """Simulates a lenient live LLM returning empty/null inflation flags and malformed fields."""

    def __init__(self, *, mode: str) -> None:
        super().__init__(mock_mode=True)
        self.mode = mode
        self.seen_prompts: list[str] = []
        self.analyzer_calls = 0

    async def call_json(
        self,
        *,
        tier: str,
        system_prompt: str,
        user_prompt: str,
        mock_payload: dict[str, Any],
    ) -> LLMCallResult:
        self.seen_prompts.append(user_prompt)
        if "Technical Resume Analyzer" in system_prompt:
            self.analyzer_calls += 1
            if self.mode == "empty_flags_high_score":
                payload = {
                    "final_score": 88.0,
                    "sub_scores": {"experience": 25, "project_depth": 26, "impact": 22, "originality": 15},
                    "evidence_quotes": mock_payload["evidence_quotes"],
                    "inflation_flags": [],  # Lenient LLM returned empty list!
                    "summary": "Looks great!",
                }
            elif self.mode == "null_fields":
                payload = {
                    "final_score": None,
                    "sub_scores": None,
                    "evidence_quotes": None,
                    "inflation_flags": None,
                    "summary": None,
                }
            elif self.mode == "partial_hallucination":
                if self.analyzer_calls == 1:
                    payload = {
                        "final_score": 82.0,
                        "sub_scores": mock_payload["sub_scores"],
                        "evidence_quotes": [
                            mock_payload["evidence_quotes"][0],  # 1 real verbatim quote
                            {"dimension": "impact", "quote": "Fabricated 10M DAU deployment never in resume"},
                        ],
                        "inflation_flags": [],
                        "summary": "Mixed real and fake quotes",
                    }
                else:
                    payload = mock_payload
            else:
                payload = mock_payload
            return LLMCallResult(
                content="{}",
                parsed_json=payload,
                model_used="fake-live-tier1",
                tier_used="light",
                prompt_tokens=100,
                completion_tokens=50,
                total_tokens=150,
                estimated_cost=Decimal("0.000100"),
                used_fallback=False,
            )

        if "Bar-Raiser Reflector Critic" in system_prompt:
            if self.mode == "null_fields":
                ref_payload: dict[str, Any] = {
                    "passed": True,
                    "critique": None,
                    "adjusted_score": None,
                    "interview_questions": None,
                }
            elif self.mode == "empty_flags_high_score":
                ref_payload = {
                    "passed": True,
                    "critique": "",
                    "adjusted_score": 88.0,
                    "interview_questions": ["Tell me more."],
                }
            else:
                ref_payload = mock_payload
            return LLMCallResult(
                content="{}",
                parsed_json=ref_payload,
                model_used="fake-live-tier2",
                tier_used="frontier",
                prompt_tokens=120,
                completion_tokens=60,
                total_tokens=180,
                estimated_cost=Decimal("0.000500"),
                used_fallback=False,
            )

        return await super().call_json(
            tier=tier,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            mock_payload=mock_payload,
        )


@pytest.mark.asyncio
async def test_live_llm_empty_inflation_flags_still_enforces_deterministic_guardrail() -> None:
    router = LenientMalformedLLMRouter(mode="empty_flags_high_score")
    graph = build_screening_graph(router, github_live_enabled=False)

    crud_resume = (
        "PROJECTS\n"
        "Built a revolutionary 100x Todo App and Library CRUD management website following a tutorial.\n"
    )
    state = await graph.ainvoke(
        {
            "task_id": "reg-inflation-1",
            "job_title": "Backend Engineer",
            "jd_text": "FastAPI Redis PostgreSQL",
            "raw_text": crud_resume,
            "parsed_resume": {"experience": "", "projects": crud_resume, "skills": [], "github_urls": []},
            "rag_benchmarks": [],
            "memory_hints": [],
            "loop_count": 0,
            "token_usage": 0,
            "estimated_cost": "0",
        }
    )

    final_out = state["final_output"]
    # Deterministic anti-inflation signals MUST be unioned even though LLM returned []
    assert any(f["severity"] == "high" for f in final_out["inflation_flags"])
    # High-inflation score cap MUST override lenient LLM score of 88.0
    assert final_out["final_score"] <= 60.0
    # Untrusted resume text MUST be wrapped in <resume_text>...</resume_text> delimiters
    assert any("<resume_text>" in p and "</resume_text>" in p for p in router.seen_prompts)


@pytest.mark.asyncio
async def test_live_llm_null_fields_do_not_crash_graph() -> None:
    router = LenientMalformedLLMRouter(mode="null_fields")
    graph = build_screening_graph(router, github_live_enabled=False)

    resume = (
        "EXPERIENCE\n"
        "Engineered FastAPI + PostgreSQL pgvector + Redis Streams pipeline handling 2,000 TPS at 35ms P99.\n"
    )
    state = await graph.ainvoke(
        {
            "task_id": "reg-null-1",
            "job_title": "AI Backend Engineer",
            "jd_text": "FastAPI pgvector Redis",
            "raw_text": resume,
            "parsed_resume": {"experience": resume, "projects": "", "skills": ["FastAPI"], "github_urls": []},
            "rag_benchmarks": [],
            "memory_hints": [],
            "loop_count": 0,
            "token_usage": 0,
            "estimated_cost": "0",
        }
    )

    final_out = state["final_output"]
    assert isinstance(final_out["final_score"], float)
    assert isinstance(final_out["sub_scores"], dict)
    assert isinstance(final_out["evidence_quotes"], list)
    assert isinstance(final_out["inflation_flags"], list)
    assert len(final_out["interview_questions"]) >= 3


@pytest.mark.asyncio
async def test_reflector_triggers_revision_on_partial_hallucination() -> None:
    router = LenientMalformedLLMRouter(mode="partial_hallucination")
    graph = build_screening_graph(router, github_live_enabled=False)

    resume = (
        "EXPERIENCE\n"
        "Built LangGraph multi-agent orchestrator with FastAPI, PostgreSQL pgvector HNSW, and Redis Streams "
        "achieving 92% recall and 65% lower token cost.\n"
    )
    state = await graph.ainvoke(
        {
            "task_id": "reg-partial-hallucination",
            "job_title": "Agent Engineer",
            "jd_text": "LangGraph FastAPI pgvector Redis",
            "raw_text": resume,
            "parsed_resume": {"experience": resume, "projects": "", "skills": ["LangGraph"], "github_urls": []},
            "rag_benchmarks": [],
            "memory_hints": [],
            "loop_count": 0,
            "token_usage": 0,
            "estimated_cost": "0",
        }
    )

    # Attempt 1 had 1 valid quote + 1 fabricated quote -> Reflector MUST reject and retry!
    assert router.analyzer_calls == 2
    assert state["final_output"]["reflection_loops"] == 1
    assert state["final_output"]["low_confidence"] is False


# ---------------------------------------------------------------------------
# 4. Parser fixes (inline Skills header & corrupt PDF binary safety)
# ---------------------------------------------------------------------------


def test_parser_preserves_inline_skills_and_rejects_corrupt_pdf_binary() -> None:
    resume_text = (
        "Jane Doe\n"
        "Skills: Python, FastAPI, PostgreSQL, pgvector, Redis, LangGraph, Docker, Kubernetes\n"
        "Projects:\n"
        "Built distributed screening engine.\n"
    )
    parsed = parse_resume_sections(resume_text)
    assert "Python, FastAPI, PostgreSQL" in parsed["skills_text"]
    assert "LangGraph" in parsed["skills"]
    assert "Built distributed screening engine." in parsed["projects"]

    # Corrupted %PDF- binary must return empty string rather than raw binary gibberish
    corrupt_pdf = b"%PDF-1.4\n\x00\xff\xfe\x10\x99corrupted_stream_object"
    assert extract_text_from_pdf_bytes(corrupt_pdf) == ""


# ---------------------------------------------------------------------------
# 5. SSRF CGNAT blocking & GitHub path traversal rejection
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("cgnat_ip", ["100.64.0.1", "100.100.100.200", "::ffff:100.100.100.200"])
def test_ssrf_blocks_cgnat_and_alibaba_metadata_ips(cgnat_ip: str) -> None:
    with pytest.raises(SSRFBlockedError, match="private/reserved IP"):
        validate_github_url(
            "https://api.github.com/users/octocat",
            resolver=lambda _h, _p: [cgnat_ip],
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "traversal_url",
    [
        "https://github.com/octocat/..",
        "https://github.com/octocat/.",
        "https://github.com/../etc",
    ],
)
async def test_github_repo_rejects_dot_dot_segments(traversal_url: str) -> None:
    with pytest.raises(SSRFBlockedError):
        await inspect_github_repo_impl(
            traversal_url,
            resolver=lambda _h, _p: ["140.82.121.6"],
        )


# ---------------------------------------------------------------------------
# 6. Model Router: AsyncOpenAI reuse, empty choices guard & non-greedy JSON
# ---------------------------------------------------------------------------


def test_extract_json_block_uses_non_greedy_raw_decode() -> None:
    messy = 'Here is result {"final_score": 85, "ok": true} and trailing note {not json}.'
    parsed = _extract_json_block(messy)
    assert parsed == {"final_score": 85, "ok": True}

    two_objs = 'First: {"a": 1} Second: {"b": 2}'
    assert _extract_json_block(two_objs) == {"a": 1}


@pytest.mark.asyncio
async def test_router_reuses_client_guards_empty_choices_and_closes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created_clients: list[MagicMock] = []

    class FakeAsyncOpenAI:
        def __init__(self, **kwargs: Any) -> None:
            self.kwargs = kwargs
            self.closed = False
            self.chat = SimpleNamespace(
                completions=SimpleNamespace(create=AsyncMock())
            )
            created_clients.append(self)

        async def close(self) -> None:
            self.closed = True

    monkeypatch.setattr("app.router.model_router.AsyncOpenAI", FakeAsyncOpenAI)

    router = TieredModelRouter(
        mock_mode=False,
        circuit_breaker=SlidingWindowCircuitBreaker(min_samples=2, failure_threshold=0.4),
    )
    router.settings = Settings(
        llm_mock_mode=False,
        tier1_base_url="https://tier1.example/v1",
        tier1_api_key="real-tier1-key",
        tier1_model="tier1-model",
        fallback_base_url="https://fallback.example/v1",
        fallback_api_key="real-fallback-key",
        fallback_model="fallback-model",
    )

    # First call: client created and reused across two invocations
    c1 = router._get_client("https://tier1.example/v1", "real-tier1-key")
    c2 = router._get_client("https://tier1.example/v1", "real-tier1-key")
    assert c1 is c2
    assert len(created_clients) == 1

    # Empty choices on primary raises EmptyLLMResponseError
    c1.chat.completions.create.return_value = SimpleNamespace(choices=[], usage=None)
    with pytest.raises(EmptyLLMResponseError):
        await router._invoke_openai_compatible(
            base_url="https://tier1.example/v1",
            api_key="real-tier1-key",
            model="tier1-model",
            system_prompt="sys",
            user_prompt="usr",
        )

    # Through call_json, empty choices on primary triggers failover to fallback
    fb_client = router._get_client("https://fallback.example/v1", "real-fallback-key")
    fb_client.chat.completions.create.return_value = SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content='{"status": "recovered"}'))],
        usage=SimpleNamespace(prompt_tokens=40, completion_tokens=15),
    )
    res = await router.call_json(
        tier="light",
        system_prompt="sys",
        user_prompt="usr",
        mock_payload={"status": "mock"},
    )
    assert res.used_fallback is True
    assert res.parsed_json == {"status": "recovered"}

    # Closing router closes all cached AsyncOpenAI clients
    await router.aclose()
    assert all(c.closed for c in created_clients)
    assert router._clients == {}


# ---------------------------------------------------------------------------
# 7. Audit Fix #1: Embeddings fail-fast on writes & BM25-only degrade on reads
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_embedding_client_raises_in_live_mode_on_api_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx as _httpx

    from app.rag.embeddings import EmbeddingClient, EmbeddingServiceError

    async def fake_post(self, *args: Any, **kwargs: Any) -> Any:
        raise _httpx.ConnectError("upstream down")

    async def fast_sleep(_sec: float) -> None:
        return None

    monkeypatch.setattr(_httpx.AsyncClient, "post", fake_post)
    monkeypatch.setattr("app.rag.embeddings.asyncio.sleep", fast_sleep)

    client = EmbeddingClient(
        base_url="https://embed.example/v1",
        api_key="real-embed-key",
        model="BAAI/bge-m3",
        dim=1024,
        mock_mode=False,
    )
    with pytest.raises(EmbeddingServiceError, match="unavailable"):
        await client.embed_texts(["Distributed systems engineer"])


@pytest.mark.asyncio
async def test_benchmarks_and_feedback_api_return_503_on_embedding_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uuid import uuid4

    from app.rag.embeddings import EmbeddingServiceError

    monkeypatch.setattr(
        "app.api.benchmarks.import_benchmark_chunks",
        AsyncMock(side_effect=EmbeddingServiceError("embed outage")),
    )
    monkeypatch.setattr(
        "app.api.tasks.store_calibration_feedback",
        AsyncMock(side_effect=EmbeddingServiceError("embed outage")),
    )

    fake_db = AsyncMock()
    task_id = uuid4()
    batch_id = uuid4()
    owner_id = uuid4()
    fake_user = SimpleNamespace(id=owner_id, role="user", preferences_json=None)
    fake_task = SimpleNamespace(id=task_id, batch_id=batch_id, final_score=Decimal("70.00"))
    fake_batch = SimpleNamespace(
        id=batch_id, owner_id=owner_id, job_title="Backend Engineer", jd_text="FastAPI", rubric_json=None
    )
    pair_res = MagicMock()
    pair_res.one_or_none.return_value = (fake_task, fake_batch)
    fake_db.execute = AsyncMock(return_value=pair_res)

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r1 = await client.post(
            "/api/v1/benchmarks/import",
            json={
                "items": [
                    {
                        "role_category": "backend",
                        "section_type": "project",
                        "tier_label": "S",
                        "content": "Engineered high-throughput distributed queue with Redis Streams.",
                    }
                ]
            },
        )
        assert r1.status_code == 503

        r2 = await client.post(
            f"/api/v1/tasks/{task_id}/feedback",
            json={"adjusted_score": 45.0, "reason": "Insufficient concurrency depth"},
        )
        assert r2.status_code == 503


@pytest.mark.asyncio
async def test_hybrid_search_degrades_to_bm25_only_and_memory_returns_empty_on_embed_error() -> None:
    from uuid import uuid4

    from app.agent.memory import retrieve_calibration_hints
    from app.rag.embeddings import EmbeddingServiceError
    from app.rag.reranker import RerankClient
    from app.rag.retriever import BM25_ONLY_SQL, hybrid_search_benchmarks

    failing_embedder = MagicMock()
    failing_embedder.embed_text = AsyncMock(side_effect=EmbeddingServiceError("embed down"))

    fake_row = SimpleNamespace(
        id=uuid4(),
        content="Built Redis Streams consumer group with FastAPI and pgvector.",
        tier_label="S",
        section_type="project",
        bm25_rank=1,
        vec_rank=None,
        rrf_score=1.0 / 61.0,
    )
    fake_res = MagicMock()
    fake_res.fetchall.return_value = [fake_row]
    fake_session = AsyncMock()
    fake_session.execute = AsyncMock(return_value=fake_res)

    hits = await hybrid_search_benchmarks(
        fake_session,
        query_text="Redis Streams FastAPI pgvector",
        role_category="backend",
        embedding_client=failing_embedder,
        rerank_client=RerankClient(mock_mode=True),
    )
    assert len(hits) == 1
    assert hits[0]["bm25_only"] is True
    assert hits[0]["vec_rank"] is None
    executed_sql = fake_session.execute.call_args[0][0]
    assert executed_sql is BM25_ONLY_SQL

    hints = await retrieve_calibration_hints(
        fake_session,
        query_text="Redis Streams",
        role_category="backend",
        embedding_client=failing_embedder,
    )
    assert hints == []


# ---------------------------------------------------------------------------
# 8. Audit Fix #2 & #3: Orphan PENDING sweeper, Redis lease lock & SUM(cost)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_batch_tolerates_partial_enqueue_failure_leaving_pending(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_settings = Settings(upload_dir=str(tmp_path / "uploads"))
    monkeypatch.setattr("app.api.batches.get_settings", lambda: test_settings)
    monkeypatch.setattr("app.api.batches.get_redis", lambda: AsyncMock())
    monkeypatch.setattr("app.api.batches.ensure_consumer_group", AsyncMock())
    monkeypatch.setattr("app.api.batches.get_parse_cache", AsyncMock(return_value=None))

    enqueue_mock = AsyncMock(side_effect=["1-0", RuntimeError("Redis transient failure")])
    monkeypatch.setattr("app.api.batches.enqueue_task", enqueue_mock)

    fake_session = AsyncMock()
    cnt_res = MagicMock()
    cnt_res.scalar_one.return_value = 0
    fake_session.execute = AsyncMock(return_value=cnt_res)
    fake_session.add = MagicMock()

    app = create_app()
    fake_user = SimpleNamespace(
        id=uuid4(),
        role="user",
        preferences_json=None,
    )

    async def override_db():
        yield fake_session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    pdf = make_minimal_pdf_bytes("Partial enqueue test")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/api/v1/batches",
            data={"job_title": "Backend Engineer", "jd_text": "FastAPI Redis"},
            files=[
                ("files", ("a.pdf", pdf, "application/pdf")),
                ("files", ("b.pdf", pdf, "application/pdf")),
            ],
        )
    assert resp.status_code == 202
    assert len(resp.json()["task_ids"]) == 2
    fake_session.commit.assert_awaited_once()
    assert enqueue_mock.await_count == 2


@pytest.mark.asyncio
async def test_worker_orphan_sweeper_skips_deduped_and_requeues_orphan(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uuid import uuid4

    from app.worker import ResumeWorker

    test_settings = Settings(upload_dir=str(tmp_path / "uploads"))
    monkeypatch.setattr("app.worker.get_settings", lambda: test_settings)

    t_already_queued = SimpleNamespace(
        id=uuid4(), batch_id=uuid4(), filename="queued.pdf", status="PENDING"
    )
    t_orphan = SimpleNamespace(
        id=uuid4(), batch_id=uuid4(), filename="orphan.pdf", status="PENDING"
    )

    fake_result = MagicMock()
    fake_result.scalars.return_value.all.return_value = [t_already_queued, t_orphan]
    fake_session = AsyncMock()
    fake_session.execute = AsyncMock(return_value=fake_result)

    class FakeSessionCtx:
        async def __aenter__(self):
            return fake_session

        async def __aexit__(self, *args: object):
            return False

    fake_redis = AsyncMock()
    fake_redis.xgroup_create = AsyncMock()
    fake_redis.exists = AsyncMock(
        side_effect=lambda key: 1 if str(t_already_queued.id) in key else 0
    )
    fake_redis.xadd = AsyncMock(return_value="1-0")
    fake_redis.set = AsyncMock(return_value=True)

    worker = ResumeWorker(redis=fake_redis, session_factory=lambda: FakeSessionCtx())
    requeued = await worker.sweep_orphan_pending_once(min_age_seconds=30.0)
    assert requeued == 1
    assert fake_redis.xadd.await_count == 1
    added_fields = fake_redis.xadd.call_args[0][1]
    assert added_fields["task_id"] == str(t_orphan.id)


@pytest.mark.asyncio
async def test_worker_lease_lock_prevents_concurrent_reentry_and_releases_on_cancel() -> None:
    import asyncio
    from uuid import uuid4

    from app.worker import RELEASE_LOCK_LUA, ResumeWorker

    tid = uuid4()
    bid = uuid4()

    # Case 1: Redis lock held by another worker -> skips without calling DB or processor
    fake_redis = AsyncMock()
    fake_redis.set = AsyncMock(return_value=False)
    fake_processor = AsyncMock()
    session_factory = MagicMock()

    worker = ResumeWorker(
        redis=fake_redis,
        session_factory=session_factory,
        processor=fake_processor,
    )
    await worker.process_message("1-0", {"task_id": str(tid), "batch_id": str(bid)})
    session_factory.assert_not_called()
    fake_processor.process.assert_not_awaited()

    # Case 2: CancelledError mid-flight MUST release Redis lease via atomic Lua script
    fake_redis2 = AsyncMock()
    fake_redis2.set = AsyncMock(return_value=True)
    fake_redis2.eval = AsyncMock(return_value=1)

    fake_task = SimpleNamespace(
        id=tid, batch_id=bid, filename="cancel.pdf", status="PENDING", checkpoint_state=None
    )
    fake_batch = SimpleNamespace(id=bid, status="RUNNING")
    batch_res = MagicMock()
    batch_res.scalar_one_or_none.return_value = fake_batch
    task_res = MagicMock()
    task_res.scalar_one_or_none.return_value = fake_task
    fake_session = AsyncMock()
    fake_session.execute = AsyncMock(side_effect=[batch_res, task_res])
    fake_session.expunge = MagicMock()

    class FakeSessionCtx:
        async def __aenter__(self):
            return fake_session

        async def __aexit__(self, *args: object):
            return False

    cancelling_processor = MagicMock()
    cancelling_processor.process = AsyncMock(side_effect=asyncio.CancelledError("SIGKILL"))
    worker2 = ResumeWorker(
        redis=fake_redis2,
        session_factory=lambda: FakeSessionCtx(),
        processor=cancelling_processor,
    )
    with pytest.raises(asyncio.CancelledError):
        await worker2.process_message("2-0", {"task_id": str(tid), "batch_id": str(bid)})

    assert any(
        call.args and call.args[0] == RELEASE_LOCK_LUA
        for call in fake_redis2.eval.await_args_list
    )
    assert str(tid) not in worker2._in_flight_task_ids
    assert "2-0" not in worker2._in_flight_message_ids


@pytest.mark.asyncio
async def test_worker_recompute_batch_stats_sums_task_estimated_cost() -> None:
    from uuid import uuid4

    from app.worker import ResumeWorker

    bid = uuid4()
    batch = SimpleNamespace(
        id=bid,
        total_files=2,
        completed_files=0,
        failed_files=0,
        total_tokens=0,
        estimated_cost=Decimal("99.999999"),  # stale value must be replaced by SUM, not added
        status="RUNNING",
    )
    batch_res = MagicMock()
    batch_res.scalar_one_or_none.return_value = batch
    succ_res = MagicMock()
    succ_res.scalar_one.return_value = 2
    fail_res = MagicMock()
    fail_res.scalar_one.return_value = 0
    tok_res = MagicMock()
    tok_res.scalar_one.return_value = 1500
    cost_res = MagicMock()
    cost_res.scalar_one.return_value = Decimal("0.001250")

    fake_session = AsyncMock()
    fake_session.execute = AsyncMock(
        side_effect=[batch_res, succ_res, fail_res, tok_res, cost_res]
    )
    worker = ResumeWorker(redis=AsyncMock(), session_factory=MagicMock())
    completed, failed, total, status_str = await worker._recompute_batch_stats(fake_session, bid)
    assert (completed, failed, total, status_str) == (2, 0, 2, "COMPLETED")
    assert batch.estimated_cost == Decimal("0.001250")


# ---------------------------------------------------------------------------
# 9. Audit Fix #4 & #15: Per-(tier, base_url) breaker, half-open probe, degraded flag
# ---------------------------------------------------------------------------


def test_circuit_breaker_half_open_single_probe_and_reopen() -> None:
    cb = SlidingWindowCircuitBreaker(
        window_size=4,
        failure_threshold=0.5,
        min_samples=2,
        cooldown_seconds=60.0,
    )
    cb.record_failure()
    cb.record_failure()
    assert cb.is_open is True
    assert cb.state == "OPEN"
    assert cb.try_acquire_half_open_probe() is False

    # Simulate cooldown expiry -> HALF_OPEN allows strictly 1 concurrent probe
    cb._opened_until = 0.0
    assert cb.state == "HALF_OPEN"
    assert cb.try_acquire_half_open_probe() is True
    assert cb.try_acquire_half_open_probe() is False  # thundering herd blocked!

    # Failed probe immediately re-opens circuit
    cb.record_failure()
    assert cb.is_open is True
    assert cb.state == "OPEN"

    # Next cooldown expiry -> successful probe closes circuit
    cb._opened_until = 0.0
    assert cb.try_acquire_half_open_probe() is True
    cb.record_success()
    assert cb.state == "CLOSED"
    assert cb.is_open is False


@pytest.mark.asyncio
async def test_router_isolates_breakers_and_propagates_degraded_and_unverified_quotes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx as _httpx

    router = TieredModelRouter(mock_mode=False)
    router.settings = Settings(
        llm_mock_mode=False,
        tier1_base_url="https://tier1.example/v1",
        tier1_api_key="real-t1",
        tier1_model="t1-model",
        tier2_base_url="https://tier2.example/v1",
        tier2_api_key="real-t2",
        tier2_model="t2-model",
        fallback_base_url="https://fallback.example/v1",
        fallback_api_key="real-fb",
        fallback_model="fb-model",
    )
    b_light = router.get_circuit_breaker("light", "https://tier1.example/v1")
    b_frontier = router.get_circuit_breaker("frontier", "https://tier2.example/v1")
    assert b_light is not b_frontier

    # Trip light breaker -> frontier breaker stays CLOSED
    for _ in range(5):
        b_light.record_failure()
    assert b_light.is_open is True
    assert b_frontier.is_open is False

    # When primary AND fallback both fail -> degraded=True & quotes marked verified_in_resume=False
    async def always_fail(**_kwargs: Any) -> tuple[str, int, int]:
        raise _httpx.ConnectTimeout("all providers down")

    monkeypatch.setattr(router, "_invoke_openai_compatible", always_fail)
    res = await router.call_json(
        tier="frontier",
        system_prompt="sys",
        user_prompt="usr",
        mock_payload={"ok": True},
    )
    assert res.degraded is True
    assert res.model_used == "fallback-local-deterministic"

    graph = build_screening_graph(router, github_live_enabled=False)
    resume = (
        "EXPERIENCE\n"
        "Built FastAPI + Redis Streams + PostgreSQL pgvector pipeline serving 2,000 TPS at 30ms P99.\n"
    )
    state = await graph.ainvoke(
        {
            "task_id": "reg-degraded-1",
            "job_title": "Backend Engineer",
            "jd_text": "FastAPI Redis pgvector",
            "raw_text": resume,
            "parsed_resume": {"experience": resume, "projects": "", "skills": ["FastAPI"], "github_urls": []},
            "rag_benchmarks": [],
            "memory_hints": [],
            "loop_count": 0,
            "token_usage": 0,
            "estimated_cost": "0",
        }
    )
    final_out = state["final_output"]
    assert final_out["degraded"] is True
    assert len(final_out["evidence_quotes"]) >= 1
    assert all(q["verified_in_resume"] is False for q in final_out["evidence_quotes"])


# ---------------------------------------------------------------------------
# 10. Audit Fix #6: SSRF IP-Pinned Transport (anti-DNS-rebinding TOCTOU)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_ssrf_pinned_transport_connects_to_validated_ip_preserving_sni(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from httpcore._backends.anyio import AnyIOBackend

    from app.mcp_tools.ssrf import ValidatedTarget, build_pinned_transport

    dialed_hosts: list[tuple[str, int]] = []

    async def spy_connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Any = None,
    ) -> Any:
        dialed_hosts.append((host, port))
        return MagicMock()

    monkeypatch.setattr(AnyIOBackend, "connect_tcp", spy_connect_tcp)

    target = ValidatedTarget(
        url="https://api.github.com/users/octocat",
        host="api.github.com",
        resolved_ips=("140.82.121.6",),
    )
    transport = build_pinned_transport(target)
    backend = transport._pool._network_backend

    await backend.connect_tcp("api.github.com", 443)
    assert dialed_hosts == [("140.82.121.6", 443)]


# ---------------------------------------------------------------------------
# 11. Audit Fix #7: Single-Flight Planner Lock & retry_failed FOR UPDATE
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_langgraph_processor_single_flight_planner_calls_once_under_concurrency(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio
    from uuid import uuid4

    from app.services.langgraph_processor import LangGraphResumeProcessor

    stored_rubric: dict[str, Any] = {}
    planner_calls = 0

    async def spy_plan_batch_rubric(
        router,
        *,
        job_title: str,
        jd_text: str,
        role_category: str | None = None,
        job_family: str | None = None,
    ):
        nonlocal planner_calls
        planner_calls += 1
        await asyncio.sleep(0.03)
        return (
            {"role_category": role_category or "backend", "weights": {"experience": 30}},
            role_category or "backend",
            120,
            Decimal("0.000100"),
            False,
            False,
        )

    monkeypatch.setattr("app.services.langgraph_processor.plan_batch_rubric", spy_plan_batch_rubric)

    class FakeSession:
        async def execute(self, stmt: Any, *args: Any, **kwargs: Any) -> Any:
            sql = str(stmt)
            if sql.startswith("UPDATE"):
                if not stored_rubric:
                    params = stmt.compile().params
                    for v in params.values():
                        if isinstance(v, dict):
                            stored_rubric.update(v)
                            break
                return MagicMock()
            res = MagicMock()
            res.scalar_one_or_none.return_value = dict(stored_rubric) if stored_rubric else None
            return res

        async def commit(self) -> None:
            return None

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args: object):
            return False

    fake_redis = AsyncMock()
    fake_redis.set = AsyncMock(return_value=True)
    fake_redis.eval = AsyncMock(return_value=1)

    processor = LangGraphResumeProcessor(
        session_factory=lambda: FakeSession(),
        router=TieredModelRouter(mock_mode=True),
    )
    bid = uuid4()
    batches = [
        SimpleNamespace(id=bid, job_title="Backend Engineer", jd_text="FastAPI", rubric_json=None)
        for _ in range(5)
    ]
    results = await asyncio.gather(
        *(
            processor._ensure_batch_rubric(batch=b, role_category="backend", redis=fake_redis)
            for b in batches
        )
    )
    assert planner_calls == 1
    assert all(r[0]["role_category"] == "backend" for r in results)


@pytest.mark.asyncio
async def test_retry_failed_tasks_locks_with_for_update_and_recomputes_counts(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uuid import uuid4

    test_settings = Settings(upload_dir=str(tmp_path / "uploads"))
    monkeypatch.setattr("app.api.batches.get_settings", lambda: test_settings)
    monkeypatch.setattr("app.api.batches.get_redis", lambda: AsyncMock())
    monkeypatch.setattr("app.api.batches.ensure_consumer_group", AsyncMock())
    monkeypatch.setattr("app.api.batches.enqueue_task", AsyncMock(return_value="1-0"))

    bid = uuid4()
    tid = uuid4()
    owner_id = uuid4()
    fake_user = SimpleNamespace(id=owner_id, role="user", preferences_json=None)
    batch = SimpleNamespace(
        id=bid, owner_id=owner_id, status="PARTIAL_FAILED", completed_files=1, failed_files=1
    )
    failed_task = SimpleNamespace(
        id=tid, batch_id=bid, filename="retry.pdf", status="FAILED", retry_count=3, error_message="err"
    )
    seen_sql: list[str] = []

    res_batch = MagicMock()
    res_batch.scalar_one_or_none.return_value = batch
    res_tasks = MagicMock()
    res_tasks.scalars.return_value.all.return_value = [failed_task]
    res_completed = MagicMock()
    res_completed.scalar_one.return_value = 1
    res_failed = MagicMock()
    res_failed.scalar_one.return_value = 0

    responses = iter([res_batch, res_tasks, res_completed, res_failed])

    async def fake_execute(stmt: Any, *args: Any, **kwargs: Any) -> Any:
        seen_sql.append(str(stmt))
        return next(responses)

    fake_session = AsyncMock()
    fake_session.execute = AsyncMock(side_effect=fake_execute)

    app = create_app()

    async def override_db():
        yield fake_session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(f"/api/v1/batches/{bid}/retry-failed")
    assert resp.status_code == 200
    assert resp.json()["requeued_count"] == 1
    assert failed_task.status == "PENDING"
    assert failed_task.retry_count == 0
    assert batch.completed_files == 1
    assert batch.failed_files == 0
    assert batch.status == "RUNNING"
    assert any("FOR UPDATE" in s.upper() for s in seen_sql)


# ---------------------------------------------------------------------------
# 12. Audit Fix #8 & #9: Reranker bounds/empty fallback & Chinese header regex
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_reranker_guards_negative_oob_indices_and_empty_results(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx as _httpx

    from app.rag.reranker import RerankClient

    candidates = [
        {"id": "1", "content": "FastAPI Redis Streams XAUTOCLAIM", "rrf_score": 0.03},
        {"id": "2", "content": "Basic HTML CSS page", "rrf_score": 0.01},
    ]

    for bad_results in (
        [{"index": -1, "relevance_score": 0.99}, {"index": 99, "relevance_score": 0.95}],
        [],
        "not-a-list",
    ):
        async def fake_post(self, *args: Any, _br=bad_results, **kwargs: Any) -> Any:
            return _httpx.Response(
                200,
                json={"results": _br},
                request=_httpx.Request("POST", "https://rerank.example/v1/rerank"),
            )

        monkeypatch.setattr(_httpx.AsyncClient, "post", fake_post)
        reranker = RerankClient(
            base_url="https://rerank.example/v1/rerank",
            api_key="real-rerank-key",
            enabled=True,
            mock_mode=False,
        )
        out = await reranker.rerank("FastAPI Redis Streams", candidates, top_n=2)
        assert len(out) == 2
        assert out[0]["id"] == "1"


def test_parser_matches_chinese_headers_with_suffix_and_ignores_prose() -> None:
    resume = (
        "张三 | 后端工程师\n"
        "教育背景介绍\n"
        "北京大学 计算机科学与技术 本科\n"
        "实习经历(2024-2025)\n"
        "腾讯 后端研发实习生，负责高并发微服务。\n"
        "项目经历非常丰富，曾在某大厂主导分布式系统重构。\n"
        "项目经历2025\n"
        "HirePilot 智能简历筛选系统，采用 FastAPI 和 Redis Streams。\n"
    )
    parsed = parse_resume_sections(resume)
    assert "北京大学" in parsed["education"]
    assert "腾讯" in parsed["experience"]
    # Prose sentence starting with "项目经历" must NOT trigger a premature projects section
    assert "项目经历非常丰富" in parsed["experience"]
    assert "HirePilot" in parsed["projects"]


# ---------------------------------------------------------------------------
# 13. Audit Fix #10, #11, #13: Calibration original score, benchmark dedup, schema
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_calibration_feedback_preserves_ai_original_score_and_sql_filters_min_sim() -> None:
    from uuid import uuid4

    from app.agent.memory import MEMORY_SEARCH_SQL, store_calibration_feedback
    from app.rag.embeddings import EmbeddingClient

    assert "min_similarity" in str(MEMORY_SEARCH_SQL)

    task = SimpleNamespace(
        id=uuid4(),
        raw_text="Built FastAPI Redis backend.",
        final_score=Decimal("82.50"),
        ai_original_score=None,
    )
    fake_session = AsyncMock()
    fake_session.add = MagicMock()
    embedder = EmbeddingClient(mock_mode=True)

    m1 = await store_calibration_feedback(
        fake_session,
        task=task,
        role_category="backend",
        adjusted_score=Decimal("55.00"),
        reason="First adjustment",
        embedding_client=embedder,
    )
    assert task.ai_original_score == Decimal("82.50")
    assert m1.original_score == Decimal("82.50")
    assert task.final_score == Decimal("55.00")

    m2 = await store_calibration_feedback(
        fake_session,
        task=task,
        role_category="backend",
        adjusted_score=Decimal("42.00"),
        reason="Second adjustment",
        embedding_client=embedder,
    )
    assert m2.original_score == Decimal("82.50")
    assert task.final_score == Decimal("42.00")


@pytest.mark.asyncio
async def test_benchmarks_max_200_and_idempotent_dedup_before_embedding() -> None:
    from uuid import uuid4

    from app.rag.retriever import compute_content_sha256, import_benchmark_chunks

    app = create_app()
    fake_user = SimpleNamespace(id=uuid4(), role="user", preferences_json=None)

    async def fake_db():
        yield AsyncMock()

    app.dependency_overrides[get_db] = fake_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        too_many = [
            {
                "role_category": "backend",
                "section_type": "project",
                "tier_label": "S",
                "content": f"Benchmark item number {i} with enough content length.",
            }
            for i in range(201)
        ]
        r_many = await client.post("/api/v1/benchmarks/import", json={"items": too_many})
        assert r_many.status_code == 422

        too_long = {
            "items": [
                {
                    "role_category": "backend",
                    "section_type": "project",
                    "tier_label": "S",
                    "content": "A" * 20001,
                }
            ]
        }
        r_long = await client.post("/api/v1/benchmarks/import", json=too_long)
        assert r_long.status_code == 422

    # Deduplication before calling embed_texts (within payload + already in DB)
    existing_content = "Existing benchmark chunk already persisted in PostgreSQL."
    new_content = "Brand new benchmark chunk to embed strictly once."
    existing_res = MagicMock()
    existing_res.fetchall.return_value = [
        ("backend", "project", compute_content_sha256(existing_content))
    ]
    new_id = uuid4()
    insert_res = MagicMock()
    insert_res.scalars.return_value.all.return_value = [new_id]

    fake_session = AsyncMock()
    fake_session.execute = AsyncMock(side_effect=[existing_res, insert_res])
    embedder = MagicMock()
    embedder.embed_texts = AsyncMock(return_value=[[0.01] * 1024])

    ids = await import_benchmark_chunks(
        fake_session,
        [
            {"role_category": "backend", "section_type": "project", "tier_label": "S", "content": existing_content},
            {"role_category": "backend", "section_type": "project", "tier_label": "S", "content": new_content},
            {"role_category": "backend", "section_type": "project", "tier_label": "S", "content": new_content},
        ],
        embedding_client=embedder,
    )
    assert ids == [new_id]
    # embed_texts must ONLY receive the single genuinely new item!
    embedder.embed_texts.assert_awaited_once_with([new_content])


def test_models_define_hardening_columns_constraints_and_btree_indexes() -> None:
    from app.db.models import BenchmarkChunk, CalibrationMemory, ResumeTask

    assert "estimated_cost" in ResumeTask.__table__.columns
    assert "ai_original_score" in ResumeTask.__table__.columns
    assert "content_sha256" in BenchmarkChunk.__table__.columns

    bench_constraints = {c.name for c in BenchmarkChunk.__table__.constraints}
    assert "uq_benchmark_chunks_dedup" in bench_constraints

    bench_indexes = {idx.name for idx in BenchmarkChunk.__table__.indexes}
    assert "idx_benchmark_role_category" in bench_indexes

    mem_indexes = {idx.name for idx in CalibrationMemory.__table__.indexes}
    assert "idx_memory_role_category" in mem_indexes
    assert "idx_memory_resume_task_id" in mem_indexes


# ---------------------------------------------------------------------------
# 14. Audit Fix #14: X-Request-ID regex, upload TTL cleanup & worker heartbeat
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_request_id_middleware_rejects_malicious_headers(client: AsyncClient) -> None:
    with (
        patch(
            "app.main.check_postgres_health",
            new=AsyncMock(return_value={"status": "ok", "extensions": ["pg_trgm", "vector"]}),
        ),
        patch(
            "app.main.check_redis_health",
            new=AsyncMock(return_value={"status": "ok"}),
        ),
    ):
        bad_header = "bad id with spaces & <script>"
        resp = await client.get("/health", headers={"X-Request-ID": bad_header})
        returned = resp.headers.get("X-Request-ID", "")
        assert returned != bad_header
        assert len(returned) == 32
        assert returned.isalnum()


def test_cleanup_expired_uploads_preserves_active_and_recent_deletes_old(tmp_path: Path) -> None:
    import os
    import time

    from app.services.storage import cleanup_expired_uploads

    upload_dir = tmp_path / "uploads"
    old_done_dir = upload_dir / "batch-done-old"
    old_active_dir = upload_dir / "batch-active-old"
    recent_done_dir = upload_dir / "batch-done-recent"
    for d in (old_done_dir, old_active_dir, recent_done_dir):
        d.mkdir(parents=True)

    f_old_done = old_done_dir / "a.pdf"
    f_old_active = old_active_dir / "b.pdf"
    f_recent = recent_done_dir / "c.pdf"
    for f in (f_old_done, f_old_active, f_recent):
        f.write_bytes(b"%PDF-1.4\ncontent")

    old_ts = time.time() - (80 * 3600)
    os.utime(f_old_done, (old_ts, old_ts))
    os.utime(f_old_active, (old_ts, old_ts))

    removed = cleanup_expired_uploads(
        upload_dir,
        ttl_hours=72.0,
        active_batch_ids={"batch-active-old"},
    )
    assert removed == 1
    assert not f_old_done.exists()
    assert not old_done_dir.exists()  # empty batch dir pruned
    assert f_old_active.exists()  # protected active/failed batch untouched
    assert f_recent.exists()  # within TTL untouched


@pytest.mark.asyncio
async def test_worker_heartbeat_writes_file_and_redis_key(tmp_path: Path) -> None:
    from app.queue.streams import WORKER_HEARTBEAT_REDIS_KEY
    from app.worker import ResumeWorker

    hb_file = tmp_path / "hb.txt"
    fake_redis = AsyncMock()
    worker = ResumeWorker(
        redis=fake_redis,
        session_factory=MagicMock(),
        heartbeat_file=hb_file,
    )
    ts = await worker.write_heartbeat()
    assert hb_file.exists()
    assert abs(float(hb_file.read_text(encoding="utf-8").strip()) - ts) < 1.0
    fake_redis.set.assert_awaited_once()
    assert fake_redis.set.call_args[0][0] == WORKER_HEARTBEAT_REDIS_KEY


"""Regression unit tests covering P0, P1, and P2 code review fixes."""

from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import ASGITransport, AsyncClient

from app.agent.graph import build_screening_graph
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

    async def fake_db():
        yield AsyncMock()

    app.dependency_overrides[get_db] = fake_db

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
    fake_session.add = MagicMock()
    fake_session.commit = AsyncMock(side_effect=RuntimeError("DB commit exploded"))

    app = create_app()

    async def override_db():
        yield fake_session

    app.dependency_overrides[get_db] = override_db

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

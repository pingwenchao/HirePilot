"""Unit & security tests for semantic talent search, cross-role history, and talent-pool re-matching."""

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

import app.api.batches as batches_api
import app.api.candidates as candidates_api
from app.auth.deps import get_active_scope
from app.db.session import get_db
from app.main import create_app
from app.rag.embeddings import EmbeddingServiceError


def test_extract_matched_snippet_english_and_chinese() -> None:
    raw_en = (
        "Summary\nBackend developer.\n"
        "Architected LangGraph 4-node agent workflow cutting latency by 45%.\n"
        "Education\nBSc Computer Science"
    )
    snip_en = candidates_api.extract_matched_snippet(raw_en, None, "LangGraph latency")
    assert "LangGraph" in snip_en
    assert "45%" in snip_en

    raw_zh = "教育背景\n本科计算机\n基于 pgvector 与 BM25 实现混合检索，召回率提升至 91%。"
    snip_zh = candidates_api.extract_matched_snippet(raw_zh, None, "混合检索 pgvector")
    assert "混合检索" in snip_zh


@pytest.mark.asyncio
async def test_semantic_search_hybrid_and_lexical_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(UTC)
    uid = uuid4()
    tid = uuid4()
    bid = uuid4()
    sha = "a" * 64

    fake_row = {
        "id": tid,
        "batch_id": bid,
        "job_title": "AI Backend Engineer",
        "filename": "chen_lin.pdf",
        "file_sha256": sha,
        "status": "SUCCEEDED",
        "final_score": Decimal("91.50"),
        "pipeline_stage": "SHORTLISTED",
        "parsed_sections": {"skills": ["Python", "LangGraph", "pgvector"]},
        "inflation_flags": [],
        "evidence_quotes": [{"quote": "Built Hybrid RAG cutting hallucination rate to 0%"}],
        "raw_text": "Built Hybrid RAG with pgvector cutting hallucination rate to 0%.",
        "created_at": now,
        "rrf_score": 0.032,
    }

    res_search = MagicMock()
    res_search.mappings.return_value.all.return_value = [fake_row]
    res_counts = MagicMock()
    res_counts.all.return_value = [(sha, 2)]

    fake_db = MagicMock()
    fake_db.execute = AsyncMock(side_effect=[res_search, res_counts, res_search, res_counts])

    class _OkEmbedder:
        async def embed_text(self, text: str) -> list[float]:
            return [0.1] * 1024

    class _FailEmbedder:
        async def embed_text(self, text: str) -> list[float]:
            raise EmbeddingServiceError("Upstream embedding down")

    app = create_app()
    app.dependency_overrides[get_active_scope] = lambda: SimpleNamespace(
        user=SimpleNamespace(id=uid, role="user"),
        workspace=None,
        workspace_id=None,
        role="owner",
    )

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        monkeypatch.setattr(candidates_api, "EmbeddingClient", _OkEmbedder)
        r_hybrid = await client.post(
            "/api/v1/candidates/semantic-search",
            json={"query": "Hybrid RAG pgvector", "exclude_rejected": True, "limit": 10},
        )
        assert r_hybrid.status_code == 200
        body = r_hybrid.json()
        assert body["mode"] == "hybrid"
        assert body["count"] == 1
        assert body["items"][0]["cross_role_count"] == 2
        assert body["items"][0]["match_score"] > 0

        # Graceful degradation to lexical when embedding fails
        monkeypatch.setattr(candidates_api, "EmbeddingClient", _FailEmbedder)
        r_lex = await client.post(
            "/api/v1/candidates/semantic-search",
            json={"query": "Hybrid RAG pgvector"},
        )
        assert r_lex.status_code == 200
        assert r_lex.json()["mode"] == "lexical"


@pytest.mark.asyncio
async def test_candidate_history_validates_sha_and_returns_roles() -> None:
    uid = uuid4()
    sha = "b" * 64
    now = datetime.now(UTC)
    task = SimpleNamespace(
        id=uuid4(),
        batch_id=uuid4(),
        final_score=Decimal("84.00"),
        pipeline_stage="INTERVIEWING",
        status="SUCCEEDED",
        created_at=now,
    )
    res_hist = MagicMock()
    res_hist.all.return_value = [(task, "Distributed Backend Engineer")]
    fake_db = MagicMock()
    fake_db.execute = AsyncMock(return_value=res_hist)

    app = create_app()
    app.dependency_overrides[get_active_scope] = lambda: SimpleNamespace(
        user=SimpleNamespace(id=uid, role="user"),
        workspace=None,
        workspace_id=None,
        role="owner",
    )

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/api/v1/candidates/not-a-sha/history")).status_code == 400
        r_ok = await client.get(f"/api/v1/candidates/{sha}/history")
        assert r_ok.status_code == 200
        assert r_ok.json()["count"] == 1
        assert r_ok.json()["items"][0]["job_title"] == "Distributed Backend Engineer"


@pytest.mark.asyncio
async def test_from_talent_pool_rbac_idor_dedup_and_skip_parse(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    uid = uuid4()
    ws_id = uuid4()
    sha_dup = "c" * 64
    src_1 = SimpleNamespace(
        id=uuid4(),
        filename="alice_v1.pdf",
        file_sha256=sha_dup,
        raw_text="Alice resume text with FastAPI and pgvector.",
        parsed_sections={"skills": ["FastAPI", "pgvector"]},
        summary_embedding=[0.2] * 1024,
    )
    src_2_dup = SimpleNamespace(
        id=uuid4(),
        filename="alice_copy.pdf",
        file_sha256=sha_dup,
        raw_text="Alice resume text with FastAPI and pgvector.",
        parsed_sections={"skills": ["FastAPI", "pgvector"]},
        summary_embedding=[0.2] * 1024,
    )

    added_objs = []
    res_src_ok = MagicMock()
    res_src_ok.scalars.return_value.all.return_value = [src_1, src_2_dup]
    res_count = MagicMock()
    res_count.scalar_one.return_value = 0
    res_src_idor = MagicMock()
    res_src_idor.scalars.return_value.all.return_value = [src_1]  # missing 2nd id -> 404

    fake_db = MagicMock()
    fake_db.add = lambda obj: added_objs.append(obj)
    fake_db.commit = AsyncMock()
    fake_db.execute = AsyncMock(side_effect=[res_src_ok, res_count, res_src_idor])

    fake_redis = MagicMock()
    monkeypatch.setattr(batches_api, "get_redis", lambda: fake_redis)
    monkeypatch.setattr(batches_api, "ensure_consumer_group", AsyncMock())
    monkeypatch.setattr(batches_api, "consume_free_resume_quota", AsyncMock())
    enqueue_mock = AsyncMock()
    monkeypatch.setattr(batches_api, "enqueue_task", enqueue_mock)

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    owner_user = SimpleNamespace(
        id=uid,
        role="user",
        free_resumes_used=0,
        free_ai_calls_used=0,
        preferences_json={},
    )
    fake_ws = SimpleNamespace(id=ws_id, byok_preferences_json={})

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Viewer rejected with 403
        app.dependency_overrides[get_active_scope] = lambda: SimpleNamespace(
            user=owner_user, workspace=fake_ws, workspace_id=ws_id, role="viewer", can_write=False
        )
        r_viewer = await client.post(
            "/api/v1/batches/from-talent-pool",
            json={
                "job_title": "AI Lead",
                "jd_text": "Need LangGraph + pgvector",
                "source_task_ids": [str(src_1.id)],
            },
        )
        assert r_viewer.status_code == 403

        # Owner succeeds; duplicate file_sha256 collapsed to 1 task skipping PARSING
        app.dependency_overrides[get_active_scope] = lambda: SimpleNamespace(
            user=owner_user, workspace=fake_ws, workspace_id=ws_id, role="owner", can_write=True
        )
        r_ok = await client.post(
            "/api/v1/batches/from-talent-pool",
            json={
                "job_title": "AI Lead",
                "jd_text": "Need LangGraph + pgvector",
                "source_task_ids": [str(src_1.id), str(src_2_dup.id)],
            },
        )
        assert r_ok.status_code == 201
        data = r_ok.json()
        assert data["total_files"] == 1
        assert data["cached_files"] == 1
        enqueue_mock.assert_awaited_once()
        created_tasks = [o for o in added_objs if hasattr(o, "checkpoint_state")]
        assert len(created_tasks) == 1
        assert created_tasks[0].checkpoint_state["completed_stages"] == ["PARSING"]

        # Cross-tenant / missing ID blocked with 404
        r_idor = await client.post(
            "/api/v1/batches/from-talent-pool",
            json={
                "job_title": "AI Lead",
                "jd_text": "Need LangGraph + pgvector",
                "source_task_ids": [str(src_1.id), str(uuid4())],
            },
        )
        assert r_idor.status_code == 404

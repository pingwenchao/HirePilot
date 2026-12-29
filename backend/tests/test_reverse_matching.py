from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.batches import import_candidates_into_batch
from app.api.candidates import match_roles_for_candidate
from app.auth.deps import ActiveScope
from app.rag.embeddings import EmbeddingServiceError
from app.schemas import ImportCandidatesRequest, MatchRolesRequest
from app.services.bidirectional_match import (
    compute_role_match_score,
    cosine_similarity,
    extract_role_keywords,
    match_candidate_to_roles,
    safe_embed_jd,
    suggest_dormant_candidates,
)


def _make_scope(role: str = "owner", workspace_id=None, user_id=None) -> ActiveScope:
    uid = user_id or uuid4()
    user = SimpleNamespace(
        id=uid,
        role="user",
        name="Tester",
        email="tester@example.com",
        free_resumes_used=0,
        preferences_json={"byok_enabled": True},
    )
    ws = SimpleNamespace(id=workspace_id, byok_preferences_json=None) if workspace_id else None
    return ActiveScope(user=user, workspace=ws, role=role)


def test_extract_keywords_and_compute_hybrid_vs_lexical_score() -> None:
    kws = extract_role_keywords("Senior FastAPI & PostgreSQL pgvector Engineer 审批流 增长实验")
    assert any(k.lower() == "fastapi" for k in kws)
    assert any(k.lower() == "postgresql" for k in kws)
    assert "审批流" in kws

    assert cosine_similarity([1.0, 0.0], [1.0, 0.0]) == pytest.approx(1.0)
    assert cosine_similarity([1.0, 0.0], [0.0, 1.0]) == pytest.approx(0.0)
    assert cosine_similarity([1.0], [1.0, 2.0]) is None

    # Hybrid mode when both vectors exist
    h_score, matched, gaps, mode = compute_role_match_score(
        cand_text="Built FastAPI microservices with PostgreSQL and Redis.",
        cand_skills=["FastAPI", "PostgreSQL"],
        cand_vec=[1.0, 0.0, 0.0],
        role_title="Backend Engineer",
        role_jd="Require FastAPI PostgreSQL Kubernetes",
        role_vec=[0.9, 0.1, 0.0],
    )
    assert mode == "hybrid"
    assert h_score > 70.0
    assert any(m.lower() == "fastapi" for m in matched)
    assert any(g.lower() == "kubernetes" for g in gaps)

    # Lexical fallback when vectors missing
    l_score, matched_l, gaps_l, mode_l = compute_role_match_score(
        cand_text="Built FastAPI microservices with PostgreSQL.",
        cand_skills=["FastAPI"],
        cand_vec=None,
        role_title="Backend Engineer",
        role_jd="FastAPI PostgreSQL Kubernetes",
        role_vec=None,
    )
    assert mode_l == "lexical"
    assert 0.0 < l_score < 100.0
    assert any(m.lower() == "fastapi" for m in matched_l)
    assert any(g.lower() == "kubernetes" for g in gaps_l)


@pytest.mark.asyncio
async def test_safe_embed_jd_falls_back_to_none_on_error(monkeypatch: pytest.MonkeyPatch) -> None:
    class FailingEmbedder:
        async def embed_text(self, _text: str):
            raise EmbeddingServiceError("upstream 503")

    monkeypatch.setattr("app.services.bidirectional_match.EmbeddingClient", FailingEmbedder)
    assert await safe_embed_jd("Backend Engineer", "FastAPI PostgreSQL Redis") is None


@pytest.mark.asyncio
async def test_match_candidate_to_roles_ranks_and_flags_already_in_batch() -> None:
    ws_id = uuid4()
    scope = _make_scope(workspace_id=ws_id)
    current_batch_id = uuid4()
    matched_batch_id = uuid4()
    other_batch_id = uuid4()
    tpl_id = uuid4()

    task = SimpleNamespace(
        id=uuid4(),
        batch_id=current_batch_id,
        filename="alice_pm.pdf",
        file_sha256="a" * 64,
        raw_text="主导 B2B SaaS 审批流重构，推进续费率提升 14%。",
        parsed_sections={"skills": ["SaaS", "审批流", "RBAC"]},
        summary_embedding=[1.0, 0.0, 0.0],
    )

    batch_hit = SimpleNamespace(
        id=matched_batch_id,
        job_title="B2B SaaS 产品经理",
        job_family="product",
        jd_text="负责 B2B SaaS 审批流 与 RBAC 权限体系",
        jd_embedding=[0.95, 0.05, 0.0],
    )
    batch_miss = SimpleNamespace(
        id=other_batch_id,
        job_title="嵌入式驱动工程师",
        job_family="engineering",
        jd_text="C++ Linux kernel FPGA driver",
        jd_embedding=[0.0, 1.0, 0.0],
    )
    tpl_hit = SimpleNamespace(
        id=tpl_id,
        job_title="企业级产品专家模板",
        job_family="product",
        jd_text="SaaS 审批流 增长实验",
        jd_embedding=[0.85, 0.15, 0.0],
    )

    existing_res = MagicMock()
    existing_res.scalars.return_value.all.return_value = [matched_batch_id]
    batches_res = MagicMock()
    batches_res.scalars.return_value.all.return_value = [batch_hit, batch_miss]
    tpls_res = MagicMock()
    tpls_res.scalars.return_value.all.return_value = [tpl_hit]

    db = AsyncMock()
    db.execute.side_effect = [existing_res, batches_res, tpls_res]

    resp = await match_candidate_to_roles(db, scope, task, limit=5)
    assert resp.mode == "hybrid"
    assert len(resp.items) == 3
    assert resp.items[0].target_id == matched_batch_id
    assert resp.items[0].already_in_batch is True
    assert resp.items[-1].target_id == other_batch_id


@pytest.mark.asyncio
async def test_suggest_dormant_deduplicates_sha_and_masks_blind_mode(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "app.services.bidirectional_match.safe_embed_jd", AsyncMock(return_value=None)
    )
    scope = _make_scope(workspace_id=uuid4())
    shared_sha = "b" * 64
    blind_batch = SimpleNamespace(
        id=uuid4(),
        job_title="Senior Backend Engineer",
        job_family="engineering",
        blind_mode=True,
        blind_revealed_at=None,
    )
    task_high = SimpleNamespace(
        id=uuid4(),
        batch_id=blind_batch.id,
        filename="ZhangSan_13812345678.pdf",
        file_sha256=shared_sha,
        raw_text="姓名: 张三 手机: 13812345678 邮箱: zs@example.com\nFastAPI PostgreSQL Redis pgvector",
        parsed_sections={"skills": ["FastAPI", "PostgreSQL"]},
        evidence_quotes=[
            {"quote": "姓名: 张三 手机: 13812345678 FastAPI PostgreSQL high-throughput API"}
        ],
        summary_embedding=None,
        final_score=89.0,
        pipeline_stage="SHORTLISTED",
    )
    task_dup_lower = SimpleNamespace(
        id=uuid4(),
        batch_id=blind_batch.id,
        filename="ZhangSan_copy.pdf",
        file_sha256=shared_sha,
        raw_text="FastAPI",
        parsed_sections={"skills": ["FastAPI"]},
        evidence_quotes=[],
        summary_embedding=None,
        final_score=65.0,
        pipeline_stage="NEW",
    )

    rows_res = MagicMock()
    rows_res.all.return_value = [(task_high, blind_batch), (task_dup_lower, blind_batch)]
    db = AsyncMock()
    db.execute.return_value = rows_res

    resp = await suggest_dormant_candidates(
        db,
        scope,
        job_title="FastAPI Backend Engineer",
        jd_text="Require FastAPI PostgreSQL Redis pgvector microservices",
        job_family="engineering",
        exclude_rejected=True,
        limit=5,
    )
    assert resp.mode == "lexical"
    assert resp.count == 1
    hit = resp.items[0]
    assert hit.blind_masked is True
    assert hit.filename == "Candidate #01"
    assert "13812345678" not in hit.matched_snippet
    assert "zs@example.com" not in hit.matched_snippet
    assert "张三" not in hit.matched_snippet


@pytest.mark.asyncio
async def test_match_roles_endpoint_returns_404_for_cross_scope_task() -> None:
    scope = _make_scope(workspace_id=uuid4())
    not_found_res = MagicMock()
    not_found_res.scalar_one_or_none.return_value = None
    db = AsyncMock()
    db.execute.return_value = not_found_res

    with pytest.raises(HTTPException) as exc:
        await match_roles_for_candidate(uuid4(), MatchRolesRequest(), scope, db)
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_import_candidates_blocks_viewer_and_skips_duplicate_sha(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ws_id = uuid4()
    viewer_scope = _make_scope(role="viewer", workspace_id=ws_id)
    with pytest.raises(HTTPException) as exc:
        await import_candidates_into_batch(
            uuid4(), ImportCandidatesRequest(source_task_ids=[uuid4()]), viewer_scope, AsyncMock()
        )
    assert exc.value.status_code == 403

    owner_scope = _make_scope(role="owner", workspace_id=ws_id)
    target_batch = SimpleNamespace(
        id=uuid4(),
        workspace_id=ws_id,
        owner_id=owner_scope.user.id,
        total_files=1,
        completed_files=1,
        status="COMPLETED",
    )
    dup_id = uuid4()
    new_id = uuid4()
    dup_sha = "c" * 64
    new_sha = "d" * 64

    src_dup = SimpleNamespace(
        id=dup_id,
        file_sha256=dup_sha,
        filename="dup.pdf",
        raw_text="Duplicate resume text",
        parsed_sections={"skills": ["Python"]},
        summary_embedding=None,
    )
    src_new = SimpleNamespace(
        id=new_id,
        file_sha256=new_sha,
        filename="fresh.pdf",
        raw_text="Fresh candidate FastAPI PostgreSQL",
        parsed_sections={"skills": ["FastAPI"]},
        summary_embedding=[0.5, 0.5],
    )

    batch_res = MagicMock()
    batch_res.scalar_one_or_none.return_value = target_batch
    src_res = MagicMock()
    src_res.scalars.return_value.all.return_value = [src_dup, src_new]
    existing_sha_res = MagicMock()
    existing_sha_res.scalars.return_value.all.return_value = [dup_sha]

    db = AsyncMock()
    db.add = MagicMock()
    db.execute.side_effect = [batch_res, src_res, existing_sha_res]

    enqueued = []
    monkeypatch.setattr("app.api.batches.get_redis", lambda: object())
    monkeypatch.setattr("app.api.batches.ensure_consumer_group", AsyncMock())
    monkeypatch.setattr(
        "app.api.batches.enqueue_task",
        AsyncMock(side_effect=lambda *args, **kwargs: enqueued.append(kwargs["task_id"])),
    )
    monkeypatch.setattr("app.api.batches.consume_free_resume_quota", AsyncMock())

    resp = await import_candidates_into_batch(
        target_batch.id,
        ImportCandidatesRequest(source_task_ids=[dup_id, new_id]),
        owner_scope,
        db,
    )
    assert resp.imported_count == 1
    assert resp.skipped_count == 1
    assert len(resp.created_task_ids) == 1
    assert target_batch.total_files == 2
    assert target_batch.status == "RUNNING"
    assert len(enqueued) == 1

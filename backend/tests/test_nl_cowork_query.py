from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from app.api.candidates import nl_query_candidates
from app.auth.deps import ActiveScope
from app.schemas import NLQueryRequest, StructuredTalentFilter
from app.services.nl_query_parser import parse_nl_talent_query


def _make_scope(workspace_id=None) -> ActiveScope:
    user = SimpleNamespace(
        id=uuid4(),
        role="user",
        name="Tester",
        email="tester@example.com",
        preferences_json={},
    )
    ws = SimpleNamespace(id=workspace_id, byok_preferences_json=None) if workspace_id else None
    return ActiveScope(user=user, workspace=ws, role="owner")


def test_parse_nl_talent_query_chinese_filters() -> None:
    f = parse_nl_talent_query("帮我找近30天做过 B2B 审批流、评分>=80 且无注水的产品经理")
    assert f.job_family == "product"
    assert f.min_score == 80.0
    assert f.days_ago == 30
    assert f.exclude_flagged is True
    assert f.flagged_only is False
    assert "B2B" in f.semantic_query or "审批流" in f.semantic_query

    f_stage = parse_nl_talent_query("面试中的大客户销售")
    assert f_stage.job_family == "sales"
    assert f_stage.pipeline_stage == "INTERVIEWING"

    f_tier = parse_nl_talent_query("S档研发工程师")
    assert f_tier.job_family == "engineering"
    assert f_tier.min_score == 85.0
    assert f_tier.exclude_flagged is True
    assert f_tier.sort_by == "score_desc"


def test_parse_nl_talent_query_english_and_all_families() -> None:
    f = parse_nl_talent_query("Product manager above 85 no flags last 14 days")
    assert f.job_family == "product"
    assert f.min_score == 85.0
    assert f.days_ago == 14
    assert f.exclude_flagged is True

    f_flagged = parse_nl_talent_query("flagged marketing candidates rejected")
    assert f_flagged.job_family == "marketing"
    assert f_flagged.flagged_only is True
    assert f_flagged.pipeline_stage == "REJECTED"

    f_design = parse_nl_talent_query("UI/UX designer last week")
    assert f_design.job_family == "design"
    assert f_design.days_ago == 7

    f_ops = parse_nl_talent_query("Operations manager score below 70")
    assert f_ops.job_family == "operations"
    assert f_ops.max_score == 70.0


def test_parse_nl_talent_query_handles_sql_injection_like_input() -> None:
    evil = "' OR 1=1; DROP TABLE resume_tasks; --"
    f = parse_nl_talent_query(evil)
    assert isinstance(f, StructuredTalentFilter)
    assert f.min_score is None
    assert f.job_family is None
    # Still safely kept as a bound parameter string, never executed as SQL
    assert len(f.semantic_query) <= 300


@pytest.mark.asyncio
async def test_nl_query_endpoint_filter_only_and_blind_masking(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.api.candidates.enforce_rate_limit", AsyncMock())
    monkeypatch.setattr(
        "app.api.candidates.resolve_effective_byok_override",
        lambda *_args, **_kwargs: (None, "none"),
    )

    row_dict = {
        "id": uuid4(),
        "batch_id": uuid4(),
        "job_title": "B2B 产品经理",
        "job_family": "product",
        "blind_mode": True,
        "blind_revealed_at": None,
        "filename": "LiSi_13987654321.pdf",
        "file_sha256": "e" * 64,
        "status": "SUCCEEDED",
        "final_score": 91.0,
        "pipeline_stage": "SHORTLISTED",
        "parsed_sections": {"skills": ["SaaS", "RBAC"]},
        "inflation_flags": [],
        "evidence_quotes": [{"quote": "姓名: 李四 手机: 13987654321 负责企业版审批流重构"}],
        "raw_text": "姓名: 李四 手机: 13987654321 负责企业版审批流重构",
        "created_at": datetime.now(UTC),
        "rrf_score": 0.0,
    }
    exec_res = MagicMock()
    exec_res.mappings.return_value.all.return_value = [row_dict]
    db = AsyncMock()
    db.execute.return_value = exec_res

    req = MagicMock()
    resp = await nl_query_candidates(
        NLQueryRequest(query="S档产品经理"),
        req,
        _make_scope(workspace_id=uuid4()),
        db,
    )
    assert resp.parser_mode == "rule"
    assert resp.search_mode == "filter_only"
    assert resp.total == 1
    hit = resp.items[0]
    assert hit.blind_masked is True
    assert hit.filename == "Candidate #01"
    assert "13987654321" not in hit.matched_snippet
    assert "李四" not in hit.matched_snippet


@pytest.mark.asyncio
async def test_nl_query_endpoint_respects_override_filters(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.api.candidates.enforce_rate_limit", AsyncMock())
    exec_res = MagicMock()
    exec_res.mappings.return_value.all.return_value = []
    db = AsyncMock()
    db.execute.return_value = exec_res

    override = StructuredTalentFilter(
        semantic_query="",
        job_family="engineering",
        min_score=None,
        sort_by="recent",
        limit=10,
    )
    resp = await nl_query_candidates(
        NLQueryRequest(query="S档产品经理", override_filters=override, limit=10),
        MagicMock(),
        _make_scope(workspace_id=uuid4()),
        db,
    )
    assert resp.parser_mode == "override"
    assert resp.search_mode == "filter_only"
    assert resp.interpreted_filters.job_family == "engineering"
    assert resp.interpreted_filters.min_score is None

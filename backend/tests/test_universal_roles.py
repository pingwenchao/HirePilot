"""Unit tests for Universal 6-Job-Family Recruiting Engine."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

import app.api.batches as batches_api
from app.agent.graph import build_screening_graph
from app.agent.role_profiles import get_role_profile, infer_job_family
from app.auth.deps import get_active_scope
from app.db.session import get_db
from app.main import create_app
from app.router.model_router import TieredModelRouter


def test_infer_job_family_across_six_families() -> None:
    assert infer_job_family("Senior Backend Engineer", "FastAPI PostgreSQL Redis") == "engineering"
    assert infer_job_family("AI Agent Engineer", "LangGraph MCP RAG") == "engineering"
    assert infer_job_family("Senior Product Manager", "AI roadmap A/B test retention") == "product"
    assert infer_job_family("高级产品经理", "商业化增长 漏斗 留存") == "product"
    assert infer_job_family("UI/UX Designer", "Figma design system usability") == "design"
    assert infer_job_family("品牌视觉设计师", "作品集 设计规范 站酷") == "design"
    assert infer_job_family("Enterprise Account Executive (AI SaaS)", "Quota ARR MEDDIC") == "sales_bd"
    assert infer_job_family("大客户销售经理", "业绩达成率 续约 增购") == "sales_bd"
    assert infer_job_family("Growth Marketing Manager", "ROI ROAS CAC funnel") == "marketing_ops"
    assert infer_job_family("电商内容运营专家", "GMV ROI 小红书 转化率") == "marketing_ops"
    assert infer_job_family("HRBP Manager", "Recruiting onboarding compensation") == "general"
    assert infer_job_family("财务合规专员", "预算 审计 SOP 降本") == "general"


@pytest.mark.asyncio
async def test_non_engineering_screening_skips_github_and_scores_fairly() -> None:
    router = TieredModelRouter(mock_mode=True)
    graph = build_screening_graph(router, github_live_enabled=False)

    sales_resume = (
        "Name: Li Mei\n"
        "Summary: Enterprise SaaS Account Executive with 6 years closing B2B key accounts.\n"
        "Experience:\n"
        "- Exceeded $2.4M annual quota at 132% attainment, closing 14 enterprise contracts (ARR $120K-$380K).\n"
        "- Shortened deal cycle by 28% using MEDDIC qualification and C-level executive sponsorship.\n"
        "- Managed renewal and upsell portfolio with 118% net revenue retention and 94% win rate.\n"
    )
    state = await graph.ainvoke(
        {
            "task_id": "sales-1",
            "job_title": "Enterprise Account Executive",
            "job_family": "sales_bd",
            "jd_text": "Enterprise sales role requiring quota attainment, ARR growth, MEDDIC, renewals, and pipeline management.",
            "raw_text": sales_resume,
            "parsed_resume": {"experience": sales_resume, "github_urls": [], "skills": ["MEDDIC", "Salesforce"]},
            "rag_benchmarks": [],
            "memory_hints": [],
            "loop_count": 0,
            "token_usage": 0,
            "estimated_cost": "0",
        }
    )
    assert state["github_report"]["status"] == "not_applicable_for_role"
    final_out = state["final_output"]
    assert final_out["final_score"] >= 75.0
    questions_joined = " ".join(final_out["interview_questions"]).lower()
    assert "github" not in questions_joined
    assert "crud" not in questions_joined
    assert "quota" in questions_joined or "deal" in questions_joined
    assert get_role_profile("sales_bd").use_github_verifier is False


@pytest.mark.asyncio
async def test_jd_linter_scores_non_engineering_sales_jd_high(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = SimpleNamespace(id=uuid4(), role="user", name="Recruiter")
    scope = SimpleNamespace(user=user, workspace=None, workspace_id=None, role="owner", can_write=True)

    class _MockRouter:
        def __init__(self, byok_override=None):
            pass

        async def call_json(self, *, tier, system_prompt, user_prompt, mock_payload):
            return SimpleNamespace(parsed_json=mock_payload, model_used="mock-light", degraded=False)

        async def aclose(self):
            return None

    monkeypatch.setattr(batches_api, "enforce_rate_limit", AsyncMock(return_value=None))
    monkeypatch.setattr(batches_api, "consume_free_ai_call_quota", AsyncMock(return_value=False))
    monkeypatch.setattr(batches_api, "resolve_effective_byok_override", lambda u, w: (None, "none"))
    monkeypatch.setattr(batches_api, "TieredModelRouter", _MockRouter)

    fake_db = MagicMock()
    fake_db.commit = AsyncMock()

    app = create_app()
    app.dependency_overrides[get_active_scope] = lambda: scope

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        res = await client.post(
            "/api/v1/batches/lint-jd",
            json={
                "job_title": "Enterprise Account Executive",
                "job_family": "sales_bd",
                "jd_text": (
                    "Senior enterprise sales leader with 5+ years closing key accounts using MEDDIC, "
                    "Salesforce CRM, and executive negotiation. Must prove 110%+ quota attainment, "
                    "$1.5M+ ARR pipeline, renewal/upsell expansion, and win rate improvement. "
                    "Red flags: citing team-only revenue without individual quota attribution or vague buzzwords."
                ),
                "locale": "en",
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["overall_score"] >= 80
        assert body["dimensions"][0]["label"] == "Core Role Competencies"

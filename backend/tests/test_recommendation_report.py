from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from starlette.requests import Request

from app.api.shares import resolve_public_share
from app.services.recommendation_report import (
    build_deterministic_recommendation_report,
    generate_recommendation_report_with_llm,
    verify_and_ground_highlights,
)


def _sample_batch(*, blind_mode: bool = False, revealed: bool = False):
    return SimpleNamespace(
        id=uuid4(),
        owner_id=uuid4(),
        workspace_id=None,
        job_title="Senior B2B Product Manager",
        job_family="product",
        jd_text="Lead B2B SaaS workflows, activation, retention, and enterprise launches.",
        rubric_json={"role_category": "product"},
        billing_mode="free",
        blind_mode=blind_mode,
        blind_revealed_at=datetime.now(UTC) if revealed else None,
        status="COMPLETED",
        total_files=1,
        completed_files=1,
        failed_files=0,
        created_at=datetime.now(UTC),
    )


def _sample_task(batch_id):
    return SimpleNamespace(
        id=uuid4(),
        batch_id=batch_id,
        filename="Alice_Zhang_PM.pdf",
        status="SUCCEEDED",
        final_score=Decimal("88.5"),
        ai_original_score=Decimal("88.5"),
        sub_scores={"experience": 86, "project_depth": 91, "impact": 90, "originality": 84},
        evidence_quotes=[
            {
                "dimension": "impact",
                "quote": "Grew B2B SaaS activation rate from 22% to 41% across 300 enterprise accounts.",
                "verified_in_resume": True,
            },
            {
                "dimension": "project_depth",
                "quote": "Launched self-serve approval workflow builder adopted by 120+ customers.",
                "verified_in_resume": True,
            },
        ],
        inflation_flags=[
            {"severity": "medium", "reason": "Verify personal ownership of pricing tier redesign."}
        ],
        github_verification=None,
        interview_questions=["Walk through your activation funnel experiment design."],
        parsed_sections={"skills": ["Product Strategy", "SQL", "A/B Testing"]},
        checkpoint_state={"degraded": False, "cache_hit": False},
        model_tier_used="light_only",
        pipeline_stage="SHORTLISTED",
        reviewer_notes="Internal secret note: compare compensation band with Bob.",
        raw_text=(
            "Alice Zhang\nPhone: +86 138-0013-8000\nEmail: alice.zhang@example.com\n"
            "Grew B2B SaaS activation rate from 22% to 41% across 300 enterprise accounts.\n"
            "Launched self-serve approval workflow builder adopted by 120+ customers."
        ),
        token_usage=1200,
        latency_ms=480,
    )


def test_verify_and_ground_highlights_blocks_hallucinated_quotes() -> None:
    allowed = ["Grew B2B SaaS activation rate from 22% to 41% across 300 enterprise accounts."]
    fallback = [
        {
            "point": "Verified impact",
            "evidence_quote": allowed[0],
            "verified": True,
            "dimension": "impact",
        }
    ]
    llm_hallucinated = [
        {
            "point": "Invented revenue",
            "evidence_quote": "Increased global revenue by $500M in 2 weeks using quantum magic.",
            "dimension": "impact",
        }
    ]
    grounded = verify_and_ground_highlights(
        llm_hallucinated,
        fallback,
        allowed_quotes=allowed,
        raw_text=allowed[0],
        blind_masked=False,
        raw_filename="Alice_Zhang_PM.pdf",
    )
    assert len(grounded) == 1
    assert grounded[0]["evidence_quote"] == allowed[0]
    assert "quantum magic" not in grounded[0]["evidence_quote"]


def test_deterministic_one_pager_blind_mode_redacts_pii() -> None:
    batch = _sample_batch(blind_mode=True, revealed=False)
    task = _sample_task(batch.id)
    task.evidence_quotes.append(
        {
            "dimension": "experience",
            "quote": "Alice Zhang reachable at alice.zhang@example.com or +86 138-0013-8000.",
            "verified_in_resume": True,
        }
    )

    rep = build_deterministic_recommendation_report(
        task=task,
        batch=batch,
        scorecards=[],
        locale="zh",
        audience="executive",
        include_interview_guide=True,
        blind_masked=True,
        candidate_label="Candidate #01",
        include_reviewer_notes=False,
    )
    blob = rep["markdown_report"]
    assert rep["candidate_label"] == "Candidate #01"
    assert rep["blind_masked"] is True
    assert "alice.zhang@example.com" not in blob
    assert "138-0013-8000" not in blob
    assert "Alice" not in blob
    assert "Internal secret note" not in blob


@pytest.mark.asyncio
@pytest.mark.parametrize("audience", ["hiring_manager", "executive", "client"])
async def test_generate_recommendation_report_audiences_and_guide_toggle(
    audience: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    batch = _sample_batch()
    task = _sample_task(batch.id)

    mock_router = MagicMock()
    mock_router.call_json = AsyncMock(
        return_value=SimpleNamespace(
            parsed_json={
                "headline": f"Strong fit tailored for {audience}",
                "highlights": [
                    {
                        "point": "Proven activation lift",
                        "evidence_quote": "Grew B2B SaaS activation rate from 22% to 41% across 300 enterprise accounts.",
                        "dimension": "impact",
                    }
                ],
                "risks_and_checks": [
                    {
                        "point": "Verify pricing redesign scope",
                        "severity": "medium",
                        "verification_question": "What exact decisions did you own?",
                    }
                ],
                "interview_focus": ["Deep dive on enterprise rollout"],
            },
            model_used="mock-tier1",
            degraded=False,
        )
    )
    mock_router.aclose = AsyncMock()
    monkeypatch.setattr(
        "app.services.recommendation_report.TieredModelRouter",
        lambda **_kwargs: mock_router,
    )

    rep_no_guide = await generate_recommendation_report_with_llm(
        task=task,
        batch=batch,
        scorecards=[],
        locale="en",
        audience=audience,  # type: ignore[arg-type]
        include_interview_guide=False,
        blind_masked=False,
        candidate_label=task.filename,
    )
    assert rep_no_guide.audience == audience
    assert rep_no_guide.interview_focus == []
    assert rep_no_guide.highlights[0].verified is True


@pytest.mark.asyncio
async def test_public_share_returns_one_pager_without_private_notes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.api.shares.enforce_rate_limit", AsyncMock())
    batch = _sample_batch(blind_mode=True, revealed=False)
    task = _sample_task(batch.id)
    share = SimpleNamespace(
        id=uuid4(),
        token="pubtok123",
        batch_id=batch.id,
        task_id=task.id,
        expires_at=None,
        revoked=False,
        created_at=datetime.now(UTC),
    )

    share_res = MagicMock()
    share_res.scalar_one_or_none.return_value = share
    sc_res = MagicMock()
    sc_res.scalars.return_value.all.return_value = []

    db = AsyncMock()
    db.execute = AsyncMock(side_effect=[share_res, sc_res])

    async def fake_get(model, _id):
        if model.__name__ == "ScreeningBatch":
            return batch
        if model.__name__ == "ResumeTask":
            return task
        return None

    db.get = AsyncMock(side_effect=fake_get)
    req = Request({"type": "http", "method": "GET", "path": "/api/v1/public/shares/pubtok123", "headers": []})

    resp = await resolve_public_share("pubtok123", req, db, locale="en")
    assert resp.kind == "task"
    assert resp.one_pager is not None
    assert resp.one_pager.blind_masked is True
    assert resp.one_pager.candidate_label == "Candidate #01"
    assert "Internal secret note" not in resp.one_pager.markdown_report
    assert "alice.zhang@example.com" not in resp.one_pager.markdown_report

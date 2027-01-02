from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app.api.scorecards import generate_task_debrief
from app.schemas import DebriefRequest
from app.services.debrief_synthesizer import (
    build_deterministic_debrief,
    compute_debrief_metrics,
    synthesize_debrief_with_llm,
)


def _batch(*, workspace_id=None, blind_mode: bool = False):
    return SimpleNamespace(
        id=uuid4(),
        owner_id=uuid4(),
        workspace_id=workspace_id,
        job_title="Staff Backend Engineer",
        blind_mode=blind_mode,
        blind_revealed_at=None,
    )


def _task(batch_id, *, ai_score: float = 88.0):
    return SimpleNamespace(
        id=uuid4(),
        batch_id=batch_id,
        filename="Bob_Li_Backend.pdf",
        ai_original_score=Decimal(f"{ai_score:.1f}"),
        final_score=Decimal(f"{ai_score:.1f}"),
        inflation_flags=[{"reason": "Verify ownership of distributed lock rewrite."}],
    )


def _card(round_name: str, verdict: str, score: float, notes: str = ""):
    return SimpleNamespace(
        id=uuid4(),
        round_name=round_name,
        overall_verdict=verdict,
        overall_score=Decimal(f"{score:.1f}"),
        status="SUBMITTED",
        responses_json=[],
        summary_notes=notes,
        submitted_at=datetime.now(UTC),
    )


def test_debrief_disagreement_and_calibration_triggers() -> None:
    b = _batch()
    t = _task(b.id, ai_score=88.0)

    # Disagreement via spread >= 15 and conflicting verdicts
    c1 = _card("Round 1", "STRONG_HIRE", 90.0, "Strong systems thinking")
    c2 = _card("Round 2", "NO_HIRE", 46.0, "Could not explain concurrency")
    metrics, cal = compute_debrief_metrics(t, [c1, c2], "en")

    assert metrics.round_count == 2
    assert metrics.ai_score == 88.0
    assert metrics.avg_interviewer_score == 68.0
    assert metrics.score_spread == 44.0
    assert metrics.ai_vs_human_delta == -20.0
    assert metrics.has_disagreement is True
    assert cal.should_calibrate is True
    assert cal.original_score == 88.0
    assert cal.adjusted_score == 68.0

    # Aligned rounds -> no disagreement, no calibration needed
    a1 = _card("Round 1", "HIRE", 84.0)
    a2 = _card("Round 2", "STRONG_HIRE", 90.0)
    m_ok, cal_ok = compute_debrief_metrics(t, [a1, a2], "zh")
    assert m_ok.avg_interviewer_score == 87.0
    assert m_ok.score_spread == 6.0
    assert m_ok.has_disagreement is False
    assert cal_ok.should_calibrate is False


@pytest.mark.asyncio
async def test_debrief_endpoint_requires_submitted_scorecard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    b = _batch()
    t = _task(b.id)
    user = SimpleNamespace(id=b.owner_id, role="user", name="Owner", email="o@example.com")

    row_res = MagicMock()
    row_res.one_or_none.return_value = (t, b)
    sc_res = MagicMock()
    sc_res.scalars.return_value.all.return_value = []

    db = AsyncMock()
    db.execute = AsyncMock(side_effect=[row_res, sc_res])
    monkeypatch.setattr(
        "app.api.scorecards.resolve_batch_access",
        AsyncMock(return_value=(None, "owner")),
    )
    req = Request({"type": "http", "method": "POST", "path": "/api/v1/tasks/x/debrief", "headers": []})

    with pytest.raises(HTTPException) as exc_info:
        await generate_task_debrief(t.id, DebriefRequest(locale="zh"), req, user, db)
    assert exc_info.value.status_code == 400


@pytest.mark.asyncio
async def test_debrief_blind_mode_and_workspace_audit_log(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ws_id = uuid4()
    b = _batch(workspace_id=ws_id, blind_mode=True)
    t = _task(b.id, ai_score=85.0)
    c1 = _card("Round 1", "NO_HIRE", 52.0, "Bob Li email bob.li@example.com +86 139-0013-9000 struggled.")
    user = SimpleNamespace(id=uuid4(), role="user", name="Lead", email="lead@example.com")

    row_res = MagicMock()
    row_res.one_or_none.return_value = (t, b)
    sc_res = MagicMock()
    sc_res.scalars.return_value.all.return_value = [c1]
    order_res = MagicMock()
    order_res.scalars.return_value.all.return_value = [t.id]

    db = AsyncMock()
    db.execute = AsyncMock(side_effect=[row_res, sc_res, order_res])
    db.commit = AsyncMock()

    monkeypatch.setattr(
        "app.api.scorecards.resolve_batch_access",
        AsyncMock(return_value=(SimpleNamespace(id=ws_id), "owner")),
    )
    monkeypatch.setattr("app.api.scorecards.enforce_rate_limit", AsyncMock())
    monkeypatch.setattr(
        "app.api.scorecards.resolve_effective_byok_override",
        lambda *_args, **_kwargs: (None, "none"),
    )
    monkeypatch.setattr(
        "app.api.scorecards.consume_free_ai_call_quota",
        AsyncMock(return_value=False),
    )
    audit_spy = MagicMock()
    monkeypatch.setattr("app.api.scorecards.record_audit_event", audit_spy)

    mock_router = MagicMock()
    mock_router.call_json = AsyncMock(
        return_value=SimpleNamespace(parsed_json={}, model_used="mock-tier1", degraded=False)
    )
    mock_router.aclose = AsyncMock()
    monkeypatch.setattr("app.services.debrief_synthesizer.TieredModelRouter", lambda **_kwargs: mock_router)

    req = Request({"type": "http", "method": "POST", "path": "/api/v1/tasks/x/debrief", "headers": []})
    resp = await generate_task_debrief(t.id, DebriefRequest(locale="zh"), req, user, db)

    assert resp.blind_masked is True
    assert resp.candidate_label == "Candidate #01"
    assert "bob.li@example.com" not in resp.markdown_debrief
    assert "139-0013-9000" not in resp.markdown_debrief
    assert "Bob" not in resp.markdown_debrief
    audit_spy.assert_called_once()
    assert audit_spy.call_args.kwargs["action"] == "task.debrief_generated"


@pytest.mark.asyncio
async def test_debrief_keeps_python_math_even_if_llm_degrades(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    b = _batch()
    t = _task(b.id, ai_score=90.0)
    c1 = _card("Round 1", "LEAN_NO", 58.0)

    mock_router = MagicMock()
    mock_router.call_json = AsyncMock(
        return_value=SimpleNamespace(
            parsed_json={"metrics": {"avg_interviewer_score": 999.0}},
            model_used="fallback",
            degraded=True,
        )
    )
    mock_router.aclose = AsyncMock()
    monkeypatch.setattr("app.services.debrief_synthesizer.TieredModelRouter", lambda **_kwargs: mock_router)

    resp = await synthesize_debrief_with_llm(
        task=t,
        batch=b,
        submitted_scorecards=[c1],
        locale="en",
        blind_masked=False,
        candidate_label=t.filename,
    )
    assert resp.metrics.avg_interviewer_score == 58.0
    assert resp.metrics.ai_vs_human_delta == -32.0
    assert resp.suggested_calibration_rule.should_calibrate is True
    assert resp.degraded is True
    det = build_deterministic_debrief(
        task=t,
        batch=b,
        submitted_scorecards=[c1],
        locale="en",
        blind_masked=False,
        candidate_label=t.filename,
    )
    assert det["recommended_decision"] == "REJECT"

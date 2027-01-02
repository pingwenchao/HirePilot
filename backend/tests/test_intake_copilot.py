from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from starlette.requests import Request

from app.api.batches import _analyze_jd_heuristic, lint_batch_jd
from app.auth.deps import ActiveScope
from app.schemas import JdLintRequest
from app.services.intake_copilot import (
    WEIGHT_KEYS,
    build_deterministic_intake_copilot,
    normalize_weights_to_100,
    run_intake_copilot_with_llm,
)

ALL_FAMILIES = ("engineering", "product", "design", "sales_bd", "marketing_ops", "general")


@pytest.mark.parametrize("family", ALL_FAMILIES)
@pytest.mark.parametrize("locale", ["zh", "en"])
def test_deterministic_intake_copilot_all_families(family: str, locale: str) -> None:
    jd = "Need strong ownership, clear quantified KPIs (30% lift), and practical execution depth."
    lint = _analyze_jd_heuristic("Lead Role", jd, locale, job_family=family)
    out = build_deterministic_intake_copilot(
        job_title="Lead Role",
        jd_text=jd,
        job_family=family,
        locale=locale,  # type: ignore[arg-type]
        lint_dict=lint,
    )
    assert out["job_family"] == family
    assert len(out["intake_questions"]) == 5
    for q in out["intake_questions"]:
        assert q["question"].strip()
        assert q["dimension"] in WEIGHT_KEYS
        assert q["why_it_matters"].strip()

    weights = out["recommended_weights"]
    assert set(weights.keys()) == set(WEIGHT_KEYS)
    assert sum(weights.values()) == 100
    assert all(5 <= v <= 60 for v in weights.values())
    assert out["rewritten_jd"].strip()


def test_normalize_weights_handles_malformed_and_extreme_values() -> None:
    bad = {"experience": 999, "project_depth": -10, "impact": "oops", "originality": 0}
    norm = normalize_weights_to_100(bad)
    assert set(norm.keys()) == set(WEIGHT_KEYS)
    assert sum(norm.values()) == 100
    assert all(5 <= v <= 60 for v in norm.values())

    low_sum = {"experience": 1, "project_depth": 1, "impact": 1, "originality": 1}
    norm2 = normalize_weights_to_100(low_sum)
    assert sum(norm2.values()) == 100
    assert all(5 <= v <= 60 for v in norm2.values())


@pytest.mark.asyncio
async def test_run_intake_copilot_normalizes_bad_llm_output(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    jd = "Enterprise AE owning ARR quota, MEDDIC qualification, and renewal expansion."
    lint = _analyze_jd_heuristic("Enterprise AE", jd, "en", job_family="sales_bd")

    mock_router = MagicMock()
    mock_router.call_json = AsyncMock(
        return_value=SimpleNamespace(
            parsed_json={
                "rewritten_jd": "## Mission\nOwn enterprise ARR.",
                "intake_questions": [
                    {
                        "question": "What is the 6-month ARR quota?",
                        "dimension": "impact",
                        "why_it_matters": "Anchors commercial bar.",
                    }
                ],
                "recommended_weights": {
                    "experience": 100,
                    "project_depth": 100,
                    "impact": 100,
                    "originality": 100,
                },
                "weight_rationale": "Balanced commercial weights.",
            },
            model_used="mock-tier1",
            degraded=False,
        )
    )
    mock_router.aclose = AsyncMock()
    monkeypatch.setattr(
        "app.services.intake_copilot.TieredModelRouter",
        lambda **_kwargs: mock_router,
    )

    resp = await run_intake_copilot_with_llm(
        job_title="Enterprise AE",
        jd_text=jd,
        job_family="sales_bd",
        locale="en",
        lint_dict=lint,
    )
    assert sum(resp.recommended_weights.values()) == 100
    assert all(5 <= v <= 60 for v in resp.recommended_weights.values())
    # Padded deterministically to 5 well-formed questions
    assert len(resp.intake_questions) == 5
    assert resp.intake_questions[0].question == "What is the 6-month ARR quota?"


@pytest.mark.asyncio
async def test_existing_lint_jd_endpoint_regression(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.api.batches.enforce_rate_limit", AsyncMock())
    monkeypatch.setattr(
        "app.api.batches.resolve_effective_byok_override",
        lambda *_args, **_kwargs: (None, "none"),
    )
    monkeypatch.setattr(
        "app.api.batches.consume_free_ai_call_quota",
        AsyncMock(return_value=False),
    )

    mock_router = MagicMock()
    mock_router.call_json = AsyncMock(
        return_value=SimpleNamespace(parsed_json={}, model_used="mock-tier1", degraded=False)
    )
    mock_router.aclose = AsyncMock()
    monkeypatch.setattr("app.api.batches.TieredModelRouter", lambda **_kwargs: mock_router)

    scope = ActiveScope(
        user=SimpleNamespace(id=uuid4(), role="user", preferences_json={}),
        workspace=None,
        role="owner",
    )
    req = Request({"type": "http", "method": "POST", "path": "/api/v1/batches/lint-jd", "headers": []})
    payload = JdLintRequest(
        job_title="Backend Engineer",
        jd_text="Build FastAPI microservices with PostgreSQL, Redis, Docker, and measurable P99 latency targets.",
        locale="en",
    )
    resp = await lint_batch_jd(payload, req, scope, AsyncMock())
    assert 0 <= resp.overall_score <= 100
    assert len(resp.dimensions) == 4

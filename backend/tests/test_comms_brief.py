"""Unit tests for Issue #13: AI Candidate Comms Assistant & Executive Hiring Brief."""

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

import app.api.batches as batches_api
import app.api.tasks as tasks_api
from app.auth.deps import get_current_user
from app.db.session import get_db
from app.main import create_app


class _FakeRouterResult:
    def __init__(self, parsed_json: dict, model_used: str = "mock-light", degraded: bool = False):
        self.parsed_json = parsed_json
        self.model_used = model_used
        self.degraded = degraded


class _FakeTieredModelRouter:
    def __init__(self, byok_override=None):
        self.byok_override = byok_override

    async def call_json(self, *, tier, system_prompt, user_prompt, mock_payload):
        assert tier == "light"
        return _FakeRouterResult(mock_payload, model_used="mock-tier1-light", degraded=False)

    async def aclose(self):
        return None


def _make_batch_and_tasks(*, blind_mode: bool = False, blind_revealed_at=None):
    now = datetime.now(UTC)
    owner_id = uuid4()
    batch_id = uuid4()
    t1_id = uuid4()
    t2_id = uuid4()

    batch = SimpleNamespace(
        id=batch_id,
        owner_id=owner_id,
        workspace_id=None,
        job_title="Senior Backend Engineer",
        jd_text="FastAPI, Redis Streams, PostgreSQL",
        rubric_json=None,
        billing_mode="free",
        blind_mode=blind_mode,
        blind_revealed_at=blind_revealed_at,
        status="COMPLETED",
        total_files=2,
        completed_files=2,
        failed_files=0,
        total_tokens=2400,
        estimated_cost=Decimal("0.02"),
        created_at=now,
        updated_at=now,
    )
    t1 = SimpleNamespace(
        id=t1_id,
        batch_id=batch_id,
        filename="alice_chen_stanford.pdf",
        file_sha256="a" * 64,
        raw_text="Built distributed Redis Streams pipeline reducing P99 by 42%.",
        parsed_sections={"skills": ["Python", "FastAPI", "Redis", "PostgreSQL"]},
        status="SUCCEEDED",
        retry_count=0,
        checkpoint_state={},
        github_verification={},
        final_score=Decimal("88.50"),
        sub_scores={"experience": 88, "project_depth": 90, "impact": 87, "originality": 89},
        evidence_quotes=[
            {
                "quote": "Reduced P99 latency by 42% via Redis Streams backpressure",
                "verified_in_resume": True,
            },
            {
                "quote": "Contact: alice@stanford.edu",
                "verified_in_resume": True,
            },
        ],
        inflation_flags=[],
        interview_questions=["How did you tune consumer group lag?"],
        model_tier_used="tier-1-light",
        pipeline_stage="SHORTLISTED",
        reviewer_notes=None,
        token_usage=1100,
        latency_ms=100,
        error_message=None,
        created_at=now,
        updated_at=now,
    )
    t2 = SimpleNamespace(
        id=t2_id,
        batch_id=batch_id,
        filename="bob_lin_demo.pdf",
        file_sha256="b" * 64,
        raw_text="Cloned LLM demo repo.",
        parsed_sections={"skills": ["Python", "Docker"]},
        status="SUCCEEDED",
        retry_count=0,
        checkpoint_state={},
        github_verification={},
        final_score=Decimal("61.20"),
        sub_scores={"experience": 60, "project_depth": 58, "impact": 62, "originality": 65},
        evidence_quotes=[{"quote": "Deployed FastAPI microservice with Docker", "verified_in_resume": True}],
        inflation_flags=[{"type": "github_unauthored_fork", "severity": "high"}],
        interview_questions=[],
        model_tier_used="tier-2-flagship",
        pipeline_stage="REJECTED",
        reviewer_notes=None,
        token_usage=1300,
        latency_ms=220,
        error_message=None,
        created_at=now,
        updated_at=now,
    )
    return owner_id, batch, t1, t2


@pytest.mark.asyncio
async def test_draft_message_intents_channels_and_blind_masking(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    owner_id, batch, t1, t2 = _make_batch_and_tasks(blind_mode=True, blind_revealed_at=None)
    owner_user = SimpleNamespace(id=owner_id, role="user", name="Owner")

    monkeypatch.setattr(tasks_api, "enforce_rate_limit", AsyncMock(return_value=None))
    monkeypatch.setattr(tasks_api, "consume_free_ai_call_quota", AsyncMock(return_value=False))
    monkeypatch.setattr(
        tasks_api, "resolve_effective_byok_override", lambda user, ws: (None, "none")
    )
    monkeypatch.setattr(tasks_api, "TieredModelRouter", _FakeTieredModelRouter)
    monkeypatch.setattr(
        tasks_api,
        "_get_accessible_task_and_batch",
        AsyncMock(side_effect=[(t1, batch, None), (t2, batch, None), (t1, batch, None)]),
    )

    fake_db = MagicMock()
    fake_db.commit = AsyncMock()

    app = create_app()
    app.dependency_overrides[get_current_user] = lambda: owner_user

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Invite via email (EN) under blind mode
        r1 = await client.post(
            f"/api/v1/tasks/{t1.id}/draft-message",
            json={"intent": "invite", "channel": "email", "locale": "en"},
        )
        assert r1.status_code == 200
        d1 = r1.json()
        assert d1["subject"]
        assert "Reduced P99 latency by 42%" in d1["body"]
        assert "alice_chen_stanford" not in d1["body"].lower()
        assert "alice@stanford.edu" not in d1["body"].lower()
        assert all("alice@stanford.edu" not in q.lower() for q in d1["grounded_quotes"])
        assert d1["model_used"] == "mock-tier1-light"

        # 2. Reject via recruiter_chat (ZH) — no subject, no raw score / inflation flag leak
        r2 = await client.post(
            f"/api/v1/tasks/{t2.id}/draft-message",
            json={"intent": "reject", "channel": "recruiter_chat", "locale": "zh"},
        )
        assert r2.status_code == 200
        d2 = r2.json()
        assert d2["subject"] is None
        assert "61.2" not in d2["body"]
        assert "github_unauthored_fork" not in d2["body"]
        assert "bob_lin_demo" not in d2["body"].lower()
        assert "感谢" in d2["body"]

        # 3. Follow-up via wechat (ZH) with custom note
        r3 = await client.post(
            f"/api/v1/tasks/{t1.id}/draft-message",
            json={
                "intent": "follow_up",
                "channel": "wechat",
                "locale": "zh",
                "custom_context": "方便周三沟通吗？",
            },
        )
        assert r3.status_code == 200
        d3 = r3.json()
        assert d3["subject"] is None
        assert "方便周三沟通吗？" in d3["body"]


@pytest.mark.asyncio
async def test_draft_message_viewer_forbidden(monkeypatch: pytest.MonkeyPatch) -> None:
    viewer_user = SimpleNamespace(id=uuid4(), role="user", name="Viewer")
    monkeypatch.setattr(tasks_api, "enforce_rate_limit", AsyncMock(return_value=None))
    monkeypatch.setattr(
        tasks_api,
        "_get_accessible_task_and_batch",
        AsyncMock(side_effect=HTTPException(status_code=403, detail="Viewer cannot write.")),
    )

    app = create_app()
    app.dependency_overrides[get_current_user] = lambda: viewer_user

    async def override_db():
        yield MagicMock()

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r = await client.post(
            f"/api/v1/tasks/{uuid4()}/draft-message",
            json={"intent": "invite", "channel": "email", "locale": "en"},
        )
        assert r.status_code == 403


@pytest.mark.asyncio
async def test_executive_brief_markdown_and_blind_mode(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    owner_id, batch, t1, t2 = _make_batch_and_tasks(blind_mode=True, blind_revealed_at=None)
    owner_user = SimpleNamespace(id=owner_id, role="user", name="Owner")

    monkeypatch.setattr(batches_api, "enforce_rate_limit", AsyncMock(return_value=None))
    monkeypatch.setattr(batches_api, "verify_batch_access", AsyncMock(return_value=None))
    monkeypatch.setattr(batches_api, "consume_free_ai_call_quota", AsyncMock(return_value=False))
    monkeypatch.setattr(
        batches_api, "resolve_effective_byok_override", lambda user, ws: (None, "none")
    )
    monkeypatch.setattr(batches_api, "TieredModelRouter", _FakeTieredModelRouter)

    res_tasks_1 = MagicMock()
    res_tasks_1.scalars.return_value.all.return_value = [t1, t2]
    res_tasks_2 = MagicMock()
    res_tasks_2.scalars.return_value.all.return_value = [t1, t2]

    fake_db = MagicMock()
    fake_db.get = AsyncMock(return_value=batch)
    fake_db.commit = AsyncMock()
    fake_db.execute = AsyncMock(side_effect=[res_tasks_1, res_tasks_2])

    app = create_app()
    app.dependency_overrides[get_current_user] = lambda: owner_user

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r_en = await client.post(
            f"/api/v1/batches/{batch.id}/executive-brief",
            json={"locale": "en", "top_n": 3},
        )
        assert r_en.status_code == 200
        d_en = r_en.json()
        assert d_en["top_candidates_count"] == 2
        assert "Candidate #01" in d_en["markdown"]
        assert "Candidate #02" in d_en["markdown"]
        assert "alice_chen_stanford" not in d_en["markdown"].lower()
        assert "bob_lin_demo" not in d_en["markdown"].lower()
        assert "alice@stanford.edu" not in d_en["markdown"].lower()
        assert "github_unauthored_fork" in d_en["markdown"]

        r_zh = await client.post(
            f"/api/v1/batches/{batch.id}/executive-brief",
            json={"locale": "zh", "top_n": 1},
        )
        assert r_zh.status_code == 200
        d_zh = r_zh.json()
        assert d_zh["top_candidates_count"] == 1
        assert "高管招聘简报" in d_zh["markdown"]
        assert "Candidate #01" in d_zh["markdown"]


@pytest.mark.asyncio
async def test_executive_brief_viewer_forbidden(monkeypatch: pytest.MonkeyPatch) -> None:
    viewer_user = SimpleNamespace(id=uuid4(), role="user", name="Viewer")
    batch = SimpleNamespace(id=uuid4(), owner_id=uuid4(), workspace_id=uuid4())

    monkeypatch.setattr(batches_api, "enforce_rate_limit", AsyncMock(return_value=None))
    monkeypatch.setattr(
        batches_api,
        "verify_batch_access",
        AsyncMock(side_effect=HTTPException(status_code=403, detail="Viewer cannot write.")),
    )

    fake_db = MagicMock()
    fake_db.get = AsyncMock(return_value=batch)

    app = create_app()
    app.dependency_overrides[get_current_user] = lambda: viewer_user

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r = await client.post(
            f"/api/v1/batches/{batch.id}/executive-brief",
            json={"locale": "en", "top_n": 3},
        )
        assert r.status_code == 403

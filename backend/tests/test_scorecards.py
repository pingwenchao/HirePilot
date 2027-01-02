"""Unit & RBAC tests for structured interview scorecards and post-interview calibration loops."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

import app.api.scorecards as scorecards_api
from app.auth.deps import get_active_scope, get_current_user
from app.db.session import get_db
from app.main import create_app


def _make_task_and_batch(
    *,
    owner_id,
    workspace_id=None,
    ai_score: Decimal = Decimal("88.00"),
    questions=None,
):
    batch_id = uuid4()
    task_id = uuid4()
    batch = SimpleNamespace(
        id=batch_id,
        owner_id=owner_id,
        workspace_id=workspace_id,
        job_title="Senior Backend Engineer",
        jd_text="Need strong Python, Redis Streams, and distributed systems skills.",
        rubric_json={"role_category": "backend"},
    )
    task = SimpleNamespace(
        id=task_id,
        batch_id=batch_id,
        filename="alice_chen.pdf",
        raw_text="SECRET RAW RESUME TEXT DO NOT LEAK",
        reviewer_notes="PRIVATE INTERNAL NOTE DO NOT LEAK",
        parsed_sections={"skills": ["Python", "Redis", "PostgreSQL"], "email": "secret@example.com"},
        inflation_flags=[{"severity": "medium", "reason": "Vague load-test numbers"}],
        evidence_quotes=[{"dimension": "impact", "quote": "Cut p99 latency by 45%", "verified_in_resume": True}],
        interview_questions=questions if questions is not None else ["Explain your Redis Streams retry design."],
        ai_original_score=ai_score,
        final_score=ai_score,
    )
    return task, batch


@pytest.mark.asyncio
async def test_compute_calibration_draft_directions() -> None:
    owner_id = uuid4()
    now = datetime.now(UTC)

    # False positive: AI 88, interviewer NO_HIRE
    task_fp, _ = _make_task_and_batch(owner_id=owner_id, ai_score=Decimal("88.00"))
    sc_fp = SimpleNamespace(
        status="SUBMITTED",
        round_name="System Design",
        overall_verdict="NO_HIRE",
        responses_json=[{"question_id": "q1", "rating": 2, "signal_hit": "red_flag"}],
        summary_notes="Could not explain deadlock ordering.",
    )
    draft_fp = scorecards_api.compute_calibration_draft(task_fp, sc_fp)
    assert draft_fp is not None
    assert draft_fp.divergent is True
    assert draft_fp.direction == "false_positive"
    assert draft_fp.suggested_score <= 68.0
    assert "red-flag" in draft_fp.reason

    # False negative: AI 58, interviewer STRONG_HIRE
    task_fn, _ = _make_task_and_batch(owner_id=owner_id, ai_score=Decimal("58.00"))
    sc_fn = SimpleNamespace(
        status="SUBMITTED",
        round_name="Deep Dive",
        overall_verdict="STRONG_HIRE",
        responses_json=[{"question_id": "q1", "rating": 5, "signal_hit": "strong"}],
        summary_notes="Exceptional debugging instincts.",
    )
    draft_fn = scorecards_api.compute_calibration_draft(task_fn, sc_fn)
    assert draft_fn is not None
    assert draft_fn.divergent is True
    assert draft_fn.direction == "false_negative"
    assert draft_fn.suggested_score >= 74.0

    # Aligned: AI 86, interviewer HIRE
    task_ok, _ = _make_task_and_batch(owner_id=owner_id, ai_score=Decimal("86.00"))
    sc_ok = SimpleNamespace(
        status="SUBMITTED",
        round_name="Round 1",
        overall_verdict="HIRE",
        responses_json=[{"question_id": "q1", "rating": 4, "signal_hit": "strong"}],
        summary_notes="Solid fundamentals.",
    )
    draft_ok = scorecards_api.compute_calibration_draft(task_ok, sc_ok)
    assert draft_ok is not None
    assert draft_ok.divergent is False
    assert draft_ok.direction == "aligned"
    assert sc_ok.status == "SUBMITTED" and now is not None


@pytest.mark.asyncio
async def test_create_list_and_rbac_scorecards(monkeypatch: pytest.MonkeyPatch) -> None:
    owner_id = uuid4()
    viewer_id = uuid4()
    ws_id = uuid4()
    now = datetime.now(UTC)
    task, batch = _make_task_and_batch(owner_id=owner_id, workspace_id=ws_id)

    owner_user = SimpleNamespace(id=owner_id, role="user", name="Owner")
    viewer_user = SimpleNamespace(id=viewer_id, role="user", name="Viewer")

    stored_cards = []

    async def fake_verify(db, b, user, require_write=False):
        if user.id == viewer_id and require_write:
            from fastapi import HTTPException

            raise HTTPException(status_code=403, detail="Viewer read-only")
        if user.id not in {owner_id, viewer_id}:
            from fastapi import HTTPException

            raise HTTPException(status_code=404, detail="Not found")
        return SimpleNamespace(id=ws_id)

    async def fake_resolve(db, b, user, require_write=False):
        ws = await fake_verify(db, b, user, require_write=require_write)
        role = "viewer" if user.id == viewer_id else "owner"
        return ws, role

    monkeypatch.setattr(scorecards_api, "verify_batch_access", fake_verify)
    monkeypatch.setattr(scorecards_api, "resolve_batch_access", fake_resolve)

    def _add(obj):
        obj.id = uuid4()
        obj.created_at = now
        obj.updated_at = now
        stored_cards.append(obj)

    fake_db = MagicMock()
    fake_db.add = _add
    fake_db.commit = AsyncMock()
    fake_db.refresh = AsyncMock()

    exec_res_task = MagicMock()
    exec_res_task.one_or_none.return_value = (task, batch)
    exec_res_list = MagicMock()
    exec_res_list.scalars.return_value.all.return_value = stored_cards
    fake_db.execute = AsyncMock(
        side_effect=[exec_res_task, exec_res_task, exec_res_task, exec_res_task, exec_res_list]
    )

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Owner creates scorecard with auto-bundled questions
        app.dependency_overrides[get_current_user] = lambda: owner_user
        r_create = await client.post(
            f"/api/v1/tasks/{task.id}/scorecards",
            json={"round_name": "Technical Round 1"},
        )
        assert r_create.status_code == 201
        data = r_create.json()
        assert data["status"] == "OPEN"
        assert len(data["questions"]) == 1
        assert "Redis Streams" in data["questions"][0]["question"]

        # Viewer blocked from creating
        app.dependency_overrides[get_current_user] = lambda: viewer_user
        r_viewer = await client.post(
            f"/api/v1/tasks/{task.id}/scorecards",
            json={"round_name": "Blocked Round"},
        )
        assert r_viewer.status_code == 403

        # Outsider gets 404
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=uuid4(), role="user")
        r_out = await client.post(
            f"/api/v1/tasks/{task.id}/scorecards",
            json={"round_name": "Outsider"},
        )
        assert r_out.status_code == 404

        # Owner lists scorecards
        app.dependency_overrides[get_current_user] = lambda: owner_user
        r_list = await client.get(f"/api/v1/tasks/{task.id}/scorecards")
        assert r_list.status_code == 200
        assert r_list.json()["count"] == 1


@pytest.mark.asyncio
async def test_public_scorecard_sanitizes_and_blocks_double_submit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    owner_id = uuid4()
    now = datetime.now(UTC)
    task, batch = _make_task_and_batch(owner_id=owner_id, ai_score=Decimal("88.00"))
    sc = SimpleNamespace(
        id=uuid4(),
        task_id=task.id,
        token="tok-public-abc",
        round_name="Round 1",
        interviewer_name=None,
        questions_json=[
            {
                "id": "q1",
                "question": "Explain Redis Streams retry design.",
                "rationale": "r",
                "strong_signal": "s",
                "red_flag": "f",
            }
        ],
        responses_json=None,
        overall_verdict=None,
        overall_score=None,
        summary_notes=None,
        status="OPEN",
        calibration_applied=False,
        calibration_memory_id=None,
        expires_at=now + timedelta(days=3),
        submitted_at=None,
        created_at=now,
        updated_at=now,
    )
    expired_sc = SimpleNamespace(**{**sc.__dict__, "token": "tok-expired", "expires_at": now - timedelta(hours=1)})

    monkeypatch.setattr(scorecards_api, "enforce_rate_limit", AsyncMock())

    res_open = MagicMock()
    res_open.one_or_none.return_value = (sc, task, batch)
    res_missing = MagicMock()
    res_missing.one_or_none.return_value = None
    res_expired = MagicMock()
    res_expired.one_or_none.return_value = (expired_sc, task, batch)

    fake_db = MagicMock()
    fake_db.commit = AsyncMock()
    fake_db.refresh = AsyncMock()
    fake_db.execute = AsyncMock(side_effect=[res_open, res_missing, res_expired, res_open, res_open])

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Public GET strips raw_text, reviewer_notes, email
        r_get = await client.get("/api/v1/public/interviews/tok-public-abc")
        assert r_get.status_code == 200
        body = r_get.text
        assert "SECRET RAW RESUME TEXT" not in body
        assert "PRIVATE INTERNAL NOTE" not in body
        assert "secret@example.com" not in body
        assert r_get.json()["skills"] == ["Python", "Redis", "PostgreSQL"]

        # Unknown & expired tokens rejected
        assert (await client.get("/api/v1/public/interviews/missing")).status_code == 404
        assert (await client.get("/api/v1/public/interviews/tok-expired")).status_code == 410

        # Public submit succeeds and computes overall_score (NO_HIRE=42, rating=2->40 => avg 41.0)
        r_sub = await client.post(
            "/api/v1/public/interviews/tok-public-abc/submit",
            json={
                "interviewer_name": "Lin Staff Eng",
                "overall_verdict": "NO_HIRE",
                "responses": [{"question_id": "q1", "rating": 2, "signal_hit": "red_flag", "notes": "Weak depth"}],
                "summary_notes": "Struggled with concurrency edge cases.",
            },
        )
        assert r_sub.status_code == 200
        assert r_sub.json()["status"] == "SUBMITTED"
        assert r_sub.json()["overall_score"] == 41.0

        # Double submit blocked with 409
        r_dup = await client.post(
            "/api/v1/public/interviews/tok-public-abc/submit",
            json={
                "interviewer_name": "Someone Else",
                "overall_verdict": "HIRE",
                "responses": [],
            },
        )
        assert r_dup.status_code == 409


@pytest.mark.asyncio
async def test_apply_calibration_and_duplicate_conflict(monkeypatch: pytest.MonkeyPatch) -> None:
    owner_id = uuid4()
    now = datetime.now(UTC)
    task, batch = _make_task_and_batch(owner_id=owner_id, ai_score=Decimal("88.00"))
    mem_id = uuid4()
    sc = SimpleNamespace(
        id=uuid4(),
        task_id=task.id,
        token="tok-cal-1",
        round_name="System Design",
        interviewer_name="Staff Eng",
        questions_json=[{"id": "q1", "question": "Design lock ordering."}],
        responses_json=[{"question_id": "q1", "rating": 2, "signal_hit": "red_flag"}],
        overall_verdict="NO_HIRE",
        overall_score=Decimal("41.00"),
        summary_notes="Could not explain deadlock avoidance.",
        status="SUBMITTED",
        calibration_applied=False,
        calibration_memory_id=None,
        expires_at=now + timedelta(days=2),
        submitted_at=now,
        created_at=now,
        updated_at=now,
    )

    monkeypatch.setattr(scorecards_api, "verify_batch_access", AsyncMock(return_value=None))
    store_mock = AsyncMock(return_value=SimpleNamespace(id=mem_id))
    monkeypatch.setattr(scorecards_api, "store_calibration_feedback", store_mock)

    res_row = MagicMock()
    res_row.one_or_none.return_value = (sc, task, batch)
    fake_db = MagicMock()
    fake_db.commit = AsyncMock()
    fake_db.refresh = AsyncMock()
    fake_db.execute = AsyncMock(side_effect=[res_row, res_row])

    app = create_app()
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=owner_id, role="user")

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r_apply = await client.post(
            f"/api/v1/scorecards/{sc.id}/apply-calibration",
            json={},
        )
        assert r_apply.status_code == 200
        assert r_apply.json()["calibration_applied"] is True
        assert r_apply.json()["calibration_memory_id"] == str(mem_id)
        store_mock.assert_awaited_once()

        # Duplicate apply blocked with 409
        r_dup = await client.post(
            f"/api/v1/scorecards/{sc.id}/apply-calibration",
            json={},
        )
        assert r_dup.status_code == 409


@pytest.mark.asyncio
async def test_system_metrics_includes_scorecard_calibration_insights() -> None:
    uid = uuid4()
    fake_user = SimpleNamespace(
        id=uid,
        role="user",
        free_resumes_used=0,
        free_ai_calls_used=0,
        preferences_json={},
    )

    def _scalar(val):
        m = MagicMock()
        m.scalar_one.return_value = val
        return m

    def _one(tpl):
        m = MagicMock()
        m.one.return_value = tpl
        return m

    def _all(rows):
        m = MagicMock()
        m.all.return_value = rows
        return m

    fake_db = MagicMock()
    fake_db.execute = AsyncMock(
        side_effect=[
            _scalar(2),  # batch_count
            _scalar(6),  # task_count
            _scalar(5),  # succeeded_count
            _scalar(1),  # failed_count
            _scalar(10),  # benchmark_count
            _scalar(3),  # memory_count
            _one((5000, Decimal("0.012"))),  # totals_row
            _all([("light_only", 4), ("light_plus_frontier", 2)]),  # tier_rows
            _all([("NEW", 3), ("INTERVIEWING", 3)]),  # pipeline_rows
            _one((Decimal("78.5"), 5, 3, 2, 2, 1, 0, 1, 2)),  # agg_row
            _all([]),  # recent_batch_rows
            _one((4, 3, 3, 2, 1)),  # sc_agg_row: submitted=4, hire=3, top_int=3, top_pass=2, calibrated=1
        ]
    )

    app = create_app()
    app.dependency_overrides[get_active_scope] = lambda: SimpleNamespace(
        user=fake_user, workspace=None, workspace_id=None, role="owner"
    )

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r = await client.get("/api/v1/system/metrics")
        assert r.status_code == 200
        ins = r.json()["insights"]
        assert ins["submitted_scorecards"] == 4
        assert ins["hire_verdicts"] == 3
        assert ins["ai_top_pick_interviewed"] == 3
        assert ins["ai_hit_rate"] == 66.7
        assert ins["calibrated_count"] == 1

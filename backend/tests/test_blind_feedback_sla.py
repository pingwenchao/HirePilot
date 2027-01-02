"""Unit tests for Issue #24: Anti-anchoring blind feedback & automated scorecard SLA reminders."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.scorecards import list_task_scorecards, send_scorecard_reminder
from app.services.scorecard_sla import (
    format_overdue_duration,
    safe_candidate_label_for_webhook,
    sweep_overdue_scorecards,
)
from app.services.webhooks import build_scorecard_overdue_lines


class _FakeResult:
    def __init__(self, rows=None, scalar=None):
        self._rows = rows if rows is not None else []
        self._scalar = scalar

    def one_or_none(self):
        return self._rows[0] if self._rows else None

    def scalars(self):
        return self

    def all(self):
        return list(self._rows)

    def scalar_one_or_none(self):
        return self._scalar


def _make_scorecard(
    *,
    task_id,
    owner_id,
    workspace_id,
    round_name: str,
    status: str = "OPEN",
    interviewer_name: str | None = None,
    overall_score: Decimal | None = None,
    overall_verdict: str | None = None,
    summary_notes: str | None = None,
    sla_due_at: datetime | None = None,
    reminder_sent_at: datetime | None = None,
):
    now = datetime.now(UTC)
    return SimpleNamespace(
        id=uuid4(),
        task_id=task_id,
        owner_id=owner_id,
        workspace_id=workspace_id,
        token=f"tok_{uuid4().hex[:12]}",
        round_name=round_name,
        interviewer_name=interviewer_name,
        questions_json=[{"id": "q1", "question": "Explain system design"}],
        responses_json=[{"question_id": "q1", "rating": 4, "signal_hit": "strong"}]
        if status == "SUBMITTED"
        else None,
        overall_verdict=overall_verdict,
        overall_score=overall_score,
        summary_notes=summary_notes,
        status=status,
        calibration_applied=False,
        calibration_memory_id=None,
        expires_at=now + timedelta(hours=168),
        sla_due_at=sla_due_at,
        reminder_sent_at=reminder_sent_at,
        submitted_at=now if status == "SUBMITTED" else None,
        created_at=now,
        updated_at=now,
    )


@pytest.mark.asyncio
async def test_blind_feedback_masks_peer_scores_for_non_owner_until_submit():
    ws_id = uuid4()
    task_id = uuid4()
    member_id = uuid4()
    owner_id = uuid4()

    batch = SimpleNamespace(
        id=uuid4(),
        workspace_id=ws_id,
        owner_id=owner_id,
        job_title="Staff Engineer",
        blind_mode=False,
        blind_feedback_mode=True,
        blind_revealed_at=None,
    )
    task = SimpleNamespace(
        id=task_id,
        batch_id=batch.id,
        filename="alice_cv.pdf",
        ai_original_score=Decimal("88.00"),
        final_score=Decimal("88.00"),
    )
    submitted_peer = _make_scorecard(
        task_id=task_id,
        owner_id=owner_id,
        workspace_id=ws_id,
        round_name="Round 1",
        status="SUBMITTED",
        interviewer_name="Bob",
        overall_score=Decimal("48.00"),
        overall_verdict="NO_HIRE",
        summary_notes="Struggled on concurrency.",
    )
    member_open = _make_scorecard(
        task_id=task_id,
        owner_id=owner_id,
        workspace_id=ws_id,
        round_name="Round 2",
        status="OPEN",
        interviewer_name="Charlie",
    )

    member_user = SimpleNamespace(id=member_id, name="Charlie", email="charlie@corp.com")
    owner_user = SimpleNamespace(id=owner_id, name="Alice Owner", email="owner@corp.com")

    db_member = AsyncMock()
    db_member.execute = AsyncMock(
        side_effect=[
            _FakeResult(rows=[(task, batch)]),
            _FakeResult(rows=[submitted_peer, member_open]),
        ]
    )
    with patch(
        "app.api.scorecards.resolve_batch_access",
        new=AsyncMock(return_value=(SimpleNamespace(id=ws_id), "member")),
    ):
        resp = await list_task_scorecards(task_id, member_user, db_member)

    by_round = {item.round_name: item for item in resp.items}
    assert by_round["Round 1"].redacted_until_submit is True
    assert by_round["Round 1"].overall_score is None
    assert by_round["Round 1"].overall_verdict is None
    assert by_round["Round 1"].summary_notes is None
    assert by_round["Round 1"].responses is None
    assert by_round["Round 2"].redacted_until_submit is False

    # Owner always sees peer scorecards.
    db_owner = AsyncMock()
    db_owner.execute = AsyncMock(
        side_effect=[
            _FakeResult(rows=[(task, batch)]),
            _FakeResult(rows=[submitted_peer, member_open]),
        ]
    )
    with patch(
        "app.api.scorecards.resolve_batch_access",
        new=AsyncMock(return_value=(SimpleNamespace(id=ws_id), "owner")),
    ):
        owner_resp = await list_task_scorecards(task_id, owner_user, db_owner)

    owner_by_round = {item.round_name: item for item in owner_resp.items}
    assert owner_by_round["Round 1"].redacted_until_submit is False
    assert owner_by_round["Round 1"].overall_score == 48.0
    assert owner_by_round["Round 1"].overall_verdict == "NO_HIRE"

    # Once Charlie submits Round 2, Round 1 becomes visible.
    member_open.status = "SUBMITTED"
    db_after = AsyncMock()
    db_after.execute = AsyncMock(
        side_effect=[
            _FakeResult(rows=[(task, batch)]),
            _FakeResult(rows=[submitted_peer, member_open]),
        ]
    )
    with patch(
        "app.api.scorecards.resolve_batch_access",
        new=AsyncMock(return_value=(SimpleNamespace(id=ws_id), "member")),
    ):
        after_resp = await list_task_scorecards(task_id, member_user, db_after)
    assert all(not item.redacted_until_submit for item in after_resp.items)


@pytest.mark.asyncio
async def test_sla_sweep_is_idempotent_and_redacts_blind_candidate_pii():
    ws_id = uuid4()
    now = datetime.now(UTC)
    ws = SimpleNamespace(
        id=ws_id,
        webhook_config_json={
            "enabled": True,
            "webhook_url_enc": "encrypted",
            "events": ["scorecard_overdue"],
        },
    )
    batch = SimpleNamespace(
        id=uuid4(),
        workspace_id=ws_id,
        job_title="Backend Lead",
        blind_mode=True,
        blind_revealed_at=None,
    )
    task = SimpleNamespace(id=uuid4(), filename="zhangsan_13800138000_secret@mail.com.pdf")
    sc = _make_scorecard(
        task_id=task.id,
        owner_id=uuid4(),
        workspace_id=ws_id,
        round_name="System Design",
        status="OPEN",
        interviewer_name="Li Si",
        sla_due_at=now - timedelta(hours=5),
    )

    query_session = AsyncMock()
    query_session.execute = AsyncMock(return_value=_FakeResult(rows=[(sc, task, batch, ws)]))
    claim_first = AsyncMock()
    claim_first.execute = AsyncMock(return_value=_FakeResult(scalar=sc.id))
    claim_second = AsyncMock()
    claim_second.execute = AsyncMock(return_value=_FakeResult(scalar=None))

    sessions = iter([query_session, claim_first, query_session, claim_second])

    class _Ctx:
        def __init__(self, sess):
            self._sess = sess

        async def __aenter__(self):
            return self._sess

        async def __aexit__(self, *_args):
            return False

    def _factory():
        return _Ctx(next(sessions))

    sent_payloads: list[dict] = []

    async def _fake_dispatch(_sf, **kwargs):
        sent_payloads.append(kwargs)
        return True

    first_count = await sweep_overdue_scorecards(_factory, now=now, dispatch_fn=_fake_dispatch)
    second_count = await sweep_overdue_scorecards(_factory, now=now, dispatch_fn=_fake_dispatch)

    assert first_count == 1
    assert second_count == 0
    assert len(sent_payloads) == 1
    joined = "\n".join(sent_payloads[0]["lines"])
    assert "Blind Candidate" in joined
    assert "zhangsan" not in joined
    assert "13800138000" not in joined
    assert "secret@mail.com" not in joined


@pytest.mark.asyncio
async def test_manual_remind_permission_check():
    sc = _make_scorecard(
        task_id=uuid4(),
        owner_id=uuid4(),
        workspace_id=uuid4(),
        round_name="Hiring Manager",
        status="OPEN",
    )
    task = SimpleNamespace(id=sc.task_id, filename="bob.pdf")
    batch = SimpleNamespace(id=uuid4(), workspace_id=sc.workspace_id, job_title="PM", blind_mode=False, blind_revealed_at=None)
    viewer = SimpleNamespace(id=uuid4(), name="Viewer", email="v@corp.com")

    db_viewer = AsyncMock()
    db_viewer.execute = AsyncMock(return_value=_FakeResult(rows=[(sc, task, batch)]))
    with (
        patch(
            "app.api.scorecards.resolve_batch_access",
            new=AsyncMock(side_effect=HTTPException(status_code=403, detail="Viewers have read-only access")),
        ),
        pytest.raises(HTTPException) as exc_info,
    ):
        await send_scorecard_reminder(sc.id, viewer, db_viewer)
    assert exc_info.value.status_code == 403

    writer = SimpleNamespace(id=uuid4(), name="Recruiter", email="r@corp.com")
    ws = SimpleNamespace(id=batch.workspace_id, webhook_config_json={})
    db_writer = AsyncMock()
    db_writer.execute = AsyncMock(return_value=_FakeResult(rows=[(sc, task, batch)]))
    db_writer.add = MagicMock()
    with (
        patch(
            "app.api.scorecards.resolve_batch_access",
            new=AsyncMock(return_value=(ws, "member")),
        ),
        patch("app.api.scorecards.record_audit_event"),
    ):
        res = await send_scorecard_reminder(sc.id, writer, db_writer)
    assert res.scorecard_id == sc.id
    assert res.reminder_sent_at is not None


def test_webhook_label_and_duration_helpers():
    now = datetime.now(UTC)
    assert format_overdue_duration(now - timedelta(hours=3, minutes=15), now) == "3h 15m"
    assert format_overdue_duration(now - timedelta(days=2, hours=4), now) == "2d 4h"
    blind_batch = SimpleNamespace(blind_mode=True, blind_revealed_at=None)
    assert safe_candidate_label_for_webhook(blind_batch, SimpleNamespace(filename="a@b.com.pdf")) == "Blind Candidate"
    lines = build_scorecard_overdue_lines(
        job_title="PM",
        round_name="R1",
        interviewer_name="Alex",
        candidate_label="Blind Candidate",
        overdue_duration="5h",
    )
    assert any("Overdue by: 5h" in ln for ln in lines)

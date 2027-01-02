from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from app.auth.deps import ActiveScope
from app.services.recruiting_ops import (
    aggregate_recruiting_ops,
    append_stage_transition,
    compute_recruiting_ops,
)


def test_append_stage_transition_tracks_history_and_caps_20() -> None:
    task = SimpleNamespace(stage_history_json=None, stage_changed_at=None)
    actor = uuid4()
    t0 = datetime(2027, 1, 1, 9, 0, tzinfo=UTC)
    append_stage_transition(task, from_stage="NEW", to_stage="NEW", actor_id=actor, now=t0)
    assert task.stage_history_json is None

    for i in range(25):
        append_stage_transition(
            task,
            from_stage="NEW" if i % 2 == 0 else "SHORTLISTED",
            to_stage="SHORTLISTED" if i % 2 == 0 else "NEW",
            actor_id=actor,
            now=t0 + timedelta(hours=i + 1),
        )
    assert len(task.stage_history_json) == 20
    assert task.stage_changed_at == t0 + timedelta(hours=25)


def test_aggregate_recruiting_ops_funnel_medians_and_channel_roi() -> None:
    now = datetime(2027, 1, 20, 12, 0, tzinfo=UTC)
    batch = SimpleNamespace(
        id=uuid4(),
        job_title="AI Engineer",
        job_family="engineering",
        total_files=4,
        created_at=now - timedelta(days=10),
    )

    t1 = SimpleNamespace(
        id=uuid4(),
        batch_id=batch.id,
        pipeline_stage="OFFER",
        source_channel="referral",
        final_score=Decimal("90.0"),
        created_at=now - timedelta(days=10),
        stage_history_json=[
            {"from": "NEW", "to": "SHORTLISTED", "at": (now - timedelta(days=9)).isoformat()},
            {"from": "SHORTLISTED", "to": "INTERVIEWING", "at": (now - timedelta(days=7)).isoformat()},
            {"from": "INTERVIEWING", "to": "OFFER", "at": (now - timedelta(days=2)).isoformat()},
        ],
    )
    t2 = SimpleNamespace(
        id=uuid4(),
        batch_id=batch.id,
        pipeline_stage="INTERVIEWING",
        source_channel="referral",
        final_score=Decimal("78.0"),
        created_at=now - timedelta(days=8),
        stage_history_json=[
            {"from": "NEW", "to": "SHORTLISTED", "at": (now - timedelta(days=5)).isoformat()},
            {"from": "SHORTLISTED", "to": "INTERVIEWING", "at": (now - timedelta(days=1)).isoformat()},
        ],
    )
    t3 = SimpleNamespace(
        id=uuid4(),
        batch_id=batch.id,
        pipeline_stage="SHORTLISTED",
        source_channel="boss",
        final_score=Decimal("74.0"),
        created_at=now - timedelta(days=4),
        stage_history_json=[],
    )
    t4 = SimpleNamespace(
        id=uuid4(),
        batch_id=batch.id,
        pipeline_stage="NEW",
        source_channel="boss",
        final_score=Decimal("48.0"),
        created_at=now - timedelta(days=2),
        stage_history_json=[],
    )

    res = aggregate_recruiting_ops(
        task_rows=[(t1, batch), (t2, batch), (t3, batch), (t4, batch)],
        batch_rows=[batch],
        window_days=30,
        job_family="all",
        now=now,
    )
    funnel = {p.stage: p for p in res.funnel}
    assert funnel["NEW"].count == 4
    assert funnel["NEW"].conversion_from_prev_pct == 100.0
    assert funnel["SHORTLISTED"].count == 3
    assert funnel["SHORTLISTED"].conversion_from_prev_pct == 75.0
    assert funnel["INTERVIEWING"].count == 2
    assert funnel["OFFER"].count == 1
    assert funnel["OFFER"].conversion_from_prev_pct == 50.0

    # Medians: N->S = [1.0, 3.0] -> 2.0, S->I = [2.0, 4.0] -> 3.0, I->O = [5.0] -> 5.0
    assert res.time_to_stage_days.new_to_shortlisted_median == 2.0
    assert res.time_to_stage_days.shortlisted_to_interviewing_median == 3.0
    assert res.time_to_stage_days.interviewing_to_offer_median == 5.0

    assert res.channel_roi[0].channel == "referral"
    assert res.channel_roi[0].s_a_rate == 100.0
    assert res.channel_roi[0].offer_count == 1
    assert res.batch_health[0].days_open == 10
    assert res.batch_health[0].shortlisted_count == 3


@pytest.mark.asyncio
async def test_compute_recruiting_ops_empty_safe() -> None:
    empty_res = MagicMock()
    empty_res.all.return_value = []
    empty_batches = MagicMock()
    empty_batches.scalars.return_value.all.return_value = []

    db = AsyncMock()
    db.execute = AsyncMock(side_effect=[empty_res, empty_batches])
    scope = ActiveScope(
        user=SimpleNamespace(id=uuid4(), role="user"),
        workspace=None,
        role="owner",
    )
    res = await compute_recruiting_ops(db, scope, days="7", job_family="product")
    assert res.total_candidates == 0
    assert res.window_days == 7
    assert res.job_family == "product"
    assert res.time_to_stage_days.new_to_shortlisted_median is None
    assert all(p.count == 0 and p.conversion_from_prev_pct == 0.0 for p in res.funnel)
    assert res.channel_roi == []

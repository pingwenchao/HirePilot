from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.candidates import (
    _load_profile_response,
    merge_candidate_profiles,
    update_candidate_profile,
)
from app.auth.deps import ActiveScope
from app.schemas import CandidateProfileMergeRequest, CandidateProfileUpdateRequest
from app.services.candidate_identity import (
    extract_identity_signals,
    format_cooldown_alert,
    mark_profile_rejected_cooldown,
    normalize_email,
    normalize_phone,
    resolve_or_create_candidate_profile,
)


def test_normalize_and_extract_identity_signals() -> None:
    assert normalize_email("  Alice.Zhang@Example.COM ") == "alice.zhang@example.com"
    assert normalize_email("not-an-email") is None
    assert normalize_phone("+86 138-0013-8000") == "13800138000"
    assert normalize_phone("123") is None

    s1 = extract_identity_signals(
        "Alice Zhang\nalice.zhang@example.com\n+86 138-0013-8000\nBuilt LangGraph agents.",
        {"header": "Alice Zhang", "education": "BS CS 2025"},
        "Alice_v1.pdf",
    )
    # Modified PDF content & filename, same email/phone -> identical HMAC hashes
    s2 = extract_identity_signals(
        "Alice Zhang\nPhone: 13800138000\nEmail: ALICE.ZHANG@example.com\nCompletely rewritten resume!",
        {"header": "Alice Zhang", "education": "BS CS 2025"},
        "Alice_v2_final_updated.pdf",
    )
    assert s1["email_hash"] == s2["email_hash"]
    assert s1["phone_hash"] == s2["phone_hash"]
    assert s1["identity_fingerprint"] == s2["identity_fingerprint"]


@pytest.mark.asyncio
async def test_resolve_profile_deduplicates_within_scope_only() -> None:
    owner_a = uuid4()
    ws_a = uuid4()
    batch_a = SimpleNamespace(id=uuid4(), owner_id=owner_a, workspace_id=ws_a)
    task_v2 = SimpleNamespace(
        id=uuid4(),
        filename="modified_v2.pdf",
        raw_text="Alice Zhang\nalice@example.com\nNew experience",
        parsed_sections={"header": "Alice Zhang"},
        candidate_profile_id=None,
    )
    existing_profile = SimpleNamespace(
        id=uuid4(),
        owner_id=owner_a,
        workspace_id=ws_a,
        canonical_name="Alice Zhang",
        email_hash=extract_identity_signals(task_v2.raw_text, task_v2.parsed_sections, "v1.pdf")["email_hash"],
        phone_hash=None,
        identity_fingerprint=None,
        status_flag="STARRED",
        cooldown_until=None,
        last_rejected_at=None,
    )

    hit_res = MagicMock()
    hit_res.scalar_one_or_none.return_value = existing_profile
    db = AsyncMock()
    db.execute = AsyncMock(return_value=hit_res)

    resolved = await resolve_or_create_candidate_profile(db, task=task_v2, batch=batch_a)
    assert resolved.id == existing_profile.id
    assert task_v2.candidate_profile_id == existing_profile.id

    # Different workspace -> query returns None -> creates separate isolated profile
    miss_res = MagicMock()
    miss_res.scalar_one_or_none.return_value = None
    db_other = AsyncMock()
    db_other.execute = AsyncMock(return_value=miss_res)
    db_other.add = MagicMock()
    db_other.flush = AsyncMock()
    batch_b = SimpleNamespace(id=uuid4(), owner_id=owner_a, workspace_id=uuid4())
    task_b = SimpleNamespace(
        id=uuid4(),
        filename="modified_v2.pdf",
        raw_text=task_v2.raw_text,
        parsed_sections=task_v2.parsed_sections,
        candidate_profile_id=None,
    )
    created = await resolve_or_create_candidate_profile(db_other, task=task_b, batch=batch_b)
    assert created.workspace_id == batch_b.workspace_id
    assert created.workspace_id != existing_profile.workspace_id
    db_other.add.assert_called_once()


@pytest.mark.asyncio
async def test_reject_sets_180_day_cooldown() -> None:
    profile = SimpleNamespace(
        id=uuid4(),
        last_rejected_at=None,
        cooldown_until=None,
        status_flag="NORMAL",
    )
    task = SimpleNamespace(id=uuid4(), candidate_profile_id=profile.id)
    batch = SimpleNamespace(id=uuid4(), owner_id=uuid4(), workspace_id=None)

    db = AsyncMock()
    db.get = AsyncMock(return_value=profile)

    before = datetime.now(UTC)
    updated = await mark_profile_rejected_cooldown(db, task=task, batch=batch)
    assert updated.last_rejected_at is not None
    assert updated.cooldown_until is not None
    delta_days = (updated.cooldown_until - before).days
    assert 179 <= delta_days <= 180

    active, alert = format_cooldown_alert(
        status_flag="DO_NOT_HIRE",
        cooldown_until=updated.cooldown_until,
        prior_applications_count=2,
        now=before,
    )
    assert active is True
    assert alert is not None and "DO_NOT_HIRE" in alert and "2 prior" in alert


@pytest.mark.asyncio
async def test_profile_blind_mode_masks_name_and_filename() -> None:
    now = datetime.now(UTC)
    profile = SimpleNamespace(
        id=uuid4(),
        canonical_name="Alice Zhang",
        status_flag="NORMAL",
        cooldown_until=now + timedelta(days=90),
        last_rejected_at=now - timedelta(days=90),
        tags_json=["pm"],
        notes="Reach out at alice@example.com later",
        created_at=now,
        updated_at=now,
    )
    blind_batch = SimpleNamespace(
        id=uuid4(),
        job_title="Senior PM",
        job_family="product",
        blind_mode=True,
        blind_revealed_at=None,
    )
    task = SimpleNamespace(
        id=uuid4(),
        batch_id=blind_batch.id,
        filename="Alice_Zhang_PM.pdf",
        final_score=Decimal("82.0"),
        pipeline_stage="INTERVIEWING",
        status="SUCCEEDED",
        created_at=now,
    )

    rows_res = MagicMock()
    rows_res.all.return_value = [(task, blind_batch)]
    sc_res = MagicMock()
    sc_res.scalars.return_value.all.return_value = []

    db = AsyncMock()
    db.execute = AsyncMock(side_effect=[rows_res, sc_res])

    resp = await _load_profile_response(db, profile)
    assert resp.blind_masked is True
    assert resp.canonical_name == "Candidate Profile"
    assert resp.timeline[0].filename == "Candidate #01"
    assert "alice@example.com" not in (resp.notes or "")
    assert resp.cooldown_active is True


@pytest.mark.asyncio
async def test_viewer_blocked_and_merge_owner_only_with_audit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ws_id = uuid4()
    viewer_scope = ActiveScope(
        user=SimpleNamespace(id=uuid4(), role="user", name="V", email="v@example.com"),
        workspace=SimpleNamespace(id=ws_id),
        role="viewer",
    )
    with pytest.raises(HTTPException) as exc1:
        await update_candidate_profile(
            uuid4(),
            CandidateProfileUpdateRequest(status_flag="STARRED"),
            viewer_scope,
            AsyncMock(),
        )
    assert exc1.value.status_code == 403

    member_scope = ActiveScope(
        user=SimpleNamespace(id=uuid4(), role="user", name="M", email="m@example.com"),
        workspace=SimpleNamespace(id=ws_id),
        role="member",
    )
    with pytest.raises(HTTPException) as exc2:
        await merge_candidate_profiles(
            CandidateProfileMergeRequest(source_profile_id=uuid4(), target_profile_id=uuid4()),
            member_scope,
            AsyncMock(),
        )
    assert exc2.value.status_code == 403

    # Owner merge preserves strictest flag (DO_NOT_HIRE > STARRED) and writes audit log
    now = datetime.now(UTC)
    src = SimpleNamespace(
        id=uuid4(),
        status_flag="DO_NOT_HIRE",
        email_hash="e" * 64,
        phone_hash=None,
        identity_fingerprint=None,
        cooldown_until=now + timedelta(days=120),
        last_rejected_at=now,
        tags_json=["dup"],
        notes="src note",
    )
    tgt = SimpleNamespace(
        id=uuid4(),
        status_flag="STARRED",
        email_hash=None,
        phone_hash="p" * 64,
        identity_fingerprint=None,
        cooldown_until=None,
        last_rejected_at=None,
        tags_json=["vip"],
        notes="tgt note",
        updated_at=now,
    )
    t_moved = SimpleNamespace(id=uuid4(), candidate_profile_id=src.id)

    r_src = MagicMock()
    r_src.scalar_one_or_none.return_value = src
    r_tgt = MagicMock()
    r_tgt.scalar_one_or_none.return_value = tgt
    r_tasks = MagicMock()
    r_tasks.scalars.return_value.all.return_value = [t_moved]
    r_cnt = MagicMock()
    r_cnt.scalar_one.return_value = 2

    db = AsyncMock()
    db.execute = AsyncMock(side_effect=[r_src, r_tgt, r_tasks, r_cnt])
    db.delete = AsyncMock()
    db.flush = AsyncMock()
    db.commit = AsyncMock()

    audit_spy = MagicMock()
    monkeypatch.setattr("app.api.candidates.record_audit_event", audit_spy)

    owner_scope = ActiveScope(
        user=SimpleNamespace(id=uuid4(), role="user", name="O", email="o@example.com"),
        workspace=SimpleNamespace(id=ws_id),
        role="owner",
    )
    res = await merge_candidate_profiles(
        CandidateProfileMergeRequest(source_profile_id=src.id, target_profile_id=tgt.id),
        owner_scope,
        db,
    )
    assert res.merged_task_count == 1
    assert res.status_flag == "DO_NOT_HIRE"
    assert t_moved.candidate_profile_id == tgt.id
    assert tgt.email_hash == "e" * 64
    assert tgt.phone_hash == "p" * 64
    audit_spy.assert_called_once()
    assert audit_spy.call_args.kwargs["action"] == "candidate.profiles_merged"

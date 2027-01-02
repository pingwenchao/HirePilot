"""Unit tests for Issue #26: Workspace PAT auth, data retention TTL purge & export DLP controls."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.batches import export_batch_csv
from app.api.tasks import get_task_detail
from app.api.workspaces import update_workspace, update_workspace_governance
from app.auth.deps import (
    PatContext,
    _authenticate_pat,
    forbid_pat,
    hash_pat_token,
    require_pat_scope,
)
from app.schemas import WorkspaceGovernanceUpdateRequest
from app.services.pii_redactor import redact_contact_parsed_sections, redact_contact_pii_text
from app.services.retention import (
    PURGED_RAW_TEXT_MARKER,
    normalize_governance_policy,
    purge_expired_rejected_tasks,
)


class _FakeResult:
    def __init__(self, rows=None, scalar=None):
        self._rows = rows if rows is not None else []
        self._scalar = scalar

    def one_or_none(self):
        return self._rows[0] if self._rows else None

    def scalar_one_or_none(self):
        return self._scalar

    def scalars(self):
        return self

    def all(self):
        return list(self._rows)


def test_pat_scope_and_admin_block():
    ws_id = uuid4()
    read_user = SimpleNamespace(
        id=uuid4(),
        name="Bot",
        _pat_context=PatContext(
            token_id=uuid4(),
            workspace_id=ws_id,
            scopes=frozenset({"batches:read"}),
            token_name="read-bot",
        ),
    )
    require_pat_scope(read_user, "batches:read")
    with pytest.raises(HTTPException) as exc_write:
        require_pat_scope(read_user, "batches:write")
    assert exc_write.value.status_code == 403

    with pytest.raises(HTTPException) as exc_admin:
        forbid_pat(read_user)
    assert exc_admin.value.status_code == 403


@pytest.mark.asyncio
async def test_revoked_and_expired_pat_return_401():
    raw = "hp_pat_demo_token_value"
    h = hash_pat_token(raw)
    ws_id = uuid4()

    revoked_row = SimpleNamespace(
        id=uuid4(),
        workspace_id=ws_id,
        name="revoked",
        token_hash=h,
        scopes_json=["batches:read"],
        revoked_at=datetime.now(UTC) - timedelta(hours=1),
        expires_at=None,
        created_by=uuid4(),
    )
    db_rev = AsyncMock()
    db_rev.execute = AsyncMock(return_value=_FakeResult(scalar=revoked_row))
    with pytest.raises(HTTPException) as exc_rev:
        await _authenticate_pat(raw, db_rev)
    assert exc_rev.value.status_code == 401

    expired_row = SimpleNamespace(
        id=uuid4(),
        workspace_id=ws_id,
        name="expired",
        token_hash=h,
        scopes_json=["batches:read"],
        revoked_at=None,
        expires_at=datetime.now(UTC) - timedelta(minutes=5),
        created_by=uuid4(),
    )
    db_exp = AsyncMock()
    db_exp.execute = AsyncMock(return_value=_FakeResult(scalar=expired_row))
    with pytest.raises(HTTPException) as exc_exp:
        await _authenticate_pat(raw, db_exp)
    assert exc_exp.value.status_code == 401


@pytest.mark.asyncio
async def test_pat_cannot_call_workspace_admin_or_governance():
    ws_id = uuid4()
    pat_user = SimpleNamespace(
        id=uuid4(),
        name="Bot",
        email="bot@acme.com",
        _pat_context=PatContext(
            token_id=uuid4(),
            workspace_id=ws_id,
            scopes=frozenset({"batches:read", "batches:write"}),
            token_name="bot",
        ),
    )
    with pytest.raises(HTTPException) as exc_upd:
        await update_workspace(ws_id, MagicMock(), pat_user, AsyncMock())
    assert exc_upd.value.status_code == 403

    with pytest.raises(HTTPException) as exc_gov:
        await update_workspace_governance(
            ws_id,
            WorkspaceGovernanceUpdateRequest(mask_pii_for_members=True),
            pat_user,
            AsyncMock(),
        )
    assert exc_gov.value.status_code == 403


@pytest.mark.asyncio
async def test_retention_ttl_purge_anonymizes_and_preserves_metrics(tmp_path: Path):
    ws_id = uuid4()
    batch_id = uuid4()
    task_id = uuid4()
    now = datetime.now(UTC)

    batch_dir = tmp_path / str(batch_id)
    batch_dir.mkdir(parents=True)
    pdf_file = batch_dir / f"{task_id}_alice.pdf"
    pdf_file.write_bytes(b"%PDF-1.4 dummy")

    ws = SimpleNamespace(
        id=ws_id,
        governance_policy_json={"retention_days_rejected": 30},
    )
    batch = SimpleNamespace(id=batch_id, workspace_id=ws_id, job_title="Backend")
    task = SimpleNamespace(
        id=task_id,
        batch_id=batch_id,
        filename="alice.pdf",
        raw_text="Alice Email: alice@secret.com Phone: 13800138000",
        parsed_sections={
            "name": "Alice",
            "email": "alice@secret.com",
            "phone": "13800138000",
            "github_urls": ["https://github.com/alice"],
            "skills": ["Python", "SQL"],
            "summary": "Reach me at alice@secret.com",
        },
        checkpoint_state={"raw_text": "secret", "cache_hit": True},
        final_score=Decimal("71.50"),
        sub_scores={"experience": 70, "project_depth": 75},
        source_channel="apply_portal",
        pipeline_stage="REJECTED",
        stage_changed_at=now - timedelta(days=45),
    )

    ws_list_sess = AsyncMock()
    ws_list_sess.execute = AsyncMock(return_value=_FakeResult(rows=[ws]))
    purge_sess = AsyncMock()
    purge_sess.execute = AsyncMock(return_value=_FakeResult(rows=[(task, batch)]))
    added_objs: list = []
    purge_sess.add = lambda obj: added_objs.append(obj)

    sessions = iter([ws_list_sess, purge_sess])

    class _Ctx:
        def __init__(self, s):
            self._s = s

        async def __aenter__(self):
            return self._s

        async def __aexit__(self, *_a):
            return False

    purged = await purge_expired_rejected_tasks(
        lambda: _Ctx(next(sessions)),
        upload_dir=str(tmp_path),
        now=now,
    )
    assert purged == 1
    assert not pdf_file.exists()
    assert task.raw_text == PURGED_RAW_TEXT_MARKER
    assert "email" not in task.parsed_sections
    assert "phone" not in task.parsed_sections
    assert "name" not in task.parsed_sections
    assert "github_urls" not in task.parsed_sections
    assert task.parsed_sections["skills"] == ["Python", "SQL"]
    assert "alice@secret.com" not in task.parsed_sections["summary"]
    assert "raw_text" not in task.checkpoint_state
    # Analytics metrics preserved intact
    assert task.final_score == Decimal("71.50")
    assert task.sub_scores == {"experience": 70, "project_depth": 75}
    assert task.source_channel == "apply_portal"
    assert any(getattr(o, "action", None) == "retention.purged" for o in added_objs)


@pytest.mark.asyncio
async def test_dlp_csv_export_block_and_member_pii_masking():
    assert normalize_governance_policy(None) == {
        "retention_days_rejected": None,
        "allow_member_csv_export": True,
        "mask_pii_for_members": False,
    }
    assert "[EMAIL]" in redact_contact_pii_text("mail: bob@corp.com tel 13912345678")
    assert "[PHONE]" in redact_contact_pii_text("mail: bob@corp.com tel 13912345678")
    sec = redact_contact_parsed_sections(
        {"email": "bob@corp.com", "phone": "13912345678", "skills": ["Go"], "bio": "bob@corp.com"}
    )
    assert "email" not in sec and "phone" not in sec
    assert sec["skills"] == ["Go"]
    assert "[EMAIL]" in sec["bio"]

    ws_id = uuid4()
    ws = SimpleNamespace(
        id=ws_id,
        governance_policy_json={
            "allow_member_csv_export": False,
            "mask_pii_for_members": True,
        },
    )
    batch = SimpleNamespace(
        id=uuid4(),
        workspace_id=ws_id,
        job_title="PM",
        job_family="product",
        blind_mode=False,
        blind_revealed_at=None,
    )
    now = datetime.now(UTC)
    task = SimpleNamespace(
        id=uuid4(),
        batch_id=batch.id,
        filename="zhang_13800138000.pdf",
        file_sha256="abc123",
        raw_text="Contact me at zhang@example.com or 13800138000",
        parsed_sections={"email": "zhang@example.com", "phone": "13800138000", "skills": ["SQL"]},
        status="SUCCEEDED",
        retry_count=0,
        checkpoint_state={},
        github_verification=None,
        final_score=Decimal("82.00"),
        sub_scores={"experience": 82},
        evidence_quotes=[],
        inflation_flags=[],
        interview_questions=[],
        model_tier_used="light_only",
        pipeline_stage="SHORTLISTED",
        source_channel="manual_upload",
        reviewer_notes="Call 13800138000",
        token_usage=100,
        latency_ms=50,
        error_message=None,
        created_at=now,
        updated_at=now,
    )

    # Non-owner CSV export blocked -> 403
    db_csv = AsyncMock()
    db_csv.get = AsyncMock(return_value=batch)
    with (
        patch(
            "app.api.batches.resolve_batch_access",
            new=AsyncMock(return_value=(ws, "member")),
        ),
        pytest.raises(HTTPException) as exc_csv,
    ):
        await export_batch_csv(batch.id, SimpleNamespace(id=uuid4(), name="M"), db_csv)
    assert exc_csv.value.status_code == 403

    # Non-owner task detail masks email & phone
    db_detail = AsyncMock()
    db_detail.execute = AsyncMock(return_value=_FakeResult(rows=[(task, batch)]))
    with (
        patch(
            "app.api.tasks.resolve_batch_access",
            new=AsyncMock(return_value=(ws, "member")),
        ),
        patch("app.api.tasks.build_profile_meta_map", new=AsyncMock(return_value={})),
    ):
        member_resp = await get_task_detail(task.id, SimpleNamespace(id=uuid4(), name="M"), db_detail)
    assert "zhang@example.com" not in (member_resp.raw_text or "")
    assert "13800138000" not in (member_resp.raw_text or "")
    assert "13800138000" not in (member_resp.reviewer_notes or "")
    assert "email" not in (member_resp.parsed_sections or {})

    # Owner sees original unmasked contact details
    db_owner = AsyncMock()
    db_owner.execute = AsyncMock(return_value=_FakeResult(rows=[(task, batch)]))
    with (
        patch(
            "app.api.tasks.resolve_batch_access",
            new=AsyncMock(return_value=(ws, "owner")),
        ),
        patch("app.api.tasks.build_profile_meta_map", new=AsyncMock(return_value={})),
    ):
        owner_resp = await get_task_detail(task.id, SimpleNamespace(id=uuid4(), name="O"), db_owner)
    assert "zhang@example.com" in (owner_resp.raw_text or "")
    assert "13800138000" in (owner_resp.reviewer_notes or "")

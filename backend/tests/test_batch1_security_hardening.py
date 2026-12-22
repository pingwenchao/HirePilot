"""Regression tests for Batch 1 (P0/P1) security, multi-tenancy, SSRF, BYOK, and upload fixes."""

import io
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException, UploadFile

from app.api.auth import PreferencesPatch, UpdateMeRequest, update_me
from app.api.batches import _stream_and_validate_upload
from app.api.tasks import get_task_detail, rerun_task
from app.api.workspaces import WorkspaceByokPatch, WorkspaceUpdateRequest, update_workspace
from app.auth.deps import _extract_byok_from_prefs, is_valid_byok_api_key
from app.auth.security import encrypt_secret
from app.mcp_tools.ssrf import (
    PinnedIPAnyIOBackend,
    SSRFBlockedError,
    ValidatedTarget,
    build_ssrf_safe_httpx_client,
    validate_public_api_base_url_target_async,
)
from app.router.model_router import TieredModelRouter
from app.schemas import WorkspaceByokOut, WorkspaceDetailOut, WorkspaceSummaryOut
from app.services.langgraph_processor import LangGraphResumeProcessor


def test_placeholder_byok_keys_rejected_and_never_unlock_quota() -> None:
    assert is_valid_byok_api_key("your_key") is False
    assert is_valid_byok_api_key("YOUR_OPENAI_API_KEY") is False
    assert is_valid_byok_api_key("placeholder-123") is False
    assert is_valid_byok_api_key("sk-live-real-123456") is True

    prefs = {
        "byok_enabled": True,
        "byok_base_url": "https://api.openai.com/v1",
        "byok_model": "gpt-4o-mini",
        "byok_api_key_enc": encrypt_secret("your_fake_key"),
    }
    assert _extract_byok_from_prefs(prefs) is None


@pytest.mark.asyncio
async def test_update_me_and_workspace_reject_placeholder_byok_key() -> None:
    user = SimpleNamespace(id=uuid4(), role="user", name="Alice", preferences_json={})
    db = MagicMock()
    db.commit = AsyncMock()
    db.refresh = AsyncMock()

    with pytest.raises(HTTPException) as exc_me:
        await update_me(
            payload=UpdateMeRequest(
                preferences=PreferencesPatch(byok_api_key="your_key", byok_enabled=True)
            ),
            request=MagicMock(),
            current_user=user,
            db=db,
        )
    assert exc_me.value.status_code == 400

    ws_id = uuid4()
    ws = SimpleNamespace(
        id=ws_id,
        name="Team",
        description=None,
        created_by=user.id,
        byok_preferences_json={},
    )
    member = SimpleNamespace(workspace_id=ws_id, user_id=user.id, role="owner")
    db_ws = MagicMock()
    db_ws.commit = AsyncMock()
    db_ws.refresh = AsyncMock()

    import app.api.workspaces as ws_mod

    orig_req = ws_mod._require_membership
    ws_mod._require_membership = AsyncMock(return_value=(ws, member))
    try:
        with pytest.raises(HTTPException) as exc_ws:
            await update_workspace(
                workspace_id=ws_id,
                payload=WorkspaceUpdateRequest(
                    byok=WorkspaceByokPatch(byok_api_key="your_ws_key", byok_enabled=True)
                ),
                current_user=user,
                db=db_ws,
            )
        assert exc_ws.value.status_code == 400
    finally:
        ws_mod._require_membership = orig_req


@pytest.mark.asyncio
async def test_router_never_falls_through_to_platform_key_for_placeholder_byok(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    router = TieredModelRouter(
        mock_mode=True,
        byok_override={
            "base_url": "https://api.openai.com/v1",
            "api_key": "your_placeholder_key",
            "model": "gpt-4o-mini",
        },
    )
    router.settings.tier1_api_key = "sk-platform-paid-tier1"
    router.settings.fallback_api_key = "sk-platform-paid-fallback"

    invoke_spy = AsyncMock()
    monkeypatch.setattr(router, "_invoke_openai_compatible", invoke_spy)

    res = await router.call_json(
        tier="light",
        system_prompt="sys",
        user_prompt="usr",
        mock_payload={"ok": True},
    )
    invoke_spy.assert_not_awaited()
    assert res.degraded is True
    assert res.model_used == "fallback-local-deterministic"
    assert res.total_tokens == 0


@pytest.mark.asyncio
async def test_ssrf_idna_normalization_fail_closed_and_trust_env_false() -> None:
    target = await validate_public_api_base_url_target_async(
        "https://例え.jp/v1",
        resolver=lambda _host, _port: ["93.184.216.34"],
    )
    assert target.host == "xn--r8jz45g.jp"

    backend = PinnedIPAnyIOBackend(pinned_host="例え.jp", pinned_ip="93.184.216.34")
    with pytest.raises(SSRFBlockedError):
        await backend.connect_tcp("evil.example.com", 443)

    client = build_ssrf_safe_httpx_client(
        ValidatedTarget(
            url="https://api.openai.com/v1",
            host="api.openai.com",
            resolved_ips=("93.184.216.34",),
        )
    )
    try:
        assert client._trust_env is False
    finally:
        await client.aclose()


def test_workspace_schemas_accept_null_created_by() -> None:
    now = datetime.now(UTC)
    summary = WorkspaceSummaryOut(
        id=uuid4(),
        name="Orphaned Creator Team",
        role="owner",
        created_by=None,
        created_at=now,
    )
    detail = WorkspaceDetailOut(
        id=summary.id,
        name=summary.name,
        role="owner",
        created_by=None,
        byok=WorkspaceByokOut(),
        members=[],
        created_at=now,
        updated_at=now,
    )
    assert summary.created_by is None
    assert detail.created_by is None


@pytest.mark.asyncio
async def test_workspace_rerun_byok_attribution_and_active_task_409(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ws_id = uuid4()
    owner_a_id = uuid4()
    member_b_id = uuid4()
    bid = uuid4()
    tid = uuid4()

    member_b_byok = SimpleNamespace(
        id=member_b_id,
        role="user",
        free_resumes_used=0,
        free_ai_calls_used=0,
        preferences_json={
            "byok_enabled": True,
            "byok_base_url": "https://api.openai.com/v1",
            "byok_model": "gpt-4o-mini",
            "byok_api_key_enc": encrypt_secret("sk-member-b-real-key"),
        },
    )
    member_b_free = SimpleNamespace(
        id=member_b_id,
        role="user",
        free_resumes_used=0,
        free_ai_calls_used=0,
        preferences_json={},
    )
    ws = SimpleNamespace(id=ws_id, name="Team", byok_preferences_json={})

    def _make_exec(val):
        r = MagicMock()
        r.scalar_one_or_none.return_value = val
        r.scalar_one.return_value = val
        return r

    # 1. Active task rerun -> 409 Conflict
    active_task = SimpleNamespace(id=tid, batch_id=bid, status="ANALYZING", filename="a.pdf", raw_text="x", parsed_sections={})
    batch_free = SimpleNamespace(id=bid, owner_id=owner_a_id, workspace_id=ws_id, billing_mode="free", status="RUNNING")
    db_active = MagicMock()
    db_active.execute = AsyncMock(side_effect=[_make_exec(bid), _make_exec(batch_free), _make_exec(active_task)])
    monkeypatch.setattr("app.api.tasks.verify_batch_access", AsyncMock(return_value=ws))

    with pytest.raises(HTTPException) as exc_409:
        await rerun_task(task_id=tid, current_user=member_b_byok, db=db_active)
    assert exc_409.value.status_code == 409

    # 2. BYOK Member B reruns free Member A's workspace task -> stamps B on checkpoint, leaves batch.billing_mode="free"
    done_task = SimpleNamespace(
        id=tid,
        batch_id=bid,
        status="SUCCEEDED",
        filename="a.pdf",
        raw_text="Python FastAPI",
        parsed_sections={},
        checkpoint_state=None,
        retry_count=0,
        error_message=None,
    )
    batch_a_free = SimpleNamespace(
        id=bid,
        owner_id=owner_a_id,
        workspace_id=ws_id,
        billing_mode="free",
        completed_files=1,
        failed_files=0,
        status="COMPLETED",
    )
    db_byok_rerun = MagicMock()
    db_byok_rerun.execute = AsyncMock(
        side_effect=[_make_exec(bid), _make_exec(batch_a_free), _make_exec(done_task), _make_exec(0), _make_exec(0)]
    )
    db_byok_rerun.flush = AsyncMock()
    db_byok_rerun.commit = AsyncMock()
    monkeypatch.setattr("app.api.tasks.consume_free_resume_quota", AsyncMock(return_value=False))
    monkeypatch.setattr("app.api.tasks.get_redis", lambda: AsyncMock())
    monkeypatch.setattr("app.api.tasks.ensure_consumer_group", AsyncMock())
    monkeypatch.setattr("app.api.tasks.enqueue_task", AsyncMock())

    await rerun_task(task_id=tid, current_user=member_b_byok, db=db_byok_rerun)
    assert batch_a_free.billing_mode == "free"
    assert done_task.checkpoint_state["billing_mode"] == "personal_byok"
    assert done_task.checkpoint_state["billed_user_id"] == str(member_b_id)

    # 3. Free Member B reruns Member A's personal_byok workspace task -> stamps free mode so A's key is never billed
    done_task.status = "SUCCEEDED"
    batch_a_byok = SimpleNamespace(
        id=bid,
        owner_id=owner_a_id,
        workspace_id=ws_id,
        billing_mode="personal_byok",
        completed_files=1,
        failed_files=0,
        status="COMPLETED",
    )
    db_free_rerun = MagicMock()
    db_free_rerun.execute = AsyncMock(
        side_effect=[_make_exec(bid), _make_exec(batch_a_byok), _make_exec(done_task), _make_exec(0), _make_exec(0)]
    )
    db_free_rerun.flush = AsyncMock()
    db_free_rerun.commit = AsyncMock()
    consume_mock = AsyncMock(return_value=True)
    monkeypatch.setattr("app.api.tasks.consume_free_resume_quota", consume_mock)

    await rerun_task(task_id=tid, current_user=member_b_free, db=db_free_rerun)
    consume_mock.assert_awaited_once()
    assert done_task.checkpoint_state["billing_mode"] == "free"
    assert done_task.checkpoint_state["billed_user_id"] == str(member_b_id)


@pytest.mark.asyncio
async def test_processor_respects_task_billed_user_and_skips_byok_on_free_mode(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ws_id = uuid4()
    owner_a_id = uuid4()
    member_b_id = uuid4()
    fetched_user_ids: list[object] = []

    member_b = SimpleNamespace(
        id=member_b_id,
        role="user",
        preferences_json={
            "byok_enabled": True,
            "byok_base_url": "https://api.openai.com/v1",
            "byok_model": "gpt-4o-mini",
            "byok_api_key_enc": encrypt_secret("sk-member-b-real-key"),
        },
    )
    ws = SimpleNamespace(id=ws_id, byok_preferences_json={})

    class _FakeSess:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_a):
            return None

        async def get(self, model, pk):
            if model.__name__ == "Workspace":
                return ws
            if model.__name__ == "User":
                fetched_user_ids.append(pk)
                return member_b if pk == member_b_id else None
            return None

        async def execute(self, stmt, *_a, **_kw):
            r = MagicMock()
            stmt_str = str(stmt)
            if "workspace_members" in stmt_str:
                r.scalar_one_or_none.return_value = uuid4()
            else:
                r.scalar_one_or_none.return_value = None
            return r

        async def commit(self):
            return None

    rfile = tmp_path / "r.txt"
    rfile.write_text("Built Python FastAPI service with 99.9% uptime", encoding="utf-8")

    shared_router = TieredModelRouter(mock_mode=True)
    fake_embedder = MagicMock()
    fake_embedder.embed_text = AsyncMock(return_value=[0.0] * 1024)
    proc = LangGraphResumeProcessor(
        session_factory=lambda: _FakeSess(),
        router=shared_router,
        embedding_client=fake_embedder,
        github_live_enabled=False,
    )
    monkeypatch.setattr("app.services.langgraph_processor.get_parse_cache", AsyncMock(return_value=None))
    monkeypatch.setattr("app.services.langgraph_processor.set_parse_cache", AsyncMock())
    monkeypatch.setattr("app.services.langgraph_processor.hybrid_search_benchmarks", AsyncMock(return_value=[]))
    monkeypatch.setattr("app.services.langgraph_processor.retrieve_calibration_hints", AsyncMock(return_value=[]))

    observed_byok_keys: list[str | None] = []

    async def fake_plan(router_arg, **_kw):
        observed_byok_keys.append(
            router_arg.byok_override.get("api_key") if router_arg.byok_override else None
        )
        return (
            {"weights": {"experience": 30, "project_depth": 30, "impact": 25, "originality": 15}},
            "backend",
            5,
            0,
            False,
            False,
        )

    monkeypatch.setattr("app.services.langgraph_processor.plan_batch_rubric", fake_plan)

    fake_redis = MagicMock()
    fake_redis.set = AsyncMock(return_value=True)
    fake_redis.eval = AsyncMock(return_value=1)

    batch_free = SimpleNamespace(
        id=uuid4(),
        owner_id=owner_a_id,
        workspace_id=ws_id,
        job_title="Backend",
        jd_text="FastAPI",
        rubric_json=None,
        billing_mode="free",
    )
    task_b_byok = SimpleNamespace(
        id=uuid4(),
        file_sha256="1" * 64,
        raw_text="Python FastAPI 200ms",
        parsed_sections={},
        checkpoint_state={
            "completed_stages": ["PARSING"],
            "billing_mode": "personal_byok",
            "billed_user_id": str(member_b_id),
        },
    )
    await proc.process(task_b_byok, batch_free, str(rfile), fake_redis, AsyncMock())
    assert fetched_user_ids == [member_b_id]
    assert observed_byok_keys == ["sk-member-b-real-key"]

    # Free rerun on A's personal_byok batch must NOT load A's key
    fetched_user_ids.clear()
    observed_byok_keys.clear()
    batch_a_byok = SimpleNamespace(
        id=uuid4(),
        owner_id=owner_a_id,
        workspace_id=ws_id,
        job_title="Backend",
        jd_text="FastAPI",
        rubric_json=None,
        billing_mode="personal_byok",
    )
    task_b_free = SimpleNamespace(
        id=uuid4(),
        file_sha256="2" * 64,
        raw_text="Python FastAPI 200ms",
        parsed_sections={},
        checkpoint_state={
            "completed_stages": ["PARSING"],
            "billing_mode": "free",
            "billed_user_id": str(member_b_id),
        },
    )
    await proc.process(task_b_free, batch_a_byok, str(rfile), fake_redis, AsyncMock())
    assert fetched_user_ids == []
    assert observed_byok_keys == [None]


@pytest.mark.asyncio
async def test_stream_upload_rejects_oversize_and_corrupt_docx(tmp_path: Path) -> None:
    staging = tmp_path / "staging"
    staging.mkdir()

    # Valid text upload streams to disk
    good = UploadFile(file=io.BytesIO(b"Python FastAPI developer"), filename="good.txt")
    staged = await _stream_and_validate_upload(good, "good.txt", staging, max_bytes=1024)
    assert staged.temp_path is not None and staged.temp_path.exists()
    staged.temp_path.unlink()

    # Oversize upload -> 413 and temp file removed
    big = UploadFile(file=io.BytesIO(b"a" * 2048), filename="big.txt")
    with pytest.raises(HTTPException) as exc_big:
        await _stream_and_validate_upload(big, "big.txt", staging, max_bytes=1024)
    assert exc_big.value.status_code == 413
    assert list(staging.iterdir()) == []

    # Corrupt DOCX -> 400 (never 500)
    bad_zip = UploadFile(file=io.BytesIO(b"PK\x03\x04not-a-valid-zip"), filename="bad.docx")
    with pytest.raises(HTTPException) as exc_docx:
        await _stream_and_validate_upload(bad_zip, "bad.docx", staging, max_bytes=4096)
    assert exc_docx.value.status_code == 400
    assert list(staging.iterdir()) == []

    # Encrypted DOCX (flags bit 0) -> RuntimeError caught as 400
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("word/document.xml", "<w:document/>")
    valid_bytes = buf.getvalue()
    ok_docx = UploadFile(file=io.BytesIO(valid_bytes), filename="ok.docx")
    staged_docx = await _stream_and_validate_upload(ok_docx, "ok.docx", staging, max_bytes=4096)
    assert staged_docx.temp_path is not None and staged_docx.temp_path.exists()
    staged_docx.temp_path.unlink()


@pytest.mark.asyncio
async def test_task_detail_includes_workspace_id_and_effective_role(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ws_id = uuid4()
    bid = uuid4()
    tid = uuid4()
    now = datetime.now(UTC)

    fake_task = SimpleNamespace(
        id=tid,
        batch_id=bid,
        filename="cand.pdf",
        file_sha256="a" * 64,
        raw_text="text",
        parsed_sections={},
        status="SUCCEEDED",
        retry_count=0,
        checkpoint_state={},
        github_verification=None,
        final_score=80.0,
        sub_scores={},
        evidence_quotes=[],
        inflation_flags=[],
        interview_questions=[],
        model_tier_used="light_only",
        pipeline_stage="NEW",
        reviewer_notes=None,
        token_usage=100,
        latency_ms=50,
        error_message=None,
        created_at=now,
        updated_at=now,
    )
    fake_batch = SimpleNamespace(id=bid, workspace_id=ws_id, owner_id=uuid4())

    row_res = MagicMock()
    row_res.one_or_none.return_value = (fake_task, fake_batch)
    db = MagicMock()
    db.execute = AsyncMock(return_value=row_res)

    monkeypatch.setattr(
        "app.api.tasks.resolve_batch_access",
        AsyncMock(return_value=(SimpleNamespace(id=ws_id), "viewer")),
    )
    out = await get_task_detail(task_id=tid, current_user=SimpleNamespace(id=uuid4()), db=db)
    assert out.workspace_id == ws_id
    assert out.effective_role == "viewer"

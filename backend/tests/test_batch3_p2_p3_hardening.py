import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.agent.graph import normalize_role_category
from app.api.auth import (
    ByokTestRequest,
    LoginRequest,
    PreferencesPatch,
    UpdateMeRequest,
    UpgradeGuestRequest,
    _normalize_default_weights,
    login,
    update_me,
    upgrade_guest_account,
)
from app.api.auth import (
    test_byok_connection as run_test_byok_connection,
)
from app.api.batches import _parse_custom_weights
from app.api.benchmarks import (
    MAX_BENCHMARKS_PERSONAL,
    BenchmarkImportRequest,
    BenchmarkItemIn,
    import_benchmarks,
)
from app.api.shares import _to_public_task
from app.api.templates import _normalize_weights as _normalize_template_weights
from app.api.workspaces import (
    WorkspaceByokPatch,
    WorkspaceByokTestRequest,
    WorkspaceJoinRequest,
    WorkspaceUpdateRequest,
    update_workspace,
)
from app.api.workspaces import (
    test_workspace_byok as run_test_workspace_byok,
)
from app.auth.deps import ActiveScope
from app.auth.security import encrypt_secret, validate_runtime_security
from app.db.models import ScreeningBatch
from app.main import SecurityHeadersMiddleware
from app.worker import ResumeWorker


class _ScalarResult:
    def __init__(self, value):
        self._value = value

    def scalar_one_or_none(self):
        return self._value

    def scalar_one(self):
        return self._value

    def scalars(self):
        return self

    def all(self):
        return self._value if isinstance(self._value, list) else []


def _dummy_request():
    return SimpleNamespace(
        client=SimpleNamespace(host="127.0.0.1"),
        headers={},
        url=SimpleNamespace(path="/api/v1/test"),
    )


def test_byok_base_url_mismatch_blocks_key_exfiltration_on_test_and_patch():
    saved_enc = encrypt_secret("sk-real-secret-key-1234567890")
    user = SimpleNamespace(
        id=uuid4(),
        role="user",
        name="Alice",
        email="alice@example.com",
        password_hash="hash",
        token_version=1,
        preferences_json={
            "byok_enabled": True,
            "byok_base_url": "https://api.openai.com/v1",
            "byok_model": "gpt-4o-mini",
            "byok_api_key_enc": saved_enc,
        },
        created_at=datetime.now(UTC),
    )

    with (
        patch("app.api.auth.enforce_rate_limit", new=AsyncMock()),
        pytest.raises(HTTPException) as exc_info,
    ):
        asyncio.run(
            run_test_byok_connection(
                ByokTestRequest(base_url="https://attacker.example/v1"),
                _dummy_request(),
                user,
            )
        )
    assert exc_info.value.status_code == 400
    assert "Enter your API key again" in str(exc_info.value.detail)

    db = AsyncMock()
    with (
        patch("app.api.auth.enforce_rate_limit", new=AsyncMock()),
        pytest.raises(HTTPException) as patch_exc,
    ):
        asyncio.run(
            update_me(
                UpdateMeRequest(
                    preferences=PreferencesPatch(byok_base_url="https://attacker.example/v1")
                ),
                _dummy_request(),
                user,
                db,
            )
        )
    assert patch_exc.value.status_code == 400
    assert "Re-enter your API key" in str(patch_exc.value.detail)

    ws = SimpleNamespace(
        id=uuid4(),
        name="Team",
        description=None,
        byok_preferences_json={
            "byok_enabled": True,
            "byok_base_url": "https://api.openai.com/v1",
            "byok_model": "gpt-4o-mini",
            "byok_api_key_enc": saved_enc,
        },
    )
    member = SimpleNamespace(role="owner")
    with (
        patch("app.api.workspaces.enforce_rate_limit", new=AsyncMock()),
        patch(
            "app.api.workspaces._require_membership",
            new=AsyncMock(return_value=(ws, member)),
        ),
        pytest.raises(HTTPException) as ws_test_exc,
    ):
        asyncio.run(
            run_test_workspace_byok(
                ws.id,
                WorkspaceByokTestRequest(base_url="https://attacker.example/v1"),
                _dummy_request(),
                user,
                db,
            )
        )
    assert ws_test_exc.value.status_code == 400
    assert "Enter your API key again" in str(ws_test_exc.value.detail)

    with (
        patch(
            "app.api.workspaces._require_membership",
            new=AsyncMock(return_value=(ws, member)),
        ),
        pytest.raises(HTTPException) as ws_patch_exc,
    ):
        asyncio.run(
            update_workspace(
                ws.id,
                WorkspaceUpdateRequest(
                    byok=WorkspaceByokPatch(byok_base_url="https://attacker.example/v1")
                ),
                user,
                db,
            )
        )
    assert ws_patch_exc.value.status_code == 400
    assert "Re-enter your API key" in str(ws_patch_exc.value.detail)


def test_login_calls_constant_time_verify_even_when_user_missing():
    db = AsyncMock()
    db.execute = AsyncMock(return_value=_ScalarResult(None))
    verify_mock = MagicMock(return_value=False)

    with (
        patch("app.api.auth.enforce_rate_limit", new=AsyncMock()),
        patch("app.api.auth.verify_password_constant_time", verify_mock),
        pytest.raises(HTTPException) as exc_info,
    ):
        asyncio.run(
            login(
                LoginRequest(email="nobody@example.com", password="secret"),
                _dummy_request(),
                db,
            )
        )
    assert exc_info.value.status_code == 401
    verify_mock.assert_called_once_with("secret", None)


def test_upgrade_guest_account_increments_token_version():
    guest = SimpleNamespace(
        id=uuid4(),
        email=None,
        name="Guest",
        password_hash=None,
        role="guest",
        token_version=1,
        preferences_json={},
        created_at=datetime.now(UTC),
    )
    db = AsyncMock()
    db.execute = AsyncMock(return_value=_ScalarResult(None))
    db.commit = AsyncMock()
    db.refresh = AsyncMock()

    with (
        patch("app.api.auth.enforce_rate_limit", new=AsyncMock()),
        patch("app.api.auth.hash_password", return_value="hashed"),
        patch("app.api.auth._build_user_profile", new=AsyncMock(return_value=SimpleNamespace(
            id=guest.id,
            email="new@example.com",
            name="Guest",
            role="user",
            preferences={},
            quota={},
            access_token=None,
            created_at=guest.created_at,
        ))),
        patch("app.api.auth.create_access_token", return_value="jwt-v2") as tok_mock,
        patch("app.api.auth.AuthTokenResponse", side_effect=lambda **kw: SimpleNamespace(**kw)),
    ):
        res = asyncio.run(
            upgrade_guest_account(
                UpgradeGuestRequest(email="new@example.com", password="password123"),
                _dummy_request(),
                guest,
                db,
            )
        )
    assert res.access_token == "jwt-v2"
    assert guest.token_version == 2
    assert tok_mock.call_args.kwargs["token_version"] == 2


def test_public_share_strips_memory_hints_and_rag_snippets():
    task = SimpleNamespace(
        id=uuid4(),
        filename="alice.pdf",
        status="SUCCEEDED",
        final_score=88.5,
        sub_scores={"experience": 25},
        evidence_quotes=[],
        inflation_flags=[],
        interview_questions=[],
        github_verification={},
        parsed_sections={"skills": ["Python"], "header": "alice@secret.test"},
        checkpoint_state={
            "degraded": True,
            "cache_hit": False,
            "trace": {
                "role_category": "backend",
                "memory_hints": [{"reason": "PRIVATE HR NOTE"}],
                "rag_hits": [
                    {
                        "tier_label": "S",
                        "role_category": "backend",
                        "section_type": "experience",
                        "rrf_score": 0.03,
                        "rerank_score": 0.91,
                        "snippet": "INTERNAL BENCHMARK TEXT",
                    }
                ],
                "timings_ms": {"total": 120},
            },
        },
        model_tier_used="tier1",
        pipeline_stage="NEW",
        token_usage=100,
        latency_ms=120,
    )
    out = _to_public_task(task)
    assert out.checkpoint_state is not None
    assert out.checkpoint_state["degraded"] is True
    trace = out.checkpoint_state["trace"]
    assert "memory_hints" not in trace
    assert trace["rag_hits"] == [
        {
            "tier_label": "S",
            "role_category": "backend",
            "section_type": "experience",
            "rrf_score": 0.03,
            "rerank_score": 0.91,
        }
    ]


@pytest.mark.parametrize("bad_val", [float("nan"), float("inf"), float("-inf"), 0, -5])
def test_non_finite_weights_rejected_across_endpoints(bad_val):
    raw = {
        "experience": bad_val,
        "project_depth": 30,
        "impact": 25,
        "originality": 15,
    }
    with pytest.raises(HTTPException) as auth_exc:
        _normalize_default_weights(raw)
    assert auth_exc.value.status_code == 400

    with pytest.raises(HTTPException) as tpl_exc:
        _normalize_template_weights(raw)
    assert tpl_exc.value.status_code == 400

    import json

    payload = json.dumps(raw)
    with pytest.raises(HTTPException) as batch_exc:
        _parse_custom_weights(payload)
    assert batch_exc.value.status_code == 400


def test_workspace_join_accepts_long_url():
    long_url = (
        "https://hirepilot-preview-git-feature-branch-org.vercel.app/join/"
        + "a" * 80
    )
    req = WorkspaceJoinRequest(code=long_url)
    assert req.code == long_url


def test_benchmarks_import_blocks_guests_and_enforces_cap():
    payload = BenchmarkImportRequest(
        items=[
            BenchmarkItemIn(
                role_category="backend",
                section_type="experience",
                tier_label="S",
                content="Built distributed async ingestion pipelines with strong SLA guarantees.",
            )
        ]
    )
    guest_scope = ActiveScope(
        user=SimpleNamespace(id=uuid4(), role="guest"),
        workspace=None,
        role="owner",
    )
    db = AsyncMock()
    with pytest.raises(HTTPException) as guest_exc:
        asyncio.run(import_benchmarks(payload, _dummy_request(), guest_scope, db))
    assert guest_exc.value.status_code == 403

    user_scope = ActiveScope(
        user=SimpleNamespace(id=uuid4(), role="user"),
        workspace=None,
        role="owner",
    )
    db.execute = AsyncMock(return_value=_ScalarResult(MAX_BENCHMARKS_PERSONAL))
    with (
        patch("app.api.benchmarks.enforce_rate_limit", new=AsyncMock()),
        pytest.raises(HTTPException) as cap_exc,
    ):
        asyncio.run(import_benchmarks(payload, _dummy_request(), user_scope, db))
    assert cap_exc.value.status_code == 400
    assert "limit exceeded" in str(cap_exc.value.detail)


def test_security_headers_middleware_sets_csp_for_task_file():
    async def dummy_app(_scope, _receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    mw = SecurityHeadersMiddleware(
        dummy_app,
        is_production=True,
        frame_ancestors=["https://app.example.com"],
    )

    async def capture(path: str) -> dict[bytes, bytes]:
        sent = []

        async def send(msg):
            sent.append(msg)

        await mw({"type": "http", "path": path}, AsyncMock(), send)
        return dict(sent[0]["headers"])

    file_headers = asyncio.run(capture("/api/v1/tasks/123/file"))
    assert b"content-security-policy" in file_headers
    assert file_headers[b"content-security-policy"] == b"frame-ancestors 'self' https://app.example.com"
    assert b"x-frame-options" not in file_headers

    api_headers = asyncio.run(capture("/api/v1/batches"))
    assert api_headers[b"x-frame-options"] == b"DENY"


def test_validate_runtime_security_case_insensitive_and_byok_key_length():
    weak_settings = SimpleNamespace(
        app_env="PRODUCTION",
        auth_secret_key="a" * 40,
        byok_encryption_key="too-short",
    )
    with (
        patch("app.auth.security.get_settings", return_value=weak_settings),
        pytest.raises(RuntimeError, match="BYOK_ENCRYPTION_KEY"),
    ):
        validate_runtime_security()

    strong_settings = SimpleNamespace(
        app_env="PRODUCTION",
        auth_secret_key="a" * 40,
        byok_encryption_key="b" * 40,
    )
    with patch("app.auth.security.get_settings", return_value=strong_settings):
        validate_runtime_security()


def test_worker_cancels_owner_task_when_lease_renewal_errors_past_ttl():
    async def _run():
        redis = AsyncMock()
        redis.eval = AsyncMock(side_effect=RuntimeError("redis down"))
        worker = ResumeWorker(redis=redis, session_factory=MagicMock(), task_lock_ms=1000)

        async def long_job():
            await asyncio.sleep(10)

        owner = asyncio.create_task(long_job())
        await asyncio.wait_for(
            worker._renew_task_lock_loop("hirepilot:lock:task:abc", owner_task=owner),
            timeout=3.0,
        )
        await asyncio.sleep(0)
        assert owner.cancelled()

    asyncio.run(_run())


def test_worker_sweeper_recovers_stuck_mid_stage_task_without_lock():
    async def _run():
        stuck_task = SimpleNamespace(
            id=uuid4(),
            batch_id=uuid4(),
            filename="stuck.pdf",
            status="ANALYZING",
            updated_at=datetime.now(UTC) - timedelta(minutes=10),
        )
        session = AsyncMock()
        session.execute = AsyncMock(return_value=_ScalarResult([stuck_task]))
        cm = AsyncMock()
        cm.__aenter__.return_value = session
        cm.__aexit__.return_value = False

        redis = AsyncMock()
        redis.exists = AsyncMock(return_value=0)
        worker = ResumeWorker(redis=redis, session_factory=lambda: cm)

        with (
            patch.object(worker, "ensure_group", new=AsyncMock()),
            patch("app.worker.enqueue_task", new=AsyncMock()) as enq_mock,
        ):
            requeued = await worker.sweep_orphan_pending_once(min_age_seconds=60.0)

        assert requeued == 1
        enq_mock.assert_awaited_once()
        # Mid-stage recovery checks lock key, NOT dedup key
        checked_keys = [c.args[0] for c in redis.exists.call_args_list]
        assert any("lock:task:" in k for k in checked_keys)
        assert not any("enqueued:" in k for k in checked_keys)

    asyncio.run(_run())


def test_ci_regressions_jsonb_none_as_null_and_snake_case_role_norm():
    assert ScreeningBatch.__table__.c.rubric_json.type.none_as_null is True
    assert normalize_role_category("agent_p4_ab12") == "agent"
    assert normalize_role_category("fullstack_engineer") == "fullstack"

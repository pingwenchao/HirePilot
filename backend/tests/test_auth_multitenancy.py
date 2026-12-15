"""Unit & security tests for multi-tenant Auth, IDOR prevention, Quotas, Templates, Shares, and BYOK."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.auth.deps import extract_user_byok_override, get_current_user
from app.auth.security import (
    SecretDecryptError,
    TokenError,
    create_access_token,
    create_resource_token,
    decode_token,
    decrypt_secret,
    encrypt_secret,
    hash_password,
    mask_api_key,
    verify_password,
)
from app.config import Settings
from app.db.session import get_db
from app.main import create_app
from app.queue.streams import parse_cache_key
from app.router.model_router import TieredModelRouter


def test_password_scrypt_jwt_and_byok_secret_encryption() -> None:
    hashed = hash_password("S3cur3P@ss!")
    assert hashed.startswith("scrypt$")
    assert verify_password("S3cur3P@ss!", hashed) is True
    assert verify_password("wrong", hashed) is False
    assert verify_password("anything", None) is False

    uid = uuid4()
    tok = create_access_token(uid, "user", ttl_hours=1)
    claims = decode_token(tok)
    assert claims["sub"] == str(uid)
    assert claims["scope"] == "access"

    res_id = uuid4()
    rtok = create_resource_token(uid, "task", res_id, ttl_seconds=120)
    rclaims = decode_token(rtok)
    assert rclaims["scope"] == "resource"
    assert rclaims["rtype"] == "task"
    assert rclaims["rid"] == str(res_id)

    with pytest.raises(TokenError):
        decode_token(tok + "tampered")

    secret_plain = "sk-my-secret-openai-key-9876"
    enc = encrypt_secret(secret_plain)
    assert enc.startswith("enc1$")
    assert secret_plain not in enc
    assert decrypt_secret(enc) == secret_plain
    assert mask_api_key(secret_plain) == "sk-••••9876"

    with pytest.raises(SecretDecryptError):
        decrypt_secret(enc[:-2] + "XX")


@pytest.mark.asyncio
async def test_unauthenticated_requests_are_rejected_with_401() -> None:
    app = create_app()
    fake_db = MagicMock()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for method, url in [
            ("GET", "/api/v1/batches"),
            ("GET", "/api/v1/tasks"),
            ("GET", "/api/v1/benchmarks"),
            ("GET", "/api/v1/memory"),
            ("GET", "/api/v1/templates"),
            ("GET", "/api/v1/shares"),
            ("GET", "/api/v1/system/metrics"),
            ("GET", "/api/v1/auth/me"),
        ]:
            resp = await client.request(method, url)
            assert resp.status_code == 401, f"{method} {url} returned {resp.status_code}"


@pytest.mark.asyncio
async def test_auth_register_login_guest_upgrade_and_byok_preferences(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.api.auth.enforce_rate_limit", AsyncMock())
    monkeypatch.setattr(
        "app.mcp_tools.ssrf._async_dns_resolve",
        AsyncMock(return_value=["93.184.216.34"]),
    )

    users_by_id: dict = {}
    users_by_email: dict[str, object] = {}

    class _ExecRes:
        def __init__(self, scalar_val=None) -> None:
            self._scalar = scalar_val

        def scalar_one_or_none(self):
            return self._scalar

        def scalar_one(self):
            return self._scalar

    async def fake_execute(stmt):
        sql_txt = str(stmt)
        if "count(" in sql_txt.lower():
            return _ExecRes(0)
        for email_val, u_obj in users_by_email.items():
            # Simple email lookup mock via compile params when available
            compiled = stmt.compile()
            if email_val in compiled.params.values():
                return _ExecRes(u_obj)
        return _ExecRes(None)

    def fake_add(obj):
        if not getattr(obj, "id", None):
            obj.id = uuid4()
        if not getattr(obj, "created_at", None):
            obj.created_at = datetime.now(UTC)
        if not getattr(obj, "updated_at", None):
            obj.updated_at = datetime.now(UTC)
        users_by_id[obj.id] = obj
        if getattr(obj, "email", None):
            users_by_email[obj.email] = obj

    async def fake_commit():
        for u in list(users_by_id.values()):
            if u.email:
                users_by_email[u.email] = u

    fake_db = MagicMock()
    fake_db.execute = fake_execute
    fake_db.add = fake_add
    fake_db.commit = fake_commit
    fake_db.refresh = AsyncMock()
    fake_db.get = AsyncMock(side_effect=lambda _cls, uid: users_by_id.get(uid))

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Guest sandbox
        guest_resp = await client.post("/api/v1/auth/guest", json={"locale": "zh"})
        assert guest_resp.status_code == 201
        guest_data = guest_resp.json()
        guest_token = guest_data["access_token"]
        guest_id = guest_data["user"]["id"]
        assert guest_data["user"]["role"] == "guest"

        # 2. Upgrade guest -> full user keeping same ID
        up_resp = await client.post(
            "/api/v1/auth/upgrade",
            headers={"Authorization": f"Bearer {guest_token}"},
            json={"email": "Alice@Example.com", "password": "password123", "name": "Alice"},
        )
        assert up_resp.status_code == 200
        up_data = up_resp.json()
        assert up_data["user"]["id"] == guest_id
        assert up_data["user"]["email"] == "alice@example.com"
        assert up_data["user"]["role"] == "user"
        user_token = up_data["access_token"]

        # 3. Duplicate registration returns 409
        dup_resp = await client.post(
            "/api/v1/auth/register",
            json={"email": "alice@example.com", "password": "password123", "name": "Dup"},
        )
        assert dup_resp.status_code == 409

        # 4. Login wrong vs right password
        bad_login = await client.post(
            "/api/v1/auth/login",
            json={"email": "alice@example.com", "password": "wrong"},
        )
        assert bad_login.status_code == 401
        ok_login = await client.post(
            "/api/v1/auth/login",
            json={"email": "alice@example.com", "password": "password123"},
        )
        assert ok_login.status_code == 200

        # 5. Update BYOK preferences & verify secret is encrypted and masked
        patch_resp = await client.patch(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {user_token}"},
            json={
                "preferences": {
                    "byok_enabled": True,
                    "byok_base_url": "https://api.openai.com/v1",
                    "byok_model": "gpt-4o-mini",
                    "byok_api_key": "sk-live-secret-abcd",
                }
            },
        )
        assert patch_resp.status_code == 200
        prefs_out = patch_resp.json()["preferences"]
        assert prefs_out["byok_enabled"] is True
        assert prefs_out["byok_has_key"] is True
        assert prefs_out["byok_key_hint"] == "sk-••••abcd"
        assert "sk-live-secret-abcd" not in patch_resp.text

        # Verify backend BYOK decryption works for the saved user row
        stored_user = next(iter(users_by_id.values()))
        decrypted = extract_user_byok_override(stored_user)
        assert decrypted is not None
        assert decrypted["api_key"] == "sk-live-secret-abcd"
        assert decrypted["model"] == "gpt-4o-mini"


@pytest.mark.asyncio
async def test_idor_isolation_and_system_benchmark_protection() -> None:
    owner_a = uuid4()
    owner_b = uuid4()
    user_b = SimpleNamespace(id=owner_b, role="user", preferences_json=None)

    batch_a_id = uuid4()
    batch_a = SimpleNamespace(id=batch_a_id, owner_id=owner_a, job_title="A Batch")
    mem_a_id = uuid4()
    mem_a = SimpleNamespace(id=mem_a_id, owner_id=owner_a)
    sys_bench_id = uuid4()
    sys_bench = SimpleNamespace(id=sys_bench_id, owner_id=None)

    async def fake_get(model, obj_id):
        if obj_id == batch_a_id:
            return batch_a
        if obj_id == mem_a_id:
            return mem_a
        if obj_id == sys_bench_id:
            return sys_bench
        if obj_id == owner_b:
            return user_b
        return None

    empty_res = MagicMock()
    empty_res.one_or_none.return_value = None
    empty_res.scalar_one_or_none.return_value = None

    fake_db = MagicMock()
    fake_db.get = AsyncMock(side_effect=fake_get)
    fake_db.execute = AsyncMock(return_value=empty_res)

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: user_b

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # User B accessing User A's batch/task/memory/template -> 404
        assert (await client.get(f"/api/v1/batches/{batch_a_id}")).status_code == 404
        assert (await client.delete(f"/api/v1/batches/{batch_a_id}")).status_code == 404
        assert (await client.get(f"/api/v1/tasks/{uuid4()}")).status_code == 404
        assert (await client.delete(f"/api/v1/memory/{mem_a_id}")).status_code == 404
        assert (await client.delete(f"/api/v1/templates/{uuid4()}")).status_code == 404

        # Deleting system benchmark (owner_id is None) -> 403
        assert (await client.delete(f"/api/v1/benchmarks/{sys_bench_id}")).status_code == 403

    # Resource token minted for Batch A must NOT allow accessing Batch B or Task A -> 401
    app.dependency_overrides.pop(get_current_user, None)
    scoped_token = create_resource_token(owner_a, "batch", batch_a_id)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        wrong_task = await client.get(f"/api/v1/tasks/{uuid4()}/file?token={scoped_token}")
        assert wrong_task.status_code == 401


@pytest.mark.asyncio
async def test_guest_quota_enforces_max_files_and_max_batches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_settings = Settings(guest_max_batches=3, guest_max_files_per_batch=2)
    monkeypatch.setattr("app.auth.deps.get_settings", lambda: test_settings)

    guest_user = SimpleNamespace(id=uuid4(), role="guest", preferences_json=None)
    cnt_res = MagicMock()
    cnt_res.scalar_one.return_value = 3  # Already at guest limit

    fake_db = MagicMock()
    fake_db.execute = AsyncMock(return_value=cnt_res)

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: guest_user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Demo has 4 files > guest_max_files_per_batch(2) -> 403
        too_many_files = await client.post("/api/v1/batches/demo?lang=en")
        assert too_many_files.status_code == 403

        # 1 file but already has 3 batches -> 403
        too_many_batches = await client.post(
            "/api/v1/batches",
            data={"job_title": "AI", "jd_text": "Python"},
            files=[("files", ("r.txt", b"Python FastAPI", "text/plain"))],
        )
        assert too_many_batches.status_code == 403


@pytest.mark.asyncio
async def test_public_read_only_share_link_and_expiration() -> None:
    owner_id = uuid4()
    batch_id = uuid4()
    now = datetime.now(UTC)

    fake_batch = SimpleNamespace(
        id=batch_id,
        owner_id=owner_id,
        job_title="AI Full-Stack Engineer",
        jd_text="Python LangGraph",
        rubric_json=None,
        status="COMPLETED",
        total_files=1,
        completed_files=1,
        failed_files=0,
        created_at=now,
    )
    fake_task = SimpleNamespace(
        id=uuid4(),
        batch_id=batch_id,
        filename="chen_lin.pdf",
        status="SUCCEEDED",
        final_score=91.0,
        sub_scores={"experience": 27, "project_depth": 28, "impact": 23, "originality": 13},
        evidence_quotes=[{"quote": "Built LangGraph"}],
        inflation_flags=[],
        interview_questions=["How does XAUTOCLAIM work?"],
        github_verification={"verified": True},
        parsed_sections={"skills": ["Python"]},
        checkpoint_state={"cache_hit": True, "trace": {"planner_cached": True}},
        model_tier_used="light_plus_frontier",
        pipeline_stage="SHORTLISTED",
        reviewer_notes="PRIVATE INTERNAL NOTE",
        token_usage=1200,
        latency_ms=800,
    )
    active_share = SimpleNamespace(
        id=uuid4(),
        token="valid_share_tok",
        owner_id=owner_id,
        batch_id=batch_id,
        task_id=None,
        expires_at=now + timedelta(days=7),
        revoked=False,
        created_at=now,
    )
    expired_share = SimpleNamespace(
        id=uuid4(),
        token="expired_share_tok",
        owner_id=owner_id,
        batch_id=batch_id,
        task_id=None,
        expires_at=now - timedelta(hours=1),
        revoked=False,
        created_at=now - timedelta(days=2),
    )

    res_active = MagicMock()
    res_active.scalar_one_or_none.return_value = active_share
    res_tasks = MagicMock()
    res_tasks.scalars.return_value.all.return_value = [fake_task]
    res_expired = MagicMock()
    res_expired.scalar_one_or_none.return_value = expired_share

    fake_db = MagicMock()
    fake_db.get = AsyncMock(return_value=fake_batch)
    fake_db.execute = AsyncMock(side_effect=[res_active, res_tasks, res_expired])

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Unauthenticated public access succeeds and strips reviewer_notes!
        pub_resp = await client.get("/api/v1/public/shares/valid_share_tok")
        assert pub_resp.status_code == 200
        body = pub_resp.json()
        assert body["kind"] == "batch"
        assert body["batch"]["tasks"][0]["filename"] == "chen_lin.pdf"
        assert "PRIVATE INTERNAL NOTE" not in pub_resp.text

        # Expired link -> 404
        exp_resp = await client.get("/api/v1/public/shares/expired_share_tok")
        assert exp_resp.status_code == 404


def test_tenant_parse_cache_isolation_and_byok_router_override() -> None:
    assert parse_cache_key("abc123", owner_id="user-1") != parse_cache_key(
        "abc123", owner_id="user-2"
    )
    router = TieredModelRouter(
        mock_mode=True,
        byok_override={
            "base_url": "https://api.example.com/v1",
            "api_key": "sk-custom-key",
            "model": "custom-model",
        },
    )
    assert router.mock_mode is False


@pytest.mark.asyncio
async def test_free_quota_enforcement_and_byok_unlock(
    tmp_path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_settings = Settings(
        upload_dir=str(tmp_path / "uploads"),
        user_max_batches=10,
        user_free_max_files_per_batch=10,
        user_free_resumes=5,
        user_free_ai_calls=2,
        byok_max_batches=200,
        max_batch_files=50,
    )
    monkeypatch.setattr("app.auth.deps.get_settings", lambda: test_settings)
    monkeypatch.setattr("app.api.batches.get_settings", lambda: test_settings)

    fake_redis = AsyncMock()
    fake_redis.get = AsyncMock(return_value=None)
    monkeypatch.setattr("app.api.batches.get_redis", lambda: fake_redis)
    monkeypatch.setattr("app.api.batches.ensure_consumer_group", AsyncMock())
    monkeypatch.setattr("app.api.batches.enqueue_task", AsyncMock())

    # User deleted all prior batches (batches_used == 0), but already consumed 4/5 free resumes!
    user = SimpleNamespace(
        id=uuid4(),
        role="user",
        free_resumes_used=4,
        free_ai_calls_used=2,
        preferences_json={},
    )
    cnt_res = MagicMock()
    cnt_res.scalar_one.return_value = 0
    upd_res = MagicMock()
    upd_res.scalar_one_or_none.return_value = 5

    fake_db = MagicMock()
    fake_db.execute = AsyncMock(side_effect=[cnt_res, cnt_res, upd_res, cnt_res, cnt_res])
    fake_db.add = MagicMock()
    fake_db.commit = AsyncMock()
    fake_db.rollback = AsyncMock()

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Uploading 2 files needs 2 slots (4+2 > 5) -> 402 QUOTA_EXCEEDED even though batches_used == 0
        resp_over = await client.post(
            "/api/v1/batches",
            data={"job_title": "AI", "jd_text": "Python FastAPI"},
            files=[
                ("files", ("r1.txt", b"Resume 1", "text/plain")),
                ("files", ("r2.txt", b"Resume 2", "text/plain")),
            ],
        )
        assert resp_over.status_code == 402
        detail = resp_over.json()["detail"]
        assert detail["code"] == "QUOTA_EXCEEDED"
        assert detail["action"] == "connect_byok"
        assert detail["quota_type"] == "free_resumes"

        # 2. Uploading 1 file consumes the last free slot (4 -> 5) -> 202
        resp_one = await client.post(
            "/api/v1/batches",
            data={"job_title": "AI", "jd_text": "Python FastAPI"},
            files=[("files", ("r1.txt", b"Resume 1", "text/plain"))],
        )
        assert resp_one.status_code == 202
        assert user.free_resumes_used == 5

        # 3. Any further batch while on free tier -> 402
        resp_exhausted = await client.post(
            "/api/v1/batches",
            data={"job_title": "AI", "jd_text": "Python FastAPI"},
            files=[("files", ("r3.txt", b"Resume 3", "text/plain"))],
        )
        assert resp_exhausted.status_code == 402

        # 4. Enabling BYOK unlocks unlimited resumes & expanded limits -> 202
        user.preferences_json = {
            "byok_enabled": True,
            "byok_base_url": "https://api.openai.com/v1",
            "byok_model": "gpt-4o-mini",
            "byok_api_key_enc": encrypt_secret("sk-user-own-key-1234"),
            "byok_key_hint": "sk-••••1234",
        }
        resp_unlocked = await client.post(
            "/api/v1/batches",
            data={"job_title": "AI", "jd_text": "Python FastAPI"},
            files=[
                ("files", ("r4.txt", b"Resume 4", "text/plain")),
                ("files", ("r5.txt", b"Resume 5", "text/plain")),
            ],
        )
        assert resp_unlocked.status_code == 202
        # Free resume counter was NOT incremented after BYOK unlock
        assert user.free_resumes_used == 5


@pytest.mark.asyncio
async def test_free_ai_call_quota_on_copilot_and_compare() -> None:
    owner_id = uuid4()
    batch_id = uuid4()
    task_id = uuid4()
    t2_id = uuid4()

    user = SimpleNamespace(
        id=owner_id,
        role="guest",
        free_resumes_used=0,
        free_ai_calls_used=5,  # Already reached guest limit (5)
        preferences_json={},
    )
    fake_batch = SimpleNamespace(id=batch_id, owner_id=owner_id, job_title="AI Engineer")
    fake_task = SimpleNamespace(
        id=task_id,
        batch_id=batch_id,
        filename="a.pdf",
        final_score=88.0,
        sub_scores={},
        parsed_sections=None,
        raw_text="",
        inflation_flags=[],
        evidence_quotes=[],
        interview_questions=[],
    )
    fake_task2 = SimpleNamespace(
        id=t2_id,
        batch_id=batch_id,
        filename="b.pdf",
        final_score=82.0,
        sub_scores={},
        parsed_sections=None,
        raw_text="",
        inflation_flags=[],
        evidence_quotes=[],
        interview_questions=[],
    )

    pair_res = MagicMock()
    pair_res.one_or_none.return_value = (fake_task, fake_batch)
    compare_scalars = MagicMock()
    compare_scalars.all.return_value = [fake_task, fake_task2]
    compare_res = MagicMock()
    compare_res.scalars.return_value = compare_scalars

    fake_db = MagicMock()
    fake_db.get = AsyncMock(return_value=fake_batch)
    fake_db.execute = AsyncMock(side_effect=[pair_res, compare_res])
    fake_db.commit = AsyncMock()

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        copilot_resp = await client.post(
            f"/api/v1/tasks/{task_id}/copilot",
            json={"focus": "Redis Streams", "locale": "en"},
        )
        assert copilot_resp.status_code == 402
        assert copilot_resp.json()["detail"]["quota_type"] == "free_ai_calls"

        compare_resp = await client.post(
            f"/api/v1/batches/{batch_id}/compare",
            json={"task_ids": [str(task_id), str(t2_id)], "locale": "en"},
        )
        assert compare_resp.status_code == 402
        assert compare_resp.json()["detail"]["action"] == "connect_byok"


@pytest.mark.asyncio
async def test_byok_ssrf_validation_and_live_connection_test(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.api.auth.enforce_rate_limit", AsyncMock())

    async def fake_validate_url(url: str) -> str:
        from app.mcp_tools.ssrf import validate_public_api_base_url_async

        return await validate_public_api_base_url_async(
            url,
            resolver=lambda _host, _port: ["93.184.216.34"],
        )

    async def fake_validate_target(url: str):
        from app.mcp_tools.ssrf import validate_public_api_base_url_target_async

        return await validate_public_api_base_url_target_async(
            url,
            resolver=lambda _host, _port: ["93.184.216.34"],
        )

    monkeypatch.setattr("app.api.auth.validate_public_api_base_url_async", fake_validate_url)
    monkeypatch.setattr("app.api.auth.validate_public_api_base_url_target_async", fake_validate_target)

    class _FakeCompletions:
        async def create(self, **_kwargs):
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="OK"))])

    class _FakeOpenAI:
        def __init__(self, **_kwargs) -> None:
            self.chat = SimpleNamespace(completions=_FakeCompletions())

        async def close(self) -> None:
            return None

    monkeypatch.setattr("app.api.auth.AsyncOpenAI", _FakeOpenAI)

    user = SimpleNamespace(
        id=uuid4(),
        email="dev@example.com",
        name="Dev",
        role="user",
        password_hash=None,
        free_resumes_used=0,
        free_ai_calls_used=0,
        preferences_json={},
        created_at=datetime.now(UTC),
    )
    cnt_res = MagicMock()
    cnt_res.scalar_one.return_value = 0
    fake_db = MagicMock()
    fake_db.execute = AsyncMock(return_value=cnt_res)
    fake_db.commit = AsyncMock()
    fake_db.refresh = AsyncMock()

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for bad_url in [
            "http://api.openai.com/v1",
            "https://127.0.0.1/v1",
            "https://169.254.169.254/latest",
            "https://metadata.google.internal/v1",
        ]:
            bad_patch = await client.patch(
                "/api/v1/auth/me",
                json={"preferences": {"byok_base_url": bad_url}},
            )
            assert bad_patch.status_code == 400, f"{bad_url} should be rejected"

            bad_test = await client.post(
                "/api/v1/auth/byok/test",
                json={"base_url": bad_url, "model": "gpt-4o-mini", "api_key": "sk-test-1234"},
            )
            assert bad_test.status_code == 400, f"{bad_url} test should be rejected"

        ok_test = await client.post(
            "/api/v1/auth/byok/test",
            json={
                "base_url": "https://api.openai.com/v1",
                "model": "gpt-4o-mini",
                "api_key": "sk-test-1234",
            },
        )
        assert ok_test.status_code == 200
        body = ok_test.json()
        assert body["ok"] is True
        assert body["model"] == "gpt-4o-mini"
        assert body["latency_ms"] >= 1

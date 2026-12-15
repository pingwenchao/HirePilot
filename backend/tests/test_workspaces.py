"""Unit & security tests for Team Workspaces, 3-tier RBAC, Invites, Team BYOK, and Comments."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.auth.deps import get_current_user, get_user_quota, resolve_effective_byok_override
from app.auth.security import encrypt_secret
from app.config import Settings
from app.db.session import get_db
from app.main import create_app
from app.queue.streams import parse_cache_key


@pytest.mark.asyncio
async def test_guest_and_workspace_creation_limits() -> None:
    guest_user = SimpleNamespace(
        id=uuid4(),
        role="guest",
        free_resumes_used=0,
        free_ai_calls_used=0,
        preferences_json={},
    )
    free_user = SimpleNamespace(
        id=uuid4(),
        role="user",
        free_resumes_used=0,
        free_ai_calls_used=0,
        preferences_json={},
    )
    byok_user = SimpleNamespace(
        id=uuid4(),
        role="user",
        free_resumes_used=0,
        free_ai_calls_used=0,
        preferences_json={
            "byok_enabled": True,
            "byok_base_url": "https://api.openai.com/v1",
            "byok_model": "gpt-4o-mini",
            "byok_api_key_enc": encrypt_secret("sk-byok-secret-1234"),
        },
    )

    assert get_user_quota(guest_user)["max_workspaces"] == 0
    assert get_user_quota(free_user)["max_workspaces"] == 3
    assert get_user_quota(byok_user)["max_workspaces"] == 20

    cnt_at_limit = MagicMock()
    cnt_at_limit.scalar_one.return_value = 3

    fake_db = MagicMock()
    fake_db.execute = AsyncMock(return_value=cnt_at_limit)

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    # Guest rejected with 403 GUEST_UPGRADE_REQUIRED
    app.dependency_overrides[get_current_user] = lambda: guest_user
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r_guest = await client.post("/api/v1/workspaces", json={"name": "AI Team"})
        assert r_guest.status_code == 403
        assert r_guest.json()["detail"]["code"] == "GUEST_UPGRADE_REQUIRED"

        r_join = await client.post("/api/v1/workspaces/join", json={"code": "abc12345"})
        assert r_join.status_code == 403
        assert r_join.json()["detail"]["code"] == "GUEST_UPGRADE_REQUIRED"

    # Free user at 3 owned workspaces -> 402 QUOTA_EXCEEDED connect_byok
    app.dependency_overrides[get_current_user] = lambda: free_user
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r_free = await client.post("/api/v1/workspaces", json={"name": "4th Team"})
        assert r_free.status_code == 402
        assert r_free.json()["detail"]["code"] == "QUOTA_EXCEEDED"
        assert r_free.json()["detail"]["quota_type"] == "max_workspaces"
        assert r_free.json()["detail"]["action"] == "connect_byok"


@pytest.mark.asyncio
async def test_workspace_rbac_viewer_blocked_and_non_member_denied(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ws_id = uuid4()
    batch_id = uuid4()
    task_id = uuid4()
    viewer_id = uuid4()
    outsider_id = uuid4()
    now = datetime.now(UTC)

    ws = SimpleNamespace(
        id=ws_id,
        name="WeCom AI Group",
        description="Core screening team",
        created_by=uuid4(),
        byok_preferences_json={},
        created_at=now,
        updated_at=now,
    )
    viewer_user = SimpleNamespace(
        id=viewer_id,
        name="Viewer HRBP",
        email="hr@example.com",
        role="user",
        free_resumes_used=0,
        free_ai_calls_used=0,
        preferences_json={},
    )
    outsider_user = SimpleNamespace(
        id=outsider_id,
        name="Outsider",
        email="out@example.com",
        role="user",
        free_resumes_used=0,
        free_ai_calls_used=0,
        preferences_json={},
    )
    viewer_member = SimpleNamespace(workspace_id=ws_id, user_id=viewer_id, role="viewer")
    fake_batch = SimpleNamespace(
        id=batch_id,
        owner_id=ws.created_by,
        workspace_id=ws_id,
        job_title="AI Full-Stack Intern",
        jd_text="Python FastAPI Next.js",
        rubric_json=None,
        status="COMPLETED",
        total_files=1,
        completed_files=1,
        failed_files=0,
        total_tokens=100,
        estimated_cost=0.001,
        created_at=now,
        updated_at=now,
    )
    fake_task = SimpleNamespace(
        id=task_id,
        batch_id=batch_id,
        filename="lin_chen.pdf",
        file_sha256="a" * 64,
        raw_text="Python LangGraph",
        parsed_sections={"skills": ["Python"]},
        status="SUCCEEDED",
        retry_count=0,
        checkpoint_state={},
        github_verification={},
        final_score=90.0,
        sub_scores={"experience": 27, "project_depth": 27, "impact": 23, "originality": 13},
        evidence_quotes=[],
        inflation_flags=[],
        interview_questions=[],
        model_tier_used="light_only",
        pipeline_stage="SHORTLISTED",
        reviewer_notes=None,
        token_usage=100,
        latency_ms=300,
        error_message=None,
        created_at=now,
        updated_at=now,
    )

    async def fake_execute(stmt):
        sql = str(stmt)
        res = MagicMock()
        if "FROM workspaces, workspace_members" in sql:
            params = stmt.compile().params
            uid = next((v for k, v in params.items() if "user_id" in k), None)
            if uid == viewer_id:
                res.one_or_none.return_value = (ws, viewer_member)
            else:
                res.one_or_none.return_value = None
            return res
        if "FROM resume_tasks" in sql and "JOIN screening_batches" in sql:
            res.one_or_none.return_value = (fake_task, fake_batch)
            return res
        if "FROM resume_tasks" in sql:
            res.scalars.return_value.all.return_value = [fake_task]
            return res
        if "FROM task_comments" in sql:
            res.scalars.return_value.all.return_value = []
            return res
        res.one_or_none.return_value = None
        res.scalars.return_value.all.return_value = []
        return res

    fake_db = MagicMock()
    fake_db.execute = fake_execute
    fake_db.get = AsyncMock(return_value=fake_batch)

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    # Viewer can READ workspace batch & comments, but gets 403 on every WRITE route
    app.dependency_overrides[get_current_user] = lambda: viewer_user
    headers = {"X-Workspace-ID": str(ws_id)}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get(f"/api/v1/batches/{batch_id}", headers=headers)).status_code == 200
        assert (
            await client.get(f"/api/v1/tasks/{task_id}/comments", headers=headers)
        ).status_code == 200

        assert (
            await client.post("/api/v1/batches/demo?lang=en", headers=headers)
        ).status_code == 403
        assert (
            await client.patch(
                f"/api/v1/tasks/{task_id}/stage",
                headers=headers,
                json={"pipeline_stage": "OFFER"},
            )
        ).status_code == 403
        assert (
            await client.post(
                f"/api/v1/tasks/{task_id}/comments",
                headers=headers,
                json={"content": "LGTM"},
            )
        ).status_code == 403
        assert (
            await client.post(
                "/api/v1/templates",
                headers=headers,
                json={"name": "T", "job_title": "AI", "jd_text": "Python FastAPI"},
            )
        ).status_code == 403

    # Outsider receives 403 on X-Workspace-ID and 404 on direct batch access
    app.dependency_overrides[get_current_user] = lambda: outsider_user
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/api/v1/batches", headers=headers)).status_code == 403
        assert (await client.get(f"/api/v1/batches/{batch_id}")).status_code == 404


@pytest.mark.asyncio
async def test_workspace_shared_byok_unlocks_exhausted_member_and_validates_ssrf(
    tmp_path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ws_id = uuid4()
    batch_id = uuid4()
    task_id = uuid4()
    member_id = uuid4()
    now = datetime.now(UTC)

    # Member has ZERO personal free quota left (20/20 resumes, 15/15 AI calls) and NO personal key
    exhausted_member = SimpleNamespace(
        id=member_id,
        name="Interviewer",
        email="mem@example.com",
        role="user",
        free_resumes_used=20,
        free_ai_calls_used=15,
        preferences_json={},
    )
    ws_with_byok = SimpleNamespace(
        id=ws_id,
        name="Backend Guild",
        description="Shared Team Key",
        created_by=uuid4(),
        byok_preferences_json={
            "byok_enabled": True,
            "byok_base_url": "https://api.openai.com/v1",
            "byok_model": "gpt-4o-mini",
            "byok_api_key_enc": encrypt_secret("sk-team-shared-key-9999"),
            "byok_key_hint": "sk-••••9999",
        },
        created_at=now,
        updated_at=now,
    )
    membership = SimpleNamespace(workspace_id=ws_id, user_id=member_id, role="member")

    # Priority resolution: workspace BYOK wins over personal BYOK
    eff, src = resolve_effective_byok_override(exhausted_member, ws_with_byok)
    assert eff is not None and src == "workspace"
    assert eff["api_key"] == "sk-team-shared-key-9999"

    quota = get_user_quota(exhausted_member, ws_with_byok)
    assert quota["byok_unlocked"] is True
    assert quota["byok_source"] == "workspace"
    assert quota["free_resumes_limit"] is None
    assert quota["free_ai_calls_limit"] is None

    # Workspace Redis L1 cache key isolation differs from personal cache key
    assert parse_cache_key("sha123", owner_id=str(member_id), workspace_id=str(ws_id)) != parse_cache_key(
        "sha123", owner_id=str(member_id)
    )

    test_settings = Settings(upload_dir=str(tmp_path / "uploads"), llm_mock_mode=True)
    monkeypatch.setattr("app.api.batches.get_settings", lambda: test_settings)
    monkeypatch.setattr("app.api.tasks.get_settings", lambda: test_settings)
    monkeypatch.setattr(
        "app.mcp_tools.ssrf._async_dns_resolve",
        AsyncMock(return_value=["93.184.216.34"]),
    )
    fake_redis = AsyncMock()
    fake_redis.get = AsyncMock(return_value=None)
    monkeypatch.setattr("app.api.batches.get_redis", lambda: fake_redis)
    monkeypatch.setattr("app.api.batches.ensure_consumer_group", AsyncMock())
    monkeypatch.setattr("app.api.batches.enqueue_task", AsyncMock())

    fake_batch = SimpleNamespace(
        id=batch_id,
        owner_id=member_id,
        workspace_id=ws_id,
        job_title="AI Engineer",
        jd_text="Python",
    )
    fake_task = SimpleNamespace(
        id=task_id,
        batch_id=batch_id,
        filename="cand.pdf",
        final_score=85.0,
        parsed_sections={"skills": ["Python"]},
        raw_text="Python",
        inflation_flags=[],
    )

    async def fake_execute(stmt):
        sql = str(stmt)
        res = MagicMock()
        if "FROM workspaces, workspace_members" in sql:
            res.one_or_none.return_value = (ws_with_byok, membership)
            return res
        if "count(" in sql.lower():
            res.scalar_one.return_value = 0
            return res
        if "FROM resume_tasks" in sql:
            res.one_or_none.return_value = (fake_task, fake_batch)
            return res
        return res

    fake_db = MagicMock()
    fake_db.execute = fake_execute
    fake_db.add = MagicMock()
    fake_db.commit = AsyncMock()
    fake_db.rollback = AsyncMock()

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: exhausted_member

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Batch upload succeeds for exhausted member via Team BYOK (no 402!)
        r_batch = await client.post(
            "/api/v1/batches",
            headers={"X-Workspace-ID": str(ws_id)},
            data={"job_title": "AI", "jd_text": "Python FastAPI"},
            files=[("files", ("r.txt", b"Python FastAPI", "text/plain"))],
        )
        assert r_batch.status_code == 202

        # 2. Copilot succeeds for exhausted member via Team BYOK
        r_copilot = await client.post(
            f"/api/v1/tasks/{task_id}/copilot",
            json={"focus": "Redis Streams", "locale": "en"},
        )
        # Note: TieredModelRouter falls back cleanly when live provider mock isn't set or returns 200
        assert r_copilot.status_code == 200

        # 3. Non-owner member cannot modify or test workspace BYOK -> 403
        r_ws_patch = await client.patch(
            f"/api/v1/workspaces/{ws_id}",
            json={"name": "Hijack"},
        )
        assert r_ws_patch.status_code == 403


@pytest.mark.asyncio
async def test_invite_preview_join_and_team_byok_test_endpoint(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.api.workspaces.enforce_rate_limit", AsyncMock())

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

    monkeypatch.setattr("app.api.workspaces.validate_public_api_base_url_async", fake_validate_url)
    monkeypatch.setattr(
        "app.api.workspaces.validate_public_api_base_url_target_async", fake_validate_target
    )

    class _FakeCompletions:
        async def create(self, **_kwargs):
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="OK"))])

    class _FakeOpenAI:
        def __init__(self, **_kwargs) -> None:
            self.chat = SimpleNamespace(completions=_FakeCompletions())

        async def close(self) -> None:
            return None

    monkeypatch.setattr("app.api.workspaces.AsyncOpenAI", _FakeOpenAI)

    ws_id = uuid4()
    owner_id = uuid4()
    joiner_id = uuid4()
    now = datetime.now(UTC)

    ws = SimpleNamespace(
        id=ws_id,
        name="Platform Team",
        description="Hiring squad",
        created_by=owner_id,
        byok_preferences_json={},
        created_at=now,
        updated_at=now,
    )
    owner_user = SimpleNamespace(id=owner_id, name="Lead", role="user", preferences_json={})
    joiner_user = SimpleNamespace(id=joiner_id, name="Joiner", role="user", preferences_json={})
    owner_member = SimpleNamespace(workspace_id=ws_id, user_id=owner_id, role="owner")
    invite = SimpleNamespace(
        id=uuid4(),
        workspace_id=ws_id,
        code="join-code-888",
        role="member",
        max_uses=5,
        used_count=0,
        expires_at=now + timedelta(days=7),
        revoked=False,
    )

    async def fake_execute(stmt):
        sql = str(stmt)
        res = MagicMock()
        if "FROM workspaces, workspace_members" in sql:
            res.one_or_none.return_value = (ws, owner_member)
            return res
        if "FROM workspace_invites" in sql:
            res.scalar_one_or_none.return_value = invite
            return res
        if "FROM workspace_members" in sql and "count(" not in sql.lower():
            res.scalar_one_or_none.return_value = None
            return res
        if "count(" in sql.lower():
            res.scalar_one.return_value = 2
            return res
        return res

    fake_db = MagicMock()
    fake_db.execute = fake_execute
    fake_db.get = AsyncMock(return_value=ws)
    fake_db.add = MagicMock()
    fake_db.commit = AsyncMock()

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: owner_user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Public invite preview works without auth
        pub = await client.get("/api/v1/public/invites/join-code-888")
        assert pub.status_code == 200
        assert pub.json()["workspace_name"] == "Platform Team"
        assert pub.json()["role"] == "member"

        # 2. Owner can test Team BYOK (SSRF checks private/http, allows valid)
        bad_ssrf = await client.post(
            f"/api/v1/workspaces/{ws_id}/byok/test",
            json={"base_url": "https://127.0.0.1/v1", "api_key": "sk-1234", "model": "gpt-4o-mini"},
        )
        assert bad_ssrf.status_code == 400

        ok_test = await client.post(
            f"/api/v1/workspaces/{ws_id}/byok/test",
            json={"base_url": "https://api.openai.com/v1", "api_key": "sk-1234", "model": "gpt-4o-mini"},
        )
        assert ok_test.status_code == 200
        assert ok_test.json()["ok"] is True

        # 3. Joiner redeems invite -> increments used_count and returns member summary
        app.dependency_overrides[get_current_user] = lambda: joiner_user
        r_join = await client.post("/api/v1/workspaces/join", json={"code": "https://x.app/join/join-code-888"})
        assert r_join.status_code == 200
        assert r_join.json()["role"] == "member"
        assert invite.used_count == 1


@pytest.mark.asyncio
async def test_task_comments_collaborative_permissions() -> None:
    ws_id = uuid4()
    batch_id = uuid4()
    task_id = uuid4()
    owner_id = uuid4()
    member_a_id = uuid4()
    member_b_id = uuid4()
    now = datetime.now(UTC)

    owner_user = SimpleNamespace(
        id=owner_id, name="Owner", email="o@example.com", role="user",
        free_resumes_used=0, free_ai_calls_used=0, preferences_json={},
    )
    member_a = SimpleNamespace(
        id=member_a_id, name="Member A", email="a@example.com", role="user",
        free_resumes_used=0, free_ai_calls_used=0, preferences_json={},
    )
    member_b = SimpleNamespace(
        id=member_b_id, name="Member B", email="b@example.com", role="user",
        free_resumes_used=0, free_ai_calls_used=0, preferences_json={},
    )
    ws = SimpleNamespace(id=ws_id, name="Team", owner_id=owner_id, settings_json={})
    owner_member = SimpleNamespace(workspace_id=ws_id, user_id=owner_id, role="owner")
    member_a_rec = SimpleNamespace(workspace_id=ws_id, user_id=member_a_id, role="member")
    member_b_rec = SimpleNamespace(workspace_id=ws_id, user_id=member_b_id, role="member")

    fake_batch = SimpleNamespace(id=batch_id, owner_id=owner_id, workspace_id=ws_id)
    fake_task = SimpleNamespace(id=task_id, batch_id=batch_id)
    stored_comments: dict = {}

    async def fake_execute(stmt):
        sql = str(stmt)
        res = MagicMock()
        params = stmt.compile().params
        uid = next((v for k, v in params.items() if "user_id" in k), None)
        if "FROM resume_tasks" in sql and "JOIN screening_batches" in sql:
            res.one_or_none.return_value = (fake_task, fake_batch)
            return res
        if "FROM workspaces, workspace_members" in sql:
            m = {owner_id: owner_member, member_a_id: member_a_rec, member_b_id: member_b_rec}.get(uid)
            res.one_or_none.return_value = (ws, m) if m else None
            return res
        if "FROM workspace_members" in sql:
            m = {owner_id: owner_member, member_a_id: member_a_rec, member_b_id: member_b_rec}.get(uid)
            res.scalar_one_or_none.return_value = m
            return res
        if "FROM task_comments" in sql:
            res.scalars.return_value.all.return_value = list(stored_comments.values())
            return res
        res.one_or_none.return_value = None
        res.scalar_one_or_none.return_value = None
        res.scalars.return_value.all.return_value = []
        return res

    def fake_add(obj):
        if getattr(obj, "id", None) is None:
            obj.id = uuid4()
        if getattr(obj, "created_at", None) is None:
            obj.created_at = now
        stored_comments[obj.id] = obj

    async def fake_get(_model, obj_id):
        return stored_comments.get(obj_id)

    async def fake_delete(obj):
        stored_comments.pop(getattr(obj, "id", None), None)

    fake_db = MagicMock()
    fake_db.execute = fake_execute
    fake_db.get = fake_get
    fake_db.add = fake_add
    fake_db.delete = fake_delete
    fake_db.commit = AsyncMock()
    fake_db.refresh = AsyncMock()

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Member A posts a comment -> 201
        app.dependency_overrides[get_current_user] = lambda: member_a
        r_post = await client.post(
            f"/api/v1/tasks/{task_id}/comments",
            json={"content": "Strong distributed systems depth"},
        )
        assert r_post.status_code == 201
        cid_a = r_post.json()["id"]
        assert r_post.json()["author_name"] == "Member A"

        # 2. List returns the comment
        r_list = await client.get(f"/api/v1/tasks/{task_id}/comments")
        assert r_list.status_code == 200
        assert r_list.json()["count"] == 1

        # 3. Member B cannot delete Member A's comment -> 403
        app.dependency_overrides[get_current_user] = lambda: member_b
        r_del_b = await client.delete(f"/api/v1/tasks/{task_id}/comments/{cid_a}")
        assert r_del_b.status_code == 403

        # 4. Member A can delete own comment -> 204
        app.dependency_overrides[get_current_user] = lambda: member_a
        r_del_a = await client.delete(f"/api/v1/tasks/{task_id}/comments/{cid_a}")
        assert r_del_a.status_code == 204

        # 5. Member A posts another comment -> Workspace Owner can delete it -> 204
        r_post2 = await client.post(
            f"/api/v1/tasks/{task_id}/comments",
            json={"content": "Needs live system design check"},
        )
        assert r_post2.status_code == 201
        cid_a2 = r_post2.json()["id"]

        app.dependency_overrides[get_current_user] = lambda: owner_user
        r_del_owner = await client.delete(f"/api/v1/tasks/{task_id}/comments/{cid_a2}")
        assert r_del_owner.status_code == 204


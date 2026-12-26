"""Unit tests for Issue #15: Webhooks (SSRF-hardened), JD Linter, and Workspace Audit Logs."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import pytest
from httpx import ASGITransport, AsyncClient

import app.api.batches as batches_api
import app.api.workspaces as workspaces_api
from app.auth.deps import get_active_scope, get_current_user
from app.db.models import AuditLog
from app.db.session import get_db
from app.main import create_app
from app.mcp_tools.ssrf import SSRFBlockedError
from app.services.webhooks import (
    detect_webhook_provider,
    format_webhook_payload,
    mask_webhook_url,
    send_webhook_request,
)


@pytest.mark.asyncio
async def test_webhook_ssrf_blocking_and_provider_payloads() -> None:
    # 1. Blocked URLs
    for bad_url in (
        "http://open.feishu.cn/open-apis/bot/v2/hook/abc",
        "https://127.0.0.1/hook",
        "https://169.254.169.254/latest/meta-data",
        "https://localhost/hook",
        "https://user:pass@hooks.slack.com/services/T0/B0/XX",
    ):
        with pytest.raises(SSRFBlockedError):
            await send_webhook_request(
                bad_url,
                title="Test",
                lines=["hello"],
                resolver=lambda _h, _p: ["93.184.216.34"],
            )

    # DNS resolves to private IP
    with pytest.raises(SSRFBlockedError):
        await send_webhook_request(
            "https://hooks.slack.com/services/T0/B0/SECRET",
            title="Test",
            lines=["hello"],
            resolver=lambda _h, _p: ["10.0.0.5"],
        )

    # 2. Masking & provider detection & payloads
    masked = mask_webhook_url("https://open.feishu.cn/open-apis/bot/v2/hook/supersecrettoken1234")
    assert "supersecrettoken" not in masked
    assert masked.endswith("1234")
    assert detect_webhook_provider("https://open.feishu.cn/open-apis/bot/v2/hook/x") == "feishu"
    assert detect_webhook_provider("https://oapi.dingtalk.com/robot/send?access_token=x") == "dingtalk"
    assert detect_webhook_provider("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x") == "wecom"
    assert detect_webhook_provider("https://hooks.slack.com/services/T/B/X") == "slack"

    assert format_webhook_payload("feishu", title="Done", lines=["ok"])["msg_type"] == "text"
    assert format_webhook_payload("dingtalk", title="Done", lines=["ok"])["msgtype"] == "text"
    assert format_webhook_payload("wecom", title="Done", lines=["ok"])["msgtype"] == "text"
    assert "text" in format_webhook_payload("slack", title="Done", lines=["ok"])

    # 3. Valid public HTTPS POST succeeds via MockTransport
    seen_bodies: list[bytes] = []

    def ok_handler(req: httpx.Request) -> httpx.Response:
        seen_bodies.append(req.content)
        return httpx.Response(200, json={"ok": True})

    res = await send_webhook_request(
        "https://hooks.slack.com/services/T0/B0/SECRET99",
        title="Batch Completed",
        lines=["5/5 succeeded"],
        resolver=lambda _h, _p: ["93.184.216.34"],
        transport=httpx.MockTransport(ok_handler),
    )
    assert res["ok"] is True
    assert res["status_code"] == 200
    assert res["provider"] == "slack"
    assert seen_bodies

    # 4. Redirects blocked
    def redir_handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"location": "http://169.254.169.254/"})

    with pytest.raises(SSRFBlockedError):
        await send_webhook_request(
            "https://hooks.slack.com/services/T0/B0/SECRET99",
            title="Test",
            lines=["x"],
            resolver=lambda _h, _p: ["93.184.216.34"],
            transport=httpx.MockTransport(redir_handler),
        )


@pytest.mark.asyncio
async def test_jd_linter_endpoint_scores_and_returns_improved_jd(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = SimpleNamespace(id=uuid4(), role="user", name="Owner")
    owner_scope = SimpleNamespace(
        user=user, workspace=None, workspace_id=None, role="owner", can_write=True
    )
    viewer_scope = SimpleNamespace(
        user=user, workspace=SimpleNamespace(id=uuid4()), workspace_id=uuid4(), role="viewer", can_write=False
    )

    class _MockRouter:
        def __init__(self, byok_override=None):
            pass

        async def call_json(self, *, tier, system_prompt, user_prompt, mock_payload):
            assert tier == "light"
            return SimpleNamespace(
                parsed_json=mock_payload, model_used="mock-light", degraded=False
            )

        async def aclose(self):
            return None

    monkeypatch.setattr(batches_api, "enforce_rate_limit", AsyncMock(return_value=None))
    monkeypatch.setattr(batches_api, "consume_free_ai_call_quota", AsyncMock(return_value=False))
    monkeypatch.setattr(batches_api, "resolve_effective_byok_override", lambda u, w: (None, "none"))
    monkeypatch.setattr(batches_api, "TieredModelRouter", _MockRouter)

    fake_db = MagicMock()
    fake_db.commit = AsyncMock()

    app = create_app()
    app.dependency_overrides[get_active_scope] = lambda: owner_scope

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Vague JD scores low
        r_vague = await client.post(
            "/api/v1/batches/lint-jd",
            json={
                "job_title": "Developer",
                "jd_text": "Looking for a motivated developer who can write good code and collaborate well.",
                "locale": "en",
            },
        )
        assert r_vague.status_code == 200
        v = r_vague.json()
        assert v["overall_score"] < 60
        assert len(v["missing_items"]) >= 2
        assert "Calibration Additions" in v["improved_jd"]

        # Detailed JD scores high
        r_rich = await client.post(
            "/api/v1/batches/lint-jd",
            json={
                "job_title": "Senior Backend Engineer",
                "jd_text": (
                    "Senior engineer with 5+ years production ownership in Python, FastAPI, PostgreSQL, "
                    "Redis, Docker, and PyTest. Must demonstrate quantified P99 latency, TPS throughput, "
                    "cost reduction, and test coverage impact. Red flags: pure CRUD tutorial clones, "
                    "unverified buzzwords without metrics."
                ),
                "locale": "en",
            },
        )
        assert r_rich.status_code == 200
        assert r_rich.json()["overall_score"] >= 80

        # Viewer denied
        app.dependency_overrides[get_active_scope] = lambda: viewer_scope
        r_deny = await client.post(
            "/api/v1/batches/lint-jd",
            json={
                "job_title": "Backend",
                "jd_text": "Looking for Python FastAPI developer with PostgreSQL skills.",
                "locale": "en",
            },
        )
        assert r_deny.status_code == 403


@pytest.mark.asyncio
async def test_workspace_webhook_and_audit_log_endpoints(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(UTC)
    ws_id = uuid4()
    owner_id = uuid4()
    member_id = uuid4()
    owner_user = SimpleNamespace(id=owner_id, role="user", name="Owner", email="owner@example.com")
    member_user = SimpleNamespace(id=member_id, role="user", name="Member", email="m@example.com")

    ws = SimpleNamespace(
        id=ws_id,
        name="Core Hiring",
        description="Backend team",
        created_by=owner_id,
        byok_preferences_json={},
        webhook_config_json=None,
        created_at=now,
        updated_at=now,
    )
    audit_rows: list[AuditLog] = []

    async def fake_require_membership(db, wid, uid, *, owner_only=False):
        role = "owner" if uid == owner_id else "member"
        if owner_only and role != "owner":
            from fastapi import HTTPException

            raise HTTPException(status_code=403, detail="Only workspace owners can perform this action.")
        return ws, SimpleNamespace(role=role)

    async def fake_validate_url(url: str):
        if "127.0.0.1" in url or url.startswith("http://"):
            raise SSRFBlockedError("Blocked internal webhook URL")
        return url

    monkeypatch.setattr(workspaces_api, "_require_membership", fake_require_membership)
    monkeypatch.setattr(workspaces_api, "validate_public_api_base_url_async", fake_validate_url)
    monkeypatch.setattr(workspaces_api, "encrypt_secret", lambda s: f"enc::{s}")

    def fake_add(obj):
        if isinstance(obj, AuditLog):
            if getattr(obj, "id", None) is None:
                obj.id = uuid4()
            if getattr(obj, "created_at", None) is None:
                obj.created_at = now
            audit_rows.append(obj)

    res_members = MagicMock()
    res_members.all.return_value = []
    res_count = MagicMock()
    res_count.scalar_one.side_effect = lambda: len(audit_rows)
    res_logs = MagicMock()
    res_logs.scalars.return_value.all.side_effect = lambda: list(audit_rows)

    async def fake_execute(stmt):
        sql_txt = str(stmt).upper()
        if "COUNT(" in sql_txt:
            return res_count
        if "AUDIT_LOGS" in sql_txt:
            return res_logs
        return res_members

    fake_db = MagicMock()
    fake_db.add = fake_add
    fake_db.commit = AsyncMock()
    fake_db.refresh = AsyncMock()
    fake_db.execute = AsyncMock(side_effect=fake_execute)

    app = create_app()
    app.dependency_overrides[get_current_user] = lambda: owner_user

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Internal URL blocked
        r_bad = await client.patch(
            f"/api/v1/workspaces/{ws_id}/webhook",
            json={"webhook_url": "https://127.0.0.1/internal", "enabled": True},
        )
        assert r_bad.status_code == 400

        # 2. Valid public URL saved, masked, and audited
        secret_hook = "https://open.feishu.cn/open-apis/bot/v2/hook/secret9876"
        r_ok = await client.patch(
            f"/api/v1/workspaces/{ws_id}/webhook",
            json={
                "webhook_url": secret_hook,
                "provider": "feishu",
                "events": ["batch_completed", "s_tier_candidate_found"],
            },
        )
        assert r_ok.status_code == 200
        wh = r_ok.json()["webhook"]
        assert wh["enabled"] is True
        assert wh["has_url"] is True
        assert "secret9876" not in wh["url_hint"]
        assert wh["url_hint"].endswith("9876")
        assert len(audit_rows) == 1
        assert audit_rows[0].action == "workspace.webhook_updated"

        # 3. Owner reads paginated audit logs
        r_audit = await client.get(f"/api/v1/workspaces/{ws_id}/audit-logs?limit=10&offset=0")
        assert r_audit.status_code == 200
        body = r_audit.json()
        assert body["total"] == 1
        assert body["items"][0]["action"] == "workspace.webhook_updated"

        # 4. Non-owner gets 403
        app.dependency_overrides[get_current_user] = lambda: member_user
        r_mem = await client.get(f"/api/v1/workspaces/{ws_id}/audit-logs")
        assert r_mem.status_code == 403

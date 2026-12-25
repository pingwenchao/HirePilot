"""Unit & security tests for Anti-Inflation 2.0 (GitHub authorship + blind screening mode)."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

import app.api.batches as batches_api
import app.api.tasks as tasks_api
from app.auth.deps import get_current_user
from app.db.session import get_db
from app.main import create_app
from app.mcp_tools import github_server
from app.services.pii_redactor import (
    blind_candidate_label,
    redact_parsed_sections,
    redact_pii_text,
)


@pytest.mark.asyncio
async def test_github_authorship_fork_dump_and_hygiene(monkeypatch: pytest.MonkeyPatch) -> None:
    now = datetime.now(UTC)
    recent_iso = (now - timedelta(days=10)).isoformat().replace("+00:00", "Z")
    monkeypatch.setattr(github_server, "validate_github_url_async", AsyncMock(return_value=None))

    # 1. High-risk fork with 0 owner commits
    async def mock_fork_zero(url: str, **kwargs):
        if url.endswith("/commits?per_page=20"):
            return [
                {"author": {"login": "upstream-dev"}, "commit": {"author": {"name": "Upstream", "date": recent_iso}}},
                {"author": {"login": "other-dev"}, "commit": {"author": {"name": "Other", "date": recent_iso}}},
            ]
        if url.endswith("/contents"):
            return [{"name": "README.md"}]
        return {"full_name": "bob/awesome-llm", "fork": True, "stargazers_count": 320, "forks_count": 40, "size": 1200}

    monkeypatch.setattr(github_server, "safe_github_get_json", mock_fork_zero)
    res_fork = await github_server.inspect_github_repo_impl("https://github.com/bob/awesome-llm")
    assert res_fork["is_fork"] is True
    assert res_fork["owner_commit_count"] == 0
    assert res_fork["owner_commit_ratio"] == 0.0
    assert res_fork["authorship_risk"] == "high"
    assert res_fork["hygiene"]["has_readme"] is True
    assert res_fork["hygiene"]["has_tests"] is False

    # 2. Medium-risk single-day commit dump
    same_day = "2026-12-01T10:00:00Z"

    async def mock_dump(url: str, **kwargs):
        if url.endswith("/commits?per_page=20"):
            return [
                {"author": {"login": "alice"}, "commit": {"author": {"name": "alice", "date": same_day}}}
                for _ in range(6)
            ]
        if url.endswith("/contents"):
            raise RuntimeError("rate limited")
        return {"full_name": "alice/demo", "fork": False, "stargazers_count": 2, "forks_count": 0, "size": 200}

    monkeypatch.setattr(github_server, "safe_github_get_json", mock_dump)
    res_dump = await github_server.inspect_github_repo_impl("https://github.com/alice/demo")
    assert res_dump["single_day_dump"] is True
    assert res_dump["authorship_risk"] == "medium"

    # 3. Low-risk original repo with full engineering hygiene
    d1 = (now - timedelta(days=5)).isoformat().replace("+00:00", "Z")
    d2 = (now - timedelta(days=40)).isoformat().replace("+00:00", "Z")

    async def mock_healthy(url: str, **kwargs):
        if url.endswith("/commits?per_page=20"):
            return [
                {"author": {"login": "alice"}, "commit": {"author": {"name": "alice", "date": d1}}},
                {"author": {"login": "alice"}, "commit": {"author": {"name": "alice", "date": d2}}},
            ]
        if url.endswith("/contents"):
            return [
                {"name": "tests"},
                {"name": ".github"},
                {"name": "Dockerfile"},
                {"name": "README.md"},
            ]
        return {"full_name": "alice/hirepilot", "fork": False, "stargazers_count": 15, "forks_count": 2, "size": 500}

    monkeypatch.setattr(github_server, "safe_github_get_json", mock_healthy)
    res_ok = await github_server.inspect_github_repo_impl("https://github.com/alice/hirepilot")
    assert res_ok["authorship_risk"] == "low"
    assert res_ok["owner_commit_ratio"] == 1.0
    assert res_ok["recent_6m_commits"] == 2
    assert res_ok["hygiene"] == {
        "has_tests": True,
        "has_ci": True,
        "has_docker": True,
        "has_readme": True,
    }


def test_pii_redactor_masks_identifiers_and_keeps_tech() -> None:
    sample_zh = (
        "姓名：张三\n"
        "性别：男\n"
        "年龄：24\n"
        "电话：13800138000\n"
        "邮箱：zhangsan@tsinghua.edu.cn\n"
        "教育背景：清华大学 计算机科学与技术\n"
        "项目：使用 FastAPI、Redis Streams 和 pgvector 将 P99 延迟降低 45%。"
    )
    redacted = redact_pii_text(sample_zh)
    assert "张三" not in redacted
    assert "13800138000" not in redacted
    assert "zhangsan@tsinghua.edu.cn" not in redacted
    assert "清华大学" not in redacted
    assert "FastAPI" in redacted
    assert "pgvector" in redacted
    assert "45%" in redacted

    sample_en = "Name: Jane Doe\nEmail: jane@stanford.edu\nUniversity of California, Berkeley\nBuilt Kafka pipeline."
    redacted_en = redact_pii_text(sample_en)
    assert "Jane Doe" not in redacted_en
    assert "University of California" not in redacted_en
    assert "Kafka" in redacted_en

    parsed_out = redact_parsed_sections(
        {
            "email": "secret@example.com",
            "phone": "13911112222",
            "education": "Stanford University",
            "skills": ["Python", "Redis"],
            "github_urls": ["https://github.com/alice/repo"],
        }
    )
    assert "email" not in parsed_out
    assert "phone" not in parsed_out
    assert "Stanford University" not in parsed_out["education"]
    assert parsed_out["skills"] == ["Python", "Redis"]
    assert blind_candidate_label(1) == "Candidate #01"


@pytest.mark.asyncio
async def test_blind_mode_masking_pdf_block_and_owner_reveal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(UTC)
    owner_id = uuid4()
    member_id = uuid4()
    batch_id = uuid4()
    task_id = uuid4()

    batch = SimpleNamespace(
        id=batch_id,
        owner_id=owner_id,
        workspace_id=None,
        job_title="Backend Engineer",
        jd_text="Python + Redis",
        rubric_json=None,
        billing_mode="free",
        blind_mode=True,
        blind_revealed_at=None,
        status="COMPLETED",
        total_files=1,
        completed_files=1,
        failed_files=0,
        total_tokens=1000,
        estimated_cost=Decimal("0.01"),
        created_at=now,
        updated_at=now,
    )
    task = SimpleNamespace(
        id=task_id,
        batch_id=batch_id,
        filename="zhang_san_tsinghua.pdf",
        file_sha256="d" * 64,
        raw_text="Name: Zhang San\nEmail: zhang@example.com\nTsinghua University\nBuilt FastAPI service.",
        parsed_sections={"email": "zhang@example.com", "education": "Tsinghua University", "skills": ["FastAPI"]},
        status="SUCCEEDED",
        retry_count=0,
        checkpoint_state={},
        github_verification={},
        final_score=Decimal("87.00"),
        sub_scores={"experience": 85},
        evidence_quotes=[],
        inflation_flags=[],
        interview_questions=[],
        model_tier_used="light_only",
        pipeline_stage="NEW",
        reviewer_notes=None,
        token_usage=1000,
        latency_ms=120,
        error_message=None,
        created_at=now,
        updated_at=now,
    )

    owner_user = SimpleNamespace(id=owner_id, role="user", name="Owner")
    member_user = SimpleNamespace(id=member_id, role="user", name="Member")

    async def fake_resolve(db, b, user):
        role = "owner" if user.id == owner_id else "member"
        return (None, role)

    async def fake_verify(db, b, user, require_write=False):
        return None

    monkeypatch.setattr(batches_api, "resolve_batch_access", fake_resolve)
    monkeypatch.setattr(tasks_api, "resolve_batch_access", fake_resolve)
    monkeypatch.setattr(tasks_api, "verify_batch_access", fake_verify)
    monkeypatch.setattr(
        tasks_api,
        "get_user_from_header_or_resource_token",
        AsyncMock(return_value=owner_user),
    )

    res_tasks = MagicMock()
    res_tasks.scalars.return_value.all.return_value = [task]
    res_task_batch = MagicMock()
    res_task_batch.one_or_none.return_value = (task, batch)
    res_ids = MagicMock()
    res_ids.scalars.return_value.all.return_value = [task_id]

    fake_db = MagicMock()
    fake_db.get = AsyncMock(return_value=batch)
    fake_db.commit = AsyncMock()
    fake_db.refresh = AsyncMock()
    fake_db.execute = AsyncMock(side_effect=[res_tasks, res_task_batch, res_ids, res_task_batch, res_tasks])

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Batch detail masks filename
        app.dependency_overrides[get_current_user] = lambda: owner_user
        r_batch = await client.get(f"/api/v1/batches/{batch_id}")
        assert r_batch.status_code == 200
        assert r_batch.json()["blind_mode"] is True
        assert r_batch.json()["blind_revealed"] is False
        assert r_batch.json()["tasks"][0]["filename"] == "Candidate #01"

        # 2. Task detail redacts PII and sets blind_masked=True
        r_task = await client.get(f"/api/v1/tasks/{task_id}")
        assert r_task.status_code == 200
        t_json = r_task.json()
        assert t_json["blind_masked"] is True
        assert t_json["filename"] == "Candidate #01"
        assert "zhang@example.com" not in t_json["raw_text"]
        assert "FastAPI" in t_json["raw_text"]

        # 3. Raw PDF file blocked while blind
        r_pdf = await client.get(f"/api/v1/tasks/{task_id}/file")
        assert r_pdf.status_code == 403

        # 4. Member cannot reveal identities
        app.dependency_overrides[get_current_user] = lambda: member_user
        r_mem = await client.post(f"/api/v1/batches/{batch_id}/reveal-identities")
        assert r_mem.status_code == 403

        # 5. Owner reveals identities
        app.dependency_overrides[get_current_user] = lambda: owner_user
        r_rev = await client.post(f"/api/v1/batches/{batch_id}/reveal-identities")
        assert r_rev.status_code == 200
        assert r_rev.json()["blind_revealed"] is True

        # 6. After reveal, real filename is visible
        r_after = await client.get(f"/api/v1/batches/{batch_id}")
        assert r_after.status_code == 200
        assert r_after.json()["tasks"][0]["filename"] == "zhang_san_tsinghua.pdf"

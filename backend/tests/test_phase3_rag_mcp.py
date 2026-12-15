import json
from uuid import uuid4

import httpx
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete

from app.auth.security import create_access_token
from app.db.models import BenchmarkChunk, User
from app.db.redis_client import close_redis
from app.db.session import close_engine, get_session_factory
from app.main import create_app
from app.mcp_tools.github_server import (
    inspect_github_profile_impl,
    inspect_github_repo_impl,
)
from app.mcp_tools.ssrf import (
    SSRFBlockedError,
    safe_github_get_json,
    validate_github_url,
)
from app.rag.parser import extract_github_urls, parse_resume_sections
from app.rag.retriever import hybrid_search_benchmarks


def test_section_aware_resume_parser_english_and_chinese() -> None:
    sample = """
    Zhang Wei | Backend & AI Engineer
    GitHub: https://github.com/zhangwei-dev/hirepilot-demo

    教育背景
    National University — BSc Computer Science (GPA 3.8/4.0)

    实习经历
    ByteDance — Backend Engineering Intern
    Built Redis Streams consumer group with XAUTOCLAIM and PostgreSQL pgvector HNSW.

    项目经历
    Distributed Ledger Engine
    Implemented Java 17 Spring Boot 3 double-entry ledger handling 2,500+ TPS under k6 load.

    技能清单
    Python, Java, FastAPI, LangGraph, PostgreSQL, Redis, Kafka, Docker
    """
    parsed = parse_resume_sections(sample)
    assert "National University" in parsed["education"]
    assert "XAUTOCLAIM" in parsed["experience"]
    assert "2,500+ TPS" in parsed["projects"]
    assert "https://github.com/zhangwei-dev/hirepilot-demo" in parsed["github_urls"]
    assert {"Python", "Java", "FastAPI", "LangGraph", "Redis", "Kafka"}.issubset(
        set(parsed["skills"])
    )
    assert len(parsed["chunks"]) >= 3
    assert all(c["section_type"] in {"education", "experience", "projects", "skills"} for c in parsed["chunks"])


def test_extract_github_urls_normalizes_and_deduplicates() -> None:
    text = (
        "Profiles: github.com/alice-dev, https://github.com/alice-dev/rag-kit., "
        "http://www.github.com/alice-dev"
    )
    urls = extract_github_urls(text)
    assert urls == [
        "https://github.com/alice-dev",
        "https://github.com/alice-dev/rag-kit",
    ]


@pytest.mark.parametrize(
    "malicious_url",
    [
        "https://127.0.0.1/admin",
        "http://127.0.0.1:8000/health",
        "https://169.254.169.254/latest/meta-data/",
        "https://[::1]/secret",
        "https://10.0.0.1/internal",
        "https://192.168.1.10/router",
        "https://localhost/api",
        "https://evil.com/github.com/user/repo",
        "https://github.com.evil.com/user/repo",
        "http://github.com/user/repo",
        "file:///etc/passwd",
        "gopher://127.0.0.1:6379/_INFO",
        "https://user:pass@github.com/user/repo",
        "https://github.com:8443/user/repo",
    ],
)
def test_ssrf_blocks_malicious_urls_and_private_ips(malicious_url: str) -> None:
    with pytest.raises(SSRFBlockedError):
        validate_github_url(malicious_url, resolver=lambda _h, _p: ["140.82.121.6"])


@pytest.mark.parametrize(
    "rebound_ip",
    ["127.0.0.1", "169.254.169.254", "10.1.2.3", "172.16.0.5", "::1", "::ffff:127.0.0.1"],
)
def test_ssrf_blocks_dns_rebinding_to_private_ranges(rebound_ip: str) -> None:
    with pytest.raises(SSRFBlockedError, match="private/reserved IP"):
        validate_github_url(
            "https://api.github.com/users/octocat",
            resolver=lambda _h, _p: [rebound_ip],
        )


@pytest.mark.asyncio
async def test_ssrf_blocks_http_redirect_and_oversized_response() -> None:
    def redirect_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            302,
            headers={"Location": "http://169.254.169.254/latest/meta-data/"},
        )

    with pytest.raises(SSRFBlockedError, match="redirect"):
        await safe_github_get_json(
            "https://api.github.com/users/octocat",
            resolver=lambda _h, _p: ["140.82.121.6"],
            transport=httpx.MockTransport(redirect_handler),
        )

    def giant_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"A" * (2048))

    with pytest.raises(SSRFBlockedError, match="safety limit"):
        await safe_github_get_json(
            "https://api.github.com/users/octocat",
            resolver=lambda _h, _p: ["140.82.121.6"],
            max_bytes=1024,
            transport=httpx.MockTransport(giant_handler),
        )


@pytest.mark.asyncio
async def test_mcp_github_profile_and_repo_verification_with_mock_transport() -> None:
    def github_api_handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/users/builder-dev":
            return httpx.Response(
                200,
                json={"public_repos": 12, "followers": 42, "updated_at": "2026-11-28T10:00:00Z"},
            )
        if path == "/users/builder-dev/repos":
            return httpx.Response(
                200,
                json=[
                    {"name": "hirepilot", "fork": False, "language": "Python", "stargazers_count": 35},
                    {"name": "ledgerflow", "fork": False, "language": "Java", "stargazers_count": 18},
                    {"name": "tutorial-fork", "fork": True, "language": "JavaScript", "stargazers_count": 0},
                ],
            )
        if path == "/repos/builder-dev/hirepilot":
            return httpx.Response(
                200,
                json={
                    "full_name": "builder-dev/hirepilot",
                    "fork": False,
                    "stargazers_count": 35,
                    "forks_count": 4,
                    "language": "Python",
                    "size": 1280,
                    "pushed_at": "2026-11-30T08:00:00Z",
                    "description": "Multi-agent screening platform",
                },
            )
        return httpx.Response(404, json={"message": "Not Found"})

    transport = httpx.MockTransport(github_api_handler)
    def public_resolver(_h: str, _p: int) -> list[str]:
        return ["140.82.121.6"]

    profile = await inspect_github_profile_impl(
        "builder-dev",
        resolver=public_resolver,
        transport=transport,
    )
    assert profile["verified"] is True
    assert profile["original_repos"] == 2
    assert profile["forked_repos"] == 1
    assert profile["originality_ratio"] == 0.67
    assert "Python" in profile["primary_languages"]

    repo = await inspect_github_repo_impl(
        "https://github.com/builder-dev/hirepilot",
        resolver=public_resolver,
        transport=transport,
    )
    assert repo["verified"] is True
    assert repo["is_fork"] is False
    assert repo["stars"] == 35

    # Ensure malicious repo URL is blocked before any HTTP call
    with pytest.raises(SSRFBlockedError):
        await inspect_github_repo_impl(
            "https://169.254.169.254/latest/meta-data",
            resolver=public_resolver,
            transport=transport,
        )


@pytest.mark.integration
@pytest.mark.asyncio
async def test_hybrid_rag_bm25_plus_pgvector_rrf_and_rerank_live() -> None:
    role_cat = f"ai_backend_test_{uuid4().hex[:8]}"
    await close_redis()
    await close_engine()

    app = create_app()
    transport = ASGITransport(app=app)
    session_factory = get_session_factory()
    user_id = None
    try:
        async with session_factory() as session:
            user = User(
                email=f"p3-{uuid4().hex[:8]}@example.com",
                name="Phase3 RAG Tester",
                role="user",
                token_version=1,
            )
            session.add(user)
            await session.commit()
            await session.refresh(user)
            user_id = user.id

        token = create_access_token(user_id, role="user", token_version=1)
        async with AsyncClient(
            transport=transport,
            base_url="http://test",
            headers={"Authorization": f"Bearer {token}"},
        ) as client:
            import_resp = await client.post(
                "/api/v1/benchmarks/import",
                json={
                    "items": [
                        {
                            "role_category": role_cat,
                            "section_type": "project",
                            "tier_label": "S",
                            "content": (
                                "Built LangGraph multi-agent system with PostgreSQL pgvector HNSW "
                                "and BM25 RRF hybrid search, Redis Streams XAUTOCLAIM zero task loss, "
                                "and SSRF-hardened MCP tool server."
                            ),
                            "metadata": {"source": "benchmark_s"},
                        },
                        {
                            "role_category": role_cat,
                            "section_type": "experience",
                            "tier_label": "A",
                            "content": (
                                "Optimized RAGFlow semantic chunking on 50+ tabular documents, "
                                "lifting Top-5 retrieval accuracy from 68% to 84% and cutting tokens 25%."
                            ),
                            "metadata": {"source": "benchmark_a"},
                        },
                        {
                            "role_category": role_cat,
                            "section_type": "project",
                            "tier_label": "C",
                            "content": (
                                "Built a basic campus library CRUD website with login form and "
                                "MySQL table following a YouTube tutorial."
                            ),
                            "metadata": {"source": "benchmark_c"},
                        },
                    ]
                },
            )
            assert import_resp.status_code == 201, import_resp.text
            assert import_resp.json()["imported_count"] == 3

        async with session_factory() as session:
            results = await hybrid_search_benchmarks(
                session,
                query_text="LangGraph pgvector BM25 RRF Redis Streams MCP",
                role_category=role_cat,
                owner_id=user_id,
                rrf_limit=10,
                top_k=2,
            )
            assert len(results) == 2
            # The S-tier LangGraph + pgvector + Redis Streams chunk must rank #1!
            assert results[0]["tier_label"] == "S"
            assert results[0]["rrf_score"] > 0
            assert "rerank_score" in results[0]
            assert json.dumps(results)  # JSON-serializable for LangGraph state
    finally:
        async with session_factory() as session:
            await session.execute(
                delete(BenchmarkChunk).where(BenchmarkChunk.role_category == role_cat)
            )
            if user_id is not None:
                await session.execute(delete(User).where(User.id == user_id))
            await session.commit()
        await close_redis()
        await close_engine()

from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient

from app.db.models import Base


def test_orm_metadata_contains_four_core_tables() -> None:
    expected_tables = {
        "users",
        "job_templates",
        "share_links",
        "screening_batches",
        "resume_tasks",
        "benchmark_chunks",
        "calibration_memory",
    }
    assert expected_tables.issubset(set(Base.metadata.tables.keys()))

    resume_indexes = {idx.name for idx in Base.metadata.tables["resume_tasks"].indexes}
    assert {"idx_resume_tasks_batch", "idx_resume_tasks_sha256"}.issubset(resume_indexes)

    benchmark_indexes = {idx.name for idx in Base.metadata.tables["benchmark_chunks"].indexes}
    assert {"idx_benchmark_tsv", "idx_benchmark_vec"}.issubset(benchmark_indexes)

    memory_indexes = {idx.name for idx in Base.metadata.tables["calibration_memory"].indexes}
    assert "idx_memory_vec" in memory_indexes


def test_alembic_initial_migration_file_exists_and_has_extensions() -> None:
    migration_file = (
        Path(__file__).resolve().parents[1]
        / "alembic"
        / "versions"
        / "0001_initial_schema.py"
    )
    content = migration_file.read_text(encoding="utf-8")
    assert "CREATE EXTENSION IF NOT EXISTS vector;" in content
    assert "CREATE EXTENSION IF NOT EXISTS pg_trgm;" in content
    assert "VECTOR(1024)" in content
    assert "GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED" in content


@pytest.mark.asyncio
async def test_health_endpoint_ok(client: AsyncClient) -> None:
    with (
        patch(
            "app.main.check_postgres_health",
            new=AsyncMock(return_value={"status": "ok", "extensions": ["pg_trgm", "vector"]}),
        ),
        patch(
            "app.main.check_redis_health",
            new=AsyncMock(return_value={"status": "ok"}),
        ),
    ):
        response = await client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["services"]["postgres"]["status"] == "ok"
    assert body["services"]["redis"]["status"] == "ok"


@pytest.mark.asyncio
async def test_health_endpoint_degraded_when_postgres_fails(client: AsyncClient) -> None:
    with (
        patch(
            "app.main.check_postgres_health",
            new=AsyncMock(return_value={"status": "error", "error": "connection refused"}),
        ),
        patch(
            "app.main.check_redis_health",
            new=AsyncMock(return_value={"status": "ok"}),
        ),
    ):
        response = await client.get("/health")
    assert response.status_code == 503
    body = response.json()
    assert body["status"] == "degraded"
    assert body["services"]["postgres"]["status"] == "error"


@pytest.mark.asyncio
async def test_health_endpoint_degraded_when_redis_fails(client: AsyncClient) -> None:
    with (
        patch(
            "app.main.check_postgres_health",
            new=AsyncMock(return_value={"status": "ok", "extensions": ["pg_trgm", "vector"]}),
        ),
        patch(
            "app.main.check_redis_health",
            new=AsyncMock(return_value={"status": "error", "error": "timeout"}),
        ),
    ):
        response = await client.get("/health")
    assert response.status_code == 503
    body = response.json()
    assert body["status"] == "degraded"
    assert body["services"]["redis"]["status"] == "error"

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from app.db.redis_client import close_redis
from app.db.session import close_engine, get_engine


@pytest.mark.integration
@pytest.mark.asyncio
async def test_live_health_and_schema(client: AsyncClient) -> None:
    """Requires running Docker Postgres (pgvector) + Redis and `alembic upgrade head`."""
    try:
        resp = await client.get("/health")
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["status"] == "ok"
        assert "vector" in data["services"]["postgres"]["extensions"]
        assert "pg_trgm" in data["services"]["postgres"]["extensions"]

        engine = get_engine()
        async with engine.connect() as conn:
            result = await conn.execute(
                text(
                    """
                    SELECT tablename
                    FROM pg_tables
                    WHERE schemaname = 'public'
                    """
                )
            )
            tables = {row[0] for row in result.fetchall()}
        assert {
            "screening_batches",
            "resume_tasks",
            "benchmark_chunks",
            "calibration_memory",
        }.issubset(tables)
    finally:
        await close_redis()
        await close_engine()

import logging
from collections.abc import AsyncIterator
from typing import Any

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.config import get_settings

logger = logging.getLogger("hirepilot.db.session")

_engine: AsyncEngine | None = None
_session_factory: async_sessionmaker[AsyncSession] | None = None


def get_engine() -> AsyncEngine:
    global _engine
    if _engine is None:
        settings = get_settings()
        _engine = create_async_engine(
            settings.database_url,
            pool_pre_ping=True,
            pool_size=max(1, settings.db_pool_size),
            max_overflow=max(0, settings.db_max_overflow),
            pool_recycle=max(60, settings.db_pool_recycle),
            pool_timeout=max(5, settings.db_pool_timeout),
        )
    return _engine


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    global _session_factory
    if _session_factory is None:
        _session_factory = async_sessionmaker(
            bind=get_engine(),
            class_=AsyncSession,
            expire_on_commit=False,
        )
    return _session_factory


async def get_db() -> AsyncIterator[AsyncSession]:
    session_factory = get_session_factory()
    async with session_factory() as session:
        yield session


async def close_engine() -> None:
    global _engine, _session_factory
    if _engine is not None:
        await _engine.dispose()
        _engine = None
        _session_factory = None


async def check_postgres_health() -> dict[str, Any]:
    """Verify PostgreSQL connectivity and pgvector extension availability."""
    try:
        engine = get_engine()
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
            ext_result = await conn.execute(
                text("SELECT extname FROM pg_extension WHERE extname IN ('vector', 'pg_trgm')")
            )
            extensions = sorted(row[0] for row in ext_result.fetchall())
        if "vector" not in extensions:
            return {
                "status": "error",
                "error": "Required PostgreSQL extension 'vector' is not installed.",
                "extensions": extensions,
            }
        return {
            "status": "ok",
            "extensions": extensions,
        }
    except (SQLAlchemyError, OSError, TimeoutError):
        logger.warning("PostgreSQL health probe failed", exc_info=True)
        return {
            "status": "error",
            "error": "database unavailable",
        }

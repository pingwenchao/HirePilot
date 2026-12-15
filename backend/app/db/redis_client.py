import logging
from typing import Any

import redis.asyncio as aioredis
from redis.exceptions import RedisError

from app.config import get_settings

logger = logging.getLogger("hirepilot.db.redis")

_redis_client: aioredis.Redis | None = None


def get_redis() -> aioredis.Redis:
    global _redis_client
    if _redis_client is None:
        settings = get_settings()
        _redis_client = aioredis.from_url(
            settings.redis_url,
            encoding="utf-8",
            decode_responses=True,
            socket_timeout=5.0,
            socket_connect_timeout=5.0,
            health_check_interval=30,
        )
    return _redis_client


async def close_redis() -> None:
    global _redis_client
    if _redis_client is not None:
        client = _redis_client
        _redis_client = None
        try:
            await client.aclose()
        except RuntimeError:
            pass


async def check_redis_health() -> dict[str, Any]:
    """Verify Redis connectivity via PING."""
    try:
        client = get_redis()
        pong = await client.ping()
        return {
            "status": "ok" if pong else "error",
        }
    except (RedisError, OSError, TimeoutError):
        logger.warning("Redis health probe failed", exc_info=True)
        return {
            "status": "error",
            "error": "redis unavailable",
        }

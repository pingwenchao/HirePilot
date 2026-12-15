import logging

from fastapi import HTTPException, Request, status
from redis.exceptions import RedisError

from app.db.redis_client import get_redis

logger = logging.getLogger("hirepilot.auth.rate_limit")


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        first = forwarded.split(",")[0].strip()
        if first:
            return first
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


async def enforce_rate_limit(
    request: Request,
    *,
    bucket: str,
    max_requests: int = 20,
    window_seconds: int = 600,
) -> None:
    """Sliding-window Redis IP rate limiter; fails open if Redis is unavailable."""
    ip = _client_ip(request)
    key = f"hirepilot:rl:{bucket}:{ip}"
    try:
        redis = get_redis()
        count = int(await redis.incr(key))
        if count == 1:
            await redis.expire(key, window_seconds)
        if count > max_requests:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many requests. Please wait a few minutes and try again.",
            )
    except HTTPException:
        raise
    except (RedisError, OSError, ValueError, TypeError) as exc:
        logger.debug("Rate limiter bypassed (Redis unavailable for %s): %s", bucket, exc)

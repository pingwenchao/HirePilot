import ipaddress
import logging

from fastapi import HTTPException, Request, status
from redis.exceptions import RedisError

from app.config import get_settings
from app.db.redis_client import get_redis

logger = logging.getLogger("hirepilot.auth.rate_limit")

_ATOMIC_INCR_EXPIRE_LUA = """
local count = redis.call('INCR', KEYS[1])
if count == 1 then
    redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
return count
"""


def _trusted_proxy_networks() -> list[ipaddress.IPv4Network | ipaddress.IPv6Network]:
    raw = get_settings().trusted_proxy_cidrs.strip()
    if not raw:
        return []
    nets: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for part in raw.split(","):
        candidate = part.strip()
        if not candidate:
            continue
        try:
            nets.append(ipaddress.ip_network(candidate, strict=False))
        except ValueError:
            continue
    return nets


def _is_trusted_proxy(ip_str: str, nets: list[ipaddress.IPv4Network | ipaddress.IPv6Network]) -> bool:
    if not nets or not ip_str:
        return False
    try:
        addr = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    return any(addr in net for net in nets)


def _client_ip(request: Request) -> str:
    peer_ip = request.client.host if (request.client and request.client.host) else ""
    trusted_nets = _trusted_proxy_networks()
    if trusted_nets and _is_trusted_proxy(peer_ip, trusted_nets):
        forwarded = request.headers.get("x-forwarded-for", "")
        if forwarded:
            hops = [part.strip() for part in forwarded.split(",") if part.strip()]
            # Walk right-to-left skipping trusted reverse proxies; return the first untrusted client IP.
            for hop in reversed(hops):
                if not _is_trusted_proxy(hop, trusted_nets):
                    return hop
            if hops:
                return hops[0]
    if peer_ip:
        return peer_ip
    return "unknown"


async def enforce_rate_limit(
    request: Request,
    *,
    bucket: str,
    max_requests: int = 20,
    window_seconds: int = 600,
) -> None:
    """Atomic fixed-window Redis IP rate limiter; ignores untrusted X-Forwarded-For."""
    ip = _client_ip(request)
    key = f"hirepilot:rl:{bucket}:{ip}"
    try:
        redis = get_redis()
        if hasattr(redis, "eval"):
            count = int(await redis.eval(_ATOMIC_INCR_EXPIRE_LUA, 1, key, str(window_seconds)))
        else:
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

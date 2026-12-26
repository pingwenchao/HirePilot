import json
from typing import Any

import redis.asyncio as aioredis
from redis.exceptions import ResponseError

from app.config import get_settings

PARSE_CACHE_PREFIX = "parse:v1:"
PARSE_CACHE_TTL_SECONDS = 7 * 24 * 3600
BATCH_EVENTS_PREFIX = "hirepilot:events:"
ENQUEUED_DEDUP_PREFIX = "hirepilot:enqueued:"
ENQUEUED_DEDUP_TTL_SECONDS = 900
TASK_LOCK_PREFIX = "hirepilot:lock:task:"
EVAL_LOCK_PREFIX = "hirepilot:lock:eval:"
WORKER_HEARTBEAT_REDIS_KEY = "hirepilot:worker:heartbeat"


def parse_cache_key(
    file_sha256: str,
    owner_id: str | None = None,
    workspace_id: str | None = None,
) -> str:
    if workspace_id:
        return f"parse:v2:ws:{workspace_id}:{file_sha256}"
    if owner_id:
        return f"parse:v2:{owner_id}:{file_sha256}"
    return f"{PARSE_CACHE_PREFIX}{file_sha256}"


def batch_events_channel(batch_id: str) -> str:
    return f"{BATCH_EVENTS_PREFIX}{batch_id}"


def enqueued_dedup_key(task_id: str) -> str:
    return f"{ENQUEUED_DEDUP_PREFIX}{task_id}"


def task_lock_key(task_id: str) -> str:
    return f"{TASK_LOCK_PREFIX}{task_id}"


def eval_lock_key(eval_run_id: str) -> str:
    return f"{EVAL_LOCK_PREFIX}{eval_run_id}"


async def ensure_consumer_group(
    redis: aioredis.Redis,
    stream_key: str,
    group_name: str,
) -> None:
    """Create the consumer group starting at ID 0 so pre-enqueued messages are never skipped."""
    try:
        await redis.xgroup_create(name=stream_key, groupname=group_name, id="0", mkstream=True)
    except ResponseError as exc:
        if "BUSYGROUP" not in str(exc):
            raise


async def get_parse_cache(
    redis: aioredis.Redis,
    file_sha256: str,
    owner_id: str | None = None,
    workspace_id: str | None = None,
) -> dict[str, Any] | None:
    raw = await redis.get(
        parse_cache_key(file_sha256, owner_id=owner_id, workspace_id=workspace_id)
    )
    if not raw:
        return None
    return json.loads(raw)


async def set_parse_cache(
    redis: aioredis.Redis,
    file_sha256: str,
    payload: dict[str, Any],
    ttl_seconds: int = PARSE_CACHE_TTL_SECONDS,
    owner_id: str | None = None,
    workspace_id: str | None = None,
) -> None:
    await redis.set(
        parse_cache_key(file_sha256, owner_id=owner_id, workspace_id=workspace_id),
        json.dumps(payload, ensure_ascii=False),
        ex=ttl_seconds,
    )


async def enqueue_task(
    redis: aioredis.Redis,
    stream_key: str,
    task_id: str,
    batch_id: str,
    file_path: str,
    *,
    enqueued_ttl_seconds: int = ENQUEUED_DEDUP_TTL_SECONDS,
) -> str:
    maxlen = get_settings().redis_stream_maxlen
    message_id: str = await redis.xadd(
        stream_key,
        {
            "task_id": task_id,
            "batch_id": batch_id,
            "file_path": file_path,
        },
        maxlen=maxlen if maxlen > 0 else None,
        approximate=True,
    )
    if enqueued_ttl_seconds > 0:
        await redis.set(enqueued_dedup_key(task_id), "1", ex=enqueued_ttl_seconds)
    return message_id


async def enqueue_eval_run(
    redis: aioredis.Redis,
    *,
    stream_key: str,
    eval_run_id: str,
    owner_id: str | None = None,
    workspace_id: str | None = None,
) -> str:
    maxlen = get_settings().redis_stream_maxlen
    message_id: str = await redis.xadd(
        stream_key,
        {
            "job_type": "eval_run",
            "eval_run_id": eval_run_id,
            "owner_id": owner_id or "",
            "workspace_id": workspace_id or "",
        },
        maxlen=maxlen if maxlen > 0 else None,
        approximate=True,
    )
    return message_id


async def send_to_dlq(
    redis: aioredis.Redis,
    dlq_key: str,
    task_id: str,
    batch_id: str,
    error: str,
    original_message_id: str,
) -> str:
    maxlen = get_settings().redis_dlq_maxlen
    dlq_id: str = await redis.xadd(
        dlq_key,
        {
            "task_id": task_id,
            "batch_id": batch_id,
            "error": error[:1000],
            "original_message_id": original_message_id,
        },
        maxlen=maxlen if maxlen > 0 else None,
        approximate=True,
    )
    return dlq_id


async def purge_workspace_parse_cache(redis: aioredis.Redis, workspace_id: str) -> int:
    """Best-effort delete of all cached resume parses scoped to a dissolved workspace."""
    pattern = f"parse:v2:ws:{workspace_id}:*"
    deleted = 0
    cursor = 0
    while True:
        cursor, keys = await redis.scan(cursor=cursor, match=pattern, count=200)
        if keys:
            deleted += int(await redis.delete(*keys))
        if cursor == 0:
            break
    return deleted


async def claim_stale_messages(
    redis: aioredis.Redis,
    stream_key: str,
    group_name: str,
    consumer_name: str,
    min_idle_ms: int,
    count: int = 10,
) -> list[tuple[str, dict[str, str]]]:
    """Reclaim unacknowledged pending entries whose consumer died or timed out."""
    result = await redis.xautoclaim(
        name=stream_key,
        groupname=group_name,
        consumername=consumer_name,
        min_idle_time=min_idle_ms,
        start_id="0-0",
        count=count,
    )
    # redis-py returns (next_start_id, messages, deleted_ids)
    if len(result) >= 2:
        return list(result[1])
    return []


async def publish_batch_event(
    redis: aioredis.Redis,
    batch_id: str,
    event: dict[str, Any],
) -> None:
    await redis.publish(
        batch_events_channel(batch_id),
        json.dumps(event, ensure_ascii=False),
    )

import asyncio
import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.responses import StreamingResponse
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db.models import ResumeTask, ScreeningBatch
from app.db.redis_client import get_redis
from app.db.session import get_db
from app.queue.streams import (
    batch_events_channel,
    enqueue_task,
    ensure_consumer_group,
    get_parse_cache,
)
from app.schemas import (
    BatchCreateResponse,
    BatchDetailResponse,
    RetryFailedResponse,
    TaskSummary,
)
from app.services.storage import compute_sha256, sanitize_filename, save_uploaded_file

router = APIRouter(prefix="/api/v1/batches", tags=["batches"])


@router.get("")
async def list_batches(
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: int = 20,
) -> dict[str, object]:
    result = await db.execute(
        select(ScreeningBatch)
        .order_by(desc(ScreeningBatch.created_at))
        .limit(min(limit, 100))
    )
    batches = result.scalars().all()
    return {
        "count": len(batches),
        "items": [
            {
                "id": str(b.id),
                "job_title": b.job_title,
                "status": b.status,
                "total_files": b.total_files,
                "completed_files": b.completed_files,
                "failed_files": b.failed_files,
                "total_tokens": b.total_tokens,
                "estimated_cost": float(b.estimated_cost),
                "created_at": b.created_at.isoformat(),
            }
            for b in batches
        ],
    }


@router.post(
    "",
    response_model=BatchCreateResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def create_batch(
    job_title: Annotated[str, Form(...)],
    jd_text: Annotated[str, Form(...)],
    files: Annotated[list[UploadFile], File(...)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BatchCreateResponse:
    if not files:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one resume file must be uploaded.",
        )

    settings = get_settings()
    redis = get_redis()
    await ensure_consumer_group(redis, settings.redis_stream_key, settings.redis_consumer_group)

    batch_id = uuid4()
    batch = ScreeningBatch(
        id=batch_id,
        job_title=job_title.strip(),
        jd_text=jd_text.strip(),
        status="PENDING",
        total_files=len(files),
    )
    db.add(batch)

    enqueued_payloads: list[tuple[UUID, str]] = []
    cached_files = 0

    for upload in files:
        raw_bytes = await upload.read()
        filename = upload.filename or "resume.pdf"
        file_sha256 = compute_sha256(raw_bytes)
        task_id = uuid4()

        saved_path = save_uploaded_file(
            settings.upload_dir,
            batch_id=batch_id,
            task_id=task_id,
            filename=filename,
            content=raw_bytes,
        )

        cached_parse = await get_parse_cache(redis, file_sha256)
        raw_text = None
        parsed_sections = None
        checkpoint_state = None
        if cached_parse is not None:
            cached_files += 1
            raw_text = cached_parse.get("raw_text")
            parsed_sections = cached_parse.get("parsed_sections")
            checkpoint_state = {
                "cache_hit": True,
                "completed_stages": ["PARSING"],
                "raw_text": raw_text,
                "parsed_sections": parsed_sections,
            }

        task = ResumeTask(
            id=task_id,
            batch_id=batch_id,
            filename=filename,
            file_sha256=file_sha256,
            raw_text=raw_text,
            parsed_sections=parsed_sections,
            status="PENDING",
            checkpoint_state=checkpoint_state,
        )
        db.add(task)
        enqueued_payloads.append((task_id, str(saved_path)))

    await db.commit()

    for task_id, saved_path in enqueued_payloads:
        await enqueue_task(
            redis,
            stream_key=settings.redis_stream_key,
            task_id=str(task_id),
            batch_id=str(batch_id),
            file_path=saved_path,
        )

    return BatchCreateResponse(
        batch_id=batch_id,
        job_title=batch.job_title,
        status=batch.status,
        total_files=len(files),
        cached_files=cached_files,
        task_ids=[tid for tid, _ in enqueued_payloads],
    )


@router.get("/{batch_id}", response_model=BatchDetailResponse)
async def get_batch(
    batch_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BatchDetailResponse:
    batch = await db.get(ScreeningBatch, batch_id)
    if batch is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found")

    result = await db.execute(
        select(ResumeTask)
        .where(ResumeTask.batch_id == batch_id)
        .order_by(desc(ResumeTask.final_score).nulls_last(), ResumeTask.created_at.asc())
    )
    tasks = list(result.scalars().all())
    cache_hits = sum(
        1 for t in tasks if isinstance(t.checkpoint_state, dict) and t.checkpoint_state.get("cache_hit")
    )
    cache_hit_rate = round(cache_hits / len(tasks), 4) if tasks else 0.0

    return BatchDetailResponse(
        id=batch.id,
        job_title=batch.job_title,
        jd_text=batch.jd_text,
        rubric_json=batch.rubric_json,
        status=batch.status,
        total_files=batch.total_files,
        completed_files=batch.completed_files,
        failed_files=batch.failed_files,
        total_tokens=batch.total_tokens,
        estimated_cost=float(batch.estimated_cost),
        cache_hit_count=cache_hits,
        cache_hit_rate=cache_hit_rate,
        created_at=batch.created_at,
        updated_at=batch.updated_at,
        tasks=[TaskSummary.model_validate(t) for t in tasks],
    )


@router.get("/{batch_id}/events")
async def stream_batch_events(
    batch_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> StreamingResponse:
    batch = await db.get(ScreeningBatch, batch_id)
    if batch is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found")

    initial_snapshot = {
        "batch_id": str(batch.id),
        "status": batch.status,
        "completed": batch.completed_files,
        "failed": batch.failed_files,
        "total": batch.total_files,
    }
    already_done = batch.status in {"COMPLETED", "PARTIAL_FAILED"}

    async def event_generator() -> AsyncIterator[str]:
        yield f"event: snapshot\ndata: {json.dumps(initial_snapshot, ensure_ascii=False)}\n\n"
        if already_done:
            yield f"event: done\ndata: {json.dumps(initial_snapshot, ensure_ascii=False)}\n\n"
            return

        redis = get_redis()
        pubsub = redis.pubsub()
        channel = batch_events_channel(str(batch_id))
        await pubsub.subscribe(channel)
        try:
            while True:
                message = await pubsub.get_message(
                    ignore_subscribe_messages=True,
                    timeout=1.0,
                )
                if message is None:
                    yield ": keepalive\n\n"
                    await asyncio.sleep(0.05)
                    continue

                raw_data = message.get("data")
                if not isinstance(raw_data, str):
                    continue
                yield f"event: progress\ndata: {raw_data}\n\n"

                try:
                    payload = json.loads(raw_data)
                    if payload.get("batch_status") in {"COMPLETED", "PARTIAL_FAILED"}:
                        yield f"event: done\ndata: {raw_data}\n\n"
                        break
                except json.JSONDecodeError:
                    pass
        finally:
            await pubsub.unsubscribe(channel)
            await pubsub.aclose()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/{batch_id}/retry-failed", response_model=RetryFailedResponse)
async def retry_failed_tasks(
    batch_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> RetryFailedResponse:
    batch = await db.get(ScreeningBatch, batch_id)
    if batch is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found")

    result = await db.execute(
        select(ResumeTask).where(
            ResumeTask.batch_id == batch_id,
            ResumeTask.status == "FAILED",
        )
    )
    failed_tasks = list(result.scalars().all())
    if not failed_tasks:
        return RetryFailedResponse(batch_id=batch_id, requeued_count=0, task_ids=[])

    settings = get_settings()
    redis = get_redis()
    await ensure_consumer_group(redis, settings.redis_stream_key, settings.redis_consumer_group)

    requeued_ids: list[UUID] = []
    for task in failed_tasks:
        task.status = "PENDING"
        task.retry_count = 0
        task.error_message = None
        requeued_ids.append(task.id)

    batch.failed_files = 0
    batch.status = "RUNNING"
    await db.commit()

    for task in failed_tasks:
        expected_path = (
            Path(settings.upload_dir)
            / str(batch_id)
            / f"{task.id}_{sanitize_filename(task.filename)}"
        )
        await enqueue_task(
            redis,
            stream_key=settings.redis_stream_key,
            task_id=str(task.id),
            batch_id=str(batch_id),
            file_path=str(expected_path),
        )

    return RetryFailedResponse(
        batch_id=batch_id,
        requeued_count=len(requeued_ids),
        task_ids=requeued_ids,
    )

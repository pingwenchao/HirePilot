import asyncio
import json
import logging
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Annotated, Any
from uuid import UUID, uuid4

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    UploadFile,
    status,
)
from fastapi.responses import StreamingResponse
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db.models import ResumeTask, ScreeningBatch
from app.db.redis_client import get_redis
from app.db.session import get_db, get_session_factory
from app.queue.streams import (
    batch_events_channel,
    enqueue_task,
    ensure_consumer_group,
    get_parse_cache,
)
from app.schemas import (
    BatchCreateResponse,
    BatchDetailResponse,
    BatchListItem,
    BatchListResponse,
    RetryFailedResponse,
    TaskSummary,
)
from app.services.storage import (
    compute_sha256,
    remove_uploaded_files,
    sanitize_filename,
    save_uploaded_file,
)

logger = logging.getLogger("hirepilot.api.batches")

router = APIRouter(prefix="/api/v1/batches", tags=["batches"])

ALLOWED_UPLOAD_EXTENSIONS = frozenset({".pdf", ".txt", ".md"})
TERMINAL_BATCH_STATUSES = frozenset({"COMPLETED", "PARTIAL_FAILED"})


async def _safe_close_pubsub(pubsub: Any, channel: str) -> None:
    try:
        await pubsub.unsubscribe(channel)
    except Exception:
        logger.debug("Ignoring error unsubscribing SSE pubsub channel %s", channel, exc_info=True)
    try:
        await pubsub.aclose()
    except Exception:
        logger.debug("Ignoring error closing SSE pubsub for channel %s", channel, exc_info=True)


def _validate_upload_content(filename: str, raw_bytes: bytes, max_bytes: int) -> None:
    if len(raw_bytes) == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Uploaded file '{filename}' is empty.",
        )
    if len(raw_bytes) > max_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"Uploaded file '{filename}' exceeds max allowed size of {max_bytes // (1024 * 1024)}MB.",
        )
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_UPLOAD_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported file type '{ext or 'none'}' for '{filename}'. Allowed: .pdf, .txt, .md.",
        )
    if ext == ".pdf":
        if not raw_bytes.lstrip().startswith(b"%PDF-"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File '{filename}' is not a valid PDF (missing %PDF- header).",
            )
    else:
        if b"\x00" in raw_bytes:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File '{filename}' contains binary null bytes.",
            )
        try:
            raw_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File '{filename}' is not valid UTF-8 text.",
            ) from exc


@router.get("", response_model=BatchListResponse)
async def list_batches(
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
) -> BatchListResponse:
    result = await db.execute(
        select(ScreeningBatch)
        .order_by(desc(ScreeningBatch.created_at))
        .limit(limit)
    )
    batches = result.scalars().all()
    return BatchListResponse(
        count=len(batches),
        items=[
            BatchListItem(
                id=str(b.id),
                job_title=b.job_title,
                status=b.status,
                total_files=b.total_files,
                completed_files=b.completed_files,
                failed_files=b.failed_files,
                total_tokens=b.total_tokens,
                estimated_cost=float(b.estimated_cost),
                created_at=b.created_at.isoformat(),
            )
            for b in batches
        ],
    )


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
    clean_title = job_title.strip()
    if not clean_title or len(clean_title) > 128:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="job_title must be between 1 and 128 characters.",
        )

    clean_jd = jd_text.strip()
    if not clean_jd:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="jd_text must not be empty.",
        )

    settings = get_settings()
    if not files:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one resume file must be uploaded.",
        )
    if len(files) > settings.max_batch_files:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"At most {settings.max_batch_files} files may be uploaded per batch.",
        )

    staged_uploads: list[tuple[str, bytes]] = []
    for upload in files:
        raw_name = (upload.filename or "resume.pdf").strip()
        if not raw_name or len(raw_name) > 255:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Uploaded filename must be between 1 and 255 characters.",
            )
        filename = Path(raw_name).name.strip() or "resume.pdf"
        if len(filename) > 255:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Uploaded filename must not exceed 255 characters.",
            )
        raw_bytes = await upload.read(settings.max_upload_file_bytes + 1)
        _validate_upload_content(filename, raw_bytes, settings.max_upload_file_bytes)
        staged_uploads.append((filename, raw_bytes))

    redis = get_redis()
    await ensure_consumer_group(redis, settings.redis_stream_key, settings.redis_consumer_group)

    batch_id = uuid4()
    batch = ScreeningBatch(
        id=batch_id,
        job_title=clean_title,
        jd_text=clean_jd,
        status="PENDING",
        total_files=len(staged_uploads),
    )
    db.add(batch)

    enqueued_payloads: list[tuple[UUID, str]] = []
    saved_paths: list[Path] = []
    cached_files = 0

    try:
        for filename, raw_bytes in staged_uploads:
            file_sha256 = compute_sha256(raw_bytes)
            task_id = uuid4()

            saved_path = await asyncio.to_thread(
                save_uploaded_file,
                settings.upload_dir,
                batch_id,
                task_id,
                filename,
                raw_bytes,
            )
            saved_paths.append(saved_path)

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
    except Exception:
        await db.rollback()
        if saved_paths:
            await asyncio.to_thread(remove_uploaded_files, saved_paths)
        raise

    for task_id, saved_path in enqueued_payloads:
        try:
            await enqueue_task(
                redis,
                stream_key=settings.redis_stream_key,
                task_id=str(task_id),
                batch_id=str(batch_id),
                file_path=saved_path,
            )
        except Exception:
            logger.exception(
                "Failed to enqueue task %s for batch %s; left PENDING for orphan sweeper recovery.",
                task_id,
                batch_id,
            )

    return BatchCreateResponse(
        batch_id=batch_id,
        job_title=batch.job_title,
        status=batch.status,
        total_files=len(staged_uploads),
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
    request: Request,
) -> StreamingResponse:
    session_factory = get_session_factory()
    channel = batch_events_channel(str(batch_id))

    # Subscribe to Redis Pub/Sub BEFORE taking the initial DB snapshot to prevent race conditions
    # where a batch completes between snapshot read and subscribe.
    redis = get_redis()
    pubsub = redis.pubsub()
    await pubsub.subscribe(channel)

    try:
        async with session_factory() as db:
            batch = await db.get(ScreeningBatch, batch_id)
            if batch is None:
                await _safe_close_pubsub(pubsub, channel)
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found")

            initial_snapshot = {
                "batch_id": str(batch.id),
                "status": batch.status,
                "batch_status": batch.status,
                "completed": batch.completed_files,
                "failed": batch.failed_files,
                "total": batch.total_files,
            }
            already_done = batch.status in TERMINAL_BATCH_STATUSES
    except Exception:
        await _safe_close_pubsub(pubsub, channel)
        raise

    if already_done:
        await _safe_close_pubsub(pubsub, channel)

    async def event_generator() -> AsyncIterator[str]:
        try:
            yield f"event: snapshot\ndata: {json.dumps(initial_snapshot, ensure_ascii=False)}\n\n"
            if already_done:
                yield f"event: done\ndata: {json.dumps(initial_snapshot, ensure_ascii=False)}\n\n"
                return

            while True:
                if await request.is_disconnected():
                    break

                message = await pubsub.get_message(
                    ignore_subscribe_messages=True,
                    timeout=1.0,
                )
                if message is None:
                    if await request.is_disconnected():
                        break
                    # Periodically re-check DB terminal status via a short-lived session so
                    # streams never hang forever if a pub/sub event was missed.
                    async with session_factory() as db:
                        latest = await db.get(ScreeningBatch, batch_id)
                    if latest is None:
                        break
                    if latest.status in TERMINAL_BATCH_STATUSES:
                        final_payload = {
                            "batch_id": str(latest.id),
                            "status": latest.status,
                            "batch_status": latest.status,
                            "completed": latest.completed_files,
                            "failed": latest.failed_files,
                            "total": latest.total_files,
                        }
                        yield f"event: done\ndata: {json.dumps(final_payload, ensure_ascii=False)}\n\n"
                        break
                    yield ": keepalive\n\n"
                    await asyncio.sleep(0.05)
                    continue

                raw_data = message.get("data")
                if not isinstance(raw_data, str):
                    continue
                yield f"event: progress\ndata: {raw_data}\n\n"

                try:
                    payload = json.loads(raw_data)
                    if payload.get("batch_status") in TERMINAL_BATCH_STATUSES:
                        yield f"event: done\ndata: {raw_data}\n\n"
                        break
                except json.JSONDecodeError:
                    pass
        finally:
            if not already_done:
                await _safe_close_pubsub(pubsub, channel)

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
    batch_res = await db.execute(
        select(ScreeningBatch)
        .where(ScreeningBatch.id == batch_id)
        .with_for_update()
    )
    batch = batch_res.scalar_one_or_none()
    if batch is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found")

    result = await db.execute(
        select(ResumeTask)
        .where(
            ResumeTask.batch_id == batch_id,
            ResumeTask.status == "FAILED",
        )
        .with_for_update()
    )
    failed_tasks = list(result.scalars().all())
    if not failed_tasks:
        return RetryFailedResponse(batch_id=batch_id, requeued_count=0, task_ids=[])

    settings = get_settings()
    redis = get_redis()
    try:
        await ensure_consumer_group(redis, settings.redis_stream_key, settings.redis_consumer_group)
    except Exception:
        logger.exception(
            "Unable to ensure Redis consumer group during retry-failed for batch %s; "
            "tasks will still be reset to PENDING for sweeper recovery.",
            batch_id,
        )

    requeued_ids: list[UUID] = []
    for task in failed_tasks:
        task.status = "PENDING"
        task.retry_count = 0
        task.error_message = None
        requeued_ids.append(task.id)

    await db.flush()
    completed_q = await db.execute(
        select(func.count(ResumeTask.id)).where(
            ResumeTask.batch_id == batch_id,
            ResumeTask.status == "SUCCEEDED",
        )
    )
    failed_q = await db.execute(
        select(func.count(ResumeTask.id)).where(
            ResumeTask.batch_id == batch_id,
            ResumeTask.status == "FAILED",
        )
    )
    batch.completed_files = int(completed_q.scalar_one())
    batch.failed_files = int(failed_q.scalar_one())
    batch.status = "RUNNING"
    await db.commit()

    for task in failed_tasks:
        expected_path = (
            Path(settings.upload_dir)
            / str(batch_id)
            / f"{task.id}_{sanitize_filename(task.filename)}"
        )
        try:
            await enqueue_task(
                redis,
                stream_key=settings.redis_stream_key,
                task_id=str(task.id),
                batch_id=str(batch_id),
                file_path=str(expected_path),
            )
        except Exception:
            logger.exception(
                "Failed to re-enqueue retried task %s for batch %s; left PENDING for orphan sweeper.",
                task.id,
                batch_id,
            )

    return RetryFailedResponse(
        batch_id=batch_id,
        requeued_count=len(requeued_ids),
        task_ids=requeued_ids,
    )

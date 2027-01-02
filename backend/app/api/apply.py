"""Public Apply Portal configuration and unauthenticated candidate intake API (#22)."""

from __future__ import annotations

import asyncio
import io
import logging
import secrets
import zipfile
import zlib
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import (
    consume_free_resume_quota,
    get_current_user,
    get_user_quota,
    verify_batch_access,
)
from app.auth.rate_limit import enforce_rate_limit
from app.config import get_settings
from app.db.models import ResumeTask, ScreeningBatch, User, Workspace
from app.db.redis_client import get_redis
from app.db.session import get_db
from app.queue.streams import enqueue_task, ensure_consumer_group
from app.schemas import (
    ApplyPortalConfigResponse,
    ApplyPortalUpdateRequest,
    PublicApplyMetaResponse,
    PublicApplySubmitResponse,
)
from app.services.storage import StagedUpload, compute_sha256, move_staged_file, sanitize_filename
from app.services.zip_intake import ALLOWED_RESUME_EXTS, normalize_source_channel

logger = logging.getLogger("hirepilot.api.apply")

router = APIRouter(prefix="/api/v1/batches", tags=["apply-portal"])
public_router = APIRouter(prefix="/api/v1/public/apply", tags=["public-apply"])

ALLOWED_PUBLIC_CHANNELS = frozenset({"direct_apply", "referral", "agency", "linkedin", "boss", "liepin"})


def _is_apply_open(batch: ScreeningBatch) -> tuple[bool, str | None, int]:
    max_sub = int(getattr(batch, "apply_max_submissions", 100) or 100)
    cur_sub = int(getattr(batch, "total_files", 0) or 0)
    remaining = max(0, max_sub - cur_sub)
    if not bool(getattr(batch, "apply_enabled", False)):
        return False, "closed", remaining
    exp = getattr(batch, "apply_expires_at", None)
    if exp is not None:
        exp_dt = exp if exp.tzinfo is not None else exp.replace(tzinfo=UTC)
        if exp_dt <= datetime.now(UTC):
            return False, "expired", remaining
    if remaining <= 0:
        return False, "full", 0
    return True, None, remaining


def _validate_public_upload_bytes(filename: str, data: bytes, max_bytes: int) -> None:
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_RESUME_EXTS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only PDF, DOCX, TXT, and MD resumes are accepted.",
        )
    if not data or len(data) > max_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Resume file must be non-empty and under {max_bytes // (1024 * 1024)} MB.",
        )
    if ext == ".pdf" and not data[:64].lstrip().startswith(b"%PDF-"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is not a valid PDF document.",
        )
    if ext == ".docx":
        if len(data) < 4 or data[:4] != b"PK\x03\x04":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Uploaded file is not a valid DOCX document.",
            )
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as zf:
                if "word/document.xml" not in zf.namelist():
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Uploaded DOCX archive is missing document content.",
                    )
                if zf.getinfo("word/document.xml").file_size > max_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="DOCX uncompressed content exceeds safe size limit.",
                    )
        except HTTPException:
            raise
        except (zipfile.BadZipFile, zlib.error, RuntimeError, OSError) as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Corrupted or encrypted DOCX file.",
            ) from exc


@router.patch("/{batch_id}/apply-portal", response_model=ApplyPortalConfigResponse)
async def update_batch_apply_portal(
    batch_id: UUID,
    payload: ApplyPortalUpdateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ApplyPortalConfigResponse:
    batch = await db.get(ScreeningBatch, batch_id)
    await verify_batch_access(db, batch, current_user, require_write=True)

    if payload.regenerate_slug or not getattr(batch, "apply_slug", None):
        batch.apply_slug = secrets.token_urlsafe(12)
    if payload.apply_enabled is not None:
        batch.apply_enabled = payload.apply_enabled
    if payload.clear_expiry:
        batch.apply_expires_at = None
    elif payload.expires_in_days is not None:
        batch.apply_expires_at = datetime.now(UTC) + timedelta(days=payload.expires_in_days)
    if payload.max_submissions is not None:
        batch.apply_max_submissions = payload.max_submissions

    await db.commit()
    await db.refresh(batch)

    slug = str(batch.apply_slug or "")
    return ApplyPortalConfigResponse(
        batch_id=batch.id,
        apply_slug=slug,
        apply_path=f"/apply/{slug}",
        apply_enabled=bool(batch.apply_enabled),
        apply_expires_at=batch.apply_expires_at,
        apply_max_submissions=int(batch.apply_max_submissions or 100),
        current_submissions=int(batch.total_files or 0),
    )


@public_router.get("/{slug}", response_model=PublicApplyMetaResponse)
async def get_public_apply_meta(
    slug: str,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PublicApplyMetaResponse:
    await enforce_rate_limit(request, bucket="public_apply_meta", max_requests=60, window_seconds=600)
    clean_slug = slug.strip()
    batch = (
        await db.execute(
            select(ScreeningBatch).where(ScreeningBatch.apply_slug == clean_slug)
        )
    ).scalar_one_or_none()
    if batch is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Apply portal not found.")

    is_open, closed_reason, remaining = _is_apply_open(batch)
    raw_jd = str(batch.jd_text or "").strip()
    jd_summary = raw_jd[:1200]
    return PublicApplyMetaResponse(
        slug=clean_slug,
        job_title=batch.job_title,
        job_family=getattr(batch, "job_family", "engineering") or "engineering",
        jd_summary=jd_summary,
        is_open=is_open,
        closed_reason=closed_reason,
        remaining_slots=remaining,
        expires_at=getattr(batch, "apply_expires_at", None),
    )


@public_router.post(
    "/{slug}",
    response_model=PublicApplySubmitResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def submit_public_application(
    slug: str,
    request: Request,
    file: Annotated[UploadFile, File(...)],
    db: Annotated[AsyncSession, Depends(get_db)],
    candidate_name: Annotated[str | None, Form()] = None,
    source_channel: Annotated[str | None, Form()] = None,
    website: Annotated[str | None, Form()] = None,
) -> PublicApplySubmitResponse:
    # Anti-spam honeypot field — bots filling hidden input are rejected immediately
    if website and website.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid application submission.",
        )

    await enforce_rate_limit(request, bucket="public_apply_submit", max_requests=10, window_seconds=600)
    clean_slug = slug.strip()
    batch = (
        await db.execute(
            select(ScreeningBatch)
            .where(ScreeningBatch.apply_slug == clean_slug)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if batch is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Apply portal not found.")

    is_open, closed_reason, _remaining = _is_apply_open(batch)
    if not is_open:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"This apply portal is currently {closed_reason}.",
        )

    settings = get_settings()
    raw_bytes = await file.read(settings.max_upload_file_bytes + 1)
    raw_name = sanitize_filename(Path(file.filename or "resume.pdf").name.strip() or "resume.pdf")
    _validate_public_upload_bytes(raw_name, raw_bytes, settings.max_upload_file_bytes)

    clean_cand = (candidate_name or "").strip()[:60]
    display_filename = raw_name
    if clean_cand:
        ext = Path(raw_name).suffix.lower() or ".pdf"
        safe_cand = sanitize_filename(f"{clean_cand}_{raw_name}")
        display_filename = safe_cand if safe_cand.lower().endswith(ext) else f"{safe_cand}{ext}"

    channel = normalize_source_channel(source_channel, default="direct_apply")
    if channel not in ALLOWED_PUBLIC_CHANNELS:
        channel = "direct_apply"

    # Check batch owner / workspace quota before accepting public submission
    owner = await db.get(User, batch.owner_id) if batch.owner_id is not None else None
    ws = await db.get(Workspace, batch.workspace_id) if batch.workspace_id is not None else None
    if owner is not None:
        quota = get_user_quota(owner, ws)
        if (
            not quota["byok_unlocked"]
            and quota["free_resumes_limit"] is not None
            and int(quota["free_resumes_used"]) + 1 > int(quota["free_resumes_limit"])
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This role has temporarily paused accepting new applications.",
            )

    task_id = uuid4()
    staged = StagedUpload(
        filename=display_filename,
        file_sha256=compute_sha256(raw_bytes),
        raw_bytes=raw_bytes,
    )
    saved_path = await asyncio.to_thread(
        move_staged_file,
        settings.upload_dir,
        batch.id,
        task_id,
        staged,
    )

    task = ResumeTask(
        id=task_id,
        batch_id=batch.id,
        filename=display_filename,
        file_sha256=staged.file_sha256,
        source_channel=channel,
        status="PENDING",
        checkpoint_state={
            "source_channel": channel,
            "public_apply": True,
            "billing_mode": getattr(batch, "billing_mode", "free") or "free",
            "billed_user_id": str(batch.owner_id) if batch.owner_id else "",
        },
    )
    db.add(task)
    batch.total_files = int(batch.total_files or 0) + 1
    if batch.status in {"COMPLETED", "PARTIAL_FAILED"}:
        batch.status = "RUNNING"
    if owner is not None:
        await consume_free_resume_quota(db, owner, 1, workspace=ws)
    await db.commit()

    try:
        redis = get_redis()
        await ensure_consumer_group(redis, settings.redis_stream_key, settings.redis_consumer_group)
        await enqueue_task(
            redis,
            stream_key=settings.redis_stream_key,
            task_id=str(task_id),
            batch_id=str(batch.id),
            file_path=str(saved_path),
        )
    except Exception:
        logger.exception("Failed to enqueue public apply task %s for batch %s", task_id, batch.id)

    return PublicApplySubmitResponse(
        accepted=True,
        submission_ref=str(task_id)[:8].upper(),
        job_title=batch.job_title,
        source_channel=channel,
        message="Application received successfully and queued for review.",
    )

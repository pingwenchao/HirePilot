import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import ActiveScope, get_active_scope, get_current_user, verify_batch_access
from app.auth.rate_limit import enforce_rate_limit
from app.db.models import (
    InterviewScorecard,
    ResumeTask,
    ScreeningBatch,
    ShareLink,
    User,
    WorkspaceMember,
)
from app.db.session import get_db
from app.schemas import (
    PublicShareBatchOut,
    PublicShareResponse,
    PublicShareTaskOut,
    RecommendationReportResponse,
    ShareLinkListResponse,
    ShareLinkOut,
)
from app.services.pii_redactor import blind_candidate_label
from app.services.recommendation_report import build_deterministic_recommendation_report

router = APIRouter(prefix="/api/v1/shares", tags=["shares"])
public_router = APIRouter(prefix="/api/v1/public/shares", tags=["public-shares"])


class ShareCreateRequest(BaseModel):
    batch_id: UUID
    task_id: UUID | None = None
    expires_in_hours: int | None = Field(default=168, ge=1, le=8760)


def _to_public_task(task: ResumeTask) -> PublicShareTaskOut:
    # Strip reviewer_notes, raw_text, and PII-bearing parsed_sections (header/email/phone/prose).
    raw_skills = (
        task.parsed_sections.get("skills")
        if isinstance(task.parsed_sections, dict)
        else None
    )
    sanitized_parsed = (
        {"skills": [str(s) for s in raw_skills[:24] if s]}
        if isinstance(raw_skills, list)
        else None
    )
    safe_checkpoint: dict[str, object] | None = None
    if isinstance(task.checkpoint_state, dict):
        cp_out: dict[str, object] = {}
        raw_trace = task.checkpoint_state.get("trace")
        if isinstance(raw_trace, dict):
            safe_trace: dict[str, object] = {}
            for key in (
                "role_category",
                "execution_mode",
                "planner_cached",
                "cache_hit",
                "github_status",
                "reflection_loops",
                "timings_ms",
            ):
                if key in raw_trace:
                    safe_trace[key] = raw_trace[key]
            raw_hits = raw_trace.get("rag_hits")
            if isinstance(raw_hits, list):
                safe_hits: list[dict[str, object]] = []
                for hit in raw_hits:
                    if not isinstance(hit, dict):
                        continue
                    safe_hit: dict[str, object] = {}
                    for hkey in (
                        "tier_label",
                        "role_category",
                        "section_type",
                        "rrf_score",
                        "rerank_score",
                    ):
                        if hkey in hit:
                            safe_hit[hkey] = hit[hkey]
                    if safe_hit:
                        safe_hits.append(safe_hit)
                safe_trace["rag_hits"] = safe_hits
            if safe_trace:
                cp_out["trace"] = safe_trace
        if "cache_hit" in task.checkpoint_state:
            cp_out["cache_hit"] = bool(task.checkpoint_state["cache_hit"])
        if "degraded" in task.checkpoint_state:
            cp_out["degraded"] = bool(task.checkpoint_state["degraded"])
        if "completed_stages" in task.checkpoint_state and isinstance(
            task.checkpoint_state["completed_stages"], list
        ):
            cp_out["completed_stages"] = [
                str(s) for s in task.checkpoint_state["completed_stages"]
            ]
        safe_checkpoint = cp_out or None

    return PublicShareTaskOut(
        id=task.id,
        filename=task.filename,
        status=task.status,
        final_score=float(task.final_score) if task.final_score is not None else None,
        sub_scores=task.sub_scores,
        evidence_quotes=task.evidence_quotes,
        inflation_flags=task.inflation_flags,
        interview_questions=task.interview_questions,
        github_verification=task.github_verification,
        parsed_sections=sanitized_parsed,
        checkpoint_state=safe_checkpoint,
        model_tier_used=task.model_tier_used,
        pipeline_stage=getattr(task, "pipeline_stage", "NEW") or "NEW",
        token_usage=task.token_usage,
        latency_ms=task.latency_ms,
    )


@router.post("", response_model=ShareLinkOut, status_code=status.HTTP_201_CREATED)
async def create_share_link(
    payload: ShareCreateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ShareLinkOut:
    batch = await db.get(ScreeningBatch, payload.batch_id)
    await verify_batch_access(db, batch, current_user, require_write=True)

    task_filename: str | None = None
    if payload.task_id is not None:
        task = await db.get(ResumeTask, payload.task_id)
        if task is None or task.batch_id != batch.id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
        task_filename = task.filename

    expires_at = (
        datetime.now(UTC) + timedelta(hours=payload.expires_in_hours)
        if payload.expires_in_hours is not None
        else None
    )
    share = ShareLink(
        token=secrets.token_urlsafe(24),
        owner_id=current_user.id,
        workspace_id=getattr(batch, "workspace_id", None),
        batch_id=batch.id,
        task_id=payload.task_id,
        expires_at=expires_at,
        revoked=False,
    )
    db.add(share)
    await db.commit()
    await db.refresh(share)

    return ShareLinkOut(
        id=share.id,
        token=share.token,
        batch_id=share.batch_id,
        task_id=share.task_id,
        batch_job_title=batch.job_title,
        task_filename=task_filename,
        expires_at=share.expires_at,
        revoked=share.revoked,
        created_at=share.created_at,
    )


@router.get("", response_model=ShareLinkListResponse)
async def list_share_links(
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
    batch_id: Annotated[UUID | None, Query()] = None,
) -> ShareLinkListResponse:
    now = datetime.now(UTC)
    stmt = (
        select(ShareLink, ScreeningBatch.job_title, ResumeTask.filename)
        .join(ScreeningBatch, ShareLink.batch_id == ScreeningBatch.id)
        .outerjoin(ResumeTask, ShareLink.task_id == ResumeTask.id)
        .where(
            ShareLink.revoked.is_(False),
            or_(ShareLink.expires_at.is_(None), ShareLink.expires_at > now),
        )
    )
    if scope.workspace_id is not None:
        stmt = stmt.where(ShareLink.workspace_id == scope.workspace_id)
    else:
        stmt = stmt.where(
            ShareLink.workspace_id.is_(None),
            ShareLink.owner_id == scope.user.id,
        )
    stmt = stmt.order_by(desc(ShareLink.created_at)).limit(50)
    if batch_id is not None:
        stmt = stmt.where(ShareLink.batch_id == batch_id)

    rows = (await db.execute(stmt)).all()
    items = [
        ShareLinkOut(
            id=share.id,
            token=share.token,
            batch_id=share.batch_id,
            task_id=share.task_id,
            batch_job_title=job_title or "",
            task_filename=task_filename,
            expires_at=share.expires_at,
            revoked=share.revoked,
            created_at=share.created_at,
        )
        for share, job_title, task_filename in rows
    ]
    return ShareLinkListResponse(count=len(items), items=items)


@router.delete("/{share_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_share_link(
    share_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    share = await db.get(ShareLink, share_id)
    if share is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Share link not found")
    share_ws_id = getattr(share, "workspace_id", None)
    if share_ws_id is not None:
        member = (
            await db.execute(
                select(WorkspaceMember).where(
                    WorkspaceMember.workspace_id == share_ws_id,
                    WorkspaceMember.user_id == current_user.id,
                )
            )
        ).scalar_one_or_none()
        if member is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Share link not found")
        if member.role == "viewer":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Viewers have read-only access in this workspace.",
            )
    elif share.owner_id != current_user.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Share link not found")
    await db.delete(share)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@public_router.get("/{token}", response_model=PublicShareResponse)
async def resolve_public_share(
    token: str,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    locale: Annotated[Literal["en", "zh"], Query()] = "en",
) -> PublicShareResponse:
    await enforce_rate_limit(request, bucket="public_share", max_requests=60, window_seconds=600)
    share = (
        await db.execute(
            select(ShareLink).where(
                ShareLink.token == token.strip(),
                ShareLink.revoked.is_(False),
            )
        )
    ).scalar_one_or_none()
    if share is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Share link not found")

    if share.expires_at is not None:
        exp = share.expires_at if share.expires_at.tzinfo else share.expires_at.replace(tzinfo=UTC)
        if exp <= datetime.now(UTC):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Share link expired")

    batch = await db.get(ScreeningBatch, share.batch_id)
    if batch is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shared batch missing")

    is_blind = bool(getattr(batch, "blind_mode", False))
    is_revealed = getattr(batch, "blind_revealed_at", None) is not None
    mask_blind = is_blind and not is_revealed

    if share.task_id is not None:
        task = await db.get(ResumeTask, share.task_id)
        if task is None or task.batch_id != batch.id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shared task missing")
        pub_task = _to_public_task(task)
        if mask_blind:
            pub_task = pub_task.model_copy(update={"filename": blind_candidate_label(1)})
        raw_scs = (
            (
                await db.execute(
                    select(InterviewScorecard)
                    .where(
                        InterviewScorecard.task_id == task.id,
                        InterviewScorecard.status == "SUBMITTED",
                    )
                    .order_by(InterviewScorecard.submitted_at.asc())
                )
            )
            .scalars()
            .all()
        )
        submitted_scs = (
            [sc for sc in raw_scs if getattr(sc, "status", None) == "SUBMITTED"]
            if isinstance(raw_scs, (list, tuple))
            else []
        )
        one_pager_dict = build_deterministic_recommendation_report(
            task=task,
            batch=batch,
            scorecards=submitted_scs,
            locale=locale,
            audience="executive",
            include_interview_guide=True,
            blind_masked=mask_blind,
            candidate_label=pub_task.filename,
            include_reviewer_notes=False,
        )
        one_pager = RecommendationReportResponse.model_validate(one_pager_dict)
        return PublicShareResponse(
            kind="task",
            created_at=share.created_at,
            expires_at=share.expires_at,
            batch=PublicShareBatchOut(
                id=batch.id,
                job_title=batch.job_title,
                job_family=getattr(batch, "job_family", "engineering") or "engineering",
                jd_text=batch.jd_text,
                rubric_json=batch.rubric_json,
                billing_mode=getattr(batch, "billing_mode", "free") or "free",
                blind_mode=is_blind,
                blind_revealed=is_revealed,
                status=batch.status,
                total_files=batch.total_files,
                completed_files=batch.completed_files,
                failed_files=batch.failed_files,
                created_at=batch.created_at,
                tasks=[pub_task],
            ),
            task=pub_task,
            one_pager=one_pager,
        )

    tasks = (
        await db.execute(
            select(ResumeTask)
            .where(ResumeTask.batch_id == batch.id)
            .order_by(desc(ResumeTask.final_score).nulls_last(), ResumeTask.created_at.asc())
        )
    ).scalars().all()
    pub_tasks: list[PublicShareTaskOut] = []
    for idx, t in enumerate(tasks, start=1):
        pt = _to_public_task(t)
        if mask_blind:
            pt = pt.model_copy(update={"filename": blind_candidate_label(idx)})
        pub_tasks.append(pt)
    return PublicShareResponse(
        kind="batch",
        created_at=share.created_at,
        expires_at=share.expires_at,
        batch=PublicShareBatchOut(
            id=batch.id,
            job_title=batch.job_title,
            job_family=getattr(batch, "job_family", "engineering") or "engineering",
            jd_text=batch.jd_text,
            rubric_json=batch.rubric_json,
            billing_mode=getattr(batch, "billing_mode", "free") or "free",
            blind_mode=is_blind,
            blind_revealed=is_revealed,
            status=batch.status,
            total_files=batch.total_files,
            completed_files=batch.completed_files,
            failed_files=batch.failed_files,
            created_at=batch.created_at,
            tasks=pub_tasks,
        ),
        task=None,
    )

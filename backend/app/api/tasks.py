import logging
import re
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.graph import (
    PROMPT_INJECTION_GUARD,
    escape_resume_delimiters,
    infer_role_category,
    normalize_role_category,
)
from app.agent.memory import list_task_feedback, store_calibration_feedback
from app.agent.role_profiles import get_role_profile, normalize_job_family
from app.auth.deps import (
    ActiveScope,
    consume_free_ai_call_quota,
    consume_free_resume_quota,
    get_active_scope,
    get_current_user,
    get_user_from_header_or_resource_token,
    require_pat_scope,
    resolve_batch_access,
    resolve_effective_byok_override,
    verify_batch_access,
)
from app.auth.rate_limit import enforce_rate_limit
from app.config import get_settings
from app.db.models import (
    CandidateProfile,
    InterviewScorecard,
    OutreachLog,
    ResumeTask,
    ScreeningBatch,
    TaskComment,
    User,
    Workspace,
    WorkspaceMember,
)
from app.db.redis_client import get_redis
from app.db.session import get_db
from app.queue.streams import enqueue_task, ensure_consumer_group
from app.rag.embeddings import EmbeddingServiceError
from app.router.model_router import TieredModelRouter
from app.schemas import (
    CalendarInviteRequest,
    CopilotQuestion,
    CopilotResponse,
    DraftMessageRequest,
    DraftMessageResponse,
    OutreachLogListResponse,
    OutreachLogOut,
    RecommendationReportRequest,
    RecommendationReportResponse,
    SendMessageRequest,
    StageUpdateResponse,
    TalentPoolItem,
    TalentPoolListResponse,
    TaskCommentListResponse,
    TaskCommentOut,
    TaskDetailResponse,
    TaskFeedbackItem,
    TaskFeedbackListResponse,
    TaskRerunResponse,
)
from app.services.audit import record_audit_event
from app.services.calendar_ics import build_interview_ics
from app.services.candidate_identity import (
    build_profile_meta_map,
    mark_profile_rejected_cooldown,
)
from app.services.email_delivery import (
    EmailDeliveryError,
    mask_email_address,
    send_workspace_email,
    validate_no_crlf,
)
from app.services.pii_redactor import (
    blind_candidate_label,
    redact_contact_parsed_sections,
    redact_contact_pii_text,
    redact_parsed_sections,
    redact_pii_text,
)
from app.services.recommendation_report import (
    build_deterministic_recommendation_report,
    generate_recommendation_report_with_llm,
)
from app.services.recruiting_ops import append_stage_transition
from app.services.retention import normalize_governance_policy
from app.services.storage import sanitize_filename

logger = logging.getLogger("hirepilot.api.tasks")

router = APIRouter(prefix="/api/v1/tasks", tags=["tasks"])

VALID_PIPELINE_STAGES = frozenset({"NEW", "SHORTLISTED", "INTERVIEWING", "OFFER", "REJECTED"})
ACTIVE_TASK_STATUSES = frozenset({"PENDING", "PARSING", "ANALYZING", "VERIFYING", "REFLECTING"})
INLINE_MEDIA_TYPES: dict[str, str] = {
    ".pdf": "application/pdf",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}


class StageUpdateRequest(BaseModel):
    pipeline_stage: str | None = None
    reviewer_notes: str | None = Field(default=None, max_length=4000)


async def _get_accessible_task_and_batch(
    db: AsyncSession,
    task_id: UUID,
    user: User,
    *,
    require_write: bool = False,
) -> tuple[ResumeTask, ScreeningBatch, Workspace | None]:
    row = (
        await db.execute(
            select(ResumeTask, ScreeningBatch)
            .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
            .where(ResumeTask.id == task_id)
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    task, batch = row
    ws = await verify_batch_access(db, batch, user, require_write=require_write)
    return task, batch, ws


@router.get("", response_model=TalentPoolListResponse)
async def list_talent_pool(
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
    q: str | None = None,
    min_score: Annotated[float | None, Query(ge=0.0, le=100.0)] = None,
    pipeline_stage: str | None = None,
    flagged_only: bool = False,
    profile_flag: Annotated[Literal["NORMAL", "STARRED", "DO_NOT_HIRE"] | None, Query()] = None,
    cooldown_only: bool = False,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> TalentPoolListResponse:
    if pipeline_stage is not None and pipeline_stage not in VALID_PIPELINE_STAGES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid pipeline_stage '{pipeline_stage}'.",
        )
    require_pat_scope(scope, "candidates:read")

    stmt = (
        select(ResumeTask, ScreeningBatch.job_title)
        .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
        .outerjoin(CandidateProfile, ResumeTask.candidate_profile_id == CandidateProfile.id)
    )
    if scope.workspace_id is not None:
        stmt = stmt.where(ScreeningBatch.workspace_id == scope.workspace_id)
    else:
        stmt = stmt.where(
            ScreeningBatch.workspace_id.is_(None),
            ScreeningBatch.owner_id == scope.user.id,
        )
    if profile_flag is not None:
        stmt = stmt.where(CandidateProfile.status_flag == profile_flag)
    if cooldown_only:
        stmt = stmt.where(CandidateProfile.cooldown_until > datetime.now(UTC))
    if q and q.strip():
        escaped_q = (
            q.strip()
            .replace("\\", "\\\\")
            .replace("%", "\\%")
            .replace("_", "\\_")
        )
        pattern = f"%{escaped_q}%"
        stmt = stmt.where(
            or_(
                ResumeTask.filename.ilike(pattern, escape="\\"),
                ResumeTask.raw_text.ilike(pattern, escape="\\"),
                ScreeningBatch.job_title.ilike(pattern, escape="\\"),
            )
        )
    if min_score is not None:
        stmt = stmt.where(ResumeTask.final_score >= Decimal(f"{min_score:.2f}"))
    if pipeline_stage is not None:
        stmt = stmt.where(ResumeTask.pipeline_stage == pipeline_stage)
    if flagged_only:
        stmt = stmt.where(
            ResumeTask.inflation_flags.is_not(None),
            func.jsonb_typeof(ResumeTask.inflation_flags) == "array",
            func.jsonb_array_length(ResumeTask.inflation_flags) > 0,
        )

    stmt = (
        stmt.order_by(desc(ResumeTask.final_score).nulls_last(), desc(ResumeTask.created_at))
        .offset(offset)
        .limit(limit + 1)
    )
    all_rows = list((await db.execute(stmt)).all())
    has_more = len(all_rows) > limit
    rows = all_rows[:limit]
    profile_meta = await build_profile_meta_map(db, tasks=[t for t, _jt in rows])
    gov_policy = normalize_governance_policy(
        getattr(scope.workspace, "governance_policy_json", None) if scope.workspace is not None else None
    )
    mask_dlp = scope.workspace is not None and scope.role != "owner" and gov_policy["mask_pii_for_members"]
    items: list[TalentPoolItem] = []
    for task, job_title in rows:
        flags = task.inflation_flags if isinstance(task.inflation_flags, list) else []
        if flagged_only and not flags:
            continue
        raw_skills = (
            (task.parsed_sections or {}).get("skills")
            if isinstance(task.parsed_sections, dict)
            else None
        )
        skills = [str(s) for s in raw_skills[:8]] if isinstance(raw_skills, list) else []
        pm = profile_meta.get(task.id, {})
        safe_notes = getattr(task, "reviewer_notes", None)
        safe_filename = task.filename
        if mask_dlp:
            safe_filename = redact_contact_pii_text(safe_filename)
            if isinstance(safe_notes, str):
                safe_notes = redact_contact_pii_text(safe_notes)
        items.append(
            TalentPoolItem(
                id=task.id,
                batch_id=task.batch_id,
                job_title=job_title,
                filename=safe_filename,
                status=task.status,
                final_score=float(task.final_score) if task.final_score is not None else None,
                sub_scores=task.sub_scores,
                inflation_flags=task.inflation_flags,
                model_tier_used=task.model_tier_used,
                pipeline_stage=getattr(task, "pipeline_stage", "NEW") or "NEW",
                source_channel=str(getattr(task, "source_channel", "manual_upload") or "manual_upload"),
                reviewer_notes=safe_notes,
                candidate_profile_id=pm.get("candidate_profile_id"),
                profile_flag=pm.get("profile_flag"),
                cooldown_until=pm.get("cooldown_until"),
                cooldown_active=bool(pm.get("cooldown_active", False)),
                prior_applications_count=int(pm.get("prior_applications_count", 0)),
                cooldown_alert=pm.get("cooldown_alert"),
                skills=skills,
                token_usage=task.token_usage,
                latency_ms=task.latency_ms,
                created_at=task.created_at,
            )
        )
    return TalentPoolListResponse(count=len(items), has_more=has_more, items=items)


class FeedbackRequest(BaseModel):
    adjusted_score: float = Field(..., ge=0.0, le=100.0)
    reason: str = Field(..., min_length=3, max_length=1000)
    role_category: str | None = Field(default=None, max_length=64)


class FeedbackResponse(BaseModel):
    id: UUID
    resume_task_id: UUID
    role_category: str
    original_score: float
    adjusted_score: float
    reason: str


@router.patch("/{task_id}/stage", response_model=StageUpdateResponse)
async def update_task_stage(
    task_id: UUID,
    payload: StageUpdateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> StageUpdateResponse:
    task, batch, _ws = await _get_accessible_task_and_batch(
        db, task_id, current_user, require_write=True
    )

    if payload.pipeline_stage is not None:
        if payload.pipeline_stage not in VALID_PIPELINE_STAGES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid pipeline_stage '{payload.pipeline_stage}'.",
            )
        prev_stage = str(getattr(task, "pipeline_stage", "NEW") or "NEW")
        task.pipeline_stage = payload.pipeline_stage
        append_stage_transition(
            task,
            from_stage=prev_stage,
            to_stage=payload.pipeline_stage,
            actor_id=current_user.id,
        )
        if payload.pipeline_stage == "REJECTED":
            await mark_profile_rejected_cooldown(db, task=task, batch=batch)

    if payload.reviewer_notes is not None:
        task.reviewer_notes = payload.reviewer_notes.strip() or None

    await db.commit()
    return StageUpdateResponse(
        task_id=task.id,
        pipeline_stage=task.pipeline_stage,
        reviewer_notes=task.reviewer_notes,
    )


@router.get("/{task_id}", response_model=TaskDetailResponse)
async def get_task_detail(
    task_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TaskDetailResponse:
    row = (
        await db.execute(
            select(ResumeTask, ScreeningBatch)
            .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
            .where(ResumeTask.id == task_id)
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    task, batch = row
    require_pat_scope(current_user, "candidates:read")
    ws, effective_role = await resolve_batch_access(db, batch, current_user)
    is_blind_active = bool(getattr(batch, "blind_mode", False)) and (
        getattr(batch, "blind_revealed_at", None) is None
    )
    gov_policy = normalize_governance_policy(
        getattr(ws, "governance_policy_json", None) if ws is not None else None
    )
    mask_dlp = (
        not is_blind_active
        and ws is not None
        and effective_role != "owner"
        and gov_policy["mask_pii_for_members"]
    )
    pm_map = await build_profile_meta_map(db, tasks=[task])
    pm = pm_map.get(task.id, {})
    out = TaskDetailResponse.model_validate(task).model_copy(
        update={
            "workspace_id": batch.workspace_id,
            "effective_role": effective_role,
            "job_family": getattr(batch, "job_family", "engineering") or "engineering",
            "blind_masked": is_blind_active,
            "candidate_profile_id": pm.get("candidate_profile_id"),
            "profile_flag": pm.get("profile_flag"),
            "cooldown_until": pm.get("cooldown_until"),
            "cooldown_active": bool(pm.get("cooldown_active", False)),
            "prior_applications_count": int(pm.get("prior_applications_count", 0)),
            "cooldown_alert": pm.get("cooldown_alert"),
        }
    )
    if is_blind_active:
        ordered_ids = (
            await db.execute(
                select(ResumeTask.id)
                .where(ResumeTask.batch_id == batch.id)
                .order_by(desc(ResumeTask.final_score).nulls_last(), ResumeTask.created_at.asc())
            )
        ).scalars().all()
        pos = ordered_ids.index(task.id) + 1 if task.id in ordered_ids else 1
        out = out.model_copy(
            update={
                "filename": blind_candidate_label(pos),
                "raw_text": redact_pii_text(task.raw_text),
                "parsed_sections": redact_parsed_sections(task.parsed_sections),
                "blind_masked": True,
            }
        )
    elif mask_dlp:
        out = out.model_copy(
            update={
                "filename": redact_contact_pii_text(task.filename),
                "raw_text": redact_contact_pii_text(task.raw_text),
                "parsed_sections": redact_contact_parsed_sections(task.parsed_sections),
                "reviewer_notes": (
                    redact_contact_pii_text(out.reviewer_notes)
                    if isinstance(out.reviewer_notes, str)
                    else out.reviewer_notes
                ),
            }
        )
    return out


@router.get("/{task_id}/file")
async def get_task_original_file(
    task_id: UUID,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    token: Annotated[str | None, Query()] = None,
) -> FileResponse:
    current_user = await get_user_from_header_or_resource_token(
        resource_type="task",
        resource_id=task_id,
        request=request,
        token_query=token,
        db=db,
    )
    task, batch, _ws = await _get_accessible_task_and_batch(db, task_id, current_user)
    if bool(getattr(batch, "blind_mode", False)) and getattr(batch, "blind_revealed_at", None) is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Original resume file is hidden while blind screening mode is active.",
        )

    settings = get_settings()
    upload_root = Path(settings.upload_dir).resolve()
    safe_name = sanitize_filename(task.filename)
    candidate_path = (upload_root / str(task.batch_id) / f"{task.id}_{safe_name}").resolve()
    if not candidate_path.is_relative_to(upload_root) or not candidate_path.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Original resume file is no longer available on disk.",
        )

    suffix = candidate_path.suffix.lower()
    media_type = INLINE_MEDIA_TYPES.get(suffix, "application/octet-stream")
    ascii_name = re.sub(r"[^A-Za-z0-9._-]+", "_", safe_name) or f"resume{suffix}"
    return FileResponse(
        path=str(candidate_path),
        media_type=media_type,
        headers={
            "Content-Disposition": f'inline; filename="{ascii_name}"',
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store",
        },
    )


@router.post(
    "/{task_id}/rerun",
    response_model=TaskRerunResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def rerun_task(
    task_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TaskRerunResponse:
    # Canonical lock order: ScreeningBatch (FOR UPDATE) BEFORE ResumeTask (FOR UPDATE)
    batch_id = (
        await db.execute(select(ResumeTask.batch_id).where(ResumeTask.id == task_id))
    ).scalar_one_or_none()
    if batch_id is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")

    batch_res = await db.execute(
        select(ScreeningBatch)
        .where(ScreeningBatch.id == batch_id)
        .with_for_update()
    )
    batch = batch_res.scalar_one_or_none()
    ws = await verify_batch_access(db, batch, current_user, require_write=True)

    task_res = await db.execute(
        select(ResumeTask).where(ResumeTask.id == task_id).with_for_update()
    )
    task = task_res.scalar_one_or_none()
    if task is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")

    if task.status in ACTIVE_TASK_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Task is currently {task.status} and cannot be re-evaluated yet.",
        )

    settings = get_settings()
    override, byok_src = resolve_effective_byok_override(current_user, ws)
    if override is not None:
        effective_billing_mode = "workspace_byok" if byok_src == "workspace" else "personal_byok"
    else:
        effective_billing_mode = "free"

    billing_meta = {
        "billing_mode": effective_billing_mode,
        "billed_user_id": str(current_user.id),
    }
    if task.raw_text:
        task.checkpoint_state = {
            "cache_hit": True,
            "completed_stages": ["PARSING"],
            "raw_text": task.raw_text,
            "parsed_sections": dict(task.parsed_sections or {}),
            **billing_meta,
        }
    else:
        task.checkpoint_state = billing_meta

    task.status = "PENDING"
    task.retry_count = 0
    task.error_message = None

    await db.flush()
    completed_q = await db.execute(
        select(func.count(ResumeTask.id)).where(
            ResumeTask.batch_id == batch.id,
            ResumeTask.status == "SUCCEEDED",
        )
    )
    failed_q = await db.execute(
        select(func.count(ResumeTask.id)).where(
            ResumeTask.batch_id == batch.id,
            ResumeTask.status == "FAILED",
        )
    )
    batch.completed_files = int(completed_q.scalar_one())
    batch.failed_files = int(failed_q.scalar_one())
    batch.status = "RUNNING"
    batch_ws_id = getattr(batch, "workspace_id", None)
    if batch_ws_id is None or batch.owner_id == current_user.id or byok_src == "workspace":
        batch.billing_mode = effective_billing_mode
    await consume_free_resume_quota(db, current_user, 1, workspace=ws)
    await db.commit()

    expected_path = (
        Path(settings.upload_dir)
        / str(batch.id)
        / f"{task.id}_{sanitize_filename(task.filename)}"
    )
    redis = get_redis()
    try:
        await ensure_consumer_group(redis, settings.redis_stream_key, settings.redis_consumer_group)
        await enqueue_task(
            redis,
            stream_key=settings.redis_stream_key,
            task_id=str(task.id),
            batch_id=str(batch.id),
            file_path=str(expected_path),
        )
    except Exception:
        logger.exception(
            "Failed to enqueue re-evaluated task %s; left PENDING for orphan sweeper.",
            task.id,
        )

    return TaskRerunResponse(
        task_id=task.id,
        batch_id=batch.id,
        status=task.status,
    )


@router.post(
    "/{task_id}/feedback",
    response_model=FeedbackResponse,
    status_code=status.HTTP_201_CREATED,
)
async def submit_task_feedback(
    task_id: UUID,
    payload: FeedbackRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> FeedbackResponse:
    await enforce_rate_limit(request, bucket="embedding_write", max_requests=30, window_seconds=600)
    task, batch, _ws = await _get_accessible_task_and_batch(
        db, task_id, current_user, require_write=True
    )
    raw_role = payload.role_category
    if not raw_role:
        if isinstance(batch.rubric_json, dict) and batch.rubric_json.get("role_category"):
            raw_role = str(batch.rubric_json["role_category"])
        else:
            raw_role = infer_role_category(batch.job_title, batch.jd_text)
    role_category = normalize_role_category(
        raw_role, job_title=batch.job_title, jd_text=batch.jd_text
    )

    try:
        memory = await store_calibration_feedback(
            db,
            task=task,
            role_category=role_category,
            adjusted_score=Decimal(f"{payload.adjusted_score:.2f}"),
            reason=payload.reason,
            owner_id=current_user.id,
            workspace_id=getattr(batch, "workspace_id", None),
        )
        ws_id = getattr(batch, "workspace_id", None)
        if ws_id is not None:
            record_audit_event(
                db,
                workspace_id=ws_id,
                actor=current_user,
                action="score.overridden",
                target_type="task",
                target_id=task.id,
                summary=f"Adjusted score to {payload.adjusted_score:.1f} ({payload.reason.strip()[:80]})",
                metadata={
                    "original_score": float(memory.original_score),
                    "adjusted_score": float(payload.adjusted_score),
                    "batch_id": str(batch.id),
                },
            )
            await db.commit()
    except EmbeddingServiceError as exc:
        logger.warning("Calibration feedback embedding failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Embedding service is temporarily unavailable. Please retry shortly.",
        ) from exc
    return FeedbackResponse(
        id=memory.id,
        resume_task_id=task.id,
        role_category=memory.role_category,
        original_score=float(memory.original_score),
        adjusted_score=float(memory.adjusted_score),
        reason=memory.reason,
    )


@router.get("/{task_id}/feedback", response_model=TaskFeedbackListResponse)
async def get_task_feedback(
    task_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TaskFeedbackListResponse:
    await _get_accessible_task_and_batch(db, task_id, current_user)
    items = await list_task_feedback(db, task_id)
    return TaskFeedbackListResponse(
        count=len(items),
        items=[
            TaskFeedbackItem(
                id=str(m.id),
                role_category=m.role_category,
                original_score=float(m.original_score),
                adjusted_score=float(m.adjusted_score),
                reason=m.reason,
                created_at=m.created_at.isoformat(),
            )
            for m in items
        ],
    )


class CopilotRequest(BaseModel):
    focus: str = Field(..., min_length=2, max_length=400)
    locale: str = Field(default="en", pattern="^(en|zh)$")


def _build_copilot_fallback(
    task: ResumeTask,
    *,
    focus: str,
    locale: str,
    job_family: str = "engineering",
) -> dict[str, Any]:
    skills_raw = (task.parsed_sections or {}).get("skills") if isinstance(task.parsed_sections, dict) else None
    top_skills = ", ".join(str(s) for s in (skills_raw or [])[:4]) or (
        "核心能力" if locale == "zh" else "the stated strengths"
    )
    flags = task.inflation_flags if isinstance(task.inflation_flags, list) else []
    has_flags = len(flags) > 0

    if job_family != "engineering":
        if locale == "zh":
            questions = [
                {
                    "question": f"围绕「{focus}」，你在过往经历中遇到的最大阻力或失败案例是什么？你是如何复盘并推动解决的？",
                    "rationale": f"验证候选人在「{focus}」上的真实主导深度，而非停留在职责复述。",
                    "strong_signal": "能给出具体背景、个人决策边界、关键数据基数与复盘后的改进动作。",
                    "red_flag": "只能讲宏观团队成果或标准概念，无法拆分个人具体贡献。",
                },
                {
                    "question": f"如果将「{focus}」涉及的业务目标提升一倍或资源砍半，你会优先调整哪一环？",
                    "rationale": "考察优先级判断、资源权衡与可复制的方法论。",
                    "strong_signal": "能清晰区分高杠杆动作、成本风险与衡量指标。",
                    "red_flag": "仅给出空泛口号（如「多沟通/加大投入」），缺少取舍依据。",
                },
                {
                    "question": (
                        f"简历中涉及「{focus}」的描述存在待核验指标，请具体说明你的计算口径与原始基数。"
                        if has_flags
                        else f"在推进「{focus}」过程中，你做过最关键的一次跨团队取舍（Trade-off）是什么？"
                    ),
                    "rationale": "核验成果真实归属度并评估专业严谨度。",
                    "strong_signal": "能还原完整数据来源、协同对象与结果归因。",
                    "red_flag": "前后数据矛盾或无法说明关键细节。",
                },
            ]
        else:
            questions = [
                {
                    "question": f"Regarding '{focus}', what was the toughest obstacle or setback you personally owned, and how did you resolve it?",
                    "rationale": f"Verifies hands-on ownership in '{focus}' beyond surface responsibilities.",
                    "strong_signal": "Shares clear context, individual actions, baseline numbers, and concrete lessons.",
                    "red_flag": "Speaks only in vague team-wide generalities without individual attribution.",
                },
                {
                    "question": f"If the target for '{focus}' doubled with the same resources, what would you cut or double down on first?",
                    "rationale": "Tests prioritization discipline, commercial judgment, and repeatable methodology.",
                    "strong_signal": "Identifies high-leverage levers, risks, and clear success metrics.",
                    "red_flag": "Generic advice with no trade-off reasoning.",
                },
                {
                    "question": (
                        f"Some claims around '{focus}' need verification—walk through your exact baseline, methodology, and personal attribution."
                        if has_flags
                        else f"What was the hardest stakeholder trade-off you made while driving '{focus}'?"
                    ),
                    "rationale": "Guards against overstated claims while evaluating judgment under constraints.",
                    "strong_signal": "Transparent attribution, verifiable numbers, and clear alignment narrative.",
                    "red_flag": "Inconsistent numbers or inability to defend decisions.",
                },
            ]
        return {"questions": questions}

    if locale == "zh":
        questions = [
            {
                "question": f"针对「{focus}」，你在 {top_skills} 落地时遇到的最棘手边界故障是什么？如何复现与根治的？",
                "rationale": f"穿透简历表面陈述，验证候选人在 {focus} 方向的真实排障深度。",
                "strong_signal": "能给出具体的异常指标、锁/重试/幂等状态机细节及量化前后对比。",
                "red_flag": "只能复述框架 API 用法或教程流程，无法回答并发竞态与失败回滚机制。",
            },
            {
                "question": f"如果将你简历中涉及「{focus}」的模块吞吐放大 10 倍，现有架构哪一处会先崩？你如何做压测与降级？",
                "rationale": "评估系统瓶颈判断力、容量意识以及非理想状态下的工程兜底能力。",
                "strong_signal": "明确指出连接池、队列积压、锁竞争或超时雪崩点，并能给出可落地的隔离/降级策略。",
                "red_flag": "只答「加机器/加缓存」而无一致性、热点与故障边界考量。",
            },
            {
                "question": (
                    f"简历中在 {top_skills} 方向存在偏宏大的表述，请手写或口述关键路径核心逻辑与自动化测试如何验证正确性。"
                    if has_flags
                    else f"结合「{focus}」，你当时做过最关键的一个架构权衡（Trade-off）是什么？放弃了什么方案？"
                ),
                "rationale": "核验是否存在「教程套壳/夸大包装」，同时考察技术选型的工程严谨度。",
                "strong_signal": "清晰对比备选方案的延迟、复杂度与一致性代价，并能说明测试覆盖范围。",
                "red_flag": "无法自圆其说方案取舍，或核心代码并非本人编写。",
            },
        ]
    else:
        questions = [
            {
                "question": f"Regarding '{focus}', what was the hardest production edge case you debugged using {top_skills}, and how did you verify the fix?",
                "rationale": f"Probes hands-on debugging depth and ownership behind '{focus}' rather than surface buzzwords.",
                "strong_signal": "Explains root-cause telemetry, race/retry/idempotency mechanics, and measurable before/after impact.",
                "red_flag": "Recites generic tutorial steps without explaining failure modes or observability.",
            },
            {
                "question": f"If traffic on your '{focus}' pipeline jumped 10x overnight, which bottleneck fails first and what degradation strategy would you ship?",
                "rationale": "Tests capacity reasoning, backpressure handling, and distributed failure isolation.",
                "strong_signal": "Pinpoints connection pools, hot-row locks, queue lag, or timeout cascades with concrete mitigations.",
                "red_flag": "Vague 'just add cache/servers' answers ignoring consistency or tail-latency impact.",
            },
            {
                "question": (
                    f"Some claims around {top_skills} look broad—walk through the exact data flow and automated tests proving no regressions."
                    if has_flags
                    else f"What was your sharpest engineering trade-off for '{focus}', and why did you reject the alternative?"
                ),
                "rationale": "Guards against resume inflation while evaluating disciplined architectural decision-making.",
                "strong_signal": "Quantifies latency, cost, and correctness trade-offs plus deterministic test assertions.",
                "red_flag": "Cannot defend design choices or explain how edge cases were tested.",
            },
        ]
    return {"questions": questions}


@router.post("/{task_id}/copilot", response_model=CopilotResponse)
async def run_interview_copilot(
    task_id: UUID,
    payload: CopilotRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> CopilotResponse:
    await enforce_rate_limit(request, bucket="ai_copilot", max_requests=30, window_seconds=600)
    task, batch, ws = await _get_accessible_task_and_batch(
        db, task_id, current_user, require_write=True
    )
    focus = payload.focus.strip()
    job_family = normalize_job_family(
        getattr(batch, "job_family", None),
        job_title=batch.job_title,
        jd_text=getattr(batch, "jd_text", ""),
    )
    profile = get_role_profile(job_family)
    fallback_payload = _build_copilot_fallback(
        task, focus=focus, locale=payload.locale, job_family=job_family
    )

    lang_hint = "Simplified Chinese" if payload.locale == "zh" else "English"
    safe_raw = escape_resume_delimiters((task.raw_text or "")[:3500])
    user_prompt = (
        f"Target Role: {batch.job_title}\n"
        f"Job Family: {profile.label_en}\n"
        f"Interviewer Focus Topic: {focus}\n"
        f"Candidate Score: {task.final_score}\n"
        f"Inflation Flags: {task.inflation_flags or []}\n"
        f"Output Language: {lang_hint}\n"
        f"<resume_text>\n{safe_raw}\n</resume_text>"
    )
    system_prompt = (
        f"You are a senior interviewer assistant for {profile.label_en} roles. Generate 3 sharp, "
        f"non-generic follow-up questions in {lang_hint} focused strictly on the interviewer's topic "
        f"and grounded in the candidate's resume. {PROMPT_INJECTION_GUARD} "
        "Return strict JSON: {\"questions\": [{\"question\": str, \"rationale\": str, "
        "\"strong_signal\": str, \"red_flag\": str}]}."
    )

    byok_override, _byok_src = resolve_effective_byok_override(current_user, ws)
    if await consume_free_ai_call_quota(db, current_user, 1, workspace=ws):
        await db.commit()
    router_client = TieredModelRouter(byok_override=byok_override)
    try:
        res = await router_client.call_json(
            tier="light",
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            mock_payload=fallback_payload,
        )
    finally:
        await router_client.aclose()

    raw_questions = (
        res.parsed_json.get("questions") if isinstance(res.parsed_json, dict) else None
    )
    parsed_questions: list[CopilotQuestion] = []
    if isinstance(raw_questions, list):
        for item in raw_questions[:4]:
            if isinstance(item, dict) and str(item.get("question") or "").strip():
                parsed_questions.append(
                    CopilotQuestion(
                        question=str(item["question"]).strip(),
                        rationale=str(item.get("rationale") or "").strip() or "-",
                        strong_signal=str(item.get("strong_signal") or "").strip() or "-",
                        red_flag=str(item.get("red_flag") or "").strip() or "-",
                    )
                )

    if not parsed_questions:
        parsed_questions = [CopilotQuestion(**q) for q in fallback_payload["questions"]]

    return CopilotResponse(
        task_id=task.id,
        focus=focus,
        questions=parsed_questions,
        model_used=res.model_used,
        degraded=res.degraded,
    )


def _extract_verified_quotes(
    task: ResumeTask,
    *,
    blind_masked: bool,
    max_quotes: int = 4,
) -> list[str]:
    raw_quotes = task.evidence_quotes
    if not isinstance(raw_quotes, list):
        return []
    verified: list[str] = []
    fallback_any: list[str] = []
    seen: set[str] = set()
    for item in raw_quotes:
        if isinstance(item, str):
            text = item.strip()
            is_ver = True
        elif isinstance(item, dict):
            text = str(item.get("quote") or item.get("text") or item.get("claim") or "").strip()
            is_ver = bool(item.get("verified_in_resume", True))
        else:
            continue
        if not text:
            continue
        if blind_masked:
            text = redact_pii_text(text)
        short = text[:180].rstrip()
        if len(text) > 180:
            short = f"{short}..."
        key = short.lower()
        if key in seen:
            continue
        seen.add(key)
        if is_ver:
            verified.append(short)
        else:
            fallback_any.append(short)
    combined = verified + fallback_any
    return combined[:max_quotes]


def _build_draft_message_fallback(
    *,
    candidate_name: str,
    job_title: str,
    intent: str,
    channel: str,
    locale: str,
    quotes: list[str],
    skills: list[str],
    custom_context: str | None,
    job_family: str = "engineering",
) -> dict[str, str | None]:
    profile = get_role_profile(job_family)
    is_eng = job_family == "engineering"
    team_name = profile.hiring_team_zh if locale == "zh" else profile.hiring_team_en
    interview_fmt = profile.interview_format_zh if locale == "zh" else profile.interview_format_en
    top_skills = ", ".join(skills[:3])
    q1 = quotes[0] if quotes else ""
    q2 = quotes[1] if len(quotes) > 1 else ""
    note = (custom_context or "").strip()

    if locale == "zh":
        domain_noun = "工程" if is_eng else "业务"
        highlight_zh = (
            f"尤其是你在简历中提到的「{q1}」"
            + (f"以及「{q2}」" if q2 else "")
            if q1
            else (
                f"你在 {top_skills} 方向的{domain_noun}实践"
                if top_skills
                else f"你与「{job_title}」岗位相关的经历"
            )
        )
        note_line_zh = f"\n补充说明：{note}" if note else ""

        if intent == "invite":
            if channel == "email":
                return {
                    "subject": f"{'技术' if is_eng else ''}面试邀约 — {job_title}（{candidate_name}）",
                    "body": (
                        f"{candidate_name}，你好！\n\n"
                        f"感谢投递我们的「{job_title}」岗位。团队认真阅读了你的简历，{highlight_zh}与我们当前的岗位需求高度契合。\n\n"
                        f"诚挚邀请你参加一轮 {interview_fmt}。"
                        f"方便的话请回复 2–3 个近期可安排的时间段，我们将第一时间发送会议邀请。{note_line_zh}\n\n"
                        f"期待与你交流！\n{team_name}"
                    ),
                }
            if channel == "wechat":
                return {
                    "subject": None,
                    "body": (
                        f"{candidate_name} 你好～我是「{job_title}」招聘这边的。"
                        f"看了你的简历，{highlight_zh}特别贴合我们团队。"
                        f"想约一个 {interview_fmt}，你看这几天什么时候方便呀？{note_line_zh}"
                    ),
                }
            return {
                "subject": None,
                "body": (
                    f"你好，我们正在招聘「{job_title}」，仔细看了你的简历后觉得{highlight_zh}非常匹配。"
                    f"想邀请你约一场 {interview_fmt}，方便的话发我你近期的空闲时段或联系方式。{note_line_zh}"
                ),
            }

        if intent == "follow_up":
            detail_hint = "核心职责边界、线上规模或关键技术指标" if is_eng else "个人核心分工、数据基数或关键业务成果"
            if channel == "email":
                return {
                    "subject": f"简历细节进一步沟通 — {job_title}（{candidate_name}）",
                    "body": (
                        f"{candidate_name}，你好！\n\n"
                        f"感谢投递「{job_title}」。团队对你的背景很有兴趣，尤其是{highlight_zh}。"
                        f"在推进面试安排前，方便简单补充一下你的{detail_hint}吗？{note_line_zh}\n\n"
                        f"感谢回复，期待进一步交流！\n{team_name}"
                    ),
                }
            if channel == "wechat":
                return {
                    "subject": None,
                    "body": (
                        f"{candidate_name} 你好，关于「{job_title}」岗位这边想再向你确认一个小细节："
                        f"{highlight_zh}——方便简单说下你在其中的具体分工和验证结果吗？{note_line_zh}"
                    ),
                }
            return {
                "subject": None,
                "body": (
                    f"你好！看了你投递「{job_title}」的简历，对{highlight_zh}很感兴趣。"
                    f"方便补充一下该项目的个人核心贡献和关键取舍吗？收到后我们尽快推进后续沟通。{note_line_zh}"
                ),
            }

        # reject
        if channel == "email":
            return {
                "subject": f"关于「{job_title}」申请进展反馈 — {candidate_name}",
                "body": (
                    f"{candidate_name}，你好！\n\n"
                    f"非常感谢你投入时间申请「{job_title}」并分享你的经历。"
                    f"{f'我们非常欣赏你在 {top_skills} 等方向的积累，' if top_skills else ''}"
                    "但结合团队当前阶段的岗位侧重点综合评估后，很遗憾暂时无法推进至下一轮面试。\n\n"
                    f"经你同意，我们会将资料保留在人才库中，后续有更契合的机会会第一时间联系你。{note_line_zh}\n\n"
                    f"祝你求职与工作一切顺利！\n{team_name}"
                ),
            }
        if channel == "wechat":
            return {
                "subject": None,
                "body": (
                    f"{candidate_name} 你好，感谢投递「{job_title}」～"
                    f"{f'你在 {top_skills} 方向的经历很不错，' if top_skills else ''}"
                    "不过结合当前团队的岗位重点综合评估，现阶段暂时没有推进下一轮。后续有更合适的机会我再第一时间联系你，祝一切顺利！"
                    f"{note_line_zh}"
                ),
            }
        return {
            "subject": None,
            "body": (
                f"你好，感谢关注并投递我们的「{job_title}」岗位。"
                f"{f'非常认可你在 {top_skills} 方向的背景，' if top_skills else ''}"
                "综合评估当前岗位需求匹配度后，本次暂时无法进入下一轮面试。已将你的简历留档，期待未来有更合适的机会合作！"
                f"{note_line_zh}"
            ),
        }

    # English
    highlight_en = (
        f'your experience with "{q1}"' + (f' and "{q2}"' if q2 else "")
        if q1
        else (
            f"your hands-on background in {top_skills}"
            if top_skills
            else f"your experience relevant to {job_title}"
        )
    )
    note_line_en = f"\nAdditional note: {note}" if note else ""

    if intent == "invite":
        if channel == "email":
            return {
                "subject": f"{'Technical ' if is_eng else ''}Interview Invitation — {job_title} ({candidate_name})",
                "body": (
                    f"Hi {candidate_name},\n\n"
                    f"Thank you for applying for our {job_title} role. Our team reviewed your resume and was especially impressed by {highlight_en}.\n\n"
                    f"We would love to invite you to a {interview_fmt}. "
                    f"Please reply with 2–3 time slots that work well for you over the next few days, and we will send over a calendar invite.{note_line_en}\n\n"
                    f"Looking forward to speaking with you!\n{team_name}"
                ),
            }
        if channel == "wechat":
            return {
                "subject": None,
                "body": (
                    f"Hi {candidate_name}, reaching out from the {job_title} hiring team! "
                    f"We really liked {highlight_en} on your resume and would love to schedule a {interview_fmt}. "
                    f"What times work best for you this week?{note_line_en}"
                ),
            }
        return {
            "subject": None,
            "body": (
                f"Hi {candidate_name}, thanks for applying to {job_title}. Our team stood out on {highlight_en} "
                f"and would love to invite you to a {interview_fmt}. "
                f"Feel free to share 2–3 slots that work for you!{note_line_en}"
            ),
        }

    if intent == "follow_up":
        outcome_label = "technical outcome" if is_eng else "key business outcome"
        if channel == "email":
            return {
                "subject": f"Quick Follow-Up on Your {job_title} Application — {candidate_name}",
                "body": (
                    f"Hi {candidate_name},\n\n"
                    f"Thank you for applying for the {job_title} position. Our team is interested in learning more about {highlight_en}.\n\n"
                    f"Before scheduling the next step, could you briefly share your specific ownership scope and how you validated the {outcome_label}?{note_line_en}\n\n"
                    f"Best regards,\n{team_name}"
                ),
            }
        if channel == "wechat":
            return {
                "subject": None,
                "body": (
                    f"Hi {candidate_name}, quick question on your {job_title} application—regarding {highlight_en}, "
                    f"could you briefly share your exact ownership and measurable outcomes?{note_line_en}"
                ),
            }
        return {
            "subject": None,
            "body": (
                f"Hi {candidate_name}, thanks for sharing your resume for {job_title}. "
                f"We're curious to learn a bit more about {highlight_en}—specifically your personal scope and measurable impact. "
                f"Happy to move quickly once we hear back!{note_line_en}"
            ),
        }

    # reject
    if channel == "email":
        return {
            "subject": f"Update on Your {job_title} Application — {candidate_name}",
            "body": (
                f"Hi {candidate_name},\n\n"
                f"Thank you for taking the time to apply for the {job_title} role. "
                f"{f'We appreciate your experience with {top_skills}, and ' if top_skills else ''}"
                "after carefully reviewing our current role priorities, we will not be moving forward to the interview stage at this time.\n\n"
                f"We will keep your profile in our talent pool for future openings that better match your strengths.{note_line_en}\n\n"
                f"Wishing you all the best in your next steps,\n{team_name}"
            ),
        }
    if channel == "wechat":
        return {
            "subject": None,
            "body": (
                f"Hi {candidate_name}, thank you for applying to {job_title}. "
                f"{f'We appreciate your background in {top_skills}, ' if top_skills else ''}"
                "though after reviewing our current team focus we won't be moving forward this round. "
                f"We'll gladly keep you in mind for future openings—wishing you all the best!{note_line_en}"
            ),
        }
    return {
        "subject": None,
        "body": (
            f"Hi {candidate_name}, thanks for applying to our {job_title} opening. "
            f"{f'While we appreciate your experience in {top_skills}, ' if top_skills else ''}"
            "we won't be advancing to interviews for this specific role right now. "
            f"We'll keep your profile on file for future opportunities that align closely.{note_line_en}"
        ),
    }


@router.post("/{task_id}/draft-message", response_model=DraftMessageResponse)
async def draft_candidate_message(
    task_id: UUID,
    payload: DraftMessageRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> DraftMessageResponse:
    await enforce_rate_limit(request, bucket="ai_comms", max_requests=30, window_seconds=600)
    task, batch, ws = await _get_accessible_task_and_batch(
        db, task_id, current_user, require_write=True
    )

    job_family = normalize_job_family(
        getattr(batch, "job_family", None),
        job_title=batch.job_title,
        jd_text=getattr(batch, "jd_text", ""),
    )
    profile = get_role_profile(job_family)

    blind_masked = bool(batch.blind_mode and batch.blind_revealed_at is None)
    if blind_masked:
        candidate_name = "候选人" if payload.locale == "zh" else "Candidate"
    else:
        stem = Path(task.filename).stem
        candidate_name = re.sub(r"[_-]+", " ", stem).strip() or (
            "候选人" if payload.locale == "zh" else "Candidate"
        )

    grounded_quotes = _extract_verified_quotes(task, blind_masked=blind_masked, max_quotes=4)
    skills_raw = (
        task.parsed_sections.get("skills")
        if isinstance(task.parsed_sections, dict)
        and isinstance(task.parsed_sections.get("skills"), list)
        else []
    )
    skills = [str(s).strip() for s in skills_raw if str(s).strip()][:5]
    safe_custom_context = (payload.custom_context or "").strip() or None

    fallback_payload = _build_draft_message_fallback(
        candidate_name=candidate_name,
        job_title=batch.job_title,
        intent=payload.intent,
        channel=payload.channel,
        locale=payload.locale,
        quotes=grounded_quotes,
        skills=skills,
        custom_context=safe_custom_context,
        job_family=job_family,
    )

    lang_hint = "Simplified Chinese" if payload.locale == "zh" else "English"
    channel_hint = {
        "email": "formal yet warm recruiting email (include both subject and body)",
        "recruiter_chat": "concise Boss直聘 / LinkedIn DM (no subject, set subject to null)",
        "wechat": "friendly, brief WeChat message (no subject, set subject to null)",
    }[payload.channel]
    intent_hint = {
        "invite": "interview invitation highlighting specific verified strengths",
        "reject": (
            "respectful, constructive, non-discriminatory rejection — "
            "NEVER reveal raw numeric scores, rankings, or internal anti-inflation flags"
        ),
        "follow_up": "polite follow-up asking for clarification on ownership, scale, or measurable details",
    }[payload.intent]

    quotes_block = "\n".join(f"- {q}" for q in grounded_quotes) if grounded_quotes else "(none)"
    escaped_quotes = escape_resume_delimiters(quotes_block)
    escaped_custom = escape_resume_delimiters(safe_custom_context or "")
    user_prompt = (
        f"Job Title: {batch.job_title}\n"
        f"Job Family: {profile.label_en}\n"
        f"Candidate Display Name: {candidate_name}\n"
        f"Intent: {payload.intent} ({intent_hint})\n"
        f"Channel: {payload.channel} ({channel_hint})\n"
        f"Output Language: {lang_hint}\n"
        f"Pipeline Stage: {task.pipeline_stage}\n"
        f"Verified Skills: {', '.join(skills) or 'N/A'}\n"
        f"Verified Resume Quotes (ground ONLY in these, never invent facts):\n"
        f"<resume_text>\n{escaped_quotes}\n</resume_text>\n"
        f"Recruiter Extra Note: {escaped_custom or 'None'}"
    )
    system_prompt = (
        f"You are an experienced recruiting coordinator for {profile.label_en} roles. Draft a natural, human, concise "
        f"message in {lang_hint} grounded STRICTLY in the verified quotes and skills provided. "
        "Do NOT invent employers, numbers, projects, or claims. If intent is 'reject', keep the tone "
        "warm and respectful and NEVER disclose internal scores or anti-inflation flags. "
        f"{PROMPT_INJECTION_GUARD} "
        'Return strict JSON: {"subject": str | null, "body": str}.'
    )

    byok_override, _byok_src = resolve_effective_byok_override(current_user, ws)
    if await consume_free_ai_call_quota(db, current_user, 1, workspace=ws):
        await db.commit()
    router_client = TieredModelRouter(byok_override=byok_override)
    try:
        res = await router_client.call_json(
            tier="light",
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            mock_payload=fallback_payload,
        )
    finally:
        await router_client.aclose()

    parsed = res.parsed_json if isinstance(res.parsed_json, dict) else {}
    raw_body = str(parsed.get("body") or "").strip()
    body = raw_body or str(fallback_payload["body"] or "")
    subject: str | None = None
    if payload.channel == "email":
        raw_subj = str(parsed.get("subject") or "").strip()
        subject = raw_subj or fallback_payload["subject"]

    return DraftMessageResponse(
        task_id=task.id,
        intent=payload.intent,
        channel=payload.channel,
        locale=payload.locale,
        subject=subject,
        body=body,
        grounded_quotes=grounded_quotes,
        model_used=res.model_used,
        degraded=res.degraded,
    )


class TaskCommentCreateRequest(BaseModel):
    content: str = Field(..., min_length=1, max_length=2000)


@router.get("/{task_id}/comments", response_model=TaskCommentListResponse)
async def list_task_comments(
    task_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TaskCommentListResponse:
    await _get_accessible_task_and_batch(db, task_id, current_user)
    rows = (
        await db.execute(
            select(TaskComment)
            .where(TaskComment.task_id == task_id)
            .order_by(TaskComment.created_at.asc())
            .limit(100)
        )
    ).scalars().all()
    return TaskCommentListResponse(
        count=len(rows),
        items=[TaskCommentOut.model_validate(r, from_attributes=True) for r in rows],
    )


@router.post(
    "/{task_id}/comments",
    response_model=TaskCommentOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_task_comment(
    task_id: UUID,
    payload: TaskCommentCreateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TaskCommentOut:
    await _get_accessible_task_and_batch(db, task_id, current_user, require_write=True)
    clean_content = payload.content.strip()
    if not clean_content:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Comment content cannot be empty.",
        )
    comment = TaskComment(
        task_id=task_id,
        author_id=current_user.id,
        author_name=current_user.name,
        content=clean_content,
    )
    db.add(comment)
    await db.commit()
    await db.refresh(comment)
    return TaskCommentOut.model_validate(comment, from_attributes=True)


@router.delete("/{task_id}/comments/{comment_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_task_comment(
    task_id: UUID,
    comment_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    _task, _batch, ws = await _get_accessible_task_and_batch(
        db, task_id, current_user, require_write=True
    )
    comment = await db.get(TaskComment, comment_id)
    if comment is None or comment.task_id != task_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Comment not found")

    allowed = comment.author_id == current_user.id
    if not allowed and ws is not None:
        member = (
            await db.execute(
                select(WorkspaceMember).where(
                    WorkspaceMember.workspace_id == ws.id,
                    WorkspaceMember.user_id == current_user.id,
                )
            )
        ).scalar_one_or_none()
        allowed = member is not None and member.role == "owner"

    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only delete your own comments.",
        )
    await db.delete(comment)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{task_id}/recommendation-report", response_model=RecommendationReportResponse)
async def generate_task_recommendation_report(
    task_id: UUID,
    payload: RecommendationReportRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> RecommendationReportResponse:
    row = (
        await db.execute(
            select(ResumeTask, ScreeningBatch)
            .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
            .where(ResumeTask.id == task_id)
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    task, batch = row
    ws, effective_role = await resolve_batch_access(db, batch, current_user)
    can_write = effective_role != "viewer"

    is_blind = bool(getattr(batch, "blind_mode", False))
    is_revealed = getattr(batch, "blind_revealed_at", None) is not None
    should_mask = is_blind and not is_revealed
    if should_mask:
        ordered_ids = list(
            (
                await db.execute(
                    select(ResumeTask.id)
                    .where(ResumeTask.batch_id == batch.id)
                    .order_by(desc(ResumeTask.final_score).nulls_last(), ResumeTask.created_at.asc())
                )
            )
            .scalars()
            .all()
        )
        rank_idx = ordered_ids.index(task.id) + 1 if task.id in ordered_ids else 1
        candidate_label = blind_candidate_label(rank_idx)
    else:
        candidate_label = task.filename

    submitted_scs = list(
        (
            await db.execute(
                select(InterviewScorecard)
                .where(
                    InterviewScorecard.task_id == task.id,
                    InterviewScorecard.status == "SUBMITTED",
                )
                .order_by(InterviewScorecard.submitted_at.asc(), InterviewScorecard.created_at.asc())
            )
        )
        .scalars()
        .all()
    )

    if not can_write:
        det = build_deterministic_recommendation_report(
            task=task,
            batch=batch,
            scorecards=submitted_scs,
            locale=payload.locale,
            audience=payload.audience,
            include_interview_guide=payload.include_interview_guide,
            blind_masked=should_mask,
            candidate_label=candidate_label,
            include_reviewer_notes=True,
        )
        return RecommendationReportResponse.model_validate(det)

    await enforce_rate_limit(request, bucket="ai_one_pager", max_requests=20, window_seconds=600)
    byok_override, _src = resolve_effective_byok_override(current_user, ws)
    if await consume_free_ai_call_quota(db, current_user, 1, workspace=ws):
        await db.commit()

    return await generate_recommendation_report_with_llm(
        task=task,
        batch=batch,
        scorecards=submitted_scs,
        locale=payload.locale,
        audience=payload.audience,
        include_interview_guide=payload.include_interview_guide,
        blind_masked=should_mask,
        candidate_label=candidate_label,
        byok_override=byok_override,
        include_reviewer_notes=True,
    )


@router.post("/{task_id}/calendar-invite")
async def generate_task_calendar_invite(
    task_id: UUID,
    payload: CalendarInviteRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    task, batch, ws = await _get_accessible_task_and_batch(
        db, task_id, current_user, require_write=True
    )
    is_blind = bool(getattr(batch, "blind_mode", False)) and (
        getattr(batch, "blind_revealed_at", None) is None
    )
    candidate_label = "Candidate" if is_blind else (Path(task.filename).stem or "Candidate")
    summary = (payload.summary or "").strip() or f"Interview · {batch.job_title} ({candidate_label})"
    desc_parts = [f"Role: {batch.job_title}", f"Candidate: {candidate_label}"]
    if payload.meeting_url.strip():
        desc_parts.append(f"Meeting link: {payload.meeting_url.strip()}")
    if payload.notes and payload.notes.strip():
        desc_parts.append(payload.notes.strip())

    ics_text = build_interview_ics(
        uid_seed=f"{task.id}:{current_user.id}",
        summary=summary,
        start_time=payload.start_time,
        duration_minutes=payload.duration_minutes,
        description="\n".join(desc_parts),
        location=payload.meeting_url.strip(),
        organizer_name=getattr(current_user, "name", None),
        organizer_email=getattr(current_user, "email", None),
        attendee_name=None if is_blind else candidate_label,
        attendee_email=payload.attendee_email,
    )

    recipient_masked = (
        mask_email_address(payload.attendee_email)
        if payload.attendee_email
        else (candidate_label if not is_blind else "Blind Candidate")
    )
    log_row = OutreachLog(
        task_id=task.id,
        workspace_id=ws.id if ws is not None else getattr(batch, "workspace_id", None),
        owner_id=current_user.id,
        channel="ics_download",
        intent="invite",
        recipient_masked=recipient_masked[:120],
        subject=summary[:255],
        status="GENERATED",
        ics_attached=True,
        sent_at=datetime.now(UTC),
    )
    db.add(log_row)
    await db.commit()

    return Response(
        content=ics_text.encode("utf-8"),
        media_type="text/calendar; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="interview-invite.ics"',
            "Cache-Control": "private, no-store",
        },
    )


@router.post("/{task_id}/send-message", response_model=OutreachLogOut)
async def send_task_email_message(
    task_id: UUID,
    payload: SendMessageRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> OutreachLogOut:
    await enforce_rate_limit(request, bucket="task_email_send", max_requests=20, window_seconds=600)
    task, batch, ws = await _get_accessible_task_and_batch(
        db, task_id, current_user, require_write=True
    )
    if bool(getattr(batch, "blind_mode", False)) and getattr(batch, "blind_revealed_at", None) is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Direct email delivery is blocked while Blind Mode is active. Reveal identities first.",
        )

    try:
        safe_recipient = validate_no_crlf(payload.recipient_email, "recipient_email")
        safe_subject = validate_no_crlf(payload.subject, "subject")
    except EmailDeliveryError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    if ws is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="BYOK email delivery requires a team workspace with configured email settings.",
        )

    raw_email_cfg = getattr(ws, "email_config_json", None)
    ics_content: str | None = None
    if payload.attach_ics and payload.start_time is not None:
        candidate_label = Path(task.filename).stem or "Candidate"
        ics_desc = payload.body[:1000]
        if payload.meeting_url.strip():
            ics_desc = f"Meeting link: {payload.meeting_url.strip()}\n\n{ics_desc}"
        ics_content = build_interview_ics(
            uid_seed=f"{task.id}:{safe_recipient}",
            summary=safe_subject,
            start_time=payload.start_time,
            duration_minutes=payload.duration_minutes,
            description=ics_desc,
            location=payload.meeting_url.strip(),
            organizer_name=getattr(current_user, "name", None),
            organizer_email=str((raw_email_cfg or {}).get("from_email") or getattr(current_user, "email", "") or ""),
            attendee_name=candidate_label,
            attendee_email=safe_recipient,
        )

    recipient_masked = mask_email_address(safe_recipient)[:120]
    provider_msg_id: str | None = None
    delivery_status = "SENT"
    error_to_raise: HTTPException | None = None

    try:
        send_res = await send_workspace_email(
            raw_email_cfg,
            to_email=safe_recipient,
            subject=safe_subject,
            body_text=payload.body,
            ics_content=ics_content,
        )
        provider_msg_id = send_res.get("provider_message_id")
    except EmailDeliveryError as exc:
        delivery_status = "FAILED"
        error_to_raise = HTTPException(status_code=exc.status_code, detail=str(exc))

    log_row = OutreachLog(
        task_id=task.id,
        workspace_id=ws.id,
        owner_id=current_user.id,
        channel="email",
        intent=payload.intent,
        recipient_masked=recipient_masked,
        subject=safe_subject[:255],
        status=delivery_status,
        provider_message_id=provider_msg_id,
        ics_attached=ics_content is not None,
        sent_at=datetime.now(UTC),
    )
    db.add(log_row)
    record_audit_event(
        db,
        workspace_id=ws.id,
        actor=current_user,
        action="task.email_sent" if delivery_status == "SENT" else "task.email_failed",
        target_type="task",
        target_id=task.id,
        summary=f"{delivery_status.title()} {payload.intent} email to {recipient_masked}",
        metadata={
            "intent": payload.intent,
            "ics_attached": ics_content is not None,
            "status": delivery_status,
        },
    )
    await db.commit()
    await db.refresh(log_row)

    if error_to_raise is not None:
        raise error_to_raise
    return OutreachLogOut.model_validate(log_row, from_attributes=True)


@router.get("/{task_id}/outreach-logs", response_model=OutreachLogListResponse)
async def list_task_outreach_logs(
    task_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> OutreachLogListResponse:
    await _get_accessible_task_and_batch(db, task_id, current_user, require_write=False)
    rows = list(
        (
            await db.execute(
                select(OutreachLog)
                .where(OutreachLog.task_id == task_id)
                .order_by(desc(OutreachLog.sent_at))
                .limit(50)
            )
        )
        .scalars()
        .all()
    )
    return OutreachLogListResponse(
        count=len(rows),
        items=[OutreachLogOut.model_validate(r, from_attributes=True) for r in rows],
    )

import logging
import re
from decimal import Decimal
from pathlib import Path
from typing import Annotated, Any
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
from app.auth.deps import (
    ActiveScope,
    consume_free_ai_call_quota,
    consume_free_resume_quota,
    get_active_scope,
    get_current_user,
    get_user_from_header_or_resource_token,
    resolve_batch_access,
    resolve_effective_byok_override,
    verify_batch_access,
)
from app.auth.rate_limit import enforce_rate_limit
from app.config import get_settings
from app.db.models import (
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
    CopilotQuestion,
    CopilotResponse,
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
from app.services.pii_redactor import (
    blind_candidate_label,
    redact_parsed_sections,
    redact_pii_text,
)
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
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> TalentPoolListResponse:
    if pipeline_stage is not None and pipeline_stage not in VALID_PIPELINE_STAGES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid pipeline_stage '{pipeline_stage}'.",
        )

    stmt = (
        select(ResumeTask, ScreeningBatch.job_title)
        .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
    )
    if scope.workspace_id is not None:
        stmt = stmt.where(ScreeningBatch.workspace_id == scope.workspace_id)
    else:
        stmt = stmt.where(
            ScreeningBatch.workspace_id.is_(None),
            ScreeningBatch.owner_id == scope.user.id,
        )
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
        items.append(
            TalentPoolItem(
                id=task.id,
                batch_id=task.batch_id,
                job_title=job_title,
                filename=task.filename,
                status=task.status,
                final_score=float(task.final_score) if task.final_score is not None else None,
                sub_scores=task.sub_scores,
                inflation_flags=task.inflation_flags,
                model_tier_used=task.model_tier_used,
                pipeline_stage=getattr(task, "pipeline_stage", "NEW") or "NEW",
                reviewer_notes=getattr(task, "reviewer_notes", None),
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
    task, _batch, _ws = await _get_accessible_task_and_batch(
        db, task_id, current_user, require_write=True
    )

    if payload.pipeline_stage is not None:
        if payload.pipeline_stage not in VALID_PIPELINE_STAGES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid pipeline_stage '{payload.pipeline_stage}'.",
            )
        task.pipeline_stage = payload.pipeline_stage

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
    _ws, effective_role = await resolve_batch_access(db, batch, current_user)
    is_blind_active = bool(getattr(batch, "blind_mode", False)) and (
        getattr(batch, "blind_revealed_at", None) is None
    )
    out = TaskDetailResponse.model_validate(task).model_copy(
        update={
            "workspace_id": batch.workspace_id,
            "effective_role": effective_role,
            "blind_masked": is_blind_active,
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
) -> dict[str, Any]:
    skills_raw = (task.parsed_sections or {}).get("skills") if isinstance(task.parsed_sections, dict) else None
    top_skills = ", ".join(str(s) for s in (skills_raw or [])[:4]) or "the claimed stack"
    flags = task.inflation_flags if isinstance(task.inflation_flags, list) else []
    has_flags = len(flags) > 0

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
    fallback_payload = _build_copilot_fallback(task, focus=focus, locale=payload.locale)

    lang_hint = "Simplified Chinese" if payload.locale == "zh" else "English"
    safe_raw = escape_resume_delimiters((task.raw_text or "")[:3500])
    user_prompt = (
        f"Target Role: {batch.job_title}\n"
        f"Interviewer Focus Topic: {focus}\n"
        f"Candidate Score: {task.final_score}\n"
        f"Inflation Flags: {task.inflation_flags or []}\n"
        f"Output Language: {lang_hint}\n"
        f"<resume_text>\n{safe_raw}\n</resume_text>"
    )
    system_prompt = (
        "You are a senior staff interviewer assistant. Generate 3 sharp, non-generic technical "
        f"follow-up questions in {lang_hint} focused strictly on the interviewer's topic and grounded "
        f"in the candidate's resume. {PROMPT_INJECTION_GUARD} "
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

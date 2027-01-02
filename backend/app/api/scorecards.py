import secrets
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.graph import infer_role_category, normalize_role_category
from app.agent.memory import store_calibration_feedback
from app.auth.deps import (
    consume_free_ai_call_quota,
    get_current_user,
    resolve_batch_access,
    resolve_effective_byok_override,
    verify_batch_access,
)
from app.auth.rate_limit import enforce_rate_limit
from app.auth.security import SecretDecryptError, decrypt_secret
from app.db.models import InterviewScorecard, ResumeTask, ScreeningBatch
from app.db.session import get_db
from app.rag.embeddings import EmbeddingServiceError
from app.schemas import (
    CalibrationDraftOut,
    DebriefRequest,
    DebriefResponse,
    PublicScorecardResponse,
    ScorecardAnswerItem,
    ScorecardListResponse,
    ScorecardOut,
    ScorecardQuestionItem,
    ScorecardRemindResponse,
)
from app.services.audit import record_audit_event
from app.services.debrief_synthesizer import (
    build_deterministic_debrief,
    synthesize_debrief_with_llm,
)
from app.services.pii_redactor import blind_candidate_label, redact_pii_text
from app.services.scorecard_sla import (
    format_overdue_duration,
    safe_candidate_label_for_webhook,
)
from app.services.webhooks import (
    build_scorecard_overdue_lines,
    send_webhook_request,
)

router = APIRouter(prefix="/api/v1", tags=["scorecards"])
public_router = APIRouter(prefix="/api/v1/public/interviews", tags=["public-interviews"])

VALID_VERDICTS = frozenset({"STRONG_HIRE", "HIRE", "LEAN_NO", "NO_HIRE"})
VERDICT_ANCHORS: dict[str, float] = {
    "STRONG_HIRE": 92.0,
    "HIRE": 82.0,
    "LEAN_NO": 58.0,
    "NO_HIRE": 42.0,
}


class ScorecardCreateRequest(BaseModel):
    round_name: str = Field(default="Technical Round 1", min_length=1, max_length=80)
    interviewer_name: str | None = Field(default=None, max_length=100)
    questions: list[ScorecardQuestionItem] | None = Field(default=None, max_length=20)
    expires_in_hours: int | None = Field(default=168, ge=1, le=720)
    sla_hours: int | None = Field(default=24, ge=4, le=168)


class ScorecardSubmitRequest(BaseModel):
    interviewer_name: str = Field(min_length=1, max_length=100)
    overall_verdict: str = Field(min_length=1, max_length=24)
    responses: list[ScorecardAnswerItem] = Field(default_factory=list, max_length=30)
    summary_notes: str | None = Field(default=None, max_length=4000)


class ApplyCalibrationRequest(BaseModel):
    adjusted_score: float | None = Field(default=None, ge=0.0, le=100.0)
    reason: str | None = Field(default=None, max_length=1000)


def _is_expired(expires_at: datetime | None) -> bool:
    if expires_at is None:
        return False
    check = expires_at if expires_at.tzinfo is not None else expires_at.replace(tzinfo=UTC)
    return check <= datetime.now(UTC)


def _build_default_questions(task: ResumeTask) -> list[dict[str, Any]]:
    questions: list[dict[str, Any]] = []
    raw_qs = task.interview_questions if isinstance(task.interview_questions, list) else []
    for idx, q in enumerate(raw_qs[:8], start=1):
        text = q.get("question", "") if isinstance(q, dict) else str(q or "")
        text = text.strip()
        if not text:
            continue
        questions.append(
            {
                "id": f"q{idx}",
                "question": text[:1000],
                "rationale": "Generated from HirePilot screening evidence.",
                "strong_signal": "Provides concrete metrics, trade-offs, and failure modes.",
                "red_flag": "Remains high-level or cannot defend claimed implementation details.",
            }
        )

    raw_flags = task.inflation_flags if isinstance(task.inflation_flags, list) else []
    if not questions:
        for idx, flag in enumerate(raw_flags[:3], start=1):
            reason = str(flag.get("reason") or flag.get("matched") or "").strip() if isinstance(flag, dict) else ""
            if not reason:
                continue
            questions.append(
                {
                    "id": f"f{idx}",
                    "question": f"Walk through concrete production evidence behind: {reason}"[:1000],
                    "rationale": "Targeted anti-inflation verification prompt.",
                    "strong_signal": "Demonstrates ownership, architecture decisions, and real measurements.",
                    "red_flag": "Attributes coursework or boilerplate work without personal depth.",
                }
            )

    if not questions:
        questions.append(
            {
                "id": "q1",
                "question": "Walk through your most complex technical system, key bottlenecks, and how you measured impact.",
                "rationale": "Default technical depth verification prompt.",
                "strong_signal": "Clear design trade-offs, debugging story, and verified metrics.",
                "red_flag": "Buzzword-heavy overview lacking concrete implementation specifics.",
            }
        )
    return questions


def compute_calibration_draft(
    task: ResumeTask,
    scorecard: InterviewScorecard,
) -> CalibrationDraftOut | None:
    if scorecard.status != "SUBMITTED" or not scorecard.overall_verdict:
        return None
    verdict = scorecard.overall_verdict.upper()
    if verdict not in VERDICT_ANCHORS:
        return None

    ai_raw = task.ai_original_score if task.ai_original_score is not None else task.final_score
    if ai_raw is None:
        return None
    ai_score = float(ai_raw)
    anchor = VERDICT_ANCHORS[verdict]

    responses = scorecard.responses_json if isinstance(scorecard.responses_json, list) else []
    ratings = [
        int(r.get("rating", 0))
        for r in responses
        if isinstance(r, dict) and isinstance(r.get("rating"), (int, float))
    ]
    rating_score = (sum(ratings) / len(ratings)) * 20.0 if ratings else anchor
    blended = round((anchor + rating_score) / 2.0, 1)

    notes_snippet = (scorecard.summary_notes or "").strip()[:220]
    flagged_count = sum(
        1
        for r in responses
        if isinstance(r, dict) and str(r.get("signal_hit") or "").lower() == "red_flag"
    )
    strong_count = sum(
        1
        for r in responses
        if isinstance(r, dict) and str(r.get("signal_hit") or "").lower() == "strong"
    )

    if ai_score >= 75.0 and verdict in {"NO_HIRE", "LEAN_NO"}:
        suggested = max(20.0, min(68.0, blended))
        detail = f" {flagged_count} red-flag answer(s) observed." if flagged_count else ""
        note_part = f" Notes: {notes_snippet}" if notes_snippet else ""
        return CalibrationDraftOut(
            divergent=True,
            direction="false_positive",
            ai_score=round(ai_score, 1),
            verdict=verdict,
            suggested_score=round(suggested, 1),
            reason=(
                f"Post-interview calibration ({scorecard.round_name}): AI scored {ai_score:.1f} "
                f"but interviewer rated {verdict}.{detail}{note_part}"
            )[:1000],
        )

    if ai_score < 68.0 and verdict in {"STRONG_HIRE", "HIRE"}:
        suggested = max(74.0, min(96.0, blended))
        detail = f" {strong_count} strong-signal answer(s) observed." if strong_count else ""
        note_part = f" Notes: {notes_snippet}" if notes_snippet else ""
        return CalibrationDraftOut(
            divergent=True,
            direction="false_negative",
            ai_score=round(ai_score, 1),
            verdict=verdict,
            suggested_score=round(suggested, 1),
            reason=(
                f"Post-interview calibration ({scorecard.round_name}): AI scored {ai_score:.1f} "
                f"but interviewer rated {verdict}.{detail}{note_part}"
            )[:1000],
        )

    return CalibrationDraftOut(
        divergent=False,
        direction="aligned",
        ai_score=round(ai_score, 1),
        verdict=verdict,
        suggested_score=round(ai_score, 1),
        reason=(
            f"Aligned with interview outcome ({scorecard.round_name}: {verdict}, AI {ai_score:.1f})."
        ),
    )


def _to_scorecard_out(
    task: ResumeTask,
    sc: InterviewScorecard,
    *,
    redacted_until_submit: bool = False,
) -> ScorecardOut:
    raw_qs = sc.questions_json if isinstance(sc.questions_json, list) else []
    questions = [ScorecardQuestionItem.model_validate(q) for q in raw_qs if isinstance(q, dict)]
    sla_due_at = getattr(sc, "sla_due_at", None)
    reminder_sent_at = getattr(sc, "reminder_sent_at", None)
    now = datetime.now(UTC)
    if sla_due_at is not None:
        due_cmp = sla_due_at if sla_due_at.tzinfo is not None else sla_due_at.replace(tzinfo=UTC)
        sla_overdue = sc.status == "OPEN" and due_cmp < now
    else:
        sla_overdue = False

    if redacted_until_submit:
        return ScorecardOut(
            id=sc.id,
            task_id=sc.task_id,
            token=sc.token,
            round_name=sc.round_name,
            interviewer_name=sc.interviewer_name,
            questions=questions,
            responses=None,
            overall_verdict=None,
            overall_score=None,
            summary_notes=None,
            status=sc.status,
            calibration_applied=bool(sc.calibration_applied),
            calibration_memory_id=None,
            calibration_draft=None,
            expires_at=sc.expires_at,
            sla_due_at=sla_due_at,
            reminder_sent_at=reminder_sent_at,
            sla_overdue=sla_overdue,
            redacted_until_submit=True,
            submitted_at=sc.submitted_at,
            created_at=sc.created_at,
            updated_at=sc.updated_at,
        )

    raw_res = sc.responses_json if isinstance(sc.responses_json, list) else None
    responses = (
        [ScorecardAnswerItem.model_validate(r) for r in raw_res if isinstance(r, dict)]
        if raw_res is not None
        else None
    )
    return ScorecardOut(
        id=sc.id,
        task_id=sc.task_id,
        token=sc.token,
        round_name=sc.round_name,
        interviewer_name=sc.interviewer_name,
        questions=questions,
        responses=responses,
        overall_verdict=sc.overall_verdict,
        overall_score=float(sc.overall_score) if sc.overall_score is not None else None,
        summary_notes=sc.summary_notes,
        status=sc.status,
        calibration_applied=bool(sc.calibration_applied),
        calibration_memory_id=sc.calibration_memory_id,
        calibration_draft=compute_calibration_draft(task, sc),
        expires_at=sc.expires_at,
        sla_due_at=sla_due_at,
        reminder_sent_at=reminder_sent_at,
        sla_overdue=sla_overdue,
        redacted_until_submit=False,
        submitted_at=sc.submitted_at,
        created_at=sc.created_at,
        updated_at=sc.updated_at,
    )


def _to_public_scorecard(
    sc: InterviewScorecard,
    task: ResumeTask,
    batch: ScreeningBatch,
) -> PublicScorecardResponse:
    raw_skills = (
        task.parsed_sections.get("skills")
        if isinstance(task.parsed_sections, dict)
        else None
    )
    skills = [str(s) for s in raw_skills[:20] if s] if isinstance(raw_skills, list) else []
    raw_qs = sc.questions_json if isinstance(sc.questions_json, list) else []
    questions = [ScorecardQuestionItem.model_validate(q) for q in raw_qs if isinstance(q, dict)]
    raw_res = sc.responses_json if isinstance(sc.responses_json, list) else None
    responses = (
        [ScorecardAnswerItem.model_validate(r) for r in raw_res if isinstance(r, dict)]
        if raw_res is not None
        else None
    )
    ai_val = task.ai_original_score if task.ai_original_score is not None else task.final_score
    is_blind = bool(getattr(batch, "blind_mode", False)) and (
        getattr(batch, "blind_revealed_at", None) is None
    )
    candidate_label = "Blind Candidate" if is_blind else task.filename
    safe_quotes = task.evidence_quotes
    if is_blind and isinstance(safe_quotes, list):
        safe_quotes = [
            {**q, "quote": redact_pii_text(str(q.get("quote") or ""))}
            if isinstance(q, dict)
            else redact_pii_text(str(q))
            for q in safe_quotes
        ]
    return PublicScorecardResponse(
        id=sc.id,
        round_name=sc.round_name,
        interviewer_name=sc.interviewer_name,
        status=sc.status,
        job_title=batch.job_title,
        candidate_label=candidate_label,
        ai_score=float(ai_val) if ai_val is not None else None,
        skills=skills,
        inflation_flags=task.inflation_flags,
        evidence_quotes=safe_quotes,
        questions=questions,
        responses=responses,
        overall_verdict=sc.overall_verdict,
        overall_score=float(sc.overall_score) if sc.overall_score is not None else None,
        summary_notes=sc.summary_notes,
        expires_at=sc.expires_at,
        submitted_at=sc.submitted_at,
    )


@router.post(
    "/tasks/{task_id}/scorecards",
    response_model=ScorecardOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_task_scorecard(
    task_id: UUID,
    payload: ScorecardCreateRequest,
    current_user: Annotated[Any, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ScorecardOut:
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
    await verify_batch_access(db, batch, current_user, require_write=True)

    questions = (
        [q.model_dump() for q in payload.questions]
        if payload.questions
        else _build_default_questions(task)
    )
    now_utc = datetime.now(UTC)
    expires_at = (
        now_utc + timedelta(hours=payload.expires_in_hours)
        if payload.expires_in_hours is not None
        else None
    )
    sla_due_at = (
        now_utc + timedelta(hours=payload.sla_hours)
        if payload.sla_hours is not None
        else None
    )
    sc = InterviewScorecard(
        task_id=task.id,
        owner_id=current_user.id,
        workspace_id=getattr(batch, "workspace_id", None),
        token=secrets.token_urlsafe(24),
        round_name=payload.round_name.strip(),
        interviewer_name=payload.interviewer_name.strip() if payload.interviewer_name else None,
        questions_json=questions,
        status="OPEN",
        calibration_applied=False,
        expires_at=expires_at,
        sla_due_at=sla_due_at,
    )
    db.add(sc)
    await db.commit()
    await db.refresh(sc)
    return _to_scorecard_out(task, sc)


@router.get("/tasks/{task_id}/scorecards", response_model=ScorecardListResponse)
async def list_task_scorecards(
    task_id: UUID,
    current_user: Annotated[Any, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ScorecardListResponse:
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
    _ws, effective_role = await resolve_batch_access(db, batch, current_user, require_write=False)

    rows = list(
        (
            await db.execute(
                select(InterviewScorecard)
                .where(InterviewScorecard.task_id == task.id)
                .order_by(desc(InterviewScorecard.created_at))
            )
        )
        .scalars()
        .all()
    )

    blind_feedback = bool(getattr(batch, "blind_feedback_mode", False))
    own_open_ids: set[UUID] = set()
    if blind_feedback and effective_role != "owner":
        user_name = str(getattr(current_user, "name", "") or "").strip().lower()
        user_email = str(getattr(current_user, "email", "") or "").strip().lower()
        for sc in rows:
            if sc.status != "OPEN":
                continue
            int_name = str(getattr(sc, "interviewer_name", "") or "").strip().lower()
            matches_identity = bool(int_name) and int_name in {user_name, user_email}
            matches_owner = not int_name and getattr(sc, "owner_id", None) == current_user.id
            if matches_identity or matches_owner:
                own_open_ids.add(sc.id)

    has_pending_own = bool(own_open_ids)
    items = [
        _to_scorecard_out(
            task,
            sc,
            redacted_until_submit=(
                has_pending_own and sc.id not in own_open_ids and sc.status == "SUBMITTED"
            ),
        )
        for sc in rows
    ]
    return ScorecardListResponse(count=len(items), items=items)


@router.post("/scorecards/{scorecard_id}/remind", response_model=ScorecardRemindResponse)
async def send_scorecard_reminder(
    scorecard_id: UUID,
    current_user: Annotated[Any, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ScorecardRemindResponse:
    row = (
        await db.execute(
            select(InterviewScorecard, ResumeTask, ScreeningBatch)
            .join(ResumeTask, InterviewScorecard.task_id == ResumeTask.id)
            .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
            .where(InterviewScorecard.id == scorecard_id)
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Scorecard not found")
    sc, task, batch = row
    ws, _effective_role = await resolve_batch_access(db, batch, current_user, require_write=True)

    if sc.status != "OPEN":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only open scorecards can receive reminders.",
        )

    now_utc = datetime.now(UTC)
    sc.reminder_sent_at = now_utc
    webhook_dispatched = False
    candidate_label = safe_candidate_label_for_webhook(batch, task)
    sla_due_at = getattr(sc, "sla_due_at", None)
    overdue_label = (
        format_overdue_duration(sla_due_at, now_utc)
        if sla_due_at is not None and (
            (sla_due_at if sla_due_at.tzinfo else sla_due_at.replace(tzinfo=UTC)) < now_utc
        )
        else "pending (manual nudge)"
    )

    if ws is not None:
        raw_cfg = getattr(ws, "webhook_config_json", None)
        cfg = raw_cfg if isinstance(raw_cfg, dict) else {}
        enc_url = str(cfg.get("webhook_url_enc") or "").strip()
        if cfg.get("enabled") and enc_url:
            try:
                webhook_url = decrypt_secret(enc_url).strip()
            except SecretDecryptError:
                webhook_url = ""
            if webhook_url:
                lines = build_scorecard_overdue_lines(
                    job_title=str(getattr(batch, "job_title", "") or ""),
                    round_name=str(getattr(sc, "round_name", "") or "Interview"),
                    interviewer_name=getattr(sc, "interviewer_name", None),
                    candidate_label=candidate_label,
                    overdue_duration=overdue_label,
                )
                try:
                    res = await send_webhook_request(
                        webhook_url,
                        provider=str(cfg.get("provider") or "").strip() or None,
                        title=f"Scorecard Reminder · {getattr(batch, 'job_title', '')}",
                        lines=lines,
                    )
                    webhook_dispatched = bool(res.get("ok"))
                except Exception:  # noqa: BLE001
                    webhook_dispatched = False

        record_audit_event(
            db,
            workspace_id=ws.id,
            actor=current_user,
            action="scorecard.reminded",
            target_type="scorecard",
            target_id=sc.id,
            summary=f"Sent reminder for {sc.round_name} ({candidate_label})",
            metadata={"webhook_dispatched": webhook_dispatched, "overdue": overdue_label},
        )

    await db.commit()
    return ScorecardRemindResponse(
        scorecard_id=sc.id,
        reminder_sent_at=now_utc,
        webhook_dispatched=webhook_dispatched,
        message=(
            "Reminder sent via workspace webhook."
            if webhook_dispatched
            else "Reminder timestamp recorded (no active workspace webhook configured)."
        ),
    )


@router.post("/scorecards/{scorecard_id}/apply-calibration", response_model=ScorecardOut)
async def apply_scorecard_calibration(
    scorecard_id: UUID,
    payload: ApplyCalibrationRequest,
    current_user: Annotated[Any, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ScorecardOut:
    row = (
        await db.execute(
            select(InterviewScorecard, ResumeTask, ScreeningBatch)
            .join(ResumeTask, InterviewScorecard.task_id == ResumeTask.id)
            .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
            .where(InterviewScorecard.id == scorecard_id)
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Scorecard not found")
    sc, task, batch = row
    await verify_batch_access(db, batch, current_user, require_write=True)

    if sc.status != "SUBMITTED":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Scorecard must be submitted before applying calibration.",
        )
    if sc.calibration_applied:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Calibration rule has already been applied for this scorecard.",
        )

    draft = compute_calibration_draft(task, sc)
    adjusted_val = (
        payload.adjusted_score
        if payload.adjusted_score is not None
        else (draft.suggested_score if draft is not None else None)
    )
    reason_val = (
        payload.reason.strip()
        if payload.reason and payload.reason.strip()
        else (draft.reason if draft is not None else "")
    )
    if adjusted_val is None or not reason_val:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Adjusted score and calibration reason are required.",
        )

    rubric = batch.rubric_json if isinstance(batch.rubric_json, dict) else {}
    raw_role = str(rubric.get("role_category") or "")
    role_category = normalize_role_category(
        raw_role or infer_role_category(batch.job_title, batch.jd_text),
        job_title=batch.job_title,
        jd_text=batch.jd_text,
    )

    try:
        memory = await store_calibration_feedback(
            db,
            task=task,
            role_category=role_category,
            adjusted_score=Decimal(f"{adjusted_val:.2f}"),
            reason=reason_val,
            owner_id=current_user.id,
            workspace_id=getattr(batch, "workspace_id", None),
        )
    except EmbeddingServiceError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Embedding service unavailable for calibration rule: {exc}",
        ) from exc

    sc.calibration_applied = True
    sc.calibration_memory_id = memory.id
    await db.commit()
    await db.refresh(sc)
    await db.refresh(task)
    return _to_scorecard_out(task, sc)


@router.delete("/scorecards/{scorecard_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_scorecard(
    scorecard_id: UUID,
    current_user: Annotated[Any, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    row = (
        await db.execute(
            select(InterviewScorecard, ScreeningBatch)
            .join(ResumeTask, InterviewScorecard.task_id == ResumeTask.id)
            .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
            .where(InterviewScorecard.id == scorecard_id)
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Scorecard not found")
    sc, batch = row
    await verify_batch_access(db, batch, current_user, require_write=True)
    await db.delete(sc)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@public_router.get("/{token}", response_model=PublicScorecardResponse)
async def resolve_public_interview_scorecard(
    token: str,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PublicScorecardResponse:
    await enforce_rate_limit(request, bucket="public_interview", max_requests=60, window_seconds=600)
    row = (
        await db.execute(
            select(InterviewScorecard, ResumeTask, ScreeningBatch)
            .join(ResumeTask, InterviewScorecard.task_id == ResumeTask.id)
            .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
            .where(
                InterviewScorecard.token == token.strip(),
                InterviewScorecard.status != "REVOKED",
            )
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Scorecard link not found")
    sc, task, batch = row
    if _is_expired(sc.expires_at):
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="Scorecard link has expired")
    return _to_public_scorecard(sc, task, batch)


@public_router.post("/{token}/submit", response_model=PublicScorecardResponse)
async def submit_public_interview_scorecard(
    token: str,
    payload: ScorecardSubmitRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PublicScorecardResponse:
    await enforce_rate_limit(
        request, bucket="public_interview_submit", max_requests=20, window_seconds=600
    )
    row = (
        await db.execute(
            select(InterviewScorecard, ResumeTask, ScreeningBatch)
            .join(ResumeTask, InterviewScorecard.task_id == ResumeTask.id)
            .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
            .where(
                InterviewScorecard.token == token.strip(),
                InterviewScorecard.status != "REVOKED",
            )
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Scorecard link not found")
    sc, task, batch = row
    if _is_expired(sc.expires_at):
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="Scorecard link has expired")
    if sc.status == "SUBMITTED":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This interview scorecard has already been submitted.",
        )

    verdict = payload.overall_verdict.strip().upper()
    if verdict not in VALID_VERDICTS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid overall_verdict '{payload.overall_verdict}'.",
        )

    anchor = VERDICT_ANCHORS[verdict]
    cleaned_responses = [r.model_dump() for r in payload.responses]
    if cleaned_responses:
        avg_rating = sum(int(r["rating"]) for r in cleaned_responses) / len(cleaned_responses)
        computed_score = round((anchor + avg_rating * 20.0) / 2.0, 2)
    else:
        computed_score = anchor

    sc.interviewer_name = payload.interviewer_name.strip()
    sc.overall_verdict = verdict
    sc.overall_score = Decimal(f"{computed_score:.2f}")
    sc.responses_json = cleaned_responses
    sc.summary_notes = payload.summary_notes.strip() if payload.summary_notes else None
    sc.status = "SUBMITTED"
    sc.submitted_at = datetime.now(UTC)
    sc.updated_at = datetime.now(UTC)
    await db.commit()
    await db.refresh(sc)
    return _to_public_scorecard(sc, task, batch)


@router.post("/tasks/{task_id}/debrief", response_model=DebriefResponse)
async def generate_task_debrief(
    task_id: UUID,
    payload: DebriefRequest,
    request: Request,
    current_user: Annotated[Any, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> DebriefResponse:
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
    if not submitted_scs:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one submitted interview scorecard is required to generate a debrief.",
        )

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

    if not can_write:
        det = build_deterministic_debrief(
            task=task,
            batch=batch,
            submitted_scorecards=submitted_scs,
            locale=payload.locale,
            blind_masked=should_mask,
            candidate_label=candidate_label,
        )
        result = DebriefResponse.model_validate(det)
    else:
        await enforce_rate_limit(request, bucket="ai_debrief", max_requests=20, window_seconds=600)
        byok_override, _src = resolve_effective_byok_override(current_user, ws)
        if await consume_free_ai_call_quota(db, current_user, 1, workspace=ws):
            await db.commit()
        result = await synthesize_debrief_with_llm(
            task=task,
            batch=batch,
            submitted_scorecards=submitted_scs,
            locale=payload.locale,
            blind_masked=should_mask,
            candidate_label=candidate_label,
            byok_override=byok_override,
        )

    ws_id = getattr(batch, "workspace_id", None)
    if ws_id is not None:
        record_audit_event(
            db,
            workspace_id=ws_id,
            actor=current_user,
            action="task.debrief_generated",
            target_type="task",
            target_id=task.id,
            summary=f"Generated hiring debrief for {candidate_label}",
            metadata={
                "round_count": result.metrics.round_count,
                "has_disagreement": result.metrics.has_disagreement,
                "recommended_decision": result.recommended_decision,
            },
        )
        await db.commit()

    return result

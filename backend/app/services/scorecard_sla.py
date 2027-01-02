"""Automated scorecard SLA reminder sweep with atomic multi-worker idempotency."""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import InterviewScorecard, ResumeTask, ScreeningBatch, Workspace
from app.services.pii_redactor import redact_pii_text
from app.services.webhooks import (
    build_scorecard_overdue_lines,
    dispatch_workspace_webhook,
)

logger = logging.getLogger("hirepilot.scorecard_sla")

DispatchFn = Callable[..., Awaitable[bool]]


def safe_candidate_label_for_webhook(batch: Any, task: Any) -> str:
    """Never expose unrevealed blind candidate filenames or PII in outbound webhooks."""
    is_blind = bool(getattr(batch, "blind_mode", False))
    is_revealed = getattr(batch, "blind_revealed_at", None) is not None
    if is_blind and not is_revealed:
        return "Blind Candidate"
    raw_name = str(getattr(task, "filename", "") or "Candidate").strip()
    return redact_pii_text(raw_name)[:120] or "Candidate"


def format_overdue_duration(sla_due_at: datetime | None, now: datetime | None = None) -> str:
    """Format elapsed time past SLA due timestamp as a human-readable string."""
    if sla_due_at is None:
        return "overdue"
    ref = now or datetime.now(UTC)
    due = sla_due_at if sla_due_at.tzinfo is not None else sla_due_at.replace(tzinfo=UTC)
    delta_sec = max(0, int((ref - due).total_seconds()))
    if delta_sec < 3600:
        mins = max(1, delta_sec // 60)
        return f"{mins}m"
    hours = delta_sec // 3600
    if hours < 48:
        rem_mins = (delta_sec % 3600) // 60
        return f"{hours}h {rem_mins}m" if rem_mins else f"{hours}h"
    days = hours // 24
    rem_hours = hours % 24
    return f"{days}d {rem_hours}h" if rem_hours else f"{days}d"


async def sweep_overdue_scorecards(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    now: datetime | None = None,
    limit: int = 50,
    dispatch_fn: DispatchFn | None = None,
) -> int:
    """Find overdue open scorecards in webhook-enabled workspaces and remind each at most once."""
    ref_now = now or datetime.now(UTC)
    sender: DispatchFn = dispatch_fn or dispatch_workspace_webhook

    async with session_factory() as session:
        rows = (
            await session.execute(
                select(InterviewScorecard, ResumeTask, ScreeningBatch, Workspace)
                .join(ResumeTask, InterviewScorecard.task_id == ResumeTask.id)
                .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
                .join(Workspace, ScreeningBatch.workspace_id == Workspace.id)
                .where(
                    InterviewScorecard.status == "OPEN",
                    InterviewScorecard.sla_due_at.is_not(None),
                    InterviewScorecard.sla_due_at < ref_now,
                    InterviewScorecard.reminder_sent_at.is_(None),
                    ScreeningBatch.workspace_id.is_not(None),
                )
                .order_by(InterviewScorecard.sla_due_at.asc())
                .limit(limit)
            )
        ).all()

    reminded_count = 0
    for sc, task, batch, ws in rows:
        raw_cfg = getattr(ws, "webhook_config_json", None)
        cfg = raw_cfg if isinstance(raw_cfg, dict) else {}
        if not cfg.get("enabled") or not str(cfg.get("webhook_url_enc") or "").strip():
            continue
        raw_events = cfg.get("events")
        if isinstance(raw_events, list) and raw_events and "scorecard_overdue" not in raw_events:
            continue

        # Atomic conditional claim prevents duplicate reminders across concurrent workers.
        async with session_factory() as claim_session:
            claimed_id = (
                await claim_session.execute(
                    update(InterviewScorecard)
                    .where(
                        InterviewScorecard.id == sc.id,
                        InterviewScorecard.status == "OPEN",
                        InterviewScorecard.reminder_sent_at.is_(None),
                    )
                    .values(reminder_sent_at=ref_now)
                    .returning(InterviewScorecard.id)
                )
            ).scalar_one_or_none()
            await claim_session.commit()

        if claimed_id is None:
            continue

        candidate_label = safe_candidate_label_for_webhook(batch, task)
        overdue_label = format_overdue_duration(getattr(sc, "sla_due_at", None), ref_now)
        lines = build_scorecard_overdue_lines(
            job_title=str(getattr(batch, "job_title", "") or ""),
            round_name=str(getattr(sc, "round_name", "") or "Interview"),
            interviewer_name=getattr(sc, "interviewer_name", None),
            candidate_label=candidate_label,
            overdue_duration=overdue_label,
        )
        ok = await sender(
            session_factory,
            workspace_id=ws.id,
            event_type="scorecard_overdue",
            title=f"Scorecard SLA Overdue · {getattr(batch, 'job_title', '')}",
            lines=lines,
        )
        if ok:
            reminded_count += 1
        else:
            logger.debug("Scorecard SLA webhook did not succeed for scorecard %s", sc.id)

    return reminded_count

"""Workspace governance policy helpers and automated data retention TTL purge."""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import get_settings
from app.db.models import AuditLog, ResumeTask, ScreeningBatch, Workspace
from app.services.pii_redactor import redact_contact_pii_text
from app.services.storage import sanitize_filename

logger = logging.getLogger("hirepilot.retention")

PURGED_RAW_TEXT_MARKER = "[已按数据留存策略自动匿名化清理]"
ALLOWED_RETENTION_DAYS = frozenset({30, 90, 180})
STRIPPED_SECTION_KEYS = frozenset(
    {
        "name",
        "full_name",
        "email",
        "phone",
        "links",
        "urls",
        "github_urls",
        "contact",
        "linkedin",
        "website",
        "portfolio",
    }
)


def normalize_governance_policy(raw: dict[str, Any] | None) -> dict[str, Any]:
    """Return normalized governance policy with safe enterprise defaults."""
    cfg = raw if isinstance(raw, dict) else {}
    raw_days = cfg.get("retention_days_rejected")
    days: int | None = None
    if isinstance(raw_days, (int, float)) and int(raw_days) in ALLOWED_RETENTION_DAYS:
        days = int(raw_days)
    return {
        "retention_days_rejected": days,
        "allow_member_csv_export": bool(cfg.get("allow_member_csv_export", True)),
        "mask_pii_for_members": bool(cfg.get("mask_pii_for_members", False)),
    }


def _anonymize_parsed_sections(parsed: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(parsed, dict):
        return parsed
    cleaned: dict[str, Any] = {}
    for key, val in parsed.items():
        if key.lower() in STRIPPED_SECTION_KEYS:
            continue
        if isinstance(val, str):
            cleaned[key] = redact_contact_pii_text(val)
        elif isinstance(val, list):
            cleaned[key] = [
                redact_contact_pii_text(str(item)) if isinstance(item, str) else item
                for item in val
            ]
        else:
            cleaned[key] = val
    return cleaned


def _remove_file_if_present(upload_root: Path, batch_id: UUID, task_id: UUID, filename: str) -> bool:
    safe_name = sanitize_filename(filename)
    candidate = (upload_root / str(batch_id) / f"{task_id}_{safe_name}").resolve()
    try:
        if not candidate.is_relative_to(upload_root.resolve()):
            return False
        if candidate.is_file():
            candidate.unlink()
            return True
    except OSError:
        logger.debug("Ignoring error removing purged resume file %s", candidate, exc_info=True)
    return False


async def purge_expired_rejected_tasks(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    upload_dir: str | None = None,
    now: datetime | None = None,
    limit_per_workspace: int = 100,
) -> int:
    """Anonymize expired REJECTED resumes & delete uploaded files while keeping aggregate scores."""
    ref_now = now or datetime.now(UTC)
    root = Path(upload_dir or get_settings().upload_dir)
    total_purged = 0

    async with session_factory() as session:
        workspaces = list(
            (
                await session.execute(
                    select(Workspace).where(Workspace.governance_policy_json.is_not(None))
                )
            )
            .scalars()
            .all()
        )

    for ws in workspaces:
        policy = normalize_governance_policy(getattr(ws, "governance_policy_json", None))
        days = policy["retention_days_rejected"]
        if days is None:
            continue
        cutoff = ref_now - timedelta(days=int(days))

        async with session_factory() as ws_session:
            ts_expr = func.coalesce(ResumeTask.stage_changed_at, ResumeTask.updated_at)
            rows = (
                await ws_session.execute(
                    select(ResumeTask, ScreeningBatch)
                    .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
                    .where(
                        ScreeningBatch.workspace_id == ws.id,
                        ResumeTask.pipeline_stage == "REJECTED",
                        ts_expr < cutoff,
                        func.coalesce(ResumeTask.raw_text, "") != PURGED_RAW_TEXT_MARKER,
                    )
                    .limit(limit_per_workspace)
                )
            ).all()

            if not rows:
                continue

            purged_by_batch: dict[UUID, int] = {}
            for task, batch in rows:
                await asyncio.to_thread(
                    _remove_file_if_present, root, batch.id, task.id, task.filename
                )
                task.raw_text = PURGED_RAW_TEXT_MARKER
                task.parsed_sections = _anonymize_parsed_sections(
                    getattr(task, "parsed_sections", None)
                )
                cp = getattr(task, "checkpoint_state", None)
                if isinstance(cp, dict) and ("raw_text" in cp or "parsed_sections" in cp):
                    new_cp = dict(cp)
                    new_cp.pop("raw_text", None)
                    new_cp.pop("parsed_sections", None)
                    task.checkpoint_state = new_cp
                purged_by_batch[batch.id] = purged_by_batch.get(batch.id, 0) + 1
                total_purged += 1

            for bid, cnt in purged_by_batch.items():
                ws_session.add(
                    AuditLog(
                        workspace_id=ws.id,
                        actor_id=None,
                        actor_name="Retention Policy",
                        actor_email=None,
                        action="retention.purged",
                        target_type="batch",
                        target_id=str(bid),
                        summary=f"Auto-anonymized {cnt} rejected resume(s) older than {days} days",
                        metadata_json={"purged_count": cnt, "retention_days": days},
                    )
                )
            await ws_session.commit()

    return total_purged

"""Immutable workspace audit logging helper."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import AuditLog


def record_audit_event(
    db: AsyncSession,
    *,
    workspace_id: UUID | None,
    actor: Any | None,
    action: str,
    target_type: str,
    target_id: str | UUID | None = None,
    summary: str,
    metadata: dict[str, Any] | None = None,
) -> AuditLog | None:
    """Queue an immutable AuditLog row on the current transaction (no-op for personal scope)."""
    if workspace_id is None:
        return None
    entry = AuditLog(
        workspace_id=workspace_id,
        actor_id=getattr(actor, "id", None),
        actor_name=str(getattr(actor, "name", None) or "System")[:80],
        actor_email=(str(actor.email).strip()[:255] if getattr(actor, "email", None) else None),
        action=action.strip()[:64],
        target_type=target_type.strip()[:40],
        target_id=(str(target_id)[:64] if target_id is not None else None),
        summary=summary.strip()[:255],
        metadata_json=metadata,
    )
    db.add(entry)
    return entry

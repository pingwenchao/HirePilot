"""SSRF-hardened outbound webhook delivery for Feishu, DingTalk, WeCom, Slack, and generic hooks."""

from __future__ import annotations

import logging
import time
from typing import Any
from urllib.parse import urlparse
from uuid import UUID

import httpx
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.auth.security import SecretDecryptError, decrypt_secret
from app.db.models import Workspace
from app.mcp_tools.ssrf import (
    ResolverFn,
    SSRFBlockedError,
    build_ssrf_safe_httpx_client,
    validate_public_api_base_url_target_async,
)

logger = logging.getLogger("hirepilot.webhooks")

VALID_WEBHOOK_PROVIDERS: frozenset[str] = frozenset(
    {"feishu", "dingtalk", "wecom", "slack", "generic"}
)
VALID_WEBHOOK_EVENTS: frozenset[str] = frozenset(
    {"batch_completed", "s_tier_candidate_found", "scorecard_overdue"}
)


def build_scorecard_overdue_lines(
    *,
    job_title: str,
    round_name: str,
    interviewer_name: str | None,
    candidate_label: str,
    overdue_duration: str,
) -> list[str]:
    """Build PII-safe webhook notification lines for overdue interview scorecards."""
    lines = [
        f"Role: {job_title}",
        f"Round: {round_name}",
        f"Candidate: {candidate_label}",
    ]
    if interviewer_name and interviewer_name.strip():
        lines.append(f"Interviewer: {interviewer_name.strip()}")
    lines.append(f"Overdue by: {overdue_duration}")
    return lines
WEBHOOK_TIMEOUT_SECONDS: float = 5.0


def mask_webhook_url(url: str) -> str:
    """Return a masked display string preserving scheme/host while hiding secret tokens."""
    cleaned = (url or "").strip()
    if not cleaned:
        return ""
    parsed = urlparse(cleaned)
    host = parsed.hostname or ""
    path_parts = [p for p in parsed.path.split("/") if p]
    if not host:
        return "****"
    tail = cleaned[-4:] if len(cleaned) >= 4 else cleaned
    first_seg = f"/{path_parts[0]}" if path_parts else ""
    return f"{parsed.scheme or 'https'}://{host}{first_seg}/.../****{tail}"


def detect_webhook_provider(url: str, preferred: str | None = None) -> str:
    if preferred and preferred in VALID_WEBHOOK_PROVIDERS:
        return preferred
    host = (urlparse((url or "").strip()).hostname or "").lower()
    if "feishu.cn" in host or "larksuite.com" in host:
        return "feishu"
    if "dingtalk.com" in host:
        return "dingtalk"
    if "weixin.qq.com" in host:
        return "wecom"
    if "hooks.slack.com" in host or host.endswith(".slack.com"):
        return "slack"
    return "generic"


def format_webhook_payload(
    provider: str,
    *,
    title: str,
    lines: list[str],
) -> dict[str, Any]:
    body_lines = [f"[HirePilot] {title}"]
    for line in lines:
        cleaned = str(line).strip()
        if cleaned:
            body_lines.append(cleaned)
    full_text = "\n".join(body_lines)

    if provider == "feishu":
        return {"msg_type": "text", "content": {"text": full_text}}
    if provider == "dingtalk":
        return {"msgtype": "text", "text": {"content": full_text}}
    if provider == "wecom":
        return {"msgtype": "text", "text": {"content": full_text}}
    return {"text": full_text}


async def send_webhook_request(
    url: str,
    *,
    provider: str | None = None,
    title: str,
    lines: list[str],
    timeout: float = WEBHOOK_TIMEOUT_SECONDS,
    resolver: ResolverFn | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    """Send an SSRF-hardened HTTPS POST webhook with redirects disabled and strict timeout."""
    target = await validate_public_api_base_url_target_async(url, resolver=resolver)
    resolved_provider = detect_webhook_provider(target.url, preferred=provider)
    payload = format_webhook_payload(resolved_provider, title=title, lines=lines)

    started = time.perf_counter()
    if transport is not None:
        client = httpx.AsyncClient(
            follow_redirects=False,
            trust_env=False,
            timeout=timeout,
            transport=transport,
        )
    else:
        client = build_ssrf_safe_httpx_client(target, timeout=timeout)

    async with client:
        response = await client.post(
            target.url,
            json=payload,
            headers={"Content-Type": "application/json", "User-Agent": "HirePilot-Webhook/1.0"},
        )
    elapsed_ms = int((time.perf_counter() - started) * 1000)

    if 300 <= response.status_code < 400:
        location = response.headers.get("location", "")
        raise SSRFBlockedError(
            f"Blocked HTTP redirect ({response.status_code}) from webhook target to '{location}'."
        )

    return {
        "ok": 200 <= response.status_code < 300,
        "status_code": response.status_code,
        "provider": resolved_provider,
        "latency_ms": elapsed_ms,
    }


async def dispatch_workspace_webhook(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    workspace_id: UUID,
    event_type: str,
    title: str,
    lines: list[str],
) -> bool:
    """Best-effort async delivery of a workspace notification event."""
    if event_type not in VALID_WEBHOOK_EVENTS:
        return False
    try:
        async with session_factory() as session:
            ws = await session.get(Workspace, workspace_id)
            if ws is None:
                return False
            raw_cfg = getattr(ws, "webhook_config_json", None)
            cfg = raw_cfg if isinstance(raw_cfg, dict) else {}
            if not cfg.get("enabled"):
                return False
            events = cfg.get("events") or list(VALID_WEBHOOK_EVENTS)
            if event_type not in events:
                return False
            enc_url = str(cfg.get("webhook_url_enc") or "").strip()
            if not enc_url:
                return False
            try:
                webhook_url = decrypt_secret(enc_url).strip()
            except SecretDecryptError:
                logger.warning("Unable to decrypt webhook URL for workspace %s", workspace_id)
                return False
            provider = str(cfg.get("provider") or "").strip() or None

        result = await send_webhook_request(
            webhook_url,
            provider=provider,
            title=title,
            lines=lines,
        )
        if not result["ok"]:
            logger.warning(
                "Webhook delivery returned HTTP %s for workspace %s event=%s",
                result["status_code"],
                workspace_id,
                event_type,
            )
        return bool(result["ok"])
    except Exception:
        logger.warning(
            "Webhook delivery failed for workspace %s event=%s",
            workspace_id,
            event_type,
            exc_info=True,
        )
        return False

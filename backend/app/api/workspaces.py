import asyncio
import logging
import secrets
import shutil
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from openai import AsyncOpenAI
from pydantic import BaseModel, Field
from redis.exceptions import RedisError
from sqlalchemy import desc, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import (
    PAT_PREFIX,
    build_quota_exceeded_exception,
    forbid_pat,
    get_current_user,
    get_user_quota,
    hash_pat_token,
    is_valid_byok_api_key,
)
from app.auth.rate_limit import enforce_rate_limit
from app.auth.security import SecretDecryptError, decrypt_secret, encrypt_secret, mask_api_key
from app.config import get_settings
from app.db.models import (
    AuditLog,
    ScreeningBatch,
    User,
    Workspace,
    WorkspaceApiToken,
    WorkspaceInvite,
    WorkspaceMember,
)
from app.db.redis_client import get_redis
from app.db.session import get_db
from app.mcp_tools.ssrf import (
    SSRFBlockedError,
    build_ssrf_safe_httpx_client,
    validate_public_api_base_url_async,
    validate_public_api_base_url_target_async,
)
from app.queue.streams import purge_workspace_parse_cache
from app.router.model_router import _is_reasoning_model
from app.schemas import (
    AuditLogItemOut,
    AuditLogListResponse,
    ByokTestResponse,
    PublicInvitePreviewOut,
    WorkspaceApiTokenCreateRequest,
    WorkspaceApiTokenCreateResponse,
    WorkspaceApiTokenListResponse,
    WorkspaceApiTokenOut,
    WorkspaceByokOut,
    WorkspaceDetailOut,
    WorkspaceEmailTestRequest,
    WorkspaceEmailTestResponse,
    WorkspaceEmailUpdateRequest,
    WorkspaceGovernancePolicyOut,
    WorkspaceGovernanceUpdateRequest,
    WorkspaceInviteListResponse,
    WorkspaceInviteOut,
    WorkspaceListResponse,
    WorkspaceMemberOut,
    WorkspaceSummaryOut,
    WorkspaceWebhookOut,
    WorkspaceWebhookTestRequest,
    WorkspaceWebhookTestResponse,
    WorkspaceWebhookUpdateRequest,
)
from app.services.audit import record_audit_event
from app.services.email_delivery import (
    EmailDeliveryError,
    sanitize_ws_email_config,
    send_workspace_email,
    validate_email_address,
    validate_no_crlf,
)
from app.services.retention import normalize_governance_policy
from app.services.webhooks import (
    VALID_WEBHOOK_EVENTS,
    detect_webhook_provider,
    mask_webhook_url,
    send_webhook_request,
)

logger = logging.getLogger("hirepilot.api.workspaces")
router = APIRouter(prefix="/api/v1/workspaces", tags=["workspaces"])
public_router = APIRouter(prefix="/api/v1/public/invites", tags=["public-invites"])


class WorkspaceCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=300)


class WorkspaceByokPatch(BaseModel):
    byok_enabled: bool | None = None
    byok_base_url: str | None = Field(default=None, max_length=500)
    byok_model: str | None = Field(default=None, max_length=160)
    byok_api_key: str | None = Field(default=None, max_length=400)
    clear_byok_key: bool = False


class WorkspaceUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=300)
    byok: WorkspaceByokPatch | None = None


class WorkspaceByokTestRequest(BaseModel):
    base_url: str | None = Field(default=None, max_length=500)
    model: str | None = Field(default=None, max_length=160)
    api_key: str | None = Field(default=None, max_length=400)


class MemberRoleUpdateRequest(BaseModel):
    role: Literal["owner", "member", "viewer"]


class WorkspaceInviteCreateRequest(BaseModel):
    role: Literal["member", "viewer"] = "member"
    max_uses: int = Field(default=20, ge=1, le=100)
    expires_in_hours: int | None = Field(default=168, ge=1, le=8760)


class WorkspaceJoinRequest(BaseModel):
    code: str = Field(..., min_length=4, max_length=512)


def _sanitize_ws_byok(raw: dict[str, Any] | None) -> WorkspaceByokOut:
    prefs = raw if isinstance(raw, dict) else {}
    has_key = bool(prefs.get("byok_api_key_enc"))
    return WorkspaceByokOut(
        byok_enabled=bool(prefs.get("byok_enabled", False)),
        byok_base_url=str(prefs.get("byok_base_url") or ""),
        byok_model=str(prefs.get("byok_model") or ""),
        byok_has_key=has_key,
        byok_key_hint=str(prefs.get("byok_key_hint") or "") if has_key else "",
    )


def _sanitize_ws_webhook(raw: dict[str, Any] | None) -> WorkspaceWebhookOut:
    cfg = raw if isinstance(raw, dict) else {}
    has_url = bool(cfg.get("webhook_url_enc"))
    raw_events = cfg.get("events")
    if isinstance(raw_events, list) and raw_events:
        events = [str(ev) for ev in raw_events if str(ev) in VALID_WEBHOOK_EVENTS]
    else:
        events = ["batch_completed", "s_tier_candidate_found"]
    return WorkspaceWebhookOut(
        enabled=bool(cfg.get("enabled", False)),
        provider=str(cfg.get("provider") or "feishu"),
        has_url=has_url,
        url_hint=str(cfg.get("webhook_url_hint") or "") if has_url else "",
        events=events,
    )


async def _require_membership(
    db: AsyncSession,
    workspace_id: UUID,
    user_id: UUID,
    *,
    owner_only: bool = False,
    actor: User | None = None,
) -> tuple[Workspace, WorkspaceMember]:
    if actor is not None:
        forbid_pat(actor)
    row = (
        await db.execute(
            select(Workspace, WorkspaceMember).where(
                Workspace.id == workspace_id,
                WorkspaceMember.workspace_id == workspace_id,
                WorkspaceMember.user_id == user_id,
            )
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found.")
    ws, member = row
    if owner_only and member.role != "owner":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only workspace owners can perform this action.",
        )
    return ws, member


async def _build_workspace_detail(
    db: AsyncSession,
    ws: Workspace,
    role: str,
) -> WorkspaceDetailOut:
    member_rows = (
        await db.execute(
            select(WorkspaceMember, User)
            .join(User, WorkspaceMember.user_id == User.id)
            .where(WorkspaceMember.workspace_id == ws.id)
            .order_by(WorkspaceMember.joined_at.asc())
        )
    ).all()
    members = [
        WorkspaceMemberOut(
            user_id=u.id,
            name=u.name,
            email=u.email,
            role=m.role,
            joined_at=m.joined_at,
        )
        for m, u in member_rows
    ]
    return WorkspaceDetailOut(
        id=ws.id,
        name=ws.name,
        description=ws.description,
        role=role,
        created_by=ws.created_by,
        byok=_sanitize_ws_byok(getattr(ws, "byok_preferences_json", None)),
        webhook=_sanitize_ws_webhook(getattr(ws, "webhook_config_json", None)),
        email=sanitize_ws_email_config(getattr(ws, "email_config_json", None)),
        governance=WorkspaceGovernancePolicyOut(
            **normalize_governance_policy(getattr(ws, "governance_policy_json", None))
        ),
        members=members,
        created_at=ws.created_at,
        updated_at=ws.updated_at,
    )


def _require_registered_account(user: User, action_label: str) -> None:
    if user.role == "guest":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "GUEST_UPGRADE_REQUIRED",
                "action": "upgrade_guest",
                "message": f"Upgrade your Guest Sandbox to a registered email account to {action_label}.",
            },
        )


@router.get("", response_model=WorkspaceListResponse)
async def list_workspaces(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceListResponse:
    forbid_pat(current_user)
    rows = (
        await db.execute(
            select(Workspace, WorkspaceMember.role)
            .join(WorkspaceMember, Workspace.id == WorkspaceMember.workspace_id)
            .where(WorkspaceMember.user_id == current_user.id)
            .order_by(desc(Workspace.created_at))
            .limit(100)
        )
    ).all()

    ws_ids = [ws.id for ws, _role in rows]
    counts_map: dict[UUID, int] = {}
    if ws_ids:
        cnt_rows = (
            await db.execute(
                select(WorkspaceMember.workspace_id, func.count(WorkspaceMember.id))
                .where(WorkspaceMember.workspace_id.in_(ws_ids))
                .group_by(WorkspaceMember.workspace_id)
            )
        ).all()
        counts_map = {wid: int(cnt) for wid, cnt in cnt_rows}

    items = [
        WorkspaceSummaryOut(
            id=ws.id,
            name=ws.name,
            description=ws.description,
            role=role,
            member_count=counts_map.get(ws.id, 1),
            byok_enabled=_sanitize_ws_byok(ws.byok_preferences_json).byok_enabled,
            created_by=ws.created_by,
            created_at=ws.created_at,
        )
        for ws, role in rows
    ]
    return WorkspaceListResponse(count=len(items), items=items)


@router.post("", response_model=WorkspaceDetailOut, status_code=status.HTTP_201_CREATED)
async def create_workspace(
    payload: WorkspaceCreateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceDetailOut:
    forbid_pat(current_user)
    _require_registered_account(current_user, "create a team workspace")

    clean_name = payload.name.strip()
    if not clean_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace name cannot be empty.",
        )

    # Lock User row to prevent concurrent workspace creation race
    await db.execute(select(User.id).where(User.id == current_user.id).with_for_update())
    quota = get_user_quota(current_user)
    max_ws = int(quota["max_workspaces"])
    owned_count = int(
        (
            await db.execute(
                select(func.count(WorkspaceMember.id)).where(
                    WorkspaceMember.user_id == current_user.id,
                    WorkspaceMember.role == "owner",
                )
            )
        ).scalar_one()
    )
    if owned_count >= max_ws:
        raise build_quota_exceeded_exception(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            quota_type="max_workspaces",
            used=owned_count,
            limit=max_ws,
            requested=1,
            message=(
                f"Workspace creation limit reached ({owned_count}/{max_ws}). "
                "Connect your own API key in Account Settings to create up to 20 workspaces."
            ),
        )

    ws = Workspace(
        name=clean_name,
        description=payload.description.strip() if payload.description else None,
        created_by=current_user.id,
        byok_preferences_json={},
    )
    db.add(ws)
    await db.flush()

    member = WorkspaceMember(
        workspace_id=ws.id,
        user_id=current_user.id,
        role="owner",
    )
    db.add(member)
    await db.commit()
    await db.refresh(ws)
    return await _build_workspace_detail(db, ws, "owner")


@router.get("/{workspace_id}", response_model=WorkspaceDetailOut)
async def get_workspace_detail(
    workspace_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceDetailOut:
    forbid_pat(current_user)
    ws, member = await _require_membership(db, workspace_id, current_user.id)
    return await _build_workspace_detail(db, ws, member.role)


@router.patch("/{workspace_id}", response_model=WorkspaceDetailOut)
async def update_workspace(
    workspace_id: UUID,
    payload: WorkspaceUpdateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceDetailOut:
    forbid_pat(current_user)
    ws, member = await _require_membership(db, workspace_id, current_user.id, owner_only=True)

    if payload.name is not None:
        clean_name = payload.name.strip()
        if not clean_name:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Workspace name cannot be empty.",
            )
        ws.name = clean_name
    if payload.description is not None:
        ws.description = payload.description.strip() or None

    if payload.byok is not None:
        prefs: dict[str, Any] = dict(ws.byok_preferences_json or {})
        b = payload.byok
        if b.byok_base_url is not None:
            clean_url = b.byok_base_url.strip()
            saved_url = str(prefs.get("byok_base_url") or "").strip().rstrip("/")
            has_fresh_key = bool(b.byok_api_key and b.byok_api_key.strip())
            if (
                prefs.get("byok_api_key_enc")
                and not b.clear_byok_key
                and not has_fresh_key
                and clean_url.rstrip("/") != saved_url
            ):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Re-enter your API key when changing the Base URL.",
                )
            if clean_url:
                try:
                    clean_url = await validate_public_api_base_url_async(clean_url)
                except SSRFBlockedError as exc:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=str(exc),
                    ) from exc
            prefs["byok_base_url"] = clean_url
        if b.byok_model is not None:
            prefs["byok_model"] = b.byok_model.strip()

        if b.clear_byok_key:
            prefs.pop("byok_api_key_enc", None)
            prefs.pop("byok_key_hint", None)
            prefs["byok_enabled"] = False
        elif b.byok_api_key is not None and b.byok_api_key.strip():
            raw_key = b.byok_api_key.strip()
            if not is_valid_byok_api_key(raw_key):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Please enter a real provider API key (placeholder prefixes like 'your_' are not allowed).",
                )
            prefs["byok_api_key_enc"] = encrypt_secret(raw_key)
            prefs["byok_key_hint"] = mask_api_key(raw_key)
            if b.byok_enabled is None:
                prefs["byok_enabled"] = True

        if b.byok_enabled is not None:
            if b.byok_enabled and not prefs.get("byok_api_key_enc"):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Please enter an API key before enabling Team Shared BYOK.",
                )
            prefs["byok_enabled"] = b.byok_enabled

        ws.byok_preferences_json = prefs
        record_audit_event(
            db,
            workspace_id=ws.id,
            actor=current_user,
            action="workspace.byok_updated",
            target_type="workspace",
            target_id=ws.id,
            summary=(
                "Cleared workspace BYOK API key"
                if b.clear_byok_key
                else f"Updated workspace BYOK ({'enabled' if prefs.get('byok_enabled') else 'disabled'})"
            ),
            metadata={
                "enabled": bool(prefs.get("byok_enabled", False)),
                "model": str(prefs.get("byok_model") or ""),
                "cleared": bool(b.clear_byok_key),
            },
        )

    await db.commit()
    await db.refresh(ws)
    return await _build_workspace_detail(db, ws, member.role)


@router.patch("/{workspace_id}/webhook", response_model=WorkspaceDetailOut)
async def update_workspace_webhook(
    workspace_id: UUID,
    payload: WorkspaceWebhookUpdateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceDetailOut:
    forbid_pat(current_user)
    ws, member = await _require_membership(db, workspace_id, current_user.id, owner_only=True)
    raw_existing = getattr(ws, "webhook_config_json", None)
    cfg: dict[str, Any] = dict(raw_existing) if isinstance(raw_existing, dict) else {}

    if payload.clear_webhook_url:
        cfg.pop("webhook_url_enc", None)
        cfg.pop("webhook_url_hint", None)
        cfg["enabled"] = False
    elif payload.webhook_url is not None and payload.webhook_url.strip():
        clean_url = payload.webhook_url.strip()
        try:
            validated_url = await validate_public_api_base_url_async(clean_url)
        except SSRFBlockedError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            ) from exc
        cfg["webhook_url_enc"] = encrypt_secret(validated_url)
        cfg["webhook_url_hint"] = mask_webhook_url(validated_url)
        cfg["provider"] = detect_webhook_provider(validated_url, preferred=payload.provider)
        if payload.enabled is None:
            cfg["enabled"] = True

    if payload.provider is not None:
        cfg["provider"] = payload.provider

    if payload.events is not None:
        cfg["events"] = list(dict.fromkeys(payload.events))
    elif "events" not in cfg:
        cfg["events"] = ["batch_completed", "s_tier_candidate_found"]

    if payload.enabled is not None:
        if payload.enabled and not cfg.get("webhook_url_enc"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Please configure a valid HTTPS webhook URL before enabling notifications.",
            )
        cfg["enabled"] = payload.enabled

    ws.webhook_config_json = cfg
    record_audit_event(
        db,
        workspace_id=ws.id,
        actor=current_user,
        action="workspace.webhook_updated",
        target_type="workspace",
        target_id=ws.id,
        summary=(
            "Cleared workspace webhook URL"
            if payload.clear_webhook_url
            else f"Updated webhook ({cfg.get('provider', 'feishu')}, {'enabled' if cfg.get('enabled') else 'disabled'})"
        ),
        metadata={
            "provider": str(cfg.get("provider") or "feishu"),
            "enabled": bool(cfg.get("enabled", False)),
            "events": list(cfg.get("events") or []),
            "cleared": bool(payload.clear_webhook_url),
        },
    )
    await db.commit()
    await db.refresh(ws)
    return await _build_workspace_detail(db, ws, member.role)


@router.post("/{workspace_id}/webhook/test", response_model=WorkspaceWebhookTestResponse)
async def test_workspace_webhook(
    workspace_id: UUID,
    payload: WorkspaceWebhookTestRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceWebhookTestResponse:
    await enforce_rate_limit(request, bucket="ws_webhook_test", max_requests=12, window_seconds=600)
    ws, _member = await _require_membership(db, workspace_id, current_user.id, owner_only=True, actor=current_user)
    raw_cfg = getattr(ws, "webhook_config_json", None)
    cfg = raw_cfg if isinstance(raw_cfg, dict) else {}

    webhook_url = (payload.webhook_url or "").strip()
    if not webhook_url:
        enc_url = str(cfg.get("webhook_url_enc") or "").strip()
        if enc_url:
            try:
                webhook_url = decrypt_secret(enc_url).strip()
            except SecretDecryptError:
                webhook_url = ""
    if not webhook_url:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please enter or save a webhook URL before sending a test ping.",
        )

    provider = payload.provider or str(cfg.get("provider") or "").strip() or None
    try:
        result = await send_webhook_request(
            webhook_url,
            provider=provider,
            title=f"Test Notification · {ws.name}",
            lines=[
                f"Triggered by: {current_user.name}",
                "Your HirePilot workspace webhook is connected and ready.",
            ],
        )
    except SSRFBlockedError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Webhook test failed: {str(exc).splitlines()[0][:180]}",
        ) from exc

    return WorkspaceWebhookTestResponse(
        ok=bool(result["ok"]),
        status_code=int(result["status_code"]),
        provider=str(result["provider"]),
        latency_ms=int(result["latency_ms"]),
        message=(
            "Test notification delivered successfully."
            if result["ok"]
            else f"Endpoint responded with HTTP {result['status_code']}."
        ),
    )


@router.patch("/{workspace_id}/email", response_model=WorkspaceDetailOut)
async def update_workspace_email(
    workspace_id: UUID,
    payload: WorkspaceEmailUpdateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceDetailOut:
    ws, member = await _require_membership(db, workspace_id, current_user.id, owner_only=True, actor=current_user)
    raw_existing = getattr(ws, "email_config_json", None)
    cfg: dict[str, Any] = dict(raw_existing) if isinstance(raw_existing, dict) else {}

    try:
        if payload.provider is not None:
            cfg["provider"] = payload.provider
        if payload.from_email is not None:
            cleaned_from = payload.from_email.strip()
            cfg["from_email"] = validate_email_address(cleaned_from, "from_email") if cleaned_from else ""
        if payload.from_name is not None:
            cfg["from_name"] = validate_no_crlf(payload.from_name, "from_name")
        if payload.smtp_host is not None:
            cfg["smtp_host"] = validate_no_crlf(payload.smtp_host, "smtp_host")
        if payload.smtp_port is not None:
            cfg["smtp_port"] = int(payload.smtp_port)
        if payload.smtp_username is not None:
            cfg["smtp_username"] = validate_no_crlf(payload.smtp_username, "smtp_username")
        if payload.smtp_use_tls is not None:
            cfg["smtp_use_tls"] = bool(payload.smtp_use_tls)
    except EmailDeliveryError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    if payload.clear_secret:
        cfg.pop("secret_enc", None)
        cfg.pop("secret_hint", None)
        cfg["enabled"] = False
    elif payload.secret is not None and payload.secret.strip():
        raw_secret = payload.secret.strip()
        if not is_valid_byok_api_key(raw_secret):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Please enter a real API key or SMTP password.",
            )
        cfg["secret_enc"] = encrypt_secret(raw_secret)
        cfg["secret_hint"] = mask_api_key(raw_secret)

    if payload.enabled is not None:
        if payload.enabled:
            if not cfg.get("secret_enc"):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Please configure an API key or SMTP password before enabling email delivery.",
                )
            if not cfg.get("from_email"):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Please enter a valid sender email address before enabling email delivery.",
                )
            if cfg.get("provider") == "smtp" and not cfg.get("smtp_host"):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Please enter an SMTP host before enabling SMTP delivery.",
                )
        cfg["enabled"] = bool(payload.enabled)

    ws.email_config_json = cfg
    record_audit_event(
        db,
        workspace_id=ws.id,
        actor=current_user,
        action="workspace.email_updated",
        target_type="workspace",
        target_id=ws.id,
        summary=(
            "Cleared workspace email credentials"
            if payload.clear_secret
            else f"Updated email delivery ({cfg.get('provider', 'resend')}, {'enabled' if cfg.get('enabled') else 'disabled'})"
        ),
        metadata={
            "provider": str(cfg.get("provider") or "resend"),
            "enabled": bool(cfg.get("enabled", False)),
            "cleared": bool(payload.clear_secret),
        },
    )
    await db.commit()
    await db.refresh(ws)
    return await _build_workspace_detail(db, ws, member.role)


@router.post("/{workspace_id}/email/test", response_model=WorkspaceEmailTestResponse)
async def test_workspace_email(
    workspace_id: UUID,
    payload: WorkspaceEmailTestRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceEmailTestResponse:
    await enforce_rate_limit(request, bucket="ws_email_test", max_requests=10, window_seconds=600)
    ws, _member = await _require_membership(db, workspace_id, current_user.id, owner_only=True, actor=current_user)
    target_email = (payload.to_email or "").strip() or (current_user.email or "").strip()
    if not target_email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please provide a recipient email address for the test email.",
        )

    try:
        res = await send_workspace_email(
            getattr(ws, "email_config_json", None),
            to_email=target_email,
            subject=f"[HirePilot] Email Delivery Test · {ws.name}",
            body_text=(
                f"Hello {current_user.name},\n\n"
                f"Your BYOK email configuration for workspace '{ws.name}' is active and working.\n"
            ),
        )
    except EmailDeliveryError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    return WorkspaceEmailTestResponse(
        ok=True,
        provider=str(res["provider"]),
        provider_message_id=res.get("provider_message_id"),
        message="Test email sent successfully.",
    )


@router.get("/{workspace_id}/audit-logs", response_model=AuditLogListResponse)
async def list_workspace_audit_logs(
    workspace_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    action: str | None = Query(default=None, max_length=64),
    limit: int = Query(default=20, ge=1, le=50),
    offset: int = Query(default=0, ge=0),
) -> AuditLogListResponse:
    await _require_membership(db, workspace_id, current_user.id, owner_only=True, actor=current_user)
    filters = [AuditLog.workspace_id == workspace_id]
    if action and action.strip():
        filters.append(AuditLog.action == action.strip())

    total = int(
        (await db.execute(select(func.count(AuditLog.id)).where(*filters))).scalar_one()
    )
    rows = list(
        (
            await db.execute(
                select(AuditLog)
                .where(*filters)
                .order_by(desc(AuditLog.created_at))
                .limit(limit)
                .offset(offset)
            )
        ).scalars().all()
    )
    return AuditLogListResponse(
        total=total,
        limit=limit,
        offset=offset,
        has_more=(offset + len(rows)) < total,
        items=[AuditLogItemOut.model_validate(r, from_attributes=True) for r in rows],
    )


@router.post("/{workspace_id}/byok/test", response_model=ByokTestResponse)
async def test_workspace_byok(
    workspace_id: UUID,
    payload: WorkspaceByokTestRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ByokTestResponse:
    await enforce_rate_limit(request, bucket="ws_byok_test", max_requests=12, window_seconds=600)
    ws, _member = await _require_membership(db, workspace_id, current_user.id, owner_only=True, actor=current_user)

    prefs = ws.byok_preferences_json if isinstance(ws.byok_preferences_json, dict) else {}
    saved_base = (
        str(prefs.get("byok_base_url") or "").strip() or "https://api.openai.com/v1"
    ).rstrip("/")
    requested_base = (payload.base_url or "").strip()
    api_key = (payload.api_key or "").strip()

    if api_key and not is_valid_byok_api_key(api_key):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please enter a real provider API key (placeholder prefixes like 'your_' are not allowed).",
        )
    if not api_key and requested_base and requested_base.rstrip("/") != saved_base:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Enter your API key again when testing a different Base URL.",
        )

    base_url = requested_base or saved_base
    model = (payload.model or str(prefs.get("byok_model") or "")).strip() or "gpt-4o-mini"

    if not api_key:
        enc_key = str(prefs.get("byok_api_key_enc") or "").strip()
        if enc_key:
            try:
                api_key = decrypt_secret(enc_key).strip()
            except SecretDecryptError:
                api_key = ""

    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please enter an API key to test the team connection.",
        )

    try:
        target = await validate_public_api_base_url_target_async(base_url)
    except SSRFBlockedError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    http_client = build_ssrf_safe_httpx_client(target, timeout=12.0)
    client = AsyncOpenAI(
        base_url=target.url,
        api_key=api_key,
        timeout=15.0,
        max_retries=0,
        http_client=http_client,
    )
    started = time.perf_counter()
    try:
        call_kwargs: dict[str, Any] = {
            "model": model,
            "messages": [{"role": "user", "content": "Reply with OK"}],
            "max_tokens": 8,
        }
        if not _is_reasoning_model(model):
            call_kwargs["temperature"] = 0
        await client.chat.completions.create(**call_kwargs)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Team API connection failed ({exc.__class__.__name__}). "
                "Verify Base URL, model ID, and API key."
            ),
        ) from exc
    finally:
        await client.close()
        await http_client.aclose()

    latency_ms = max(1, round((time.perf_counter() - started) * 1000))
    return ByokTestResponse(
        ok=True,
        latency_ms=latency_ms,
        model=model,
        detail="Team API connection verified.",
    )


@router.delete("/{workspace_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_workspace(
    workspace_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    forbid_pat(current_user)
    await db.execute(select(Workspace.id).where(Workspace.id == workspace_id).with_for_update())
    ws, _member = await _require_membership(db, workspace_id, current_user.id, owner_only=True)
    batch_ids = list(
        (
            await db.execute(
                select(ScreeningBatch.id).where(ScreeningBatch.workspace_id == workspace_id)
            )
        ).scalars().all()
    )
    await db.delete(ws)
    await db.commit()

    settings = get_settings()
    for bid in batch_ids:
        batch_dir = Path(settings.upload_dir) / str(bid)
        await asyncio.to_thread(shutil.rmtree, batch_dir, True)
    try:
        await purge_workspace_parse_cache(get_redis(), str(workspace_id))
    except (RedisError, OSError):
        logger.debug("Ignoring error purging Redis cache for dissolved workspace %s", workspace_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/{workspace_id}/members/{member_user_id}", response_model=WorkspaceDetailOut)
async def update_member_role(
    workspace_id: UUID,
    member_user_id: UUID,
    payload: MemberRoleUpdateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceDetailOut:
    # Lock workspace before membership check to prevent TOCTOU RBAC races & ownerless states
    await db.execute(select(Workspace.id).where(Workspace.id == workspace_id).with_for_update())
    ws, actor = await _require_membership(db, workspace_id, current_user.id, owner_only=True, actor=current_user)
    target = (
        await db.execute(
            select(WorkspaceMember).where(
                WorkspaceMember.workspace_id == workspace_id,
                WorkspaceMember.user_id == member_user_id,
            )
        )
    ).scalar_one_or_none()
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Member not found.")

    if target.role == "owner" and payload.role != "owner":
        owner_count = int(
            (
                await db.execute(
                    select(func.count(WorkspaceMember.id)).where(
                        WorkspaceMember.workspace_id == workspace_id,
                        WorkspaceMember.role == "owner",
                    )
                )
            ).scalar_one()
        )
        if owner_count <= 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="A workspace must keep at least one owner.",
            )

    old_role = target.role
    target.role = payload.role
    record_audit_event(
        db,
        workspace_id=workspace_id,
        actor=current_user,
        action="member.role_updated",
        target_type="member",
        target_id=member_user_id,
        summary=f"Changed member role from {old_role} to {payload.role}",
        metadata={"old_role": old_role, "new_role": payload.role},
    )
    await db.commit()
    role_for_actor = payload.role if target.user_id == current_user.id else actor.role
    return await _build_workspace_detail(db, ws, role_for_actor)


@router.delete("/{workspace_id}/members/{member_user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_member(
    workspace_id: UUID,
    member_user_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    is_self = member_user_id == current_user.id
    await db.execute(select(Workspace.id).where(Workspace.id == workspace_id).with_for_update())
    _ws, _actor = await _require_membership(
        db,
        workspace_id,
        current_user.id,
        owner_only=not is_self,
        actor=current_user,
    )
    target = (
        await db.execute(
            select(WorkspaceMember).where(
                WorkspaceMember.workspace_id == workspace_id,
                WorkspaceMember.user_id == member_user_id,
            )
        )
    ).scalar_one_or_none()
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Member not found.")

    if target.role == "owner":
        owner_count = int(
            (
                await db.execute(
                    select(func.count(WorkspaceMember.id)).where(
                        WorkspaceMember.workspace_id == workspace_id,
                        WorkspaceMember.role == "owner",
                    )
                )
            ).scalar_one()
        )
        if owner_count <= 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot remove the sole workspace owner. Dissolve the workspace instead.",
            )

    removed_role = target.role
    await db.delete(target)
    record_audit_event(
        db,
        workspace_id=workspace_id,
        actor=current_user,
        action="member.removed",
        target_type="member",
        target_id=member_user_id,
        summary=(
            f"Left workspace ({removed_role})"
            if is_self
            else f"Removed member ({removed_role}) from workspace"
        ),
        metadata={"role": removed_role, "self_leave": is_self},
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{workspace_id}/invites",
    response_model=WorkspaceInviteOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_workspace_invite(
    workspace_id: UUID,
    payload: WorkspaceInviteCreateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceInviteOut:
    await _require_membership(db, workspace_id, current_user.id, owner_only=True, actor=current_user)
    expires_at = (
        datetime.now(UTC) + timedelta(hours=payload.expires_in_hours)
        if payload.expires_in_hours is not None
        else None
    )
    invite = WorkspaceInvite(
        workspace_id=workspace_id,
        code=secrets.token_urlsafe(12),
        role=payload.role,
        max_uses=payload.max_uses,
        used_count=0,
        expires_at=expires_at,
        revoked=False,
        created_by=current_user.id,
    )
    db.add(invite)
    await db.commit()
    await db.refresh(invite)
    return WorkspaceInviteOut.model_validate(invite, from_attributes=True)


@router.get("/{workspace_id}/invites", response_model=WorkspaceInviteListResponse)
async def list_workspace_invites(
    workspace_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceInviteListResponse:
    await _require_membership(db, workspace_id, current_user.id, owner_only=True, actor=current_user)
    now = datetime.now(UTC)
    rows = (
        await db.execute(
            select(WorkspaceInvite)
            .where(
                WorkspaceInvite.workspace_id == workspace_id,
                WorkspaceInvite.revoked.is_(False),
                or_(WorkspaceInvite.expires_at.is_(None), WorkspaceInvite.expires_at > now),
                or_(
                    WorkspaceInvite.max_uses.is_(None),
                    WorkspaceInvite.used_count < WorkspaceInvite.max_uses,
                ),
            )
            .order_by(desc(WorkspaceInvite.created_at))
            .limit(30)
        )
    ).scalars().all()
    return WorkspaceInviteListResponse(
        count=len(rows),
        items=[WorkspaceInviteOut.model_validate(r, from_attributes=True) for r in rows],
    )


@router.delete(
    "/{workspace_id}/invites/{invite_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def revoke_workspace_invite(
    workspace_id: UUID,
    invite_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    await _require_membership(db, workspace_id, current_user.id, owner_only=True, actor=current_user)
    invite = await db.get(WorkspaceInvite, invite_id)
    if invite is None or invite.workspace_id != workspace_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invite not found.")
    await db.delete(invite)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _extract_invite_code(raw: str) -> str:
    cleaned = raw.strip()
    if "/join/" in cleaned:
        cleaned = cleaned.rsplit("/join/", 1)[-1].split("?")[0].strip("/")
    return cleaned


@router.post("/join", response_model=WorkspaceSummaryOut)
async def join_workspace(
    payload: WorkspaceJoinRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceSummaryOut:
    forbid_pat(current_user)
    await enforce_rate_limit(request, bucket="ws_invite_join", max_requests=20, window_seconds=600)
    _require_registered_account(current_user, "join a team workspace")
    code = _extract_invite_code(payload.code)

    invite = (
        await db.execute(
            select(WorkspaceInvite)
            .where(WorkspaceInvite.code == code, WorkspaceInvite.revoked.is_(False))
            .with_for_update()
        )
    ).scalar_one_or_none()
    if invite is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invite code not found.")

    if invite.expires_at is not None:
        exp = invite.expires_at if invite.expires_at.tzinfo else invite.expires_at.replace(tzinfo=UTC)
        if exp <= datetime.now(UTC):
            raise HTTPException(status_code=status.HTTP_410_GONE, detail="Invite code has expired.")

    ws = await db.get(Workspace, invite.workspace_id)
    if ws is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found.")

    existing = (
        await db.execute(
            select(WorkspaceMember).where(
                WorkspaceMember.workspace_id == ws.id,
                WorkspaceMember.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        cnt = int(
            (
                await db.execute(
                    select(func.count(WorkspaceMember.id)).where(
                        WorkspaceMember.workspace_id == ws.id
                    )
                )
            ).scalar_one()
        )
        return WorkspaceSummaryOut(
            id=ws.id,
            name=ws.name,
            description=ws.description,
            role=existing.role,
            member_count=cnt,
            byok_enabled=_sanitize_ws_byok(ws.byok_preferences_json).byok_enabled,
            created_by=ws.created_by,
            created_at=ws.created_at,
        )

    if invite.used_count >= invite.max_uses:
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail="Invite link has reached its maximum number of uses.",
        )

    invite.used_count += 1
    member = WorkspaceMember(
        workspace_id=ws.id,
        user_id=current_user.id,
        role=invite.role,
    )
    db.add(member)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        existing_after = (
            await db.execute(
                select(WorkspaceMember).where(
                    WorkspaceMember.workspace_id == ws.id,
                    WorkspaceMember.user_id == current_user.id,
                )
            )
        ).scalar_one_or_none()
        if existing_after is None:
            raise
        member = existing_after

    cnt = int(
        (
            await db.execute(
                select(func.count(WorkspaceMember.id)).where(WorkspaceMember.workspace_id == ws.id)
            )
        ).scalar_one()
    )
    return WorkspaceSummaryOut(
        id=ws.id,
        name=ws.name,
        description=ws.description,
        role=member.role,
        member_count=cnt,
        byok_enabled=_sanitize_ws_byok(ws.byok_preferences_json).byok_enabled,
        created_by=ws.created_by,
        created_at=ws.created_at,
    )


@router.get("/{workspace_id}/tokens", response_model=WorkspaceApiTokenListResponse)
async def list_workspace_tokens(
    workspace_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceApiTokenListResponse:
    forbid_pat(current_user)
    await _require_membership(db, workspace_id, current_user.id, owner_only=True)
    rows = list(
        (
            await db.execute(
                select(WorkspaceApiToken)
                .where(WorkspaceApiToken.workspace_id == workspace_id)
                .order_by(desc(WorkspaceApiToken.created_at))
                .limit(50)
            )
        )
        .scalars()
        .all()
    )
    items = [
        WorkspaceApiTokenOut(
            id=r.id,
            name=r.name,
            token_prefix=r.token_prefix,
            scopes=list(r.scopes_json or []),
            expires_at=r.expires_at,
            last_used_at=r.last_used_at,
            revoked_at=r.revoked_at,
            created_at=r.created_at,
        )
        for r in rows
    ]
    return WorkspaceApiTokenListResponse(count=len(items), items=items)


@router.post(
    "/{workspace_id}/tokens",
    response_model=WorkspaceApiTokenCreateResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_workspace_token(
    workspace_id: UUID,
    payload: WorkspaceApiTokenCreateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceApiTokenCreateResponse:
    forbid_pat(current_user)
    ws, _member = await _require_membership(db, workspace_id, current_user.id, owner_only=True)
    clean_name = payload.name.strip()
    if not clean_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Token name cannot be empty.",
        )

    plaintext = f"{PAT_PREFIX}{secrets.token_urlsafe(24)}"
    token_prefix = f"{plaintext[:12]}..."
    token_hash = hash_pat_token(plaintext)
    deduped_scopes = list(dict.fromkeys(payload.scopes))
    expires_at = (
        datetime.now(UTC) + timedelta(days=payload.expires_in_days)
        if payload.expires_in_days is not None
        else None
    )

    row = WorkspaceApiToken(
        workspace_id=ws.id,
        name=clean_name,
        token_prefix=token_prefix,
        token_hash=token_hash,
        scopes_json=deduped_scopes,
        expires_at=expires_at,
        created_by=current_user.id,
    )
    db.add(row)
    record_audit_event(
        db,
        workspace_id=ws.id,
        actor=current_user,
        action="workspace.pat_created",
        target_type="api_token",
        target_id=token_prefix,
        summary=f"Created API token '{clean_name}' ({token_prefix})",
        metadata={"scopes": deduped_scopes, "expires_in_days": payload.expires_in_days},
    )
    await db.commit()
    await db.refresh(row)
    return WorkspaceApiTokenCreateResponse(
        id=row.id,
        name=row.name,
        token_prefix=row.token_prefix,
        scopes=list(row.scopes_json or []),
        expires_at=row.expires_at,
        last_used_at=row.last_used_at,
        revoked_at=row.revoked_at,
        created_at=row.created_at,
        plaintext_token=plaintext,
    )


@router.delete("/{workspace_id}/tokens/{token_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_workspace_token(
    workspace_id: UUID,
    token_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    forbid_pat(current_user)
    ws, _member = await _require_membership(db, workspace_id, current_user.id, owner_only=True)
    row = (
        await db.execute(
            select(WorkspaceApiToken).where(
                WorkspaceApiToken.id == token_id,
                WorkspaceApiToken.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="API token not found.")
    if row.revoked_at is None:
        row.revoked_at = datetime.now(UTC)
        record_audit_event(
            db,
            workspace_id=ws.id,
            actor=current_user,
            action="workspace.pat_revoked",
            target_type="api_token",
            target_id=row.id,
            summary=f"Revoked API token '{row.name}' ({row.token_prefix})",
            metadata={"token_prefix": row.token_prefix},
        )
        await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/{workspace_id}/governance", response_model=WorkspaceDetailOut)
async def update_workspace_governance(
    workspace_id: UUID,
    payload: WorkspaceGovernanceUpdateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WorkspaceDetailOut:
    forbid_pat(current_user)
    ws, member = await _require_membership(db, workspace_id, current_user.id, owner_only=True)
    policy = normalize_governance_policy(getattr(ws, "governance_policy_json", None))
    if payload.clear_retention:
        policy["retention_days_rejected"] = None
    elif payload.retention_days_rejected is not None:
        policy["retention_days_rejected"] = int(payload.retention_days_rejected)
    if payload.allow_member_csv_export is not None:
        policy["allow_member_csv_export"] = bool(payload.allow_member_csv_export)
    if payload.mask_pii_for_members is not None:
        policy["mask_pii_for_members"] = bool(payload.mask_pii_for_members)

    ws.governance_policy_json = policy
    record_audit_event(
        db,
        workspace_id=ws.id,
        actor=current_user,
        action="workspace.governance_updated",
        target_type="workspace",
        target_id=ws.id,
        summary="Updated workspace retention & DLP governance policy",
        metadata=policy,
    )
    await db.commit()
    await db.refresh(ws)
    return await _build_workspace_detail(db, ws, member.role)


@public_router.get("/{code}", response_model=PublicInvitePreviewOut)
async def preview_public_invite(
    code: str,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PublicInvitePreviewOut:
    await enforce_rate_limit(request, bucket="ws_invite_preview", max_requests=60, window_seconds=600)
    clean_code = _extract_invite_code(code)
    invite = (
        await db.execute(
            select(WorkspaceInvite).where(
                WorkspaceInvite.code == clean_code,
                WorkspaceInvite.revoked.is_(False),
            )
        )
    ).scalar_one_or_none()
    if invite is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invite link not found.")

    if invite.expires_at is not None:
        exp = invite.expires_at if invite.expires_at.tzinfo else invite.expires_at.replace(tzinfo=UTC)
        if exp <= datetime.now(UTC):
            raise HTTPException(status_code=status.HTTP_410_GONE, detail="Invite link expired.")
    if invite.used_count >= invite.max_uses:
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail="Invite link has reached maximum uses.",
        )

    ws = await db.get(Workspace, invite.workspace_id)
    if ws is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found.")

    cnt = int(
        (
            await db.execute(
                select(func.count(WorkspaceMember.id)).where(WorkspaceMember.workspace_id == ws.id)
            )
        ).scalar_one()
    )
    return PublicInvitePreviewOut(
        code=invite.code,
        workspace_name=ws.name,
        description=ws.description,
        role=invite.role,
        member_count=cnt,
        valid=True,
    )

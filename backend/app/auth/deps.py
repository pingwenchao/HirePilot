import hashlib
import hmac
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import Depends, Header, HTTPException, Query, Request, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.security import SecretDecryptError, TokenError, decode_token, decrypt_secret
from app.config import get_settings
from app.db.models import ScreeningBatch, User, Workspace, WorkspaceApiToken, WorkspaceMember
from app.db.session import get_db

PAT_PREFIX = "hp_pat_"
VALID_PAT_SCOPES: frozenset[str] = frozenset(
    {"batches:read", "batches:write", "candidates:read"}
)


@dataclass(slots=True)
class PatContext:
    """Scoped context attached to a User object authenticated via workspace PAT."""

    token_id: UUID
    workspace_id: UUID
    scopes: frozenset[str]
    token_name: str


def get_pat_context(user_or_scope: Any) -> PatContext | None:
    if user_or_scope is None:
        return None
    if isinstance(user_or_scope, ActiveScope):
        return getattr(user_or_scope.user, "_pat_context", None)
    return getattr(user_or_scope, "_pat_context", None)


def forbid_pat(user_or_scope: Any) -> None:
    """Block workspace PATs from account, member, BYOK, or governance admin endpoints."""
    if get_pat_context(user_or_scope) is not None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Workspace API tokens cannot access administrative or account endpoints.",
        )


def require_pat_scope(user_or_scope: Any, scope_name: str) -> None:
    """Verify PAT carries the required scope; session JWT users pass unconditionally."""
    ctx = get_pat_context(user_or_scope)
    if ctx is None:
        return
    if scope_name not in ctx.scopes:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Workspace API token is missing required scope '{scope_name}'.",
        )


def hash_pat_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


@dataclass(slots=True)
class ActiveScope:
    """Resolved tenant execution context (personal workspace or shared team workspace)."""

    user: User
    workspace: Workspace | None = None
    role: str = "owner"

    @property
    def workspace_id(self) -> UUID | None:
        return self.workspace.id if self.workspace is not None else None

    @property
    def can_write(self) -> bool:
        return self.workspace is None or self.role in {"owner", "member"}


def _extract_bearer_token(request: Request) -> str | None:
    auth_header = request.headers.get("authorization", "")
    if not auth_header:
        return None
    parts = auth_header.split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    return parts[1].strip() or None


async def _authenticate_pat(token: str, db: AsyncSession) -> User:
    token_hash = hash_pat_token(token)
    pat = (
        await db.execute(
            select(WorkspaceApiToken).where(WorkspaceApiToken.token_hash == token_hash)
        )
    ).scalar_one_or_none()
    if pat is None or not hmac.compare_digest(str(pat.token_hash), token_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid workspace API token.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if pat.revoked_at is not None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Workspace API token has been revoked.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if pat.expires_at is not None:
        exp = pat.expires_at if pat.expires_at.tzinfo is not None else pat.expires_at.replace(tzinfo=UTC)
        if exp <= datetime.now(UTC):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Workspace API token has expired.",
                headers={"WWW-Authenticate": "Bearer"},
            )

    actor_user: User | None = None
    if pat.created_by is not None:
        actor_user = await db.get(User, pat.created_by)
    if actor_user is None:
        owner_member = (
            await db.execute(
                select(User)
                .join(WorkspaceMember, WorkspaceMember.user_id == User.id)
                .where(
                    WorkspaceMember.workspace_id == pat.workspace_id,
                    WorkspaceMember.role == "owner",
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        actor_user = owner_member
    if actor_user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Workspace API token owner no longer exists.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    pat.last_used_at = datetime.now(UTC)
    await db.commit()

    raw_scopes = pat.scopes_json if isinstance(pat.scopes_json, list) else []
    scopes = frozenset(str(s) for s in raw_scopes if str(s) in VALID_PAT_SCOPES)
    actor_user._pat_context = PatContext(  # type: ignore[attr-defined]
        token_id=pat.id,
        workspace_id=pat.workspace_id,
        scopes=scopes,
        token_name=str(pat.name or "API Token"),
    )
    return actor_user


async def get_current_user(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> User:
    token = _extract_bearer_token(request)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if token.startswith(PAT_PREFIX):
        return await _authenticate_pat(token, db)
    try:
        payload = decode_token(token)
        if payload.get("scope") != "access":
            raise TokenError("Invalid token scope")
        user_id = UUID(str(payload["sub"]))
    except (TokenError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session token.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc

    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User account not found.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if int(payload.get("tv", 1)) != int(getattr(user, "token_version", None) or 1):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session has been invalidated. Please sign in again.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


async def get_user_from_header_or_resource_token(
    *,
    resource_type: Literal["batch", "task"],
    resource_id: UUID,
    request: Request,
    token_query: str | None,
    db: AsyncSession,
) -> User:
    bearer = _extract_bearer_token(request)
    if bearer:
        return await get_current_user(request, db)

    if not token_query:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication or resource token required.",
        )

    try:
        payload = decode_token(token_query)
        if (
            payload.get("scope") != "resource"
            or payload.get("rtype") != resource_type
            or payload.get("rid") != str(resource_id)
        ):
            raise TokenError("Resource token scope mismatch")
        user_id = UUID(str(payload["sub"]))
    except (TokenError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired resource token.",
        ) from exc

    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User account not found.",
        )
    if "tv" in payload and int(payload.get("tv", 1)) != int(getattr(user, "token_version", None) or 1):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Resource session invalidated.",
        )
    return user


def get_batch_access_dependency():
    async def _dep(
        batch_id: UUID,
        request: Request,
        db: Annotated[AsyncSession, Depends(get_db)],
        token: Annotated[str | None, Query()] = None,
    ) -> User:
        return await get_user_from_header_or_resource_token(
            resource_type="batch",
            resource_id=batch_id,
            request=request,
            token_query=token,
            db=db,
        )

    return _dep


def get_task_access_dependency():
    async def _dep(
        task_id: UUID,
        request: Request,
        db: Annotated[AsyncSession, Depends(get_db)],
        token: Annotated[str | None, Query()] = None,
    ) -> User:
        return await get_user_from_header_or_resource_token(
            resource_type="task",
            resource_id=task_id,
            request=request,
            token_query=token,
            db=db,
        )

    return _dep


_PLACEHOLDER_KEY_PREFIXES = ("your_", "replace_", "changeme", "placeholder")


def is_valid_byok_api_key(api_key: str | None) -> bool:
    """Reject empty or documentation-placeholder API keys."""
    cleaned = (api_key or "").strip()
    if not cleaned:
        return False
    lower = cleaned.lower()
    return not any(lower.startswith(prefix) for prefix in _PLACEHOLDER_KEY_PREFIXES)


def _extract_byok_from_prefs(prefs: dict[str, Any] | None) -> dict[str, str] | None:
    if not isinstance(prefs, dict):
        return None
    if not prefs.get("byok_enabled"):
        return None
    enc_key = str(prefs.get("byok_api_key_enc") or "").strip()
    if not enc_key:
        return None
    try:
        api_key = decrypt_secret(enc_key)
    except SecretDecryptError:
        return None
    if not is_valid_byok_api_key(api_key):
        return None
    return {
        "base_url": str(prefs.get("byok_base_url") or "").strip(),
        "api_key": api_key.strip(),
        "model": str(prefs.get("byok_model") or "").strip(),
    }


def extract_user_byok_override(user: User | None) -> dict[str, str] | None:
    """Return decrypted personal BYOK {base_url, api_key, model} if enabled on user preferences."""
    if user is None:
        return None
    return _extract_byok_from_prefs(getattr(user, "preferences_json", None))


def extract_workspace_byok_override(workspace: Workspace | None) -> dict[str, str] | None:
    """Return decrypted team BYOK {base_url, api_key, model} if enabled on the workspace."""
    if workspace is None:
        return None
    return _extract_byok_from_prefs(getattr(workspace, "byok_preferences_json", None))


def resolve_effective_byok_override(
    user: User | None,
    workspace: Workspace | None = None,
) -> tuple[dict[str, str] | None, str]:
    """Resolve BYOK priority: Workspace Shared BYOK > Personal User BYOK > Platform Free."""
    ws_override = extract_workspace_byok_override(workspace)
    if ws_override is not None:
        return ws_override, "workspace"
    user_override = extract_user_byok_override(user)
    if user_override is not None:
        return user_override, "user"
    return None, "none"


def is_user_byok_active(user: User | None) -> bool:
    """Return True when the user has enabled personal BYOK with a valid decrypted API key."""
    return extract_user_byok_override(user) is not None


async def get_active_scope(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_workspace_id: Annotated[str | None, Header(alias="X-Workspace-ID")] = None,
) -> ActiveScope:
    pat_ctx = get_pat_context(current_user)
    if pat_ctx is not None:
        raw_ws_header = (x_workspace_id or "").strip()
        if raw_ws_header and raw_ws_header != str(pat_ctx.workspace_id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Workspace API token is scoped to a different workspace.",
            )
        ws = await db.get(Workspace, pat_ctx.workspace_id)
        if ws is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Workspace for API token no longer exists.",
            )
        role = "member" if "batches:write" in pat_ctx.scopes else "viewer"
        return ActiveScope(user=current_user, workspace=ws, role=role)

    raw_ws_id = (x_workspace_id or "").strip()
    if not raw_ws_id:
        return ActiveScope(user=current_user, workspace=None, role="owner")

    try:
        ws_id = UUID(raw_ws_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid X-Workspace-ID header.",
        ) from exc

    row = (
        await db.execute(
            select(Workspace, WorkspaceMember).where(
                Workspace.id == ws_id,
                WorkspaceMember.workspace_id == ws_id,
                WorkspaceMember.user_id == current_user.id,
            )
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have access to this workspace.",
        )
    ws, member = row
    return ActiveScope(user=current_user, workspace=ws, role=str(member.role or "member"))


def require_scope_write(scope: ActiveScope) -> None:
    if not scope.can_write:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Viewers have read-only access in this workspace.",
        )


async def resolve_batch_access(
    db: AsyncSession,
    batch: ScreeningBatch | None,
    user: User,
    *,
    require_write: bool = False,
) -> tuple[Workspace | None, str]:
    if batch is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found")

    ws_id = getattr(batch, "workspace_id", None)
    pat_ctx = get_pat_context(user)
    if pat_ctx is not None:
        if ws_id is None or ws_id != pat_ctx.workspace_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found")
        if require_write and "batches:write" not in pat_ctx.scopes:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Workspace API token is missing required scope 'batches:write'.",
            )
        ws = await db.get(Workspace, pat_ctx.workspace_id)
        if ws is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found")
        role = "member" if "batches:write" in pat_ctx.scopes else "viewer"
        return ws, role

    if ws_id is None:
        if batch.owner_id != user.id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found")
        return None, "owner"

    row = (
        await db.execute(
            select(Workspace, WorkspaceMember).where(
                Workspace.id == ws_id,
                WorkspaceMember.workspace_id == ws_id,
                WorkspaceMember.user_id == user.id,
            )
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found")

    ws, member = row
    role = str(member.role or "member")
    if require_write and role == "viewer":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Viewers have read-only access in this workspace.",
        )
    return ws, role


async def verify_batch_access(
    db: AsyncSession,
    batch: ScreeningBatch | None,
    user: User,
    *,
    require_write: bool = False,
) -> Workspace | None:
    ws, _role = await resolve_batch_access(db, batch, user, require_write=require_write)
    return ws


def get_user_quota(user: User, workspace: Workspace | None = None) -> dict[str, Any]:
    settings = get_settings()
    _override, byok_source = resolve_effective_byok_override(user, workspace)
    user_byok = is_user_byok_active(user)
    byok_unlocked = byok_source != "none"
    free_resumes_used = int(getattr(user, "free_resumes_used", 0) or 0)
    free_ai_calls_used = int(getattr(user, "free_ai_calls_used", 0) or 0)
    max_workspaces = (
        0
        if user.role == "guest"
        else (
            settings.user_byok_max_workspaces
            if user_byok
            else settings.user_free_max_workspaces
        )
    )

    if byok_unlocked:
        return {
            "plan": "byok",
            "byok_unlocked": True,
            "byok_source": byok_source,
            "max_batches": settings.byok_max_batches,
            "max_files_per_batch": settings.max_batch_files,
            "max_workspaces": max_workspaces,
            "free_resumes_used": free_resumes_used,
            "free_resumes_limit": None,
            "free_ai_calls_used": free_ai_calls_used,
            "free_ai_calls_limit": None,
        }
    if user.role == "guest":
        return {
            "plan": "guest_free",
            "byok_unlocked": False,
            "byok_source": "none",
            "max_batches": settings.guest_max_batches,
            "max_files_per_batch": settings.guest_max_files_per_batch,
            "max_workspaces": max_workspaces,
            "free_resumes_used": free_resumes_used,
            "free_resumes_limit": settings.guest_free_resumes,
            "free_ai_calls_used": free_ai_calls_used,
            "free_ai_calls_limit": settings.guest_free_ai_calls,
        }
    return {
        "plan": "free",
        "byok_unlocked": False,
        "byok_source": "none",
        "max_batches": settings.user_max_batches,
        "max_files_per_batch": settings.user_free_max_files_per_batch,
        "max_workspaces": max_workspaces,
        "free_resumes_used": free_resumes_used,
        "free_resumes_limit": settings.user_free_resumes,
        "free_ai_calls_used": free_ai_calls_used,
        "free_ai_calls_limit": settings.user_free_ai_calls,
    }


def build_quota_exceeded_exception(
    *,
    status_code: int,
    quota_type: str,
    used: int,
    limit: int,
    requested: int = 1,
    message: str,
) -> HTTPException:
    return HTTPException(
        status_code=status_code,
        detail={
            "code": "QUOTA_EXCEEDED",
            "quota_type": quota_type,
            "used": used,
            "limit": limit,
            "requested": requested,
            "action": "connect_byok",
            "message": message,
        },
    )


async def consume_free_resume_quota(
    db: AsyncSession,
    user: User,
    count: int,
    *,
    workspace: Workspace | None = None,
) -> bool:
    """Atomically reserve `count` free resume slots unless team or personal BYOK is active."""
    override, _src = resolve_effective_byok_override(user, workspace)
    if count <= 0 or override is not None:
        return False

    settings = get_settings()
    limit = settings.guest_free_resumes if user.role == "guest" else settings.user_free_resumes
    used = int(getattr(user, "free_resumes_used", 0) or 0)
    if used + count > limit:
        raise build_quota_exceeded_exception(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            quota_type="free_resumes",
            used=used,
            limit=limit,
            requested=count,
            message=(
                f"Free resume quota exceeded ({used}/{limit} used, need {count}). "
                "Connect your own API key in Account Settings to unlock unlimited screening."
            ),
        )

    res = await db.execute(
        update(User)
        .where(User.id == user.id, (User.free_resumes_used + count) <= limit)
        .values(free_resumes_used=User.free_resumes_used + count)
        .returning(User.free_resumes_used)
    )
    updated_val = res.scalar_one_or_none()
    if updated_val is None:
        raise build_quota_exceeded_exception(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            quota_type="free_resumes",
            used=used,
            limit=limit,
            requested=count,
            message=(
                f"Free resume quota exceeded ({used}/{limit} used, need {count}). "
                "Connect your own API key in Account Settings to unlock unlimited screening."
            ),
        )
    if isinstance(updated_val, int):
        user.free_resumes_used = updated_val
    return True


async def consume_free_ai_call_quota(
    db: AsyncSession,
    user: User,
    count: int = 1,
    *,
    workspace: Workspace | None = None,
) -> bool:
    """Atomically reserve `count` free AI copilot/compare calls unless BYOK is active."""
    override, _src = resolve_effective_byok_override(user, workspace)
    if count <= 0 or override is not None:
        return False

    settings = get_settings()
    limit = settings.guest_free_ai_calls if user.role == "guest" else settings.user_free_ai_calls
    used = int(getattr(user, "free_ai_calls_used", 0) or 0)
    if used + count > limit:
        raise build_quota_exceeded_exception(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            quota_type="free_ai_calls",
            used=used,
            limit=limit,
            requested=count,
            message=(
                f"Free AI Copilot/Compare quota exceeded ({used}/{limit} used). "
                "Connect your own API key in Account Settings for unlimited AI calls."
            ),
        )

    res = await db.execute(
        update(User)
        .where(User.id == user.id, (User.free_ai_calls_used + count) <= limit)
        .values(free_ai_calls_used=User.free_ai_calls_used + count)
        .returning(User.free_ai_calls_used)
    )
    updated_val = res.scalar_one_or_none()
    if updated_val is None:
        raise build_quota_exceeded_exception(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            quota_type="free_ai_calls",
            used=used,
            limit=limit,
            requested=count,
            message=(
                f"Free AI Copilot/Compare quota exceeded ({used}/{limit} used). "
                "Connect your own API key in Account Settings for unlimited AI calls."
            ),
        )
    if isinstance(updated_val, int):
        user.free_ai_calls_used = updated_val
    return True

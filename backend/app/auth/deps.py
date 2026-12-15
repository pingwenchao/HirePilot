from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import Depends, HTTPException, Query, Request, status
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.security import SecretDecryptError, TokenError, decode_token, decrypt_secret
from app.config import get_settings
from app.db.models import User
from app.db.session import get_db


def _extract_bearer_token(request: Request) -> str | None:
    auth_header = request.headers.get("authorization", "")
    if not auth_header:
        return None
    parts = auth_header.split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    return parts[1].strip() or None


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


def is_user_byok_active(user: User | None) -> bool:
    """Return True when the user has enabled BYOK with a valid decrypted API key."""
    return extract_user_byok_override(user) is not None


def get_user_quota(user: User) -> dict[str, Any]:
    settings = get_settings()
    byok_unlocked = is_user_byok_active(user)
    free_resumes_used = int(getattr(user, "free_resumes_used", 0) or 0)
    free_ai_calls_used = int(getattr(user, "free_ai_calls_used", 0) or 0)

    if byok_unlocked:
        return {
            "plan": "byok",
            "byok_unlocked": True,
            "max_batches": settings.byok_max_batches,
            "max_files_per_batch": settings.max_batch_files,
            "free_resumes_used": free_resumes_used,
            "free_resumes_limit": None,
            "free_ai_calls_used": free_ai_calls_used,
            "free_ai_calls_limit": None,
        }
    if user.role == "guest":
        return {
            "plan": "guest_free",
            "byok_unlocked": False,
            "max_batches": settings.guest_max_batches,
            "max_files_per_batch": settings.guest_max_files_per_batch,
            "free_resumes_used": free_resumes_used,
            "free_resumes_limit": settings.guest_free_resumes,
            "free_ai_calls_used": free_ai_calls_used,
            "free_ai_calls_limit": settings.guest_free_ai_calls,
        }
    return {
        "plan": "free",
        "byok_unlocked": False,
        "max_batches": settings.user_max_batches,
        "max_files_per_batch": settings.user_free_max_files_per_batch,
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


async def consume_free_resume_quota(db: AsyncSession, user: User, count: int) -> bool:
    """Atomically reserve `count` free resume slots unless the user has active BYOK."""
    if count <= 0 or is_user_byok_active(user):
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


async def consume_free_ai_call_quota(db: AsyncSession, user: User, count: int = 1) -> bool:
    """Atomically reserve `count` free AI copilot/compare calls unless BYOK is active."""
    if count <= 0 or is_user_byok_active(user):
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


def extract_user_byok_override(user: User | None) -> dict[str, str] | None:
    """Return decrypted BYOK {base_url, api_key, model} if enabled on user preferences."""
    if user is None or not isinstance(user.preferences_json, dict):
        return None
    prefs: dict[str, Any] = user.preferences_json
    if not prefs.get("byok_enabled"):
        return None
    enc_key = str(prefs.get("byok_api_key_enc") or "").strip()
    if not enc_key:
        return None
    try:
        api_key = decrypt_secret(enc_key)
    except SecretDecryptError:
        return None
    if not api_key.strip():
        return None
    return {
        "base_url": str(prefs.get("byok_base_url") or "").strip(),
        "api_key": api_key.strip(),
        "model": str(prefs.get("byok_model") or "").strip(),
    }

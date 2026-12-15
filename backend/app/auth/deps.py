from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import Depends, HTTPException, Query, Request, status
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


def get_user_quota(user: User) -> dict[str, int]:
    settings = get_settings()
    if user.role == "guest":
        return {
            "max_batches": settings.guest_max_batches,
            "max_files_per_batch": settings.guest_max_files_per_batch,
        }
    return {
        "max_batches": settings.user_max_batches,
        "max_files_per_batch": settings.max_batch_files,
    }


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

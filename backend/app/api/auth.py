import math
import re
import time
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status
from openai import AsyncOpenAI
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import (
    forbid_pat,
    get_current_user,
    get_user_quota,
    is_valid_byok_api_key,
    verify_batch_access,
)
from app.auth.rate_limit import enforce_rate_limit
from app.auth.security import (
    SecretDecryptError,
    create_access_token,
    create_resource_token,
    decrypt_secret,
    encrypt_secret,
    hash_password,
    mask_api_key,
    verify_password,
    verify_password_constant_time,
)
from app.config import get_settings
from app.db.models import ResumeTask, ScreeningBatch, User
from app.db.session import get_db
from app.mcp_tools.ssrf import (
    SSRFBlockedError,
    build_ssrf_safe_httpx_client,
    validate_public_api_base_url_async,
    validate_public_api_base_url_target_async,
)
from app.router.model_router import _is_reasoning_model
from app.schemas import (
    AuthTokenResponse,
    ByokTestResponse,
    ResourceTokenResponse,
    UserPreferencesOut,
    UserProfileOut,
    UserQuotaOut,
)

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
WEIGHT_KEYS = ("experience", "project_depth", "impact", "originality")


class RegisterRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)
    password: str = Field(..., min_length=6, max_length=128)
    name: str = Field(..., min_length=1, max_length=100)


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)
    password: str = Field(..., min_length=1, max_length=128)


class GuestRequest(BaseModel):
    locale: Literal["en", "zh"] = "en"


class UpgradeGuestRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)
    password: str = Field(..., min_length=6, max_length=128)
    name: str | None = Field(default=None, min_length=1, max_length=100)


class PreferencesPatch(BaseModel):
    default_weights: dict[str, int] | None = None
    clear_default_weights: bool = False
    byok_enabled: bool | None = None
    byok_base_url: str | None = Field(default=None, max_length=500)
    byok_model: str | None = Field(default=None, max_length=160)
    byok_api_key: str | None = Field(default=None, max_length=400)
    clear_byok_key: bool = False


class UpdateMeRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    current_password: str | None = Field(default=None, max_length=128)
    new_password: str | None = Field(default=None, min_length=6, max_length=128)
    preferences: PreferencesPatch | None = None


class ResourceTokenRequest(BaseModel):
    resource_type: Literal["batch", "task"]
    resource_id: UUID


class ByokTestRequest(BaseModel):
    base_url: str | None = Field(default=None, max_length=500)
    model: str | None = Field(default=None, max_length=160)
    api_key: str | None = Field(default=None, max_length=400)


def _normalize_email(raw: str) -> str:
    clean = raw.strip().lower()
    if not EMAIL_RE.fullmatch(clean):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please enter a valid email address.",
        )
    return clean


def _normalize_default_weights(raw: dict[str, int]) -> dict[str, int]:
    vals: dict[str, float] = {}
    for key in WEIGHT_KEYS:
        try:
            num = float(raw.get(key, 0))
        except (TypeError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Weight '{key}' must be a positive number.",
            ) from exc
        if not math.isfinite(num) or num <= 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Weight '{key}' must be greater than 0.",
            )
        vals[key] = num

    total = sum(vals.values())
    scaled = {k: round((v / total) * 100) for k, v in vals.items()}
    diff = 100 - sum(scaled.values())
    if diff != 0:
        max_key = max(scaled, key=lambda k: scaled[k])
        scaled[max_key] += diff
    return scaled


def _sanitize_preferences(raw: dict[str, Any] | None) -> UserPreferencesOut:
    prefs = raw if isinstance(raw, dict) else {}
    raw_weights = prefs.get("default_weights")
    default_weights = raw_weights if isinstance(raw_weights, dict) else None
    has_key = bool(prefs.get("byok_api_key_enc"))
    return UserPreferencesOut(
        default_weights=default_weights,
        byok_enabled=bool(prefs.get("byok_enabled", False)),
        byok_base_url=str(prefs.get("byok_base_url") or ""),
        byok_model=str(prefs.get("byok_model") or ""),
        byok_has_key=has_key,
        byok_key_hint=str(prefs.get("byok_key_hint") or "") if has_key else "",
    )


async def _build_user_profile(
    db: AsyncSession,
    user: User,
    *,
    access_token: str | None = None,
) -> UserProfileOut:
    batches_used = int(
        (
            await db.execute(
                select(func.count(ScreeningBatch.id)).where(
                    ScreeningBatch.workspace_id.is_(None),
                    ScreeningBatch.owner_id == user.id,
                )
            )
        ).scalar_one()
    )
    quota_cfg = get_user_quota(user)
    return UserProfileOut(
        id=user.id,
        email=user.email,
        name=user.name,
        role=user.role,
        preferences=_sanitize_preferences(user.preferences_json),
        quota=UserQuotaOut(
            role=user.role,
            plan=str(quota_cfg["plan"]),
            byok_unlocked=bool(quota_cfg["byok_unlocked"]),
            byok_source=str(quota_cfg.get("byok_source", "none")),
            batches_used=batches_used,
            max_batches=int(quota_cfg["max_batches"]),
            max_files_per_batch=int(quota_cfg["max_files_per_batch"]),
            max_workspaces=int(quota_cfg.get("max_workspaces", 3)),
            free_resumes_used=int(quota_cfg["free_resumes_used"]),
            free_resumes_limit=quota_cfg["free_resumes_limit"],
            free_ai_calls_used=int(quota_cfg["free_ai_calls_used"]),
            free_ai_calls_limit=quota_cfg["free_ai_calls_limit"],
        ),
        access_token=access_token,
        created_at=user.created_at,
    )


@router.post("/register", response_model=AuthTokenResponse, status_code=status.HTTP_201_CREATED)
async def register(
    payload: RegisterRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AuthTokenResponse:
    await enforce_rate_limit(request, bucket="auth_register", max_requests=15, window_seconds=600)
    clean_email = _normalize_email(payload.email)
    clean_name = payload.name.strip()
    if not clean_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Display name cannot be empty.",
        )

    existing = (
        await db.execute(select(User).where(User.email == clean_email))
    ).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists.",
        )

    user = User(
        email=clean_email,
        name=clean_name,
        password_hash=hash_password(payload.password),
        role="user",
        token_version=1,
    )
    db.add(user)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists.",
        ) from exc
    await db.refresh(user)

    token = create_access_token(
        user.id,
        user.role,
        token_version=int(getattr(user, "token_version", None) or 1),
    )
    return AuthTokenResponse(access_token=token, user=await _build_user_profile(db, user))


@router.post("/login", response_model=AuthTokenResponse)
async def login(
    payload: LoginRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AuthTokenResponse:
    await enforce_rate_limit(request, bucket="auth_login", max_requests=25, window_seconds=600)
    clean_email = _normalize_email(payload.email)

    user = (
        await db.execute(select(User).where(User.email == clean_email))
    ).scalar_one_or_none()
    password_ok = verify_password_constant_time(
        payload.password,
        user.password_hash if user is not None else None,
    )
    if user is None or not password_ok:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password.",
        )

    token = create_access_token(
        user.id,
        user.role,
        token_version=int(getattr(user, "token_version", None) or 1),
    )
    return AuthTokenResponse(access_token=token, user=await _build_user_profile(db, user))


@router.post("/guest", response_model=AuthTokenResponse, status_code=status.HTTP_201_CREATED)
async def create_guest_session(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    payload: GuestRequest | None = None,
) -> AuthTokenResponse:
    await enforce_rate_limit(request, bucket="auth_guest", max_requests=20, window_seconds=600)
    locale = payload.locale if payload else "en"
    name = "游客沙盒空间" if locale == "zh" else "Guest Sandbox"
    user = User(
        email=None,
        name=name,
        password_hash=None,
        role="guest",
        token_version=1,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)

    token = create_access_token(
        user.id,
        user.role,
        token_version=int(getattr(user, "token_version", None) or 1),
    )
    return AuthTokenResponse(access_token=token, user=await _build_user_profile(db, user))


@router.post("/upgrade", response_model=AuthTokenResponse)
async def upgrade_guest_account(
    payload: UpgradeGuestRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AuthTokenResponse:
    forbid_pat(current_user)
    await enforce_rate_limit(request, bucket="auth_upgrade", max_requests=15, window_seconds=600)
    if current_user.role != "guest":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only guest sandbox accounts can be upgraded.",
        )

    clean_email = _normalize_email(payload.email)
    existing = (
        await db.execute(select(User).where(User.email == clean_email, User.id != current_user.id))
    ).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists.",
        )

    current_user.email = clean_email
    current_user.password_hash = hash_password(payload.password)
    current_user.role = "user"
    current_user.token_version = int(getattr(current_user, "token_version", None) or 1) + 1
    if payload.name and payload.name.strip():
        current_user.name = payload.name.strip()

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists.",
        ) from exc
    await db.refresh(current_user)

    token = create_access_token(
        current_user.id,
        current_user.role,
        token_version=int(getattr(current_user, "token_version", None) or 1),
    )
    return AuthTokenResponse(
        access_token=token,
        user=await _build_user_profile(db, current_user),
    )


@router.get("/me", response_model=UserProfileOut)
async def get_me(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> UserProfileOut:
    forbid_pat(current_user)
    return await _build_user_profile(db, current_user)


@router.patch("/me", response_model=UserProfileOut)
async def update_me(
    payload: UpdateMeRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> UserProfileOut:
    forbid_pat(current_user)
    await enforce_rate_limit(request, bucket="auth_me_patch", max_requests=30, window_seconds=600)
    if payload.name is not None:
        clean_name = payload.name.strip()
        if not clean_name:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Display name cannot be empty.",
            )
        current_user.name = clean_name

    rotated_token: str | None = None
    if payload.new_password is not None:
        if current_user.role == "guest":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Upgrade your guest account with an email before setting a password.",
            )
        if not payload.current_password or not verify_password(
            payload.current_password, current_user.password_hash
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Current password is incorrect.",
            )
        current_user.password_hash = hash_password(payload.new_password)
        new_tv = int(getattr(current_user, "token_version", None) or 1) + 1
        current_user.token_version = new_tv
        rotated_token = create_access_token(
            current_user.id,
            current_user.role,
            token_version=new_tv,
        )

    if payload.preferences is not None:
        prefs: dict[str, Any] = dict(current_user.preferences_json or {})
        p = payload.preferences
        wants_byok_write = any(
            v is not None and v != "" and v is not False
            for v in (p.byok_base_url, p.byok_model, p.byok_api_key, p.byok_enabled)
        )
        if current_user.role == "guest" and wants_byok_write:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail={
                    "code": "GUEST_UPGRADE_REQUIRED",
                    "action": "upgrade_guest",
                    "message": "Upgrade your Guest Sandbox to a registered account before connecting BYOK.",
                },
            )
        if p.clear_default_weights:
            prefs.pop("default_weights", None)
        elif p.default_weights is not None:
            prefs["default_weights"] = _normalize_default_weights(p.default_weights)

        if p.byok_base_url is not None:
            clean_url = p.byok_base_url.strip()
            saved_url = str(prefs.get("byok_base_url") or "").strip().rstrip("/")
            has_fresh_key = bool(p.byok_api_key and p.byok_api_key.strip())
            if (
                prefs.get("byok_api_key_enc")
                and not p.clear_byok_key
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
        if p.byok_model is not None:
            prefs["byok_model"] = p.byok_model.strip()

        if p.clear_byok_key:
            prefs.pop("byok_api_key_enc", None)
            prefs.pop("byok_key_hint", None)
            prefs["byok_enabled"] = False
        elif p.byok_api_key is not None and p.byok_api_key.strip():
            raw_key = p.byok_api_key.strip()
            if not is_valid_byok_api_key(raw_key):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Please enter a real provider API key (placeholder prefixes like 'your_' are not allowed).",
                )
            prefs["byok_api_key_enc"] = encrypt_secret(raw_key)
            prefs["byok_key_hint"] = mask_api_key(raw_key)
            if p.byok_enabled is None:
                prefs["byok_enabled"] = True

        if p.byok_enabled is not None:
            if p.byok_enabled and not prefs.get("byok_api_key_enc"):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Please enter an API key before enabling Bring Your Own API Key.",
                )
            prefs["byok_enabled"] = p.byok_enabled

        current_user.preferences_json = prefs

    await db.commit()
    await db.refresh(current_user)
    return await _build_user_profile(db, current_user, access_token=rotated_token)


@router.post("/logout-all")
async def logout_all_sessions(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, str]:
    forbid_pat(current_user)
    current_user.token_version = int(getattr(current_user, "token_version", None) or 1) + 1
    await db.commit()
    return {"status": "ok"}


@router.post("/resource-token", response_model=ResourceTokenResponse)
async def issue_resource_token(
    payload: ResourceTokenRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ResourceTokenResponse:
    if payload.resource_type == "batch":
        batch = await db.get(ScreeningBatch, payload.resource_id)
        await verify_batch_access(db, batch, current_user)
    else:
        row = (
            await db.execute(
                select(ResumeTask, ScreeningBatch)
                .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
                .where(ResumeTask.id == payload.resource_id)
            )
        ).one_or_none()
        if row is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
        await verify_batch_access(db, row[1], current_user)

    settings = get_settings()
    token = create_resource_token(
        current_user.id,
        payload.resource_type,
        payload.resource_id,
        token_version=current_user.token_version,
    )
    return ResourceTokenResponse(
        token=token,
        expires_in_seconds=settings.resource_token_ttl_seconds,
    )


@router.post("/byok/test", response_model=ByokTestResponse)
async def test_byok_connection(
    payload: ByokTestRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
) -> ByokTestResponse:
    forbid_pat(current_user)
    await enforce_rate_limit(request, bucket="auth_byok_test", max_requests=12, window_seconds=600)
    if current_user.role == "guest":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "GUEST_UPGRADE_REQUIRED",
                "message": "Upgrade your Guest Sandbox to a registered account before configuring BYOK.",
            },
        )

    prefs = current_user.preferences_json if isinstance(current_user.preferences_json, dict) else {}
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
            detail="Please enter an API key to test the connection.",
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
                f"API connection failed ({exc.__class__.__name__}). "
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
        detail="Connection verified.",
    )

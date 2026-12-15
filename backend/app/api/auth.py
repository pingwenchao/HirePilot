import re
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user, get_user_quota
from app.auth.rate_limit import enforce_rate_limit
from app.auth.security import (
    create_access_token,
    create_resource_token,
    encrypt_secret,
    hash_password,
    mask_api_key,
    verify_password,
)
from app.config import get_settings
from app.db.models import ResumeTask, ScreeningBatch, User
from app.db.session import get_db
from app.schemas import (
    AuthTokenResponse,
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
        if num <= 0:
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


async def _build_user_profile(db: AsyncSession, user: User) -> UserProfileOut:
    batches_used = int(
        (
            await db.execute(
                select(func.count(ScreeningBatch.id)).where(ScreeningBatch.owner_id == user.id)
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
            batches_used=batches_used,
            max_batches=quota_cfg["max_batches"],
            max_files_per_batch=quota_cfg["max_files_per_batch"],
        ),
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
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)

    token = create_access_token(user.id, user.role)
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
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password.",
        )

    token = create_access_token(user.id, user.role)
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
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)

    token = create_access_token(user.id, user.role)
    return AuthTokenResponse(access_token=token, user=await _build_user_profile(db, user))


@router.post("/upgrade", response_model=AuthTokenResponse)
async def upgrade_guest_account(
    payload: UpgradeGuestRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AuthTokenResponse:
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
    if payload.name and payload.name.strip():
        current_user.name = payload.name.strip()

    await db.commit()
    await db.refresh(current_user)

    token = create_access_token(current_user.id, current_user.role)
    return AuthTokenResponse(
        access_token=token,
        user=await _build_user_profile(db, current_user),
    )


@router.get("/me", response_model=UserProfileOut)
async def get_me(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> UserProfileOut:
    return await _build_user_profile(db, current_user)


@router.patch("/me", response_model=UserProfileOut)
async def update_me(
    payload: UpdateMeRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> UserProfileOut:
    if payload.name is not None:
        clean_name = payload.name.strip()
        if not clean_name:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Display name cannot be empty.",
            )
        current_user.name = clean_name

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

    if payload.preferences is not None:
        prefs: dict[str, Any] = dict(current_user.preferences_json or {})
        p = payload.preferences
        if p.clear_default_weights:
            prefs.pop("default_weights", None)
        elif p.default_weights is not None:
            prefs["default_weights"] = _normalize_default_weights(p.default_weights)

        if p.byok_enabled is not None:
            prefs["byok_enabled"] = p.byok_enabled
        if p.byok_base_url is not None:
            clean_url = p.byok_base_url.strip()
            if clean_url and not clean_url.startswith(("https://", "http://")):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="BYOK Base URL must start with https:// or http://.",
                )
            prefs["byok_base_url"] = clean_url
        if p.byok_model is not None:
            prefs["byok_model"] = p.byok_model.strip()

        if p.clear_byok_key:
            prefs.pop("byok_api_key_enc", None)
            prefs.pop("byok_key_hint", None)
            prefs["byok_enabled"] = False
        elif p.byok_api_key is not None and p.byok_api_key.strip():
            raw_key = p.byok_api_key.strip()
            prefs["byok_api_key_enc"] = encrypt_secret(raw_key)
            prefs["byok_key_hint"] = mask_api_key(raw_key)

        current_user.preferences_json = prefs

    await db.commit()
    await db.refresh(current_user)
    return await _build_user_profile(db, current_user)


@router.post("/resource-token", response_model=ResourceTokenResponse)
async def issue_resource_token(
    payload: ResourceTokenRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ResourceTokenResponse:
    if payload.resource_type == "batch":
        batch = await db.get(ScreeningBatch, payload.resource_id)
        if batch is None or batch.owner_id != current_user.id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found")
    else:
        stmt = (
            select(ResumeTask)
            .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
            .where(
                ResumeTask.id == payload.resource_id,
                ScreeningBatch.owner_id == current_user.id,
            )
        )
        task = (await db.execute(stmt)).scalar_one_or_none()
        if task is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")

    settings = get_settings()
    token = create_resource_token(
        current_user.id,
        payload.resource_type,
        payload.resource_id,
    )
    return ResourceTokenResponse(
        token=token,
        expires_in_seconds=settings.resource_token_ttl_seconds,
    )

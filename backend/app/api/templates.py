from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.db.models import JobTemplate, User
from app.db.session import get_db
from app.schemas import JobTemplateListResponse, JobTemplateOut

router = APIRouter(prefix="/api/v1/templates", tags=["templates"])

MAX_TEMPLATES_PER_USER = 30
WEIGHT_KEYS = ("experience", "project_depth", "impact", "originality")


class JobTemplateCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    job_title: str = Field(..., min_length=1, max_length=128)
    jd_text: str = Field(..., min_length=5, max_length=20000)
    weights_json: dict[str, Any] | None = None


class JobTemplateUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    job_title: str | None = Field(default=None, min_length=1, max_length=128)
    jd_text: str | None = Field(default=None, min_length=5, max_length=20000)
    weights_json: dict[str, Any] | None = None


def _normalize_weights(raw: dict[str, Any] | None) -> dict[str, int] | None:
    if raw is None:
        return None
    vals: dict[str, float] = {}
    for key in WEIGHT_KEYS:
        try:
            num = float(raw.get(key, 0))
        except (TypeError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Weight '{key}' must be numeric.",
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


@router.get("", response_model=JobTemplateListResponse)
async def list_templates(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JobTemplateListResponse:
    rows = (
        await db.execute(
            select(JobTemplate)
            .where(JobTemplate.owner_id == current_user.id)
            .order_by(desc(JobTemplate.updated_at))
        )
    ).scalars().all()
    return JobTemplateListResponse(
        count=len(rows),
        items=[JobTemplateOut.model_validate(r, from_attributes=True) for r in rows],
    )


@router.post("", response_model=JobTemplateOut, status_code=status.HTTP_201_CREATED)
async def create_template(
    payload: JobTemplateCreateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JobTemplateOut:
    existing_count = int(
        (
            await db.execute(
                select(func.count(JobTemplate.id)).where(JobTemplate.owner_id == current_user.id)
            )
        ).scalar_one()
    )
    if existing_count >= MAX_TEMPLATES_PER_USER:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Template limit ({MAX_TEMPLATES_PER_USER}) reached.",
        )

    item = JobTemplate(
        owner_id=current_user.id,
        name=payload.name.strip(),
        job_title=payload.job_title.strip(),
        jd_text=payload.jd_text.strip(),
        weights_json=_normalize_weights(payload.weights_json),
    )
    db.add(item)
    await db.commit()
    await db.refresh(item)
    return JobTemplateOut.model_validate(item, from_attributes=True)


@router.patch("/{template_id}", response_model=JobTemplateOut)
async def update_template(
    template_id: UUID,
    payload: JobTemplateUpdateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JobTemplateOut:
    item = (
        await db.execute(
            select(JobTemplate).where(
                JobTemplate.id == template_id,
                JobTemplate.owner_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Template not found")

    if payload.name is not None:
        item.name = payload.name.strip()
    if payload.job_title is not None:
        item.job_title = payload.job_title.strip()
    if payload.jd_text is not None:
        item.jd_text = payload.jd_text.strip()
    if payload.weights_json is not None:
        item.weights_json = _normalize_weights(payload.weights_json)

    await db.commit()
    await db.refresh(item)
    return JobTemplateOut.model_validate(item, from_attributes=True)


@router.delete("/{template_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_template(
    template_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    item = (
        await db.execute(
            select(JobTemplate).where(
                JobTemplate.id == template_id,
                JobTemplate.owner_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Template not found")

    await db.delete(item)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)

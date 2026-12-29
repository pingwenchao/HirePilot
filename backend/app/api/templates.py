import math
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.role_profiles import normalize_job_family
from app.auth.deps import ActiveScope, get_active_scope, require_scope_write
from app.db.models import JobTemplate, User, Workspace
from app.db.session import get_db
from app.schemas import JobTemplateListResponse, JobTemplateOut
from app.services.bidirectional_match import safe_embed_jd

router = APIRouter(prefix="/api/v1/templates", tags=["templates"])

MAX_TEMPLATES_PER_USER = 30
WEIGHT_KEYS = ("experience", "project_depth", "impact", "originality")


class JobTemplateCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    job_title: str = Field(..., min_length=1, max_length=128)
    job_family: str | None = Field(default=None, max_length=32)
    jd_text: str = Field(..., min_length=5, max_length=20000)
    weights_json: dict[str, Any] | None = None


class JobTemplateUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    job_title: str | None = Field(default=None, min_length=1, max_length=128)
    job_family: str | None = Field(default=None, max_length=32)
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


@router.get("", response_model=JobTemplateListResponse)
async def list_templates(
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JobTemplateListResponse:
    stmt = select(JobTemplate)
    if scope.workspace_id is not None:
        stmt = stmt.where(JobTemplate.workspace_id == scope.workspace_id)
    else:
        stmt = stmt.where(
            JobTemplate.workspace_id.is_(None),
            JobTemplate.owner_id == scope.user.id,
        )
    rows = (
        await db.execute(stmt.order_by(desc(JobTemplate.updated_at)).limit(100))
    ).scalars().all()
    return JobTemplateListResponse(
        count=len(rows),
        items=[JobTemplateOut.model_validate(r, from_attributes=True) for r in rows],
    )


@router.post("", response_model=JobTemplateOut, status_code=status.HTTP_201_CREATED)
async def create_template(
    payload: JobTemplateCreateRequest,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JobTemplateOut:
    require_scope_write(scope)
    clean_name = payload.name.strip()
    clean_title = payload.job_title.strip()
    clean_jd = payload.jd_text.strip()
    if not clean_name or not clean_title or len(clean_jd) < 5:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Template name, job title, and JD text (min 5 chars) cannot be blank.",
        )

    if scope.workspace_id is not None:
        await db.execute(select(Workspace.id).where(Workspace.id == scope.workspace_id).with_for_update())
    else:
        await db.execute(select(User.id).where(User.id == scope.user.id).with_for_update())

    count_stmt = select(func.count(JobTemplate.id))
    if scope.workspace_id is not None:
        count_stmt = count_stmt.where(JobTemplate.workspace_id == scope.workspace_id)
    else:
        count_stmt = count_stmt.where(
            JobTemplate.workspace_id.is_(None),
            JobTemplate.owner_id == scope.user.id,
        )
    existing_count = int((await db.execute(count_stmt)).scalar_one())
    if existing_count >= MAX_TEMPLATES_PER_USER:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Template limit ({MAX_TEMPLATES_PER_USER}) reached.",
        )

    resolved_family = normalize_job_family(
        payload.job_family, job_title=clean_title, jd_text=clean_jd
    )
    jd_vec = await safe_embed_jd(clean_title, clean_jd)
    item = JobTemplate(
        owner_id=scope.user.id,
        workspace_id=scope.workspace_id,
        name=clean_name,
        job_title=clean_title,
        job_family=resolved_family,
        jd_text=clean_jd,
        jd_embedding=jd_vec,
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
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JobTemplateOut:
    require_scope_write(scope)
    where_clause = [JobTemplate.id == template_id]
    if scope.workspace_id is not None:
        where_clause.append(JobTemplate.workspace_id == scope.workspace_id)
    else:
        where_clause.append(JobTemplate.workspace_id.is_(None))
        where_clause.append(JobTemplate.owner_id == scope.user.id)
    item = (await db.execute(select(JobTemplate).where(*where_clause))).scalar_one_or_none()
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Template not found")

    if payload.name is not None:
        clean_name = payload.name.strip()
        if not clean_name:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Template name cannot be empty.")
        item.name = clean_name
    jd_changed = False
    if payload.job_title is not None:
        clean_title = payload.job_title.strip()
        if not clean_title:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Job title cannot be empty.")
        item.job_title = clean_title
        jd_changed = True
    if payload.job_family is not None:
        item.job_family = normalize_job_family(
            payload.job_family, job_title=item.job_title, jd_text=item.jd_text
        )
    if payload.jd_text is not None:
        clean_jd = payload.jd_text.strip()
        if len(clean_jd) < 5:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="JD text must be at least 5 non-space chars.")
        item.jd_text = clean_jd
        jd_changed = True
    if jd_changed:
        item.jd_embedding = await safe_embed_jd(item.job_title, item.jd_text)
    if payload.weights_json is not None:
        item.weights_json = _normalize_weights(payload.weights_json)

    await db.commit()
    await db.refresh(item)
    return JobTemplateOut.model_validate(item, from_attributes=True)


@router.delete("/{template_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_template(
    template_id: UUID,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    require_scope_write(scope)
    where_clause = [JobTemplate.id == template_id]
    if scope.workspace_id is not None:
        where_clause.append(JobTemplate.workspace_id == scope.workspace_id)
    else:
        where_clause.append(JobTemplate.workspace_id.is_(None))
        where_clause.append(JobTemplate.owner_id == scope.user.id)
    item = (await db.execute(select(JobTemplate).where(*where_clause))).scalar_one_or_none()
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Template not found")

    await db.delete(item)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)

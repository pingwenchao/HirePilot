import logging
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import and_, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import ActiveScope, get_active_scope, get_current_user, require_scope_write
from app.auth.rate_limit import enforce_rate_limit
from app.db.models import BenchmarkChunk, User, WorkspaceMember
from app.db.session import get_db
from app.rag.embeddings import EmbeddingServiceError
from app.rag.retriever import import_benchmark_chunks
from app.schemas import BenchmarkItemOut, BenchmarkListResponse

logger = logging.getLogger("hirepilot.api.benchmarks")
router = APIRouter(prefix="/api/v1/benchmarks", tags=["benchmarks"])

MAX_BENCHMARKS_PERSONAL = 200
MAX_BENCHMARKS_WORKSPACE = 500


class BenchmarkItemIn(BaseModel):
    role_category: str = Field(..., min_length=1, max_length=64)
    section_type: str = Field(..., min_length=1, max_length=32)
    tier_label: str = Field(..., pattern="^[SABC]$")
    content: str = Field(..., min_length=10, max_length=20000)
    metadata: dict[str, Any] | None = None


class BenchmarkImportRequest(BaseModel):
    items: list[BenchmarkItemIn] = Field(..., min_length=1, max_length=200)


class BenchmarkImportResponse(BaseModel):
    imported_count: int
    ids: list[UUID]
    skipped_duplicates: int = 0


@router.post(
    "/import",
    response_model=BenchmarkImportResponse,
    status_code=status.HTTP_201_CREATED,
)
async def import_benchmarks(
    payload: BenchmarkImportRequest,
    request: Request,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BenchmarkImportResponse:
    require_scope_write(scope)
    if scope.user.role == "guest":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "GUEST_UPGRADE_REQUIRED",
                "message": "Upgrade your Guest Sandbox to a registered account before importing custom RAG benchmarks.",
            },
        )
    await enforce_rate_limit(request, bucket="embedding_write", max_requests=20, window_seconds=600)
    if not payload.items:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one benchmark item is required.",
        )
    cap = MAX_BENCHMARKS_WORKSPACE if scope.workspace_id is not None else MAX_BENCHMARKS_PERSONAL
    count_cond = (
        BenchmarkChunk.workspace_id == scope.workspace_id
        if scope.workspace_id is not None
        else and_(
            BenchmarkChunk.workspace_id.is_(None),
            BenchmarkChunk.owner_id == scope.user.id,
        )
    )
    existing_count = int(
        (await db.execute(select(func.count(BenchmarkChunk.id)).where(count_cond))).scalar_one()
    )
    if existing_count + len(payload.items) > cap:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Benchmark chunk limit exceeded ({existing_count}/{cap}). Remove unused chunks before importing more.",
        )
    try:
        ids = await import_benchmark_chunks(
            db,
            [item.model_dump() for item in payload.items],
            owner_id=scope.user.id,
            workspace_id=scope.workspace_id,
        )
    except EmbeddingServiceError as exc:
        logger.warning("Benchmark embedding import failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Embedding service is temporarily unavailable. Please retry shortly.",
        ) from exc
    skipped = max(0, len(payload.items) - len(ids))
    return BenchmarkImportResponse(
        imported_count=len(ids),
        ids=ids,
        skipped_duplicates=skipped,
    )


@router.get("", response_model=BenchmarkListResponse)
async def list_benchmarks(
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
    role_category: str | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> BenchmarkListResponse:
    public_cond = and_(BenchmarkChunk.owner_id.is_(None), BenchmarkChunk.workspace_id.is_(None))
    if scope.workspace_id is not None:
        owned_cond = BenchmarkChunk.workspace_id == scope.workspace_id
    else:
        owned_cond = and_(
            BenchmarkChunk.workspace_id.is_(None),
            BenchmarkChunk.owner_id == scope.user.id,
        )
    stmt = (
        select(BenchmarkChunk)
        .where(or_(public_cond, owned_cond))
        .order_by(desc(BenchmarkChunk.created_at))
        .offset(offset)
        .limit(limit + 1)
    )
    if role_category:
        stmt = stmt.where(BenchmarkChunk.role_category == role_category)
    result = await db.execute(stmt)
    all_rows = list(result.scalars().all())
    has_more = len(all_rows) > limit
    rows = all_rows[:limit]
    return BenchmarkListResponse(
        count=len(rows),
        has_more=has_more,
        items=[
            BenchmarkItemOut(
                id=str(r.id),
                role_category=r.role_category,
                section_type=r.section_type,
                tier_label=r.tier_label,
                content=r.content,
                is_system=getattr(r, "owner_id", None) is None and getattr(r, "workspace_id", None) is None,
                is_workspace=getattr(r, "workspace_id", None) is not None,
                metadata=r.chunk_metadata,
            )
            for r in rows
        ],
    )


@router.delete("/{chunk_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_benchmark(
    chunk_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    chunk = await db.get(BenchmarkChunk, chunk_id)
    if chunk is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Benchmark chunk not found.",
        )
    chunk_ws_id = getattr(chunk, "workspace_id", None)
    if chunk.owner_id is None and chunk_ws_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="System default benchmark chunks cannot be deleted.",
        )
    if chunk_ws_id is not None:
        member = (
            await db.execute(
                select(WorkspaceMember).where(
                    WorkspaceMember.workspace_id == chunk_ws_id,
                    WorkspaceMember.user_id == current_user.id,
                )
            )
        ).scalar_one_or_none()
        if member is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Benchmark chunk not found.",
            )
        if member.role == "viewer":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Viewers have read-only access in this workspace.",
            )
    elif chunk.owner_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Benchmark chunk not found.",
        )
    await db.delete(chunk)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)

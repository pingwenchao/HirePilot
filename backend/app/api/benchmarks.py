from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.db.models import BenchmarkChunk, User
from app.db.session import get_db
from app.rag.embeddings import EmbeddingServiceError
from app.rag.retriever import import_benchmark_chunks
from app.schemas import BenchmarkItemOut, BenchmarkListResponse

router = APIRouter(prefix="/api/v1/benchmarks", tags=["benchmarks"])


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
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BenchmarkImportResponse:
    if not payload.items:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one benchmark item is required.",
        )
    try:
        ids = await import_benchmark_chunks(
            db,
            [item.model_dump() for item in payload.items],
            owner_id=current_user.id,
        )
    except EmbeddingServiceError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    skipped = max(0, len(payload.items) - len(ids))
    return BenchmarkImportResponse(
        imported_count=len(ids),
        ids=ids,
        skipped_duplicates=skipped,
    )


@router.get("", response_model=BenchmarkListResponse)
async def list_benchmarks(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    role_category: str | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> BenchmarkListResponse:
    stmt = (
        select(BenchmarkChunk)
        .where(
            or_(
                BenchmarkChunk.owner_id.is_(None),
                BenchmarkChunk.owner_id == current_user.id,
            )
        )
        .order_by(desc(BenchmarkChunk.created_at))
        .limit(limit)
    )
    if role_category:
        stmt = stmt.where(BenchmarkChunk.role_category == role_category)
    result = await db.execute(stmt)
    rows = result.scalars().all()
    return BenchmarkListResponse(
        count=len(rows),
        items=[
            BenchmarkItemOut(
                id=str(r.id),
                role_category=r.role_category,
                section_type=r.section_type,
                tier_label=r.tier_label,
                content=r.content,
                is_system=getattr(r, "owner_id", None) is None,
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
    if chunk.owner_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="System default benchmark chunks cannot be deleted.",
        )
    if chunk.owner_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Benchmark chunk not found.",
        )
    await db.delete(chunk)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)

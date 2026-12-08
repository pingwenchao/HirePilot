from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import CalibrationMemory, ResumeTask
from app.rag.embeddings import EmbeddingClient
from app.rag.retriever import format_pgvector

MEMORY_SEARCH_SQL = text(
    """
    SELECT id, role_category, original_score, adjusted_score, reason,
           (1.0 - (embedding <=> CAST(:query_vec AS vector))) AS similarity
    FROM calibration_memory
    WHERE role_category = :role_category
      AND embedding IS NOT NULL
    ORDER BY embedding <=> CAST(:query_vec AS vector) ASC
    LIMIT :top_k;
    """
)


async def store_calibration_feedback(
    session: AsyncSession,
    *,
    task: ResumeTask,
    role_category: str,
    adjusted_score: Decimal,
    reason: str,
    embedding_client: EmbeddingClient | None = None,
) -> CalibrationMemory:
    embedder = embedding_client or EmbeddingClient()
    original = task.final_score if task.final_score is not None else Decimal("0.00")
    embed_input = f"{role_category} | {reason} | {(task.raw_text or '')[:400]}"
    vec = await embedder.embed_text(embed_input)

    memory = CalibrationMemory(
        role_category=role_category,
        resume_task_id=task.id,
        original_score=original,
        adjusted_score=adjusted_score,
        reason=reason.strip(),
        embedding=vec,
    )
    session.add(memory)
    task.final_score = adjusted_score
    await session.commit()
    await session.refresh(memory)
    return memory


async def retrieve_calibration_hints(
    session: AsyncSession,
    *,
    query_text: str,
    role_category: str,
    top_k: int = 3,
    embedding_client: EmbeddingClient | None = None,
) -> list[dict[str, Any]]:
    embedder = embedding_client or EmbeddingClient()
    query_vec = await embedder.embed_text(query_text)
    result = await session.execute(
        MEMORY_SEARCH_SQL,
        {
            "query_vec": format_pgvector(query_vec),
            "role_category": role_category,
            "top_k": top_k,
        },
    )
    hints: list[dict[str, Any]] = []
    for row in result.fetchall():
        hints.append(
            {
                "id": str(row.id),
                "role_category": row.role_category,
                "original_score": float(row.original_score),
                "adjusted_score": float(row.adjusted_score),
                "reason": row.reason,
                "similarity": round(float(row.similarity), 4),
                "prompt_hint": (
                    f"[Calibration Memory] Adjusted score {float(row.original_score):.1f} -> "
                    f"{float(row.adjusted_score):.1f}: {row.reason}"
                ),
            }
        )
    return hints


async def list_task_feedback(
    session: AsyncSession,
    task_id: UUID,
) -> list[CalibrationMemory]:
    from sqlalchemy import select

    res = await session.execute(
        select(CalibrationMemory)
        .where(CalibrationMemory.resume_task_id == task_id)
        .order_by(CalibrationMemory.created_at.desc())
    )
    return list(res.scalars().all())

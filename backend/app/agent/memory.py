import logging
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.graph import normalize_role_category
from app.db.models import CalibrationMemory, ResumeTask
from app.rag.embeddings import EmbeddingClient, EmbeddingServiceError
from app.rag.retriever import format_pgvector

logger = logging.getLogger("hirepilot.agent.memory")

MEMORY_SEARCH_SQL = text(
    """
    SELECT id, role_category, original_score, adjusted_score, reason,
           (1.0 - (embedding <=> CAST(:query_vec AS vector))) AS similarity
    FROM calibration_memory
    WHERE role_category = :role_category
      AND (
          (CAST(:workspace_id AS uuid) IS NOT NULL AND workspace_id = CAST(:workspace_id AS uuid))
          OR (
              CAST(:workspace_id AS uuid) IS NULL
              AND workspace_id IS NULL
              AND CAST(:owner_id AS uuid) IS NOT NULL
              AND owner_id = CAST(:owner_id AS uuid)
          )
      )
      AND embedding IS NOT NULL
      AND (1.0 - (embedding <=> CAST(:query_vec AS vector))) >= :min_similarity
    ORDER BY embedding <=> CAST(:query_vec AS vector) ASC
    LIMIT :top_k;
    """
)


def build_calibration_embed_text(role_category: str, task: ResumeTask, reason: str) -> str:
    """Build symmetric embedding text matching the retrieval query shape (skills/projects/experience)."""
    raw_sections = getattr(task, "parsed_sections", None)
    sections = raw_sections if isinstance(raw_sections, dict) else {}
    raw_skills = sections.get("skills")
    skills_text = (
        " ".join(str(s) for s in raw_skills[:12]) if isinstance(raw_skills, list) else str(raw_skills or "")
    )
    proj_text = str(sections.get("projects") or "").strip()
    exp_text = str(sections.get("experience") or "").strip()
    body = f"{role_category} {skills_text} {proj_text} {exp_text} {reason}".strip()
    if len(body) < len(role_category) + len(reason) + 12:
        body = f"{role_category} {reason} {(task.raw_text or '')[:800]}".strip()
    return body[:1200]


async def store_calibration_feedback(
    session: AsyncSession,
    *,
    task: ResumeTask,
    role_category: str,
    adjusted_score: Decimal,
    reason: str,
    owner_id: UUID | None = None,
    workspace_id: UUID | None = None,
    embedding_client: EmbeddingClient | None = None,
) -> CalibrationMemory:
    embedder = embedding_client or EmbeddingClient()
    canonical_role = normalize_role_category(role_category)
    embed_input = build_calibration_embed_text(canonical_role, task, reason)
    # Fail-fast before mutating DB rows if remote embedding service is unavailable in live mode
    vec = await embedder.embed_text(embed_input)

    if task.ai_original_score is None:
        task.ai_original_score = (
            task.final_score if task.final_score is not None else Decimal("0.00")
        )
    original = task.ai_original_score

    memory = CalibrationMemory(
        owner_id=owner_id,
        workspace_id=workspace_id,
        role_category=canonical_role,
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
    owner_id: UUID | None = None,
    workspace_id: UUID | None = None,
    top_k: int = 3,
    min_similarity: float = 0.30,
    embedding_client: EmbeddingClient | None = None,
    precomputed_vector: list[float] | None = None,
    skip_embedding: bool = False,
) -> list[dict[str, Any]]:
    query_vec: list[float] | None = precomputed_vector
    if query_vec is None:
        if skip_embedding:
            return []
        embedder = embedding_client or EmbeddingClient()
        try:
            query_vec = await embedder.embed_text(query_text)
        except EmbeddingServiceError as exc:
            logger.warning(
                "Embedding service unavailable (%s); skipping calibration memory hints.",
                exc,
            )
            return []

    canonical_role = normalize_role_category(role_category)
    result = await session.execute(
        MEMORY_SEARCH_SQL,
        {
            "query_vec": format_pgvector(query_vec),
            "role_category": canonical_role,
            "owner_id": str(owner_id) if owner_id is not None else None,
            "workspace_id": str(workspace_id) if workspace_id is not None else None,
            "min_similarity": min_similarity,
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

import hashlib
import logging
import re
from typing import Any
from uuid import UUID

from sqlalchemy import and_, select, text, tuple_
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import BenchmarkChunk
from app.rag.embeddings import EmbeddingClient, EmbeddingServiceError
from app.rag.reranker import RerankClient

logger = logging.getLogger("hirepilot.rag.retriever")

BM25_RAW_TOKEN_RE = re.compile(
    r"(?:C\+\+|C#|\.NET|[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*|[\u4e00-\u9fff]{2,})",
    re.IGNORECASE,
)
SAFE_TSQUERY_TOKEN_RE = re.compile(r"^(?:[a-z0-9]+(?:\.[a-z0-9]+)*|[\u4e00-\u9fff]{2,})$")

BM25_STOPWORDS: frozenset[str] = frozenset(
    {
        "the",
        "and",
        "for",
        "with",
        "from",
        "that",
        "this",
        "using",
        "have",
        "has",
        "had",
        "was",
        "were",
        "are",
        "been",
        "into",
        "over",
        "under",
        "also",
        "more",
        "than",
        "very",
        "such",
        "each",
        "both",
        "all",
        "any",
        "can",
        "will",
        "our",
        "their",
        "your",
        "its",
        "not",
        "but",
        "you",
        "per",
        "via",
        "etc",
        "built",
        "developed",
        "designed",
        "implemented",
        "worked",
        "created",
        "used",
        "across",
        "system",
        "systems",
        "service",
        "services",
        "project",
        "projects",
        "experience",
        "skills",
        "education",
        "resume",
        "engineer",
        "engineering",
        "intern",
        "internship",
    }
)


def build_bm25_or_tsquery(query_text: str, max_terms: int = 16) -> str:
    """Extract up to `max_terms` distinct sanitized OR lexemes for PostgreSQL `to_tsquery`.

    Avoids `plainto_tsquery` AND-ing 150+ resume words together (which yields 0 BM25 hits on real
    resumes) and guarantees every emitted token is safe for `to_tsquery('simple', ...)`.
    """
    if not query_text or max_terms <= 0:
        return ""

    seen: set[str] = set()
    tokens: list[str] = []

    for match in BM25_RAW_TOKEN_RE.finditer(query_text):
        raw = match.group(0).strip().lower()
        explicit_short = False
        if raw in {"c++", "c#"}:
            norm = "c"
            explicit_short = True
        elif raw == ".net":
            norm = "net"
        else:
            norm = raw.strip(".")

        if not norm or norm in seen or norm in BM25_STOPWORDS:
            continue
        if not explicit_short and norm.isascii() and len(norm) < 2:
            continue
        if not SAFE_TSQUERY_TOKEN_RE.match(norm):
            continue

        seen.add(norm)
        tokens.append(norm)
        if len(tokens) >= max_terms:
            break

    return " | ".join(tokens)


def build_cjk_trgm_query(query_text: str, max_chars: int = 24) -> str:
    """Extract concise distinct CJK terms for GIN-indexed pg_trgm Chinese lexical matching."""
    if not query_text:
        return ""
    cjk_runs = re.findall(r"[\u4e00-\u9fff]{2,}", query_text)
    if not cjk_runs:
        return ""
    seen: set[str] = set()
    uniq: list[str] = []
    for run in cjk_runs:
        # Keep concise phrases (<=6 chars) so word_similarity & <% match real Chinese chunks
        term = run[:6]
        if term not in seen:
            seen.add(term)
            uniq.append(term)
    return " ".join(uniq)[:max_chars].strip()


HYBRID_RRF_SQL = text(
    """
    WITH bm25_rank AS (
        SELECT id, content, tier_label, section_type,
               ROW_NUMBER() OVER (
                   ORDER BY GREATEST(
                       COALESCE(ts_rank_cd(tsv, to_tsquery('simple', NULLIF(CAST(:bm25_query AS text), ''))), 0.0::real),
                       CASE WHEN CAST(:trgm_query AS text) <> '' THEN word_similarity(CAST(:trgm_query AS text), content) ELSE 0.0::real END
                   ) DESC
               ) AS r_bm25
        FROM benchmark_chunks
        WHERE role_category = :role_category
          AND (
              (owner_id IS NULL AND workspace_id IS NULL)
              OR (CAST(:workspace_id AS uuid) IS NOT NULL AND workspace_id = CAST(:workspace_id AS uuid))
              OR (CAST(:workspace_id AS uuid) IS NULL AND workspace_id IS NULL AND CAST(:owner_id AS uuid) IS NOT NULL AND owner_id = CAST(:owner_id AS uuid))
          )
          AND (
              (CAST(:bm25_query AS text) <> '' AND tsv @@ to_tsquery('simple', NULLIF(CAST(:bm25_query AS text), '')))
              OR (
                  CAST(:trgm_query AS text) <> ''
                  AND (
                      CAST(:trgm_query AS text) <% content
                      OR word_similarity(CAST(:trgm_query AS text), content) >= 0.18
                  )
              )
          )
        ORDER BY r_bm25 ASC
        LIMIT 20
    ),
    vec_rank AS (
        SELECT id, content, tier_label, section_type,
               ROW_NUMBER() OVER (
                   ORDER BY embedding <=> CAST(:query_vec AS vector) ASC
               ) AS r_vec
        FROM benchmark_chunks
        WHERE role_category = :role_category
          AND (
              (owner_id IS NULL AND workspace_id IS NULL)
              OR (CAST(:workspace_id AS uuid) IS NOT NULL AND workspace_id = CAST(:workspace_id AS uuid))
              OR (CAST(:workspace_id AS uuid) IS NULL AND workspace_id IS NULL AND CAST(:owner_id AS uuid) IS NOT NULL AND owner_id = CAST(:owner_id AS uuid))
          )
          AND embedding IS NOT NULL
        ORDER BY embedding <=> CAST(:query_vec AS vector) ASC
        LIMIT 20
    )
    SELECT COALESCE(b.id, v.id) AS id,
           COALESCE(b.content, v.content) AS content,
           COALESCE(b.tier_label, v.tier_label) AS tier_label,
           COALESCE(b.section_type, v.section_type) AS section_type,
           b.r_bm25 AS bm25_rank,
           v.r_vec AS vec_rank,
           (
               COALESCE(1.0 / (60.0 + b.r_bm25), 0.0)
               + COALESCE(1.0 / (60.0 + v.r_vec), 0.0)
           ) AS rrf_score
    FROM bm25_rank b
    FULL OUTER JOIN vec_rank v ON b.id = v.id
    ORDER BY rrf_score DESC
    LIMIT :rrf_limit;
    """
)


BM25_ONLY_SQL = text(
    """
    WITH bm25_rank AS (
        SELECT id, content, tier_label, section_type,
               ROW_NUMBER() OVER (
                   ORDER BY GREATEST(
                       COALESCE(ts_rank_cd(tsv, to_tsquery('simple', NULLIF(CAST(:bm25_query AS text), ''))), 0.0::real),
                       CASE WHEN CAST(:trgm_query AS text) <> '' THEN word_similarity(CAST(:trgm_query AS text), content) ELSE 0.0::real END
                   ) DESC
               ) AS r_bm25
        FROM benchmark_chunks
        WHERE role_category = :role_category
          AND (
              (owner_id IS NULL AND workspace_id IS NULL)
              OR (CAST(:workspace_id AS uuid) IS NOT NULL AND workspace_id = CAST(:workspace_id AS uuid))
              OR (CAST(:workspace_id AS uuid) IS NULL AND workspace_id IS NULL AND CAST(:owner_id AS uuid) IS NOT NULL AND owner_id = CAST(:owner_id AS uuid))
          )
          AND (
              (CAST(:bm25_query AS text) <> '' AND tsv @@ to_tsquery('simple', NULLIF(CAST(:bm25_query AS text), '')))
              OR (
                  CAST(:trgm_query AS text) <> ''
                  AND (
                      CAST(:trgm_query AS text) <% content
                      OR word_similarity(CAST(:trgm_query AS text), content) >= 0.18
                  )
              )
          )
        ORDER BY r_bm25 ASC
        LIMIT :rrf_limit
    )
    SELECT id,
           content,
           tier_label,
           section_type,
           r_bm25 AS bm25_rank,
           NULL::bigint AS vec_rank,
           (1.0 / (60.0 + r_bm25)) AS rrf_score
    FROM bm25_rank
    ORDER BY r_bm25 ASC
    LIMIT :rrf_limit;
    """
)


def compute_content_sha256(content: str) -> str:
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def format_pgvector(vec: list[float]) -> str:
    return "[" + ",".join(f"{v:.6f}" for v in vec) + "]"


async def import_benchmark_chunks(
    session: AsyncSession,
    items: list[dict[str, Any]],
    embedding_client: EmbeddingClient | None = None,
    *,
    owner_id: UUID | None = None,
    workspace_id: UUID | None = None,
) -> list[UUID]:
    if not items:
        return []

    # 1. Deduplicate within payload before invoking remote embeddings
    deduped_items: list[tuple[dict[str, Any], str]] = []
    seen_keys: set[tuple[str, str, str]] = set()
    for item in items:
        sha = compute_content_sha256(item["content"])
        key = (item["role_category"], item["section_type"], sha)
        if key in seen_keys:
            continue
        seen_keys.add(key)
        deduped_items.append((item, sha))

    if not deduped_items:
        return []

    # 2. Pre-filter already-persisted rows scoped to workspace, personal owner, or public NULL
    lookup_keys = [
        (item["role_category"], item["section_type"], sha)
        for item, sha in deduped_items
    ]
    if workspace_id is not None:
        scope_cond = BenchmarkChunk.workspace_id == workspace_id
    elif owner_id is not None:
        scope_cond = and_(
            BenchmarkChunk.owner_id == owner_id,
            BenchmarkChunk.workspace_id.is_(None),
        )
    else:
        scope_cond = and_(
            BenchmarkChunk.owner_id.is_(None),
            BenchmarkChunk.workspace_id.is_(None),
        )
    existing_res = await session.execute(
        select(
            BenchmarkChunk.role_category,
            BenchmarkChunk.section_type,
            BenchmarkChunk.content_sha256,
        ).where(
            scope_cond,
            tuple_(
                BenchmarkChunk.role_category,
                BenchmarkChunk.section_type,
                BenchmarkChunk.content_sha256,
            ).in_(lookup_keys),
        )
    )
    existing_keys = {tuple(row) for row in existing_res.fetchall()}
    new_items = [
        (item, sha)
        for item, sha in deduped_items
        if (item["role_category"], item["section_type"], sha) not in existing_keys
    ]
    if not new_items:
        return []

    # 3. Compute embeddings only for genuinely new chunks (fail-fast on EmbeddingServiceError)
    embedder = embedding_client or EmbeddingClient()
    vectors = await embedder.embed_texts([item["content"] for item, _sha in new_items])

    rows_to_insert = [
        {
            "owner_id": owner_id,
            "workspace_id": workspace_id,
            "role_category": item["role_category"],
            "section_type": item["section_type"],
            "tier_label": item["tier_label"],
            "content": item["content"],
            "content_sha256": sha,
            "chunk_metadata": item.get("metadata"),
            "embedding": vec,
        }
        for (item, sha), vec in zip(new_items, vectors, strict=True)
    ]

    if workspace_id is not None:
        stmt = (
            pg_insert(BenchmarkChunk)
            .values(rows_to_insert)
            .on_conflict_do_nothing(
                index_elements=["workspace_id", "role_category", "section_type", "content_sha256"],
                index_where=BenchmarkChunk.workspace_id.is_not(None),
            )
            .returning(BenchmarkChunk.id)
        )
    elif owner_id is not None:
        stmt = (
            pg_insert(BenchmarkChunk)
            .values(rows_to_insert)
            .on_conflict_do_nothing(
                index_elements=["owner_id", "role_category", "section_type", "content_sha256"],
                index_where=and_(
                    BenchmarkChunk.owner_id.is_not(None),
                    BenchmarkChunk.workspace_id.is_(None),
                ),
            )
            .returning(BenchmarkChunk.id)
        )
    else:
        stmt = (
            pg_insert(BenchmarkChunk)
            .values(rows_to_insert)
            .on_conflict_do_nothing(
                index_elements=["role_category", "section_type", "content_sha256"],
                index_where=and_(
                    BenchmarkChunk.owner_id.is_(None),
                    BenchmarkChunk.workspace_id.is_(None),
                ),
            )
            .returning(BenchmarkChunk.id)
        )
    insert_res = await session.execute(stmt)
    inserted_ids = list(insert_res.scalars().all())
    await session.commit()
    return inserted_ids


async def hybrid_search_benchmarks(
    session: AsyncSession,
    query_text: str,
    role_category: str,
    *,
    owner_id: UUID | None = None,
    workspace_id: UUID | None = None,
    rrf_limit: int = 10,
    top_k: int = 3,
    embedding_client: EmbeddingClient | None = None,
    rerank_client: RerankClient | None = None,
    precomputed_vector: list[float] | None = None,
    skip_embedding: bool = False,
    apply_rerank: bool = True,
) -> list[dict[str, Any]]:
    """Run BM25 + pgvector HNSW RRF (k=60) retrieval followed by Cross-Encoder reranking."""
    embedder = embedding_client or EmbeddingClient()
    reranker = rerank_client or RerankClient()
    bm25_query = build_bm25_or_tsquery(query_text, max_terms=16)
    trgm_query = build_cjk_trgm_query(query_text)
    owner_param = str(owner_id) if owner_id is not None else None
    workspace_param = str(workspace_id) if workspace_id is not None else None

    bm25_only = False
    query_vec: list[float] | None = precomputed_vector
    if query_vec is None and not skip_embedding:
        try:
            query_vec = await embedder.embed_text(query_text)
        except EmbeddingServiceError as exc:
            logger.warning(
                "Embedding service unavailable (%s); degrading hybrid search to BM25-only.",
                exc,
            )
            bm25_only = True
            query_vec = None
    elif query_vec is None:
        bm25_only = True

    if bm25_only or query_vec is None:
        if not bm25_query and not trgm_query:
            return []
        result = await session.execute(
            BM25_ONLY_SQL,
            {
                "bm25_query": bm25_query,
                "trgm_query": trgm_query,
                "role_category": role_category,
                "owner_id": owner_param,
                "workspace_id": workspace_param,
                "rrf_limit": rrf_limit,
            },
        )
    else:
        result = await session.execute(
            HYBRID_RRF_SQL,
            {
                "bm25_query": bm25_query,
                "trgm_query": trgm_query,
                "role_category": role_category,
                "owner_id": owner_param,
                "workspace_id": workspace_param,
                "query_vec": format_pgvector(query_vec),
                "rrf_limit": rrf_limit,
            },
        )

    candidates: list[dict[str, Any]] = [
        {
            "id": str(row.id),
            "role_category": role_category,
            "content": row.content,
            "tier_label": row.tier_label,
            "section_type": row.section_type,
            "bm25_rank": int(row.bm25_rank) if row.bm25_rank is not None else None,
            "vec_rank": int(row.vec_rank) if row.vec_rank is not None else None,
            "rrf_score": float(row.rrf_score),
            "bm25_only": bm25_only,
        }
        for row in result.fetchall()
    ]
    if not candidates:
        return []
    if not apply_rerank:
        return candidates
    return await reranker.rerank(query=query_text, candidates=candidates, top_n=top_k)

import re
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import BenchmarkChunk
from app.rag.embeddings import EmbeddingClient
from app.rag.reranker import RerankClient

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


HYBRID_RRF_SQL = text(
    """
    WITH bm25_rank AS (
        SELECT id, content, tier_label, section_type,
               ROW_NUMBER() OVER (
                   ORDER BY ts_rank_cd(tsv, to_tsquery('simple', NULLIF(:bm25_query, ''))) DESC
               ) AS r_bm25
        FROM benchmark_chunks
        WHERE role_category = :role_category
          AND :bm25_query <> ''
          AND tsv @@ to_tsquery('simple', NULLIF(:bm25_query, ''))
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


def format_pgvector(vec: list[float]) -> str:
    return "[" + ",".join(f"{v:.6f}" for v in vec) + "]"


async def import_benchmark_chunks(
    session: AsyncSession,
    items: list[dict[str, Any]],
    embedding_client: EmbeddingClient | None = None,
) -> list[UUID]:
    if not items:
        return []
    embedder = embedding_client or EmbeddingClient()
    vectors = await embedder.embed_texts([item["content"] for item in items])

    created: list[BenchmarkChunk] = []
    for item, vec in zip(items, vectors, strict=True):
        chunk = BenchmarkChunk(
            role_category=item["role_category"],
            section_type=item["section_type"],
            tier_label=item["tier_label"],
            content=item["content"],
            chunk_metadata=item.get("metadata"),
            embedding=vec,
        )
        session.add(chunk)
        created.append(chunk)

    await session.commit()
    return [c.id for c in created]


async def hybrid_search_benchmarks(
    session: AsyncSession,
    query_text: str,
    role_category: str,
    *,
    rrf_limit: int = 10,
    top_k: int = 3,
    embedding_client: EmbeddingClient | None = None,
    rerank_client: RerankClient | None = None,
) -> list[dict[str, Any]]:
    """Run BM25 + pgvector HNSW RRF (k=60) retrieval followed by Cross-Encoder reranking."""
    embedder = embedding_client or EmbeddingClient()
    reranker = rerank_client or RerankClient()

    query_vec = await embedder.embed_text(query_text)
    bm25_query = build_bm25_or_tsquery(query_text, max_terms=16)
    result = await session.execute(
        HYBRID_RRF_SQL,
        {
            "bm25_query": bm25_query,
            "role_category": role_category,
            "query_vec": format_pgvector(query_vec),
            "rrf_limit": rrf_limit,
        },
    )
    candidates: list[dict[str, Any]] = [
        {
            "id": str(row.id),
            "content": row.content,
            "tier_label": row.tier_label,
            "section_type": row.section_type,
            "bm25_rank": int(row.bm25_rank) if row.bm25_rank is not None else None,
            "vec_rank": int(row.vec_rank) if row.vec_rank is not None else None,
            "rrf_score": float(row.rrf_score),
        }
        for row in result.fetchall()
    ]
    if not candidates:
        return []
    return await reranker.rerank(query=query_text, candidates=candidates, top_n=top_k)

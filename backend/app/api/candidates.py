import logging
import re
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import and_, desc, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import ActiveScope, get_active_scope, resolve_effective_byok_override
from app.auth.rate_limit import enforce_rate_limit
from app.db.models import ResumeTask, ScreeningBatch
from app.db.session import get_db
from app.rag.embeddings import EmbeddingClient, EmbeddingServiceError
from app.rag.retriever import (
    build_bm25_or_tsquery,
    build_cjk_trgm_query,
    format_pgvector,
)
from app.schemas import (
    CandidateCrossRoleItem,
    CandidateHistoryResponse,
    MatchRolesRequest,
    MatchRolesResponse,
    NLQueryRequest,
    NLQueryResponse,
    SemanticCandidateHit,
    SemanticSearchResponse,
    StructuredTalentFilter,
    SuggestedActionItem,
)
from app.services.bidirectional_match import match_candidate_to_roles
from app.services.nl_query_parser import parse_nl_talent_query, refine_nl_query_with_llm
from app.services.pii_redactor import blind_candidate_label, redact_pii_text

logger = logging.getLogger("hirepilot.api.candidates")

router = APIRouter(prefix="/api/v1/candidates", tags=["candidates"])

VALID_PIPELINE_STAGES = frozenset({"NEW", "SHORTLISTED", "INTERVIEWING", "OFFER", "REJECTED"})
SHA256_RE = re.compile(r"^[a-fA-F0-9]{64}$")

SEMANTIC_HYBRID_SQL = text(
    """
    WITH scoped AS (
        SELECT rt.id, rt.batch_id, sb.job_title, sb.job_family,
               sb.blind_mode, sb.blind_revealed_at,
               rt.filename, rt.file_sha256,
               rt.status, rt.final_score, rt.pipeline_stage, rt.parsed_sections,
               rt.inflation_flags, rt.evidence_quotes, rt.raw_text,
               rt.search_tsv, rt.summary_embedding, rt.created_at
        FROM resume_tasks rt
        JOIN screening_batches sb ON rt.batch_id = sb.id
        WHERE (
            (CAST(:workspace_id AS uuid) IS NOT NULL AND sb.workspace_id = CAST(:workspace_id AS uuid))
            OR (
                CAST(:workspace_id AS uuid) IS NULL
                AND sb.workspace_id IS NULL
                AND sb.owner_id = CAST(:owner_id AS uuid)
            )
        )
        AND (CAST(:job_family AS text) IS NULL OR sb.job_family = CAST(:job_family AS text))
        AND (CAST(:min_score AS numeric) IS NULL OR rt.final_score >= CAST(:min_score AS numeric))
        AND (CAST(:max_score AS numeric) IS NULL OR rt.final_score <= CAST(:max_score AS numeric))
        AND (CAST(:pipeline_stage AS text) IS NULL OR rt.pipeline_stage = CAST(:pipeline_stage AS text))
        AND (NOT :exclude_rejected OR rt.pipeline_stage <> 'REJECTED')
        AND (
            CAST(:days_ago AS integer) IS NULL
            OR rt.created_at >= now() - make_interval(days => CAST(:days_ago AS integer))
        )
        AND (
            NOT :flagged_only
            OR (
                rt.inflation_flags IS NOT NULL
                AND jsonb_typeof(rt.inflation_flags) = 'array'
                AND jsonb_array_length(rt.inflation_flags) > 0
            )
        )
        AND (
            NOT :exclude_flagged
            OR (
                rt.inflation_flags IS NULL
                OR jsonb_typeof(rt.inflation_flags) <> 'array'
                OR jsonb_array_length(rt.inflation_flags) = 0
            )
        )
    ),
    lex_rank AS (
        SELECT id,
               ROW_NUMBER() OVER (
                   ORDER BY GREATEST(
                       COALESCE(ts_rank_cd(search_tsv, to_tsquery('simple', NULLIF(CAST(:bm25_query AS text), ''))), 0.0::real),
                       CASE
                           WHEN CAST(:trgm_query AS text) <> ''
                           THEN word_similarity(CAST(:trgm_query AS text), coalesce(raw_text, ''))
                           ELSE 0.0::real
                       END
                   ) DESC, created_at DESC
               ) AS r_lex
        FROM scoped
        WHERE (
            (CAST(:bm25_query AS text) <> '' AND search_tsv @@ to_tsquery('simple', CAST(:bm25_query AS text)))
            OR (CAST(:trgm_query AS text) <> '' AND CAST(:trgm_query AS text) <% coalesce(raw_text, ''))
            OR (CAST(:raw_q_ilike AS text) <> '' AND (
                filename ILIKE CAST(:raw_q_ilike AS text)
                OR coalesce(raw_text, '') ILIKE CAST(:raw_q_ilike AS text)
                OR job_title ILIKE CAST(:raw_q_ilike AS text)
            ))
        )
        LIMIT 50
    ),
    vec_rank AS (
        SELECT id,
               ROW_NUMBER() OVER (
                   ORDER BY summary_embedding <=> CAST(:query_vec AS vector) ASC
               ) AS r_vec
        FROM scoped
        WHERE CAST(:query_vec AS text) IS NOT NULL
          AND summary_embedding IS NOT NULL
        LIMIT 50
    ),
    fused AS (
        SELECT COALESCE(l.id, v.id) AS id,
               COALESCE(1.0 / (:rrf_k + l.r_lex), 0.0)
               + COALESCE(1.0 / (:rrf_k + v.r_vec), 0.0) AS rrf_score
        FROM lex_rank l
        FULL OUTER JOIN vec_rank v ON l.id = v.id
    )
    SELECT s.id, s.batch_id, s.job_title, s.job_family,
           s.blind_mode, s.blind_revealed_at,
           s.filename, s.file_sha256,
           s.status, s.final_score, s.pipeline_stage, s.parsed_sections,
           s.inflation_flags, s.evidence_quotes, s.raw_text, s.created_at,
           f.rrf_score
    FROM fused f
    JOIN scoped s ON s.id = f.id
    ORDER BY
        CASE WHEN CAST(:sort_by AS text) = 'score_desc' THEN s.final_score END DESC NULLS LAST,
        CASE WHEN CAST(:sort_by AS text) = 'recent' THEN s.created_at END DESC NULLS LAST,
        f.rrf_score DESC,
        s.final_score DESC NULLS LAST,
        s.created_at DESC
    LIMIT :limit;
    """
)

FILTER_ONLY_TALENT_SQL = text(
    """
    SELECT rt.id, rt.batch_id, sb.job_title, sb.job_family,
           sb.blind_mode, sb.blind_revealed_at,
           rt.filename, rt.file_sha256,
           rt.status, rt.final_score, rt.pipeline_stage, rt.parsed_sections,
           rt.inflation_flags, rt.evidence_quotes, rt.raw_text, rt.created_at,
           0.0::double precision AS rrf_score
    FROM resume_tasks rt
    JOIN screening_batches sb ON rt.batch_id = sb.id
    WHERE (
        (CAST(:workspace_id AS uuid) IS NOT NULL AND sb.workspace_id = CAST(:workspace_id AS uuid))
        OR (
            CAST(:workspace_id AS uuid) IS NULL
            AND sb.workspace_id IS NULL
            AND sb.owner_id = CAST(:owner_id AS uuid)
        )
    )
    AND (CAST(:job_family AS text) IS NULL OR sb.job_family = CAST(:job_family AS text))
    AND (CAST(:min_score AS numeric) IS NULL OR rt.final_score >= CAST(:min_score AS numeric))
    AND (CAST(:max_score AS numeric) IS NULL OR rt.final_score <= CAST(:max_score AS numeric))
    AND (CAST(:pipeline_stage AS text) IS NULL OR rt.pipeline_stage = CAST(:pipeline_stage AS text))
    AND (NOT :exclude_rejected OR rt.pipeline_stage <> 'REJECTED')
    AND (
        CAST(:days_ago AS integer) IS NULL
        OR rt.created_at >= now() - make_interval(days => CAST(:days_ago AS integer))
    )
    AND (
        NOT :flagged_only
        OR (
            rt.inflation_flags IS NOT NULL
            AND jsonb_typeof(rt.inflation_flags) = 'array'
            AND jsonb_array_length(rt.inflation_flags) > 0
        )
    )
    AND (
        NOT :exclude_flagged
        OR (
            rt.inflation_flags IS NULL
            OR jsonb_typeof(rt.inflation_flags) <> 'array'
            OR jsonb_array_length(rt.inflation_flags) = 0
        )
    )
    ORDER BY
        CASE WHEN CAST(:sort_by AS text) = 'recent' THEN rt.created_at END DESC NULLS LAST,
        rt.final_score DESC NULLS LAST,
        rt.created_at DESC
    LIMIT :limit;
    """
)


class SemanticSearchRequest(BaseModel):
    query: str = Field(min_length=2, max_length=500)
    min_score: float | None = Field(default=None, ge=0.0, le=100.0)
    pipeline_stage: str | None = None
    exclude_rejected: bool = False
    flagged_only: bool = False
    limit: int = Field(default=20, ge=1, le=50)


def extract_matched_snippet(
    raw_text: str | None,
    evidence_quotes: Any,
    query: str,
    max_len: int = 220,
) -> str:
    """Return the most relevant resume line or evidence quote matching query lexemes."""
    terms = [
        t.lower()
        for t in re.findall(r"[A-Za-z0-9.+#-]{2,}|[\u4e00-\u9fff]{2,}", query or "")
        if len(t) >= 2
    ]

    candidates: list[str] = []
    if isinstance(evidence_quotes, list):
        for q in evidence_quotes:
            if isinstance(q, dict) and q.get("quote"):
                candidates.append(str(q["quote"]).strip())
    if raw_text:
        for line in raw_text.splitlines():
            clean = line.strip()
            if len(clean) >= 12:
                candidates.append(clean)

    best_line = ""
    best_hits = 0
    for cand in candidates:
        low = cand.lower()
        hits = sum(1 for term in terms if term in low)
        if hits > best_hits:
            best_hits = hits
            best_line = cand

    chosen = best_line or (candidates[0] if candidates else "")
    if len(chosen) <= max_len:
        return chosen
    return chosen[: max_len - 1].rstrip() + "…"


@router.post("/semantic-search", response_model=SemanticSearchResponse)
async def semantic_search_candidates(
    payload: SemanticSearchRequest,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> SemanticSearchResponse:
    if payload.pipeline_stage is not None and payload.pipeline_stage not in VALID_PIPELINE_STAGES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid pipeline_stage '{payload.pipeline_stage}'.",
        )

    clean_query = payload.query.strip()
    bm25_query = build_bm25_or_tsquery(clean_query)
    trgm_query = build_cjk_trgm_query(clean_query)
    escaped_ilike = (
        clean_query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    )
    raw_q_ilike = f"%{escaped_ilike}%"

    query_vec: list[float] | None = None
    mode = "hybrid"
    embedder = EmbeddingClient()
    try:
        query_vec = await embedder.embed_text(clean_query)
    except EmbeddingServiceError as exc:
        logger.warning("Semantic talent search falling back to lexical mode: %s", exc)
        mode = "lexical"

    rrf_k = 60.0
    max_possible_rrf = (2.0 / (rrf_k + 1.0)) if mode == "hybrid" else (1.0 / (rrf_k + 1.0))

    rows = (
        await db.execute(
            SEMANTIC_HYBRID_SQL,
            {
                "workspace_id": str(scope.workspace_id) if scope.workspace_id else None,
                "owner_id": str(scope.user.id),
                "job_family": None,
                "min_score": payload.min_score,
                "max_score": None,
                "pipeline_stage": payload.pipeline_stage,
                "exclude_rejected": payload.exclude_rejected,
                "exclude_flagged": False,
                "flagged_only": payload.flagged_only,
                "days_ago": None,
                "sort_by": "relevance",
                "bm25_query": bm25_query,
                "trgm_query": trgm_query,
                "raw_q_ilike": raw_q_ilike,
                "query_vec": format_pgvector(query_vec) if query_vec is not None else None,
                "rrf_k": rrf_k,
                "limit": payload.limit,
            },
        )
    ).mappings().all()

    sha_set = sorted({str(r["file_sha256"]) for r in rows if r.get("file_sha256")})
    cross_counts: dict[str, int] = {}
    if sha_set:
        scope_cond = (
            ScreeningBatch.workspace_id == scope.workspace_id
            if scope.workspace_id is not None
            else and_(
                ScreeningBatch.workspace_id.is_(None),
                ScreeningBatch.owner_id == scope.user.id,
            )
        )
        cnt_rows = (
            await db.execute(
                select(ResumeTask.file_sha256, func.count(ResumeTask.id))
                .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
                .where(scope_cond, ResumeTask.file_sha256.in_(sha_set))
                .group_by(ResumeTask.file_sha256)
            )
        ).all()
        for sha_val, cnt_val in cnt_rows:
            cross_counts[str(sha_val)] = int(cnt_val)

    items: list[SemanticCandidateHit] = []
    blind_idx = 0
    for r in rows:
        parsed = r.get("parsed_sections") if isinstance(r.get("parsed_sections"), dict) else {}
        raw_skills = parsed.get("skills")
        skills = [str(s) for s in raw_skills[:8] if s] if isinstance(raw_skills, list) else []
        rrf_val = float(r.get("rrf_score") or 0.0)
        match_score = round(min(100.0, (rrf_val / max_possible_rrf) * 100.0), 1)
        sha_str = str(r["file_sha256"])
        is_blind = bool(r.get("blind_mode")) and r.get("blind_revealed_at") is None
        snippet = extract_matched_snippet(
            r.get("raw_text"), r.get("evidence_quotes"), clean_query
        )
        if is_blind:
            blind_idx += 1
            display_name = blind_candidate_label(blind_idx)
            snippet = redact_pii_text(snippet)
        else:
            display_name = str(r["filename"])
        items.append(
            SemanticCandidateHit(
                id=UUID(str(r["id"])),
                batch_id=UUID(str(r["batch_id"])),
                job_title=str(r["job_title"]),
                job_family=str(r.get("job_family") or "engineering"),
                filename=display_name,
                file_sha256=sha_str,
                status=str(r["status"]),
                final_score=float(r["final_score"]) if r["final_score"] is not None else None,
                pipeline_stage=str(r.get("pipeline_stage") or "NEW"),
                skills=skills,
                inflation_flags=r.get("inflation_flags"),
                match_score=match_score,
                matched_snippet=snippet,
                cross_role_count=cross_counts.get(sha_str, 1),
                blind_masked=is_blind,
                created_at=r["created_at"],
            )
        )

    return SemanticSearchResponse(
        query=clean_query,
        mode=mode,
        count=len(items),
        items=items,
    )


@router.post("/nl-query", response_model=NLQueryResponse)
async def nl_query_candidates(
    payload: NLQueryRequest,
    request: Request,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> NLQueryResponse:
    await enforce_rate_limit(request, bucket="nl_query", max_requests=40, window_seconds=600)

    if payload.override_filters is not None:
        filters: StructuredTalentFilter = payload.override_filters.model_copy(
            update={"limit": payload.limit}
        )
        parser_mode: str = "override"
    else:
        base_filter = parse_nl_talent_query(payload.query, limit=payload.limit)
        byok_override, _src = resolve_effective_byok_override(scope.user, scope.workspace)
        filters, parser_mode = await refine_nl_query_with_llm(
            payload.query, base_filter, byok_override=byok_override
        )

    clean_sem = (filters.semantic_query or "").strip()
    common_params: dict[str, Any] = {
        "workspace_id": str(scope.workspace_id) if scope.workspace_id else None,
        "owner_id": str(scope.user.id),
        "job_family": filters.job_family,
        "min_score": filters.min_score,
        "max_score": filters.max_score,
        "pipeline_stage": filters.pipeline_stage,
        "exclude_rejected": filters.exclude_rejected,
        "exclude_flagged": filters.exclude_flagged,
        "flagged_only": filters.flagged_only,
        "days_ago": filters.days_ago,
        "sort_by": filters.sort_by,
        "limit": filters.limit,
    }

    if not clean_sem:
        search_mode = "filter_only"
        max_possible_rrf = 1.0
        rows = (await db.execute(FILTER_ONLY_TALENT_SQL, common_params)).mappings().all()
    else:
        bm25_query = build_bm25_or_tsquery(clean_sem)
        trgm_query = build_cjk_trgm_query(clean_sem)
        escaped_ilike = clean_sem.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        raw_q_ilike = f"%{escaped_ilike}%"

        query_vec: list[float] | None = None
        search_mode = "hybrid"
        embedder = EmbeddingClient()
        try:
            query_vec = await embedder.embed_text(clean_sem)
        except EmbeddingServiceError as exc:
            logger.warning("NL query falling back to lexical mode: %s", exc)
            search_mode = "lexical"

        rrf_k = 60.0
        max_possible_rrf = (
            (2.0 / (rrf_k + 1.0)) if search_mode == "hybrid" else (1.0 / (rrf_k + 1.0))
        )
        rows = (
            await db.execute(
                SEMANTIC_HYBRID_SQL,
                {
                    **common_params,
                    "bm25_query": bm25_query,
                    "trgm_query": trgm_query,
                    "raw_q_ilike": raw_q_ilike,
                    "query_vec": format_pgvector(query_vec) if query_vec is not None else None,
                    "rrf_k": rrf_k,
                },
            )
        ).mappings().all()

    items: list[SemanticCandidateHit] = []
    blind_idx = 0
    for r in rows:
        parsed = r.get("parsed_sections") if isinstance(r.get("parsed_sections"), dict) else {}
        raw_skills = parsed.get("skills")
        skills = [str(s) for s in raw_skills[:8] if s] if isinstance(raw_skills, list) else []
        rrf_val = float(r.get("rrf_score") or 0.0)
        match_score = (
            round(min(100.0, (rrf_val / max_possible_rrf) * 100.0), 1)
            if search_mode != "filter_only"
            else 100.0
        )
        is_blind = bool(r.get("blind_mode")) and r.get("blind_revealed_at") is None
        snippet = extract_matched_snippet(
            r.get("raw_text"),
            r.get("evidence_quotes"),
            clean_sem or (filters.job_family or ""),
        )
        if is_blind:
            blind_idx += 1
            display_name = blind_candidate_label(blind_idx)
            snippet = redact_pii_text(snippet)
        else:
            display_name = str(r["filename"])
        items.append(
            SemanticCandidateHit(
                id=UUID(str(r["id"])),
                batch_id=UUID(str(r["batch_id"])),
                job_title=str(r["job_title"]),
                job_family=str(r.get("job_family") or "engineering"),
                filename=display_name,
                file_sha256=str(r["file_sha256"]),
                status=str(r["status"]),
                final_score=float(r["final_score"]) if r["final_score"] is not None else None,
                pipeline_stage=str(r.get("pipeline_stage") or "NEW"),
                skills=skills,
                inflation_flags=r.get("inflation_flags"),
                match_score=match_score,
                matched_snippet=snippet,
                cross_role_count=1,
                blind_masked=is_blind,
                created_at=r["created_at"],
            )
        )

    suggested_actions: list[SuggestedActionItem] = [
        SuggestedActionItem(
            type="navigate",
            label_zh="前往人才库查看全部",
            label_en="Open Talent Pool",
            href="/candidates",
        ),
        SuggestedActionItem(
            type="new_batch",
            label_zh="新建评估批次",
            label_en="Create Screening Batch",
            href="/?new=1",
        ),
    ]

    return NLQueryResponse(
        interpreted_filters=filters,
        parser_mode=parser_mode,  # type: ignore[arg-type]
        search_mode=search_mode,  # type: ignore[arg-type]
        total=len(items),
        items=items,
        suggested_actions=suggested_actions,
    )


@router.get("/{file_sha256}/history", response_model=CandidateHistoryResponse)
async def get_candidate_cross_role_history(
    file_sha256: str,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> CandidateHistoryResponse:
    clean_sha = file_sha256.strip().lower()
    if not SHA256_RE.fullmatch(clean_sha):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid file_sha256 format (expected 64 hex characters).",
        )

    scope_cond = (
        ScreeningBatch.workspace_id == scope.workspace_id
        if scope.workspace_id is not None
        else and_(
            ScreeningBatch.workspace_id.is_(None),
            ScreeningBatch.owner_id == scope.user.id,
        )
    )
    rows = (
        await db.execute(
            select(ResumeTask, ScreeningBatch.job_title)
            .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
            .where(scope_cond, ResumeTask.file_sha256 == clean_sha)
            .order_by(desc(ResumeTask.created_at))
        )
    ).all()

    items = [
        CandidateCrossRoleItem(
            task_id=task.id,
            batch_id=task.batch_id,
            job_title=job_title,
            final_score=float(task.final_score) if task.final_score is not None else None,
            pipeline_stage=str(task.pipeline_stage or "NEW"),
            status=task.status,
            created_at=task.created_at,
        )
        for task, job_title in rows
    ]
    return CandidateHistoryResponse(
        file_sha256=clean_sha,
        count=len(items),
        items=items,
    )


@router.post("/{task_id}/match-roles", response_model=MatchRolesResponse)
async def match_roles_for_candidate(
    task_id: UUID,
    payload: MatchRolesRequest,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> MatchRolesResponse:
    scope_cond = (
        ScreeningBatch.workspace_id == scope.workspace_id
        if scope.workspace_id is not None
        else and_(
            ScreeningBatch.workspace_id.is_(None),
            ScreeningBatch.owner_id == scope.user.id,
        )
    )
    task = (
        await db.execute(
            select(ResumeTask)
            .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
            .where(scope_cond, ResumeTask.id == task_id)
        )
    ).scalar_one_or_none()
    if task is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Candidate task not found.")

    return await match_candidate_to_roles(
        db,
        scope,
        task,
        include_batches=payload.include_batches,
        include_templates=payload.include_templates,
        limit=payload.limit,
    )

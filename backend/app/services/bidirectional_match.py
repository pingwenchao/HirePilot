"""Bidirectional matching utilities: reverse candidate-to-job & dormant talent recall."""

from __future__ import annotations

import logging
import math
import re
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import and_, desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.role_profiles import normalize_job_family
from app.auth.deps import ActiveScope
from app.db.models import JobTemplate, ResumeTask, ScreeningBatch
from app.rag.embeddings import EmbeddingClient, EmbeddingServiceError
from app.schemas import (
    DormantCandidateItem,
    MatchRolesResponse,
    RoleMatchItem,
    SuggestDormantResponse,
)
from app.services.pii_redactor import blind_candidate_label, redact_pii_text

logger = logging.getLogger("hirepilot.services.bidirectional_match")

EN_STOPWORDS = frozenset(
    {
        "and",
        "the",
        "for",
        "with",
        "from",
        "that",
        "this",
        "have",
        "has",
        "will",
        "are",
        "you",
        "your",
        "our",
        "all",
        "can",
        "not",
        "but",
        "more",
        "years",
        "year",
        "experience",
        "strong",
        "good",
        "ability",
        "skills",
        "team",
        "work",
        "role",
        "job",
        "using",
        "build",
        "design",
        "manage",
        "lead",
        "responsible",
        "required",
        "preferred",
        "must",
        "plus",
        "etc",
        "into",
        "over",
        "under",
        "about",
    }
)

CJK_STOPWORDS = frozenset(
    {
        "负责",
        "参与",
        "熟悉",
        "了解",
        "掌握",
        "具备",
        "要求",
        "能力",
        "经验",
        "以上",
        "优先",
        "相关",
        "工作",
        "岗位",
        "职位",
        "团队",
        "公司",
        "业务",
        "产品",
        "技术",
        "系统",
        "开发",
        "管理",
        "良好",
        "熟练",
        "精通",
        "本科",
        "学历",
        "沟通",
        "协调",
        "推动",
        "完成",
        "能够",
        "进行",
        "以及",
        "并且",
        "或者",
        "使用",
        "实现",
        "设计",
    }
)

EN_TOKEN_RE = re.compile(r"[A-Za-z][A-Za-z0-9.+#-]{1,24}")
CJK_TOKEN_RE = re.compile(r"[\u4e00-\u9fff]{2,6}")


async def safe_embed_jd(job_title: str, jd_text: str) -> list[float] | None:
    """Compute a 1024-dim JD embedding best-effort; return None if embedding API is unavailable."""
    combined = f"{(job_title or '').strip()}\n{(jd_text or '').strip()[:3000]}".strip()
    if len(combined) < 5:
        return None
    try:
        client = EmbeddingClient()
        vec = await client.embed_text(combined)
        if isinstance(vec, list) and len(vec) > 0:
            return vec
        return None
    except (EmbeddingServiceError, OSError, TimeoutError, ValueError) as exc:
        logger.warning("JD embedding unavailable; falling back to lexical mode: %s", exc)
        return None


def cosine_similarity(vec_a: Any, vec_b: Any) -> float | None:
    """Return safe cosine similarity clamped to [0.0, 1.0], or None if inputs are invalid."""
    if vec_a is None or vec_b is None:
        return None
    try:
        a = [float(x) for x in vec_a]
        b = [float(x) for x in vec_b]
    except (TypeError, ValueError):
        return None
    if not a or len(a) != len(b):
        return None
    dot = 0.0
    norm_a = 0.0
    norm_b = 0.0
    for x, y in zip(a, b, strict=False):
        dot += x * y
        norm_a += x * x
        norm_b += y * y
    if norm_a <= 0.0 or norm_b <= 0.0:
        return None
    sim = dot / (math.sqrt(norm_a) * math.sqrt(norm_b))
    return max(0.0, min(1.0, sim))


def extract_role_keywords(text: str, *, max_terms: int = 24) -> list[str]:
    """Extract normalized EN/CJK domain keywords for transparent overlap & gap badges."""
    if not text:
        return []
    seen: set[str] = set()
    terms: list[str] = []

    for m in EN_TOKEN_RE.findall(text):
        low = m.lower().strip(".-+#")
        if len(low) < 2 or low in EN_STOPWORDS or low.isdigit():
            continue
        if low not in seen:
            seen.add(low)
            terms.append(m.strip(".-"))
            if len(terms) >= max_terms:
                return terms

    for seg in CJK_TOKEN_RE.findall(text):
        # Extract concise 2-4 char CJK terms when possible
        chunk = seg[:4] if len(seg) > 4 else seg
        if len(chunk) < 2 or chunk in CJK_STOPWORDS or chunk in seen:
            continue
        seen.add(chunk)
        terms.append(chunk)
        if len(terms) >= max_terms:
            return terms
    return terms


def _build_snippet(
    raw_text: str | None,
    evidence_quotes: Any,
    keywords: list[str],
    *,
    max_len: int = 180,
) -> str:
    low_keys = [k.lower() for k in keywords if k]
    candidates: list[str] = []
    if isinstance(evidence_quotes, list):
        for q in evidence_quotes:
            if isinstance(q, dict) and q.get("quote"):
                candidates.append(str(q["quote"]).strip())
    if raw_text:
        for line in raw_text.splitlines():
            clean = line.strip()
            if len(clean) >= 10:
                candidates.append(clean)
    best = ""
    best_hits = 0
    for cand in candidates:
        low = cand.lower()
        hits = sum(1 for k in low_keys if k in low)
        if hits > best_hits:
            best_hits = hits
            best = cand
    chosen = best or (candidates[0] if candidates else "")
    if len(chosen) <= max_len:
        return chosen
    return chosen[: max_len - 1].rstrip() + "…"


def compute_role_match_score(
    *,
    cand_text: str,
    cand_skills: list[str],
    cand_vec: Any,
    role_title: str,
    role_jd: str,
    role_vec: Any,
) -> tuple[float, list[str], list[str], Literal["hybrid", "lexical"]]:
    """Compute transparent 0..100 match score with matched & gap skills."""
    role_keywords = extract_role_keywords(f"{role_title}\n{role_jd}", max_terms=18)
    haystack_parts = [cand_text or "", " ".join(cand_skills or [])]
    cand_haystack = "\n".join(haystack_parts).lower()

    matched: list[str] = []
    gaps: list[str] = []
    for kw in role_keywords:
        if kw.lower() in cand_haystack:
            matched.append(kw)
        else:
            gaps.append(kw)

    lexical_ratio = (len(matched) / len(role_keywords)) if role_keywords else 0.0
    cos = cosine_similarity(cand_vec, role_vec)
    if cos is not None:
        blended = (0.7 * cos) + (0.3 * lexical_ratio)
        return round(min(100.0, max(0.0, blended * 100.0)), 1), matched[:6], gaps[:5], "hybrid"

    return round(min(100.0, max(0.0, lexical_ratio * 100.0)), 1), matched[:6], gaps[:5], "lexical"


def _extract_cand_skills(task: ResumeTask) -> list[str]:
    parsed = task.parsed_sections if isinstance(task.parsed_sections, dict) else {}
    raw = parsed.get("skills")
    if isinstance(raw, list):
        return [str(s) for s in raw[:30] if s]
    return []


async def match_candidate_to_roles(
    db: AsyncSession,
    scope: ActiveScope,
    task: ResumeTask,
    *,
    include_batches: bool = True,
    include_templates: bool = True,
    limit: int = 5,
) -> MatchRolesResponse:
    """Rank open/recent ScreeningBatches and JobTemplates in scope for a given candidate task."""
    cand_text = str(task.raw_text or "")
    cand_skills = _extract_cand_skills(task)
    cand_vec = getattr(task, "summary_embedding", None)
    if cand_vec is None and cand_text.strip():
        cand_vec = await safe_embed_jd(task.filename, cand_text[:2500])

    batch_scope_cond = (
        ScreeningBatch.workspace_id == scope.workspace_id
        if scope.workspace_id is not None
        else and_(ScreeningBatch.workspace_id.is_(None), ScreeningBatch.owner_id == scope.user.id)
    )
    tpl_scope_cond = (
        JobTemplate.workspace_id == scope.workspace_id
        if scope.workspace_id is not None
        else and_(JobTemplate.workspace_id.is_(None), JobTemplate.owner_id == scope.user.id)
    )

    existing_batch_ids: set[UUID] = set()
    if task.file_sha256:
        existing_rows = (
            await db.execute(
                select(ResumeTask.batch_id)
                .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
                .where(batch_scope_cond, ResumeTask.file_sha256 == task.file_sha256)
            )
        ).scalars().all()
        existing_batch_ids = set(existing_rows)

    scored: list[RoleMatchItem] = []
    used_hybrid = False

    if include_batches:
        batches = (
            await db.execute(
                select(ScreeningBatch)
                .where(batch_scope_cond, ScreeningBatch.id != task.batch_id)
                .order_by(desc(ScreeningBatch.created_at))
                .limit(60)
            )
        ).scalars().all()
        for batch in batches:
            score, matched, gaps, mode = compute_role_match_score(
                cand_text=cand_text,
                cand_skills=cand_skills,
                cand_vec=cand_vec,
                role_title=batch.job_title,
                role_jd=batch.jd_text,
                role_vec=getattr(batch, "jd_embedding", None),
            )
            if mode == "hybrid":
                used_hybrid = True
            scored.append(
                RoleMatchItem(
                    target_type="batch",
                    target_id=batch.id,
                    title=batch.job_title,
                    job_family=str(getattr(batch, "job_family", "engineering") or "engineering"),
                    match_score=score,
                    matched_skills=matched,
                    gap_skills=gaps,
                    already_in_batch=(batch.id in existing_batch_ids),
                )
            )

    if include_templates:
        templates = (
            await db.execute(
                select(JobTemplate)
                .where(tpl_scope_cond)
                .order_by(desc(JobTemplate.updated_at))
                .limit(50)
            )
        ).scalars().all()
        for tpl in templates:
            score, matched, gaps, mode = compute_role_match_score(
                cand_text=cand_text,
                cand_skills=cand_skills,
                cand_vec=cand_vec,
                role_title=tpl.job_title,
                role_jd=tpl.jd_text,
                role_vec=getattr(tpl, "jd_embedding", None),
            )
            if mode == "hybrid":
                used_hybrid = True
            scored.append(
                RoleMatchItem(
                    target_type="template",
                    target_id=tpl.id,
                    title=tpl.job_title,
                    job_family=str(getattr(tpl, "job_family", "engineering") or "engineering"),
                    match_score=score,
                    matched_skills=matched,
                    gap_skills=gaps,
                    already_in_batch=False,
                )
            )

    scored.sort(key=lambda item: (item.match_score, item.target_type == "batch"), reverse=True)
    return MatchRolesResponse(
        mode="hybrid" if used_hybrid else "lexical",
        task_id=task.id,
        items=scored[:limit],
    )


async def suggest_dormant_candidates(
    db: AsyncSession,
    scope: ActiveScope,
    *,
    job_title: str,
    jd_text: str,
    job_family: str | None = None,
    exclude_rejected: bool = True,
    exclude_batch_id: UUID | None = None,
    limit: int = 5,
) -> SuggestDormantResponse:
    """Scan workspace historical ResumeTasks matching a JD, deduplicated by file_sha256."""
    resolved_family = normalize_job_family(job_family, job_title=job_title, jd_text=jd_text)
    jd_vec = await safe_embed_jd(job_title, jd_text)
    role_keywords = extract_role_keywords(f"{job_title}\n{jd_text}", max_terms=18)

    batch_scope_cond = (
        ScreeningBatch.workspace_id == scope.workspace_id
        if scope.workspace_id is not None
        else and_(ScreeningBatch.workspace_id.is_(None), ScreeningBatch.owner_id == scope.user.id)
    )
    filters = [
        batch_scope_cond,
        ResumeTask.status == "SUCCEEDED",
        ResumeTask.raw_text.is_not(None),
    ]
    if exclude_rejected:
        filters.append(ResumeTask.pipeline_stage != "REJECTED")
    if exclude_batch_id is not None:
        filters.append(ResumeTask.batch_id != exclude_batch_id)

    rows = (
        await db.execute(
            select(ResumeTask, ScreeningBatch)
            .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
            .where(*filters)
            .order_by(desc(ResumeTask.final_score).nulls_last(), desc(ResumeTask.created_at))
            .limit(200)
        )
    ).all()

    best_by_sha: dict[str, tuple[float, DormantCandidateItem]] = {}
    used_hybrid = False
    blind_idx = 0

    for task, batch in rows:
        raw_text = str(task.raw_text or "")
        if not raw_text.strip():
            continue
        score, matched, _gaps, mode = compute_role_match_score(
            cand_text=raw_text,
            cand_skills=_extract_cand_skills(task),
            cand_vec=getattr(task, "summary_embedding", None),
            role_title=job_title,
            role_jd=jd_text,
            role_vec=jd_vec,
        )
        # Mild bonus for same job_family
        src_family = str(getattr(batch, "job_family", "engineering") or "engineering")
        if src_family == resolved_family and score > 0:
            score = round(min(100.0, score + 3.0), 1)
        if mode == "hybrid":
            used_hybrid = True

        # Skip completely unrelated lexical noise
        if score <= 0.0:
            continue

        sha_key = str(task.file_sha256 or task.id).strip().lower()
        existing = best_by_sha.get(sha_key)
        if existing is not None and existing[0] >= score:
            continue

        is_blind = bool(getattr(batch, "blind_mode", False)) and getattr(
            batch, "blind_revealed_at", None
        ) is None
        snippet = _build_snippet(raw_text, task.evidence_quotes, role_keywords)
        if is_blind:
            blind_idx += 1
            display_name = blind_candidate_label(blind_idx)
            snippet = redact_pii_text(snippet)
        else:
            display_name = task.filename

        item = DormantCandidateItem(
            task_id=task.id,
            batch_id=batch.id,
            source_job_title=batch.job_title,
            source_job_family=src_family,
            filename=display_name,
            file_sha256=str(task.file_sha256),
            final_score=float(task.final_score) if task.final_score is not None else None,
            match_score=score,
            pipeline_stage=str(task.pipeline_stage or "NEW"),
            blind_masked=is_blind,
            matched_snippet=snippet,
            matched_skills=matched,
        )
        best_by_sha[sha_key] = (score, item)

    ranked = sorted(
        (entry[1] for entry in best_by_sha.values()),
        key=lambda x: (x.match_score, x.final_score or 0.0),
        reverse=True,
    )[:limit]

    return SuggestDormantResponse(
        mode="hybrid" if used_hybrid else "lexical",
        count=len(ranked),
        items=ranked,
    )

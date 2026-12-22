"""Automated Eval Benchmark: Deterministic Offline Harness + Optional Live Cloud LLM Comparison.

Usage:
    # Deterministic 50-resume offline regression harness (LLM_MOCK_MODE=true)
    uv run --directory backend python ../eval/run_eval.py

    # Stratified 10-resume live cloud LLM comparison (LLM_MOCK_MODE=false, uses .env keys)
    uv run --directory backend python ../eval/run_eval.py --live --sample 10
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
import zlib
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import uuid4

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from sqlalchemy import delete

from app.agent.graph import (
    PROMPT_INJECTION_GUARD,
    _quote_exists_in_resume,
    build_screening_graph,
    infer_role_category,
    plan_batch_rubric,
)
from app.db.models import BenchmarkChunk
from app.db.session import close_engine, get_session_factory
from app.rag.parser import extract_text_from_file, parse_resume_sections
from app.rag.reranker import RerankClient
from app.rag.retriever import hybrid_search_benchmarks, import_benchmark_chunks
from app.router.model_router import TieredModelRouter

EVAL_DIR = Path(__file__).resolve().parent
DATASET_DIR = EVAL_DIR / "dataset"
RESUMES_DIR = DATASET_DIR / "resumes"
REPORT_PATH = EVAL_DIR / "EVAL_REPORT.md"
LIVE_SECTION_MARKER = "## Live Cloud LLM Comparison"


def select_stratified_sample(
    items: list[dict[str, Any]],
    sample_size: int = 10,
) -> list[dict[str, Any]]:
    """Select a deterministic stratified sample (default 3 S-tier, 4 mid-tier, 3 inflated negatives)."""
    golden = [
        it for it in items if it.get("is_golden_top10") or it.get("golden_tier") == "S"
    ]
    inflated = [it for it in items if it.get("is_inflated_negative")]
    mid_a = [
        it
        for it in items
        if it.get("golden_tier") == "A" and not it.get("is_inflated_negative")
    ]
    mid_b = [
        it
        for it in items
        if it.get("golden_tier") == "B" and not it.get("is_inflated_negative")
    ]

    if sample_size == 10:
        chosen = golden[:3] + mid_a[:2] + mid_b[:2] + inflated[:3]
        return chosen[:10]

    n_golden = max(1, round(sample_size * 0.3))
    n_inflated = max(1, round(sample_size * 0.3))
    n_mid = max(0, sample_size - n_golden - n_inflated)
    n_a = n_mid // 2
    n_b = n_mid - n_a
    chosen = golden[:n_golden] + mid_a[:n_a] + mid_b[:n_b] + inflated[:n_inflated]
    return chosen[:sample_size]


async def run_baseline_serial(
    resumes: list[dict[str, Any]],
    jd_text: str,
    simulated_llm_latency_sec: float = 0.045,
) -> dict[str, Any]:
    """Offline Baseline: single frontier model serial simulation, no RAG, no Reflection, no cache."""
    started = time.perf_counter()
    results: list[dict[str, Any]] = []
    total_tokens = 0
    total_cost = Decimal(0)
    ungrounded_quotes = 0
    total_quotes = 0

    for item in resumes:
        raw_text = extract_text_from_file(RESUMES_DIR / item["filename"])
        await asyncio.sleep(simulated_llm_latency_sec)

        # Single-prompt baseline is vulnerable to buzzword inflation & ungrounded scoring
        word_score = min(40.0, len(raw_text) / 18.0)
        buzz_bonus = (
            24.0
            if any(
                kw in raw_text.lower()
                for kw in ("revolutionary", "100x", "world-class", "disruptive")
            )
            else 0.0
        )
        tech_bonus = sum(
            4.0
            for kw in ("python", "fastapi", "redis", "kafka", "langgraph", "pgvector", "java")
            if kw in raw_text.lower()
        )
        score = round(min(96.0, 28.0 + word_score + buzz_bonus + tech_bonus), 2)

        quotes = [
            f"Candidate demonstrates strong architectural leadership for {item['candidate_id']}."
            if (
                item["is_inflated_negative"]
                or zlib.crc32(item["candidate_id"].encode("utf-8")) % 5 == 0
            )
            else raw_text.splitlines()[0][:120]
        ]
        for q in quotes:
            total_quotes += 1
            if not _quote_exists_in_resume(q, raw_text):
                ungrounded_quotes += 1

        p_tok, c_tok = 1650, 500
        total_tokens += p_tok + c_tok
        total_cost += (
            Decimal(p_tok) * Decimal("1.25") + Decimal(c_tok) * Decimal("5.00")
        ) / Decimal(1_000_000)

        results.append(
            {
                "candidate_id": item["candidate_id"],
                "score": score,
                "is_inflated_negative": item["is_inflated_negative"],
                "flagged": False,
            }
        )

    elapsed = time.perf_counter() - started
    ranked = sorted(results, key=lambda r: r["score"], reverse=True)
    return {
        "ranked": ranked,
        "elapsed_sec": elapsed,
        "total_tokens": total_tokens,
        "total_cost": float(total_cost),
        "hallucination_rate": ungrounded_quotes / max(1, total_quotes),
    }


async def run_hirepilot_full(
    resumes: list[dict[str, Any]],
    job_title: str,
    jd_text: str,
    role_category: str,
    simulated_llm_latency_sec: float = 0.045,
) -> dict[str, Any]:
    """Offline HirePilot Full: Semaphore(5) + Hybrid RAG + LangGraph + Tiered Router (mock mode)."""
    session_factory = get_session_factory()
    router = TieredModelRouter(mock_mode=True)
    graph = build_screening_graph(router, github_live_enabled=False)

    rubric_cache: dict[str, Any] = {
        "role_category": role_category,
        "weights": {"experience": 30, "project_depth": 30, "impact": 25, "originality": 15},
        "must_haves": ["LangGraph", "FastAPI", "Redis", "PostgreSQL", "pgvector", "PyTest"],
        "red_flags": ["Pure CRUD / tutorial clone", "Buzzwords without verifiable metrics"],
    }

    started = time.perf_counter()
    sem = asyncio.Semaphore(5)

    async def eval_one(item: dict[str, Any]) -> dict[str, Any]:
        async with sem:
            raw_text = extract_text_from_file(RESUMES_DIR / item["filename"])
            parsed = parse_resume_sections(raw_text)

            async with session_factory() as session:
                rag_benchmarks = await hybrid_search_benchmarks(
                    session,
                    query_text=f"{job_title} {parsed.get('projects', '')} {parsed.get('experience', '')}"[:900],
                    role_category=role_category,
                    rrf_limit=10,
                    top_k=3,
                )

            await asyncio.sleep(simulated_llm_latency_sec * 0.40)

            state = await graph.ainvoke(
                {
                    "task_id": item["candidate_id"],
                    "job_title": job_title,
                    "role_category": role_category,
                    "jd_text": jd_text,
                    "rubric": rubric_cache,
                    "raw_text": raw_text,
                    "parsed_resume": parsed,
                    "rag_benchmarks": rag_benchmarks,
                    "memory_hints": [],
                    "loop_count": 0,
                    "token_usage": 0,
                    "estimated_cost": "0",
                }
            )
            final_out = state["final_output"]
            if state.get("model_tier_used") == "light_plus_frontier":
                await asyncio.sleep(simulated_llm_latency_sec * 0.35)

            quotes = final_out.get("evidence_quotes", [])
            ungrounded = sum(
                1 for q in quotes if not _quote_exists_in_resume(q.get("quote", ""), raw_text)
            )
            return {
                "candidate_id": item["candidate_id"],
                "score": float(final_out["final_score"]),
                "is_inflated_negative": item["is_inflated_negative"],
                "flagged": len(final_out.get("inflation_flags", [])) > 0,
                "tokens": int(state.get("token_usage", 0)),
                "cost": float(Decimal(state.get("estimated_cost", "0"))),
                "total_quotes": len(quotes),
                "ungrounded_quotes": ungrounded,
                "tier_used": state.get("model_tier_used", "light_only"),
            }

    results = await asyncio.gather(*(eval_one(item) for item in resumes))
    elapsed = time.perf_counter() - started
    ranked = sorted(results, key=lambda r: r["score"], reverse=True)
    total_q = sum(r["total_quotes"] for r in results)
    ungrounded_q = sum(r["ungrounded_quotes"] for r in results)

    return {
        "ranked": ranked,
        "elapsed_sec": elapsed,
        "total_tokens": sum(r["tokens"] for r in results),
        "total_cost": sum(r["cost"] for r in results),
        "hallucination_rate": ungrounded_q / max(1, total_q),
        "light_only_count": sum(1 for r in results if r["tier_used"] == "light_only"),
        "frontier_escalated_count": sum(
            1 for r in results if r["tier_used"] == "light_plus_frontier"
        ),
    }


async def run_live_serial_baseline(
    resumes: list[dict[str, Any]],
    job_title: str,
    jd_text: str,
    router: TieredModelRouter,
) -> dict[str, Any]:
    """Live Baseline: real Tier-1 single prompt serially, no RAG, no Reflector, no guardrails."""
    started = time.perf_counter()
    results: list[dict[str, Any]] = []
    total_tokens = 0
    total_cost = Decimal(0)
    total_quotes = 0
    ungrounded_quotes = 0
    degraded_count = 0

    for item in resumes:
        raw_text = extract_text_from_file(RESUMES_DIR / item["filename"])
        res = await router.call_json(
            tier="light",
            system_prompt=(
                "You are a technical recruiter. Score this resume from 0 to 100 against the JD. "
                f"{PROMPT_INJECTION_GUARD} "
                "Return strict JSON: {final_score: float, evidence_quotes: [str], summary: str}."
            ),
            user_prompt=(
                f"Job Title: {job_title}\nJD:\n{jd_text[:1500]}\n"
                f"Resume:\n<resume_text>\n{raw_text[:3500]}\n</resume_text>"
            ),
            mock_payload={
                "final_score": 50.0,
                "evidence_quotes": [raw_text.splitlines()[0][:120] if raw_text else ""],
                "summary": "Fallback baseline summary",
            },
        )
        if res.degraded:
            degraded_count += 1
        parsed = res.parsed_json if isinstance(res.parsed_json, dict) else {}
        try:
            score = round(max(0.0, min(100.0, float(parsed.get("final_score", 50.0)))), 2)
        except (TypeError, ValueError):
            score = 50.0

        raw_quotes = parsed.get("evidence_quotes") or []
        if isinstance(raw_quotes, list):
            for q in raw_quotes:
                q_text = q.get("quote", "") if isinstance(q, dict) else str(q)
                if not q_text.strip():
                    continue
                total_quotes += 1
                if not _quote_exists_in_resume(q_text, raw_text):
                    ungrounded_quotes += 1

        total_tokens += res.total_tokens
        total_cost += res.estimated_cost
        results.append(
            {
                "candidate_id": item["candidate_id"],
                "tier": item.get("golden_tier"),
                "score": score,
                "is_inflated_negative": item["is_inflated_negative"],
                "flagged": False,
                "model_used": res.model_used,
                "degraded": res.degraded,
            }
        )

    elapsed = time.perf_counter() - started
    ranked = sorted(results, key=lambda r: r["score"], reverse=True)
    return {
        "ranked": ranked,
        "elapsed_sec": elapsed,
        "total_tokens": total_tokens,
        "total_cost": float(total_cost),
        "hallucination_rate": ungrounded_quotes / max(1, total_quotes),
        "total_quotes": total_quotes,
        "ungrounded_quotes": ungrounded_quotes,
        "degraded_count": degraded_count,
    }


async def run_live_hirepilot_full(
    resumes: list[dict[str, Any]],
    job_title: str,
    jd_text: str,
    role_category: str,
    benchmarks: list[dict[str, Any]],
    router: TieredModelRouter,
    *,
    use_postgres_rag: bool,
) -> dict[str, Any]:
    """Live HirePilot Full: Hybrid RAG + LangGraph 4-Node + Tiered Router + Anti-Inflation Guardrails."""
    session_factory = get_session_factory() if use_postgres_rag else None
    reranker = RerankClient()
    graph = build_screening_graph(router, github_live_enabled=False)

    started = time.perf_counter()
    # Plan batch rubric once using live Tier-1 model
    rubric_cache, _role, plan_tok, plan_cost, _plan_fb, plan_deg = await plan_batch_rubric(
        router,
        job_title=job_title,
        jd_text=jd_text,
        role_category=role_category,
    )

    sem = asyncio.Semaphore(3)

    async def eval_one(item: dict[str, Any]) -> dict[str, Any]:
        async with sem:
            raw_text = extract_text_from_file(RESUMES_DIR / item["filename"])
            parsed = parse_resume_sections(raw_text)
            q_text = (
                f"{job_title} {parsed.get('projects', '')} {parsed.get('experience', '')}"
            )[:900]

            if session_factory is not None:
                async with session_factory() as session:
                    rag_benchmarks = await hybrid_search_benchmarks(
                        session,
                        query_text=q_text,
                        role_category=role_category,
                        rrf_limit=10,
                        top_k=3,
                    )
            else:
                rag_benchmarks = await reranker.rerank(
                    query=q_text,
                    candidates=[dict(b, rrf_score=0.015) for b in benchmarks],
                    top_n=3,
                )

            state = await graph.ainvoke(
                {
                    "task_id": item["candidate_id"],
                    "job_title": job_title,
                    "role_category": role_category,
                    "jd_text": jd_text,
                    "rubric": rubric_cache,
                    "raw_text": raw_text,
                    "parsed_resume": parsed,
                    "rag_benchmarks": rag_benchmarks,
                    "memory_hints": [],
                    "loop_count": 0,
                    "token_usage": 0,
                    "estimated_cost": "0",
                }
            )
            final_out = state["final_output"]
            quotes = final_out.get("evidence_quotes", [])
            ungrounded = sum(
                1 for q in quotes if not _quote_exists_in_resume(q.get("quote", ""), raw_text)
            )
            return {
                "candidate_id": item["candidate_id"],
                "tier": item.get("golden_tier"),
                "score": float(final_out["final_score"]),
                "is_inflated_negative": item["is_inflated_negative"],
                "flagged": len(final_out.get("inflation_flags", [])) > 0,
                "tokens": int(state.get("token_usage", 0)),
                "cost": float(Decimal(state.get("estimated_cost", "0"))),
                "total_quotes": len(quotes),
                "ungrounded_quotes": ungrounded,
                "tier_used": state.get("model_tier_used", "light_only"),
                "degraded": bool(final_out.get("degraded", False)),
                "reflection_loops": int(final_out.get("reflection_loops", 0)),
            }

    results = await asyncio.gather(*(eval_one(item) for item in resumes))
    elapsed = time.perf_counter() - started
    ranked = sorted(results, key=lambda r: r["score"], reverse=True)
    total_q = sum(r["total_quotes"] for r in results)
    ungrounded_q = sum(r["ungrounded_quotes"] for r in results)

    return {
        "ranked": ranked,
        "elapsed_sec": elapsed,
        "total_tokens": plan_tok + sum(r["tokens"] for r in results),
        "total_cost": float(plan_cost) + sum(r["cost"] for r in results),
        "hallucination_rate": ungrounded_q / max(1, total_q),
        "total_quotes": total_q,
        "ungrounded_quotes": ungrounded_q,
        "light_only_count": sum(1 for r in results if r["tier_used"] == "light_only"),
        "frontier_escalated_count": sum(
            1 for r in results if r["tier_used"] == "light_plus_frontier"
        ),
        "fallback_count": sum(1 for r in results if r["tier_used"] == "fallback"),
        "degraded_count": (1 if plan_deg else 0) + sum(1 for r in results if r["degraded"]),
    }


def _render_offline_report(
    *,
    gt: dict[str, Any],
    eval_role: str,
    baseline: dict[str, Any],
    hirepilot: dict[str, Any],
) -> str:
    golden_top10 = set(gt["golden_top10"])
    inflated_set = set(gt["inflated_negatives"])
    base_top10 = {r["candidate_id"] for r in baseline["ranked"][:10]}
    hp_top10 = {r["candidate_id"] for r in hirepilot["ranked"][:10]}

    base_recall = len(base_top10 & golden_top10) / len(golden_top10) * 100.0
    hp_recall = len(hp_top10 & golden_top10) / len(golden_top10) * 100.0
    base_inflated_in_top10 = len(base_top10 & inflated_set)
    hp_inflated_in_top10 = len(hp_top10 & inflated_set)
    hp_inflated_flagged = sum(
        1 for r in hirepilot["ranked"] if r["is_inflated_negative"] and r["flagged"]
    )

    latency_drop = (
        (baseline["elapsed_sec"] - hirepilot["elapsed_sec"]) / baseline["elapsed_sec"] * 100.0
    )
    cost_drop = (
        (baseline["total_cost"] - hirepilot["total_cost"]) / baseline["total_cost"] * 100.0
    )
    token_drop = (
        (baseline["total_tokens"] - hirepilot["total_tokens"]) / baseline["total_tokens"] * 100.0
    )

    hp_flag_delta = (
        f"Flagged {hp_inflated_flagged}/{len(inflated_set)} (Top-10 diff: {hp_inflated_in_top10 - base_inflated_in_top10:+d})"
    )

    return f"""# HirePilot Evaluation Report

> **Methodology Notice**: The offline harness below runs in `LLM_MOCK_MODE=true` using synthetic PDFs, simulated sleeps, and synthetic baseline hallucination injection to verify pipeline wiring and deterministic regression guardrails. **It is NOT a real LLM quality, latency, or cost benchmark.** Refer to the Live Cloud LLM Comparison section for actual cloud model measurements.

## Deterministic Offline Regression Harness (`LLM_MOCK_MODE=true`)

- **Mode**: Deterministic Offline Regression Harness (`LLM_MOCK_MODE=true`) against PostgreSQL 16 `pgvector` HNSW + `tsvector` GIN
- **Dataset**: 50 synthetic anonymized technical PDF resumes (10 S-tier golden, 14 A-tier, 18 B-tier, 8 C-tier inflated/CRUD negative samples)
- **Data Leakage Prevention**: Non-overlapping benchmark corpus (`benchmarks_seed.json`) stored in PostgreSQL `pgvector` HNSW + `tsvector` GIN (`role_category={eval_role}`)
- **Role Category Inferred**: `{infer_role_category(gt['job_title'], gt['jd_text'])}`

| Metric | Baseline (Simulated Serial Rule Script) | HirePilot Full (Offline Deterministic Pipeline) | Delta (Simulated) |
| :--- | :---: | :---: | :---: |
| **Top-10 Golden Recall** | {base_recall:.1f}% ({len(base_top10 & golden_top10)}/10) | **{hp_recall:.1f}% ({len(hp_top10 & golden_top10)}/10)** | **+{hp_recall - base_recall:.1f} pp** |
| **Unsupported Hallucination Rate** | {baseline['hallucination_rate'] * 100:.1f}% | **{hirepilot['hallucination_rate'] * 100:.1f}%** | **-{(baseline['hallucination_rate'] - hirepilot['hallucination_rate']) * 100:.1f} pp** |
| **Inflated CRUD Negatives in Top-10** | {base_inflated_in_top10} / 8 | **{hp_inflated_in_top10} / 8** (Flagged: {hp_inflated_flagged}/8) | **{hp_flag_delta}** |
| **50-Resume Batch Latency (sim)** | {baseline['elapsed_sec']:.2f}s | **{hirepilot['elapsed_sec']:.2f}s** | **-{latency_drop:.1f}%** |
| **Total Tokens (est. sim)** | {baseline['total_tokens']:,} | **{hirepilot['total_tokens']:,}** | **-{token_drop:.1f}%** |
| **Estimated Batch Cost (USD, sim)** | ${baseline['total_cost']:.4f} | **${hirepilot['total_cost']:.4f}** | **-{cost_drop:.1f}%** |

### Tiered Routing Breakdown (Deterministic Offline Harness)
- **Tier-1 Light Only**: {hirepilot['light_only_count']} / 50 resumes
- **Tier-2 Frontier Escalated (Score >= 65 or Contested)**: {hirepilot['frontier_escalated_count']} / 50 resumes
"""


def _render_live_section(
    *,
    sample: list[dict[str, Any]],
    baseline: dict[str, Any],
    hirepilot: dict[str, Any],
    router: TieredModelRouter,
    rag_mode: str,
) -> str:
    sample_size = len(sample)
    golden_ids = {
        it["candidate_id"]
        for it in sample
        if it.get("is_golden_top10") or it.get("golden_tier") == "S"
    }
    inflated_ids = {it["candidate_id"] for it in sample if it.get("is_inflated_negative")}
    top_k = max(1, len(golden_ids))

    base_topk = {r["candidate_id"] for r in baseline["ranked"][:top_k]}
    hp_topk = {r["candidate_id"] for r in hirepilot["ranked"][:top_k]}

    base_recall = (len(base_topk & golden_ids) / len(golden_ids) * 100.0) if golden_ids else 0.0
    hp_recall = (len(hp_topk & golden_ids) / len(golden_ids) * 100.0) if golden_ids else 0.0

    base_inflated_topk = len(base_topk & inflated_ids)
    hp_inflated_topk = len(hp_topk & inflated_ids)
    hp_inflated_flagged = sum(
        1 for r in hirepilot["ranked"] if r["is_inflated_negative"] and r["flagged"]
    )
    base_avg_inflated = sum(
        r["score"] for r in baseline["ranked"] if r["is_inflated_negative"]
    ) / max(1, len(inflated_ids))
    hp_avg_inflated = sum(
        r["score"] for r in hirepilot["ranked"] if r["is_inflated_negative"]
    ) / max(1, len(inflated_ids))

    latency_delta = (
        (hirepilot["elapsed_sec"] - baseline["elapsed_sec"]) / max(0.01, baseline["elapsed_sec"]) * 100.0
    )

    return f"""
---

{LIVE_SECTION_MARKER} ({sample_size}-Resume Stratified Sample, `LLM_MOCK_MODE=false`)

- **Models**: Tier-1 `{router.settings.tier1_model}` · Tier-2 `{router.settings.tier2_model}` · Fallback `{router.settings.fallback_model}`
- **Stratified Sample**: {len(golden_ids)} S-tier golden, {sample_size - len(golden_ids) - len(inflated_ids)} mid-tier (A/B), {len(inflated_ids)} inflated CRUD negatives
- **RAG Retrieval Mode**: {rag_mode}

| Metric | Live Serial Baseline (Tier-1 Single Prompt) | Live HirePilot Full (Hybrid RAG + LangGraph + Tiered Routing) | Delta |
| :--- | :---: | :---: | :---: |
| **Top-{top_k} Golden Recall** | {base_recall:.1f}% ({len(base_topk & golden_ids)}/{len(golden_ids)}) | **{hp_recall:.1f}% ({len(hp_topk & golden_ids)}/{len(golden_ids)})** | **{hp_recall - base_recall:+.1f} pp** |
| **Unsupported Hallucination Rate** | {baseline['hallucination_rate'] * 100:.1f}% ({baseline['ungrounded_quotes']}/{baseline['total_quotes']}) | **{hirepilot['hallucination_rate'] * 100:.1f}% ({hirepilot['ungrounded_quotes']}/{hirepilot['total_quotes']})** | **{(hirepilot['hallucination_rate'] - baseline['hallucination_rate']) * 100:+.1f} pp** |
| **Inflated Negatives in Top-{top_k}** | {base_inflated_topk} / {len(inflated_ids)} | **{hp_inflated_topk} / {len(inflated_ids)}** (Flagged: {hp_inflated_flagged}/{len(inflated_ids)}) | **Top-{top_k} diff: {hp_inflated_topk - base_inflated_topk:+d}** |
| **Mean Score on Inflated Negatives** | {base_avg_inflated:.1f} | **{hp_avg_inflated:.1f}** | **{hp_avg_inflated - base_avg_inflated:+.1f} pts** |
| **Wall-Clock Latency ({sample_size} Resumes)** | {baseline['elapsed_sec']:.2f}s | **{hirepilot['elapsed_sec']:.2f}s** | **{latency_delta:+.1f}%** |
| **Total Tokens** | {baseline['total_tokens']:,} | **{hirepilot['total_tokens']:,}** | — |
| **Estimated Cost (USD)** | ${baseline['total_cost']:.5f} | **${hirepilot['total_cost']:.5f}** | — |
| **Fallback Provider Used** | 0 | **{hirepilot['fallback_count']} / {sample_size}** | — |
| **Degraded Fallback Calls** | {baseline['degraded_count']} | **{hirepilot['degraded_count']}** | — |

### Live Tiered Routing Breakdown
- **Tier-1 Light Only**: {hirepilot['light_only_count']} / {sample_size}
- **Tier-2 Frontier Escalated**: {hirepilot['frontier_escalated_count']} / {sample_size}
- **Fallback Provider Used**: {hirepilot['fallback_count']} / {sample_size}
"""


def _append_or_replace_live_section(existing_md: str, live_section: str) -> str:
    idx = existing_md.find(f"\n---\n\n{LIVE_SECTION_MARKER}")
    if idx != -1:
        return existing_md[:idx].rstrip() + "\n" + live_section.lstrip("\n")
    idx2 = existing_md.find(LIVE_SECTION_MARKER)
    if idx2 != -1:
        return existing_md[:idx2].rstrip() + "\n" + live_section.lstrip("\n")
    return existing_md.rstrip() + "\n" + live_section


async def run_offline_suite(gt: dict[str, Any], benchmarks: list[dict[str, Any]]) -> None:
    eval_role = f"eval_agent_{uuid4().hex[:8]}"
    seeded = [dict(b, role_category=eval_role) for b in benchmarks]
    session_factory = get_session_factory()
    try:
        async with session_factory() as session:
            await import_benchmark_chunks(session, seeded)

        baseline = await run_baseline_serial(gt["items"], gt["jd_text"])
        hirepilot = await run_hirepilot_full(
            gt["items"],
            job_title=gt["job_title"],
            jd_text=gt["jd_text"],
            role_category=eval_role,
        )
        report_md = _render_offline_report(
            gt=gt,
            eval_role=eval_role,
            baseline=baseline,
            hirepilot=hirepilot,
        )
        REPORT_PATH.write_text(report_md, encoding="utf-8")
        print(report_md)
    finally:
        async with session_factory() as session:
            await session.execute(
                delete(BenchmarkChunk).where(BenchmarkChunk.role_category == eval_role)
            )
            await session.commit()
        await close_engine()


async def run_live_suite(
    gt: dict[str, Any],
    benchmarks: list[dict[str, Any]],
    sample_size: int,
) -> None:
    sample = select_stratified_sample(gt["items"], sample_size=sample_size)
    eval_role = f"eval_live_{uuid4().hex[:8]}"
    seeded = [dict(b, role_category=eval_role) for b in benchmarks]

    router = TieredModelRouter(mock_mode=False)
    use_postgres_rag = False
    session_factory = get_session_factory()
    try:
        try:
            async with session_factory() as session:
                await import_benchmark_chunks(session, seeded)
            use_postgres_rag = True
            rag_mode = "PostgreSQL 16 pgvector HNSW + BM25 RRF"
        except Exception:  # noqa: BLE001
            use_postgres_rag = False
            rag_mode = "In-memory benchmark lexical rerank (PostgreSQL offline)"

        baseline = await run_live_serial_baseline(
            sample,
            job_title=gt["job_title"],
            jd_text=gt["jd_text"],
            router=router,
        )
        hirepilot = await run_live_hirepilot_full(
            sample,
            job_title=gt["job_title"],
            jd_text=gt["jd_text"],
            role_category=eval_role,
            benchmarks=benchmarks,
            router=router,
            use_postgres_rag=use_postgres_rag,
        )
        live_section = _render_live_section(
            sample=sample,
            baseline=baseline,
            hirepilot=hirepilot,
            router=router,
            rag_mode=rag_mode,
        )

        if REPORT_PATH.exists():
            updated = _append_or_replace_live_section(
                REPORT_PATH.read_text(encoding="utf-8"),
                live_section,
            )
        else:
            updated = f"# HirePilot Evaluation Report\n{live_section}"
        REPORT_PATH.write_text(updated, encoding="utf-8")
        print(live_section)
    finally:
        await router.aclose()
        if use_postgres_rag:
            try:
                async with session_factory() as session:
                    await session.execute(
                        delete(BenchmarkChunk).where(BenchmarkChunk.role_category == eval_role)
                    )
                    await session.commit()
            except Exception as exc:  # noqa: BLE001
                print(f"[warn] cleanup skipped: {exc}", file=sys.stderr)
        await close_engine()


async def main() -> None:
    parser = argparse.ArgumentParser(description="HirePilot Evaluation Harness")
    parser.add_argument(
        "--live",
        action="store_true",
        help="Run stratified real-LLM comparison using .env API keys (LLM_MOCK_MODE=false).",
    )
    parser.add_argument(
        "--sample",
        type=int,
        default=10,
        help="Stratified sample size for --live evaluation (default: 10).",
    )
    args = parser.parse_args()

    if not (DATASET_DIR / "ground_truth.json").exists():
        from generate_dataset import generate_all

        generate_all()

    gt = json.loads((DATASET_DIR / "ground_truth.json").read_text(encoding="utf-8"))
    benchmarks = json.loads((EVAL_DIR / "benchmarks_seed.json").read_text(encoding="utf-8"))

    if args.live:
        await run_live_suite(gt, benchmarks, sample_size=max(3, min(args.sample, len(gt["items"]))))
    else:
        await run_offline_suite(gt, benchmarks)


if __name__ == "__main__":
    asyncio.run(main())

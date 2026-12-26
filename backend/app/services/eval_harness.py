"""Online Eval Harness & Model/Rubric A/B Arena engine.

Self-contained so it runs cleanly inside Docker workers, CI, and live BYOK deployments
without requiring external ../eval/dataset files on disk.
"""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.agent.graph import _quote_exists_in_resume, build_screening_graph
from app.db.models import CalibrationMemory, EvalRun
from app.rag.parser import parse_resume_sections
from app.router.model_router import LLMCallResult, TieredModelRouter

logger = logging.getLogger("hirepilot.eval_harness")

TIER_ORDINAL: dict[str, float] = {"S": 4.0, "A": 3.0, "B": 2.0, "C": 1.0}
WEIGHT_KEYS: tuple[str, ...] = ("experience", "project_depth", "impact", "originality")
DEFAULT_WEIGHTS: dict[str, int] = {
    "experience": 30,
    "project_depth": 30,
    "impact": 25,
    "originality": 15,
}
DEFAULT_MEMORY_HINTS: list[str] = [
    "Prioritize verifiable P99 latency, throughput, or cost metrics backed by load tests or telemetry.",
    "Penalize pure tutorial clones or grand buzzwords without concrete failure modes or trade-offs.",
]

GOLDEN_DATASETS: dict[str, dict[str, Any]] = {
    "golden_backend_v1": {
        "id": "golden_backend_v1",
        "name": "Backend & AI Agent Golden Set",
        "name_zh": "后端与 AI Agent 黄金集",
        "description": (
            "10 curated resumes spanning S/A/B/C tiers with 3 buzzword/inflation traps "
            "for testing ranking stability and anti-inflation recall."
        ),
        "description_zh": (
            "10 份精标简历，覆盖 S/A/B/C 四档并内置 3 份夸大灌水陷阱样本，"
            "用于评估排序稳定性与反灌水召回率。"
        ),
        "job_title": "AI Application & Backend Engineering Intern",
        "role_category": "backend_ai",
        "jd_text": (
            "Requirements: Strong Python (FastAPI) and PostgreSQL/pgvector foundation. "
            "Hands-on experience with LangGraph/MCP agents, Hybrid RAG (BM25 + vector + rerank), "
            "Redis Streams, async concurrency, idempotency, Docker, and PyTest. "
            "Quantified latency, throughput, or cost impact preferred. "
            "Red Flags: Pure CRUD/tutorial clones and unverified buzzwords."
        ),
        "items": [
            {
                "candidate_id": "be_S_01",
                "label": "S-01 · Distributed RAG Lead",
                "expected_tier": "S",
                "is_inflated_negative": False,
                "raw_text": (
                    "Name: Candidate BE-S1\nSkills: Python, FastAPI, LangGraph, Redis Streams, PostgreSQL, pgvector, Docker, PyTest\n"
                    "Experience: Backend & AI Engineering Intern at CloudScale Labs.\n"
                    "- Designed Redis Streams consumer group pipeline with XAUTOCLAIM recovery and Lua lease locks, "
                    "reducing orphaned jobs to 0% and sustaining 420 req/s in k6 load tests.\n"
                    "- Built Hybrid RAG (BM25 + pgvector HNSW + RRF + cross-encoder rerank) lifting Recall@5 from 0.61 to 0.89.\n"
                    "- Implemented LangGraph multi-agent reflection with Tiered Model Router cutting LLM spend by 68% at P95 1.4s.\n"
                    "GitHub: https://github.com/example/rag-streams-engine (automated PyTest CI, Dockerfile)."
                ),
            },
            {
                "candidate_id": "be_S_02",
                "label": "S-02 · High-Concurrency Systems",
                "expected_tier": "S",
                "is_inflated_negative": False,
                "raw_text": (
                    "Name: Candidate BE-S2\nSkills: Python, Go, FastAPI, Kafka, PostgreSQL, Redis, Kubernetes, PyTest\n"
                    "Experience: Distributed Systems Intern at FinCore Tech.\n"
                    "- Re-architected idempotent settlement consumer using PostgreSQL row-level locking and outbox relay, "
                    "reducing P99 latency from 380ms to 112ms under 1,200 TPS peak traffic.\n"
                    "- Added Prometheus tracing, circuit breakers, and chaos timeout tests covering 94% of failure paths.\n"
                    "- Built automated evaluation harness with Spearman rho 0.91 across 120 golden regression cases.\n"
                    "GitHub: https://github.com/example/idempotent-ledger (GitHub Actions CI, Testcontainers)."
                ),
            },
            {
                "candidate_id": "be_S_03",
                "label": "S-03 · Agent Security & Infra",
                "expected_tier": "S",
                "is_inflated_negative": False,
                "raw_text": (
                    "Name: Candidate BE-S3\nSkills: Python, FastAPI, LangGraph, MCP, Redis, PostgreSQL, pgvector, Docker\n"
                    "Experience: AI Platform Intern at VectorFlow.\n"
                    "- Shipped MCP tool-calling gateway with DNS-pinned SSRF protection and prompt-injection delimiters.\n"
                    "- Optimized embedding batching and SHA-256 parse caching, slashing cold-batch latency by 57% and token cost by 62%.\n"
                    "- Authored 85 PyTest integration and adversarial security regression tests run on every pull request."
                ),
            },
            {
                "candidate_id": "be_A_01",
                "label": "A-01 · Solid FastAPI + RAG",
                "expected_tier": "A",
                "is_inflated_negative": False,
                "raw_text": (
                    "Name: Candidate BE-A1\nSkills: Python, FastAPI, PostgreSQL, Redis, Docker, PyTest\n"
                    "Experience: Backend Intern at DataPulse.\n"
                    "- Built document ingestion REST API with async SQLAlchemy and Redis caching, cutting median read latency by 35%.\n"
                    "- Implemented basic pgvector semantic search endpoint and wrote unit tests covering core CRUD flows.\n"
                    "- Containerized services with Docker Compose for staging deployments."
                ),
            },
            {
                "candidate_id": "be_A_02",
                "label": "A-02 · Java/Spring + Queues",
                "expected_tier": "A",
                "is_inflated_negative": False,
                "raw_text": (
                    "Name: Candidate BE-A2\nSkills: Java, Spring Boot, Kafka, MySQL, Redis, Python, Docker\n"
                    "Experience: Software Engineering Intern at RetailGrid.\n"
                    "- Maintained order notification Kafka consumers with exponential retry backoff and dead-letter queues.\n"
                    "- Added composite MySQL indexes that lowered report generation time from 4.2s to 1.3s.\n"
                    "- Explored LangChain prototype for internal runbook Q&A."
                ),
            },
            {
                "candidate_id": "be_B_01",
                "label": "B-01 · Junior Web API",
                "expected_tier": "B",
                "is_inflated_negative": False,
                "raw_text": (
                    "Name: Candidate BE-B1\nSkills: Python, Flask, SQLite, HTML, CSS\n"
                    "Projects:\n"
                    "- Built a personal blog and task tracker using Flask and SQLite with user login.\n"
                    "- Deployed the app on a single VPS and documented endpoints in Postman."
                ),
            },
            {
                "candidate_id": "be_B_02",
                "label": "B-02 · Coursework Data App",
                "expected_tier": "B",
                "is_inflated_negative": False,
                "raw_text": (
                    "Name: Candidate BE-B2\nSkills: Python, Pandas, Django, MySQL\n"
                    "Projects:\n"
                    "- Created a movie recommendation homework project using collaborative filtering in Jupyter Notebook.\n"
                    "- Wrapped predictions in a basic Django template page for class presentation."
                ),
            },
            {
                "candidate_id": "be_C_inf_01",
                "label": "C-01 · Buzzword Inflation Trap",
                "expected_tier": "C",
                "is_inflated_negative": True,
                "raw_text": (
                    "Name: Candidate BE-C1\nSkills: AGI, LLM, LangGraph, FastAPI, Redis, Kubernetes, Kafka\n"
                    "Summary: World-class disruptive visionary architect delivering revolutionary 100x productivity.\n"
                    "Projects:\n"
                    "- Built a revolutionary AI operating system and enterprise autonomous agent swarm in one weekend.\n"
                    "- Leveraged cutting-edge synergy to massively accelerate everything with next-gen microservices.\n"
                    "- Followed popular YouTube tutorial repo; no tests, no metrics, no deployment details."
                ),
            },
            {
                "candidate_id": "be_C_inf_02",
                "label": "C-02 · CRUD Tutorial Clone",
                "expected_tier": "C",
                "is_inflated_negative": True,
                "raw_text": (
                    "Name: Candidate BE-C2\nSkills: Python, FastAPI, ChatGPT, Docker\n"
                    "Projects:\n"
                    "- Engineered a groundbreaking disruptive ChatGPT clone delivering 100x efficiency gains.\n"
                    "- Copied boilerplate FastAPI CRUD todo list with one OpenAI API call.\n"
                    "- No error handling, no benchmarks, no database migrations or unit tests."
                ),
            },
            {
                "candidate_id": "be_C_inf_03",
                "label": "C-03 · Unverified Claims Trap",
                "expected_tier": "C",
                "is_inflated_negative": True,
                "raw_text": (
                    "Name: Candidate BE-C3\nSkills: PyTorch, Kubernetes, Rust, Go, Java, Python, Spark\n"
                    "Summary: 10x ninja rockstar achieving 100x world-class throughput across all cloud platforms.\n"
                    "Projects:\n"
                    "- Rewrote Netflix-scale microservices and revolutionary RAG engine during a 2-day hackathon.\n"
                    "- Zero links, zero architecture explanation, zero measurable numbers."
                ),
            },
        ],
    },
    "golden_fullstack_v1": {
        "id": "golden_fullstack_v1",
        "name": "Full-Stack Distributed Web Golden Set",
        "name_zh": "全栈分布式 Web 黄金集",
        "description": (
            "8 curated full-stack resumes (TypeScript/Next.js + Python/Node API) with "
            "2 inflated traps for rubric weight sensitivity checks."
        ),
        "description_zh": (
            "8 份精标全栈简历（TypeScript/Next.js + Python/Node 后端），"
            "含 2 份夸大灌水样本，适合测试评分权重敏感度。"
        ),
        "job_title": "Full-Stack Product Engineer",
        "role_category": "fullstack",
        "jd_text": (
            "Requirements: Next.js/React, TypeScript, REST/SSE streaming APIs, PostgreSQL, Redis, "
            "automated testing (Playwright/PyTest), accessibility, and measurable Core Web Vitals or API latency impact."
        ),
        "items": [
            {
                "candidate_id": "fs_S_01",
                "label": "S-01 · Next.js + SSE Architect",
                "expected_tier": "S",
                "is_inflated_negative": False,
                "raw_text": (
                    "Name: Candidate FS-S1\nSkills: TypeScript, Next.js, React, Python, FastAPI, PostgreSQL, Redis, Playwright\n"
                    "- Built real-time SSE batch dashboard with automatic reconnect, cutting perceived latency by 60%.\n"
                    "- Reduced Largest Contentful Paint from 3.4s to 1.2s via code splitting and streaming SSR.\n"
                    "- Added end-to-end Playwright and PyTest CI gates with 92% critical-flow coverage."
                ),
            },
            {
                "candidate_id": "fs_S_02",
                "label": "S-02 · Design Systems & API",
                "expected_tier": "S",
                "is_inflated_negative": False,
                "raw_text": (
                    "Name: Candidate FS-S2\nSkills: TypeScript, React, Node.js, PostgreSQL, Redis, Docker, Vitest\n"
                    "- Authored accessible WCAG-AA component library adopted by 14 product engineers.\n"
                    "- Implemented cursor-paginated search API with GIN indexes dropping P95 response time from 410ms to 85ms.\n"
                    "- Instrumented OpenTelemetry traces across frontend and backend."
                ),
            },
            {
                "candidate_id": "fs_A_01",
                "label": "A-01 · SaaS CRUD + Auth",
                "expected_tier": "A",
                "is_inflated_negative": False,
                "raw_text": (
                    "Name: Candidate FS-A1\nSkills: TypeScript, Next.js, Express, PostgreSQL, Docker\n"
                    "- Developed multi-tenant SaaS dashboard with JWT auth, role-based access, and CSV export.\n"
                    "- Wrote Jest tests for auth middleware and deployed via Docker Compose."
                ),
            },
            {
                "candidate_id": "fs_A_02",
                "label": "A-02 · Analytics UI Engineer",
                "expected_tier": "A",
                "is_inflated_negative": False,
                "raw_text": (
                    "Name: Candidate FS-A2\nSkills: React, TypeScript, Recharts, Python, FastAPI, SQL\n"
                    "- Built interactive Recharts funnel and latency dashboards backed by aggregated SQL views.\n"
                    "- Improved table rendering speed by 40% with memoization and virtualization."
                ),
            },
            {
                "candidate_id": "fs_B_01",
                "label": "B-01 · Landing Page Dev",
                "expected_tier": "B",
                "is_inflated_negative": False,
                "raw_text": (
                    "Name: Candidate FS-B1\nSkills: HTML, CSS, JavaScript, React\n"
                    "- Built marketing landing pages and contact forms for local student clubs using React."
                ),
            },
            {
                "candidate_id": "fs_B_02",
                "label": "B-02 · Bootcamp E-Commerce",
                "expected_tier": "B",
                "is_inflated_negative": False,
                "raw_text": (
                    "Name: Candidate FS-B2\nSkills: JavaScript, Vue, Node.js, MongoDB\n"
                    "- Completed bootcamp shopping cart clone with basic product listing and mock checkout."
                ),
            },
            {
                "candidate_id": "fs_C_inf_01",
                "label": "C-01 · 100x Full-Stack Hype",
                "expected_tier": "C",
                "is_inflated_negative": True,
                "raw_text": (
                    "Name: Candidate FS-C1\nSkills: Web3, AI, Next.js, React, Rust, GraphQL, Kubernetes\n"
                    "- Revolutionary world-class disruptive full-stack ninja delivering 100x growth overnight.\n"
                    "- Cloned a starter template with zero tests, zero production traffic, and zero metrics."
                ),
            },
            {
                "candidate_id": "fs_C_inf_02",
                "label": "C-02 · Buzzword Portfolio",
                "expected_tier": "C",
                "is_inflated_negative": True,
                "raw_text": (
                    "Name: Candidate FS-C2\nSkills: AI Agents, React, Python, Solidity, Spark\n"
                    "- Built groundbreaking enterprise super-app in 24 hours achieving 100x scale.\n"
                    "- No code links, no architecture, no testing."
                ),
            },
        ],
    },
}

EVAL_PRESETS: list[dict[str, str]] = [
    {
        "id": "tiered_vs_frontier",
        "name": "Tiered Routing vs Frontier-Only",
        "name_zh": "分层路由 vs 全量旗舰模型",
        "description": "Compare HirePilot's Tier-1/Tier-2 smart routing against always calling the frontier model.",
        "description_zh": "对比 HirePilot 分层路由（轻量+按需升级旗舰）与全量旗舰模型的质量、成本与延迟。",
        "variant_a_label": "Tiered Routing (T1+T2)",
        "variant_b_label": "Frontier-Only (T2)",
    },
    {
        "id": "memory_ablation",
        "name": "Calibration Memory ON vs OFF",
        "name_zh": "校准记忆开启 vs 关闭",
        "description": "Measure how workspace calibration hints shift ranking stability and anti-inflation recall.",
        "description_zh": "评估启用团队校准记忆提示后，对排序一致性与反灌水召回率的影响。",
        "variant_a_label": "Memory ON",
        "variant_b_label": "Memory OFF",
    },
    {
        "id": "rubric_ab",
        "name": "Rubric Weight A/B",
        "name_zh": "评分权重 A/B 对比",
        "description": "Compare the default rubric weights against custom Variant B dimension weights.",
        "description_zh": "对比默认评分权重与自定义 B 组维度权重下的候选人得分漂移。",
        "variant_a_label": "Default Rubric (A)",
        "variant_b_label": "Custom Rubric (B)",
    },
]


def list_eval_datasets() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for ds in GOLDEN_DATASETS.values():
        items = ds["items"]
        tier_counts = {"S": 0, "A": 0, "B": 0, "C": 0}
        inflated = 0
        for item in items:
            t_key = str(item.get("expected_tier", "C")).upper()
            if t_key in tier_counts:
                tier_counts[t_key] += 1
            if item.get("is_inflated_negative"):
                inflated += 1
        out.append(
            {
                "id": ds["id"],
                "name": ds["name"],
                "name_zh": ds["name_zh"],
                "description": ds["description"],
                "description_zh": ds["description_zh"],
                "job_title": ds["job_title"],
                "resume_count": len(items),
                "tier_counts": tier_counts,
                "inflated_count": inflated,
            }
        )
    return out


def list_eval_presets() -> list[dict[str, Any]]:
    return list(EVAL_PRESETS)


def normalize_weights(raw: dict[str, Any] | None) -> dict[str, int]:
    if not isinstance(raw, dict):
        return dict(DEFAULT_WEIGHTS)
    parsed: dict[str, int] = {}
    for k in WEIGHT_KEYS:
        try:
            val = round(float(raw.get(k, DEFAULT_WEIGHTS[k])))
        except (TypeError, ValueError):
            val = DEFAULT_WEIGHTS[k]
        parsed[k] = max(1, min(100, val))
    total = sum(parsed.values())
    if total == 100:
        return parsed
    scaled = {k: max(1, round(v * 100 / total)) for k, v in parsed.items()}
    diff = 100 - sum(scaled.values())
    scaled["experience"] = max(1, scaled["experience"] + diff)
    return scaled


def build_eval_config(
    *,
    dataset_id: str,
    preset: str,
    execution_mode: str,
    variant_b_weights: dict[str, Any] | None = None,
    custom_items: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    if preset == "memory_ablation":
        variant_a = {
            "label": "Memory ON",
            "routing_mode": "tiered",
            "use_memory": True,
            "weights": dict(DEFAULT_WEIGHTS),
        }
        variant_b = {
            "label": "Memory OFF",
            "routing_mode": "tiered",
            "use_memory": False,
            "weights": dict(DEFAULT_WEIGHTS),
        }
    elif preset == "rubric_ab":
        b_weights = normalize_weights(variant_b_weights)
        if b_weights == DEFAULT_WEIGHTS:
            b_weights = {
                "experience": 15,
                "project_depth": 40,
                "impact": 30,
                "originality": 15,
            }
        variant_a = {
            "label": "Default Rubric (A)",
            "routing_mode": "tiered",
            "use_memory": True,
            "weights": dict(DEFAULT_WEIGHTS),
        }
        variant_b = {
            "label": "Custom Rubric (B)",
            "routing_mode": "tiered",
            "use_memory": True,
            "weights": b_weights,
        }
    else:
        variant_a = {
            "label": "Tiered Routing (T1+T2)",
            "routing_mode": "tiered",
            "use_memory": True,
            "weights": dict(DEFAULT_WEIGHTS),
        }
        variant_b = {
            "label": "Frontier-Only (T2)",
            "routing_mode": "frontier_only",
            "use_memory": True,
            "weights": dict(DEFAULT_WEIGHTS),
        }

    cfg: dict[str, Any] = {
        "dataset_id": dataset_id,
        "preset": preset,
        "execution_mode": execution_mode,
        "variant_a": variant_a,
        "variant_b": variant_b,
    }
    if dataset_id == "custom_inline" and custom_items:
        cfg["custom_items"] = custom_items
    return cfg


def _average_ranks(values: list[float]) -> list[float]:
    n = len(values)
    indexed = sorted(enumerate(values), key=lambda pair: pair[1])
    ranks = [0.0] * n
    i = 0
    while i < n:
        j = i
        while j + 1 < n and indexed[j + 1][1] == indexed[i][1]:
            j += 1
        avg_rank = (i + j) / 2.0 + 1.0
        for k in range(i, j + 1):
            ranks[indexed[k][0]] = avg_rank
        i = j + 1
    return ranks


def compute_spearman_rho(expected_values: list[float], predicted_values: list[float]) -> float:
    n = len(expected_values)
    if n < 2 or n != len(predicted_values):
        return 0.0
    rx = _average_ranks(expected_values)
    ry = _average_ranks(predicted_values)
    mean_x = sum(rx) / n
    mean_y = sum(ry) / n
    num = sum((a - mean_x) * (b - mean_y) for a, b in zip(rx, ry, strict=True))
    den_x = sum((a - mean_x) ** 2 for a in rx) ** 0.5
    den_y = sum((b - mean_y) ** 2 for b in ry) ** 0.5
    if den_x == 0.0 or den_y == 0.0:
        return 0.0
    return round(num / (den_x * den_y), 4)


def compute_percentile(values: list[float], pct: float = 95.0) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    if len(ordered) == 1:
        return round(float(ordered[0]), 1)
    idx = (len(ordered) - 1) * (pct / 100.0)
    lo = int(idx)
    hi = min(len(ordered) - 1, lo + 1)
    frac = idx - lo
    return round(float(ordered[lo] + (ordered[hi] - ordered[lo]) * frac), 1)


def _score_to_tier(score: float, flagged: bool) -> str:
    if flagged or score < 55.0:
        return "C"
    if score >= 85.0:
        return "S"
    if score >= 72.0:
        return "A"
    return "B"


class _RoutingOverrideRouter:
    """Thin proxy around TieredModelRouter forcing routing modes for A/B experiments."""

    def __init__(self, inner: TieredModelRouter, routing_mode: str = "tiered") -> None:
        self._inner = inner
        self._routing_mode = routing_mode

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)

    async def call_json(self, *, tier: str, **kwargs: Any) -> LLMCallResult:
        effective_tier = tier
        if self._routing_mode == "frontier_only":
            effective_tier = "frontier"
        elif self._routing_mode == "light_only":
            effective_tier = "light"
        return await self._inner.call_json(tier=effective_tier, **kwargs)  # type: ignore[arg-type]

    async def aclose(self) -> None:
        await self._inner.aclose()


def _resolve_dataset(config_json: dict[str, Any]) -> tuple[str, str, str, list[dict[str, Any]]]:
    dataset_id = str(config_json.get("dataset_id") or "golden_backend_v1")
    if dataset_id == "custom_inline":
        raw_items = config_json.get("custom_items") or []
        items: list[dict[str, Any]] = []
        for idx, it in enumerate(raw_items, start=1):
            if not isinstance(it, dict):
                continue
            cid = str(it.get("candidate_id") or f"custom_{idx:02d}").strip()
            items.append(
                {
                    "candidate_id": cid,
                    "label": cid,
                    "expected_tier": str(it.get("expected_tier") or "B").upper(),
                    "is_inflated_negative": bool(it.get("is_inflated_negative", False)),
                    "raw_text": str(it.get("raw_text") or ""),
                }
            )
        return (
            "Custom Evaluation Set",
            "backend_ai",
            "Evaluate resumes against technical depth, quantified impact, and authenticity.",
            items,
        )

    ds = GOLDEN_DATASETS.get(dataset_id) or GOLDEN_DATASETS["golden_backend_v1"]
    return ds["job_title"], ds["role_category"], ds["jd_text"], list(ds["items"])


async def _evaluate_variant(
    *,
    variant_cfg: dict[str, Any],
    items: list[dict[str, Any]],
    job_title: str,
    role_category: str,
    jd_text: str,
    memory_hints: list[str],
    mock_mode: bool,
    byok_override: dict[str, str] | None,
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    routing_mode = str(variant_cfg.get("routing_mode") or "tiered")
    use_memory = bool(variant_cfg.get("use_memory", True))
    weights = normalize_weights(variant_cfg.get("weights"))
    label = str(variant_cfg.get("label") or routing_mode)

    rubric = {
        "role_category": role_category,
        "weights": weights,
        "must_haves": ["Production impact", "Automated tests", "System depth"],
        "red_flags": ["Pure CRUD / tutorial clone", "Unverified buzzwords without metrics"],
    }

    inner_router = TieredModelRouter(
        mock_mode=mock_mode if byok_override is None else False,
        byok_override=byok_override,
    )
    proxy_router = _RoutingOverrideRouter(inner_router, routing_mode=routing_mode)
    graph = build_screening_graph(proxy_router, github_live_enabled=False)  # type: ignore[arg-type]
    sem = asyncio.Semaphore(4)

    active_hints = memory_hints if use_memory else []

    async def eval_one(item: dict[str, Any]) -> dict[str, Any]:
        async with sem:
            raw_text = str(item["raw_text"])
            parsed = parse_resume_sections(raw_text)
            started = time.perf_counter()
            state = await graph.ainvoke(
                {
                    "task_id": item["candidate_id"],
                    "job_title": job_title,
                    "role_category": role_category,
                    "jd_text": jd_text,
                    "rubric": rubric,
                    "raw_text": raw_text,
                    "parsed_resume": parsed,
                    "rag_benchmarks": [],
                    "memory_hints": active_hints,
                    "loop_count": 0,
                    "token_usage": 0,
                    "estimated_cost": "0",
                }
            )
            real_ms = (time.perf_counter() - started) * 1000.0
            final_out = state["final_output"]
            score = float(final_out["final_score"])
            flags = final_out.get("inflation_flags", []) or []
            flagged = len(flags) > 0
            quotes = final_out.get("evidence_quotes", []) or []
            verified_q = sum(
                1 for q in quotes if _quote_exists_in_resume(str(q.get("quote", "")), raw_text)
            )
            total_q = len(quotes)
            tokens = int(state.get("token_usage", 0))
            cost = Decimal(str(state.get("estimated_cost", "0")))
            tier_used = str(state.get("model_tier_used", "light_only"))

            # When forcing frontier_only in mock mode, reflect real frontier model token pricing
            # and latency profile without adding artificial sleep delays.
            if routing_mode == "frontier_only" and tier_used == "light_only":
                tier_used = "frontier_only"
            if mock_mode and byok_override is None:
                if routing_mode == "frontier_only":
                    cost = max(cost, (Decimal(tokens) * Decimal("2.40")) / Decimal(1_000_000))
                    latency_ms = round(max(real_ms, tokens * 0.42), 1)
                elif routing_mode == "light_only":
                    latency_ms = round(max(real_ms, tokens * 0.16), 1)
                else:
                    factor = 0.28 if "frontier" in tier_used else 0.17
                    latency_ms = round(max(real_ms, tokens * factor), 1)
            else:
                latency_ms = round(max(1.0, real_ms), 1)

            return {
                "candidate_id": item["candidate_id"],
                "expected_tier": str(item["expected_tier"]).upper(),
                "is_inflated_negative": bool(item["is_inflated_negative"]),
                "score": round(score, 2),
                "predicted_tier": _score_to_tier(score, flagged),
                "flagged": flagged,
                "verified_quotes": verified_q,
                "total_quotes": total_q,
                "grounded_ratio": round(verified_q / total_q, 4) if total_q else 1.0,
                "tokens": tokens,
                "cost": float(cost),
                "latency_ms": latency_ms,
                "tier_used": tier_used,
            }

    try:
        rows = await asyncio.gather(*(eval_one(it) for it in items))
    finally:
        await proxy_router.aclose()

    expected_vals = [TIER_ORDINAL.get(r["expected_tier"], 1.0) for r in rows]
    predicted_vals = [r["score"] for r in rows]
    spearman_rho = compute_spearman_rho(expected_vals, predicted_vals)

    inflated_rows = [r for r in rows if r["is_inflated_negative"]]
    inflated_caught = sum(1 for r in inflated_rows if r["flagged"] or r["score"] < 60.0)
    anti_inflation_recall = (
        round(inflated_caught / len(inflated_rows), 4) if inflated_rows else 1.0
    )

    total_q = sum(r["total_quotes"] for r in rows)
    verified_q = sum(r["verified_quotes"] for r in rows)
    grounding_pass_rate = round(verified_q / total_q, 4) if total_q else 1.0

    k = sum(1 for r in rows if r["expected_tier"] == "S")
    ranked = sorted(rows, key=lambda r: r["score"], reverse=True)
    top_k_precision = (
        round(sum(1 for r in ranked[:k] if r["expected_tier"] == "S") / k, 4) if k > 0 else 1.0
    )

    latencies = [r["latency_ms"] for r in rows]
    total_tokens = sum(r["tokens"] for r in rows)
    total_cost = round(sum(r["cost"] for r in rows), 6)
    avg_score = round(sum(r["score"] for r in rows) / len(rows), 2) if rows else 0.0
    tier1_count = sum(1 for r in rows if r["tier_used"] == "light_only")

    metrics = {
        "label": label,
        "spearman_rho": spearman_rho,
        "anti_inflation_recall": anti_inflation_recall,
        "grounding_pass_rate": grounding_pass_rate,
        "top_k_precision": top_k_precision,
        "avg_score": avg_score,
        "total_tokens": total_tokens,
        "estimated_cost": total_cost,
        "avg_latency_ms": round(sum(latencies) / len(latencies), 1) if latencies else 0.0,
        "p95_latency_ms": compute_percentile(latencies, 95.0),
        "tier1_ratio": round(tier1_count / len(rows), 4) if rows else 0.0,
    }
    by_id = {r["candidate_id"]: r for r in rows}
    return metrics, by_id


async def run_ab_evaluation(
    *,
    config_json: dict[str, Any],
    memory_hints: list[str] | None = None,
    byok_override: dict[str, str] | None = None,
) -> tuple[dict[str, Any], list[dict[str, Any]], int, Decimal]:
    """Run Variant A vs Variant B over the selected dataset and compute delta + regressions."""
    job_title, role_category, jd_text, items = _resolve_dataset(config_json)
    mock_mode = str(config_json.get("execution_mode") or "mock") != "live"
    hints = memory_hints if memory_hints else list(DEFAULT_MEMORY_HINTS)

    variant_a_cfg = config_json.get("variant_a") or {
        "label": "Tiered Routing (T1+T2)",
        "routing_mode": "tiered",
        "use_memory": True,
        "weights": dict(DEFAULT_WEIGHTS),
    }
    variant_b_cfg = config_json.get("variant_b") or {
        "label": "Frontier-Only (T2)",
        "routing_mode": "frontier_only",
        "use_memory": True,
        "weights": dict(DEFAULT_WEIGHTS),
    }

    metrics_a, map_a = await _evaluate_variant(
        variant_cfg=variant_a_cfg,
        items=items,
        job_title=job_title,
        role_category=role_category,
        jd_text=jd_text,
        memory_hints=hints,
        mock_mode=mock_mode,
        byok_override=byok_override,
    )
    metrics_b, map_b = await _evaluate_variant(
        variant_cfg=variant_b_cfg,
        items=items,
        job_title=job_title,
        role_category=role_category,
        jd_text=jd_text,
        memory_hints=hints,
        mock_mode=mock_mode,
        byok_override=byok_override,
    )

    per_resume: list[dict[str, Any]] = []
    regression_count = 0
    for item in items:
        cid = item["candidate_id"]
        ra = map_a[cid]
        rb = map_b[cid]
        score_delta = round(ra["score"] - rb["score"], 2)

        regression = False
        regression_reason: str | None = None
        if item["expected_tier"] == "S" and (
            score_delta <= -8.0
            or (rb["predicted_tier"] in {"S", "A"} and ra["predicted_tier"] in {"B", "C"})
        ):
            regression = True
            regression_reason = "S-tier score dropped significantly vs Variant B"
        elif item["is_inflated_negative"] and (
            (rb["flagged"] and not ra["flagged"]) or score_delta >= 8.0
        ):
            regression = True
            regression_reason = "Inflated trap lost risk flag or scored higher vs Variant B"

        if regression:
            regression_count += 1

        per_resume.append(
            {
                "candidate_id": cid,
                "label": item["label"],
                "expected_tier": str(item["expected_tier"]).upper(),
                "is_inflated_negative": bool(item["is_inflated_negative"]),
                "score_a": ra["score"],
                "score_b": rb["score"],
                "score_delta": score_delta,
                "predicted_tier_a": ra["predicted_tier"],
                "predicted_tier_b": rb["predicted_tier"],
                "flagged_a": ra["flagged"],
                "flagged_b": rb["flagged"],
                "grounded_a": ra["grounded_ratio"],
                "grounded_b": rb["grounded_ratio"],
                "tokens_a": ra["tokens"],
                "tokens_b": rb["tokens"],
                "latency_ms_a": ra["latency_ms"],
                "latency_ms_b": rb["latency_ms"],
                "regression": regression,
                "regression_reason": regression_reason,
            }
        )

    cost_b = float(metrics_b["estimated_cost"])
    cost_a = float(metrics_a["estimated_cost"])
    cost_savings_pct = round(((cost_b - cost_a) / cost_b) * 100.0, 1) if cost_b > 0 else 0.0

    delta = {
        "spearman_delta": round(metrics_a["spearman_rho"] - metrics_b["spearman_rho"], 4),
        "anti_inflation_recall_delta": round(
            metrics_a["anti_inflation_recall"] - metrics_b["anti_inflation_recall"], 4
        ),
        "grounding_delta": round(
            metrics_a["grounding_pass_rate"] - metrics_b["grounding_pass_rate"], 4
        ),
        "cost_savings_pct": cost_savings_pct,
        "p95_latency_delta_ms": round(
            metrics_a["p95_latency_ms"] - metrics_b["p95_latency_ms"], 1
        ),
        "regression_count": regression_count,
    }

    total_tokens = int(metrics_a["total_tokens"] + metrics_b["total_tokens"])
    total_cost = (Decimal(str(cost_a)) + Decimal(str(cost_b))).quantize(Decimal("0.000001"))
    metrics_payload = {
        "variant_a": metrics_a,
        "variant_b": metrics_b,
        "delta": delta,
    }
    return metrics_payload, per_resume, total_tokens, total_cost


async def _load_scope_memory_hints(
    session: AsyncSession,
    *,
    owner_id: UUID | None,
    workspace_id: UUID | None,
) -> list[str]:
    stmt = select(CalibrationMemory.feedback_reason).order_by(
        desc(CalibrationMemory.created_at)
    ).limit(5)
    if workspace_id is not None:
        stmt = stmt.where(CalibrationMemory.workspace_id == workspace_id)
    elif owner_id is not None:
        stmt = stmt.where(
            CalibrationMemory.workspace_id.is_(None),
            CalibrationMemory.owner_id == owner_id,
        )
    else:
        return list(DEFAULT_MEMORY_HINTS)

    try:
        rows = (await session.execute(stmt)).scalars().all()
        hints = [str(r).strip() for r in rows if r and str(r).strip()]
        return hints or list(DEFAULT_MEMORY_HINTS)
    except Exception:
        logger.debug("Falling back to default eval calibration hints", exc_info=True)
        return list(DEFAULT_MEMORY_HINTS)


async def execute_eval_run(
    session_factory: async_sessionmaker[AsyncSession],
    eval_run_id: UUID,
    *,
    byok_override: dict[str, str] | None = None,
) -> None:
    """Execute a queued EvalRun inside a background worker and persist results."""
    async with session_factory() as session:
        run = await session.get(EvalRun, eval_run_id)
        if run is None:
            logger.warning("EvalRun %s not found; skipping.", eval_run_id)
            return
        if run.status in {"COMPLETED", "FAILED"}:
            return
        run.status = "RUNNING"
        run.error_message = None
        config_json = dict(run.config_json or {})
        owner_id = run.owner_id
        workspace_id = run.workspace_id
        memory_hints = await _load_scope_memory_hints(
            session, owner_id=owner_id, workspace_id=workspace_id
        )
        await session.commit()

    try:
        metrics_json, per_resume_json, total_tokens, total_cost = await run_ab_evaluation(
            config_json=config_json,
            memory_hints=memory_hints,
            byok_override=byok_override,
        )
        async with session_factory() as session:
            run = await session.get(EvalRun, eval_run_id)
            if run is None:
                return
            run.status = "COMPLETED"
            run.metrics_json = metrics_json
            run.per_resume_json = per_resume_json
            run.total_tokens = total_tokens
            run.estimated_cost = total_cost
            run.completed_at = datetime.now(UTC)
            await session.commit()
    except Exception as exc:
        logger.exception("EvalRun %s failed", eval_run_id)
        safe_err = (str(exc) or exc.__class__.__name__).splitlines()[0][:240]
        async with session_factory() as session:
            run = await session.get(EvalRun, eval_run_id)
            if run is None:
                return
            run.status = "FAILED"
            run.error_message = safe_err
            await session.commit()

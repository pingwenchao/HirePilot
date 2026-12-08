import re
from collections.abc import Awaitable, Callable
from decimal import Decimal
from typing import Any, TypedDict
from urllib.parse import urlparse

from langgraph.graph import END, StateGraph

from app.mcp_tools.github_server import (
    inspect_github_profile_impl,
    inspect_github_repo_impl,
)
from app.mcp_tools.ssrf import SSRFBlockedError
from app.router.model_router import TieredModelRouter

MAX_REFLECTION_LOOPS = 2
FRONTIER_ESCALATION_SCORE = 65.0

BUZZWORD_INFLATION_PATTERNS = [
    re.compile(
        r"\b(?:10x|100x|revolutionary|world[- ]class|disruptive|billion[- ]scale)\b",
        re.IGNORECASE,
    ),
    re.compile(r"(?:颠覆性|世界领先|千亿级|从0到1独立主导整个公司|全栈精通所有语言)"),
    re.compile(
        r"\b(?:todo\s+app|library\s+crud|mall\s+crud|tutorial\s+clone|chatgpt\s+wrapper)\b",
        re.IGNORECASE,
    ),
    re.compile(r"(?:图书管理系统|苍穹外卖|黑马点评|谷粒商城|增删改查|纯\s*CRUD|套壳)"),
]

METRIC_EVIDENCE_RE = re.compile(
    r"(?:\b\d+(?:,\d{3})*(?:\.\d+)?\s*(?:%|(?:ms|s|x|tps|qps|rps|mb|gb|k|m)\b)|降低\s*\d+|提升\s*\d+|压测|并发)",
    re.IGNORECASE,
)

HARD_TECH_RE = re.compile(
    r"\b(?:LangGraph|pgvector|HNSW|BM25|RRF|Redis\s+Streams|XAUTOCLAIM|Kafka|Spring\s+Boot|"
    r"FastAPI|Docker|Kubernetes|Testcontainers|k6|Prometheus|MCP|SSRF|Raft|LSM|gRPC|Lua|"
    r"PostgreSQL|MySQL|PyTest|Next\.js|TypeScript|Java\s+17|Python)\b",
    re.IGNORECASE,
)


class ScreeningState(TypedDict, total=False):
    task_id: str
    job_title: str
    role_category: str
    jd_text: str
    rubric: dict[str, Any]
    raw_text: str
    parsed_resume: dict[str, Any]
    rag_benchmarks: list[dict[str, Any]]
    memory_hints: list[str]
    draft_eval: dict[str, Any]
    github_report: dict[str, Any]
    reflection_passed: bool
    reflection_critique: str
    loop_count: int
    final_output: dict[str, Any]
    model_tier_used: str
    token_usage: int
    estimated_cost: str


StageNotifier = Callable[[str], Awaitable[None]]


def infer_role_category(job_title: str, jd_text: str) -> str:
    combined = f"{job_title} {jd_text}".lower()
    if any(k in combined for k in ("agent", "langgraph", "mcp", "multi-agent")):
        return "agent"
    if any(k in combined for k in ("ai", "llm", "rag", "prompt", "nlp")):
        return "ai_app"
    if any(k in combined for k in ("fullstack", "full-stack", "next.js", "react", "frontend")):
        return "fullstack"
    return "backend"


def _extract_verbatim_quotes(raw_text: str, limit: int = 4) -> list[dict[str, str]]:
    """Extract real verbatim sentences/lines from raw_text containing technical or metric proof."""
    lines = [ln.strip() for ln in raw_text.splitlines() if len(ln.strip()) >= 18]
    ranked: list[tuple[int, str]] = []
    for line in lines:
        score = 0
        if METRIC_EVIDENCE_RE.search(line):
            score += 3
        score += len(HARD_TECH_RE.findall(line))
        if score > 0:
            ranked.append((score, line[:200]))
    ranked.sort(key=lambda pair: pair[0], reverse=True)
    chosen = [line for _, line in ranked[:limit]]
    if not chosen and lines:
        chosen = [lines[0][:200]]
    return [
        {
            "dimension": "project_depth" if idx % 2 == 0 else "impact",
            "quote": q,
            "verified_in_resume": True,
        }
        for idx, q in enumerate(chosen)
    ]


def _quote_exists_in_resume(quote: str, raw_text: str) -> bool:
    clean_q = re.sub(r"\s+", " ", quote).strip().lower()
    clean_raw = re.sub(r"\s+", " ", raw_text).strip().lower()
    if not clean_q or len(clean_q) < 8:
        return False
    if clean_q in clean_raw:
        return True
    # Allow minor punctuation/token overlap >= 80%
    q_tokens = set(re.findall(r"[a-z0-9]+|[\u4e00-\u9fff]{2,}", clean_q))
    if not q_tokens:
        return False
    r_tokens = set(re.findall(r"[a-z0-9]+|[\u4e00-\u9fff]{2,}", clean_raw))
    return (len(q_tokens & r_tokens) / len(q_tokens)) >= 0.80


def _detect_inflation_signals(raw_text: str, parsed_resume: dict[str, Any]) -> list[dict[str, str]]:
    flags: list[dict[str, str]] = []
    for pattern in BUZZWORD_INFLATION_PATTERNS:
        match = pattern.search(raw_text)
        if match:
            flags.append(
                {
                    "type": "inflation_or_crud_signal",
                    "matched": match.group(0),
                    "severity": "high",
                    "reason": (
                        f"Detected inflated buzzword or tutorial/CRUD pattern: '{match.group(0)}'."
                    ),
                }
            )
    has_metrics = bool(METRIC_EVIDENCE_RE.search(raw_text))
    tech_count = len({m.lower() for m in HARD_TECH_RE.findall(raw_text)})
    if not has_metrics and len(raw_text) > 120:
        flags.append(
            {
                "type": "missing_quantified_metrics",
                "matched": "no_metrics",
                "severity": "medium",
                "reason": "No verifiable performance, scale, accuracy, or latency metrics found.",
            }
        )
    if tech_count <= 2 and not parsed_resume.get("experience"):
        flags.append(
            {
                "type": "thin_engineering_depth",
                "matched": f"tech_signals={tech_count}",
                "severity": "medium",
                "reason": "Limited backend/AI engineering depth and no internship/work evidence.",
            }
        )
    return flags


def _heuristic_analyzer_payload(state: ScreeningState) -> dict[str, Any]:
    raw_text = state.get("raw_text", "")
    parsed = state.get("parsed_resume", {})
    jd_text = state.get("jd_text", "")
    memory_hints = state.get("memory_hints", [])
    critique = state.get("reflection_critique", "")

    jd_terms = {t.lower() for t in HARD_TECH_RE.findall(jd_text)}
    resume_terms = {t.lower() for t in HARD_TECH_RE.findall(raw_text)}
    overlap = len(jd_terms & resume_terms)
    metric_hits = len(METRIC_EVIDENCE_RE.findall(raw_text))
    has_exp = len(parsed.get("experience", "")) > 60
    has_proj = len(parsed.get("projects", "")) > 60
    has_github = len(parsed.get("github_urls", [])) > 0

    inflation_flags = _detect_inflation_signals(raw_text, parsed)
    high_flags = sum(1 for f in inflation_flags if f["severity"] == "high")

    exp_score = min(30.0, 12.0 + (10.0 if has_exp else 0.0) + min(8.0, overlap * 1.5))
    proj_score = min(
        30.0, 10.0 + (8.0 if has_proj else 0.0) + min(12.0, len(resume_terms) * 1.4)
    )
    impact_score = min(25.0, 6.0 + min(19.0, metric_hits * 3.8))
    orig_score = min(15.0, 6.0 + (4.0 if has_github else 0.0) + (5.0 if high_flags == 0 else 0.0))

    # Apply strict anti-inflation penalty for CRUD / buzzword / AI-wrapper resumes
    if high_flags > 0:
        proj_score = min(proj_score, 14.0)
        impact_score = min(impact_score, 10.0)
        orig_score = min(orig_score, 6.0)

    # Respect calibration memory caps (e.g. "CRUD不要超过15/30分")
    if memory_hints and high_flags > 0:
        proj_score = min(proj_score, 13.0)

    # On reflection retry, tighten scoring if critique flagged unsupported high scores
    if critique:
        proj_score = max(5.0, proj_score - 3.0)
        impact_score = max(4.0, impact_score - 2.0)

    total = round(exp_score + proj_score + impact_score + orig_score, 2)
    quotes = _extract_verbatim_quotes(raw_text, limit=4)

    return {
        "final_score": total,
        "sub_scores": {
            "experience": round(exp_score, 2),
            "project_depth": round(proj_score, 2),
            "impact": round(impact_score, 2),
            "originality": round(orig_score, 2),
        },
        "evidence_quotes": quotes,
        "inflation_flags": inflation_flags,
        "summary": (
            f"Matched {overlap} JD core tech signals and {metric_hits} quantified metrics; "
            f"detected {len(inflation_flags)} risk flag(s)."
        ),
    }


def _build_interview_questions(
    parsed_resume: dict[str, Any],
    inflation_flags: list[dict[str, Any]],
    github_report: dict[str, Any],
) -> list[str]:
    skills = parsed_resume.get("skills", [])[:3]
    skill_str = ", ".join(skills) if skills else "your core backend/AI stack"
    questions = [
        f"Deep-dive into your architecture using {skill_str}: what was the hardest concurrency or latency bottleneck you solved, and how did you measure it?",
        "How did you handle failure recovery, retries, and idempotency in your flagship project?",
        "Walk through your evaluation or testing methodology—how do you prove the numbers on your resume are reproducible?",
    ]
    if inflation_flags:
        questions.append(
            f"Your resume triggered a depth check ({inflation_flags[0]['reason']}). Can you walk through a concrete non-CRUD engineering tradeoff you authored from scratch?"
        )
    if github_report.get("verified") and github_report.get("repos"):
        questions.append(
            "Looking at your public GitHub repositories, which commit or module best demonstrates your original systems design work?"
        )
    return questions[:5]


def build_screening_graph(
    router: TieredModelRouter,
    *,
    stage_notifier: StageNotifier | None = None,
    github_live_enabled: bool = False,
) -> Any:
    """Compile the 4-node LangGraph multi-agent screening state machine."""

    async def notify(stage: str) -> None:
        if stage_notifier is not None:
            await stage_notifier(stage)

    async def planner_node(state: ScreeningState) -> ScreeningState:
        # Reuse batch-level cached rubric if already planned!
        if state.get("rubric"):
            return {}

        job_title = state.get("job_title", "Backend / AI Engineer")
        jd_text = state.get("jd_text", "")
        role_cat = state.get("role_category") or infer_role_category(job_title, jd_text)
        jd_skills = sorted({m for m in HARD_TECH_RE.findall(jd_text)})[:8]

        mock_rubric = {
            "role_category": role_cat,
            "weights": {
                "experience": 30,
                "project_depth": 30,
                "impact": 25,
                "originality": 15,
            },
            "must_haves": jd_skills or ["Python", "Backend Systems", "Testing"],
            "red_flags": [
                "Pure CRUD/tutorial clones without production scale or concurrency depth",
                "Unverified superlatives without latency/QPS/accuracy evidence",
            ],
        }
        res = await router.call_json(
            tier="light",
            system_prompt=(
                "You are a Principal Engineering Hiring Planner. Return strict JSON with keys: "
                "role_category, weights (experience, project_depth, impact, originality summing to 100), "
                "must_haves (list), red_flags (list)."
            ),
            user_prompt=f"Job Title: {job_title}\nJD:\n{jd_text[:2000]}",
            mock_payload=mock_rubric,
        )
        rubric = res.parsed_json or mock_rubric
        prev_tokens = int(state.get("token_usage", 0))
        prev_cost = Decimal(state.get("estimated_cost", "0"))
        return {
            "rubric": rubric,
            "role_category": rubric.get("role_category", role_cat),
            "token_usage": prev_tokens + res.total_tokens,
            "estimated_cost": str(prev_cost + res.estimated_cost),
            "model_tier_used": "fallback" if res.used_fallback else "light_only",
        }

    async def analyzer_node(state: ScreeningState) -> ScreeningState:
        await notify("ANALYZING")
        mock_draft = _heuristic_analyzer_payload(state)
        benchmarks_text = "\n".join(
            f"- [Tier {b.get('tier_label')}] {b.get('content', '')[:240]}"
            for b in state.get("rag_benchmarks", [])[:3]
        )
        memory_text = "\n".join(state.get("memory_hints", [])[:3])
        critique = state.get("reflection_critique", "")

        user_prompt = (
            f"Rubric: {state.get('rubric')}\n"
            f"Benchmark References:\n{benchmarks_text or 'None'}\n"
            f"Calibration Memory Rules:\n{memory_text or 'None'}\n"
            f"Previous Reflection Critique (fix if present): {critique or 'None'}\n"
            f"Resume Raw Text:\n{state.get('raw_text', '')[:4500]}"
        )
        res = await router.call_json(
            tier="light",
            system_prompt=(
                "You are an objective Technical Resume Analyzer. Score 0-100 strictly grounded in "
                "verbatim quotes from the resume. Return strict JSON with keys: final_score, "
                "sub_scores {experience, project_depth, impact, originality}, "
                "evidence_quotes [{dimension, quote}], inflation_flags [{type, matched, severity, reason}], summary."
            ),
            user_prompt=user_prompt,
            mock_payload=mock_draft,
        )
        draft = res.parsed_json or mock_draft
        # Ensure essential fields exist even if LLM omits one
        draft.setdefault("final_score", mock_draft["final_score"])
        draft.setdefault("sub_scores", mock_draft["sub_scores"])
        draft.setdefault("evidence_quotes", mock_draft["evidence_quotes"])
        draft.setdefault("inflation_flags", mock_draft["inflation_flags"])

        prev_tokens = int(state.get("token_usage", 0))
        prev_cost = Decimal(state.get("estimated_cost", "0"))
        tier_used = state.get("model_tier_used", "light_only")
        if res.used_fallback:
            tier_used = "fallback"

        return {
            "draft_eval": draft,
            "token_usage": prev_tokens + res.total_tokens,
            "estimated_cost": str(prev_cost + res.estimated_cost),
            "model_tier_used": tier_used,
        }

    async def verifier_node(state: ScreeningState) -> ScreeningState:
        await notify("VERIFYING")
        # Skip repeated external GitHub lookups during Reflection retry loop
        if state.get("github_report") and state.get("loop_count", 0) > 0:
            return {}

        urls: list[str] = list(state.get("parsed_resume", {}).get("github_urls", []))[:3]
        if not urls:
            return {
                "github_report": {
                    "verified": False,
                    "status": "no_github_url",
                    "profiles": [],
                    "repos": [],
                }
            }

        if not github_live_enabled:
            return {
                "github_report": {
                    "verified": True,
                    "status": "mock_verified",
                    "urls_detected": urls,
                    "profiles": [],
                    "repos": [{"url": u, "is_fork": False, "verified": True} for u in urls],
                }
            }

        profiles: list[dict[str, Any]] = []
        repos: list[dict[str, Any]] = []
        blocked: list[str] = []
        errors: list[str] = []

        for url in urls:
            try:
                parsed = urlparse(url)
                segments = [s for s in parsed.path.strip("/").split("/") if s]
                if len(segments) >= 2:
                    repos.append(await inspect_github_repo_impl(url))
                elif len(segments) == 1:
                    profiles.append(await inspect_github_profile_impl(segments[0]))
            except SSRFBlockedError as exc:
                blocked.append(f"{url}: {exc}")
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{url}: {exc}")

        return {
            "github_report": {
                "verified": bool(profiles or repos),
                "status": "live_verified" if (profiles or repos) else "unverified",
                "urls_detected": urls,
                "profiles": profiles,
                "repos": repos,
                "ssrf_blocked": blocked,
                "errors": errors,
            }
        }

    async def reflector_node(state: ScreeningState) -> ScreeningState:
        await notify("REFLECTING")
        draft = dict(state.get("draft_eval", {}))
        raw_text = state.get("raw_text", "")
        loop_count = int(state.get("loop_count", 0))
        draft_score = float(draft.get("final_score", 0.0))
        inflation_flags = list(draft.get("inflation_flags", []))
        quotes = list(draft.get("evidence_quotes", []))

        # Deterministic grounding check: verify every cited quote actually exists in resume
        verified_quotes: list[dict[str, Any]] = []
        ungrounded_count = 0
        for q in quotes:
            q_text = q.get("quote", "") if isinstance(q, dict) else str(q)
            if _quote_exists_in_resume(q_text, raw_text):
                verified_quotes.append(
                    q if isinstance(q, dict) else {"dimension": "general", "quote": q_text}
                )
            else:
                ungrounded_count += 1

        high_inflation = any(
            isinstance(f, dict) and str(f.get("severity", "")).lower() == "high"
            for f in inflation_flags
        )
        # Tiered routing rule: escalate to Tier-2 frontier only for high-scoring (>=65) or
        # borderline high-inflation contested resumes, keeping clear low-tier resumes light_only!
        escalate_frontier = (
            draft_score >= FRONTIER_ESCALATION_SCORE
            or (high_inflation and draft_score >= 50.0)
            or loop_count > 0
        )

        # Decide whether reflection passes or requests Analyzer revision
        critique_reasons: list[str] = []
        if ungrounded_count > 0 and len(verified_quotes) == 0:
            critique_reasons.append(
                f"{ungrounded_count} evidence quote(s) not grounded verbatim in resume text."
            )
        if high_inflation and draft_score > 65.0:
            critique_reasons.append(
                f"Inflated/CRUD resume received overly high score ({draft_score}); cap below 60."
            )

        passed = len(critique_reasons) == 0
        critique_text = " ".join(critique_reasons)

        prev_tokens = int(state.get("token_usage", 0))
        prev_cost = Decimal(state.get("estimated_cost", "0"))
        tier_used = state.get("model_tier_used", "light_only")

        questions = _build_interview_questions(
            state.get("parsed_resume", {}),
            inflation_flags,
            state.get("github_report", {}),
        )

        if escalate_frontier:
            mock_reflection = {
                "passed": passed,
                "critique": critique_text,
                "adjusted_score": min(draft_score, 58.0) if (high_inflation and draft_score > 65.0) else draft_score,
                "interview_questions": questions,
            }
            res = await router.call_json(
                tier="frontier",
                system_prompt=(
                    "You are a Bar-Raiser Reflector Critic. Check whether the draft score is "
                    "strictly supported by verbatim resume quotes and penalize CRUD/AI-wrapper inflation. "
                    "Return strict JSON: {passed: bool, critique: str, adjusted_score: float, interview_questions: list[str]}."
                ),
                user_prompt=(
                    f"Draft Eval: {draft}\n"
                    f"GitHub Report: {state.get('github_report')}\n"
                    f"Grounding Check: verified={len(verified_quotes)}, ungrounded={ungrounded_count}\n"
                    f"Resume Excerpt:\n{raw_text[:3000]}"
                ),
                mock_payload=mock_reflection,
            )
            prev_tokens += res.total_tokens
            prev_cost += res.estimated_cost
            tier_used = "fallback" if res.used_fallback else "light_plus_frontier"

            llm_ref = res.parsed_json or mock_reflection
            # Hard programmatic guardrails ALWAYS override an overly lenient LLM
            if critique_reasons:
                passed = False
                critique_text = critique_text or str(llm_ref.get("critique", ""))
            else:
                passed = bool(llm_ref.get("passed", True))
                critique_text = str(llm_ref.get("critique", ""))
            draft_score = float(llm_ref.get("adjusted_score", draft_score))
            if llm_ref.get("interview_questions"):
                questions = list(llm_ref["interview_questions"])[:5]

        # Enforce loop guard: strictly <= MAX_REFLECTION_LOOPS (2) to prevent infinite token burn
        if not passed and loop_count < MAX_REFLECTION_LOOPS:
            return {
                "reflection_passed": False,
                "reflection_critique": critique_text,
                "loop_count": loop_count + 1,
                "token_usage": prev_tokens,
                "estimated_cost": str(prev_cost),
                "model_tier_used": tier_used,
            }

        # Either passed OR loop cap reached (graceful low-confidence exit)
        low_confidence = not passed and loop_count >= MAX_REFLECTION_LOOPS
        final_quotes = verified_quotes or _extract_verbatim_quotes(raw_text, limit=3)
        final_output = {
            "final_score": round(max(0.0, min(100.0, draft_score)), 2),
            "sub_scores": draft.get("sub_scores", {}),
            "evidence_quotes": final_quotes,
            "inflation_flags": inflation_flags,
            "interview_questions": questions,
            "github_verification": state.get("github_report", {}),
            "low_confidence": low_confidence,
            "reflection_loops": loop_count,
        }
        return {
            "reflection_passed": True,
            "reflection_critique": critique_text,
            "final_output": final_output,
            "token_usage": prev_tokens,
            "estimated_cost": str(prev_cost),
            "model_tier_used": tier_used,
        }

    def route_after_reflection(state: ScreeningState) -> str:
        if state.get("reflection_passed", False):
            return END
        if state.get("final_output"):
            return END
        return "analyzer"

    builder = StateGraph(ScreeningState)
    builder.add_node("planner", planner_node)
    builder.add_node("analyzer", analyzer_node)
    builder.add_node("verifier", verifier_node)
    builder.add_node("reflector", reflector_node)

    builder.set_entry_point("planner")
    builder.add_edge("planner", "analyzer")
    builder.add_edge("analyzer", "verifier")
    builder.add_edge("verifier", "reflector")
    builder.add_conditional_edges(
        "reflector",
        route_after_reflection,
        {"analyzer": "analyzer", END: END},
    )
    return builder.compile()

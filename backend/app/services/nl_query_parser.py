"""Deterministic natural-language talent filter parser with optional Tier-1 LLM refinement.

Never generates raw SQL: every query is mapped into a strictly validated Pydantic
`StructuredTalentFilter` executed with parameterized queries.
"""

from __future__ import annotations

import logging
import re
from typing import Any, Literal

from pydantic import ValidationError

from app.config import get_settings
from app.router.model_router import TieredModelRouter
from app.schemas import StructuredTalentFilter

logger = logging.getLogger("hirepilot.services.nl_query_parser")

# Ordered longest-first phrases so stripping does not leave awkward fragments
ROLE_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "product",
        re.compile(
            r"(产品经理|产品总监|产品专家|产品岗|产品|product\s+manager|product\s+designer|(?<![a-z])pm(?![a-z])|product)",
            re.IGNORECASE,
        ),
    ),
    (
        "sales",
        re.compile(
            r"(大客户销售|商务总监|销售经理|客户经理|销售岗|销售|account\s+executive|business\s+development|(?<![a-z])ae(?![a-z])|sales|bd)",
            re.IGNORECASE,
        ),
    ),
    (
        "design",
        re.compile(
            r"(ui\s*/?\s*ux\s*设计|交互设计|视觉设计|设计师|设计岗|设计|ux\s+designer|ui\s+designer|designer|design)",
            re.IGNORECASE,
        ),
    ),
    (
        "marketing",
        re.compile(
            r"(市场总监|市场营销|增长运营|品牌经理|市场岗|市场|营销|growth\s+marketer|marketing|brand\s+manager)",
            re.IGNORECASE,
        ),
    ),
    (
        "operations",
        re.compile(
            r"(运营经理|运营总监|用户运营|内容运营|行政|人事|财务|运营岗|运营|operations|(?<![a-z])ops(?![a-z])|supply\s+chain|hrbp)",
            re.IGNORECASE,
        ),
    ),
    (
        "engineering",
        re.compile(
            r"(后端工程师|前端工程师|全栈工程师|算法工程师|研发工程师|软件工程师|开发工程师|架构师|技术岗|研发|工程师|开发|后端|前端|全栈|backend|frontend|fullstack|full-stack|software\s+engineer|engineer|developer|swe)",
            re.IGNORECASE,
        ),
    ),
]

STAGE_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("OFFER", re.compile(r"(已发\s*offer|待入职|发offer|offer\s*阶段|(?<![a-z])offered?(?![a-z]))", re.IGNORECASE)),
    ("INTERVIEWING", re.compile(r"(面试中|二面|一面|终面|复试|正在面试|interviewing|in\s+interview)", re.IGNORECASE)),
    ("SHORTLISTED", re.compile(r"(已入选|初筛通过|入围|推荐|shortlisted)", re.IGNORECASE)),
    ("REJECTED", re.compile(r"(已淘汰|淘汰的|不合适|拒绝|rejected)", re.IGNORECASE)),
    ("NEW", re.compile(r"(待筛选|未处理|新简历|新投递|new\s+candidates?)", re.IGNORECASE)),
]

EXCLUDE_REJECTED_RE = re.compile(
    r"(排除淘汰|剔除淘汰|不含淘汰|非淘汰|未淘汰|exclude\s+rejected|not\s+rejected)",
    re.IGNORECASE,
)
EXCLUDE_FLAGGED_RE = re.compile(
    r"(无注水|没有注水|无风险|没风险|干净|无告警|不含注水|非注水|no\s+flags?|no\s+inflation|unflagged|clean\s+only)",
    re.IGNORECASE,
)
FLAGGED_ONLY_RE = re.compile(
    r"(有注水|疑似注水|存在注水|有风险|注水警告|被标记|风险候选人|flagged\s+only|with\s+flags?|inflation\s+flag|flagged)",
    re.IGNORECASE,
)

TIME_DAY_RE = re.compile(
    r"(?:最近|近|过去)\s*(\d{1,3})\s*天|(?:last|past|within)\s+(\d{1,3})\s*days?",
    re.IGNORECASE,
)
TIME_SHORTHAND_PATTERNS: list[tuple[int, re.Pattern[str]]] = [
    (7, re.compile(r"(近一周|最近一周|本周|这周|past\s+week|last\s+week|this\s+week)", re.IGNORECASE)),
    (30, re.compile(r"(近一?个月|最近一?个月|本月|past\s+month|last\s+month|this\s+month)", re.IGNORECASE)),
    (90, re.compile(r"(近三个月|最近三个月|本季度|past\s+quarter|last\s+quarter)", re.IGNORECASE)),
]

MIN_SCORE_RE = re.compile(
    r"(?:评分|分数|得分|总分|score)?\s*(?:>=|≥|>|above|over|at\s+least)\s*(\d{1,3}(?:\.\d+)?)\s*分?"
    r"|(\d{1,3}(?:\.\d+)?)\s*分?\s*(?:以上|及以上|或更高|\+)",
    re.IGNORECASE,
)
MAX_SCORE_RE = re.compile(
    r"(?:评分|分数|得分|总分|score)?\s*(?:<=|≤|<|below|under|at\s+most)\s*(\d{1,3}(?:\.\d+)?)\s*分?"
    r"|(\d{1,3}(?:\.\d+)?)\s*分?\s*(?:以下|及以下)",
    re.IGNORECASE,
)
TIER_S_RE = re.compile(r"(?<![a-zA-Z0-9])(S\s*档|S级|S-?tier)(?![a-zA-Z0-9])", re.IGNORECASE)
TIER_A_RE = re.compile(r"(?<![a-zA-Z0-9])(A\s*档|A级|A-?tier)(?![a-zA-Z0-9])", re.IGNORECASE)

SORT_SCORE_RE = re.compile(r"(按分数|高分优先|分数最高|highest\s+score|top\s+scored|best\s+score)", re.IGNORECASE)
SORT_RECENT_RE = re.compile(r"(最新|按时间|最近投递|most\s+recent|newest)", re.IGNORECASE)

FILLER_CLEAN_RE = re.compile(
    r"(帮我找|给我找|查找|搜索|筛选|找出|列出|看看|所有|的|且|并且|或者|以及|候选人|简历|人才|people|candidates?|who\s+have|with|in|from|find|show\s+me|search|list)",
    re.IGNORECASE,
)
PUNCT_CLEAN_RE = re.compile(r"[,，。；;、/|]+")


def _clamp_score(val: float) -> float:
    return max(0.0, min(100.0, val))


def parse_nl_talent_query(raw_query: str, *, limit: int = 15) -> StructuredTalentFilter:
    """Deterministically extract structured filters from CN/EN natural-language queries."""
    text = (raw_query or "").strip()
    if not text:
        return StructuredTalentFilter(limit=limit)

    working = text
    min_score: float | None = None
    max_score: float | None = None
    job_family: Any = None
    pipeline_stage: Any = None
    exclude_rejected = False
    exclude_flagged = False
    flagged_only = False
    days_ago: int | None = None
    sort_by: Literal["relevance", "score_desc", "recent"] = "relevance"

    # 1. Exclude / positive flag rules (check exclusions BEFORE positive matches)
    if EXCLUDE_REJECTED_RE.search(working):
        exclude_rejected = True
        working = EXCLUDE_REJECTED_RE.sub(" ", working)

    if EXCLUDE_FLAGGED_RE.search(working):
        exclude_flagged = True
        working = EXCLUDE_FLAGGED_RE.sub(" ", working)
    elif FLAGGED_ONLY_RE.search(working):
        flagged_only = True
        working = FLAGGED_ONLY_RE.sub(" ", working)

    # 2. Time window
    tm = TIME_DAY_RE.search(working)
    if tm:
        days_raw = tm.group(1) or tm.group(2)
        if days_raw:
            days_ago = max(1, min(3650, int(days_raw)))
        working = TIME_DAY_RE.sub(" ", working)
    else:
        for d_val, pat in TIME_SHORTHAND_PATTERNS:
            if pat.search(working):
                days_ago = d_val
                working = pat.sub(" ", working)
                break

    # 3. Score thresholds & tier shortcuts
    ms = MIN_SCORE_RE.search(working)
    if ms:
        num = ms.group(1) or ms.group(2)
        if num:
            min_score = _clamp_score(float(num))
        working = MIN_SCORE_RE.sub(" ", working)

    xs = MAX_SCORE_RE.search(working)
    if xs:
        num = xs.group(1) or xs.group(2)
        if num:
            max_score = _clamp_score(float(num))
        working = MAX_SCORE_RE.sub(" ", working)

    if TIER_S_RE.search(working):
        min_score = max(min_score or 0.0, 85.0)
        exclude_flagged = True
        working = TIER_S_RE.sub(" ", working)
    elif TIER_A_RE.search(working):
        min_score = max(min_score or 0.0, 72.0)
        working = TIER_A_RE.sub(" ", working)

    # 4. Pipeline stage (skip if exclude_rejected was explicitly requested)
    for stg, pat in STAGE_PATTERNS:
        if stg == "REJECTED" and exclude_rejected:
            continue
        if pat.search(working):
            pipeline_stage = stg
            working = pat.sub(" ", working)
            break

    # 5. Job family
    for fam, pat in ROLE_PATTERNS:
        if pat.search(working):
            job_family = fam
            working = pat.sub(" ", working)
            break

    # 6. Sort intent
    if SORT_SCORE_RE.search(working):
        sort_by = "score_desc"
        working = SORT_SCORE_RE.sub(" ", working)
    elif SORT_RECENT_RE.search(working):
        sort_by = "recent"
        working = SORT_RECENT_RE.sub(" ", working)

    # 7. Clean residual semantic query
    working = PUNCT_CLEAN_RE.sub(" ", working)
    working = FILLER_CLEAN_RE.sub(" ", working)
    working = re.sub(r"\s+", " ", working).strip(" -·:：")
    # Discard meaningless 1-char residual tokens
    if len(working) < 2:
        working = ""

    if (
        min_score is not None
        and max_score is not None
        and min_score > max_score
    ):
        min_score, max_score = max_score, min_score

    if not working and sort_by == "relevance":
        sort_by = "score_desc" if min_score is not None else "recent"

    return StructuredTalentFilter(
        semantic_query=working[:300],
        job_family=job_family,
        min_score=min_score,
        max_score=max_score,
        pipeline_stage=pipeline_stage,
        exclude_rejected=exclude_rejected,
        exclude_flagged=exclude_flagged,
        flagged_only=flagged_only,
        days_ago=days_ago,
        sort_by=sort_by,
        limit=limit,
    )


async def refine_nl_query_with_llm(
    raw_query: str,
    base_filter: StructuredTalentFilter,
    *,
    byok_override: dict[str, Any] | None = None,
) -> tuple[StructuredTalentFilter, Literal["rule", "llm_refined"]]:
    """Optionally refine ambiguous queries with Tier-1 JSON mode; never raises."""
    settings = get_settings()
    if settings.llm_mock_mode and not byok_override:
        return base_filter, "rule"
    if len((raw_query or "").strip()) < 12:
        return base_filter, "rule"

    system_prompt = (
        "You convert a recruiter's natural-language talent search into a strict JSON filter object. "
        "Allowed keys: semantic_query (string), job_family (engineering|product|sales|design|marketing|operations|null), "
        "min_score (0-100|null), max_score (0-100|null), "
        "pipeline_stage (NEW|SHORTLISTED|INTERVIEWING|OFFER|REJECTED|null), "
        "exclude_rejected (bool), exclude_flagged (bool), flagged_only (bool), "
        "days_ago (1-3650|null), sort_by (relevance|score_desc|recent). "
        "Return ONLY valid JSON. Never output SQL."
    )
    user_prompt = (
        f"User Query: {raw_query.strip()}\n"
        f"Rule-Parsed Baseline: {base_filter.model_dump_json()}"
    )
    router_client = TieredModelRouter(byok_override=byok_override)
    try:
        res = await router_client.call_json(
            tier="light",
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            mock_payload=base_filter.model_dump(),
        )
        if res.degraded or not isinstance(res.parsed_json, dict):
            return base_filter, "rule"
        merged = {**base_filter.model_dump(), **res.parsed_json, "limit": base_filter.limit}
        refined = StructuredTalentFilter.model_validate(merged)
        return refined, "llm_refined"
    except (ValidationError, ValueError, RuntimeError, OSError, TimeoutError) as exc:
        logger.debug("NL query LLM refinement fell back to rule parser: %s", exc)
        return base_filter, "rule"
    finally:
        await router_client.aclose()

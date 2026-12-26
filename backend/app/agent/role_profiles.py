"""Universal 6-job-family role profiles for cross-industry resume screening."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

JobFamily = Literal[
    "engineering",
    "product",
    "design",
    "sales_bd",
    "marketing_ops",
    "general",
]

VALID_JOB_FAMILIES: frozenset[str] = frozenset(
    {"engineering", "product", "design", "sales_bd", "marketing_ops", "general"}
)

UNIVERSAL_METRIC_RE = re.compile(
    r"(?:\b\d+(?:,\d{3})*(?:\.\d+)?\s*(?:%|(?:ms|s|x|tps|qps|rps|mb|gb|k|m|b)\b)"
    r"|[$¥€]\s*\d+(?:,\d{3})*(?:\.\d+)?(?:\s*[kmbw万亿])?"
    r"|\b(?:arr|mrr|gmv|roi|roas|cac|ltv|dau|mau|nps|quota|okr|kpi|sla|slo|p95|p99)\b"
    r"|(?:\d+(?:\.\d+)?\s*(?:万|亿|倍|个百分点|天|周|月|小时|单|家|人))"
    r"|降低\s*\d+|提升\s*\d+|增长\s*\d+|达成\s*\d+|降本|提效|转化率|留存率|复购率|成交额|回款率|压测|并发)",
    re.IGNORECASE,
)

PORTFOLIO_URL_RE = re.compile(
    r"https?://(?:www\.)?(?:figma\.com|behance\.net|dribbble\.com|zcool\.com\.cn|notion\.site|notion\.so)/\S+",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class RoleProfile:
    id: JobFamily
    label_en: str
    label_zh: str
    persona_en: str
    dimension_labels_en: dict[str, str]
    dimension_labels_zh: dict[str, str]
    default_weights: dict[str, int]
    use_github_verifier: bool
    title_patterns: tuple[re.Pattern[str], ...]
    domain_keywords: tuple[str, ...]
    red_flags_en: tuple[str, ...]
    red_flags_zh: tuple[str, ...]
    interview_format_en: str
    interview_format_zh: str
    hiring_team_en: str
    hiring_team_zh: str


ROLE_PROFILES: dict[str, RoleProfile] = {
    "engineering": RoleProfile(
        id="engineering",
        label_en="Engineering & AI",
        label_zh="研发与技术",
        persona_en="Principal Engineering Hiring Planner",
        dimension_labels_en={
            "experience": "Experience",
            "project_depth": "System & Code Depth",
            "impact": "Quantified Impact",
            "originality": "Code Originality",
        },
        dimension_labels_zh={
            "experience": "工程经验",
            "project_depth": "系统与代码深度",
            "impact": "量化性能产出",
            "originality": "代码原创度",
        },
        default_weights={"experience": 30, "project_depth": 30, "impact": 25, "originality": 15},
        use_github_verifier=True,
        title_patterns=(
            re.compile(
                r"\b(?:engineer|developer|architect|sre|devops|backend|frontend|fullstack|full[- ]stack|qa|sdet|ml|ai|data|algorithm|ios|android|embedded)\b"
                r"|(?:研发|开发|工程师|架构师|算法|测试|运维|前端|后端|全栈|嵌入式)",
                re.IGNORECASE,
            ),
        ),
        domain_keywords=(
            "python", "fastapi", "django", "go", "golang", "java", "spring", "rust",
            "typescript", "javascript", "react", "next.js", "vue", "node.js",
            "postgresql", "mysql", "redis", "kafka", "pgvector", "docker", "kubernetes",
            "k8s", "pytest", "playwright", "langgraph", "rag", "llm", "mcp", "sql",
            "aws", "gcp", "ci/cd", "prometheus", "grafana", "graphql", "grpc",
        ),
        red_flags_en=(
            "Pure CRUD/tutorial clones without production scale or concurrency depth",
            "Unverified superlatives without latency/QPS/accuracy evidence",
        ),
        red_flags_zh=(
            "无并发、评测或架构深度的纯 CRUD / 教程套壳项目",
            "缺乏耗时、吞吐或准确率等实证指标支撑的夸大描述",
        ),
        interview_format_en="45-minute technical deep-dive",
        interview_format_zh="45 分钟线上技术深挖交流",
        hiring_team_en="Engineering Hiring Team",
        hiring_team_zh="工程招聘团队",
    ),
    "product": RoleProfile(
        id="product",
        label_en="Product Management",
        label_zh="产品经理",
        persona_en="Principal Product Management Hiring Bar-Raiser",
        dimension_labels_en={
            "experience": "Domain Experience",
            "project_depth": "Strategy & Execution",
            "impact": "Business Impact",
            "originality": "Ownership Credibility",
        },
        dimension_labels_zh={
            "experience": "业务与行业经验",
            "project_depth": "产品规划与闭环",
            "impact": "业务增长产出",
            "originality": "主导归属真实度",
        },
        default_weights={"experience": 25, "project_depth": 35, "impact": 25, "originality": 15},
        use_github_verifier=False,
        title_patterns=(
            re.compile(
                r"\b(?:product\s+manager|product\s+owner|product\s+lead|pm|apm|product\s+strategist|monetization\s+pm)\b"
                r"|(?:产品经理|产品总监|产品专家|产品策划|策略产品|商业化产品|B端产品|C端产品)",
                re.IGNORECASE,
            ),
        ),
        domain_keywords=(
            "roadmap", "prd", "a/b test", "ab test", "user research", "discovery",
            "retention", "activation", "conversion", "monetization", "pricing",
            "funnel", "cohort", "kpi", "okr", "sql", "figma", "stakeholder",
            "launch", "go-to-market", "gtm", "b2b", "saas", "growth",
            "产品规划", "需求分析", "用户调研", "商业化", "漏斗", "留存", "转化",
            "AB测试", "复盘", "上线", "从0到1", "跨团队", "路线图", "原型",
        ),
        red_flags_en=(
            "Wireframing/PRD handoff only with no end-to-end launch ownership or metrics",
            "Grand business claims lacking baseline, attribution, or A/B evidence",
        ),
        red_flags_zh=(
            "仅负责画原型或写文档，缺少端到端上线闭环与结果复盘",
            "缺少基数对比与个人贡献拆解的宏大业务增长宣称",
        ),
        interview_format_en="45-minute product case & experience interview",
        interview_format_zh="45 分钟产品案例与项目复盘沟通",
        hiring_team_en="Product Hiring Team",
        hiring_team_zh="产品招聘团队",
    ),
    "design": RoleProfile(
        id="design",
        label_en="Design & UX",
        label_zh="设计与体验",
        persona_en="Design Director & Portfolio Hiring Lead",
        dimension_labels_en={
            "experience": "Design Experience",
            "project_depth": "Craft & Design Systems",
            "impact": "UX & Business Impact",
            "originality": "Portfolio Authenticity",
        },
        dimension_labels_zh={
            "experience": "设计经验",
            "project_depth": "体系与专业力",
            "impact": "体验与转化提升",
            "originality": "作品真实度",
        },
        default_weights={"experience": 25, "project_depth": 35, "impact": 20, "originality": 20},
        use_github_verifier=False,
        title_patterns=(
            re.compile(
                r"\b(?:designer|ui/ux|ux|ui|visual|brand|graphic|interaction|industrial\s+design|creative\s+director)\b"
                r"|(?:设计师|UI|UX|交互设计|视觉设计|品牌设计|体验设计|平面设计|设计总监)",
                re.IGNORECASE,
            ),
        ),
        domain_keywords=(
            "figma", "design system", "typography", "accessibility", "wcag",
            "wireframe", "prototype", "usability", "user testing", "heuristic",
            "motion", "brand", "illustration", "sketch", "adobe", "portfolio",
            "behance", "dribbble", "information architecture", "responsive",
            "设计规范", "组件库", "交互", "视觉", "可用性测试", "用户体验",
            "作品集", "改版", "品牌", "字体", "栅格", "转化率", "无障碍", "站酷",
        ),
        red_flags_en=(
            "No portfolio links or visual rationale explaining design decisions",
            "Purely decorative mockups lacking usability validation or measurable outcomes",
        ),
        red_flags_zh=(
            "无作品集链接或缺少设计决策与问题推导过程",
            "停留在静态视觉装饰，缺少可用性验证与业务结果支撑",
        ),
        interview_format_en="45-minute portfolio walkthrough & design critique",
        interview_format_zh="45 分钟作品集深度讲解与设计评审",
        hiring_team_en="Design Hiring Team",
        hiring_team_zh="设计招聘团队",
    ),
    "sales_bd": RoleProfile(
        id="sales_bd",
        label_en="Sales & BD",
        label_zh="销售与商务",
        persona_en="Senior Commercial & Enterprise Sales Hiring Lead",
        dimension_labels_en={
            "experience": "Industry & Accounts",
            "project_depth": "Methodology & Deal Depth",
            "impact": "Quota & Revenue Impact",
            "originality": "Deal Attribution",
        },
        dimension_labels_zh={
            "experience": "行业与客群经验",
            "project_depth": "销售方法与成单深度",
            "impact": "业绩与达成率",
            "originality": "业绩归属真实度",
        },
        default_weights={"experience": 25, "project_depth": 25, "impact": 35, "originality": 15},
        use_github_verifier=False,
        title_patterns=(
            re.compile(
                r"\b(?:sales|account\s+executive|ae|bdr|sdr|business\s+development|bd|customer\s+success|csm|partnerships?|enterprise\s+sales|commercial)\b"
                r"|(?:销售|商务|BD|大客户|客户经理|客户成功|渠道|区域经理|拓客)",
                re.IGNORECASE,
            ),
        ),
        domain_keywords=(
            "arr", "mrr", "quota", "pipeline", "crm", "salesforce", "hubspot",
            "meddic", "meddpicc", "bant", "enterprise", "renewal", "upsell",
            "expansion", "churn", "win rate", "deal cycle", "forecast",
            "outbound", "negotiation", "c-level", "key account", "closing",
            "业绩", "达成率", "签单", "大客户", "续约", "增购", "回款", "客单价",
            "线索", "商机", "管道", "谈判", "渠道", "复购", "销售额", "KA",
        ),
        red_flags_en=(
            "Citing team-wide revenue without individual quota attainment or role clarity",
            "Listing relationship buzzwords with zero deal size, cycle, or win-rate metrics",
        ),
        red_flags_zh=(
            "仅堆砌团队总业绩，未明确个人 Quota 达成率与主导成单角色",
            "缺少客单价、成交周期、续约率等可核验商业指标",
        ),
        interview_format_en="45-minute deal-review & commercial interview",
        interview_format_zh="45 分钟过往大单复盘与商务沟通面",
        hiring_team_en="Commercial Hiring Team",
        hiring_team_zh="商务招聘团队",
    ),
    "marketing_ops": RoleProfile(
        id="marketing_ops",
        label_en="Marketing & Ops",
        label_zh="市场与运营",
        persona_en="VP of Growth & Marketing Hiring Bar-Raiser",
        dimension_labels_en={
            "experience": "Channel Experience",
            "project_depth": "Strategy & Campaigns",
            "impact": "ROI & Growth Metrics",
            "originality": "Execution Attribution",
        },
        dimension_labels_zh={
            "experience": "渠道与领域经验",
            "project_depth": "策略与复盘深度",
            "impact": "ROI 与转化产出",
            "originality": "实操归属度",
        },
        default_weights={"experience": 25, "project_depth": 30, "impact": 30, "originality": 15},
        use_github_verifier=False,
        title_patterns=(
            re.compile(
                r"\b(?:marketing|growth|operations|ops|content|seo|sem|social\s+media|community|lifecycle|demand\s+gen|e-commerce|pr)\b"
                r"|(?:运营|市场|增长|投放|内容运营|活动运营|电商运营|用户运营|新媒体|品牌公关|私域|社区)",
                re.IGNORECASE,
            ),
        ),
        domain_keywords=(
            "roi", "roas", "cac", "ltv", "gmv", "ctr", "cvr", "seo", "sem",
            "campaign", "funnel", "retention", "crm", "email", "social",
            "content", "community", "attribution", "analytics", "ga4",
            "paid acquisition", "lifecycle", "conversion", "growth",
            "GMV", "ROI", "投放", "获客", "留存", "拉新", "复购", "私域",
            "公众号", "小红书", "抖音", "转化率", "客资", "活动", "复盘", "内容策略",
        ),
        red_flags_en=(
            "Listing campaigns or content calendars without spend, ROI, or conversion numbers",
            "Vanity metrics (views/impressions) with no pipeline or retention tie-in",
        ),
        red_flags_zh=(
            "仅描述活动执行或内容排期，缺少投入产出比（ROI）与转化数据",
            "只谈阅读量/曝光等虚荣指标，缺乏线索、GMV 或留存关联",
        ),
        interview_format_en="45-minute campaign deep-dive & growth case",
        interview_format_zh="45 分钟项目复盘与增长策略沟通",
        hiring_team_en="Growth & Marketing Hiring Team",
        hiring_team_zh="市场与运营招聘团队",
    ),
    "general": RoleProfile(
        id="general",
        label_en="General / HR / Ops",
        label_zh="通用 / 职能 / HR",
        persona_en="Senior People & Business Operations Hiring Lead",
        dimension_labels_en={
            "experience": "Role Experience",
            "project_depth": "Craft & Process Depth",
            "impact": "Measurable Outcomes",
            "originality": "Profile Credibility",
        },
        dimension_labels_zh={
            "experience": "岗位匹配经验",
            "project_depth": "专业与流程深度",
            "impact": "降本增效成果",
            "originality": "履历可信度",
        },
        default_weights={"experience": 30, "project_depth": 30, "impact": 25, "originality": 15},
        use_github_verifier=False,
        title_patterns=(
            re.compile(
                r"\b(?:hr|hrbp|recruiter|talent|people|finance|accounting|legal|counsel|admin|coordinator|analyst|consultant|project\s+manager|management\s+trainee)\b"
                r"|(?:人力|HR|HRBP|招聘|财务|会计|法务|行政|管培|咨询|项目经理|内控|审计|合规|助理)",
                re.IGNORECASE,
            ),
        ),
        domain_keywords=(
            "compliance", "policy", "budget", "forecast", "audit", "recruiting",
            "onboarding", "retention", "stakeholder", "process", "efficiency",
            "sop", "contract", "erp", "excel", "sql", "project management",
            "cross-functional", "cost", "sla", "training", "compensation",
            "招聘", "绩效", "薪酬", "员工关系", "制度", "流程优化", "合规", "审计",
            "预算", "降本", "提效", "合同", "项目推进", "跨部门", "SOP", "核算",
        ),
        red_flags_en=(
            "Vague job-description copying without concrete ownership or measurable outcomes",
            "Unexplained tenure gaps or inflated leadership titles without scope evidence",
        ),
        red_flags_zh=(
            "照搬岗位职责描述，缺少具体个人产出与改进结果",
            "表述空泛、缺乏工作规模或量化成果支撑",
        ),
        interview_format_en="45-minute structured role interview",
        interview_format_zh="45 分钟结构化专业与经历面试",
        hiring_team_en="Hiring Team",
        hiring_team_zh="招聘团队",
    ),
}


def get_role_profile(job_family: str | None) -> RoleProfile:
    key = (job_family or "engineering").strip().lower()
    return ROLE_PROFILES.get(key, ROLE_PROFILES["engineering"])


def infer_job_family(job_title: str, jd_text: str = "") -> JobFamily:
    """Classify a job title + JD into one of 6 universal job families (title weighted heavily)."""
    title_str = (job_title or "").strip()
    # Title check order favors explicit commercial/product/design/hr roles over incidental tech keywords
    check_order: tuple[JobFamily, ...] = (
        "product",
        "design",
        "sales_bd",
        "marketing_ops",
        "general",
        "engineering",
    )
    for fam in check_order:
        profile = ROLE_PROFILES[fam]
        if any(pat.search(title_str) for pat in profile.title_patterns):
            return fam

    jd_lower = (jd_text or "").lower()
    best_fam: JobFamily = "engineering"
    best_score = 0
    for fam in check_order:
        profile = ROLE_PROFILES[fam]
        score = sum(1 for kw in profile.domain_keywords if kw.lower() in jd_lower)
        if score > best_score:
            best_score = score
            best_fam = fam
    return best_fam if best_score > 0 else "general"


def normalize_job_family(
    raw: str | None,
    *,
    job_title: str = "",
    jd_text: str = "",
) -> JobFamily:
    cleaned = (raw or "").strip().lower()
    if cleaned in VALID_JOB_FAMILIES:
        return cleaned  # type: ignore[return-value]
    return infer_job_family(job_title, jd_text)

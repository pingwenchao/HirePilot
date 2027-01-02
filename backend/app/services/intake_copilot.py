"""Hiring Intake Copilot: JD rewriter, 5-question alignment checklist, and weight recommender (#19)."""

from __future__ import annotations

from typing import Any, Literal

from app.agent.graph import PROMPT_INJECTION_GUARD, escape_resume_delimiters
from app.agent.role_profiles import UNIVERSAL_METRIC_RE, get_role_profile, normalize_job_family
from app.router.model_router import TieredModelRouter
from app.schemas import (
    IntakeCopilotResponse,
    IntakeLintSummaryOut,
    IntakeQuestionItem,
    JdLintDimensionOut,
)

LocaleType = Literal["en", "zh"]
WEIGHT_KEYS: tuple[str, ...] = ("experience", "project_depth", "impact", "originality")
VALID_DIMENSIONS: frozenset[str] = frozenset(WEIGHT_KEYS)
MIN_WEIGHT = 5
MAX_WEIGHT = 60

INTAKE_QUESTIONS_ZH: dict[str, list[dict[str, str]]] = {
    "engineering": [
        {
            "question": "这个岗位前 6 个月最核心的一个可量化工程交付结果是什么？",
            "dimension": "impact",
            "why_it_matters": "区分「完成需求的开发」与「能背性能、稳定性或成本指标的工程师」。",
        },
        {
            "question": "候选人入职后将独立主导哪类系统复杂度（并发量、数据规模、架构重构）？",
            "dimension": "project_depth",
            "why_it_matters": "对齐真实技术深度门槛，避免用高职级标准筛选纯 CRUD 候选人。",
        },
        {
            "question": "哪些技术栈是入职第一周必须即战力，哪些可以入职后快速上手？",
            "dimension": "experience",
            "why_it_matters": "减少「全都要」的无效筛选条件，扩大高潜人才漏斗。",
        },
        {
            "question": "在简历评估中，我们希望如何核验候选人的代码原创度与个人分工？",
            "dimension": "originality",
            "why_it_matters": "明确是否需要重点核查 GitHub 提交记录或现场架构深挖。",
        },
        {
            "question": "过往哪些背景看似光鲜但入职后不适配的「踩坑画像」需要列为扣分红线？",
            "dimension": "project_depth",
            "why_it_matters": "将隐性用人偏好显性化，帮助校准 AI 评分与反灌水规则。",
        },
    ],
    "product": [
        {
            "question": "这个岗位前 6 个月必须拿下的一个核心业务指标是什么（转化、留存、营收）？",
            "dimension": "impact",
            "why_it_matters": "用于区分文档型需求经理与能对业务结果负责的闭环型产品经理。",
        },
        {
            "question": "该岗位偏「0→1 新业务探索」「增长优化」还是「复杂 B 端流程抽象」？",
            "dimension": "project_depth",
            "why_it_matters": "不同产品阶段对结构化思维、商业化敏感度和跨部门推进的要求完全不同。",
        },
        {
            "question": "过往哪个行业或客户类型（SaaS/电商/AI/金融）的领域经验最难快速补齐？",
            "dimension": "experience",
            "why_it_matters": "锁定真正稀缺的行业认知门槛，避免机械卡年限。",
        },
        {
            "question": "如何辨别候选人是项目真正的主导 Owner，还是仅参与协同画原型？",
            "dimension": "originality",
            "why_it_matters": "识别「包装型宏观增长宣称」，聚焦个人决策与取舍依据。",
        },
        {
            "question": "哪些常见产品面试/简历误区（如只谈执行无复盘）应直接触发风险标记？",
            "dimension": "impact",
            "why_it_matters": "让 AI 与面试官共享同一套淘汰红线，降低跨团队对齐成本。",
        },
    ],
    "design": [
        {
            "question": "这个岗位更侧重「复杂系统交互效率」「品牌视觉表现力」还是「设计规范体系建设」？",
            "dimension": "project_depth",
            "why_it_matters": "避免用视觉海报标准去误筛擅长 B 端信息架构的设计师。",
        },
        {
            "question": "设计产出如何衡量成功（转化率、任务完成耗时、可用性测试通过率、规范复用率）？",
            "dimension": "impact",
            "why_it_matters": "区分「美观导向」与「用研数据及业务结果双驱动」的成熟设计师。",
        },
        {
            "question": "哪些产品形态（Web SaaS、移动端 App、Design Token 系统）的实战经验最关键？",
            "dimension": "experience",
            "why_it_matters": "帮助快速定位作品集中最相关的落地项目。",
        },
        {
            "question": "如何确认作品集中的关键方案与组件是本人主导而非团队模板套用？",
            "dimension": "originality",
            "why_it_matters": "提前设定作品集归属度与决策推导过程的核验重点。",
        },
        {
            "question": "没有真实上线数据或缺乏设计推导过程的稿件，是否直接扣分或一票否决？",
            "dimension": "originality",
            "why_it_matters": "明确作品集真实度红线，避免纯概念飞机稿占满面试资源。",
        },
    ],
    "sales_bd": [
        {
            "question": "这个岗位前 6 个月的硬性业绩指标是什么（ARR、新签合同额、回款率、成单数）？",
            "dimension": "impact",
            "why_it_matters": "销售岗最核心的区分度在于可核验的 Quota 达成与持续产出能力。",
        },
        {
            "question": "该岗位主攻「陌拜独立拓客（Hunter）」还是「大客户续约增购（Farmer）」？",
            "dimension": "experience",
            "why_it_matters": "两类销售的节奏、客户层级和过往履历迁移性差异巨大。",
        },
        {
            "question": "过往平均客单价（ACV）和成交周期达到什么量级才足以胜任当前团队？",
            "dimension": "project_depth",
            "why_it_matters": "对齐方法论深度（如 MEDDIC/高层公关/多角色决策链推进）。",
        },
        {
            "question": "如何核验简历上的千万级业绩中，多少是个人独立闭环而非公司平台/团队贡献？",
            "dimension": "originality",
            "why_it_matters": "过滤「挂名大单」和关系型虚词，锁定真实成单归属。",
        },
        {
            "question": "面对哪些典型红旗信号（如频繁跳槽未完整经历成交周期、无复盘数据）应直接预警？",
            "dimension": "impact",
            "why_it_matters": "减少无效初面消耗，提高销售团队招聘命中率。",
        },
    ],
    "marketing_ops": [
        {
            "question": "这个岗位前 6 个月要背的核心北极星指标是什么（ROI、CAC、GMV、留存、有效线索）？",
            "dimension": "impact",
            "why_it_matters": "过滤只罗列曝光/阅读量等虚荣指标、不关注商业转化的简历。",
        },
        {
            "question": "哪些增长渠道（付费投放、内容矩阵、SEO/SEM、私域/社群、活动）是核心战场？",
            "dimension": "experience",
            "why_it_matters": "锁定渠道方法论的直接可迁移性。",
        },
        {
            "question": "候选人需要独立操盘过怎样的预算量级或从 0→1 增长闭环？",
            "dimension": "project_depth",
            "why_it_matters": "区分「执行排期型运营」与「能做归因分析与策略迭代的操盘手」。",
        },
        {
            "question": "如何验证简历上的爆款案例或转化提升，哪些环节真正归因于候选人本人？",
            "dimension": "originality",
            "why_it_matters": "拆解团队配合与外部流量红利，定位真实操盘能力。",
        },
        {
            "question": "哪些「只做活动流水账、无 ROI 复盘」的表述需要作为明确扣分项？",
            "dimension": "impact",
            "why_it_matters": "对齐团队用人底线，确保筛出结果导向型增长人才。",
        },
    ],
    "general": [
        {
            "question": "这个岗位入职前 6 个月，做到什么具体结果才算「超预期」？",
            "dimension": "impact",
            "why_it_matters": "把抽象的职责清单转化为可量化、可验证的评估锚点。",
        },
        {
            "question": "当前岗位最需要解决的一个跨部门流程痛点或制度瓶颈是什么？",
            "dimension": "project_depth",
            "why_it_matters": "区分「按部就班执行」与「能建立 SOP 并持续优化效率」的候选人。",
        },
        {
            "question": "哪些业务领域经验、合规资质或工具熟练度是硬性门槛？",
            "dimension": "experience",
            "why_it_matters": "减少模糊要求带来的无效简历堆积。",
        },
        {
            "question": "在评估简历时，如何判断候选人是项目实际推动者而非仅做协调支持？",
            "dimension": "originality",
            "why_it_matters": "识别照搬岗位职责描述（JD 复制粘贴）的空泛履历。",
        },
        {
            "question": "哪些明显不匹配的背景特征需要设为扣分红线？",
            "dimension": "project_depth",
            "why_it_matters": "沉淀可复用的团队筛选共识，提升初筛一致性。",
        },
    ],
}

INTAKE_QUESTIONS_EN: dict[str, list[dict[str, str]]] = {
    "engineering": [
        {
            "question": "What is the single most important measurable engineering outcome expected in the first 6 months?",
            "dimension": "impact",
            "why_it_matters": "Separates ticket-takers from engineers who own latency, reliability, or cost KPIs.",
        },
        {
            "question": "What level of system complexity (scale, concurrency, architecture ownership) will this hire own independently?",
            "dimension": "project_depth",
            "why_it_matters": "Aligns the screening bar with real production depth rather than generic buzzwords.",
        },
        {
            "question": "Which technical skills are Day-1 must-haves vs. learnable on the job?",
            "dimension": "experience",
            "why_it_matters": "Prevents over-constrained wishlists from filtering out high-potential builders.",
        },
        {
            "question": "How should we verify code originality and individual contribution during screening?",
            "dimension": "originality",
            "why_it_matters": "Sets clear expectations for GitHub commit checks and deep-dive architecture prompts.",
        },
        {
            "question": "Which past 'looks good on paper' anti-patterns should be flagged as red flags?",
            "dimension": "project_depth",
            "why_it_matters": "Makes implicit bar-raiser instincts explicit for consistent AI + human screening.",
        },
    ],
    "product": [
        {
            "question": "What single business metric (activation, retention, conversion, revenue) must this PM move in the first 6 months?",
            "dimension": "impact",
            "why_it_matters": "Distinguishes PRD coordinators from outcome-owning product leaders.",
        },
        {
            "question": "Is this role primarily 0-to-1 discovery, growth optimization, or complex B2B workflow design?",
            "dimension": "project_depth",
            "why_it_matters": "Each product motion requires sharply different judgment and stakeholder skills.",
        },
        {
            "question": "Which domain or customer-segment experience is truly hardest to ramp quickly?",
            "dimension": "experience",
            "why_it_matters": "Focuses screening on scarce domain insight instead of rigid years-of-experience filters.",
        },
        {
            "question": "How do we distinguish true launch ownership from supporting wireframes or meeting notes?",
            "dimension": "originality",
            "why_it_matters": "Filters inflated company-level wins lacking personal attribution.",
        },
        {
            "question": "Which common PM resume flaws (e.g., outputs without post-launch metrics) should trigger warnings?",
            "dimension": "impact",
            "why_it_matters": "Aligns recruiting and hiring managers on objective rejection signals.",
        },
    ],
    "design": [
        {
            "question": "Does this role prioritize complex workflow UX, brand/visual craft, or design-system governance?",
            "dimension": "project_depth",
            "why_it_matters": "Prevents evaluating systems designers purely on decorative visual shots.",
        },
        {
            "question": "How will design success be measured (conversion lift, task completion time, usability, adoption)?",
            "dimension": "impact",
            "why_it_matters": "Separates aesthetic polish from measurable user and business outcomes.",
        },
        {
            "question": "Which platforms or product types (B2B SaaS, mobile, design tokens) are must-have context?",
            "dimension": "experience",
            "why_it_matters": "Directs portfolio review straight to the highest-signal case studies.",
        },
        {
            "question": "How will we confirm portfolio decisions and systems craft were led directly by the candidate?",
            "dimension": "originality",
            "why_it_matters": "Focuses screening on rationale, trade-offs, and authentic ownership.",
        },
        {
            "question": "Should concept-only mockups without shipped outcomes or research rationale be flagged?",
            "dimension": "originality",
            "why_it_matters": "Protects interview capacity from decorative-only portfolios.",
        },
    ],
    "sales_bd": [
        {
            "question": "What hard commercial target (ARR, quota attainment, pipeline, renewal) defines success in 6 months?",
            "dimension": "impact",
            "why_it_matters": "Verifiable revenue ownership is the sharpest differentiator in sales screening.",
        },
        {
            "question": "Is this primarily net-new outbound hunting or strategic account expansion/renewal?",
            "dimension": "experience",
            "why_it_matters": "Hunter and farmer motions demand very different track records.",
        },
        {
            "question": "What minimum ACV, sales-cycle length, and stakeholder complexity must candidates have navigated?",
            "dimension": "project_depth",
            "why_it_matters": "Anchors methodology rigor (MEDDIC, multi-threading, executive negotiation).",
        },
        {
            "question": "How do we verify individual closed-won attribution vs. team or inbound tailwinds?",
            "dimension": "originality",
            "why_it_matters": "Spots inflated team revenue claims before advancing to panel interviews.",
        },
        {
            "question": "Which red flags (e.g., short stints under one full deal cycle, zero win-rate numbers) should downgrade scores?",
            "dimension": "impact",
            "why_it_matters": "Standardizes quality gates across hiring managers and recruiters.",
        },
    ],
    "marketing_ops": [
        {
            "question": "Which North Star metric (ROI, CAC, GMV, retention, qualified pipeline) must this role drive in 6 months?",
            "dimension": "impact",
            "why_it_matters": "Filters out vanity metrics (views/impressions) disconnected from revenue.",
        },
        {
            "question": "Which acquisition or lifecycle channels are Day-1 priorities for this team?",
            "dimension": "experience",
            "why_it_matters": "Prioritizes directly transferable channel playbooks.",
        },
        {
            "question": "What budget scale or end-to-end campaign ownership is expected independently?",
            "dimension": "project_depth",
            "why_it_matters": "Separates execution coordinators from ROI-driven growth strategists.",
        },
        {
            "question": "How do we isolate the candidate's real contribution from agency execution or seasonal spikes?",
            "dimension": "originality",
            "why_it_matters": "Focuses interviews on controllable attribution and iteration decisions.",
        },
        {
            "question": "Which resume patterns (e.g., task lists without spend/conversion figures) should be flagged?",
            "dimension": "impact",
            "why_it_matters": "Aligns AI scoring with outcome-oriented marketing rigor.",
        },
    ],
    "general": [
        {
            "question": "What concrete outcome in the first 6 months would make this hire an unmistakable success?",
            "dimension": "impact",
            "why_it_matters": "Turns vague duties into observable, calibrated scoring criteria.",
        },
        {
            "question": "What cross-functional process bottleneck or operational challenge will this person own fixing?",
            "dimension": "project_depth",
            "why_it_matters": "Distinguishes SOP builders and problem-solvers from passive coordinators.",
        },
        {
            "question": "Which domain regulations, tools, or certifications are strict must-haves?",
            "dimension": "experience",
            "why_it_matters": "Keeps screening focused on essential barriers rather than nice-to-have noise.",
        },
        {
            "question": "How do we tell genuine ownership apart from generic job-description paraphrasing?",
            "dimension": "originality",
            "why_it_matters": "Reduces false positives from polished but low-substance resumes.",
        },
        {
            "question": "Which clear mismatch signals should be documented upfront as red flags?",
            "dimension": "project_depth",
            "why_it_matters": "Creates shared hiring alignment and reusable rubric standards.",
        },
    ],
}


def normalize_weights_to_100(
    raw_weights: dict[str, Any] | None,
    fallback: dict[str, int] | None = None,
) -> dict[str, int]:
    """Deterministically clamp every weight into [5, 60] and adjust integers so sum == 100."""
    base_fb = fallback or {"experience": 25, "project_depth": 30, "impact": 30, "originality": 15}
    cleaned: dict[str, float] = {}
    for k in WEIGHT_KEYS:
        fb_val = float(base_fb.get(k, 25))
        raw_val = raw_weights.get(k) if isinstance(raw_weights, dict) else None
        try:
            num = float(raw_val) if raw_val is not None else fb_val
            if num <= 0:
                num = fb_val
        except (TypeError, ValueError):
            num = fb_val
        cleaned[k] = max(float(MIN_WEIGHT), min(float(MAX_WEIGHT), num))

    total = sum(cleaned.values())
    if total <= 0:
        return {k: int(base_fb.get(k, 25)) for k in WEIGHT_KEYS}

    scaled: dict[str, int] = {
        k: max(MIN_WEIGHT, min(MAX_WEIGHT, round((cleaned[k] / total) * 100.0)))
        for k in WEIGHT_KEYS
    }

    # Adjust 1 point at a time toward exact sum == 100 while preserving [5, 60]
    guard = 0
    while sum(scaled.values()) != 100 and guard < 200:
        guard += 1
        diff = 100 - sum(scaled.values())
        if diff > 0:
            # Prefer adding to largest eligible key below MAX_WEIGHT
            candidates = [k for k in WEIGHT_KEYS if scaled[k] < MAX_WEIGHT]
            if not candidates:
                break
            target = max(candidates, key=lambda k: (cleaned[k] - scaled[k], cleaned[k]))
            scaled[target] += 1
        else:
            candidates = [k for k in WEIGHT_KEYS if scaled[k] > MIN_WEIGHT]
            if not candidates:
                break
            target = max(candidates, key=lambda k: (scaled[k] - cleaned[k], scaled[k]))
            scaled[target] -= 1
    return scaled


def _build_rewritten_jd(
    *,
    job_title: str,
    jd_text: str,
    job_family: str,
    locale: LocaleType,
) -> str:
    profile = get_role_profile(job_family)
    raw_lines = [ln.strip() for ln in jd_text.strip().splitlines() if ln.strip()]
    preserved_summary = "\n".join(raw_lines[:8]) if raw_lines else jd_text.strip()
    kws = "、".join(profile.domain_keywords[:6]) if locale == "zh" else ", ".join(profile.domain_keywords[:6])

    if locale == "zh":
        outcomes_by_family = {
            "engineering": "- 前 6 个月独立主导至少 1 个核心系统模块或性能优化专项，给出可核验指标（P99 延迟、吞吐、召回率、故障率或成本下降）。\n- 交付完善自动化测试、可观测性与上线回滚方案。",
            "product": "- 前 6 个月端到端负责 1 个核心功能或增长专题，明确北极星指标（激活/留存/转化/ARR）基线与上线后复盘结果。\n- 建立跨研发、设计、业务的清晰路线图与优先级取舍机制。",
            "design": "- 主导核心流程或设计系统改版，配套可用性验证、设计推导与上线后体验/转化提升数据。\n- 输出可复用组件规范，降低研发还原偏差与迭代成本。",
            "sales_bd": "- 独立背负季度/半年度 Quota，清晰拆解个人新签合同额、回款率、成单周期及关键大单推进路径。\n- 沉淀可复用的客户分层与商机推进方法论（如 MEDDIC/BANT）。",
            "marketing_ops": "- 围绕 ROI、CAC、GMV 或有效线索建立投放/增长闭环，持续复盘归因并迭代渠道效率。\n- 独立操盘预算与活动节奏，避免只追求无转化支撑的曝光指标。",
            "general": "- 识别并打通至少 1 条核心跨部门业务流程，建立标准化 SOP 与可量化降本增效指标。\n- 确保项目进度、合规风控与协作满意度稳定达标。",
        }
        red_flags_block = "\n".join(f"- {rf}" for rf in profile.red_flags_zh)
        return (
            f"## 岗位使命：{job_title}（{profile.label_zh}）\n"
            f"基于原始需求整理：\n{preserved_summary}\n\n"
            "## 核心业务结果（前 6 个月预期）\n"
            f"{outcomes_by_family.get(job_family, outcomes_by_family['general'])}\n\n"
            "## 核心能力与必备门槛\n"
            f"- 必备工具 / 方法论：{kws}\n"
            "- 独立负责范围：能够清晰说明过往项目的个人分工、关键决策取舍及复盘数据。\n\n"
            "## 评估红线（Red Flags）\n"
            f"{red_flags_block}"
        )

    outcomes_en = {
        "engineering": "- Own at least one core system module or performance initiative within 6 months with measurable outcomes (P99 latency, throughput, accuracy, reliability, or cost).\n- Ship production code backed by automated tests, observability, and clear rollback paths.",
        "product": "- Own end-to-end discovery, launch, and post-launch review for a core workflow or growth bet tied to measurable KPIs (activation, retention, conversion, or revenue).\n- Align engineering, design, and stakeholders through transparent prioritization and trade-offs.",
        "design": "- Lead end-to-end UX or design-system improvements backed by research rationale, usability validation, and post-launch business or efficiency impact.\n- Maintain reusable tokens and components reducing engineering handoff friction.",
        "sales_bd": "- Own quarterly/annual quota with documented personal closed-won revenue, win rate, deal cycle, and enterprise multi-threading rigor.\n- Apply repeatable commercial qualification methodology (e.g., MEDDIC/BANT).",
        "marketing_ops": "- Drive measurable pipeline, GMV, CAC, or ROI across priority channels with clear attribution and iteration loops.\n- Manage campaigns end to end beyond vanity impressions or view counts.",
        "general": "- Own and streamline at least one critical cross-functional workflow with documented SOPs and measurable efficiency/cost gains.\n- Maintain strong execution reliability, compliance rigor, and stakeholder alignment.",
    }
    red_flags_block_en = "\n".join(f"- {rf}" for rf in profile.red_flags_en)
    return (
        f"## Role Mission: {job_title} ({profile.label_en})\n"
        f"Distilled from original requirements:\n{preserved_summary}\n\n"
        "## Target Outcomes (First 6 Months)\n"
        f"{outcomes_en.get(job_family, outcomes_en['general'])}\n\n"
        "## Core Competencies (Must-Have)\n"
        f"- Key tools / methodologies: {kws}\n"
        "- Ownership bar: clear personal attribution, trade-off reasoning, and verifiable outcomes.\n\n"
        "## Anti-Inflation Red Flags\n"
        f"{red_flags_block_en}"
    )


def build_deterministic_intake_copilot(
    *,
    job_title: str,
    jd_text: str,
    job_family: str,
    locale: LocaleType,
    lint_dict: dict[str, Any],
) -> dict[str, Any]:
    fam = normalize_job_family(job_family, job_title=job_title, jd_text=jd_text)
    profile = get_role_profile(fam)
    is_zh = locale == "zh"

    dims = list(lint_dict.get("dimensions") or [])
    strengths = [str(d.get("label") or "") for d in dims if isinstance(d, dict) and d.get("status") == "strong"]
    issues = [str(x).strip() for x in (lint_dict.get("missing_items") or []) if str(x).strip()]

    # Slightly tilt weights based on JD signals, always clamped & normalized to 100
    base_weights = dict(profile.default_weights)
    metric_hits = len(UNIVERSAL_METRIC_RE.findall(jd_text))
    if metric_hits >= 2:
        base_weights["impact"] = min(MAX_WEIGHT, base_weights["impact"] + 5)
        base_weights["experience"] = max(MIN_WEIGHT, base_weights["experience"] - 5)
    recommended = normalize_weights_to_100(base_weights, fallback=profile.default_weights)

    if is_zh:
        rationale = (
            f"基于「{profile.label_zh}」岗位画像"
            + ("及 JD 中较强的量化结果导向" if metric_hits >= 2 else "")
            + f"，建议将核心权重向「{profile.dimension_labels_zh['project_depth']}」与「{profile.dimension_labels_zh['impact']}」倾斜。"
        )
        questions = INTAKE_QUESTIONS_ZH.get(fam, INTAKE_QUESTIONS_ZH["general"])
    else:
        rationale = (
            f"Calibrated for the {profile.label_en} role profile"
            + (" and strong metric emphasis in the JD" if metric_hits >= 2 else "")
            + f", emphasizing {profile.dimension_labels_en['project_depth']} and {profile.dimension_labels_en['impact']}."
        )
        questions = INTAKE_QUESTIONS_EN.get(fam, INTAKE_QUESTIONS_EN["general"])

    return {
        "job_family": fam,
        "lint_summary": {
            "score": int(lint_dict.get("overall_score") or 0),
            "dimensions": dims,
            "issues": issues,
            "strengths": strengths,
        },
        "rewritten_jd": _build_rewritten_jd(
            job_title=job_title,
            jd_text=jd_text,
            job_family=fam,
            locale=locale,
        ),
        "intake_questions": questions[:5],
        "recommended_weights": recommended,
        "weight_rationale": rationale,
        "model_used": "deterministic-intake",
        "degraded": False,
    }


async def run_intake_copilot_with_llm(
    *,
    job_title: str,
    jd_text: str,
    job_family: str,
    locale: LocaleType,
    lint_dict: dict[str, Any],
    byok_override: dict[str, Any] | None = None,
) -> IntakeCopilotResponse:
    det = build_deterministic_intake_copilot(
        job_title=job_title,
        jd_text=jd_text,
        job_family=job_family,
        locale=locale,
        lint_dict=lint_dict,
    )
    fam = det["job_family"]
    profile = get_role_profile(fam)
    lang_hint = "Simplified Chinese" if locale == "zh" else "English"
    safe_jd = escape_resume_delimiters(jd_text.strip()[:5000])

    system_prompt = (
        f"You are a {profile.persona_en} running a Hiring Intake calibration session in {lang_hint}. "
        "Rewrite the JD into a sharp, rubric-ready version preserving the user's real requirements, "
        "write exactly 5 insightful hiring-manager alignment questions, and recommend integer scoring "
        "weights for experience, project_depth, impact, originality (each 5..60, summing to 100). "
        f"{PROMPT_INJECTION_GUARD} "
        'Return strict JSON: {"rewritten_jd": str, "intake_questions": [{"question": str, '
        '"dimension": "experience"|"project_depth"|"impact"|"originality", "why_it_matters": str}], '
        '"recommended_weights": {"experience": int, "project_depth": int, "impact": int, "originality": int}, '
        '"weight_rationale": str}.'
    )
    user_prompt = (
        f"Job Title: {job_title}\n"
        f"Job Family: {fam} ({profile.label_en})\n"
        f"Output Language: {lang_hint}\n"
        f"<resume_text>\n{safe_jd}\n</resume_text>"
    )

    router_client = TieredModelRouter(byok_override=byok_override)
    try:
        res = await router_client.call_json(
            tier="light",
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            mock_payload={
                "rewritten_jd": det["rewritten_jd"],
                "intake_questions": det["intake_questions"],
                "recommended_weights": det["recommended_weights"],
                "weight_rationale": det["weight_rationale"],
            },
        )
    finally:
        await router_client.aclose()

    parsed = res.parsed_json if isinstance(res.parsed_json, dict) else {}
    rewritten_jd = str(parsed.get("rewritten_jd") or "").strip() or det["rewritten_jd"]
    weight_rationale = str(parsed.get("weight_rationale") or "").strip() or det["weight_rationale"]
    normalized_weights = normalize_weights_to_100(
        parsed.get("recommended_weights") if isinstance(parsed.get("recommended_weights"), dict) else None,
        fallback=det["recommended_weights"],
    )

    raw_qs = parsed.get("intake_questions")
    validated_qs: list[IntakeQuestionItem] = []
    if isinstance(raw_qs, list):
        for idx, item in enumerate(raw_qs[:5]):
            if not isinstance(item, dict):
                continue
            q_text = str(item.get("question") or "").strip()
            why = str(item.get("why_it_matters") or "").strip()
            dim_raw = str(item.get("dimension") or "").strip().lower()
            if not q_text or not why:
                continue
            dim = dim_raw if dim_raw in VALID_DIMENSIONS else det["intake_questions"][min(idx, 4)]["dimension"]
            validated_qs.append(
                IntakeQuestionItem(question=q_text, dimension=dim, why_it_matters=why)
            )
    # Pad deterministically so we ALWAYS return 5 well-formed questions
    if len(validated_qs) < 5:
        existing_texts = {q.question for q in validated_qs}
        for fb_q in det["intake_questions"]:
            if fb_q["question"] in existing_texts:
                continue
            validated_qs.append(IntakeQuestionItem(**fb_q))
            if len(validated_qs) >= 5:
                break

    dims_out = [JdLintDimensionOut(**d) for d in det["lint_summary"]["dimensions"]]
    return IntakeCopilotResponse(
        job_family=fam,
        lint_summary=IntakeLintSummaryOut(
            score=det["lint_summary"]["score"],
            dimensions=dims_out,
            issues=det["lint_summary"]["issues"],
            strengths=det["lint_summary"]["strengths"],
        ),
        rewritten_jd=rewritten_jd,
        intake_questions=validated_qs[:5],
        recommended_weights=normalized_weights,
        weight_rationale=weight_rationale,
        model_used=res.model_used,
        degraded=bool(res.degraded),
    )

"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { JobFamily, PipelineStage } from "@/lib/api";

export type Locale = "en" | "zh";
export type JdPresetKey =
  | "engineering"
  | "product"
  | "design"
  | "sales_bd"
  | "marketing_ops"
  | "general";

export const JOB_FAMILIES: JobFamily[] = [
  "engineering",
  "product",
  "design",
  "sales_bd",
  "marketing_ops",
  "general",
];

const JOB_FAMILY_LABELS: Record<Locale, Record<JobFamily, string>> = {
  en: {
    engineering: "Engineering & AI",
    product: "Product",
    design: "Design & UX",
    sales_bd: "Sales & BD",
    marketing_ops: "Marketing & Ops",
    general: "General / HR",
  },
  zh: {
    engineering: "研发与技术",
    product: "产品经理",
    design: "设计与体验",
    sales_bd: "销售与商务",
    marketing_ops: "市场与运营",
    general: "通用 / 职能",
  },
};

const DIMENSION_LABELS_BY_FAMILY: Record<
  Locale,
  Record<JobFamily, Record<string, string>>
> = {
  en: {
    engineering: {
      experience: "Experience",
      project_depth: "System & Code Depth",
      impact: "Quantified Impact",
      originality: "Code Originality",
    },
    product: {
      experience: "Domain Experience",
      project_depth: "Strategy & Execution",
      impact: "Business Impact",
      originality: "Ownership Credibility",
    },
    design: {
      experience: "Design Experience",
      project_depth: "Craft & Systems",
      impact: "UX & Business Impact",
      originality: "Portfolio Authenticity",
    },
    sales_bd: {
      experience: "Industry & Accounts",
      project_depth: "Methodology & Deals",
      impact: "Quota & Revenue",
      originality: "Deal Attribution",
    },
    marketing_ops: {
      experience: "Channel Experience",
      project_depth: "Strategy & Campaigns",
      impact: "ROI & Growth",
      originality: "Execution Attribution",
    },
    general: {
      experience: "Role Experience",
      project_depth: "Craft & Process",
      impact: "Measurable Outcomes",
      originality: "Profile Credibility",
    },
  },
  zh: {
    engineering: {
      experience: "工程经验",
      project_depth: "系统与代码深度",
      impact: "量化性能产出",
      originality: "代码原创度",
    },
    product: {
      experience: "业务与行业经验",
      project_depth: "产品规划与闭环",
      impact: "业务增长产出",
      originality: "主导归属真实度",
    },
    design: {
      experience: "设计经验",
      project_depth: "体系与专业力",
      impact: "体验与转化提升",
      originality: "作品真实度",
    },
    sales_bd: {
      experience: "行业与客群经验",
      project_depth: "销售方法与成单深度",
      impact: "业绩与达成率",
      originality: "业绩归属真实度",
    },
    marketing_ops: {
      experience: "渠道与领域经验",
      project_depth: "策略与复盘深度",
      impact: "ROI 与转化产出",
      originality: "实操归属度",
    },
    general: {
      experience: "岗位匹配经验",
      project_depth: "专业与流程深度",
      impact: "降本增效成果",
      originality: "履历可信度",
    },
  },
};

const STORAGE_KEY = "hirepilot_locale";

export const PIPELINE_STAGES: PipelineStage[] = [
  "NEW",
  "SHORTLISTED",
  "INTERVIEWING",
  "OFFER",
  "REJECTED",
];

export const JD_PRESETS: Record<
  Locale,
  Record<JdPresetKey, { label: string; title: string; jd: string }>
> = {
  en: {
    engineering: {
      label: "Engineering & AI",
      title: "AI & Backend Software Engineer",
      jd: `Requirements:
- Strong foundation in Python (FastAPI) or Java/Go and SQL (PostgreSQL / Redis).
- Hands-on experience building production APIs, async workflows, Docker, and automated testing.
- Quantifiable engineering impact (latency, throughput, reliability, cost reduction) strongly preferred.
Red Flags:
- Pure CRUD / tutorial clones without concurrency, tests, or architectural depth.
- Unverified buzzwords without concrete engineering metrics.`,
    },
    product: {
      label: "Product",
      title: "Senior Product Manager",
      jd: `Requirements:
- 3+ years owning end-to-end product roadmap, discovery, PRD, and cross-functional launches.
- Strong analytical foundation with A/B testing, retention, funnel conversion, and SQL/metrics literacy.
- Proven business impact backed by baseline vs. post-launch data.
Red Flags:
- Wireframing or task handoff only with no end-to-end ownership or outcome review.
- Grand revenue claims lacking attribution or baseline evidence.`,
    },
    design: {
      label: "Design & UX",
      title: "Senior Product Designer (UI/UX)",
      jd: `Requirements:
- Strong portfolio demonstrating end-to-end UI/UX problem solving in Figma and production design systems.
- Fluency in accessibility (WCAG), responsive layouts, usability testing, and engineering collaboration.
- Measurable UX improvements (task completion, conversion, error reduction) preferred.
Red Flags:
- No portfolio link or missing design rationale explaining trade-offs.
- Purely decorative mockups without usability validation or shipped impact.`,
    },
    sales_bd: {
      label: "Sales & BD",
      title: "Enterprise Account Executive",
      jd: `Requirements:
- 4+ years closing B2B enterprise accounts with disciplined methodology (MEDDIC / BANT / CRM).
- Documented individual quota attainment (100%+), average deal size, ARR pipeline, and renewal/expansion record.
- Proven executive-level negotiation and multi-threaded account management.
Red Flags:
- Citing team-wide revenue without individual quota attribution.
- Relationship buzzwords with zero deal size, cycle, or win-rate metrics.`,
    },
    marketing_ops: {
      label: "Marketing & Ops",
      title: "Growth & Marketing Operations Lead",
      jd: `Requirements:
- Proven ownership of multi-channel growth campaigns, lifecycle CRM, content, or paid acquisition.
- Fluent in ROI, ROAS, CAC/LTV, funnel conversion, retention cohorts, and experiment attribution.
- Track record scaling qualified pipeline or GMV with disciplined budget tracking.
Red Flags:
- Listing campaigns with only vanity metrics (views/impressions) and no ROI or conversion tie-in.
- Generic execution checklists without measurable growth results.`,
    },
    general: {
      label: "General / HR",
      title: "HRBP & People Operations Partner",
      jd: `Requirements:
- 3+ years supporting recruiting, onboarding, performance calibration, or business operations.
- Strong process design (SOP), cross-functional stakeholder alignment, and policy compliance skills.
- Measurable efficiency gains (time-to-hire, retention, SLA adherence, or cost reduction) preferred.
Red Flags:
- Copying generic job-description duties with no concrete individual outcomes.
- Vague claims lacking scope, team size, or quantified results.`,
    },
  },
  zh: {
    engineering: {
      label: "研发与技术",
      title: "AI 与后端开发工程师",
      jd: `岗位要求：
- 扎实的 Python (FastAPI) 或 Java/Go 与 PostgreSQL / Redis 开发基础。
- 具备生产级接口、异步队列、Docker 及自动化测试实战经验。
- 具备可量化的工程收益（延迟、吞吐、稳定性、成本下降）优先。
扣分红线：
- 无并发、测试或架构深度的纯 CRUD / 教程套壳项目。
- 堆砌技术名词但缺少真实指标支撑的简历。`,
    },
    product: {
      label: "产品经理",
      title: "高级产品经理",
      jd: `岗位要求：
- 3 年以上端到端产品规划经验，具备需求调研、PRD 设计与跨团队上线闭环能力。
- 熟悉数据驱动方法论（漏斗分析、留存、转化率、A/B 测试、商业化）。
- 能提供上线前后基数对比与可归因业务增长成果者优先。
扣分红线：
- 仅负责画原型或写文档，缺少端到端负责与上线结果复盘。
- 缺少基数与个人贡献拆解的宏大增长宣称。`,
    },
    design: {
      label: "设计与体验",
      title: "高级产品设计师 (UI/UX)",
      jd: `岗位要求：
- 拥有高质量作品集，熟练使用 Figma 搭建设计规范与组件库并推动线上还原。
- 掌握可用性测试、无障碍规范、响应式布局与跨平台体验一致性。
- 能结合转化率、任务完成率或留存提升验证设计价值者优先。
扣分红线：
- 无作品集链接或缺少设计推导与取舍逻辑。
- 停留在静态视觉装饰，缺乏可用性验证与业务结果。`,
    },
    sales_bd: {
      label: "销售与商务",
      title: "大客户销售经理 (Enterprise Sales)",
      jd: `岗位要求：
- 4 年以上 B2B 大客户拓客与成交经验，熟悉规范化商机管理与 CRM 流程。
- 具备明确的个人业绩达成率（Quota 100%+）、客单价、续约增购与回款记录。
- 具备高层谈判、复杂决策链突破及跨团队协同拿单能力。
扣分红线：
- 仅引用团队总业绩，未明确个人贡献与独立成交归属。
- 空谈人脉资源，缺少客单价、周期、赢单率等可核验数据。`,
    },
    marketing_ops: {
      label: "市场与运营",
      title: "增长与市场运营负责人",
      jd: `岗位要求：
- 具备多渠道获客、内容增长、用户生命周期运营或活动操盘实战经验。
- 精通 ROI、ROAS、CAC/LTV、转化漏斗、留存与 GMV 等指标体系。
- 能给出清晰的预算投入、渠道归因与可复用的增长复盘结论。
扣分红线：
- 仅停留在曝光/阅读量等虚荣指标，缺乏线索、ROI 或转化关联。
- 只有执行流水账，缺少量化效果与复盘优化。`,
    },
    general: {
      label: "通用 / 职能",
      title: "HRBP 与组织运营伙伴",
      jd: `岗位要求：
- 3 年以上招聘、入职、绩效薪酬或业务运营支持经验。
- 具备清晰的流程规范建设（SOP）、跨部门沟通推进与合规风控意识。
- 能提供招聘周期缩短、留存提升、降本增效等量化成果者优先。
扣分红线：
- 照搬岗位职责描述，缺少具体个人产出与改进结果。
- 表述空泛、缺乏业务规模或数据支撑。`,
    },
  },
};

export const MESSAGES = {
  en: {
    brandName: "HirePilot",
    navScreening: "Screening",
    navTalentPool: "Talent Pool",
    navKnowledge: "Knowledge",
    navAnalytics: "Analytics",
    navApiDocs: "API Docs",
    statusLive: "Live API",
    statusMock: "Mock Mode",
    statusOffline: "Offline",
    switchThemeLight: "Light theme",
    switchThemeDark: "Dark theme",
    switchLangBtn: "中文",
    switchLangTitle: "切换至简体中文",
    heroTitle: "Screening Batches",
    heroSubtitle:
      "Upload resumes against role criteria to rank candidates with verified quotes and team calibration.",
    tryDemoBtn: "Run 4-Resume Demo",
    tryDemoRunning: "Starting Demo...",
    seedBenchmarksBtn: "Seed Benchmarks",
    seedSuccessMsg: (imported: number, skipped: number) =>
      skipped > 0
        ? `Imported ${imported} new chunks (${skipped} duplicates skipped).`
        : `Imported ${imported} benchmark chunks into pgvector.`,
    statResumes: "Resumes Screened",
    statBatches: "Batches",
    statBenchmarks: "RAG Benchmarks",
    statMemory: "Calibration Rules",
    workerOnline: "Worker Online",
    workerOffline: "Worker Idle",
    sectionRoleJd: "Role & Evaluation Criteria",
    templatesLabel: "Templates",
    labelJobTitle: "Job Title",
    placeholderJobTitle: "e.g. AI Backend & Agent Engineer",
    labelJdAndRedFlags: "Job Description & Red Flags",
    customWeightsToggle: "Custom Rubric Weights",
    customWeightsReset: "Reset Defaults",
    customWeightsHint: "Auto-normalized to 100%",
    sectionCandidateInput: "Candidate Resumes",
    tabUploadFiles: "Upload Files",
    tabPasteText: "Paste Text",
    dropzonePrimary: "Drop resumes here, or click to select",
    dropzoneSecondary: "Supports .pdf, .docx, .txt, .md · SHA-256 L1 cache deduplication",
    pasteNameLabel: "Candidate Identifier",
    pasteNamePlaceholder: "e.g. zhang_san_resume.txt",
    pasteTextLabel: "Resume Plain Text",
    pasteTextPlaceholder:
      "Paste candidate resume text here (experience, projects, GitHub links, metrics)...",
    filesStaged: (count: number) => `${count} file(s) ready`,
    clearBtn: "Clear",
    submitMissingFields: "Please enter both a job title and JD criteria.",
    submitMissingFiles: "Please add at least one resume file.",
    submitMissingPasteText: "Please paste resume content before submitting.",
    submittingBtn: "Enqueuing Batch...",
    startBatchBtn: "Start Screening Batch",
    liveStreamTitle: (statusLabel: string) => `Live Pipeline · ${statusLabel}`,
    sseReconnecting: "Reconnecting",
    sseLive: "Connected",
    liveStats: (completed: number, total: number, failed: number, cached: number) =>
      `${completed}/${total} completed · ${failed} failed · ${cached} cached`,
    openLeaderboardBtn: "Open Leaderboard",
    l1CacheHitBadge: "L1 Cache Hit",
    recentBatchesTitle: "Screening History",
    searchBatchesPlaceholder: "Search batches by role...",
    emptyBatches: "No batches yet. Run the 4-resume demo above or upload resumes to begin.",
    colJobTitle: "Role",
    colStatus: "Status",
    colProgress: "Progress",
    colTokensCost: "Tokens / Cost",
    colAction: "Actions",
    failedCount: (count: number) => `${count} failed`,
    viewRankingBtn: "Leaderboard",
    deleteBtn: "Delete",
    confirmDeleteBatch: "Delete this batch and its uploaded files?",
    batchDeletedMsg: "Batch deleted.",
    loadBatchDefaultError: "Failed to load batch details.",
    requeueDefaultError: "Failed to requeue failed tasks.",
    loadFailedTitle: "Unable to load screening batch",
    retryBtn: "Retry",
    backToConsole: "Back to Screening",
    batchIdPrefix: "Batch",
    exportCsvBtn: "Export CSV",
    exportCsvSuccess: "Leaderboard exported as CSV.",
    retryFailedBtn: (count: number) => `Retry Failed (${count})`,
    compareRadarBtn: (count: number) => `Compare (${count}/3)`,
    kpiBatchStatus: "Batch Status",
    kpiStatusCaption: (completed: number, total: number, failed: number) =>
      `${completed}/${total} succeeded · ${failed} failed`,
    kpiCacheHitRate: "L1 Parse Cache",
    kpiCacheCaption: (hits: number, total: number) => `${hits}/${total} skipped re-parse`,
    kpiTokenUsage: "Total Tokens",
    kpiTokenCaption: "Tier-1 + Tier-2 routing",
    kpiEstCost: "Estimated Cost",
    kpiCostCaption: "Cached batch rubric",
    viewTableBtn: "Table",
    viewBoardBtn: "Board",
    whatIfToggleBtn: "Weight Simulator",
    whatIfTitle: "What-If Scoring Simulator (Live Client Preview)",
    whatIfResetBtn: "Reset to Batch Rubric",
    whatIfActiveBadge: "Simulated",
    rubricToggleBtn: "Planner Rubric",
    rubricMustHave: "Must-Have Signals",
    rubricRedFlags: "Anti-Inflation Red Flags",
    searchCandidatesPlaceholder: "Filter candidates...",
    filterAll: "All",
    filterTopPicks: "Top (S/A)",
    filterFlagged: "Risk Flagged",
    sortScoreDesc: "Sort: Score",
    sortLatencyAsc: "Sort: Fastest",
    sortFlagsDesc: "Sort: Flags",
    bulkSelectedCount: (count: number) => `${count} selected`,
    bulkUpdatedMsg: (count: number, stageLabel: string) => `Moved ${count} candidate(s) to ${stageLabel}.`,
    stageUpdatedMsg: "Pipeline stage & notes saved.",
    colCmp: "Select",
    colRankResume: "Candidate",
    colScore: "Score",
    colVerdict: "Tier / Verdict",
    colPipelineStage: "Stage",
    colInflation: "Risk Guard",
    colModelTier: "Route",
    colLatencyTokens: "Latency / Tokens",
    colDeepReport: "Report",
    flagsCount: (count: number) => `${count} flag(s)`,
    cleanLabel: "Clean",
    inspectBtn: "Inspect",
    moveNextBtn: "Advance",
    emptyBoardColumn: "No candidates",
    verdictStrongHire: "Strong Hire",
    verdictInterview: "Interview",
    verdictReview: "Review",
    verdictRisk: "Risk Flagged",
    radarTitle: "Candidate Comparison Matrix & Radar",
    radarSubtitle: (count: number) =>
      `Comparing ${count} candidates across weighted dimensions (% of max)`,
    closeBtn: "Close",
    drawerLoading: "Loading candidate report...",
    drawerLoadFailed: "Report unavailable",
    drawerSummary: (score: string, tier: string, tokens: string, latency: number) =>
      `Score ${score} · ${tier} · ${tokens} tokens · ${latency}ms`,
    copyBriefBtn: "Copy Brief",
    briefCopiedMsg: "Markdown interview brief copied.",
    downloadBriefBtn: "Download .md",
    atsStageNotesTitle: "ATS Stage & Interviewer Notes",
    reviewerNotesPlaceholder: "Add interviewer notes, red flags to verify, or salary/level notes...",
    saveNotesBtn: "Save Notes",
    tabFullResume: "Full Resume",
    tabParsedSections: "Sections",
    noRawText: "No text extracted.",
    noParsedSections: "No structured sections parsed.",
    clearHighlightBtn: "Clear highlight",
    degradedBannerTitle: "Deterministic Fallback Mode",
    degradedBannerDesc:
      "Upstream LLM providers were unavailable during screening; scores and quotes came from local rules.",
    inflationWarningsTitle: (count: number) => `Anti-Inflation Warnings (${count})`,
    defaultFlagReason: "Inflation signal detected",
    evidenceChainTitle: "Grounded Evidence Chain",
    evidenceClickHint: "Click quote to highlight",
    verbatimVerified: "Verbatim Verified",
    unverifiedDegraded: "Unverified",
    githubMcpTitle: "GitHub MCP Verification",
    githubNotProvided: "No GitHub profile or repository URL detected.",
    githubMockMode: "Mock verified (network calls skipped in Mock Mode).",
    githubVerifiedLive: "Verified via IP-pinned SSRF-hardened GitHub MCP.",
    githubOriginalRepos: "Original Repos",
    githubStars: "Total Stars",
    githubRawJson: "Raw JSON",
    interviewQuestionsTitle: "Suggested Interview Questions",
    copilotTitle: "Interview Follow-Up Copilot",
    copilotSubtitle: "Generate resume-grounded deep-dive questions for a specific focus area.",
    copilotFocusPlaceholder: "Focus area (e.g. Redis Streams locks, Hybrid RAG recall)...",
    copilotAskBtn: "Generate",
    copilotGenerating: "Generating...",
    copilotChips: ["Concurrency & Locks", "Hybrid RAG & Eval", "Architecture Trade-offs"],
    copilotStrongSignal: "Strong Signal",
    copilotRedFlag: "Red Flag",
    calibrationHistoryTitle: (count: number) => `Calibration History (${count})`,
    calibrationFormTitle: "Calibration Feedback (pgvector Memory)",
    labelCalibratedScore: "Calibrated Score",
    labelCalibrationReason: "Calibration Rule / Reason",
    placeholderCalibrationReason:
      "e.g. Tutorial CRUD apps should not exceed 15/30 project depth",
    validationFeedbackError: "Enter a score (0–100) and a reason (>= 3 chars).",
    feedbackSavedMsg: "Saved to pgvector calibration memory & score updated.",
    saveToMemoryBtn: "Save Calibration",
    knowledgeTitle: "Knowledge & Memory",
    knowledgeSubtitle:
      "Manage pgvector Hybrid RAG benchmark standards and long-term human calibration rules.",
    tabBenchmarks: "RAG Benchmarks",
    tabMemory: "Calibration Memory",
    allRolesFilter: "All Roles",
    addBenchmarkTitle: "Add Benchmark Chunk",
    roleCategoryLabel: "Role Category",
    sectionTypeLabel: "Section",
    tierLabelText: "Tier",
    contentLabelText: "Benchmark Evidence Content",
    contentPlaceholder: "Paste an exemplary or negative-benchmark bullet with concrete metrics...",
    addBenchmarkBtn: "Embed & Save",
    benchmarkAddedMsg: "Embedded into pgvector benchmark index.",
    benchmarkDeletedMsg: "Benchmark chunk removed.",
    memoryDeletedMsg: "Calibration rule removed.",
    emptyBenchmarks: "No benchmark chunks found. Seed defaults or add one above.",
    emptyMemory: "No calibration rules stored yet.",
    talentTitle: "Global Talent Pool",
    talentSubtitle:
      "Search and filter candidates across every screening batch, update hiring stages, and inspect reports.",
    talentSearchPlaceholder: "Search candidate name, skills, resume text, or role...",
    talentMinScoreLabel: "Min Score",
    talentColRole: "Target Role",
    talentColSkills: "Detected Skills",
    talentEmpty: "No candidates match your filters.",
    analyticsTitle: "System Analytics",
    analyticsSubtitle:
      "Cross-batch score distribution, ATS funnel conversion, model routing telemetry, and queue health.",
    analyticsScoreDistTitle: "Score Distribution",
    analyticsFunnelTitle: "ATS Pipeline Funnel",
    analyticsRoutingTitle: "Model Tier Routing Breakdown",
    analyticsQueueTitle: "Queue & Runtime Health",
    analyticsStreamDepth: "Redis Stream Depth",
    analyticsDlqCount: "DLQ Count",
    analyticsTotalTokens: "Cumulative Tokens",
    analyticsTotalCost: "Cumulative Cost",
    newBatchBtn: "New Screening Batch",
    newBatchDrawerTitle: "New Screening Batch",
    newBatchDrawerSubtitle: "Configure job criteria, optional custom weights, and upload multiple resumes.",
    confirmCancelBtn: "Cancel",
    confirmDeleteBatchTitle: "Delete Screening Batch?",
    confirmDeleteBenchmarkTitle: "Remove Benchmark Chunk?",
    confirmDeleteBenchmarkDesc: "This removes the chunk from PostgreSQL pgvector retrieval.",
    confirmDeleteMemoryTitle: "Remove Calibration Rule?",
    confirmDeleteMemoryDesc: "This permanently removes the human feedback rule from calibration memory.",
    rowClickHint: "Click any row to inspect",
    kanbanDragHint: "Drag candidate cards across columns to update hiring stages.",
    sseBannerRunning: "Live Agent Evaluation Running",
    sseBannerDone: "Batch Complete",
    prevCandidateBtn: "Prev",
    nextCandidateBtn: "Next",
    rerunBtn: "Re-evaluate",
    rerunningBtn: "Re-evaluating...",
    rerunQueuedMsg: "Re-queued with latest calibration memory. Updating live...",
    rerunDoneMsg: "Re-evaluation complete.",
    tabPdfPreview: "PDF Preview",
    openPdfNewTab: "Open PDF in new tab",
    pdfFallbackHint: "If the embedded PDF does not render (e.g. TTL-cleaned or blocked), switch to Full Resume text.",
    drawerTabAssessment: "Assessment",
    drawerTabTrace: "Agent Trace",
    drawerTabCopilot: "Copilot & Outreach",
    traceStepPlanner: "1. Planner (Rubric Synthesis)",
    traceStepRag: "2. Hybrid RAG + Memory",
    traceStepVerifier: "3. Verifier (SSRF-Hardened MCP)",
    traceStepReflector: "4. Reflector & Escalation",
    traceCachedTag: "Single-Flight Cached",
    traceGeneratedTag: "Freshly Generated",
    traceNoHits: "No top benchmark chunks recorded for this run (or legacy run).",
    traceMemoryInjected: "Injected Calibration Memory",
    traceNoMemory: "No prior calibration rules matched.",
    traceTimingsTitle: "Stage Timings",
    traceLegacyHint: "Detailed RAG snippet telemetry was added in v3. Click Re-evaluate to capture live trace.",
    outreachTitle: "Candidate Outreach Draft",
    outreachInviteMode: "Interview Invite",
    outreachRejectMode: "Polite Rejection",
    outreachCopyBtn: "Copy Email",
    outreachCopiedMsg: "Outreach email draft copied.",
    aiVerdictBtn: "Generate AI Verdict",
    aiVerdictGenerating: "Synthesizing...",
    aiVerdictTitle: "AI Executive Comparison Verdict",
    aiVerdictWinner: "Recommended Top Pick",
    aiVerdictStrength: "Key Strength",
    aiVerdictRisk: "Risk / Gap",
    aiVerdictFocus: "Interview Focus",
    analyticsAvgScore: "Average Score",
    analyticsTopPickRate: "Top-Pick Rate (S/A)",
    analyticsInflationRate: "Inflation Intercept Rate",
    analyticsCacheHitRate: "L1 Parse Cache Hit",
    analyticsBatchTrendTitle: "Recent Batches Average Score",
    analyticsBatchAvgLabel: "Avg Score",
    analyticsNoBatchTrend: "Run or seed a screening batch to see cross-batch trends.",
    viewDetailsBtn: "View",
    authBadge: "Evidence-First Recruiting",
    authHeroTitle: "Hire stronger talent across every role.",
    authHeroSubtitle:
      "Evaluate engineering, product, design, sales, and operations resumes against role-specific rubrics—backed by verbatim quotes and team calibration.",
    authHighlights: [
      "Private leaderboards, pipeline stages, and team calibration memory",
      "Verbatim resume evidence highlighting and credibility checks",
      "Instant Guest Sandbox—upgrade to an email account anytime without losing data",
    ],
    authTabLogin: "Sign In",
    authTabRegister: "Create Account",
    authEmailLabel: "Work Email",
    authPasswordLabel: "Password",
    authNameLabel: "Display Name",
    authNamePlaceholder: "e.g. Alex Chen",
    authSignInBtn: "Sign In",
    authRegisterBtn: "Create Account",
    authSubmittingBtn: "Authenticating...",
    authOrDivider: "OR",
    authGuestBtn: "Continue in Guest Sandbox",
    authGuestHint: "Private browser session (up to 3 batches · 8 resumes). Upgrade to an email account anytime.",
    guestBannerText: (used: number, max: number) =>
      `Guest Sandbox (${used}/${max} batches used) — data is isolated to your browser session.`,
    guestUpgradeBtn: "Upgrade Account",
    navAccountSettings: "Account & BYOK Settings",
    navSignOut: "Sign Out",
    guestTag: "Guest",
    byokActiveTag: "BYOK",
    settingsTitle: "Workspace & Account Settings",
    settingsTabProfile: "Profile & Security",
    settingsTabByok: "Model (BYOK) & Weights",
    settingsTabQuotaShares: "Quota & Share Links",
    settingsUpgradeTitle: "Upgrade Guest Sandbox to Full Account",
    settingsUpgradeDesc: "Bind an email and password to keep your screening batches, calibration memory, and templates forever.",
    settingsUpgradeSubmit: "Upgrade & Keep Data",
    settingsProfileUpdated: "Account settings saved.",
    settingsUpgradedMsg: "Account upgraded! All sandbox batches and memory are preserved.",
    settingsPasswordTitle: "Change Password",
    settingsCurrentPwd: "Current Password",
    settingsNewPwd: "New Password (min 6 chars)",
    settingsByokTitle: "Bring Your Own API Key (BYOK)",
    settingsByokDesc: "Route screening, Copilot, and AI verdicts through your own OpenAI-compatible key (encrypted at rest).",
    settingsByokEnable: "Use my own API Key instead of server pool",
    settingsByokBaseUrl: "OpenAI-Compatible Base URL",
    settingsByokModel: "Model Name",
    settingsByokKeyLabel: "API Key",
    settingsByokStoredHint: (hint: string) => `Stored key: ${hint} (leave blank to keep)`,
    settingsByokClearBtn: "Remove Stored Key",
    settingsDefaultWeightsTitle: "Personal Default Weights",
    settingsSaveBtn: "Save Settings",
    quotaSectionTitle: "Workspace Quota",
    quotaBatchesLabel: (used: number, max: number) => `${used} / ${max} batches used`,
    quotaFilesLabel: (maxFiles: number) => `Max ${maxFiles} resumes per batch`,
    sharesListTitle: "Active Read-Only Share Links",
    sharesEmpty: "No active share links yet.",
    shareBtn: "Share",
    shareModalTitle: "Read-Only Share Link",
    shareModalSubtitle: "Recipients can inspect scores, evidence quotes, and Agent Trace without signing in — reviewer notes are hidden.",
    shareExpiryLabel: "Link Expiration",
    shareExpiry24h: "24 Hours",
    shareExpiry7d: "7 Days",
    shareExpiryNever: "No Expiration",
    shareCreateBtn: "Generate Share Link",
    shareCopiedMsg: "Share URL copied to clipboard.",
    shareRevokedMsg: "Share link revoked.",
    shareRevokeBtn: "Revoke",
    shareReadOnlyBanner: "Read-Only Shared Report · Powered by HirePilot",
    shareBackBtn: "Open HirePilot",
    myTemplatesLabel: "My Saved Templates",
    saveTemplateToggle: "Save JD as Template",
    templateNamePlaceholder: "Template name (e.g. Senior Backend Q1)",
    templateSaveBtn: "Save Template",
    templateSavedMsg: "Saved to your personal JD templates.",
    templateDeletedMsg: "Template deleted.",
    systemBenchmarkTag: "System",
    privateBenchmarkTag: "Personal",
    systemDeleteTooltip: "Built-in system benchmarks are read-only.",
    welcomeGreeting: (name: string) => `Welcome back, ${name}`,
    headerQuotaByok: "BYOK Unlimited",
    headerQuotaFree: (left: number, limit: number) => `Free ${left}/${limit}`,
    freeQuotaBannerTitle: "Free Quota Running Low",
    freeQuotaBannerDesc: (left: number, limit: number) =>
      `You have ${left}/${limit} free resume screenings left. Connect your own OpenAI-compatible API key to unlock unlimited screening and 50 files/batch.`,
    connectByokBtn: "Connect API to Unlock",
    byokPlanStatusUnlocked: "Unlimited Plan Active (BYOK)",
    byokPlanStatusFree: (resumesLeft: number, resumesLimit: number, aiLeft: number, aiLimit: number) =>
      `Free Tier: ${resumesLeft}/${resumesLimit} resumes · ${aiLeft}/${aiLimit} AI calls left`,
    byokPresetsLabel: "Quick Provider Presets",
    byokTestBtn: "Test Connection",
    byokTestingBtn: "Testing...",
    byokTestSuccess: (model: string, ms: number) => `Connected (${model}) · ${ms}ms`,
    quotaResumesLabel: (used: number, limit: number) => `${used} / ${limit} free resumes used`,
    quotaAiCallsLabel: (used: number, limit: number) => `${used} / ${limit} free Copilot/Compare calls`,
    quotaUnlimitedLabel: "Unlimited (via your connected API Key)",
    quotaUnlockCtaTitle: "Unlock Unlimited Resumes & AI Calls",
    quotaUnlockCtaDesc: "Switch from the shared free tier to your own API key (OpenAI, Gemini, SiliconFlow, DeepSeek, OpenRouter) with encrypted storage, up to 200 batches / 50 resumes per batch, and 20 workspaces.",
    quotaExceededInlineTitle: "Free Quota Exceeded",
    drawerFreeRemaining: (left: number, limit: number, maxFiles: number) =>
      `Free tier: ${left}/${limit} resumes left · up to ${maxFiles} files/batch`,
    drawerByokUnlimited: (maxFiles: number) =>
      `BYOK Unlimited active · up to ${maxFiles} files/batch`,
    wsPersonal: "Personal Space",
    wsSwitchLabel: "Switch Workspace",
    wsMenuHeader: "Workspaces",
    wsTeamBadge: "Team",
    wsRoleOwner: "Owner",
    wsRoleMember: "Member",
    wsRoleViewer: "Viewer",
    wsViewerReadOnlyBadge: "Read-Only Viewer",
    wsCreateBtn: "New Workspace",
    wsJoinBtn: "Join via Invite Code",
    wsSettingsBtn: "Team Settings",
    wsCreateTitle: "Create Team Workspace",
    wsCreateSubtitle: "Share candidate leaderboards, RAG benchmarks, calibration memory, and optional Team BYOK with your interviewers.",
    wsNameLabel: "Workspace Name",
    wsNamePlaceholder: "e.g. Core AI Hiring Squad",
    wsDescLabel: "Description (optional)",
    wsDescPlaceholder: "e.g. Technical screening & interview feedback for 2026 interns",
    wsCreateSubmit: "Create Workspace",
    wsGuestBlockedTitle: "Registered Account Required",
    wsGuestBlockedDesc: "Guest Sandboxes stay strictly local. Upgrade to a registered email account (preserving all your data) to create or join team workspaces.",
    wsJoinTitle: "Join Team Workspace",
    wsJoinSubtitle: "Paste an invite code or full /join/... link shared by your team owner.",
    wsJoinCodePlaceholder: "Paste invite code or link",
    wsJoinSubmit: "Join Workspace",
    wsTabMembers: "Members & Invites",
    wsTabByok: "Team API (BYOK)",
    wsTabGeneral: "General",
    wsMembersCount: (n: number) => `${n} member${n === 1 ? "" : "s"}`,
    wsRemoveMemberBtn: "Remove",
    wsLeaveTeamBtn: "Leave Team",
    wsInviteCreateTitle: "Generate Invite Link",
    wsInviteRoleLabel: "Role for Invitees",
    wsInviteLinkCreated: "Invite link generated and ready to share.",
    wsInviteCopyBtn: "Copy Link",
    wsInviteActiveTitle: "Active Invites",
    wsInviteUsesLabel: (used: number, max: number) => `${used}/${max} uses`,
    wsTeamByokTitle: "Team Shared API Key (BYOK)",
    wsTeamByokDesc: "When enabled by the workspace owner, every member screens resumes & calls AI Copilot without consuming their personal free quota.",
    wsTeamByokOwnerOnly: "Only workspace owners can configure or change the Team Shared API Key.",
    wsTeamByokActiveTag: "Team BYOK ∞",
    wsHeaderTeamByok: "Team BYOK ∞",
    wsDissolveTitle: "Dissolve Workspace",
    wsDissolveDesc: "Permanently deletes this workspace and all shared batches, templates, benchmarks, and comments inside it.",
    wsDissolveConfirmBtn: "Click again to confirm deletion",
    wsSaveGeneralBtn: "Save Changes",
    wsSavedMsg: "Workspace updated.",
    wsJoinedMsg: (name: string) => `Joined workspace "${name}".`,
    wsCreatedMsg: (name: string) => `Created workspace "${name}".`,
    wsDissolvedMsg: "Workspace dissolved.",
    joinPageBadge: "Workspace Invitation",
    joinPageRoleHint: (role: string) => `Invited as ${role}`,
    joinPageBtn: "Accept Invitation & Join",
    commentsTitle: "Team Review Comments",
    commentsEmpty: "No team comments yet. Leave structured feedback for fellow interviewers.",
    commentsPlaceholder: "Add interview notes, strengths, or follow-up prompts...",
    commentsPostBtn: "Post",
    commentsPostedMsg: "Comment posted.",
    commentsDeletedMsg: "Comment removed.",
    sessionExpiredMsg: "Your session expired. Please sign in again.",
    loadErrorRetryTitle: "Unable to load data from server.",
    retryLoadBtn: "Retry",
    loadMoreBtn: "Load more",
    batchFilesCount: (n: number) => `${n} file${n === 1 ? "" : "s"}`,
    copyBtn: "Copy",
    copiedBtn: "Copied",
    youBadge: "(You)",
    wsInviteCopiedMsg: "Invite link copied to clipboard.",
    wsConfirmRemoveBtn: "Confirm Remove",
    wsConfirmLeaveBtn: "Confirm Leave",
    byokConfirmClearBtn: "Confirm Clear Key",
    logoutAllBtn: "Sign Out All Devices",
    logoutAllSuccessMsg: "All sessions invalidated. Signing out...",
    shareErrorTitle: "Share link unavailable or expired",
    joinSignInPrompt: "Sign in or create a free account to accept this team invitation.",
    joinSignInBtn: "Sign In / Register to Join",
    traceCacheHit: "HIT",
    traceCacheMiss: "MISS",
    traceHitsSuffix: "hits",
    traceParseLabel: "Parse",
    traceRagLabel: "Hybrid RAG",
    tracePlannerLabel: "Planner",
    traceGraphLabel: "LangGraph",
    traceLoopsLabel: "loops",
    traceMsTotalSuffix: "ms total",
    rerunTimeoutMsg: "Re-evaluation is still queued; refresh shortly to check completion.",
    rerunFailedMsg: "Re-evaluation failed. Please review the task details and retry.",
    pdfLoadErrorMsg: "Unable to load PDF preview token. Switch to Full Resume text or retry.",
    viewerReadOnlyHint: "Read-only viewer access — switch to a Member/Owner role to run AI actions.",
    noMatchingRowsMsg: "No candidates match your current search or filters.",
    wsSwitchedNotice: "Workspace changed — returned to dashboard.",
    fileEmptySkipped: (name: string) => `${name}: 0-byte empty file skipped.`,
    fileTooLargeSkipped: (name: string) => `${name}: exceeds 10 MB limit.`,
    fileUnsupportedSkipped: (name: string) => `${name}: only .pdf, .docx, .txt, or .md supported.`,
    fileDuplicateSkipped: (name: string) => `${name}: duplicate file skipped.`,
    filesTruncatedWarning: (max: number) => `Only the first ${max} files were staged (plan batch limit).`,
    quotaExceedsUpload: (left: number, count: number) => `Only ${left} free resume evaluation(s) remaining, but ${count} selected. Reduce files or connect BYOK.`,
    analyticsTier1Label: "Tier-1:",
    analyticsTier2Label: "Tier-2:",
    analyticsEmbedLabel: "Embedding:",
    benchSectionProject: "project",
    benchSectionExperience: "experience",
    benchSectionSkills: "skills",
    benchTierS: "S (Exemplary)",
    benchTierA: "A (Strong)",
    benchTierB: "B (Average)",
    benchTierC: "C (Inflated / Negative)",
    specimenHeaderLabel: "Evaluation Specimen",
    specimenTabVerified: "S-Tier · Verified (92.0)",
    specimenTabFlagged: "C-Tier · Flagged (41.0)",
    specimenRoleTitle: "Senior Backend · Distributed Systems",
    specimenVerifiedTag: "Verified",
    specimenDims: [
      { label: "Architecture", val: "29/30", pct: 97 },
      { label: "Systems", val: "28/30", pct: 93 },
      { label: "Impact", val: "23/25", pct: 92 },
      { label: "Signal", val: "12/15", pct: 80 },
    ],
    specimenQuote:
      "Reduced p99 inference latency by 62% via async Redis Streams batching and lock-free worker leases across 18M daily events.",
    specimenQuoteSource: "Verbatim resume match · GitHub 412★ verified",
    specimenFlaggedRoleTitle: "Backend Intern · E-Commerce Demo",
    specimenFlaggedTag: "HIGH · Inflation Flagged",
    specimenFlaggedDims: [
      { label: "Architecture", val: "14/30", pct: 47 },
      { label: "Systems", val: "12/30", pct: 40 },
      { label: "Impact", val: "9/25", pct: 36 },
      { label: "Signal", val: "6/15", pct: 40 },
    ],
    specimenFlaggedQuote:
      "Built high-concurrency microservice architecture serving millions of QPS — zero benchmark metrics, 0 original repos found.",
    specimenFlaggedSource: "Reflector downgrade · Unverified claims capped at 41.0",
    pipelineSteps: [
      { code: "01", label: "Section Parse", meta: "PDF / DOCX · L1 Cache" },
      { code: "02", label: "Hybrid RAG", meta: "BM25 + pgvector RRF" },
      { code: "03", label: "GitHub MCP", meta: "SSRF-Pinned Live Check" },
      { code: "04", label: "Reflector", meta: "Anti-Inflation · Tier-2" },
    ],
    landingPillars: [
      {
        code: "01",
        title: "Verbatim Evidence",
        desc: "Every score links directly to highlighted resume quotes and live GitHub checks.",
      },
      {
        code: "02",
        title: "Team Calibration",
        desc: "Human score overrides train your workspace memory on subsequent screenings.",
      },
      {
        code: "03",
        title: "Workspaces & BYOK",
        desc: "Collaborate with RBAC permissions or connect your own provider keys.",
      },
    ],
    authCardSubtitleLogin: "Enter your credentials to access your private workspace.",
    authCardSubtitleRegister: "Start with free screening credits or connect your own API key.",
    authFailedMsg: "Authentication failed. Please check your credentials and try again.",
    filterAllBatches: "All",
    filterCompletedBatches: "Completed",
    filterRunningBatches: "In Progress",
    emptyBatchesTitle: "No screening batches yet",
    noMatchingBatchesMsg: "No screening batches match your current search or filter.",
    clearFiltersBtn: "Clear Filters",
    quickStartTitle: "Quick Start by Role Preset",
    wsPersonalContext: "Personal Workspace",
    roleLabels: {
      agent: "AI Agent",
      ai_app: "AI App / RAG",
      fullstack: "AI Full-Stack",
      backend: "Distributed Backend",
    } as Record<string, string>,
    sectionLabels: {
      education: "Education",
      experience: "Experience",
      projects: "Projects",
      skills: "Skills",
      awards: "Awards",
    } as Record<string, string>,
    severityHigh: "HIGH",
    severityMedium: "MEDIUM",
    modeMock: "Mock Mode",
    modeCloud: "Cloud API",
    modePersonalByok: "Personal BYOK",
    modeWorkspaceByok: "Team BYOK",
    networkErrorRetryTitle: "Unable to connect to the HirePilot backend",
    networkErrorRetryDesc: "Your session is preserved locally. Check your connection or backend status and retry.",
    guestByokUpgradeTitle: "Upgrade Required for Custom API Keys",
    guestByokUpgradeDesc: "Guest Sandboxes include 8 free evaluations. Bind an email address first (keeping all your batches) to unlock 20 free evaluations, Team Workspaces, and encrypted BYOK keys.",
    guestByokUpgradeBtn: "Upgrade Guest Account",
    drawerTabResume: "Resume",
    githubUnverified: "GitHub URL found, but live verification was skipped or unreachable.",
    dismissLabel: "Dismiss",
    errorBoundaryTitle: "Something went wrong",
    errorBoundaryDesc: "An unexpected interface error occurred. Your screening data is safe.",
    errorBoundaryRetry: "Try Again",
    notFoundTitle: "Page not found",
    notFoundDesc: "The requested screening batch, invite, or route does not exist or has moved.",
    notFoundHomeBtn: "Back to Screening",
    joinInvalidMsg: "Invite link is invalid or expired.",
    analyticsCountSeriesLabel: "Candidates",
    quotaResumesShortLabel: "Resumes",
  },
  zh: {
    brandName: "HirePilot",
    navScreening: "评估工作台",
    navTalentPool: "全局人才库",
    navKnowledge: "知识与记忆",
    navAnalytics: "数据洞察",
    navApiDocs: "API 文档",
    statusLive: "云端模型在线",
    statusMock: "离线基准模式",
    statusOffline: "后端未连接",
    switchThemeLight: "浅色主题",
    switchThemeDark: "深色主题",
    switchLangBtn: "EN",
    switchLangTitle: "Switch to English",
    heroTitle: "简历评估台",
    heroSubtitle:
      "上传候选人简历并匹配岗位准则，获取附带原文核验与团队校准的候选人排序。",
    tryDemoBtn: "一键体验 4 份示例",
    tryDemoRunning: "正在生成...",
    seedBenchmarksBtn: "导入示例基准",
    seedSuccessMsg: (imported: number, skipped: number) =>
      skipped > 0
        ? `已导入 ${imported} 条新切片（跳过 ${skipped} 条重复）。`
        : `成功向 pgvector 导入 ${imported} 条 RAG 基准切片。`,
    statResumes: "累计评估简历",
    statBatches: "评估批次数",
    statBenchmarks: "RAG 基准切片",
    statMemory: "校准规则数",
    workerOnline: "Worker 在线",
    workerOffline: "Worker 离线",
    sectionRoleJd: "目标岗位与评分准则",
    templatesLabel: "模板",
    labelJobTitle: "岗位名称",
    placeholderJobTitle: "例如：AI 全栈与高并发后端研发工程师",
    labelJdAndRedFlags: "职位描述 (JD) 与反灌水红线",
    customWeightsToggle: "自定义评分权重",
    customWeightsReset: "恢复默认",
    customWeightsHint: "提交时自动归一化为 100%",
    sectionCandidateInput: "候选人简历输入",
    tabUploadFiles: "上传文件",
    tabPasteText: "粘贴文本",
    dropzonePrimary: "拖拽多份简历至此处，或点击选择",
    dropzoneSecondary: "支持 .pdf / .docx / .txt / .md · SHA-256 缓存自动去重",
    pasteNameLabel: "候选人标识 / 文件名",
    pasteNamePlaceholder: "例如：张三_后端实习.txt",
    pasteTextLabel: "简历纯文本",
    pasteTextPlaceholder: "在此粘贴候选人简历正文（实习经历、项目指标、GitHub 链接等）...",
    filesStaged: (count: number) => `已就绪 ${count} 份`,
    clearBtn: "清空",
    submitMissingFields: "请完整填写岗位名称与 JD 评估要求。",
    submitMissingFiles: "请至少上传一份简历文件。",
    submitMissingPasteText: "请先粘贴简历正文内容。",
    submittingBtn: "正在入队...",
    startBatchBtn: "启动批量评估",
    liveStreamTitle: (statusLabel: string) => `实时流水线 · ${statusLabel}`,
    sseReconnecting: "重连中",
    sseLive: "已连接",
    liveStats: (completed: number, total: number, failed: number, cached: number) =>
      `${completed}/${total} 已完成 · ${failed} 失败 · ${cached} 缓存命中`,
    openLeaderboardBtn: "打开排行榜",
    l1CacheHitBadge: "L1 缓存命中",
    recentBatchesTitle: "历史评估批次",
    searchBatchesPlaceholder: "按岗位名称搜索...",
    emptyBatches: "暂无评估批次，可点击上方「一键体验 4 份示例」或上传简历立即开始。",
    colJobTitle: "目标岗位",
    colStatus: "状态",
    colProgress: "进度",
    colTokensCost: "Token / 成本",
    colAction: "操作",
    failedCount: (count: number) => `${count} 失败`,
    viewRankingBtn: "查看排行",
    deleteBtn: "删除",
    confirmDeleteBatch: "确认删除该批次及已上传文件？",
    batchDeletedMsg: "评估批次已删除。",
    loadBatchDefaultError: "加载批次详情失败。",
    requeueDefaultError: "重投失败任务出错。",
    loadFailedTitle: "无法加载评估批次",
    retryBtn: "重试",
    backToConsole: "返回工作台",
    batchIdPrefix: "批次",
    exportCsvBtn: "导出 CSV",
    exportCsvSuccess: "排行榜已导出为 CSV。",
    retryFailedBtn: (count: number) => `重试失败 (${count})`,
    compareRadarBtn: (count: number) => `对比 (${count}/3)`,
    kpiBatchStatus: "批次状态",
    kpiStatusCaption: (completed: number, total: number, failed: number) =>
      `${completed}/${total} 成功 · ${failed} 失败`,
    kpiCacheHitRate: "L1 缓存命中",
    kpiCacheCaption: (hits: number, total: number) => `${hits}/${total} 跳过重解析`,
    kpiTokenUsage: "Token 消耗",
    kpiTokenCaption: "Tier-1 + Tier-2 分层路由",
    kpiEstCost: "预估成本",
    kpiCostCaption: "批次准则单飞缓存",
    viewTableBtn: "列表",
    viewBoardBtn: "看板",
    whatIfToggleBtn: "权重沙盘",
    whatIfTitle: "What-If 实时调权模拟器（前端即时重排，不改库）",
    whatIfResetBtn: "恢复批次权重",
    whatIfActiveBadge: "模拟分",
    rubricToggleBtn: "Planner 准则",
    rubricMustHave: "核心考察要素",
    rubricRedFlags: "反灌水扣分红线",
    searchCandidatesPlaceholder: "筛选候选人文件名...",
    filterAll: "全部",
    filterTopPicks: "精选 (S/A)",
    filterFlagged: "风险预警",
    sortScoreDesc: "排序：综合分",
    sortLatencyAsc: "排序：耗时最短",
    sortFlagsDesc: "排序：风险最多",
    bulkSelectedCount: (count: number) => `已选 ${count} 项`,
    bulkUpdatedMsg: (count: number, stageLabel: string) => `已将 ${count} 位候选人移至「${stageLabel}」。`,
    stageUpdatedMsg: "招聘阶段与面试官备注已保存。",
    colCmp: "对比",
    colRankResume: "候选人",
    colScore: "综合分",
    colVerdict: "梯队 / 结论",
    colPipelineStage: "流转阶段",
    colInflation: "风控核验",
    colModelTier: "模型路由",
    colLatencyTokens: "耗时 / Token",
    colDeepReport: "报告",
    flagsCount: (count: number) => `${count} 项预警`,
    cleanLabel: "核验正常",
    inspectBtn: "详情",
    moveNextBtn: "推进下一阶段",
    emptyBoardColumn: "暂无候选人",
    verdictStrongHire: "强烈推荐",
    verdictInterview: "建议面试",
    verdictReview: "待复核",
    verdictRisk: "风险拦截",
    radarTitle: "候选人横向对比矩阵与能力雷达",
    radarSubtitle: (count: number) =>
      `正在对比所选 ${count} 位候选人的加权维度表现（归一化占比 %）`,
    closeBtn: "关闭",
    drawerLoading: "正在加载候选人报告...",
    drawerLoadFailed: "报告加载失败",
    drawerSummary: (score: string, tier: string, tokens: string, latency: number) =>
      `综合分 ${score} · ${tier} · ${tokens} tokens · ${latency}ms`,
    copyBriefBtn: "复制简报",
    briefCopiedMsg: "Markdown 面试简报已复制。",
    downloadBriefBtn: "下载 .md",
    atsStageNotesTitle: "ATS 流转阶段与面试官备注",
    reviewerNotesPlaceholder: "记录一面待核查点、技术亮点或定级建议...",
    saveNotesBtn: "保存备注",
    tabFullResume: "简历全文",
    tabParsedSections: "分节结构",
    noRawText: "未提取到有效文本。",
    noParsedSections: "未解析出结构化分节。",
    clearHighlightBtn: "清除高亮",
    degradedBannerTitle: "确定性规则兜底模式",
    degradedBannerDesc: "本次评估云端模型不可用，当前结果由本地规则生成，建议复核。",
    inflationWarningsTitle: (count: number) => `反灌水与深度警告 (${count})`,
    defaultFlagReason: "触发灌水或空洞描述特征",
    evidenceChainTitle: "逐字证据链核验",
    evidenceClickHint: "点击引用可在左侧高亮定位",
    verbatimVerified: "原文核验",
    unverifiedDegraded: "未核验",
    githubMcpTitle: "GitHub MCP 核验",
    githubNotProvided: "简历中未识别到 GitHub 主页或仓库链接。",
    githubMockMode: "离线基准模式已模拟核验（跳过外部网络请求）。",
    githubVerifiedLive: "已通过 IP 绑定防 SSRF GitHub MCP 实时核验。",
    githubOriginalRepos: "原创仓库",
    githubStars: "原创星标",
    githubRawJson: "原始 JSON",
    interviewQuestionsTitle: "系统建议面试题",
    copilotTitle: "AI 面试追问 Copilot",
    copilotSubtitle: "输入想重点深挖的技术专题，实时生成立足候选人履历的连环追问。",
    copilotFocusPlaceholder: "输入考察方向（如：Redis Streams 租约锁、RAG 召回率）...",
    copilotAskBtn: "生成追问",
    copilotGenerating: "生成中...",
    copilotChips: ["并发与锁机制", "RAG 与评测指标", "系统架构权衡"],
    copilotStrongSignal: "高分信号",
    copilotRedFlag: "踩坑红线",
    calibrationHistoryTitle: (count: number) => `历史校准记录 (${count})`,
    calibrationFormTitle: "人工纠偏反馈 (pgvector 记忆)",
    labelCalibratedScore: "校准后分数",
    labelCalibrationReason: "校准规则 / 原因",
    placeholderCalibrationReason: "例如：纯增删改查或教程套壳项目，项目深度不得超过 15/30",
    validationFeedbackError: "请输入 0–100 的分数及至少 3 个字符的校准理由。",
    feedbackSavedMsg: "已写入 pgvector 校准记忆并更新综合分。",
    saveToMemoryBtn: "保存校准",
    knowledgeTitle: "知识库与校准记忆",
    knowledgeSubtitle:
      "集中管理 PostgreSQL pgvector 混合检索参考基准与面试官沉淀的长期校准规则。",
    tabBenchmarks: "RAG 基准库",
    tabMemory: "校准记忆",
    allRolesFilter: "全部岗位分类",
    addBenchmarkTitle: "新增基准切片",
    roleCategoryLabel: "岗位分类",
    sectionTypeLabel: "简历章节",
    tierLabelText: "样本梯队",
    contentLabelText: "基准描述原文",
    contentPlaceholder: "输入标杆项目或典型套壳负样本描述（含技术栈与量化指标）...",
    addBenchmarkBtn: "向量化入库",
    benchmarkAddedMsg: "已生成向量并写入 pgvector 基准库。",
    benchmarkDeletedMsg: "基准切片已删除。",
    memoryDeletedMsg: "校准记忆已移除。",
    emptyBenchmarks: "暂无基准切片，可点击「导入示例基准」或在上方新增。",
    emptyMemory: "暂无校准记忆，在任意候选人报告提交纠偏后将自动沉淀至此。",
    talentTitle: "全局跨批次人才库",
    talentSubtitle:
      "跨所有批次检索候选人、筛选技能与分数门槛、管理面试流转阶段并一键调阅评估报告。",
    talentSearchPlaceholder: "搜索候选人姓名、技能关键词、简历正文或岗位...",
    talentMinScoreLabel: "最低分",
    talentColRole: "投递岗位",
    talentColSkills: "识别技能",
    talentEmpty: "暂无符合筛选条件的候选人。",
    analyticsTitle: "系统分析与路由洞察",
    analyticsSubtitle:
      "全局分数分布直方图、ATS 漏斗转化、大模型分层路由占比与 Redis 异步队列健康度。",
    analyticsScoreDistTitle: "候选人分数分布",
    analyticsFunnelTitle: "ATS 招聘漏斗转化",
    analyticsRoutingTitle: "分级模型路由分布",
    analyticsQueueTitle: "异步队列与运行态健康度",
    analyticsStreamDepth: "Redis Stream 积压",
    analyticsDlqCount: "死信队列 (DLQ)",
    analyticsTotalTokens: "累计 Token",
    analyticsTotalCost: "累计成本",
    newBatchBtn: "新建批量评估",
    newBatchDrawerTitle: "新建技术简历批量评估",
    newBatchDrawerSubtitle: "配置岗位 JD 与权重，上传多份简历后将实时流式推送至排行榜。",
    confirmCancelBtn: "取消",
    confirmDeleteBatchTitle: "确认删除该评估批次？",
    confirmDeleteBenchmarkTitle: "确认删除该 RAG 基准切片？",
    confirmDeleteBenchmarkDesc: "删除后将不再参与后续 PostgreSQL pgvector 混合检索召回。",
    confirmDeleteMemoryTitle: "确认移除该校准规则？",
    confirmDeleteMemoryDesc: "移除后后续批次将不再注入该条人工纠偏经验。",
    rowClickHint: "点击任意行打开候选人深度报告",
    kanbanDragHint: "支持直接拖拽候选人卡片跨列流转阶段。",
    sseBannerRunning: "多智能体实时评估中",
    sseBannerDone: "批次评估完成",
    prevCandidateBtn: "上一位",
    nextCandidateBtn: "下一位",
    rerunBtn: "按最新记忆重评",
    rerunningBtn: "重评中...",
    rerunQueuedMsg: "已按最新校准记忆与基准库重新入队评估...",
    rerunDoneMsg: "候选人重评完成。",
    tabPdfPreview: "PDF 原件",
    openPdfNewTab: "在新标签页打开原件",
    pdfFallbackHint: "若浏览器或磁盘清理后无法内嵌显示 PDF，可切换至「简历全文」查看完整提取内容。",
    drawerTabAssessment: "评估结论",
    drawerTabTrace: "Agent 链路追踪",
    drawerTabCopilot: "追问与邀约信",
    traceStepPlanner: "1. Planner 准则规划",
    traceStepRag: "2. Hybrid RAG 检索与记忆",
    traceStepVerifier: "3. Verifier 防 SSRF 核验",
    traceStepReflector: "4. Reflector 反思与升档",
    traceCachedTag: "批次单飞缓存命中",
    traceGeneratedTag: "首次合成生成",
    traceNoHits: "本次未记录命中的 RAG 基准切片（或为旧版历史任务）。",
    traceMemoryInjected: "注入的长期校准记忆",
    traceNoMemory: "本次未命中历史人工校准规则。",
    traceTimingsTitle: "各阶段耗时分布",
    traceLegacyHint: "该历史记录不包含新版 RAG/耗时明细，点击右上角「按最新记忆重评」即可生成完整 Trace。",
    outreachTitle: "一键生成候选人邮件草稿",
    outreachInviteMode: "一面邀约信",
    outreachRejectMode: "礼貌感谢信",
    outreachCopyBtn: "复制邮件",
    outreachCopiedMsg: "邮件草稿已复制。",
    aiVerdictBtn: "生成 AI 对比结论",
    aiVerdictGenerating: "对比分析中...",
    aiVerdictTitle: "AI 决策对比总结",
    aiVerdictWinner: "优先推荐人选",
    aiVerdictStrength: "核心优势",
    aiVerdictRisk: "风险与短板",
    aiVerdictFocus: "建议面试深挖",
    analyticsAvgScore: "全局平均分",
    analyticsTopPickRate: "精选梯队率 (S/A)",
    analyticsInflationRate: "灌水风险拦截率",
    analyticsCacheHitRate: "L1 缓存命中率",
    analyticsBatchTrendTitle: "近期批次质量对比（平均分）",
    analyticsBatchAvgLabel: "批次均分",
    analyticsNoBatchTrend: "运行评估批次后将在此展示跨批次分数趋势。",
    viewDetailsBtn: "查看",
    authBadge: "全岗位智能招聘工作台",
    authHeroTitle: "用可核验的证据，为每个岗位选对人。",
    authHeroSubtitle:
      "覆盖研发、产品、设计、销售、运营与职能岗位，基于岗位标准自动评估简历、标注原文论据，并在团队内沉淀统一用人标准。",
    authHighlights: [
      "独立隔离的候选人排行榜、招聘流程看板与团队校准记忆",
      "简历原文逐字高亮核验、风险提示与结构化面试评估卡",
      "一键进入游客沙盒免费体验，随时绑定邮箱无损保留全部数据",
    ],
    authTabLogin: "登录账号",
    authTabRegister: "注册新账号",
    authEmailLabel: "邮箱地址",
    authPasswordLabel: "密码",
    authNameLabel: "昵称 / 团队称呼",
    authNamePlaceholder: "例如：林明",
    authSignInBtn: "登录工作台",
    authRegisterBtn: "注册并进入",
    authSubmittingBtn: "正在验证...",
    authOrDivider: "或",
    authGuestBtn: "免登录进入游客沙盒",
    authGuestHint: "立即创建独立沙盒空间（支持 3 批次 · 8 份免费简历），随时绑定邮箱无损转正。",
    guestBannerText: (used: number, max: number) =>
      `当前处于独立游客沙盒（已用 ${used}/${max} 批次）— 您的数据仅自己可见，绑定邮箱即可永久保留。`,
    guestUpgradeBtn: "立即转正保留",
    navAccountSettings: "账号与 BYOK 设置",
    navSignOut: "退出登录",
    guestTag: "游客",
    byokActiveTag: "自有 Key",
    settingsTitle: "工作区与账号设置",
    settingsTabProfile: "资料与安全",
    settingsTabByok: "自有模型 (BYOK) 与权重",
    settingsTabQuotaShares: "配额与分享链接",
    settingsUpgradeTitle: "游客账号一键转正",
    settingsUpgradeDesc: "绑定邮箱和密码升级为正式账号，您当前的评估批次、模板与校准记忆将完整保留。",
    settingsUpgradeSubmit: "确认转正并保留数据",
    settingsProfileUpdated: "账号设置已保存。",
    settingsUpgradedMsg: "已升级为正式账号，所有历史数据已完整保留！",
    settingsPasswordTitle: "修改登录密码",
    settingsCurrentPwd: "当前密码",
    settingsNewPwd: "新密码（至少 6 位）",
    settingsByokTitle: "自带模型 API Key (BYOK)",
    settingsByokDesc: "启用后，您的简历评估、Copilot 与对比总结将直接走您的 OpenAI 兼容接口（密钥加密存储）。",
    settingsByokEnable: "启用个人 API Key（不消耗平台公共额度）",
    settingsByokBaseUrl: "OpenAI 兼容 Base URL",
    settingsByokModel: "模型名称",
    settingsByokKeyLabel: "API Key",
    settingsByokStoredHint: (hint: string) => `已加密保存：${hint}（留空表示不修改）`,
    settingsByokClearBtn: "清除已存密钥",
    settingsDefaultWeightsTitle: "个人默认评分权重",
    settingsSaveBtn: "保存设置",
    quotaSectionTitle: "当前账号配额",
    quotaBatchesLabel: (used: number, max: number) => `已创建 ${used} / ${max} 个评估批次`,
    quotaFilesLabel: (maxFiles: number) => `单批上限 ${maxFiles} 份简历`,
    sharesListTitle: "生效中的只读分享链接",
    sharesEmpty: "暂无分享链接，可在排行榜或候选人抽屉顶部点击「分享」。",
    shareBtn: "只读分享",
    shareModalTitle: "生成受控只读分享链接",
    shareModalSubtitle: "获得链接的面试官或主管无需登录即可查阅评分、证据链与 Agent 追踪（隐藏内部私人备注，不可修改删除）。",
    shareExpiryLabel: "有效期",
    shareExpiry24h: "24 小时",
    shareExpiry7d: "7 天",
    shareExpiryNever: "长期有效",
    shareCreateBtn: "生成只读链接",
    shareCopiedMsg: "分享链接已复制。",
    shareRevokedMsg: "分享链接已撤销。",
    shareRevokeBtn: "撤销",
    shareReadOnlyBanner: "只读分享报告 · 由 HirePilot 生成",
    shareBackBtn: "进入 HirePilot",
    myTemplatesLabel: "我的个人 JD 模板",
    saveTemplateToggle: "保存为个人模板",
    templateNamePlaceholder: "模板名称（如：微信 AI 全栈日常实习）",
    templateSaveBtn: "保存模板",
    templateSavedMsg: "已保存至您的个人 JD 模板库。",
    templateDeletedMsg: "个人模板已删除。",
    systemBenchmarkTag: "系统内置",
    privateBenchmarkTag: "个人私有",
    systemDeleteTooltip: "系统内置标杆切片不可删除。",
    welcomeGreeting: (name: string) => `你好，${name}`,
    headerQuotaByok: "BYOK 无限额度",
    headerQuotaFree: (left: number, limit: number) => `免费余 ${left}/${limit}`,
    freeQuotaBannerTitle: "免费体验额度即将用完",
    freeQuotaBannerDesc: (left: number, limit: number) =>
      `您当前剩余 ${left}/${limit} 份免费简历评估额度。连接您自己的 OpenAI 兼容 API Key 即可解锁无限评估与单批 50 份扩容。`,
    connectByokBtn: "连接 API 解锁无限",
    byokPlanStatusUnlocked: "已通过个人 API Key 解锁无限额度",
    byokPlanStatusFree: (resumesLeft: number, resumesLimit: number, aiLeft: number, aiLimit: number) =>
      `当前免费额度：剩余 ${resumesLeft}/${resumesLimit} 份简历 · ${aiLeft}/${aiLimit} 次 AI 追问/对比`,
    byokPresetsLabel: "快捷服务商预设",
    byokTestBtn: "测试连接",
    byokTestingBtn: "测试中...",
    byokTestSuccess: (model: string, ms: number) => `连接成功 (${model}) · ${ms}ms`,
    quotaResumesLabel: (used: number, limit: number) => `累计已评估 ${used} / ${limit} 份免费简历`,
    quotaAiCallsLabel: (used: number, limit: number) => `已用 ${used} / ${limit} 次免费 AI 追问/对比`,
    quotaUnlimitedLabel: "无限制（已使用个人 API 密钥）",
    quotaUnlockCtaTitle: "连接个人 API 解锁无限评估额度",
    quotaUnlockCtaDesc: "免费用户与游客受平台公共额度限制；绑定自己的 OpenAI / Gemini / 硅基流动 / DeepSeek / OpenRouter 密钥（AES 加密存储），即可解锁无限简历与 AI 追问、扩容至 200 批次（单批 50 份）及最多 20 个工作组。",
    quotaExceededInlineTitle: "免费额度不足或已用完",
    drawerFreeRemaining: (left: number, limit: number, maxFiles: number) =>
      `免费剩余 ${left}/${limit} 份 · 单批上限 ${maxFiles} 份`,
    drawerByokUnlimited: (maxFiles: number) =>
      `BYOK 已解锁无限评估 · 单批上限 ${maxFiles} 份`,
    wsPersonal: "个人空间",
    wsSwitchLabel: "切换工作空间",
    wsMenuHeader: "团队工作组",
    wsTeamBadge: "工作组",
    wsRoleOwner: "组长",
    wsRoleMember: "面试官",
    wsRoleViewer: "只读",
    wsViewerReadOnlyBadge: "只读旁听模式",
    wsCreateBtn: "新建团队工作组",
    wsJoinBtn: "输入邀请码加入",
    wsSettingsBtn: "工作组与成员设置",
    wsCreateTitle: "新建团队工作组",
    wsCreateSubtitle: "组内面试官共享评估批次、RAG 标杆、人工校准标尺与团队共享 API 额度。",
    wsNameLabel: "工作组名称",
    wsNamePlaceholder: "例如：企微 AI 全栈招聘组",
    wsDescLabel: "工作组简介（选填）",
    wsDescPlaceholder: "例如：2026 日常实习一面/二面联合评审与校准",
    wsCreateSubmit: "立即创建工作组",
    wsGuestBlockedTitle: "需要正式账号才能使用团队工作组",
    wsGuestBlockedDesc: "游客沙盒仅限单人隔离试用。一键绑定邮箱无损转正后，即可免费创建最多 3 个工作组（连 BYOK 可建 20 个）或受邀加入团队。",
    wsJoinTitle: "加入团队工作组",
    wsJoinSubtitle: "粘贴组长发送给你的邀请码或完整 /join/... 邀请链接。",
    wsJoinCodePlaceholder: "输入邀请码或完整链接",
    wsJoinSubmit: "加入工作组",
    wsTabMembers: "成员与邀请",
    wsTabByok: "团队共享 API",
    wsTabGeneral: "基本设置",
    wsMembersCount: (n: number) => `共 ${n} 位成员`,
    wsRemoveMemberBtn: "移出",
    wsLeaveTeamBtn: "退出工作组",
    wsInviteCreateTitle: "生成组队邀请链接",
    wsInviteRoleLabel: "新成员默认角色",
    wsInviteLinkCreated: "邀请链接已生成，可复制发给同事。",
    wsInviteCopyBtn: "复制邀请链接",
    wsInviteActiveTitle: "生效中的邀请码",
    wsInviteUsesLabel: (used: number, max: number) => `已用 ${used}/${max} 次`,
    wsTeamByokTitle: "团队共享 API Key (Team BYOK)",
    wsTeamByokDesc: "组长配置并启用后，组内所有成员跑简历与 AI 追问均走团队 API（无限额度），不再消耗任何成员的个人免费次数。",
    wsTeamByokOwnerOnly: "仅工作组组长（Owner）可配置或修改团队共享密钥。",
    wsTeamByokActiveTag: "团队 API ∞",
    wsHeaderTeamByok: "团队 API ∞",
    wsDissolveTitle: "解散并删除工作组",
    wsDissolveDesc: "将永久删除该工作组及组内全部评估批次、团队模板、基准和协作面评，此操作不可撤销。",
    wsDissolveConfirmBtn: "再次点击确认永久解散",
    wsSaveGeneralBtn: "保存工作组信息",
    wsSavedMsg: "工作组设置已保存。",
    wsJoinedMsg: (name: string) => `已成功加入工作组「${name}」`,
    wsCreatedMsg: (name: string) => `已创建工作组「${name}」`,
    wsDissolvedMsg: "工作组已解散。",
    joinPageBadge: "团队工作组邀请",
    joinPageRoleHint: (role: string) => `加入后角色：${role}`,
    joinPageBtn: "接受邀请并进入工作组",
    commentsTitle: "团队协作面评",
    commentsEmpty: "暂无协作面评，写下本轮技术追问结论供下一轮面试官参考。",
    commentsPlaceholder: "记录候选人真实工程表现、闪光点或待追问项...",
    commentsPostBtn: "发布面评",
    commentsPostedMsg: "面评已发布。",
    commentsDeletedMsg: "面评已删除。",
    sessionExpiredMsg: "登录状态已失效，请重新登录。",
    loadErrorRetryTitle: "无法从服务器获取数据，请检查网络或重试。",
    retryLoadBtn: "重新加载",
    loadMoreBtn: "加载更多",
    batchFilesCount: (n: number) => `${n} 份简历`,
    copyBtn: "复制",
    copiedBtn: "已复制",
    youBadge: "（我）",
    wsInviteCopiedMsg: "工作组邀请链接已复制。",
    wsConfirmRemoveBtn: "确认移出",
    wsConfirmLeaveBtn: "确认退出",
    byokConfirmClearBtn: "确认清除密钥",
    logoutAllBtn: "全端下线并失效旧令牌",
    logoutAllSuccessMsg: "已使全部设备令牌失效，正在退出...",
    shareErrorTitle: "分享链接不存在、已撤销或已过期",
    joinSignInPrompt: "请先登录或注册正式账号以接受此工作组邀请（游客沙盒需转正后方可加入）。",
    joinSignInBtn: "登录 / 注册并加入",
    traceCacheHit: "命中",
    traceCacheMiss: "未命中",
    traceHitsSuffix: "条命中",
    traceParseLabel: "解析耗时",
    traceRagLabel: "混合检索",
    tracePlannerLabel: "规划器",
    traceGraphLabel: "状态机",
    traceLoopsLabel: "轮反思",
    traceMsTotalSuffix: "ms 总计",
    rerunTimeoutMsg: "重跑任务仍在后台排队处理，请稍后刷新查看最新结果。",
    rerunFailedMsg: "候选人重评失败，请查看任务错误详情后重试。",
    pdfLoadErrorMsg: "获取 PDF 预览令牌失败，可切换至「简历全文」或稍后重试。",
    viewerReadOnlyHint: "当前为只读观察员（Viewer）权限，无法触发 AI 追问或写操作。",
    noMatchingRowsMsg: "当前筛选条件或关键词下没有匹配的候选人。",
    wsSwitchedNotice: "已切换工作组，返回评估工作台。",
    fileEmptySkipped: (name: string) => `${name} 为空文件（0 字节），已跳过。`,
    fileTooLargeSkipped: (name: string) => `${name} 超过 10 MB 大小上限，已跳过。`,
    fileUnsupportedSkipped: (name: string) => `${name} 格式不支持（仅支持 .pdf / .docx / .txt / .md）。`,
    fileDuplicateSkipped: (name: string) => `${name} 已在上传列表中，已去重跳过。`,
    filesTruncatedWarning: (max: number) => `单批最多支持 ${max} 份简历，超出部分未加入队列。`,
    quotaExceedsUpload: (left: number, count: number) => `当前仅剩 ${left} 份免费评估额度，已选 ${count} 份。请删减文件或绑定 BYOK。`,
    analyticsTier1Label: "Tier-1 轻量模型：",
    analyticsTier2Label: "Tier-2 旗舰模型：",
    analyticsEmbedLabel: "向量模型：",
    benchSectionProject: "项目经历 (project)",
    benchSectionExperience: "工作/实习 (experience)",
    benchSectionSkills: "技能清单 (skills)",
    benchTierS: "S 级（标杆级）",
    benchTierA: "A 级（优秀）",
    benchTierB: "B 级（普通）",
    benchTierC: "C 级（灌水/反面）",
    specimenHeaderLabel: "评估报告样例",
    specimenTabVerified: "S 级 · 真才实学 (92.0)",
    specimenTabFlagged: "C 级 · 灌水拦截 (41.0)",
    specimenRoleTitle: "资深后端研发 · 分布式系统",
    specimenVerifiedTag: "已核验",
    specimenDims: [
      { label: "架构深度", val: "29/30", pct: 97 },
      { label: "工程实现", val: "28/30", pct: 93 },
      { label: "业务影响", val: "23/25", pct: 92 },
      { label: "真实信号", val: "12/15", pct: 80 },
    ],
    specimenQuote:
      "通过 Redis Streams 异步批处理与无锁租约调度，将日均 1,800 万事件的 P99 延迟降低 62%。",
    specimenQuoteSource: "原文逐字匹配 · GitHub 412★ 已核验",
    specimenFlaggedRoleTitle: "后端研发实习 · 电商后台练习",
    specimenFlaggedTag: "高风险 · 灌水拦截",
    specimenFlaggedDims: [
      { label: "架构深度", val: "14/30", pct: 47 },
      { label: "工程实现", val: "12/30", pct: 40 },
      { label: "业务影响", val: "9/25", pct: 36 },
      { label: "真实信号", val: "6/15", pct: 40 },
    ],
    specimenFlaggedQuote:
      "“主导高并发千万级 QPS 微服务架构重构”—— 缺失压测基线与真实数据，名下 0 个原创开源仓库。",
    specimenFlaggedSource: "Reflector 自动降档 · 夸大表述已封顶 41.0 分",
    pipelineSteps: [
      { code: "01", label: "结构解析", meta: "PDF / DOCX · L1 缓存" },
      { code: "02", label: "混合 RAG", meta: "BM25 + pgvector 融合" },
      { code: "03", label: "GitHub 核验", meta: "防 SSRF 实时溯源" },
      { code: "04", label: "反思裁决", meta: "反灌水封顶 · 旗舰升档" },
    ],
    landingPillars: [
      {
        code: "01",
        title: "原文逐字核验",
        desc: "每项评分均锚定简历原文高亮句段与 GitHub 仓库实时核验。",
      },
      {
        code: "02",
        title: "团队校准记忆",
        desc: "人工微调分数的理由自动沉淀为工作区标准，持续作用于后续评估。",
      },
      {
        code: "03",
        title: "工作组与 BYOK",
        desc: "支持多角色协作评审，并可随时绑定个人或团队自有模型 API Key。",
      },
    ],
    authCardSubtitleLogin: "输入账号密码进入你的专属评估工作区。",
    authCardSubtitleRegister: "免费体验额度开箱即用，支持随时接入自有模型 API。",
    authFailedMsg: "认证失败，请核对账号或密码后重试。",
    filterAllBatches: "全部",
    filterCompletedBatches: "已完成",
    filterRunningBatches: "进行中",
    emptyBatchesTitle: "还没有评估批次",
    noMatchingBatchesMsg: "当前搜索或筛选条件下没有匹配的评估批次。",
    clearFiltersBtn: "清空筛选",
    quickStartTitle: "按岗位模板快速启动",
    wsPersonalContext: "个人工作区",
    roleLabels: {
      agent: "AI Agent 工程",
      ai_app: "AI 应用 / RAG",
      fullstack: "AI 全栈工程",
      backend: "分布式后端",
    } as Record<string, string>,
    sectionLabels: {
      education: "教育背景",
      experience: "工作 / 实习经历",
      projects: "核心项目",
      skills: "技术栈",
      awards: "荣誉奖项",
    } as Record<string, string>,
    severityHigh: "高危",
    severityMedium: "中危",
    modeMock: "离线模拟",
    modeCloud: "云端模型",
    modePersonalByok: "个人 BYOK",
    modeWorkspaceByok: "团队 BYOK",
    networkErrorRetryTitle: "暂时无法连接到 HirePilot 后端服务",
    networkErrorRetryDesc: "您的登录态已保留。请检查网络或服务状态后点击重试。",
    guestByokUpgradeTitle: "转正账号后即可绑定自有 API Key",
    guestByokUpgradeDesc: "游客沙盒包含 8 份免费评估额度。绑定邮箱无损转正（完整保留历史批次与记忆）后，即可立即获赠 20 份免费额度，并解锁加密 BYOK 无限评估与团队工作组。",
    guestByokUpgradeBtn: "前往绑定邮箱转正",
    drawerTabResume: "简历原文",
    githubUnverified: "已提取 GitHub 链接，但实时核验受限或暂不可达。",
    dismissLabel: "关闭提示",
    errorBoundaryTitle: "页面渲染出现异常",
    errorBoundaryDesc: "界面遇到意外错误，您的评估记录均已安全保存在服务器中。",
    errorBoundaryRetry: "重新加载",
    notFoundTitle: "页面不存在",
    notFoundDesc: "您访问的评估批次、邀请链接或页面不存在或已失效。",
    notFoundHomeBtn: "返回评估工作台",
    joinInvalidMsg: "邀请链接无效或已过期。",
    analyticsCountSeriesLabel: "候选人数",
    quotaResumesShortLabel: "简历额度",
  },
} as const;

export type Messages = (typeof MESSAGES)[Locale];

const STAGE_LABELS: Record<Locale, Record<string, string>> = {
  en: {
    PENDING: "Queued",
    PARSING: "Parsing",
    ANALYZING: "Analyzing",
    VERIFYING: "MCP Check",
    REFLECTING: "Reflecting",
    SUCCEEDED: "Done",
    FAILED: "Failed",
  },
  zh: {
    PENDING: "排队中",
    PARSING: "解析简历",
    ANALYZING: "RAG 评估",
    VERIFYING: "MCP 核验",
    REFLECTING: "反思校验",
    SUCCEEDED: "已完成",
    FAILED: "失败",
  },
};

const PIPELINE_STAGE_LABELS: Record<Locale, Record<string, string>> = {
  en: {
    NEW: "New",
    SHORTLISTED: "Shortlisted",
    INTERVIEWING: "Interviewing",
    OFFER: "Offer",
    REJECTED: "Rejected",
  },
  zh: {
    NEW: "待筛选",
    SHORTLISTED: "已入围",
    INTERVIEWING: "面试中",
    OFFER: "待发 Offer",
    REJECTED: "已淘汰",
  },
};

const BATCH_STATUS_LABELS: Record<Locale, Record<string, string>> = {
  en: {
    PENDING: "Pending",
    RUNNING: "Running",
    COMPLETED: "Completed",
    PARTIAL_FAILED: "Partial",
    FAILED: "Failed",
  },
  zh: {
    PENDING: "排队中",
    RUNNING: "运行中",
    COMPLETED: "已完成",
    PARTIAL_FAILED: "部分失败",
    FAILED: "失败",
  },
};

const DIMENSION_LABELS: Record<Locale, Record<string, string>> = {
  en: {
    experience: "Experience",
    project_depth: "Project Depth",
    impact: "Impact",
    originality: "Originality",
    evidence: "Evidence",
  },
  zh: {
    experience: "工作经验",
    project_depth: "项目深度",
    impact: "量化产出",
    originality: "技术原创性",
    evidence: "证据支撑",
  },
};

const TIER_LABELS: Record<Locale, Record<string, string>> = {
  en: {
    light_only: "Tier-1 Light",
    light_plus_frontier: "Tier-2 Frontier",
    fallback_provider: "Fallback LLM",
    fallback: "Fallback LLM",
    fallback_local: "Local Rule",
  },
  zh: {
    light_only: "轻量路由 (Tier-1)",
    light_plus_frontier: "旗舰升级 (Tier-2)",
    fallback_provider: "备用模型",
    fallback: "备用模型",
    fallback_local: "本地兜底",
  },
};

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  t: Messages;
  formatStage: (stage?: string | null) => string;
  formatPipelineStage: (stage?: string | null) => string;
  formatBatchStatus: (status?: string | null) => string;
  formatDimension: (key?: string | null) => string;
  formatDimensionForFamily: (key?: string | null, family?: string | null) => string;
  formatJobFamily: (family?: string | null) => string;
  formatTier: (tier?: string | null) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>("en");

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "zh" || saved === "en") {
        setLocaleState(saved);
        return;
      }
      if (window.navigator.language?.toLowerCase().startsWith("zh")) {
        setLocaleState("zh");
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => {
      const next: Locale = prev === "en" ? "zh" : "en";
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Ignore storage access errors
      }
      return next;
    });
  }, []);

  const formatStage = useCallback(
    (stage?: string | null) => {
      if (!stage) return "-";
      return STAGE_LABELS[locale][stage] ?? stage;
    },
    [locale]
  );

  const formatPipelineStage = useCallback(
    (stage?: string | null) => {
      if (!stage) return PIPELINE_STAGE_LABELS[locale].NEW;
      return PIPELINE_STAGE_LABELS[locale][stage] ?? stage;
    },
    [locale]
  );

  const formatBatchStatus = useCallback(
    (status?: string | null) => {
      if (!status) return "-";
      return BATCH_STATUS_LABELS[locale][status] ?? status;
    },
    [locale]
  );

  const formatDimension = useCallback(
    (key?: string | null) => {
      if (!key) return locale === "zh" ? "证据" : "Evidence";
      return DIMENSION_LABELS[locale][key] ?? key.replace(/_/g, " ");
    },
    [locale]
  );

  const formatJobFamily = useCallback(
    (family?: string | null) => {
      const key = (family || "engineering") as JobFamily;
      return JOB_FAMILY_LABELS[locale][key] ?? JOB_FAMILY_LABELS[locale].general;
    },
    [locale]
  );

  const formatDimensionForFamily = useCallback(
    (key?: string | null, family?: string | null) => {
      if (!key) return locale === "zh" ? "证据" : "Evidence";
      const fam = ((family || "engineering") as JobFamily) in DIMENSION_LABELS_BY_FAMILY[locale]
        ? ((family || "engineering") as JobFamily)
        : "engineering";
      return (
        DIMENSION_LABELS_BY_FAMILY[locale][fam][key] ??
        DIMENSION_LABELS[locale][key] ??
        key.replace(/_/g, " ")
      );
    },
    [locale]
  );

  const formatTier = useCallback(
    (tier?: string | null) => {
      if (!tier) return "-";
      return TIER_LABELS[locale][tier] ?? tier;
    },
    [locale]
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      toggleLocale,
      t: MESSAGES[locale],
      formatStage,
      formatPipelineStage,
      formatBatchStatus,
      formatDimension,
      formatDimensionForFamily,
      formatJobFamily,
      formatTier,
    }),
    [
      locale,
      setLocale,
      toggleLocale,
      formatStage,
      formatPipelineStage,
      formatBatchStatus,
      formatDimension,
      formatDimensionForFamily,
      formatJobFamily,
      formatTier,
    ]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within LanguageProvider");
  }
  return ctx;
}

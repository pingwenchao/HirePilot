"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

export type Locale = "en" | "zh";
export type JdPresetKey = "ai_fullstack" | "backend_distributed" | "rag_llm" | "frontend_ts";

const STORAGE_KEY = "hirepilot_locale";

export const JD_PRESETS: Record<
  Locale,
  Record<JdPresetKey, { label: string; title: string; jd: string }>
> = {
  en: {
    ai_fullstack: {
      label: "AI Full-Stack",
      title: "AI Full-Stack & Agent Engineer",
      jd: `Requirements:
- Strong foundation in Python (FastAPI) or Java (Spring Boot) and TypeScript (Next.js 15).
- Hands-on experience building LLM Agents (LangGraph / MCP / Reflection / Memory) or Hybrid RAG (BM25 + pgvector / reranking).
- Solid grasp of Redis (Streams / Lua), Kafka, async concurrency, Docker, and automated testing (PyTest / Testcontainers).
- Quantifiable engineering impact (latency, throughput, retrieval accuracy, cost reduction) strongly preferred.
Red Flags:
- Pure CRUD / tutorial clones without concurrency, eval, or architectural depth.
- Unverified buzzwords without concrete engineering metrics.`,
    },
    backend_distributed: {
      label: "Distributed Backend",
      title: "High-Concurrency Distributed Backend Engineer",
      jd: `Requirements:
- Proficient in Java 17 (Spring Boot 3) or Go/Python with deep MySQL & Redis engineering experience.
- Experience designing idempotent APIs, distributed locks, double-entry/transactional consistency, and Kafka event pipelines.
- Load testing and observability experience (k6 / Prometheus / Grafana / Testcontainers).
Red Flags:
- Toy coursework projects without deadlock prevention, concurrency tests, or SLA benchmarks.`,
    },
    rag_llm: {
      label: "RAG / LLM Systems",
      title: "LLM & Hybrid RAG Systems Engineer",
      jd: `Requirements:
- Deep experience in document parsing, semantic chunking, BM25 + pgvector HNSW hybrid retrieval, RRF, and cross-encoder reranking.
- Experience with grounded evaluation harnesses, prompt-injection defense, and model failover routing / circuit breakers.
Red Flags:
- Prompt-only wrappers lacking retrieval evaluation, hallucination checks, or latency optimization.`,
    },
    frontend_ts: {
      label: "Product Frontend",
      title: "TypeScript & AI Interface Engineer",
      jd: `Requirements:
- Proficient in React 19, Next.js 15 App Router, TypeScript, Tailwind CSS, and streaming SSE/WebSocket state management.
- Experience crafting high-density data tables, data visualizations (Recharts), and accessible multi-step workflows.
Red Flags:
- Unstyled boilerplate templates lacking state resilience, error handling, or performance discipline.`,
    },
  },
  zh: {
    ai_fullstack: {
      label: "AI 全栈",
      title: "AI 全栈与 Agent 工程研发工程师",
      jd: `岗位要求：
- 扎实的 Python (FastAPI) 或 Java (Spring Boot) 与 TypeScript (Next.js 15) 全栈开发基础。
- 具备大模型 Agent（LangGraph / MCP / Reflection / Memory）或混合检索 RAG（BM25 + pgvector / 重排）实战经验。
- 熟悉 Redis (Streams / Lua)、Kafka、异步并发控制、Docker 及自动化测试（PyTest / Testcontainers）。
- 具备可量化的工程性能收益（耗时、吞吐、召回率、成本下降）优先。
扣分红线：
- 无并发、评测或架构深度的纯 CRUD / 图书管理系统 / 教程套壳项目。
- 堆砌技术名词但缺少真实指标支撑的简历。`,
    },
    backend_distributed: {
      label: "高并发后端",
      title: "高并发分布式后端开发工程师",
      jd: `岗位要求：
- 熟练掌握 Java 17 (Spring Boot 3) 或 Go/Python，具备扎实的 MySQL 事务隔离与 Redis Lua 实战经验。
- 理解分布式幂等校验、防超扣/防死锁锁序设计、Kafka 批量持久化与对账一致性保障。
- 具备 Testcontainers 集成测试、k6 压测与 Prometheus/Grafana 可观测性经验。
扣分红线：
- 仅停留在单表增删改查、缺乏并发安全测试与性能压测数据的校园 demo。`,
    },
    rag_llm: {
      label: "RAG / 大模型",
      title: "大模型应用与 Hybrid RAG 工程师",
      jd: `岗位要求：
- 熟悉复杂版面 PDF/DOCX 解析、语义分块、BM25 + pgvector HNSW 混合检索（RRF + 重排）。
- 具备可复现的离线/在线评测闭环经验，关注幻觉率抑制、提示词注入隔离与分级路由熔断。
扣分红线：
- 仅做简单 API 转发套壳，缺少检索评测集与可靠性护栏设计。`,
    },
    frontend_ts: {
      label: "产品前端",
      title: "TypeScript 与 AI 交互前端工程师",
      jd: `岗位要求：
- 精通 React 19、Next.js 15、TypeScript、Tailwind CSS 与 SSE 流式实时状态同步。
- 具备高密度数据表格、可视化图表（Recharts）与严谨的错误处理、键盘无障碍交互工程能力。
扣分红线：
- 停留在静态模板拼凑，缺少异步流状态恢复与工程健壮性意识。`,
    },
  },
};

export const MESSAGES = {
  en: {
    brandName: "HirePilot",
    brandTagline: "Evidence-First Technical Screening",
    navScreening: "Screening",
    navKnowledge: "Knowledge & Memory",
    navApiDocs: "API Docs",
    statusLive: "Live API",
    statusMock: "Mock Mode",
    statusOffline: "Backend Offline",
    switchThemeLight: "Light theme",
    switchThemeDark: "Dark theme",
    switchLangBtn: "中文",
    switchLangTitle: "切换至简体中文",
    sampleJobTitle: JD_PRESETS.en.ai_fullstack.title,
    sampleJd: JD_PRESETS.en.ai_fullstack.jd,
    heroTitle: "Screening Console",
    heroSubtitle:
      "Evaluate technical resumes with LangGraph verification, Hybrid RAG benchmarks, and verifiable verbatim evidence.",
    tryDemoBtn: "Try 4-Resume Demo",
    tryDemoRunning: "Starting Demo...",
    seedBenchmarksBtn: "Seed Benchmarks",
    seedSuccessMsg: (imported: number, skipped: number) =>
      skipped > 0
        ? `Imported ${imported} new chunks (${skipped} duplicates skipped).`
        : `Imported ${imported} benchmark chunks into pgvector.`,
    statResumes: "Resumes Screened",
    statBatches: "Total Batches",
    statBenchmarks: "RAG Benchmarks",
    statMemory: "Calibration Rules",
    workerOnline: "Worker Online",
    workerOffline: "Worker Idle/Offline",
    sectionRoleJd: "1. Role & Evaluation Criteria",
    templatesLabel: "Templates",
    labelJobTitle: "Job Title",
    placeholderJobTitle: "e.g. AI Backend & Agent Engineer",
    labelJdAndRedFlags: "Job Description & Anti-Inflation Red Flags",
    sectionCandidateInput: "2. Candidate Resumes",
    tabUploadFiles: "Upload Files",
    tabPasteText: "Paste Text",
    dropzonePrimary: "Drop resumes here, or click to select",
    dropzoneSecondary: "Supports .pdf, .docx, .txt, .md · L1 SHA-256 cache skips duplicates",
    pasteNameLabel: "Candidate Identifier / Filename",
    pasteNamePlaceholder: "e.g. zhang_san_resume.txt",
    pasteTextLabel: "Resume Plain Text",
    pasteTextPlaceholder:
      "Paste candidate resume text here (experience, projects, GitHub links, metrics)...",
    filesStaged: (count: number) => `${count} file(s) staged`,
    clearBtn: "Clear",
    submitMissingFields: "Please enter both a job title and JD criteria.",
    submitMissingFiles: "Please add at least one resume file.",
    submitMissingPasteText: "Please paste resume content before submitting.",
    submittingBtn: "Enqueuing Batch...",
    startBatchBtn: "Run Screening Batch",
    liveStreamTitle: (statusLabel: string) => `Live Pipeline Stream · ${statusLabel}`,
    sseReconnecting: "Reconnecting",
    sseLive: "Connected",
    liveStats: (completed: number, total: number, failed: number, cached: number) =>
      `${completed}/${total} done · ${failed} failed · ${cached} cached`,
    openLeaderboardBtn: "Open Leaderboard",
    l1CacheHitBadge: "L1 Cache Hit",
    recentBatchesTitle: "Screening History",
    searchBatchesPlaceholder: "Search batches by role...",
    emptyBatches: "No screening batches yet. Run the 4-resume demo above or upload resumes to start.",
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
    compareRadarBtn: (count: number) => `Compare Radar (${count}/3)`,
    kpiBatchStatus: "Batch Status",
    kpiStatusCaption: (completed: number, total: number, failed: number) =>
      `${completed}/${total} succeeded · ${failed} failed`,
    kpiCacheHitRate: "L1 Parse Cache",
    kpiCacheCaption: (hits: number, total: number) => `${hits}/${total} skipped PDF re-parse`,
    kpiTokenUsage: "Total Tokens",
    kpiTokenCaption: "Tiered Light + Frontier routing",
    kpiEstCost: "Estimated Cost",
    kpiCostCaption: "Single-flight batch rubric",
    tierDistTitle: "Candidate Tier & Routing Breakdown",
    rubricToggleTitle: "Planner Rubric & Weights",
    rubricShow: "Inspect Rubric",
    rubricHide: "Hide Rubric",
    rubricMustHave: "Must-Have Signals",
    rubricRedFlags: "Anti-Inflation Red Flags",
    searchCandidatesPlaceholder: "Filter by candidate filename...",
    filterAll: "All",
    filterTopPicks: "Top Picks (S/A)",
    filterFlagged: "Risk Flagged",
    sortScoreDesc: "Sort: Score ↓",
    sortLatencyAsc: "Sort: Fastest ↑",
    sortFlagsDesc: "Sort: Most Flags ↓",
    colCmp: "Cmp",
    colRankResume: "Candidate",
    colScore: "Score",
    colVerdict: "Tier / Verdict",
    colInflation: "Risk Guard",
    colModelTier: "Model Route",
    colLatencyTokens: "Latency / Tokens",
    colDeepReport: "Report",
    flagsCount: (count: number) => `${count} flag(s)`,
    cleanLabel: "Verified Clean",
    inspectBtn: "Inspect",
    verdictStrongHire: "Strong Hire",
    verdictInterview: "Interview",
    verdictReview: "Review",
    verdictRisk: "Risk Flagged",
    radarTitle: "Candidate Multi-Dimensional Comparison (% of Dimension Max)",
    radarSubtitle: (count: number) =>
      `Normalized comparison across ${count} candidates (Experience, Project Depth, Impact, Originality)`,
    closeBtn: "Close",
    drawerLoading: "Loading candidate report...",
    drawerLoadFailed: "Report unavailable",
    drawerSummary: (score: string, tier: string, tokens: string, latency: number) =>
      `Score ${score} · ${tier} · ${tokens} tokens · ${latency}ms`,
    copyBriefBtn: "Copy Brief",
    briefCopiedMsg: "Markdown interview brief copied.",
    downloadBriefBtn: "Download .md",
    tabFullResume: "Full Resume",
    tabParsedSections: "Parsed Sections",
    noRawText: "No text extracted.",
    noParsedSections: "No structured sections parsed.",
    highlightActiveHint: "Highlighting matched quote",
    clearHighlightBtn: "Clear highlight",
    degradedBannerTitle: "Deterministic Fallback Mode",
    degradedBannerDesc:
      "Upstream LLM providers were unavailable during screening; scores and quotes came from local rules and warrant manual review.",
    inflationWarningsTitle: (count: number) => `Anti-Inflation Warnings (${count})`,
    defaultFlagReason: "Inflation signal detected",
    evidenceChainTitle: "Grounded Evidence Chain",
    evidenceClickHint: "Click any quote to locate in resume",
    verbatimVerified: "Verbatim Verified",
    unverifiedDegraded: "Unverified / Degraded",
    githubMcpTitle: "GitHub MCP Verification (SSRF-Hardened)",
    githubNotProvided: "No GitHub profile or repository URL detected in resume.",
    githubMockMode: "Mock verified (live external network calls disabled in LLM_MOCK_MODE).",
    githubVerifiedLive: "Verified via IP-pinned SSRF-hardened GitHub MCP.",
    githubOriginalRepos: "Original Repos",
    githubStars: "Total Stars",
    githubRawJson: "View Raw MCP Payload",
    interviewQuestionsTitle: "Suggested Interview Questions",
    copilotTitle: "Interview Follow-Up Copilot",
    copilotSubtitle: "Generate sharp, resume-grounded deep-dive questions for a specific topic.",
    copilotFocusPlaceholder: "Focus area (e.g. Redis Streams locking, RAG recall, Kafka DLQ)...",
    copilotAskBtn: "Generate",
    copilotGenerating: "Generating...",
    copilotChips: ["Concurrency & Locks", "Hybrid RAG & Eval", "Architecture Trade-offs"],
    copilotStrongSignal: "Strong Signal",
    copilotRedFlag: "Red Flag",
    calibrationHistoryTitle: (count: number) => `Calibration History (${count})`,
    calibrationFormTitle: "Human Calibration Feedback (pgvector Memory)",
    labelCalibratedScore: "Calibrated Score",
    labelCalibrationReason: "Calibration Rule / Reason",
    placeholderCalibrationReason:
      "e.g. Tutorial CRUD apps should not exceed 15/30 project depth",
    validationFeedbackError: "Enter a score (0–100) and a calibration reason (>= 3 chars).",
    feedbackSavedMsg: "Saved to pgvector calibration memory & score updated.",
    saveToMemoryBtn: "Save Calibration",
    knowledgeTitle: "Knowledge & Calibration Memory",
    knowledgeSubtitle:
      "Manage pgvector Hybrid RAG benchmark standards and human calibration rules injected into future evaluations.",
    tabBenchmarks: "RAG Benchmarks",
    tabMemory: "Calibration Memory",
    allRolesFilter: "All Roles",
    addBenchmarkTitle: "Add Benchmark Chunk",
    roleCategoryLabel: "Role Category",
    sectionTypeLabel: "Section",
    tierLabelText: "Tier",
    contentLabelText: "Benchmark Evidence Content",
    contentPlaceholder: "Paste an exemplary or negative-benchmark bullet with concrete tech stack & metrics...",
    addBenchmarkBtn: "Embed & Save Chunk",
    benchmarkAddedMsg: "Embedded into pgvector benchmark index.",
    benchmarkDeletedMsg: "Benchmark chunk removed.",
    memoryDeletedMsg: "Calibration rule removed.",
    emptyBenchmarks: "No benchmark chunks found. Click 'Seed Benchmarks' or add one above.",
    emptyMemory: "No calibration rules stored yet. Submit score feedback inside any candidate report.",
  },
  zh: {
    brandName: "HirePilot",
    brandTagline: "可核验的技术简历多 Agent 评估平台",
    navScreening: "评估工作台",
    navKnowledge: "知识库与记忆",
    navApiDocs: "API 文档",
    statusLive: "云端模型在线",
    statusMock: "离线基准模式",
    statusOffline: "后端未连接",
    switchThemeLight: "浅色主题",
    switchThemeDark: "深色主题",
    switchLangBtn: "EN",
    switchLangTitle: "Switch to English",
    sampleJobTitle: JD_PRESETS.zh.ai_fullstack.title,
    sampleJd: JD_PRESETS.zh.ai_fullstack.jd,
    heroTitle: "批量评估控制台",
    heroSubtitle:
      "基于 LangGraph 多 Agent 编排、Hybrid RAG 基准检索与逐字证据链核验，客观筛选工程能力。",
    tryDemoBtn: "一键体验 4 份示例评估",
    tryDemoRunning: "正在生成示例...",
    seedBenchmarksBtn: "导入示例基准库",
    seedSuccessMsg: (imported: number, skipped: number) =>
      skipped > 0
        ? `已导入 ${imported} 条新基准切片（跳过 ${skipped} 条重复）。`
        : `已成功导入 ${imported} 条 RAG 基准切片至 pgvector。`,
    statResumes: "累计评估简历",
    statBatches: "评估批次数",
    statBenchmarks: "RAG 基准切片",
    statMemory: "校准记忆规则",
    workerOnline: "Worker 在线",
    workerOffline: "Worker 离线/待命",
    sectionRoleJd: "1. 目标岗位与评分标准",
    templatesLabel: "快捷模板",
    labelJobTitle: "岗位名称",
    placeholderJobTitle: "例如：AI 全栈与高并发后端研发工程师",
    labelJdAndRedFlags: "职位描述 (JD) 与反灌水红线",
    sectionCandidateInput: "2. 候选人简历输入",
    tabUploadFiles: "上传简历文件",
    tabPasteText: "直接粘贴文本",
    dropzonePrimary: "拖拽多份简历至此处，或点击选择文件",
    dropzoneSecondary: "支持 .pdf / .docx / .txt / .md · L1 SHA-256 缓存自动跳过重复解析",
    pasteNameLabel: "候选人标识 / 文件名",
    pasteNamePlaceholder: "例如：张三_后端实习.txt",
    pasteTextLabel: "简历纯文本内容",
    pasteTextPlaceholder: "在此粘贴候选人简历正文（实习经历、项目指标、GitHub 链接、技能栈等）...",
    filesStaged: (count: number) => `已添加 ${count} 份简历`,
    clearBtn: "清空",
    submitMissingFields: "请完整填写岗位名称与 JD 评估要求。",
    submitMissingFiles: "请至少上传一份简历文件。",
    submitMissingPasteText: "请先粘贴候选人简历文本。",
    submittingBtn: "正在入队评估...",
    startBatchBtn: "启动多 Agent 批量评估",
    liveStreamTitle: (statusLabel: string) => `SSE 实时执行进度 · ${statusLabel}`,
    sseReconnecting: "重连中",
    sseLive: "实时已连接",
    liveStats: (completed: number, total: number, failed: number, cached: number) =>
      `已完成 ${completed}/${total} · 失败 ${failed} · 缓存命中 ${cached}`,
    openLeaderboardBtn: "查看排行榜",
    l1CacheHitBadge: "L1 缓存命中",
    recentBatchesTitle: "历史评估批次",
    searchBatchesPlaceholder: "按岗位名称搜索历史批次...",
    emptyBatches: "暂无评估批次，可点击上方「一键体验 4 份示例评估」或上传简历立即体验。",
    colJobTitle: "岗位名称",
    colStatus: "状态",
    colProgress: "进度",
    colTokensCost: "Token / 成本",
    colAction: "操作",
    failedCount: (count: number) => `${count} 失败`,
    viewRankingBtn: "进入排行",
    deleteBtn: "删除",
    confirmDeleteBatch: "确认删除该批次及已上传的简历文件？",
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
    compareRadarBtn: (count: number) => `雷达对比 (${count}/3)`,
    kpiBatchStatus: "批次状态",
    kpiStatusCaption: (completed: number, total: number, failed: number) =>
      `${completed}/${total} 成功 · ${failed} 失败`,
    kpiCacheHitRate: "L1 解析缓存命中",
    kpiCacheCaption: (hits: number, total: number) => `${hits}/${total} 跳过重复解析`,
    kpiTokenUsage: "累计 Token 消耗",
    kpiTokenCaption: "Tier-1 轻量 + Tier-2 旗舰路由",
    kpiEstCost: "预估总成本",
    kpiCostCaption: "批次 Planner 规则单飞缓存",
    tierDistTitle: "候选人梯队与路由分布",
    rubricToggleTitle: "Planner 自动拆解的评分准则",
    rubricShow: "展开准则",
    rubricHide: "收起准则",
    rubricMustHave: "核心考察要素",
    rubricRedFlags: "反灌水扣分红线",
    searchCandidatesPlaceholder: "按文件名或候选人筛选...",
    filterAll: "全部",
    filterTopPicks: "精选推荐 (S/A)",
    filterFlagged: "存在灌水风险",
    sortScoreDesc: "排序：综合分 ↓",
    sortLatencyAsc: "排序：耗时最短 ↑",
    sortFlagsDesc: "排序：风险数 ↓",
    colCmp: "对比",
    colRankResume: "排名 / 候选人",
    colScore: "综合分",
    colVerdict: "梯队 / 结论",
    colInflation: "风控核验",
    colModelTier: "路由层级",
    colLatencyTokens: "耗时 / Token",
    colDeepReport: "详情",
    flagsCount: (count: number) => `${count} 项预警`,
    cleanLabel: "核验正常",
    inspectBtn: "查看报告",
    verdictStrongHire: "强烈推荐",
    verdictInterview: "建议面试",
    verdictReview: "待复核",
    verdictRisk: "风险拦截",
    radarTitle: "多维度能力并排雷达图（按各维度满分归一化 %）",
    radarSubtitle: (count: number) =>
      `正在对比所选 ${count} 位候选人的工作经验、项目深度、量化产出与技术原创性`,
    closeBtn: "关闭",
    drawerLoading: "正在加载深度评审报告...",
    drawerLoadFailed: "报告加载失败",
    drawerSummary: (score: string, tier: string, tokens: string, latency: number) =>
      `综合分 ${score} · ${tier} · ${tokens} tokens · ${latency}ms`,
    copyBriefBtn: "复制面试简报",
    briefCopiedMsg: "已复制 Markdown 格式面试简报。",
    downloadBriefBtn: "下载 .md",
    tabFullResume: "简历全文",
    tabParsedSections: "分节结构",
    noRawText: "未提取到有效文本。",
    noParsedSections: "未解析出结构化分节。",
    highlightActiveHint: "已定位证据原文",
    clearHighlightBtn: "清除高亮",
    degradedBannerTitle: "确定性规则兜底模式",
    degradedBannerDesc:
      "本次评估期间主备云端大模型均不可用，当前分数与引用由本地规则生成，建议人工复核。",
    inflationWarningsTitle: (count: number) => `反灌水与深度风险警告 (${count})`,
    defaultFlagReason: "触发灌水或空洞描述特征",
    evidenceChainTitle: "逐字证据链核验",
    evidenceClickHint: "点击任意引用可在左侧原文高亮定位",
    verbatimVerified: "原文逐字核验",
    unverifiedDegraded: "未核验 / 降级引用",
    githubMcpTitle: "GitHub MCP 仓库核验（IP 绑定防 SSRF）",
    githubNotProvided: "简历中未识别到 GitHub 主页或仓库链接。",
    githubMockMode: "离线模拟核验已通过（LLM_MOCK_MODE 下跳过外部请求）。",
    githubVerifiedLive: "已通过 IP 绑定级 SSRF 防护 GitHub MCP 实时核验。",
    githubOriginalRepos: "原创仓库数",
    githubStars: "原创总星标",
    githubRawJson: "查看原始 MCP 报文",
    interviewQuestionsTitle: "系统推荐深挖面试题",
    copilotTitle: "AI 面试追问助手 (Copilot)",
    copilotSubtitle: "输入想重点考察的技术方向，实时生成立足该候选人简历的连环追问题。",
    copilotFocusPlaceholder: "输入追问方向（如：Redis Streams 租约锁、RAG 混合召回、Kafka 死信隔离）...",
    copilotAskBtn: "生成追问",
    copilotGenerating: "生成中...",
    copilotChips: ["并发与锁机制", "RAG 与评测指标", "系统架构权衡"],
    copilotStrongSignal: "高分信号",
    copilotRedFlag: "踩坑红线",
    calibrationHistoryTitle: (count: number) => `历史校准记录 (${count})`,
    calibrationFormTitle: "人工纠偏反馈（写入 pgvector 校准记忆）",
    labelCalibratedScore: "校准后分数",
    labelCalibrationReason: "校准规则 / 原因（自动注入后续评估）",
    placeholderCalibrationReason: "例如：纯增删改查或教程套壳项目，项目深度不得超过 15/30",
    validationFeedbackError: "请输入 0–100 的分数及至少 3 个字符的校准理由。",
    feedbackSavedMsg: "已写入 pgvector 校准记忆并更新综合分。",
    saveToMemoryBtn: "保存校准规则",
    knowledgeTitle: "RAG 基准库与校准记忆中心",
    knowledgeSubtitle:
      "管理 PostgreSQL pgvector 混合检索参考基准切片，以及面试官沉淀的长期校准记忆规则。",
    tabBenchmarks: "RAG 基准库",
    tabMemory: "校准记忆规则",
    allRolesFilter: "全部岗位分类",
    addBenchmarkTitle: "新增基准参考切片",
    roleCategoryLabel: "岗位分类",
    sectionTypeLabel: "简历章节",
    tierLabelText: "样本梯队",
    contentLabelText: "基准描述原文",
    contentPlaceholder: "输入标杆项目或典型套壳负样本描述（含技术栈与量化指标）...",
    addBenchmarkBtn: "向量化并入库",
    benchmarkAddedMsg: "已生成向量并写入 pgvector 基准库。",
    benchmarkDeletedMsg: "基准切片已删除。",
    memoryDeletedMsg: "校准记忆规则已移除。",
    emptyBenchmarks: "暂无基准切片，可点击「导入示例基准库」或在上方新增。",
    emptyMemory: "暂无校准记忆，在任意候选人详情抽屉提交纠偏后将自动沉淀至此。",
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
    fallback_provider: "备用模型路由",
    fallback: "备用模型路由",
    fallback_local: "本地规则兜底",
  },
};

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  t: Messages;
  formatStage: (stage?: string | null) => string;
  formatBatchStatus: (status?: string | null) => string;
  formatDimension: (key?: string | null) => string;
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
      formatBatchStatus,
      formatDimension,
      formatTier,
    }),
    [locale, setLocale, toggleLocale, formatStage, formatBatchStatus, formatDimension, formatTier]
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
